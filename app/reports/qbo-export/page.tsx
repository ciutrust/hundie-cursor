import Link from "next/link";
import { Suspense } from "react";
import { QboExportPanel } from "@/components/reports/qbo-export-panel";
import { ReportFilters } from "@/components/reports/report-filters";
import { DEFAULT_OWNER_CONTRIBUTION_ACCOUNT } from "@/lib/qbo/gbsl-map";
import { getQboExportPreview } from "@/lib/queries/qbo-export";
import { getClassifiableEntities } from "@/lib/queries/review";
import { activeMonthPeriod } from "@/lib/period";
import { parseReportPeriod } from "@/lib/reports/report-params";

type PageProps = {
  searchParams: Promise<{ month?: string; period?: string; at?: string; company?: string; credit?: string }>;
};

export default async function QboExportPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const period = parseReportPeriod(params, activeMonthPeriod());
  const company = params.company === "keller" ? "keller" : "gbsl";
  const creditAccount = params.credit?.trim() || DEFAULT_OWNER_CONTRIBUTION_ACCOUNT;
  const [entities, preview] = await Promise.all([
    getClassifiableEntities(),
    getQboExportPreview({ company, period, creditAccount }),
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-1">
          <p className="text-sm text-muted-foreground">
            <Link href="/reports" className="hover:text-foreground">
              Reports
            </Link>
          </p>
          <h1 className="text-3xl font-semibold tracking-tight">QuickBooks export</h1>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Recategorize rows QuickBooks already imported from its own bank feeds, and add a journal for GBSL charges
            paid on cards QuickBooks never sees. Hundie category names stay here; the file uses the mapped QBO accounts.
            Credit account for owner-paid rows: {creditAccount}.
          </p>
        </div>
        <Suspense fallback={null}>
          <ReportFilters period={period} entities={entities} showEntityFilter={false} />
        </Suspense>
      </div>

      <form className="flex flex-wrap items-end gap-3" method="get">
        <input type="hidden" name="period" value={period.type} />
        <input type="hidden" name="at" value={period.at} />
        <div className="space-y-1">
          <label htmlFor="qbo-company" className="text-sm font-medium">
            Company
          </label>
          <select
            id="qbo-company"
            name="company"
            defaultValue={company}
            className="flex h-12 rounded-md border border-border bg-card px-3 text-sm"
          >
            <option value="gbsl">GBSL</option>
            <option value="keller">Keller (account names only)</option>
          </select>
        </div>
        <div className="min-w-[16rem] flex-1 space-y-1">
          <label htmlFor="qbo-credit" className="text-sm font-medium">
            Owner contribution account
          </label>
          <input
            id="qbo-credit"
            name="credit"
            defaultValue={creditAccount}
            className="flex h-12 w-full rounded-md border border-border bg-card px-3 text-sm"
          />
        </div>
        <button type="submit" className="h-12 rounded-md border border-border px-4 text-sm font-medium">
          Update
        </button>
      </form>

      <QboExportPanel
        company={company}
        periodType={period.type}
        periodAt={period.at}
        periodLabel={period.label}
        creditAccount={creditAccount}
        schemaMissing={preview.schemaMissing}
        plan={preview.plan}
      />
    </div>
  );
}
