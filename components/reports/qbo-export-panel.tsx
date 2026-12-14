"use client";

import { useState, useTransition } from "react";
import { recordQboExport } from "@/lib/actions/qbo";
import type { ExportPlan } from "@/lib/qbo/export-plan";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/lib/utils";

function download(filename: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function QboExportPanel({
  company,
  periodType,
  periodAt,
  periodLabel,
  creditAccount,
  schemaMissing,
  plan,
}: {
  company: string;
  periodType: string;
  periodAt: string;
  periodLabel: string;
  creditAccount: string;
  schemaMissing: boolean;
  plan: ExportPlan;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [files, setFiles] = useState<{ recategorize: string; journal: string } | null>(null);
  const [acknowledgeSplits, setAcknowledgeSplits] = useState(false);
  const needsSplitAck = plan.splitAfterExport.length > 0;
  const blocked = plan.blockers.length > 0 || schemaMissing || (needsSplitAck && !acknowledgeSplits);

  function exportFiles() {
    setError(null);
    startTransition(async () => {
      const result = await recordQboExport({
        company,
        periodType,
        periodAt,
        creditAccount,
        acknowledgeSplitReplacements: acknowledgeSplits,
      });
      if ("error" in result) {
        setError(result.error ?? "Export failed");
        return;
      }
      const recategorize = result.recategorizeCsv;
      const journal = result.journalCsv;
      setFiles({ recategorize, journal });
      download(`qbo-recategorize-${company}-${periodAt}.csv`, recategorize);
      window.setTimeout(() => download(`qbo-journal-${company}-${periodAt}.csv`, journal), 300);
    });
  }

  return (
    <div className="space-y-4">
      {schemaMissing ? (
        <p className="rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950" role="status">
          The QuickBooks tables are not in the database yet. Apply{" "}
          <code>20261214120000_gbsl_loan_kinds_and_bhg_rename.sql</code> and{" "}
          <code>20261214121000_qbo_mappings_accounts_and_links.sql</code> before exporting.
        </p>
      ) : null}

      <dl className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-border bg-card p-3">
          <dt className="text-xs text-muted-foreground">Recategorize</dt>
          <dd className="text-2xl font-semibold tabular-nums">{plan.recategorize.length}</dd>
        </div>
        <div className="rounded-lg border border-border bg-card p-3">
          <dt className="text-xs text-muted-foreground">Owner-paid journals</dt>
          <dd className="text-2xl font-semibold tabular-nums">{plan.journal.length / 2}</dd>
        </div>
        <div className="rounded-lg border border-border bg-card p-3">
          <dt className="text-xs text-muted-foreground">Already exported</dt>
          <dd className="text-2xl font-semibold tabular-nums">{plan.alreadyExported}</dd>
        </div>
      </dl>

      {plan.warnings.map((warning) => (
        <p key={warning} className="text-sm text-muted-foreground">
          {warning}
        </p>
      ))}
      {plan.skipped.length > 0 ? (
        <ul className="text-sm text-muted-foreground">
          {plan.skipped.map((row) => (
            <li key={row.reason}>
              {row.count} {row.reason}
            </li>
          ))}
        </ul>
      ) : null}

      {needsSplitAck ? (
        <div role="alert" className="space-y-2 rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">
          <p className="font-medium">Already exported, then split</p>
          <p>
            These charges went to QuickBooks as one line. They were split afterward. Remove that earlier QuickBooks
            line before importing this file, or the amount is booked twice.
          </p>
          <ul>
            {plan.splitAfterExport.map((row) => (
              <li key={`${row.transactionId}-${row.amount}`}>
                {row.date} · {row.payee} · {formatCurrency(row.amount)}
              </li>
            ))}
          </ul>
          <label className="flex min-h-12 items-center gap-2">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={acknowledgeSplits}
              onChange={(event) => setAcknowledgeSplits(event.target.checked)}
            />
            I removed the earlier QuickBooks lines
          </label>
        </div>
      ) : null}

      {plan.blockers.length > 0 ? (
        <div role="alert" className="space-y-2 rounded-lg border border-destructive/40 bg-card p-3">
          <p className="font-medium">Export is blocked</p>
          <p className="text-sm text-muted-foreground">
            Map these categories, mark them skip on export, or reclassify the rows. Needs-accountant categories stay
            off the file until the accountant names the QBO account.
          </p>
          <ul className="text-sm">
            {plan.blockers.map((blocker) => (
              <li key={`${blocker.status}-${blocker.categoryPath}`}>
                {blocker.categoryPath} · {blocker.status === "needs_accountant" ? "needs accountant" : "unmapped"} ·{" "}
                {blocker.count} · {formatCurrency(blocker.amount)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <Button type="button" onClick={exportFiles} disabled={pending || blocked}>
        {pending ? "Exporting…" : `Export ${periodLabel}`}
      </Button>
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {files ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => download(`qbo-recategorize-${company}-${periodAt}.csv`, files.recategorize)}>
            Download recategorize CSV again
          </Button>
          <Button type="button" variant="outline" onClick={() => download(`qbo-journal-${company}-${periodAt}.csv`, files.journal)}>
            Download journal CSV again
          </Button>
        </div>
      ) : null}
    </div>
  );
}
