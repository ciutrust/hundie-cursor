import type { PeriodRange } from "@/lib/period";
import { isBookedOperatingExpense } from "@/lib/category-expense";
import { resolvedCategoryKind } from "@/lib/category-kind";
import { getCpaReviewCategoryIdSet, needsReviewCategory } from "@/lib/category-review";
import { createClient } from "@/lib/supabase/server";
import { pgError } from "@/lib/supabase/errors";
import { fetchLedgerExpenseLines } from "@/lib/queries/ledger-expense-lines";

export type EntityHomeStats = {
  slug: string;
  name: string;
  expenseTotal: number;
  transactionCount: number;
  unclassifiedCount: number;
  unclassifiedTotal: number;
  // Flow-split backlog (outflow = expenses, inflow = income) so the two cards each show the right
  // count + dollars — an all-income backlog no longer reads as "$0.00 to classify".
  unclassifiedExpenseCount: number;
  unclassifiedExpenseTotal: number;
  unclassifiedIncomeCount: number;
  unclassifiedIncomeTotal: number;
  topCategory: { name: string; total: number } | null;
  /** Operating income (kind = income), summed by magnitude — matches getIncomeSummary. */
  incomeTotal: number;
  /** incomeTotal − expenseTotal (per-entity P&L for the period). */
  netTotal: number;
  /** Top booked-expense categories (signed sums, positive only), largest first, at most 3. */
  topCategories: Array<{ name: string; total: number }>;
};

type EntityHomeTxn = {
  amount: number;
  classification: {
    entity_id: string;
    category_id: string | null;
    category?: { full_path: string; kind?: string | null } | null;
  };
};

async function fetchEntityPeriodTransactions(
  supabase: Awaited<ReturnType<typeof createClient>>,
  start: string,
  end: string,
  entityId?: string,
): Promise<EntityHomeTxn[]> {
  // Splits: source expense lines (split parents replaced by their legs, keyed on each leg's entity),
  // then group by entity in JS. entityId optional so the dashboard/sidebar fetch the whole period once.
  const lines = await fetchLedgerExpenseLines({ supabase, start, end, entityId });
  return lines.map((line) => ({
    amount: line.amount,
    classification: {
      entity_id: line.classification.entity_id,
      category_id: line.classification.category_id,
      category: line.classification.category
        ? {
            full_path: line.classification.category.full_path,
            kind: line.classification.category.kind,
          }
        : null,
    },
  }));
}

/** Exported for unit tests — the pure per-entity reducer behind every entity-home/dashboard card. */
export function buildStatsFromTransactions(
  slug: string,
  name: string,
  transactions: Array<{
    amount: number;
    classification: {
      category_id: string | null;
      category?: { full_path: string; kind?: string | null } | null;
    };
  }>,
  cpaReviewIds: Set<string>,
): EntityHomeStats {
  let expenseTotal = 0;
  let incomeTotal = 0;
  let unclassifiedCount = 0;
  let unclassifiedTotal = 0;
  let unclassifiedExpenseCount = 0;
  let unclassifiedExpenseTotal = 0;
  let unclassifiedIncomeCount = 0;
  let unclassifiedIncomeTotal = 0;
  const categoryTotals = new Map<string, number>();

  for (const tx of transactions) {
    const categoryPath = tx.classification.category?.full_path ?? null;
    const storedKind = tx.classification.category?.kind;
    const isReview = needsReviewCategory(tx.classification.category_id, cpaReviewIds);

    if (isReview) {
      unclassifiedCount += 1;
      const amount = Number(tx.amount);
      // Split by flow to match the Classify tabs (outflow = amount > 0, inflow = amount < 0; a
      // zero-amount row shows on neither tab, as in getEntityTransactions/getUnclassifiedFlowCounts).
      if (amount > 0) {
        unclassifiedExpenseCount += 1;
        unclassifiedExpenseTotal += amount;
        unclassifiedTotal += amount;
      } else if (amount < 0) {
        unclassifiedIncomeCount += 1;
        unclassifiedIncomeTotal += Math.abs(amount);
      }
      continue;
    }

    if (isBookedOperatingExpense(categoryPath, storedKind)) {
      // BUG-04: signed sum so a refund in an expense category nets its charge.
      expenseTotal += Number(tx.amount);
      if (categoryPath) {
        categoryTotals.set(categoryPath, (categoryTotals.get(categoryPath) ?? 0) + Number(tx.amount));
      }
    } else if (resolvedCategoryKind(categoryPath, storedKind) === "income") {
      // Income by category KIND, not amount sign, summed by magnitude so legacy positive rows and
      // new negative inflows both count — mirrors getIncomeSummary (lib/queries/income.ts).
      incomeTotal += Math.abs(Number(tx.amount));
    }
  }

  let topCategory: { name: string; total: number } | null = null;
  for (const [name, total] of categoryTotals.entries()) {
    if (!topCategory || total > topCategory.total) {
      topCategory = { name, total };
    }
  }

  // Positive-only (a category that netted ≤ 0 via refunds is not a "top expense"); stable sort keeps
  // insertion order on ties, matching topCategory's strict-greater tie-break above.
  const topCategories = [...categoryTotals.entries()]
    .map(([categoryName, total]) => ({ name: categoryName, total }))
    .filter((c) => c.total > 0)
    .sort((a, b) => b.total - a.total)
    .slice(0, 3);

  return {
    slug,
    name,
    expenseTotal,
    transactionCount: transactions.length,
    unclassifiedCount,
    unclassifiedTotal,
    unclassifiedExpenseCount,
    unclassifiedExpenseTotal,
    unclassifiedIncomeCount,
    unclassifiedIncomeTotal,
    topCategory,
    incomeTotal,
    netTotal: incomeTotal - expenseTotal,
    topCategories,
  };
}

export async function getEntityHomeStats(
  entitySlug: string,
  period: PeriodRange,
): Promise<EntityHomeStats | null> {
  const supabase = await createClient();
  const { data: entity, error } = await supabase
    .from("entities")
    .select("id, name, slug")
    .eq("slug", entitySlug)
    .eq("is_classifiable", true)
    .single();

  if (error || !entity) return null;

  const cpaReviewIds = await getCpaReviewCategoryIdSet(supabase);
  const transactions = await fetchEntityPeriodTransactions(
    supabase,
    period.start,
    period.end,
    entity.id,
  );

  return buildStatsFromTransactions(entity.slug, entity.name, transactions, cpaReviewIds);
}

export async function getAllEntityHomeStats(period: PeriodRange): Promise<EntityHomeStats[]> {
  const supabase = await createClient();
  const { data: entities, error } = await supabase
    .from("entities")
    .select("id, name, slug")
    .eq("is_classifiable", true)
    .order("display_order");

  // E1: throw a structured Error (not the raw PostgREST object, whose .message is often '' → the
  // ×463 unrecoverable "{ message: '' }" sidebar logs). Original error preserved as `cause`.
  if (error) throw pgError("entity-home entities", error);

  const cpaReviewIds = await getCpaReviewCategoryIdSet(supabase);

  // OPT-04: fetch the whole period ONCE (no entity filter) and group by entity in JS,
  // instead of running one ordered scan per entity. The global (transaction_date, id)
  // ordering preserves each entity's relative row order, so per-entity sums and the
  // topCategory tie-break are identical.
  const transactions = await fetchEntityPeriodTransactions(supabase, period.start, period.end);
  const byEntity = new Map<string, EntityHomeTxn[]>();
  for (const tx of transactions) {
    const eid = tx.classification.entity_id;
    const bucket = byEntity.get(eid);
    if (bucket) bucket.push(tx);
    else byEntity.set(eid, [tx]);
  }

  const stats = (entities ?? []).map((entity) =>
    buildStatsFromTransactions(
      entity.slug,
      entity.name,
      byEntity.get(entity.id) ?? [],
      cpaReviewIds,
    ),
  );

  return stats.sort(
    (a, b) => b.unclassifiedCount - a.unclassifiedCount || b.expenseTotal - a.expenseTotal,
  );
}

export type SidebarEntityNavItem = {
  slug: string;
  name: string;
  unclassifiedCount: number;
};

/**
 * Lightweight entity list + review-backlog counts for the sidebar (no full transaction scan).
 *
 * `injectedClient` lets a session-less caller (the weekly-digest cron, #1) pass a service-role client
 * so the counts run without a user session; UI callers omit it and get the request-scoped client.
 */
export async function getSidebarEntityNav(
  period: PeriodRange,
  injectedClient?: Awaited<ReturnType<typeof createClient>>,
): Promise<SidebarEntityNavItem[]> {
  const supabase = injectedClient ?? (await createClient());
  const { data: entities, error } = await supabase
    .from("entities")
    .select("id, name, slug")
    .eq("is_classifiable", true)
    .order("display_order");

  // E1: throw a structured Error (not the raw PostgREST object, whose .message is often '' → the
  // ×463 unrecoverable "{ message: '' }" sidebar logs). Original error preserved as `cause`.
  if (error) throw pgError("entity-home entities", error);

  const cpaReviewIds = [...(await getCpaReviewCategoryIdSet(supabase))];

  // C1: per-entity HEAD counts instead of scanning the entire YTD ledger on every sidebar render.
  // Backlog = rows with a null category OR a CPA-review ("Ask My Accountant") category, per entity,
  // in-period, excluding Plaid-reversed rows. Two indexed counts (null + AMA) mirror the exact,
  // production-proven top-level embedded-filter shape of countPersonalUncategorizedBacklog — the fake
  // harness can't exercise embedded `.is/.in` filters, so this is smoke-verified, not unit-tested.
  const counts = await Promise.all(
    (entities ?? []).map(async (entity) => {
      const base = () =>
        supabase
          .from("transactions")
          .select("id, classification:classifications!inner(entity_id, category_id)", {
            count: "exact",
            head: true,
          })
          .eq("classification.entity_id", entity.id)
          .is("plaid_removed_at", null)
          // Splits: a split parent is resolved (legs all categorized) — not backlog.
          .is("split_at", null)
          .gte("transaction_date", period.start)
          .lt("transaction_date", period.end);

      const nullRes = await base().is("classification.category_id", null);
      let unclassifiedCount = nullRes.count ?? 0;
      if (cpaReviewIds.length > 0) {
        const amaRes = await base().in("classification.category_id", cpaReviewIds);
        unclassifiedCount += amaRes.count ?? 0;
      }
      return { slug: entity.slug, name: entity.name, unclassifiedCount };
    }),
  );

  return counts.sort((a, b) => b.unclassifiedCount - a.unclassifiedCount);
}
