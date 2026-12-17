"use server";

import { ApiRequestError, getOrder } from "@/lib/api";
import { summarizeOrder } from "@/lib/tools";

export type ReturnFormOrder = ReturnType<typeof summarizeOrder>;

/**
 * Loads an order for the chat's return form when it isn't already in the
 * conversation. Returns the same customer-safe summary the agent sees (no
 * email), never raw API errors.
 */
export async function getOrderForReturnAction(
  orderId: string,
): Promise<{ ok: true; order: ReturnFormOrder } | { ok: false; error: string }> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(orderId)) {
    return { ok: false, error: "That order ID doesn't look right." };
  }
  try {
    return { ok: true, order: summarizeOrder(await getOrder(orderId)) };
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) {
      return { ok: false, error: `No order found with ID ${orderId}.` };
    }
    console.error("[order-actions] getOrderForReturnAction failed:", err);
    return { ok: false, error: "The order couldn't be loaded right now." };
  }
}
