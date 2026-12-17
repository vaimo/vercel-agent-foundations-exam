"use client";

/**
 * Return form for the client-side `selectReturnItems` tool.
 *
 * The agent pauses on that tool call; this card lets the shopper pick items,
 * quantities and a reason, then hands the selection back with `onSubmit`
 * (wired to `addToolOutput`). Order items come from the order already shown
 * in the conversation, or from a server action — never from the model — so
 * the form can't offer items that aren't in the order. The server validates
 * the selection again when the return is filed.
 */
import Image from "next/image";
import { useEffect, useId, useMemo, useState } from "react";
import { AlertCircle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { formatPrice } from "@/lib/format";
import type { SelectReturnItemsInvocation } from "@/lib/agent";
import { getOrderForReturnAction, type ReturnFormOrder } from "@/lib/order-actions";
import { RETURN_REASONS, type ReturnReason } from "@/lib/return-reasons";

export type ReturnSelection = {
  submitted: boolean;
  orderId: string;
  items: { productId: string; quantity: number }[];
  reason: string;
};

type Props = {
  invocation: SelectReturnItemsInvocation;
  /** Order summary already in the conversation, if the agent looked it up. */
  knownOrder?: ReturnFormOrder;
  onSubmit: (selection: ReturnSelection) => void;
};

const MIN_OTHER_REASON = 5;

export function AgentReturnForm({ invocation, knownOrder, onSubmit }: Props) {
  if (invocation.state === "input-streaming") {
    return <FormSkeleton />;
  }
  if (invocation.state === "output-error") {
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <AlertCircle className="size-3.5" aria-hidden="true" />
        The return form couldn&apos;t be completed.
      </p>
    );
  }
  if (invocation.state === "output-available") {
    return <SubmittedSummary selection={invocation.output} knownOrder={knownOrder} />;
  }
  if (invocation.state !== "input-available") return null;

  return (
    <ReturnFormLoader
      orderId={invocation.input.orderId}
      knownOrder={knownOrder}
      onSubmit={onSubmit}
    />
  );
}

function FormSkeleton() {
  return (
    <div role="status" aria-label="Preparing the return form…" className="w-full">
      <div className="flex flex-col gap-3 rounded-lg border p-4">
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-9 w-1/2" />
      </div>
    </div>
  );
}

function ReturnFormLoader({
  orderId,
  knownOrder,
  onSubmit,
}: {
  orderId: string;
  knownOrder?: ReturnFormOrder;
  onSubmit: (selection: ReturnSelection) => void;
}) {
  const [loaded, setLoaded] = useState<
    { ok: true; order: ReturnFormOrder } | { ok: false; error: string } | null
  >(knownOrder ? { ok: true, order: knownOrder } : null);

  useEffect(() => {
    if (loaded) return;
    let cancelled = false;
    getOrderForReturnAction(orderId)
      .then((result) => !cancelled && setLoaded(result))
      .catch(() => !cancelled && setLoaded({ ok: false, error: "The order couldn't be loaded right now." }));
    return () => {
      cancelled = true;
    };
  }, [loaded, orderId]);

  const cancel = () => onSubmit({ submitted: false, orderId, items: [], reason: "" });

  if (!loaded) return <FormSkeleton />;
  if (!loaded.ok) {
    return (
      <div className="flex w-full flex-col items-start gap-2 rounded-lg border p-4 text-sm" role="alert">
        <span className="flex items-center gap-2">
          <AlertCircle className="size-4 text-destructive" aria-hidden="true" />
          {loaded.error}
        </span>
        <Button size="sm" variant="outline" onClick={cancel}>
          Close
        </Button>
      </div>
    );
  }
  return <ReturnForm order={loaded.order} onSubmit={onSubmit} onCancel={cancel} />;
}

function ReturnForm({
  order,
  onSubmit,
  onCancel,
}: {
  order: ReturnFormOrder;
  onSubmit: (selection: ReturnSelection) => void;
  onCancel: () => void;
}) {
  const formId = useId();
  // productId -> selected quantity (absent = not selected)
  const [selected, setSelected] = useState<Record<string, number>>(() =>
    order.items.length === 1 ? { [order.items[0].productId]: order.items[0].quantity } : {},
  );
  const [reason, setReason] = useState<ReturnReason | "">("");
  const [otherReason, setOtherReason] = useState("");
  const [sent, setSent] = useState(false);

  const chosen = Object.entries(selected).map(([productId, quantity]) => ({ productId, quantity }));
  const finalReason = reason === "Other" ? otherReason.trim() : reason;
  const reasonValid = reason !== "" && (reason !== "Other" || finalReason.length >= MIN_OTHER_REASON);
  const canSubmit = chosen.length > 0 && reasonValid && !sent;

  const refundEstimate = useMemo(
    () =>
      order.items.reduce(
        (sum, item) => sum + (selected[item.productId] ?? 0) * item.unitPrice,
        0,
      ),
    [order.items, selected],
  );

  const toggle = (productId: string, max: number, checked: boolean) =>
    setSelected((prev) => {
      const next = { ...prev };
      if (checked) next[productId] = max;
      else delete next[productId];
      return next;
    });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSent(true);
    onSubmit({ submitted: true, orderId: order.id, items: chosen, reason: finalReason });
  };

  return (
    <form
      onSubmit={submit}
      className="flex w-full flex-col gap-4 rounded-lg border border-border bg-card p-4"
      aria-labelledby={`${formId}-title`}
    >
      <header className="flex items-center gap-2">
        <RotateCcw className="size-4 text-muted-foreground" aria-hidden="true" />
        <div>
          <h3 id={`${formId}-title`} className="text-sm font-medium">
            Return items from order {order.id}
          </h3>
          <p className="text-xs text-muted-foreground">Choose what to send back and why.</p>
        </div>
      </header>

      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="mb-2 text-xs font-medium text-muted-foreground">Items</legend>
        {order.items.map((item) => {
          const checkboxId = `${formId}-${item.productId}`;
          const isChecked = item.productId in selected;
          return (
            <div
              key={item.productId}
              className="flex items-center gap-3 rounded-md border border-border p-2 has-[button[data-state=checked]]:border-foreground/30"
            >
              <Checkbox
                id={checkboxId}
                checked={isChecked}
                onCheckedChange={(c) => toggle(item.productId, item.quantity, c === true)}
                disabled={sent}
              />
              <div className="relative size-10 shrink-0 overflow-hidden rounded-md bg-secondary">
                {item.image && <Image src={item.image} alt="" fill sizes="40px" className="object-cover" />}
              </div>
              <Label htmlFor={checkboxId} className="min-w-0 flex-1 flex-col items-start gap-0.5 font-normal">
                <span className="line-clamp-2 w-full text-sm">{item.name}</span>
                <span className="text-xs text-muted-foreground">
                  {formatPrice(item.unitPrice, order.currency)} · ordered {item.quantity}
                </span>
              </Label>
              {isChecked && item.quantity > 1 && (
                <Select
                  value={String(selected[item.productId])}
                  onValueChange={(v) =>
                    setSelected((prev) => ({ ...prev, [item.productId]: Number(v) }))
                  }
                  disabled={sent}
                >
                  <SelectTrigger size="sm" className="w-16" aria-label={`Quantity of ${item.name} to return`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: item.quantity }, (_, i) => i + 1).map((q) => (
                      <SelectItem key={q} value={String(q)} className="cursor-pointer">
                        {q}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          );
        })}
      </fieldset>

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${formId}-reason`} className="text-xs text-muted-foreground">
          Reason
        </Label>
        <Select value={reason} onValueChange={(v) => setReason(v as ReturnReason)} disabled={sent}>
          <SelectTrigger id={`${formId}-reason`} className="w-full">
            <SelectValue placeholder="Select a reason" />
          </SelectTrigger>
          <SelectContent>
            {RETURN_REASONS.map((r) => (
              <SelectItem key={r} value={r} className="cursor-pointer">
                {r}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {reason === "Other" && (
          <Input
            aria-label="Describe the reason for the return"
            placeholder="Tell us a bit more"
            value={otherReason}
            onChange={(e) => setOtherReason(e.currentTarget.value)}
            maxLength={500}
            disabled={sent}
          />
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {chosen.length > 0
            ? `Item value: ${formatPrice(refundEstimate, order.currency)}`
            : "Select at least one item"}
        </span>
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={sent}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={!canSubmit}>
            Submit return
          </Button>
        </div>
      </div>
    </form>
  );
}

function SubmittedSummary({
  selection,
  knownOrder,
}: {
  selection: ReturnSelection;
  knownOrder?: ReturnFormOrder;
}) {
  if (!selection.submitted) {
    return <p className="text-xs text-muted-foreground">Return form closed. Nothing was filed.</p>;
  }
  const names = new Map(knownOrder?.items.map((i) => [i.productId, i.name]));
  return (
    <div className="w-full rounded-lg border border-dashed border-border p-3 text-sm">
      <p className="mb-1 text-xs font-medium text-muted-foreground">
        Return details sent for order {selection.orderId}
      </p>
      <ul className="list-inside list-disc">
        {selection.items.map((i) => (
          <li key={i.productId}>
            {i.quantity} × {names.get(i.productId) ?? i.productId}
          </li>
        ))}
      </ul>
      <p className="mt-1 text-xs text-muted-foreground">Reason: {selection.reason}</p>
    </div>
  );
}
