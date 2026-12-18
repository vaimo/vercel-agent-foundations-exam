import {
  FatalError,
  createHook,
  getStepMetadata,
  getWorkflowMetadata,
  getWritable,
  sleep,
} from "workflow";
import {
  ApiRequestError,
  createReturn,
  getBackOfficeReturns,
  getOrder,
  notifyReturnInProcess,
  preauthorizeRefund,
} from "@/lib/api";
import type { OrderItem, Product } from "@/lib/types";

/**
 * Durable return workflow, started by the shopping agent's `returnOrder` tool.
 *
 * Reliable side effects:
 * - Each store action (order lookup, customer notification, refund
 *   pre-authorization, filing the return) is its own step. A step is retried
 *   on its own (3 retries by default) and its result is cached once it
 *   succeeds, so a retry never repeats an action that already happened.
 * - If a step still fails after its retries, the run doesn't end: it pauses
 *   on a retry hook. The shopper's Retry button (POST
 *   /api/returns/[runId]/retry) resumes the SAME run, which runs only the
 *   failed step again. Completed steps (the notification, the refund
 *   pre-authorization) keep their recorded results and are not repeated.
 * - Before filing again, the filing step checks whether the store already has
 *   this return (a previous attempt may have succeeded with its response
 *   lost), so the return is never filed twice.
 *
 * - Only one return per order can run at a time (see the claim below), so
 *   starting the same return twice never repeats its actions.
 *
 * Errors that retrying can't fix (unknown order, order can't be returned,
 * store validation errors) throw a prefixed `FatalError` and end the run.
 *
 * Progress events are written to the run's "progress" stream so the return
 * card can show each step as it completes, and a paused step with Retry.
 */

type OrderItemWithProduct = OrderItem & { product?: Product };

export type ReturnFlowStep = "orderFound" | "customerNotified" | "refundPreauthorized" | "returnFiled";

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
      /**
       * Set when another return for this order was already in progress: this
       * run did nothing, and the card follows that run instead.
       */
      duplicateOf?: string;
    };

/** Written to the run's "progress" stream; read by /api/returns/[runId]. */
export type ReturnProgress =
  | { type: "step"; completed: ReturnFlowStep[] }
  | {
      type: "paused";
      step: ReturnFlowStep;
      /** 1 for the first pause in this run, 2 for the next, and so on. */
      round: number;
      error: string;
      completed: ReturnFlowStep[];
      /** Retry hook token. Server-side only: never sent to the browser. */
      token: string;
    }
  | { type: "resumed"; step: ReturnFlowStep; completed: ReturnFlowStep[] };

export const RETURN_PROGRESS_STREAM = "progress";

/** How long a failed return waits for the shopper's Retry before giving up. */
const RETRY_WINDOW = "1d";

const SERVICE_DOWN = "A store service didn't respond after several attempts.";

/**
 * Our own "retrying can't fix this" errors carry this prefix. The workflow
 * runtime also reports a step that used up its retries as a FatalError, so
 * FatalError.is() alone can't tell them apart: only prefixed errors end the
 * run; everything else pauses for Retry.
 */
const BUSINESS = "[return] ";

/** Held by the one return run allowed per order (see the claim in returnFlow). */
export function returnClaimToken(orderId: string) {
  return `return-order:${orderId}`;
}

function businessError(message: string): never {
  throw new FatalError(`${BUSINESS}${message}`);
}

function businessMessage(err: unknown): string | null {
  return err instanceof Error && err.message.startsWith(BUSINESS)
    ? err.message.slice(BUSINESS.length)
    : null;
}

export async function returnFlow(orderId: string, reason: string): Promise<ReturnFlowResult> {
  "use workflow";

  const { workflowRunId } = getWorkflowMetadata();

  // One active return per order. The token can only be held by one run at a
  // time and is released when the run ends, so a second returnOrder call for
  // the same order (a regenerated chat reply, or the tool step re-running
  // after a crash) can't notify the customer or pre-authorize the refund
  // again. It does nothing and points to the return already in progress.
  const claim = createHook({ token: returnClaimToken(orderId) });
  const active = await claim.getConflict();
  if (active) {
    console.log(`[returnFlow] order ${orderId} already has return ${active.runId} in progress`);
    return {
      ok: false,
      error: `A return for order ${orderId} is already in progress.`,
      completed: [],
      duplicateOf: active.runId,
    };
  }
  const completed: ReturnFlowStep[] = [];
  let pauses = 0;

  /**
   * Runs one step. On a transient failure (retries used up) the run pauses
   * until the shopper presses Retry, then runs only this step again.
   */
  async function perform<T>(
    step: ReturnFlowStep,
    action: () => Promise<T>,
    failure: string,
  ): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
    for (;;) {
      try {
        const value = await action();
        completed.push(step);
        await reportStep({ type: "step", completed: [...completed] });
        return { ok: true, value };
      } catch (err) {
        const business = businessMessage(err);
        if (business) return { ok: false, error: business };

        pauses += 1;
        const hook = createHook<{ retry: true }>({
          token: `return-retry:${workflowRunId}:${pauses}`,
        });
        // Commit the hook before announcing it, so Retry always finds it.
        await hook.getConflict();
        await reportStep({
          type: "paused",
          step,
          round: pauses,
          error: `${failure} ${SERVICE_DOWN}`,
          completed: [...completed],
          token: hook.token,
        });

        const outcome = await Promise.race([
          hook.then(() => "retry" as const),
          sleep(RETRY_WINDOW).then(() => "expired" as const),
        ]);
        hook.dispose();
        if (outcome === "expired") {
          return { ok: false, error: `${failure} It wasn't retried within a day.` };
        }
        await reportStep({ type: "resumed", step, completed: [...completed] });
      }
    }
  }

  const fail = (error: string): ReturnFlowResult => ({ ok: false, error, completed: [...completed] });

  const order = await perform("orderFound", () => getOrderStep(orderId), `We couldn't look up order ${orderId}.`);
  if (!order.ok) return fail(order.error);

  const notified = await perform(
    "customerNotified",
    () => notifyCustomerStep(order.value.id),
    "We couldn't send the return notification. The return is not filed yet.",
  );
  if (!notified.ok) return fail(notified.error);

  const refund = await perform(
    "refundPreauthorized",
    () => preauthorizeRefundStep(order.value.id),
    "We couldn't pre-authorize the refund. The return is not filed yet.",
  );
  if (!refund.ok) return fail(refund.error);

  // Only returns created from now on can be ones this run filed.
  const filingSince = new Date().toISOString();
  const filed = await perform(
    "returnFiled",
    () => createReturnStep(order.value.id, order.value.items, reason, filingSince),
    "The refund was pre-authorized, but the return couldn't be filed yet.",
  );
  if (!filed.ok) return fail(filed.error);

  const byId = new Map(order.value.items.map((i) => [i.productId, i]));
  const ret = filed.value;
  return {
    ok: true,
    return: {
      id: ret.id,
      orderId: ret.orderId,
      status: ret.status,
      reason: ret.reason,
      createdAt: ret.createdAt,
      items: ret.items.map((i) => ({
        ...(byId.get(i.productId) ?? { name: i.productId, slug: null, image: null }),
        productId: i.productId,
        quantity: i.quantity,
      })),
    },
    refund: refund.value,
  };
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
    if (err.status === 404) businessError(notFound);
    businessError(err.message);
  }
  log(`✗ ${err instanceof ApiRequestError ? `HTTP ${err.status}` : "network error"}, will retry`);
  throw err instanceof Error ? err : new Error("Store request failed");
}

async function reportStep(event: ReturnProgress) {
  "use step";
  const writer = getWritable<ReturnProgress>({ namespace: RETURN_PROGRESS_STREAM }).getWriter();
  try {
    await writer.write(event);
  } finally {
    writer.releaseLock();
  }
  if (event.type === "paused") console.log(`[returnFlow] ⏸ ${event.step} failed; waiting for Retry`);
  if (event.type === "resumed") console.log(`[returnFlow] ▶ Retry pressed; running ${event.step} again`);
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
    businessError(`Order ${orderId} is ${order.status}, so it can't be returned.`);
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
  try {
    await notifyReturnInProcess(orderId);
  } catch (err) {
    fatalOr(err, `Order ${orderId} was not found.`);
  }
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

type FiledReturn = {
  id: string;
  orderId: string;
  status: string;
  reason: string;
  createdAt: string;
  items: { productId: string; quantity: number }[];
};

function toFiled(r: FiledReturn): FiledReturn {
  return {
    id: r.id,
    orderId: r.orderId,
    status: r.status,
    reason: r.reason,
    createdAt: r.createdAt,
    items: r.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
  };
}

async function createReturnStep(
  orderId: string,
  items: ReturnFlowItem[],
  reason: string,
  since: string,
) {
  "use step";
  try {
    // A previous attempt may have filed the return before failing (e.g. a
    // timeout after the store saved it). Reuse it instead of filing twice.
    const { data: recent } = await getBackOfficeReturns({ from: since, limit: 100 });
    const existing = recent.find((r) => r.orderId === orderId && r.reason === reason);
    if (existing) {
      log(`✓ return already filed: ${existing.id} (${existing.status}); not filing again`);
      return toFiled(existing);
    }

    const filed = await createReturn({
      orderId,
      items: items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
      reason,
    });
    log(`✓ return filed: ${filed.id} (${filed.status})`);
    return toFiled(filed);
  } catch (err) {
    fatalOr(err, `Order ${orderId} was not found.`);
  }
}
