import Link from "next/link";
import { BookOpen } from "lucide-react";
import { CategoryCreateForm, CategoryMappingList } from "@/components/categories/category-chart";
import { DESCRIPTIONS, KIND_INFO, KIND_ORDER } from "@/lib/category-descriptions";
import { listParentCategoryPostings } from "@/lib/queries/qbo-export";
import { getCategoriesForEntity, getClassifiableEntities } from "@/lib/queries/review";
import { formatCurrency } from "@/lib/utils";

type PageProps = { searchParams: Promise<{ entity?: string }> };

function pnlBadge(pnl: "income" | "expense" | "no" | "flag") {
  if (pnl === "income")
    return <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">P&L · income</span>;
  if (pnl === "expense")
    return <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[11px] font-medium text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">P&L · expense</span>;
  if (pnl === "flag")
    return <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[11px] font-medium text-rose-700 dark:bg-rose-950/50 dark:text-rose-300">spent · not deductible</span>;
  return <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">not P&L</span>;
}

export default async function CategoriesPage({ searchParams }: PageProps) {
  const { entity } = await searchParams;
  const entities = await getClassifiableEntities();
  const activeSlug = entity && entities.some((e) => e.slug === entity) ? entity : (entities[0]?.slug ?? "personal");
  const activeEntity = entities.find((e) => e.slug === activeSlug);

  // A5: under a stale/empty session (authenticated-only RLS) getClassifiableEntities() returns [],
  // so activeEntity is undefined. Guard before querying — `.eq("entity_id", "")` emits `entity_id=eq.`
  // → a live PostgREST 400. Render the empty state instead of firing a doomed request.
  const cats = activeEntity ? await getCategoriesForEntity(activeSlug) : [];
  const parentPostings = activeEntity ? await listParentCategoryPostings(activeEntity.id) : [];
  const qboCompany = activeSlug === "gbsl" || activeSlug === "keller" ? activeSlug : null;

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Reference</p>
        <div className="flex items-center gap-2">
          <BookOpen className="h-5 w-5 text-sky-500" />
          <h1 className="text-3xl font-semibold tracking-tight">Categories</h1>
        </div>
        <p className="text-sm text-muted-foreground">
          What each category means and whether it hits your P&L. Use this when you&apos;re unsure which to pick.
        </p>
      </div>

      <nav className="flex flex-wrap gap-2">
        {entities.map((e) => {
          const active = e.slug === activeSlug;
          return (
            <Link
              key={e.slug}
              href={`/categories?entity=${e.slug}`}
              className={`rounded-full border px-3 py-1 text-sm ${active ? "border-sky-500 bg-sky-50 font-medium text-sky-700 dark:bg-sky-950/40 dark:text-sky-300" : "border-border text-muted-foreground hover:bg-muted"}`}
            >
              {e.name}
            </Link>
          );
        })}
      </nav>

      {activeEntity ? (
        <CategoryCreateForm entityId={activeEntity.id} parents={cats.filter((category) => category.hasChildren || !category.parent_id)} />
      ) : null}

      {parentPostings.length > 0 ? (
        <section aria-labelledby="parent-postings" className="space-y-2">
          <h2 id="parent-postings" className="text-lg font-semibold">
            Posted on a parent category
          </h2>
          <p className="text-sm text-muted-foreground">
            These rows sit on a category that has children. Open Classify and turn on “On a parent category”, or move
            them to a child unless the parent is the QuickBooks account.
          </p>
          <ul className="divide-y divide-border rounded-lg border border-border bg-card text-sm">
            {parentPostings.map((row) => (
              <li key={row.id} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2">
                <span>
                  {row.date} · {row.description}
                  <span className="text-muted-foreground"> · {row.category}</span>
                </span>
                <span className="tabular-nums">{formatCurrency(row.amount)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Legend */}
      <div className="rounded-lg border border-border bg-card p-3">
        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">How the kinds map to your P&L</p>
        <ul className="grid gap-1.5 text-sm sm:grid-cols-2">
          {KIND_ORDER.map((k) => (
            <li key={k} className="flex items-start gap-2">
              {pnlBadge(KIND_INFO[k].pnl)}
              <span className="text-muted-foreground">
                <span className="font-medium text-foreground">{KIND_INFO[k].label}:</span> {KIND_INFO[k].blurb}
              </span>
            </li>
          ))}
        </ul>
      </div>

      {activeEntity ? (
        <CategoryMappingList
          entityId={activeEntity.id}
          qboCompany={qboCompany}
          rows={cats}
          descriptions={DESCRIPTIONS}
        />
      ) : null}
    </div>
  );
}
