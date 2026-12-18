import { FatalError, getStepMetadata } from "workflow";
import {
  ApiRequestError,
  createReturn,
  getOrder,
  notifyReturnInProcess,
  preauthorizeRefund,
} from "@/lib/api";
import type { OrderItem, Product } from "@/lib/types";

/**
 * Durable return workflow, started by the shopping agent's `returnOrder` tool.
 *
 * Each store call is its own step, so it is retried on its own (3 retries by
 * default) and cached once it succeeds: a retry never re-runs a step that
 * already finished (no second notification or pre-authorization).
 *
 * Errors that retrying can't fix (unknown order, order can't be returned,
 * store validation errors) throw `FatalError` and stop at once. Any other
 * error (network, 5xx) is thrown as-is, so the step is retried.
 *
 * The workflow never throws: it returns `{ ok: false, error }` with a
 * customer-safe message, so the return card can explain what happened.
 */

type OrderItemWithProduct = OrderItem & { product?: Product };

export type ReturnFlowItem = {
  productId: string;
  quantity: number;
  name: string;
  slug: string | null;
  image: string | null;
};

export type ReturnFlowResult =
  | {
      ok: true;
      return: {
        id: string;
        orderId: string;
        status: string;
        items: ReturnFlowItem[];
        reason: string;
        createdAt: string;
      };
      refund: { amount: number; currency: string };
    }
  | {
      ok: false;
      error: string;
      /** Steps that finished before the failure, for the return card. */
      completed: ReturnFlowStep[];
    };

export type ReturnFlowStep = "orderFound" | "customerNotified" | "refundPreauthorized" | "returnFiled";

const SERVICE_DOWN = "A store service didn't respond after several attempts.";

export async function returnFlow(orderId: string, reason: string): Promise<ReturnFlowResult> {
  "use workflow";

  const completed: ReturnFlowStep[] = [];
  const fail = (error: string): ReturnFlowResult => ({ ok: false, error, completed });

  let order: Awaited<ReturnType<typeof getOrderStep>>;
  try {
    order = await getOrderStep(orderId);
  } catch (err) {
    return fail(stepError(err, `We couldn't look up order ${orderId}.`));
  }
  completed.push("orderFound");

  try {
    await notifyCustomerStep(order.id);
  } catch (err) {
    return fail(stepError(err, "We couldn't send the return notification. The return was not filed."));
  }
  completed.push("customerNotified");

  let refund: Awaited<ReturnType<typeof preauthorizeRefundStep>>;
  try {
    refund = await preauthorizeRefundStep(order.id);
  } catch (err) {
    return fail(stepError(err, "We couldn't pre-authorize the refund. The return was not filed."));
  }
  completed.push("refundPreauthorized");

  let filed: Awaited<ReturnType<typeof createReturnStep>>;
  try {
    filed = await createReturnStep(order.id, order.items, reason);
  } catch (err) {
    return fail(
      stepError(err, "The refund was pre-authorized, but the return could not be filed."),
    );
  }
  completed.push("returnFiled");

  const byId = new Map(order.items.map((i) => [i.productId, i]));
  return {
    ok: true,
    return: {
      id: filed.id,
      orderId: filed.orderId,
      status: filed.status,
      reason: filed.reason,
      createdAt: filed.createdAt,
      items: filed.items.map((i) => ({
        ...(byId.get(i.productId) ?? { name: i.productId, slug: null, image: null }),
        productId: i.productId,
        quantity: i.quantity,
      })),
    },
    refund,
  };
}

/** FatalError messages are ours and customer-safe; anything else is generic. */
function stepError(err: unknown, fallback: string): string {
  if (err instanceof Error && FatalError.is(err)) return err.message;
  return `${fallback} ${SERVICE_DOWN}`;
}

// ---------------------------------------------------------------------------
// Steps: full Node access, retried on failure, results cached in the run log.
// Inputs and outputs are plain JSON (no customer email, no secrets).

function log(msg: string) {
  const { attempt, maxAttempts } = getStepMetadata();
  const retry = attempt > 1 ? ` (attempt ${attempt}/${maxAttempts})` : "";
  console.log(`[returnFlow] ${msg}${retry}`);
}

/** 4xx from the store won't change on retry: stop with a safe message. */
function fatalOr(err: unknown, notFound: string): never {
  if (err instanceof ApiRequestError && err.status >= 400 && err.status < 500) {
    if (err.status === 404) throw new FatalError(notFound);
    throw new FatalError(err.message);
  }
  log(`✗ ${err instanceof ApiRequestError ? `HTTP ${err.status}` : "network error"}, will retry`);
  throw err instanceof Error ? err : new Error("Store request failed");
}

async function getOrderStep(orderId: string) {
  "use step";
  log(`looking up order ${orderId}`);
  let order;
  try {
    order = await getOrder(orderId);
  } catch (err) {
    fatalOr(err, `Order ${orderId} was not found.`);
  }
  if (order.status === "cancelled" || order.status === "pending") {
    log(`✗ order ${order.id} is ${order.status}; stopping`);
    throw new FatalError(`Order ${orderId} is ${order.status}, so it can't be returned.`);
  }
  log(`✓ order ${order.id} found (${order.status}, ${order.items.length} items)`);
  return {
    id: order.id,
    items: (order.items as OrderItemWithProduct[]).map(
      (i): ReturnFlowItem => ({
        productId: i.productId,
        quantity: i.quantity,
        name: i.product?.name ?? i.productId,
        slug: i.product?.slug ?? null,
        image: i.product?.images[0] ?? null,
      }),
    ),
  };
}

async function notifyCustomerStep(orderId: string) {
  "use step";
  await notifyReturnInProcess(orderId);
  log(`✓ customer notified for order ${orderId}`);
}

async function preauthorizeRefundStep(orderId: string) {
  "use step";
  try {
    const refund = await preauthorizeRefund(orderId);
    log(`✓ refund pre-authorized: ${refund.id} (${refund.amount} ${refund.currency})`);
    return { amount: refund.amount, currency: refund.currency };
  } catch (err) {
    fatalOr(err, `Order ${orderId} was not found.`);
  }
}

async function createReturnStep(orderId: string, items: ReturnFlowItem[], reason: string) {
  "use step";
  try {
    const filed = await createReturn({
      orderId,
      items: items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
      reason,
    });
    log(`✓ return filed: ${filed.id} (${filed.status})`);
    return {
      id: filed.id,
      orderId: filed.orderId,
      status: filed.status,
      reason: filed.reason,
      createdAt: filed.createdAt,
      items: filed.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
    };
  } catch (err) {
    fatalOr(err, `Order ${orderId} was not found.`);
  }
}
