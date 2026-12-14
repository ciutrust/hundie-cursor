"use client";

import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CategorySearchSelect } from "@/components/review/category-search-select";
import { CategorySuggestionChips } from "@/components/review/category-suggestion-chips";
import { LoanSplitDialog } from "@/components/review/loan-split-dialog";
import { SplitTransactionDialog } from "@/components/review/split-transaction-dialog";
import { matchLoanLender } from "@/lib/qbo/loan-split";
import { TransactionSearchBar } from "@/components/review/transaction-search-bar";
import { listCreditCards } from "@/lib/actions/qbo";
import { bulkReclassifyTransactions, reclassifyTransaction } from "@/lib/actions/reclassify";
import { groupUndoRestores, type UndoRestore } from "@/lib/review/undo";
import { keyToAction, nextCursor } from "@/lib/review/keyboard";
import type { SuggestionOutcome } from "@/lib/actions/suggestion-events";
import {
  getAiCategorySuggestion,
  getAiCategorySuggestionsForSelection,
} from "@/lib/actions/ai-category-suggestion";
import {
  getBulkCategorySuggestions,
  getCategorySuggestions,
  getInlineCategorySuggestions,
} from "@/lib/actions/suggestions";
import type { CategorySuggestion } from "@/lib/suggestions/category-suggestions";
import type { Entity, TransactionWithDetails } from "@/lib/types/database";
import {
  EMPTY_TRANSACTION_FILTERS,
  filterTransactions,
  getAccountFilterOptions,
  getCategoryFilterOptions,
  isReviewBacklogTransaction,
  suggestedTransactionIds,
  transactionVendorKey,
  type TransactionFilterState,
} from "@/lib/transaction-filters";
import { cn, formatCurrency } from "@/lib/utils";

type EntityCategory = {
  id: string;
  full_path: string;
  kind?: string | null;
  hasChildren?: boolean;
  allowParentPost?: boolean;
  qboAccount?: string | null;
};

/** Entities whose category charts feed the suggestion engine (mirrors the dialog gating). */
const SUGGESTION_ENTITIES = new Set(["gbsl", "personal", "acaa-austin", "pflugerville", "keller"]);

/** Last segment of a category path, for the compact one-click pill. */
function shortCategoryName(fullPath: string): string {
  const parts = fullPath.split(/\s*[›/]\s*/);
  return parts[parts.length - 1] ?? fullPath;
}

type TransactionListProps = {
  transactions: TransactionWithDetails[];
  entities: Pick<Entity, "id" | "name" | "slug">[];
  categories: EntityCategory[];
  categoriesByEntity: Record<string, EntityCategory[]>;
  month: string;
  entitySlug: string;
  /** Transaction ids with a stored AI suggestion — shows violet badge in list */
  aiSuggestionTxIds?: Set<string>;
  /** #8: the next entity that still has a backlog, for the guided empty state. */
  nextUp?: { slug: string; name: string; count: number } | null;
  /** The other flow (income↔expenses) and its backlog count, so an empty tab points to where the work is. */
  crossFlow?: { flowLabel: string; count: number; href: string } | null;
  /**
   * Extra buttons for the selection bar, rendered beside Clear / Assign category. A render-prop so
   * this component stays generic: the /transactions page injects its own "Job W2" + "Save as expense
   * report" actions without this list knowing anything about expense reports.
   */
  renderSelectionActions?: (
    selected: TransactionWithDetails[],
    helpers: { clearSelection: () => void },
  ) => React.ReactNode;
};

export function TransactionList({
  transactions,
  entities,
  categories,
  categoriesByEntity,
  month,
  entitySlug,
  aiSuggestionTxIds,
  nextUp,
  crossFlow,
  renderSelectionActions,
}: TransactionListProps) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [detailTransaction, setDetailTransaction] = useState<TransactionWithDetails | null>(null);
  const [splitTarget, setSplitTarget] = useState<TransactionWithDetails | null>(null);
  const [loanTarget, setLoanTarget] = useState<TransactionWithDetails | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [filters, setFilters] = useState<TransactionFilterState>(EMPTY_TRANSACTION_FILTERS);

  const [sortKey, setSortKey] = useState<"date" | "name" | "amount">("date");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  const [, startQuick] = useTransition();
  const [quickClassifyingId, setQuickClassifyingId] = useState<string | null>(null);
  const [inlineSuggestions, setInlineSuggestions] = useState<Record<string, CategorySuggestion | null>>({});
  // "Suggested only" filter + on-demand full-coverage suggestion generation.
  const [suggestedOnly, setSuggestedOnly] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [generateProgress, setGenerateProgress] = useState<{ done: number; total: number } | null>(null);

  // #2: transient one-click Undo after a quick-classify / bulk-assign.
  const [undo, setUndo] = useState<{ label: string; restores: UndoRestore[] } | null>(null);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [undoing, startUndo] = useTransition();

  // #7: virtual row cursor for the keyboard flow (j/k). -1 = no row focused.
  const [focusedIndex, setFocusedIndex] = useState(-1);

  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), 12000);
    return () => clearTimeout(timer);
  }, [undo]);

  function runUndo() {
    if (!undo) return;
    const groups = groupUndoRestores(undo.restores);
    startUndo(async () => {
      for (const group of groups) {
        await bulkReclassifyTransactions({
          classificationIds: group.classificationIds,
          entityId: group.entityId,
          categoryId: group.categoryId,
          entitySlug,
          ...(group.notes !== undefined ? { notes: group.notes } : {}),
        });
      }
      setUndo(null);
    });
  }

  // Rows that currently show a suggestion bubble (inline pill or AI badge), for the "Suggested" filter.
  const suggestedTxIds = useMemo(
    () => suggestedTransactionIds(transactions, inlineSuggestions, aiSuggestionTxIds),
    [transactions, inlineSuggestions, aiSuggestionTxIds],
  );

  const filteredTransactions = useMemo(() => {
    const parentCategoryIds = new Set(
      categories.filter((category) => category.hasChildren).map((category) => category.id),
    );
    const base = filterTransactions(transactions, filters, parentCategoryIds);
    return suggestedOnly ? base.filter((tx) => suggestedTxIds.has(tx.id)) : base;
  }, [transactions, filters, suggestedOnly, suggestedTxIds, categories]);

  const sortedTransactions = useMemo(() => {
    const arr = [...filteredTransactions];
    arr.sort((a, b) => {
      let cmp = 0;
      if (sortKey === "date") cmp = a.transaction_date.localeCompare(b.transaction_date);
      else if (sortKey === "name") cmp = (a.description ?? "").localeCompare(b.description ?? "");
      else cmp = Math.abs(Number(a.amount)) - Math.abs(Number(b.amount));
      return sortDir === "asc" ? cmp : -cmp;
    });
    return arr;
  }, [filteredTransactions, sortKey, sortDir]);

  const filteredTotal = useMemo(
    () => filteredTransactions.reduce((sum, tx) => sum + Number(tx.amount), 0),
    [filteredTransactions],
  );

  const categoryOptions = useMemo(
    () => getCategoryFilterOptions(transactions, categories),
    [transactions, categories],
  );

  const accountOptions = useMemo(
    () => getAccountFilterOptions(transactions),
    [transactions],
  );

  useEffect(() => {
    setSelectedIds((current) => {
      const visibleIds = new Set(filteredTransactions.map((tx) => tx.id));
      const next = new Set([...current].filter((id) => visibleIds.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [filteredTransactions]);

  const defaultEntityId = useMemo(() => {
    if (entitySlug === "unclassified") {
      return entities.find((entity) => entity.slug === "gbsl")?.id ?? entities[0]?.id ?? "";
    }
    return entities.find((entity) => entity.slug === entitySlug)?.id ?? entities[0]?.id ?? "";
  }, [entities, entitySlug]);

  const selectedTransactions = useMemo(
    () => filteredTransactions.filter((tx) => selectedIds.has(tx.id)),
    [filteredTransactions, selectedIds],
  );

  const selectedTotal = useMemo(
    () => selectedTransactions.reduce((sum, tx) => sum + Number(tx.amount), 0),
    [selectedTransactions],
  );

  const allSelected =
    filteredTransactions.length > 0 && selectedIds.size === filteredTransactions.length;
  const someSelected = selectedIds.size > 0 && !allSelected;
  const reviewBacklogCount = useMemo(
    () => transactions.filter(isReviewBacklogTransaction).length,
    [transactions],
  );
  const reviewBacklogFilterActive = filters.reviewBacklogOnly;

  const supportsSuggestions = SUGGESTION_ENTITIES.has(entitySlug);

  // Unique still-unclassified vendors (most frequent first) to fetch one-click suggestions for.
  const vendorReps = useMemo(() => {
    if (!supportsSuggestions) return [];
    const map = new Map<
      string,
      { vendorKey: string; description: string; vendor: string | null; amount: number; count: number }
    >();
    for (const tx of transactions) {
      if (tx.classification.category_id) continue;
      const key = transactionVendorKey(tx);
      if (!key) continue;
      const existing = map.get(key);
      if (existing) existing.count += 1;
      else
        map.set(key, {
          vendorKey: key,
          description: tx.description,
          vendor: tx.vendor,
          amount: Number(tx.amount),
          count: 1,
        });
    }
    return [...map.values()].sort((a, b) => b.count - a.count);
  }, [transactions, supportsSuggestions]);

  useEffect(() => {
    if (vendorReps.length === 0) {
      setInlineSuggestions({});
      return;
    }
    let cancelled = false;
    getInlineCategorySuggestions({
      entitySlug,
      vendors: vendorReps.map(({ vendorKey, description, vendor, amount }) => ({
        vendorKey,
        description,
        vendor,
        amount,
      })),
    })
      .then((result) => {
        // Merge (not replace) so pills filled by "Generate suggestions" for the long tail survive
        // this top-50 auto-load re-firing after a classify changes vendorReps.
        if (!cancelled) setInlineSuggestions((prev) => ({ ...prev, ...result.suggestions }));
      })
      .catch(() => {
        // Keep whatever is already loaded on a transient failure.
      });
    return () => {
      cancelled = true;
    };
  }, [entitySlug, vendorReps]);

  // "Generate suggestions": compute inline suggestions for EVERY unclassified vendor (past the 50-vendor
  // auto-load cap), in batches, merging into the pill map. Deterministic — no AI, nothing is written to
  // the ledger until the operator clicks a suggestion.
  async function generateSuggestions() {
    if (!supportsSuggestions || vendorReps.length === 0 || generating) return;
    setGenerating(true);
    setGenerateProgress({ done: 0, total: vendorReps.length });
    try {
      for (let i = 0; i < vendorReps.length; i += 50) {
        const batch = vendorReps.slice(i, i + 50);
        const result = await getInlineCategorySuggestions({
          entitySlug,
          vendors: batch.map(({ vendorKey, description, vendor, amount }) => ({
            vendorKey,
            description,
            vendor,
            amount,
          })),
        });
        setInlineSuggestions((prev) => ({ ...prev, ...result.suggestions }));
        setGenerateProgress({ done: Math.min(i + 50, vendorReps.length), total: vendorReps.length });
      }
    } catch {
      // Fail quiet — rows without a pill still classify via the dialog.
    } finally {
      setGenerating(false);
      setGenerateProgress(null);
    }
  }

  function quickClassify(tx: TransactionWithDetails, suggestion: CategorySuggestion) {
    setQuickError(null);
    setQuickClassifyingId(tx.id);
    // #2: snapshot the prior state BEFORE the write so a mis-click is one click away from reverting.
    const prior: UndoRestore = {
      classificationId: tx.classification.id,
      entityId: tx.classification.entity_id,
      categoryId: tx.classification.category_id,
    };
    startQuick(async () => {
      const result = await reclassifyTransaction({
        classificationId: tx.classification.id,
        entityId: tx.classification.entity_id,
        categoryId: suggestion.categoryId,
        notes: tx.classification.notes ?? "",
        month,
        entitySlug,
        suggestionOutcome: {
          transactionId: tx.id,
          classificationId: tx.classification.id,
          entityId: tx.classification.entity_id,
          description: tx.description,
          vendor: tx.vendor,
          chosenCategoryId: suggestion.categoryId,
          suggestionsShown: [{ categoryId: suggestion.categoryId, source: suggestion.source }],
        },
      });
      setQuickClassifyingId(null);
      if ("error" in result && result.error) {
        setQuickError(result.error);
        return;
      }
      setQuickError(null);
      setUndo({
        label: `Classified “${tx.description}” as ${shortCategoryName(suggestion.fullPath)}`,
        restores: [prior],
      });
      // C2: no router.refresh() — the action's revalidatePath already re-renders this RSC. A second
      // refresh here doubled every classify click into ~60-80 backend calls.
    });
  }

  function toggleOne(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  function toggleAll() {
    if (allSelected) {
      setSelectedIds(new Set());
      return;
    }
    setSelectedIds(new Set(filteredTransactions.map((tx) => tx.id)));
  }

  function clearSelection() {
    setSelectedIds(new Set());
  }

  // A: "Find similar" — narrow to the same vendor and select them all for bulk assign.
  function findSimilar(tx: TransactionWithDetails) {
    const key = transactionVendorKey(tx);
    if (!key) return; // no extractable vendor token — nothing meaningful to match
    const matches = transactions.filter((candidate) => transactionVendorKey(candidate) === key);
    setFilters({ ...EMPTY_TRANSACTION_FILTERS, similarVendorKey: key });
    setSuggestedOnly(false);
    setSelectedIds(new Set(matches.map((candidate) => candidate.id)));
  }

  function clearSimilar() {
    setFilters((current) => ({ ...current, similarVendorKey: null }));
  }

  function handleBulkComplete(restores: UndoRestore[], count: number) {
    setBulkOpen(false);
    clearSelection();
    // After assigning a batch (e.g. a Find-similar set), drop the filters so the view snaps back
    // to the full list instead of getting stuck on a now-empty filtered set.
    setFilters(EMPTY_TRANSACTION_FILTERS);
    setSuggestedOnly(false);
    if (restores.length > 0) {
      setUndo({
        label: `Assigned ${count} transaction${count === 1 ? "" : "s"}`,
        restores,
      });
    }
  }

  // #7: keyboard flow. A single window listener; a ref keeps the handler reading fresh state without
  // re-binding on every keystroke. The pure keyToAction guards editable targets (no typing hijack).
  // Latest-ref pattern: refresh the handler after each render (ref access in an effect, never in
  // render) so the single window listener always sees fresh state without re-binding per keystroke.
  const keyboardRef = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    keyboardRef.current = (event: KeyboardEvent) => {
      const action = keyToAction(event.key, event.target as HTMLElement | null);
      if (action.type === "none") return;

      if (action.type === "clear") {
        clearSelection();
        setFocusedIndex(-1);
        return;
      }
      if (action.type === "move") {
        event.preventDefault();
        setFocusedIndex((current) => nextCursor(current, action.delta, sortedTransactions.length));
        return;
      }

      const tx = sortedTransactions[focusedIndex];
      if (!tx) return;

      if (action.type === "toggleSelect") {
        event.preventDefault();
        toggleOne(tx.id);
      } else if (action.type === "findSimilar") {
        event.preventDefault();
        findSimilar(tx);
      } else if (action.type === "accept") {
        const suggestion = !tx.classification.category_id
          ? (inlineSuggestions[transactionVendorKey(tx)] ?? null)
          : null;
        if (suggestion) {
          event.preventDefault();
          quickClassify(tx, suggestion);
        }
      }
    };
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyboardRef.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  // Scroll the focused row into view as the cursor moves (no effect on state → no cascading render).
  useEffect(() => {
    if (focusedIndex < 0) return;
    document.querySelector(`[data-review-index="${focusedIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [focusedIndex]);

  // Clamp at read time so a shrinking list (a row drops off after classify) never highlights a stale row.
  const activeCursor =
    focusedIndex >= 0 && focusedIndex < sortedTransactions.length ? focusedIndex : -1;

  const undoBanner = undo ? (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 shadow-sm">
      <p className="text-sm">
        <span aria-hidden>↩ </span>
        {undo.label}
      </p>
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={runUndo} disabled={undoing}>
          {undoing ? "Undoing…" : "Undo"}
        </Button>
        <button
          type="button"
          onClick={() => setUndo(null)}
          aria-label="Dismiss"
          className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
        >
          Dismiss
        </button>
      </div>
    </div>
  ) : null;

  const quickErrorBanner = quickError ? (
    <p role="alert" className="rounded-lg border border-destructive/40 bg-card px-4 py-3 text-sm text-destructive">
      {quickError}
    </p>
  ) : null;

  if (transactions.length === 0) {
    const thisEntityName = entities.find((entity) => entity.slug === entitySlug)?.name ?? "This entity";
    return (
      <div className="space-y-3">
        {undoBanner}
        {quickErrorBanner}
        <TransactionSearchBar
          filters={filters}
          onChange={setFilters}
          resultCount={0}
          totalCount={0}
          categoryOptions={getCategoryFilterOptions([], categories)}
          accountOptions={[]}
        />
        {/* #8: guided empty state — celebrate the clear, then point at the next entity with a backlog. */}
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-4">
          <p className="font-medium text-emerald-700 dark:text-emerald-400">
            ✓ Nothing to classify for {thisEntityName} here 🎉
          </p>
          {crossFlow && crossFlow.count > 0 ? (
            <Link
              href={crossFlow.href}
              className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
            >
              But {crossFlow.count} {crossFlow.flowLabel} transaction{crossFlow.count === 1 ? "" : "s"} still
              need classifying →
            </Link>
          ) : nextUp ? (
            <Link
              href={`/review/${nextUp.slug}/uncategorized`}
              className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
            >
              Next: {nextUp.name} — {nextUp.count} to classify →
            </Link>
          ) : (
            <p className="mt-1 text-sm text-muted-foreground">
              Everything is classified across all entities. Nice work.
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {undoBanner}
      {quickErrorBanner}
      {/* Controls are screen-only: an expense report gets printed for filing, and a paper copy of the
          search bar / sort / bulk bar is noise. The rows themselves still print. */}
      <div className="print:hidden">
        <TransactionSearchBar
          filters={filters}
          onChange={setFilters}
          resultCount={filteredTransactions.length}
          totalCount={transactions.length}
          categoryOptions={categoryOptions}
          accountOptions={accountOptions}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground">
            <input
              type="checkbox"
              checked={allSelected}
              ref={(input) => {
                if (input) input.indeterminate = someSelected;
              }}
              onChange={toggleAll}
              className="h-4 w-4 rounded border-border accent-primary"
            />
            Select all
          </label>
          {reviewBacklogCount > 0 ? (
            <Button
              type="button"
              variant={reviewBacklogFilterActive ? "default" : "outline"}
              size="sm"
              onClick={() =>
                setFilters((current) => ({
                  ...current,
                  reviewBacklogOnly: !current.reviewBacklogOnly,
                }))
              }
            >
              Unclassified & AMA
              {!reviewBacklogFilterActive ? ` (${reviewBacklogCount})` : null}
            </Button>
          ) : null}
          {supportsSuggestions && vendorReps.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={generateSuggestions}
              disabled={generating}
              title="Compute one-click suggestions for every unclassified vendor (deterministic — no AI, nothing saved until you click a suggestion)"
            >
              <RefreshCw className={cn("h-4 w-4", generating && "animate-spin")} />
              {generating
                ? `Generating${generateProgress ? ` ${generateProgress.done}/${generateProgress.total}` : ""}…`
                : "Generate suggestions"}
            </Button>
          ) : null}
          {suggestedTxIds.size > 0 ? (
            <Button
              type="button"
              variant={suggestedOnly ? "default" : "outline"}
              size="sm"
              onClick={() => setSuggestedOnly((current) => !current)}
              title="Show only rows that have a one-click suggestion"
            >
              Suggested{!suggestedOnly ? ` (${suggestedTxIds.size})` : ""}
            </Button>
          ) : null}
          {filters.similarVendorKey ? (
            <Button type="button" variant="default" size="sm" onClick={clearSimilar}>
              Similar: {filters.similarVendorKey} ✕
            </Button>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-muted-foreground tabular-nums">
            {filteredTransactions.length} · {formatCurrency(filteredTotal)}
          </span>
          <div className="flex items-center gap-1">
            <select
              value={sortKey}
              onChange={(event) => setSortKey(event.target.value as "date" | "name" | "amount")}
              aria-label="Sort by"
              className="rounded-md border border-border bg-card px-2 py-1.5 text-sm"
            >
              <option value="date">Date</option>
              <option value="name">Name</option>
              <option value="amount">Amount</option>
            </select>
            <button
              type="button"
              onClick={() => setSortDir((dir) => (dir === "asc" ? "desc" : "asc"))}
              aria-label="Toggle sort direction"
              className="rounded-md border border-border bg-card px-2.5 py-1.5 text-sm text-muted-foreground hover:text-foreground"
            >
              {sortDir === "asc" ? "↑" : "↓"}
            </button>
          </div>
        </div>
      </div>

      <p className="hidden text-xs text-muted-foreground sm:block print:hidden">
        Keyboard: <span className="font-medium">j</span>/<span className="font-medium">k</span> move ·{" "}
        <span className="font-medium">Enter</span> accept · <span className="font-medium">x</span>{" "}
        select · <span className="font-medium">s</span> similar
      </p>

      {filteredTransactions.length === 0 ? (
        <p className="text-sm text-muted-foreground">No transactions match your search.</p>
      ) : (
        <>

      <div className="divide-y divide-border rounded-lg border border-border bg-card">
        {sortedTransactions.map((tx, index) => {
          const isSelected = selectedIds.has(tx.id);
          const isSplit = (tx.splits?.length ?? 0) >= 2;
          const isUnclassified = !isSplit && !tx.classification.category_id;
          const suggestion = isUnclassified ? inlineSuggestions[transactionVendorKey(tx)] ?? null : null;
          const isQuickClassifying = quickClassifyingId === tx.id;
          const isFocused = index === activeCursor;

          return (
            <div
              key={tx.id}
              data-review-index={index}
              className={cn(
                "flex flex-col gap-2 px-4 py-3 transition-colors sm:flex-row sm:items-center sm:gap-4",
                isSelected ? "bg-accent/40" : "hover:bg-muted/30",
                isFocused && "ring-2 ring-inset ring-primary",
              )}
            >
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => toggleOne(tx.id)}
                  aria-label={`Select ${tx.description}`}
                  className="mt-1 h-4 w-4 shrink-0 rounded border-border accent-primary print:hidden"
                />
                <button
                  type="button"
                  onClick={() => (isSplit ? setSplitTarget(tx) : setDetailTransaction(tx))}
                  className="min-w-0 flex-1 text-left"
                >
                  <p className="flex items-center gap-2 font-medium">
                    <span className="truncate">{tx.description}</span>
                    {isSplit ? (
                      <span
                        className="shrink-0 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-400"
                        title="Split into multiple legs — click to edit"
                      >
                        Split
                      </span>
                    ) : null}
                    {aiSuggestionTxIds?.has(tx.id) ? (
                      <span
                        className="shrink-0 rounded-full bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-violet-600 dark:text-violet-400"
                        title="AI suggestion available — open to review"
                      >
                        AI
                      </span>
                    ) : null}
                  </p>
                  <p className="mt-0.5 truncate text-sm text-muted-foreground">
                    {tx.transaction_date} · {tx.account.display_name}
                    {isSplit
                      ? ` · ${tx.splits!
                          .map((s) => `${shortCategoryName(s.category_full_path ?? "?")} ${formatCurrency(s.amount)}`)
                          .join("  +  ")}`
                      : tx.classification.category
                        ? ` · ${tx.classification.category.full_path}`
                        : " · Unclassified"}
                  </p>
                </button>
              </div>
              <div className="flex items-center gap-2 pl-7 sm:pl-0">
                <span className="mr-auto font-medium tabular-nums sm:mr-0 sm:w-24 sm:text-right">
                  {formatCurrency(Number(tx.amount))}
                </span>
                {/* `contents` keeps these buttons in the row's flex layout on screen, while
                    print:hidden drops the whole interactive cluster from a printed report. */}
                <div className="contents print:hidden">
                {suggestion ? (
                  <button
                    type="button"
                    onClick={() => quickClassify(tx, suggestion)}
                    disabled={isQuickClassifying}
                    title={`One-click classify as ${suggestion.fullPath}`}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-50"
                  >
                    {isQuickClassifying ? (
                      "Saving…"
                    ) : (
                      <>
                        <span aria-hidden>+</span>
                        <span className="max-w-[10rem] truncate">{shortCategoryName(suggestion.fullPath)}</span>
                        {suggestion.source === "ai_llm" ? <span className="opacity-70">· AI</span> : null}
                      </>
                    )}
                  </button>
                ) : null}
                {isSplit ? (
                  <button
                    type="button"
                    onClick={() => setSplitTarget(tx)}
                    title="Edit this split"
                    className="shrink-0 rounded-md border border-amber-500/40 px-2 py-1 text-xs text-amber-700 transition-colors hover:bg-amber-500/10 dark:text-amber-400"
                  >
                    Edit split
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => findSimilar(tx)}
                      title="Select all transactions from this vendor for bulk assign"
                      className="shrink-0 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      Similar
                    </button>
                    <button
                      type="button"
                      onClick={() => setSplitTarget(tx)}
                      title="Split this charge across categories / entities"
                      className="shrink-0 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      Split
                    </button>
                    {matchLoanLender(`${tx.description} ${tx.vendor ?? ""} ${tx.classification.category?.full_path ?? ""}`) ? (
                      <button
                        type="button"
                        onClick={() => setLoanTarget(tx)}
                        title="Split principal and interest"
                        className="shrink-0 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        Loan
                      </button>
                    ) : null}
                  </>
                )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {selectedIds.size > 0 ? (
        <div className="sticky bottom-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4 shadow-md print:hidden">
          <p className="text-sm font-medium">
            {selectedIds.size} transaction{selectedIds.size === 1 ? "" : "s"} selected ·{" "}
            {formatCurrency(selectedTotal)}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={clearSelection}>
              Clear
            </Button>
            {renderSelectionActions?.(selectedTransactions, { clearSelection })}
            <Button size="sm" onClick={() => setBulkOpen(true)}>
              Assign category
            </Button>
          </div>
        </div>
      ) : null}
        </>
      )}

      {detailTransaction ? (
        <ReclassifyDialog
          transaction={detailTransaction}
          entities={entities}
          categoriesByEntity={categoriesByEntity}
          month={month}
          entitySlug={entitySlug}
          onClose={() => setDetailTransaction(null)}
        />
      ) : null}

      {loanTarget ? (
        <LoanSplitDialog
          transactionId={loanTarget.id}
          entitySlug={entitySlug}
          description={loanTarget.description}
          onClose={() => setLoanTarget(null)}
        />
      ) : null}

      {splitTarget ? (
        <SplitTransactionDialog
          transaction={splitTarget}
          entities={entities}
          categoriesByEntity={categoriesByEntity}
          entitySlug={entitySlug}
          onClose={() => setSplitTarget(null)}
        />
      ) : null}

      {bulkOpen ? (
        <BulkAssignDialog
          transactions={selectedTransactions}
          entities={entities}
          categoriesByEntity={categoriesByEntity}
          defaultEntityId={defaultEntityId}
          entitySlug={entitySlug}
          onClose={() => setBulkOpen(false)}
          onComplete={handleBulkComplete}
        />
      ) : null}
    </div>
  );
}

type ClassificationFormProps = {
  entities: Pick<Entity, "id" | "name" | "slug">[];
  categoriesByEntity: Record<string, EntityCategory[]>;
  entityId: string;
  categoryId: string | null;
  onEntityChange: (entityId: string) => void;
  onCategoryChange: (categoryId: string | null) => void;
  entityFieldId?: string;
  categoryFieldId?: string;
};

function ClassificationForm({
  entities,
  categoriesByEntity,
  entityId,
  categoryId,
  onEntityChange,
  onCategoryChange,
  entityFieldId = "entity",
  categoryFieldId = "category",
}: ClassificationFormProps) {
  const selectedEntity = entities.find((entity) => entity.id === entityId);
  const entityCategories = selectedEntity ? (categoriesByEntity[selectedEntity.slug] ?? []) : [];
  const showCategories = entityCategories.length > 0;

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor={entityFieldId}>Entity</Label>
        <Select value={entityId} onValueChange={onEntityChange}>
          <SelectTrigger id={entityFieldId}>
            <SelectValue placeholder="Select entity" />
          </SelectTrigger>
          <SelectContent>
            {entities.map((entity) => (
              <SelectItem key={entity.id} value={entity.id}>
                {entity.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {showCategories ? (
        <CategorySearchSelect
          id={categoryFieldId}
          label={`Category (${selectedEntity?.name ?? "Entity"})`}
          categories={entityCategories}
          value={categoryId}
          onChange={onCategoryChange}
          entitySlug={selectedEntity?.slug}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          No category chart for {selectedEntity?.name ?? "this entity"} yet. Entity changes save now;
          category stays unclassified.
        </p>
      )}
    </>
  );
}

type ReclassifyDialogProps = {
  transaction: TransactionWithDetails;
  entities: Pick<Entity, "id" | "name" | "slug">[];
  categoriesByEntity: Record<string, EntityCategory[]>;
  month: string;
  entitySlug: string;
  onClose: () => void;
};

function ReclassifyDialog({
  transaction,
  entities,
  categoriesByEntity,
  month,
  entitySlug,
  onClose,
}: ReclassifyDialogProps) {
  const [isPending, startTransition] = useTransition();
  const [entityId, setEntityId] = useState(transaction.classification.entity_id);
  const [categoryId, setCategoryId] = useState<string | null>(transaction.classification.category_id);
  const [notes, setNotes] = useState(transaction.classification.notes ?? "");
  const [paidAccountId, setPaidAccountId] = useState<string | null>(transaction.classification.paid_account_id);
  const [error, setError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<CategorySuggestion[]>([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [suggestionsError, setSuggestionsError] = useState<string | null>(null);

  const selectedEntity = entities.find((entity) => entity.id === entityId);
  const showCategories = (categoriesByEntity[selectedEntity?.slug ?? ""]?.length ?? 0) > 0;
  const suggestionEntitySlug = selectedEntity?.slug;
  const showSuggestions =
    suggestionEntitySlug === "gbsl" ||
    suggestionEntitySlug === "personal" ||
    suggestionEntitySlug === "acaa-austin" ||
    suggestionEntitySlug === "pflugerville" ||
    suggestionEntitySlug === "keller";

  useEffect(() => {
    if (!showSuggestions || !suggestionEntitySlug) {
      setSuggestions([]);
      setSuggestionsLoading(false);
      setSuggestionsError(null);
      return;
    }

    let cancelled = false;
    setSuggestionsLoading(true);
    setSuggestionsError(null);

    getCategorySuggestions({
      description: transaction.description,
      vendor: transaction.vendor,
      entitySlug: suggestionEntitySlug,
      amount: Number(transaction.amount),
    })
      .then(async (result) => {
        if (cancelled) return;
        const aiSuggestion = await getAiCategorySuggestion(transaction.id);
        const merged = aiSuggestion
          ? [aiSuggestion, ...result.suggestions.filter((s) => s.categoryId !== aiSuggestion.categoryId)]
          : result.suggestions;
        setSuggestions(merged);
        setSuggestionsError(result.error ?? null);
        setSuggestionsLoading(false);
      })
      .catch((fetchError: unknown) => {
        if (cancelled) return;
        setSuggestions([]);
        setSuggestionsError(
          fetchError instanceof Error ? fetchError.message : "Failed to load suggestions",
        );
        setSuggestionsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [showSuggestions, suggestionEntitySlug, transaction.description, transaction.vendor, transaction.id, transaction.amount]);

  function handleEntityChange(nextEntityId: string) {
    setEntityId(nextEntityId);
    const nextEntity = entities.find((entity) => entity.id === nextEntityId);
    const nextHasCategories = (categoriesByEntity[nextEntity?.slug ?? ""]?.length ?? 0) > 0;
    if (!nextHasCategories) {
      setCategoryId(null);
    }
  }

  function buildSuggestionOutcome(chosenCategoryId: string | null): SuggestionOutcome | null {
    if (!showSuggestions || suggestions.length === 0) return null;
    return {
      transactionId: transaction.id,
      classificationId: transaction.classification.id,
      entityId,
      description: transaction.description,
      vendor: transaction.vendor,
      chosenCategoryId,
      suggestionsShown: suggestions.map((item) => ({
        categoryId: item.categoryId,
        source: item.source,
      })),
    };
  }

  function handleSave() {
    setError(null);
    startTransition(async () => {
      const result = await reclassifyTransaction({
        classificationId: transaction.classification.id,
        entityId,
        categoryId: showCategories ? categoryId : null,
        notes,
        paidAccountId,
        month,
        entitySlug,
        suggestionOutcome: buildSuggestionOutcome(showCategories ? categoryId : null),
      });

      if ("error" in result && result.error) {
        setError(result.error);
        return;
      }

      onClose();
      // C2: revalidatePath in the action already refreshes the RSC; no redundant router.refresh().
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reclassify transaction</DialogTitle>
          <DialogDescription>{transaction.description}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="rounded-md bg-muted p-3 text-sm">
            <p>
              <span className="text-muted-foreground">Amount:</span> {formatCurrency(Number(transaction.amount))}
            </p>
            <p>
              <span className="text-muted-foreground">Date:</span> {transaction.transaction_date}
            </p>
            <p>
              <span className="text-muted-foreground">Account:</span> {transaction.account.display_name}
            </p>
          </div>

          {showSuggestions ? (
            <CategorySuggestionChips
              suggestions={suggestions}
              selectedCategoryId={categoryId}
              isLoading={suggestionsLoading}
              error={suggestionsError}
              entitySlug={suggestionEntitySlug}
              onSelect={setCategoryId}
            />
          ) : null}

          <ClassificationForm
            entities={entities}
            categoriesByEntity={categoriesByEntity}
            entityId={entityId}
            categoryId={categoryId}
            onEntityChange={handleEntityChange}
            onCategoryChange={setCategoryId}
          />

          <PaidCardField
            categoryPath={
              (categoriesByEntity[selectedEntity?.slug ?? ""] ?? []).find((category) => category.id === categoryId)
                ?.full_path ?? null
            }
            paidAccountId={paidAccountId}
            onChange={setPaidAccountId}
          />

          <div className="space-y-2">
            <Label htmlFor="classification-notes">Notes</Label>
            <textarea
              id="classification-notes"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder="Why is this categorized this way? Context for export or CPA review."
              rows={3}
              className="flex min-h-[80px] w-full rounded-md border border-border bg-card px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            />
            <p className="text-xs text-muted-foreground">
              Saved with this transaction for export and review later.
            </p>
          </div>

          {error ? <p className="text-sm text-destructive">{error}</p> : null}

          <DialogFooter>
            <Button variant="outline" onClick={onClose} disabled={isPending}>
              Cancel
            </Button>
            <Button onClick={handleSave} disabled={isPending}>
              {isPending ? "Saving…" : "Save classification"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type BulkAssignDialogProps = {
  transactions: TransactionWithDetails[];
  entities: Pick<Entity, "id" | "name" | "slug">[];
  categoriesByEntity: Record<string, EntityCategory[]>;
  defaultEntityId: string;
  entitySlug: string;
  onClose: () => void;
  onComplete: (restores: UndoRestore[], count: number) => void;
};

function BulkAssignDialog({
  transactions,
  entities,
  categoriesByEntity,
  defaultEntityId,
  entitySlug,
  onClose,
  onComplete,
}: BulkAssignDialogProps) {
  const [isPending, startTransition] = useTransition();
  const [entityId, setEntityId] = useState(defaultEntityId);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<CategorySuggestion[]>([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [suggestionsError, setSuggestionsError] = useState<string | null>(null);
  // The rows' violet badges come from STORED per-row AI suggestions - a different engine than the
  // deterministic one above. Without this, a Find-similar batch of AI-suggested rows opened a
  // dialog whose chips only asked the deterministic engine, and the AI's answer vanished exactly
  // at the apply-in-bulk moment.
  const [aiSuggestions, setAiSuggestions] = useState<CategorySuggestion[]>([]);
  const [aiLoading, setAiLoading] = useState(false);

  const selectedEntity = entities.find((entity) => entity.id === entityId);
  const showCategories = (categoriesByEntity[selectedEntity?.slug ?? ""]?.length ?? 0) > 0;
  const suggestionEntitySlug = selectedEntity?.slug;
  const showSuggestions =
    suggestionEntitySlug === "gbsl" ||
    suggestionEntitySlug === "personal" ||
    suggestionEntitySlug === "acaa-austin" ||
    suggestionEntitySlug === "pflugerville" ||
    suggestionEntitySlug === "keller";
  const totalAmount = transactions.reduce((sum, tx) => sum + Number(tx.amount), 0);
  const suggestionKey = useMemo(
    () =>
      transactions
        .map((tx) => `${tx.description}|${tx.vendor ?? ""}`)
        .sort()
        .join("\n"),
    [transactions],
  );

  useEffect(() => {
    if (!showSuggestions || !suggestionEntitySlug) {
      setSuggestions([]);
      setSuggestionsLoading(false);
      setSuggestionsError(null);
      return;
    }

    let cancelled = false;
    setSuggestionsLoading(true);
    setSuggestionsError(null);

    getBulkCategorySuggestions({
      entitySlug: suggestionEntitySlug,
      transactions: transactions.map((tx) => ({
        description: tx.description,
        vendor: tx.vendor,
        amount: Number(tx.amount),
      })),
    })
      .then((result) => {
        if (cancelled) return;
        setSuggestions(result.suggestions);
        setSuggestionsError(result.error ?? null);
        setSuggestionsLoading(false);
      })
      .catch((fetchError: unknown) => {
        if (cancelled) return;
        setSuggestions([]);
        setSuggestionsError(
          fetchError instanceof Error ? fetchError.message : "Failed to load suggestions",
        );
        setSuggestionsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [showSuggestions, suggestionEntitySlug, suggestionKey, transactions]);

  const selectionIdsKey = useMemo(
    () =>
      transactions
        .map((tx) => tx.id)
        .sort()
        .join(","),
    [transactions],
  );

  useEffect(() => {
    let cancelled = false;
    setAiLoading(true);
    getAiCategorySuggestionsForSelection(selectionIdsKey.split(",").filter(Boolean))
      .then((result) => {
        if (cancelled) return;
        setAiSuggestions(result);
        setAiLoading(false);
      })
      .catch(() => {
        // AI chips are additive - a fetch failure just means none render.
        if (cancelled) return;
        setAiSuggestions([]);
        setAiLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectionIdsKey]);

  // Deterministic chips first (they carry prior-count evidence), then AI chips for categories the
  // deterministic engine did not already offer.
  const mergedSuggestions = useMemo(() => {
    const seen = new Set(suggestions.map((item) => item.categoryId));
    return [...suggestions, ...aiSuggestions.filter((item) => !seen.has(item.categoryId))];
  }, [suggestions, aiSuggestions]);

  function handleEntityChange(nextEntityId: string) {
    setEntityId(nextEntityId);
    const nextEntity = entities.find((entity) => entity.id === nextEntityId);
    const nextHasCategories = (categoriesByEntity[nextEntity?.slug ?? ""]?.length ?? 0) > 0;
    if (!nextHasCategories) {
      setCategoryId(null);
    }
  }

  function buildBulkSuggestionOutcome(chosenCategoryId: string | null): SuggestionOutcome | null {
    if (mergedSuggestions.length === 0 || transactions.length === 0) return null;
    const sample = transactions[0];
    return {
      transactionId: sample.id,
      classificationId: sample.classification.id,
      entityId,
      description: sample.description,
      vendor: sample.vendor,
      chosenCategoryId,
      suggestionsShown: mergedSuggestions.map((item) => ({
        categoryId: item.categoryId,
        source: item.source,
      })),
    };
  }

  function handleSave() {
    setError(null);
    const trimmedNotes = notes.trim();
    const applyNotes = trimmedNotes.length > 0;
    // #2: snapshot each row's prior entity+category BEFORE the write, so undo can restore each to its own.
    // When we stamp a shared note, also snapshot prior notes so undo can put them back.
    const restores: UndoRestore[] = transactions.map((tx) => ({
      classificationId: tx.classification.id,
      entityId: tx.classification.entity_id,
      categoryId: tx.classification.category_id,
      ...(applyNotes ? { notes: tx.classification.notes } : {}),
    }));
    startTransition(async () => {
      const result = await bulkReclassifyTransactions({
        classificationIds: transactions.map((tx) => tx.classification.id),
        entityId,
        categoryId: showCategories ? categoryId : null,
        entitySlug,
        ...(applyNotes ? { notes: trimmedNotes } : {}),
        suggestionOutcome: buildBulkSuggestionOutcome(showCategories ? categoryId : null),
      });

      if ("error" in result && result.error) {
        setError(result.error);
        return;
      }

      onComplete(restores, transactions.length);
      // C2: revalidatePath in the action already refreshes the RSC; no redundant router.refresh().
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Assign to {transactions.length} transactions</DialogTitle>
          <DialogDescription>
            Apply the same entity, category, and optional note to all selected transactions.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="rounded-md bg-muted p-3 text-sm">
            <p>
              <span className="text-muted-foreground">Selected:</span> {transactions.length} transactions
            </p>
            <p>
              <span className="text-muted-foreground">Combined amount:</span> {formatCurrency(totalAmount)}
            </p>
          </div>

          {showSuggestions || mergedSuggestions.length > 0 ? (
            <CategorySuggestionChips
              suggestions={mergedSuggestions}
              selectedCategoryId={categoryId}
              isLoading={suggestionsLoading || aiLoading}
              error={suggestionsError}
              entitySlug={suggestionEntitySlug}
              onSelect={setCategoryId}
            />
          ) : null}

          <ClassificationForm
            entities={entities}
            categoriesByEntity={categoriesByEntity}
            entityId={entityId}
            categoryId={categoryId}
            onEntityChange={handleEntityChange}
            onCategoryChange={setCategoryId}
            entityFieldId="bulk-entity"
            categoryFieldId="bulk-category"
          />

          <div className="space-y-2">
            <Label htmlFor="bulk-classification-notes">Notes</Label>
            <textarea
              id="bulk-classification-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              disabled={isPending}
              rows={3}
              className="flex min-h-[72px] w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              placeholder="Optional — applied to every selected transaction. Leave blank to keep each row's existing notes."
            />
          </div>

          {error ? <p className="text-sm text-destructive">{error}</p> : null}

          <DialogFooter>
            <Button variant="outline" onClick={onClose} disabled={isPending}>
              Cancel
            </Button>
            <Button onClick={handleSave} disabled={isPending}>
              {isPending ? "Saving…" : `Apply to ${transactions.length}`}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PaidCardField({
  categoryPath,
  paidAccountId,
  onChange,
}: {
  categoryPath: string | null;
  paidAccountId: string | null;
  onChange: (accountId: string | null) => void;
}) {
  const [cards, setCards] = useState<Array<{ id: string; display_name: string }>>([]);
  const isPayment = categoryPath === "Credit card payment";
  useEffect(() => {
    if (!isPayment || cards.length > 0) return;
    void listCreditCards().then(setCards);
  }, [isPayment, cards.length]);
  if (!isPayment) return null;
  return (
    <div className="space-y-1">
      <Label htmlFor="paid-card">Card paid</Label>
      <select
        id="paid-card"
        name="paid-card"
        className="flex h-12 w-full rounded-md border border-border bg-card px-3 text-sm"
        value={paidAccountId ?? ""}
        onChange={(event) => onChange(event.target.value || null)}
      >
        <option value="">Which card was paid?</option>
        {cards.map((card) => (
          <option key={card.id} value={card.id}>
            {card.display_name}
          </option>
        ))}
      </select>
      <p className="text-xs text-muted-foreground">
        The payment stays off the export. QuickBooks already has it from the bank feed.
      </p>
    </div>
  );
}
