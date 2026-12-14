import type { PeriodRange } from "@/lib/period";
import { countsAsExpense, isBookedOperatingExpense } from "@/lib/category-expense";
import {
  getCpaReviewCategoryIdSet,
  isCpaReviewCategory,
  needsReviewCategory,
  reviewBacklogOrClause,
} from "@/lib/category-review";
import { createClient } from "@/lib/supabase/server";
import type { MonthCloseCell } from "@/lib/month-close";
import { getAiPreclassifiedCount } from "@/lib/queries/ai-suggestions";
import { fetchPeriodTransactions } from "@/lib/queries/fetch-period-transactions";
import { fetchLedgerExpenseLines } from "@/lib/queries/ledger-expense-lines";
import { fetchOrphanCountsByEntityMonth, UNASSIGNED_ENTITY_KEY } from "@/lib/queries/orphans";
import { fetchChangedTransactionIds } from "@/lib/queries/transaction-history";
import type { CategoryGroup, EntitySummary, MonthlyCategoryRow, MonthlyEntityRow, ReviewDashboardStats, TransactionSplitLeg, TransactionWithDetails } from "@/lib/types/database";
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunk } from "@/lib/supabase/chunk";
import { mentionsMissingColumn } from "@/lib/supabase/errors";
const TRANSACTION_CLASSIFICATION_COLUMNS = `
    id,
    entity_id,
    category_id,
    classified_at,
    classified_by,
    notes,
    transaction_id`;

export const TRANSACTION_SELECT = `
  id,
  transaction_date,
  amount,
  description,
  vendor,
  split_at,
  account:accounts!inner(id, display_name, slug, account_type),
  classification:classifications!inner(${TRANSACTION_CLASSIFICATION_COLUMNS},
    entity:entities!inner(id, name, slug),
    category:categories(id, full_path)
  )
`;

/** Includes paid_account_id. Used only after that column exists (QBO migration). */
const TRANSACTION_SELECT_WITH_PAID_CARD = `
  id,
  transaction_date,
  amount,
  description,
  vendor,
  split_at,
  account:accounts!inner(id, display_name, slug, account_type),
  classification:classifications!inner(${TRANSACTION_CLASSIFICATION_COLUMNS},
    paid_account_id,
    entity:entities!inner(id, name, slug),
    category:categories(id, full_path)
  )
`;

type SummaryTransaction = {
  id: string;
  amount: number;
  classification: {
    entity_id: string;
    category_id: string | null;
    category?: { full_path: string; kind?: string | null } | null;
  };
};

async function fetchPeriodSummaryTransactions(
  supabase: Awaited<ReturnType<typeof createClient>>,
  start: string,
  end: string,
  options?: { entityId?: string },
): Promise<SummaryTransaction[]> {
  // Splits: source expense lines (split parents replaced by their legs, keyed on each leg's own
  // entity) so a leg lands in its entity's summary. Mapped down to the summary shape.
  const lines = await fetchLedgerExpenseLines({ supabase, start, end, entityId: options?.entityId });
  return lines.map((line) => ({
    id: line.legId ?? line.id,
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

export async function fetchPeriodTransactionDetails(
  supabase: Awaited<ReturnType<typeof createClient>>,
  start: string,
  end: string,
  options?: { entityId?: string; categoryId?: string; accountIds?: string[]; maxRows?: number },
): Promise<TransactionWithDetails[]> {
  // OPT-08: descending order is load-bearing — getEntityTransactions returns this array to the UI.
  // Splits: the review LIST shows split parents (as "Split" rows so they can be edited), so it opts
  // OUT of the default split-parent exclusion. Split parents are then hydrated + kept out of the
  // category-group totals in getEntityTransactions.
  // Every filter is optional, so passing ONLY accountIds gives a cross-entity, by-account fetch
  // (what the /transactions browser needs — "these cards, this window, whatever entity they're in").
  const run = (select: string) =>
    fetchPeriodTransactions<TransactionWithDetails>({
      supabase,
      select,
      start,
      end,
      entityId: options?.entityId,
      categoryId: options?.categoryId,
      accountIds: options?.accountIds,
      order: "desc",
      excludeSplitParents: false,
      maxRows: options?.maxRows,
    });
  try {
    return await run(TRANSACTION_SELECT_WITH_PAID_CARD);
  } catch (error) {
    // paid_account_id arrives with the QBO migration. Classify still loads before it is applied.
    if (error instanceof Error && mentionsMissingColumn({ message: error.message }, "paid_account_id")) {
      return run(TRANSACTION_SELECT);
    }
    throw error;
  }
}

/** Attach `splits` (transaction_splits legs) to any split parents in the list, for row rendering. */
export async function hydrateTransactionSplits(
  supabase: Awaited<ReturnType<typeof createClient>>,
  transactions: TransactionWithDetails[],
): Promise<void> {
  // Legs only exist on split parents (split_at set), so scanning the other 99% of ids is wasted
  // round trips - most windows have zero splits and skip the query entirely. The `in` guard matters:
  // if a caller's select ever omits split_at, undefined would filter EVERY id and silently strip
  // splits from the UI, so unknown rows fall back to the hydrate-everything behavior instead.
  const candidates = transactions.every((t) => "split_at" in t)
    ? transactions.filter((t) => t.split_at != null)
    : transactions;
  const ids = candidates.map((t) => t.id);
  if (ids.length === 0) return;
  const db = supabase as unknown as SupabaseClient;
  const byTx = new Map<string, TransactionSplitLeg[]>();
  for (const idChunk of chunk(ids, 200)) {
    const { data, error } = await db
      .from("transaction_splits")
      .select(
        "id, transaction_id, entity_id, category_id, amount, entity:entities(slug, name), category:categories(full_path)",
      )
      .in("transaction_id", idChunk);
    if (error) throw error;
    for (const row of (data ?? []) as unknown as Array<{
      id: string;
      transaction_id: string;
      entity_id: string;
      category_id: string | null;
      amount: number | string;
      entity: { slug: string; name: string } | null;
      category: { full_path: string } | null;
    }>) {
      const list = byTx.get(row.transaction_id) ?? [];
      list.push({
        id: row.id,
        entity_id: row.entity_id,
        entity_slug: row.entity?.slug ?? "",
        entity_name: row.entity?.name ?? "",
        category_id: row.category_id,
        category_full_path: row.category?.full_path ?? null,
        amount: Number(row.amount),
      });
      byTx.set(row.transaction_id, list);
    }
  }
  for (const t of transactions) {
    const legs = byTx.get(t.id);
    if (legs && legs.length > 0) t.splits = legs;
  }
}

function isNullCategory(categoryId: string | null | undefined) {
  return !categoryId;
}

function isAmaCategory(categoryId: string | null | undefined, cpaReviewIds: Set<string>) {
  return categoryId != null && cpaReviewIds.has(categoryId);
}

export function buildReviewDashboardStats(
  summaries: EntitySummary[],
  transactions: Array<{ classification: { category_id: string | null } }>,
  cpaReviewIds: Set<string>,
  aiPreclassifiedCount = 0,
): ReviewDashboardStats {
  const entitySummaries = summaries.filter((summary) => summary.slug !== "unclassified");
  const grandTotal = entitySummaries.reduce((sum, summary) => sum + summary.total, 0);
  const previousGrandTotal = entitySummaries.reduce(
    (sum, summary) => sum + (summary.previousMonthTotal ?? 0),
    0,
  );
  const totalTransactions = entitySummaries.reduce((sum, summary) => sum + summary.transactionCount, 0);
  const unclassifiedCount = transactions.filter((tx) => isNullCategory(tx.classification.category_id)).length;
  const amaCount = transactions.filter((tx) =>
    isAmaCategory(tx.classification.category_id, cpaReviewIds),
  ).length;
  const taxReady = entitySummaries.filter((summary) => summary.unclassifiedCount === 0);

  return {
    grandTotal,
    previousGrandTotal,
    totalTransactions,
    unclassifiedCount,
    amaCount,
    aiPreclassifiedCount,
    taxReadyCount: taxReady.length,
    taxReadyNames: taxReady.map((summary) => summary.name.split(",")[0]?.trim() ?? summary.name),
    classifiableEntityCount: entitySummaries.length,
  };
}

export async function getClassifiableEntities() {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("entities")
    .select("id, name, slug, display_order")
    .eq("is_classifiable", true)
    .order("display_order");

  if (error) throw error;
  return data ?? [];
}

export type CategorizationProgress = {
  total: number;
  categorized: number;
  aiAccepted: number;
  aiAcceptRate: number | null;
  deterministicAccepted: number;
};

/** Cumulative, all-time categorization progress + how much came from accepting suggestions. */
export async function getCategorizationProgress(): Promise<CategorizationProgress> {
  const supabase = await createClient();

  // C8: grouped HEAD counts instead of streaming the entire (unbounded, append-only) suggestion_events
  // table on every /review load. Each predicate mirrors the old JS counter exactly.
  const DETERMINISTIC = ["qb_training", "confirmed_history", "blended", "amount_match"];
  const [
    { count: total },
    { count: categorized },
    { count: aiAcc },
    { count: aiRej },
    { count: detAcc },
  ] = await Promise.all([
    supabase.from("classifications").select("id", { count: "exact", head: true }),
    supabase.from("classifications").select("id", { count: "exact", head: true }).not("category_id", "is", null),
    supabase.from("suggestion_events").select("id", { count: "exact", head: true }).eq("suggestion_source", "ai_llm").eq("event_type", "accept"),
    supabase.from("suggestion_events").select("id", { count: "exact", head: true }).eq("suggestion_source", "ai_llm").eq("event_type", "reject"),
    supabase.from("suggestion_events").select("id", { count: "exact", head: true }).eq("event_type", "accept").in("suggestion_source", DETERMINISTIC),
  ]);

  const aiAccepted = aiAcc ?? 0;
  const aiRejected = aiRej ?? 0;
  return {
    total: total ?? 0,
    categorized: categorized ?? 0,
    aiAccepted,
    aiAcceptRate: aiAccepted + aiRejected > 0 ? aiAccepted / (aiAccepted + aiRejected) : null,
    deterministicAccepted: detAcc ?? 0,
  };
}

function buildEntitySummaries(
  entities: Array<{ id: string; name: string; slug: string }>,
  transactions: SummaryTransaction[],
  previousTransactions: SummaryTransaction[],
  cpaReviewIds: Set<string>,
): EntitySummary[] {
  const summaries = entities.map((entity) => {
    const entityTransactions = transactions.filter(
      (tx) => tx.classification.entity_id === entity.id,
    );
    const previousEntityTransactions = previousTransactions.filter(
      (tx) => tx.classification.entity_id === entity.id,
    );
    // BUG-04/QA-01: book by category kind (sign-independent) + SIGNED sum so a refund
    // in an expense category nets its charge. Routes through the single shared predicate
    // so /review and /reports agree. (Refunds > charges may make this legitimately negative.)
    const expenseTotal = entityTransactions
      .filter((tx) => isBookedOperatingExpense(tx.classification.category?.full_path, tx.classification.category?.kind))
      .reduce((sum, tx) => sum + Number(tx.amount), 0);
    const previousExpenseTotal = previousEntityTransactions
      .filter((tx) => isBookedOperatingExpense(tx.classification.category?.full_path, tx.classification.category?.kind))
      .reduce((sum, tx) => sum + Number(tx.amount), 0);

    // NOTE: once refunds net (above), grossTotal (positive-only) no longer equals
    // expenseTotal + excludedTotal + unclassifiedTotal. grossTotal reconciles the
    // POSITIVE buckets; expenseTotal is the NET P&L number. This is correct.
    const positive = entityTransactions.filter((tx) => Number(tx.amount) > 0);
    const grossTotal = positive.reduce((sum, tx) => sum + Number(tx.amount), 0);
    const excludedTotal = positive
      .filter(
        (tx) =>
          !needsReviewCategory(tx.classification.category_id, cpaReviewIds) &&
          !countsAsExpense(tx.classification.category?.full_path, tx.classification.category?.kind),
      )
      .reduce((sum, tx) => sum + Number(tx.amount), 0);
    const unclassifiedTotal = positive
      .filter((tx) => needsReviewCategory(tx.classification.category_id, cpaReviewIds))
      .reduce((sum, tx) => sum + Number(tx.amount), 0);

    return {
      slug: entity.slug,
      name: entity.name,
      total: expenseTotal,
      previousMonthTotal: previousEntityTransactions.length > 0 ? previousExpenseTotal : 0,
      transactionCount: entityTransactions.length,
      unclassifiedCount: entityTransactions.filter(
        (tx) =>
          needsReviewCategory(tx.classification.category_id, cpaReviewIds) && Number(tx.amount) > 0,
      ).length,
      grossTotal,
      excludedTotal,
      unclassifiedTotal,
    };
  });

  const reviewTransactions = transactions.filter((tx) =>
    needsReviewCategory(tx.classification.category_id, cpaReviewIds),
  );
  const previousReviewTransactions = previousTransactions.filter((tx) =>
    needsReviewCategory(tx.classification.category_id, cpaReviewIds),
  );

  const unclassifiedTotal = reviewTransactions
    .filter((tx) => Number(tx.amount) > 0)
    .reduce((sum, tx) => sum + Number(tx.amount), 0);

  const unclassifiedCount = reviewTransactions.length;
  const previousUnclassifiedTotal = previousReviewTransactions
    .filter((tx) => Number(tx.amount) > 0)
    .reduce((sum, tx) => sum + Number(tx.amount), 0);

  summaries.push({
    slug: "unclassified",
    name: "Review backlog",
    total: unclassifiedTotal,
    previousMonthTotal: previousUnclassifiedTotal,
    transactionCount: unclassifiedCount,
    unclassifiedCount: unclassifiedCount,
    grossTotal: unclassifiedTotal,
    excludedTotal: 0,
    unclassifiedTotal,
  });

  return summaries;
}

export async function getEntitySummaries(period: PeriodRange): Promise<EntitySummary[]> {
  const supabase = await createClient();
  const { start, end, compareStart, compareEnd } = period;

  const [cpaReviewIds, entitiesResult, transactions, previousTransactions] = await Promise.all([
    getCpaReviewCategoryIdSet(supabase),
    supabase.from("entities").select("id, name, slug, display_order").eq("is_classifiable", true).order("display_order"),
    fetchPeriodSummaryTransactions(supabase, start, end),
    fetchPeriodSummaryTransactions(supabase, compareStart, compareEnd),
  ]);

  if (entitiesResult.error) throw entitiesResult.error;

  return buildEntitySummaries(entitiesResult.data ?? [], transactions, previousTransactions, cpaReviewIds);
}

export async function getReviewDashboardStats(
  period: PeriodRange,
): Promise<ReviewDashboardStats & { summaries: EntitySummary[] }> {
  const supabase = await createClient();
  const { start, end, compareStart, compareEnd } = period;

  // OPT-05: fetch the current period ONCE and reuse it for both the per-entity summaries
  // and the dashboard counts (the old code fetched it twice, plus cpaReviewIds twice).
  const [cpaReviewIds, entitiesResult, transactions, previousTransactions, aiPreclassifiedCount] =
    await Promise.all([
      getCpaReviewCategoryIdSet(supabase),
      supabase.from("entities").select("id, name, slug, display_order").eq("is_classifiable", true).order("display_order"),
      fetchPeriodSummaryTransactions(supabase, start, end),
      fetchPeriodSummaryTransactions(supabase, compareStart, compareEnd),
      getAiPreclassifiedCount(),
    ]);

  if (entitiesResult.error) throw entitiesResult.error;

  const summaries = buildEntitySummaries(
    entitiesResult.data ?? [],
    transactions,
    previousTransactions,
    cpaReviewIds,
  );

  return {
    ...buildReviewDashboardStats(summaries, transactions, cpaReviewIds, aiPreclassifiedCount),
    summaries,
  };
}

export async function getTotalBacklogCount(): Promise<number> {
  const supabase = await createClient();
  const cpaReviewIds = await getCpaReviewCategoryIdSet(supabase);

  // BUG-14/OPT-06: push the predicate into SQL with a head/count aggregate instead of
  // streaming the entire transactions table into Node just to count it.
  const { count, error } = await supabase
    .from("transactions")
    .select("id, classification:classifications!inner(category_id)", { count: "exact", head: true })
    // C4: a Plaid-reversed charge is not backlog to clear — exclude it from the count.
    .is("plaid_removed_at", null)
    // Splits: a split parent is resolved (its legs are all categorized) — not backlog.
    .is("split_at", null)
    .or(reviewBacklogOrClause(cpaReviewIds));

  if (error) throw error;
  return count ?? 0;
}

export async function getDormantEntities() {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("entities")
    .select("name, slug, status")
    .eq("is_classifiable", false)
    .order("display_order");

  if (error) throw error;
  return data ?? [];
}

type MatrixTransaction = {
  id: string;
  amount: number;
  transaction_date: string;
  classification: {
    entity_id: string;
    category_id: string | null;
    category?: { id: string; full_path: string; kind?: string | null } | null;
  };
};

function monthFromDate(date: string) {
  return Number(date.slice(5, 7));
}

async function fetchYearMatrixTransactions(year: number, entityId?: string): Promise<MatrixTransaction[]> {
  const supabase = await createClient();
  // Splits: source expense lines over [year, year+1) so a split parent is replaced by its legs
  // (each carrying the parent's date for month bucketing + the leg's entity/category). Mapped to the
  // matrix shape; leg ids keep rows distinct.
  const lines = await fetchLedgerExpenseLines({
    supabase,
    start: `${year}-01-01`,
    end: `${year + 1}-01-01`,
    entityId,
  });
  return lines.map((line) => ({
    id: line.legId ?? line.id,
    amount: line.amount,
    transaction_date: line.transaction_date,
    classification: {
      entity_id: line.classification.entity_id,
      category_id: line.classification.category_id,
      category: line.classification.category,
    },
  }));
}

export function buildMonthlyRow(
  slug: string,
  name: string,
  transactions: MatrixTransaction[],
  options?: { isUnclassified?: boolean; expenseOnly?: boolean },
): MonthlyEntityRow {
  const months: Record<number, number> = {};
  const monthCounts: Record<number, number> = {};
  let ytd = 0;
  let ytdCount = 0;

  for (const tx of transactions) {
    if (options?.expenseOnly) {
      // Expense row: book by category kind (sign-independent) + SIGNED sum so refunds net (BUG-04).
      // AMA is a review category → excluded here, so it no longer double-counts with the backlog row (QA-04).
      if (!isBookedOperatingExpense(tx.classification.category?.full_path, tx.classification.category?.kind)) continue;
    } else if (Number(tx.amount) <= 0) {
      // Review-backlog row: gross positive "$ to classify" (matches getEntitySummaries.unclassifiedTotal).
      continue;
    }
    const month = monthFromDate(tx.transaction_date);
    months[month] = (months[month] ?? 0) + Number(tx.amount);
    monthCounts[month] = (monthCounts[month] ?? 0) + 1;
    ytd += Number(tx.amount);
    ytdCount += 1;
  }

  return {
    slug,
    name,
    months,
    monthCounts,
    ytd,
    ytdCount,
    isUnclassified: options?.isUnclassified,
  };
}

export async function getMonthlyEntityMatrix(year: number): Promise<MonthlyEntityRow[]> {
  const supabase = await createClient();

  const [entitiesResult, transactions] = await Promise.all([
    supabase.from("entities").select("id, name, slug, display_order").eq("is_classifiable", true).order("display_order"),
    fetchYearMatrixTransactions(year),
  ]);

  if (entitiesResult.error) throw entitiesResult.error;

  const entities = entitiesResult.data ?? [];
  const cpaReviewIds = await getCpaReviewCategoryIdSet(supabase);

  const entityRows = entities.map((entity) => {
    const entityTransactions = transactions.filter((tx) => tx.classification.entity_id === entity.id);
    return buildMonthlyRow(entity.slug, entity.name, entityTransactions, { expenseOnly: true });
  });

  const unclassifiedTransactions = transactions.filter((tx) =>
    needsReviewCategory(tx.classification.category_id, cpaReviewIds),
  );
  const unclassifiedRow = buildMonthlyRow("unclassified", "Review backlog", unclassifiedTransactions, {
    isUnclassified: true,
  });

  return [...entityRows, unclassifiedRow];
}

function buildMonthlyCategoryRow(
  categoryId: string | null,
  categoryName: string,
  transactions: MatrixTransaction[],
  options?: { isUnclassified?: boolean; expenseOnly?: boolean },
): MonthlyCategoryRow {
  const months: Record<number, number> = {};
  const monthCounts: Record<number, number> = {};
  let ytd = 0;
  let ytdCount = 0;

  for (const tx of transactions) {
    if (options?.expenseOnly) {
      // Expense category row: book by kind (sign-independent) + SIGNED sum so refunds net, mirroring
      // the entity expense rows in getMonthlyEntityMatrix so spending-by-category reconciles with
      // spending-by-entity and non-expense kinds (transfers/income/funding/capital) are excluded (BUG-04/QA-01).
      if (!isBookedOperatingExpense(tx.classification.category?.full_path, tx.classification.category?.kind)) continue;
    } else if (Number(tx.amount) <= 0) {
      // Uncategorized row: gross positive "$ to classify", matching the entity Review-backlog row.
      continue;
    }
    const month = monthFromDate(tx.transaction_date);
    months[month] = (months[month] ?? 0) + Number(tx.amount);
    monthCounts[month] = (monthCounts[month] ?? 0) + 1;
    ytd += Number(tx.amount);
    ytdCount += 1;
  }

  return {
    categoryId,
    categoryName,
    months,
    monthCounts,
    ytd,
    ytdCount,
    isUnclassified: options?.isUnclassified,
  };
}

export async function getMonthlyCategoryMatrix(entitySlug: string, year: number): Promise<MonthlyCategoryRow[]> {
  if (entitySlug === "unclassified") {
    return [];
  }

  const supabase = await createClient();
  const { data: entity, error: entityError } = await supabase
    .from("entities")
    .select("id")
    .eq("slug", entitySlug)
    .single();

  if (entityError || !entity) {
    return [];
  }

  const transactions = await fetchYearMatrixTransactions(year, entity.id);
  const cpaReviewIds = await getCpaReviewCategoryIdSet(supabase);
  const byCategory = new Map<string, MatrixTransaction[]>();
  const unclassified: MatrixTransaction[] = [];

  for (const tx of transactions) {
    const categoryId = tx.classification.category_id;
    if (needsReviewCategory(categoryId, cpaReviewIds)) {
      unclassified.push(tx);
      continue;
    }
    if (!categoryId) continue;
    const bucket = byCategory.get(categoryId) ?? [];
    bucket.push(tx);
    byCategory.set(categoryId, bucket);
  }

  const categoryRows: MonthlyCategoryRow[] = [];

  for (const [categoryId, categoryTransactions] of byCategory.entries()) {
    const name =
      categoryTransactions[0]?.classification.category?.full_path ?? "Unknown category";
    const row = buildMonthlyCategoryRow(categoryId, name, categoryTransactions, { expenseOnly: true });
    // A non-expense-kind category (transfer/income/funding/capital) nets to an empty expense row — drop it.
    if (row.ytdCount > 0) categoryRows.push(row);
  }

  categoryRows.sort((a, b) => b.ytd - a.ytd);

  if (unclassified.length > 0) {
    categoryRows.push(
      buildMonthlyCategoryRow(null, "Uncategorized", unclassified, { isUnclassified: true }),
    );
  }

  return categoryRows;
}

export async function getCategoriesForEntity(entitySlug: string) {
  const supabase = await createClient();

  if (entitySlug === "unclassified") {
    return [];
  }

  const { data: entity, error: entityError } = await supabase
    .from("entities")
    .select("id")
    .eq("slug", entitySlug)
    .single();

  if (entityError || !entity) {
    return [];
  }

  const { data, error } = await supabase
    .from("categories")
    .select("id, full_path, name, kind, parent_id")
    .eq("entity_id", entity.id)
    .eq("is_active", true)
    .order("full_path");

  if (error) throw error;
  return attachCategoryQboMeta(supabase, data ?? []);
}

export async function getCategoriesByEntity() {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("categories")
    .select("id, full_path, name, kind, parent_id, entity:entities!inner(slug)")
    .eq("is_active", true)
    .order("full_path");

  if (error) throw error;

  const enriched = await attachCategoryQboMeta(supabase, data ?? []);
  const categoriesByEntity: Record<string, CategoryPickerRow[]> = {};
  for (const row of enriched) {
    const slug = row.entity.slug;
    if (!categoriesByEntity[slug]) {
      categoriesByEntity[slug] = [];
    }
    categoriesByEntity[slug].push(row);
  }

  return categoriesByEntity;
}

export type CategoryPickerRow = {
  id: string;
  full_path: string;
  name: string;
  kind: string | null;
  parent_id: string | null;
  hasChildren: boolean;
  allowParentPost: boolean;
  qboAccount: string | null;
  mappingStatus: string | null;
};

async function attachCategoryQboMeta<T extends { id: string; parent_id: string | null }>(
  supabase: Awaited<ReturnType<typeof createClient>>,
  rows: T[],
): Promise<Array<T & Pick<CategoryPickerRow, "hasChildren" | "allowParentPost" | "qboAccount" | "mappingStatus">>> {
  const childIds = new Set(rows.map((row) => row.parent_id).filter((id): id is string => Boolean(id)));
  const db = supabase as unknown as SupabaseClient;
  const { data, error } = await db
    .from("category_mappings")
    .select("category_id, status, qbo_account_full_name, allow_parent_post");
  const mappingsReady = !error;
  const byCategory = new Map(
    ((data ?? []) as Array<{
      category_id: string;
      status: string;
      qbo_account_full_name: string | null;
      allow_parent_post: boolean;
    }>).map((row) => [row.category_id, row]),
  );
  return rows.map((row) => {
    const mapping = byCategory.get(row.id);
    return {
      ...row,
      hasChildren: childIds.has(row.id),
      allowParentPost: mappingsReady ? Boolean(mapping?.allow_parent_post) : true,
      qboAccount: mapping?.qbo_account_full_name ?? null,
      mappingStatus: mapping?.status ?? null,
    };
  });
}

export async function getEntityTransactions(
  period: PeriodRange,
  entitySlug: string,
  categoryFilter?: string | null,
  /** Which side of the backlog: outflows (expense, default) or inflows (income to classify). */
  flow: "outflow" | "inflow" = "outflow",
): Promise<{ groups: CategoryGroup[]; transactions: TransactionWithDetails[] }> {
  const supabase = await createClient();
  const { start, end } = period;
  const cpaReviewIds = await getCpaReviewCategoryIdSet(supabase);

  let entityId: string | undefined;
  if (entitySlug !== "unclassified") {
    const { data: entity, error: entityError } = await supabase
      .from("entities")
      .select("id")
      .eq("slug", entitySlug)
      .single();

    if (entityError) throw entityError;
    entityId = entity.id;
  }

  let transactions = await fetchPeriodTransactionDetails(supabase, start, end, {
    entityId,
    categoryId:
      categoryFilter && categoryFilter !== "unclassified" ? categoryFilter : undefined,
  });

  if (entitySlug === "unclassified") {
    transactions = await fetchPeriodTransactionDetails(supabase, start, end);
  }

  // Splits: hydrate legs so split parents render as "Split" rows (and so a split parent is treated as
  // resolved below — never in the backlog, never counted whole in a category group).
  await hydrateTransactionSplits(supabase, transactions);
  const isSplit = (tx: TransactionWithDetails) => (tx.splits?.length ?? 0) >= 2;

  if (entitySlug === "unclassified" || categoryFilter === "unclassified") {
    transactions = transactions.filter(
      (tx) =>
        !isSplit(tx) &&
        needsReviewCategory(tx.classification.category_id, cpaReviewIds) &&
        (flow === "inflow" ? Number(tx.amount) < 0 : Number(tx.amount) > 0),
    );
  }
  const groupMap = new Map<string, CategoryGroup>();

  for (const tx of transactions) {
    // A split parent is shown as its own "Split" row, not folded into a single category total.
    if (isSplit(tx)) continue;
    const categoryId = tx.classification.category?.id ?? null;
    const categoryName = isCpaReviewCategory(tx.classification.category?.full_path)
      ? "Ask My Accountant (CPA review)"
      : (tx.classification.category?.full_path ?? "Uncategorized");
    const key = categoryId ?? "unclassified";

    const existing = groupMap.get(key);
    if (existing) {
      existing.total += Number(tx.amount);
      existing.transactions.push(tx);
    } else {
      groupMap.set(key, {
        categoryId,
        categoryName,
        total: Number(tx.amount),
        transactions: [tx],
      });
    }
  }

  const groups = Array.from(groupMap.values()).sort((a, b) => b.total - a.total);

  return { groups, transactions };
}

/**
 * Backlog counts for one entity split by flow — outflow ("Expenses" tab) vs inflow ("Income" tab).
 * Powers the tab labels + the empty-state cross-link so an all-income backlog (e.g. ACAA's 11
 * intercompany-funding inflows) isn't hidden behind the expense-first default. HEAD counts (null + AMA
 * per flow), mirroring getSidebarEntityNav; the amount-sign filter lives on the base transactions table
 * so it composes with the embedded classification filter, and matches getEntityTransactions' JS split
 * (inflow = amount < 0, outflow = amount > 0; zero-amount rows fall in neither, as there).
 */
export async function getUnclassifiedFlowCounts(
  period: PeriodRange,
  entitySlug: string,
): Promise<{ expense: number; income: number }> {
  const supabase = await createClient();
  const { data: entity } = await supabase
    .from("entities")
    .select("id")
    .eq("slug", entitySlug)
    .single();
  if (!entity) return { expense: 0, income: 0 };

  const cpaReviewIds = [...(await getCpaReviewCategoryIdSet(supabase))];

  const countFlow = async (flow: "expense" | "income"): Promise<number> => {
    const base = () => {
      const q = supabase
        .from("transactions")
        .select("id, classification:classifications!inner(entity_id, category_id)", {
          count: "exact",
          head: true,
        })
        .eq("classification.entity_id", entity.id)
        .is("plaid_removed_at", null)
        .is("split_at", null)
        .gte("transaction_date", period.start)
        .lt("transaction_date", period.end);
      return flow === "income" ? q.lt("amount", 0) : q.gt("amount", 0);
    };

    const nullRes = await base().is("classification.category_id", null);
    let count = nullRes.count ?? 0;
    if (cpaReviewIds.length > 0) {
      const amaRes = await base().in("classification.category_id", cpaReviewIds);
      count += amaRes.count ?? 0;
    }
    return count;
  };

  const [expense, income] = await Promise.all([countFlow("expense"), countFlow("income")]);
  return { expense, income };
}

export async function getTransactionById(id: string): Promise<TransactionWithDetails | null> {
  const supabase = await createClient();
  let { data, error } = await supabase
    .from("transactions")
    .select(TRANSACTION_SELECT_WITH_PAID_CARD)
    .eq("id", id)
    .maybeSingle();
  if (error && mentionsMissingColumn(error, "paid_account_id")) {
    const fallback = await supabase.from("transactions").select(TRANSACTION_SELECT).eq("id", id).maybeSingle();
    data = fallback.data;
    error = fallback.error;
  }

  if (error) throw error;
  // OPT-11: one intentional narrow cast. PostgREST types embedded to-one joins as arrays,
  // but the runtime shape of the shared TRANSACTION_SELECT literal matches TransactionWithDetails.
  return (data as unknown as TransactionWithDetails | null) ?? null;
}

export type MonthCloseEntityRow = {
  slug: string;
  name: string;
  months: Record<number, MonthCloseCell>;
};

/**
 * C9: orphans whose account has NO default entity (or is unknown) bucket here. Surfaced as a
 * dedicated pseudo-row so they aren't silently lost — an orphan-only "unassigned" month still reads
 * OPEN. Its slug intentionally can't collide with a real entity slug.
 */
export const UNASSIGNED_MONTH_CLOSE_SLUG = "__unassigned__";

function emptyMonthCells(): Record<number, MonthCloseCell> {
  const months: Record<number, MonthCloseCell> = {};
  for (let m = 1; m <= 12; m += 1)
    months[m] = { hasActivity: false, backlogCount: 0, orphanCount: 0, changedCount: 0 };
  return months;
}

/** Per classifiable entity x month: activity + backlog (unclassified + AMA) for Month/Tax Close. */
export async function getMonthCloseMatrix(year: number): Promise<MonthCloseEntityRow[]> {
  const supabase = await createClient();
  const [entitiesResult, transactions, cpaReviewIds, orphanCounts, changedIds] = await Promise.all([
    supabase
      .from("entities")
      .select("id, name, slug, display_order")
      .eq("is_classifiable", true)
      .order("display_order"),
    fetchYearMatrixTransactions(year),
    getCpaReviewCategoryIdSet(supabase),
    // C9: SEPARATE orphan count (transactions with no classifications row). The report path keeps
    // its `!inner` embed; orphan visibility lives only in the close/backlog path.
    fetchOrphanCountsByEntityMonth(supabase, year),
    // C8: ids of transactions whose amount/date/description was edited after the fact (audit trail).
    // FAIL-SOFT: returns an empty Set if the transaction_history table is not yet applied.
    fetchChangedTransactionIds(supabase, year),
  ]);
  if (entitiesResult.error) throw entitiesResult.error;
  const entities = entitiesResult.data ?? [];

  const rows: MonthCloseEntityRow[] = entities.map((entity) => {
    const months = emptyMonthCells();
    for (const tx of transactions) {
      if (tx.classification.entity_id !== entity.id) continue;
      const cell = months[monthFromDate(tx.transaction_date)];
      cell.hasActivity = true;
      if (needsReviewCategory(tx.classification.category_id, cpaReviewIds)) {
        cell.backlogCount += 1;
      }
      // C8: a changed-since-close warning is bucketed via the classified loop (v1 scope). A changed
      // ORPHAN is an edge case out of scope (an orphan has no classifications row to have changed
      // meaningfully, and it already keeps the month OPEN via orphanCount).
      if (changedIds.has(tx.id)) {
        cell.changedCount += 1;
      }
    }
    // C9: fold in this entity's orphans — an orphan is unbooked activity that keeps the month OPEN.
    const entityOrphans = orphanCounts.get(entity.id);
    if (entityOrphans) {
      for (const [month, count] of Object.entries(entityOrphans)) {
        const cell = months[Number(month)];
        cell.orphanCount += count;
        cell.hasActivity = true;
      }
    }
    return { slug: entity.slug, name: entity.name, months };
  });

  // C9: orphans on accounts with no default entity (or unknown accounts) — surface as an
  // "Unassigned" pseudo-row so they aren't silently lost. Only add it when there are any.
  const unassignedOrphans = orphanCounts.get(UNASSIGNED_ENTITY_KEY);
  if (unassignedOrphans && Object.keys(unassignedOrphans).length > 0) {
    const months = emptyMonthCells();
    for (const [month, count] of Object.entries(unassignedOrphans)) {
      const cell = months[Number(month)];
      cell.orphanCount += count;
      cell.hasActivity = true;
    }
    rows.push({ slug: UNASSIGNED_MONTH_CLOSE_SLUG, name: "Unassigned (no entity)", months });
  }

  return rows;
}
