"use client";

/**
 * Return form for the client-side `openReturnForm` tool.
 *
 * The agent pauses on that tool call; this card collects the order ID and a
 * reason, then hands them back with `onSubmit` (wired to `addToolOutput`).
 * The agent then calls `returnOrder`, which looks up the order, notifies the
 * customer, pre-authorizes the refund, and files the return for the whole
 * order. Nothing is filed from here.
 */
import { useId, useState } from "react";
import { AlertCircle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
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
import type { OpenReturnFormInvocation } from "@/lib/agent";
import { RETURN_REASONS, type ReturnReason } from "@/lib/return-reasons";

export type ReturnFormResult = {
  submitted: boolean;
  orderId: string;
  reason: string;
};

type Props = {
  invocation: OpenReturnFormInvocation;
  onSubmit: (result: ReturnFormResult) => void;
};

// Same rules the server applies to returnOrder's input.
const ORDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MIN_OTHER_REASON = 5;

export function AgentReturnForm({ invocation, onSubmit }: Props) {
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
    return <SubmittedSummary result={invocation.output} />;
  }
  if (invocation.state !== "input-available") return null;

  return <ReturnForm initialOrderId={invocation.input.orderId ?? ""} onSubmit={onSubmit} />;
}

function FormSkeleton() {
  return (
    <div role="status" aria-label="Preparing the return form…" className="w-full">
      <div className="flex flex-col gap-3 rounded-lg border p-4">
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-8 w-1/2" />
      </div>
    </div>
  );
}

function ReturnForm({
  initialOrderId,
  onSubmit,
}: {
  initialOrderId: string;
  onSubmit: (result: ReturnFormResult) => void;
}) {
  const formId = useId();
  const [orderId, setOrderId] = useState(initialOrderId);
  const [orderTouched, setOrderTouched] = useState(false);
  const [reason, setReason] = useState<ReturnReason | "">("");
  const [otherReason, setOtherReason] = useState("");
  const [sent, setSent] = useState(false);

  const trimmedId = orderId.trim();
  const orderIdValid = ORDER_ID_PATTERN.test(trimmedId);
  const showOrderError = orderTouched && trimmedId !== "" && !orderIdValid;
  const finalReason = reason === "Other" ? otherReason.trim() : reason;
  const reasonValid = reason !== "" && (reason !== "Other" || finalReason.length >= MIN_OTHER_REASON);
  const canSubmit = orderIdValid && reasonValid && !sent;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSent(true);
    onSubmit({ submitted: true, orderId: trimmedId, reason: finalReason });
  };

  const cancel = () => {
    setSent(true);
    onSubmit({ submitted: false, orderId: trimmedId, reason: "" });
  };

  return (
    <form
      onSubmit={submit}
      className="flex w-full flex-col gap-4 rounded-lg border border-border bg-card p-4"
      aria-labelledby={`${formId}-title`}
      noValidate
    >
      <header className="flex items-center gap-2">
        <RotateCcw className="size-4 text-muted-foreground" aria-hidden="true" />
        <div>
          <h3 id={`${formId}-title`} className="text-sm font-medium">
            Return an order
          </h3>
          <p className="text-xs text-muted-foreground">All items in the order will be returned.</p>
        </div>
      </header>

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${formId}-order`} className="text-xs text-muted-foreground">
          Order ID
        </Label>
        <Input
          id={`${formId}-order`}
          value={orderId}
          onChange={(e) => setOrderId(e.currentTarget.value)}
          onBlur={() => setOrderTouched(true)}
          placeholder="e.g. 11111"
          autoComplete="off"
          maxLength={64}
          disabled={sent}
          aria-invalid={showOrderError || undefined}
          aria-describedby={showOrderError ? `${formId}-order-error` : undefined}
        />
        {showOrderError && (
          <p id={`${formId}-order-error`} className="text-xs text-destructive">
            Use letters, numbers, dashes or underscores only.
          </p>
        )}
      </div>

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

      <div className="flex justify-end gap-2 border-t pt-3">
        <Button type="button" size="sm" variant="ghost" onClick={cancel} disabled={sent}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!canSubmit}>
          Submit return
        </Button>
      </div>
    </form>
  );
}

function SubmittedSummary({ result }: { result: ReturnFormResult }) {
  if (!result.submitted) {
    return <p className="text-xs text-muted-foreground">Return form closed. Nothing was filed.</p>;
  }
  return (
    <div className="w-full rounded-lg border border-dashed border-border p-3 text-sm">
      <p className="text-xs font-medium text-muted-foreground">Return requested</p>
      <p>Order {result.orderId}</p>
      <p className="text-xs text-muted-foreground">Reason: {result.reason}</p>
    </div>
  );
}
