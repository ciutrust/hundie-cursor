"use client";

import { useEffect, useState, useTransition } from "react";
import { applyLoanSplit, previewLoanSplit } from "@/lib/actions/qbo";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatCurrency } from "@/lib/utils";

const MEMORY_KEY = "hundie.loanSplit.lender";

export function LoanSplitDialog({
  transactionId,
  entitySlug,
  description,
  onClose,
}: {
  transactionId: string;
  entitySlug: string;
  description: string;
  onClose: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [interest, setInterest] = useState("");
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewLoanSplit>> | null>(null);

  useEffect(() => {
    let cancelled = false;
    previewLoanSplit(transactionId).then((result) => {
      if (cancelled) return;
      setPreview(result);
      if ("suggestedInterest" in result && result.suggestedInterest != null) {
        setInterest(String(result.suggestedInterest));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [transactionId]);

  const ready = preview && "success" in preview && preview.success ? preview : null;
  const principal =
    ready && interest.trim()
      ? Math.round((Math.abs(ready.amount) - Math.abs(Number(interest))) * 100) / 100
      : null;

  function save() {
    if (!ready) return;
    setError(null);
    startTransition(async () => {
      const result = await applyLoanSplit({
        transactionId,
        entityId: ready.entityId,
        entitySlug,
        principalCategoryId: ready.principalCategoryId,
        interestCategoryId: ready.interestCategoryId,
        interestAmount: Number(interest),
      });
      if ("error" in result && result.error) {
        setError(result.error);
        return;
      }
      window.localStorage.setItem(MEMORY_KEY, `${ready.lenderLabel}|${ready.principalPath}`);
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Split loan payment</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {preview && "error" in preview && preview.error ? (
          <p className="text-sm text-destructive" role="alert">
            {preview.error}
          </p>
        ) : null}
        {ready ? (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <p className="text-sm">
              {ready.lenderLabel}. Principal goes to {ready.principalPath}. Interest goes to {ready.interestPath}.
            </p>
            {ready.liabilityName ? (
              <p className="text-sm text-muted-foreground">
                {ready.liabilityName}
                {ready.liabilityBalance != null ? ` · balance ${formatCurrency(ready.liabilityBalance)}` : ""}
                {ready.liabilityRate != null ? ` · ${ready.liabilityRate}%` : ""}. Suggested interest is one month at
                that rate, not a payoff quote.
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">No rate and balance on file, so enter the interest from the statement.</p>
            )}
            <div className="space-y-1">
              <Label htmlFor="loan-interest">Interest amount</Label>
              <Input
                id="loan-interest"
                name="interest"
                inputMode="decimal"
                value={interest}
                onChange={(event) => setInterest(event.target.value)}
                required
              />
            </div>
            <p className="text-sm">
              Payment {formatCurrency(Math.abs(ready.amount))}
              {principal != null && Number.isFinite(principal) ? ` · principal ${formatCurrency(principal)}` : ""}
            </p>
            {error ? (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending}>
                {pending ? "Splitting…" : "Split payment"}
              </Button>
            </DialogFooter>
          </form>
        ) : preview ? null : (
          <p className="text-sm text-muted-foreground">Looking up the loan…</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
