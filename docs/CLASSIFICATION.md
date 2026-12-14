# Classification guide — for agents and operators

> **Audience:** Cursor agents, Alex (classifier), future Claudia.  
> **Code truth:** `lib/category-expense.ts`, `lib/category-review.ts`, `lib/transaction-filters.ts`, `lib/suggestions/category-suggestions.ts`, `lib/suggestions/amount-aware-ranking.ts`, `lib/suggestions/blend-ranking.ts`, migrations under `supabase/migrations/`.

Human-in-the-loop always — suggestions help; Alex confirms every category.

---

## Category charts by entity

### GBSL (`gbsl`)

- **Source:** QuickBooks chart (~47 expense categories) from `import:qb-gbsl` + Hundie-native **non-expense** rows.
- **QB-aligned expenses:** Advertising & Marketing, Franchise Fees, Software, Contract Labor, Meals & Entertainment, etc. (see `docs/PROJECT_CONTEXT.md`).
- **Hundie-only (non-expense):**
  - `Credit card payment` — checking → card/LOC payments; **not P&L**
  - `Refund / credit` — voluntary refunds / merchant credits; **not P&L**
- **Hundie-only (expense):**
  - `Chargeback` — member/customer card disputes (issuer pullback); **counts as expense**
  - `Fraudulent charge` — unauthorized / stolen charges on your card; **counts as expense** (pair issuer refunds with `Refund / credit`)
- **CPA review:** `Ask My Accountant` — imported from QB; still needs Alex's call (treated as review backlog, not final).

### Personal (`personal`)

28 tax-aware categories — see `supabase/migrations/20260626120000_seed_personal_categories.sql`.

**Notable:**

| Category | Use |
|----------|-----|
| `Credit card payment` | Autopay / online transfer to pay a card |
| `Transfer / Zelle (personal)` | Moving money, not spend |
| `Refund / credit` | Refunds, credits |
| `Fraudulent charge` | Unauthorized / stolen card charges (pair refunds with Refund / credit) |
| `Credit card interest (non-deductible)` | CC interest on personal cards (added Jun 2026) |
| `Mortgage payment` | Whole mortgage payment as one line — **no principal/interest split** (split is QBO's job); added Jul 2026 |
| `HELOC payment` | Whole HELOC payment as one line — no split (added Jul 2026) |
| `→ GBSL business expense` | Staging — reclassify to GBSL + QB category |

### Austin ACAA & Pflugerville (`acaa-austin`, `pflugerville`)

Schedule E rental charts — see `supabase/migrations/20260627120000_rental_categories_and_account_settings.sql` plus `20260629120000_add_transfer_and_rental_categories.sql`.

**Added Jun 2026:**

| Category | Use |
|----------|-----|
| `Bank fees` | Past due fees, late fees on rental CC |
| `Interest expense (credit card)` | CC purchase interest (not mortgage) |
| `Meals & entertainment (rental)` | Tenant meals, property-related dining |

**Added Jul 2026** (`20260701120000_mortgage_heloc_payment_categories.sql`) — counted expenses on Pflugerville + Austin ACAA (136 Anita):

| Category | Use |
|----------|-----|
| `Mortgage payment` | Whole mortgage payment as one line — **no principal/interest split** (split is QBO's job) |
| `HELOC payment` | Whole HELOC payment as one line — no split |

**Non-expense (already seeded):** `Refund / credit`, `Mortgage principal payment`, `Security deposit movement`, reclassify staging rows.

---

## Non-expense vs operating expense

**File:** `lib/category-expense.ts`

Some categories move money or stage reclassification — they must **not** inflate expense totals on `/review`, entity summaries, or reports.

```typescript
// isOperatingExpense(amount, categoryFullPath) === true only when:
//   amount > 0 AND category NOT IN NON_EXPENSE_CATEGORY_PATHS
```

**Excluded paths (canonical list in code):**

- `Credit card payment`
- `Transfer / Zelle (personal)`
- `Refund / credit`
- `Intercompany — pending`
- `Mortgage principal payment`
- `Security deposit movement`
- `→ GBSL business expense`, `→ Keller business expense`, `→ Austin ACAA (136 Anita)`, `→ Pflugerville rental`, `→ Personal (mis-posted)`
- `Mixed / pending allocation`

**Where exclusion applies:** `getEntitySummaries`, entity page header total, monthly entity matrix YTD, `getReportByEntity`.

**Where exclusion does NOT apply:** category breakdown rows, category × month matrix (transfers show in their own row — correct for drill-down).

**QuickBooks alignment:** QB export skips Credit Card Payments and account-to-account transfers. Hundie classifies checking-side payment rows as `Credit card payment` (and records which card was paid) so they stay out of expense roll-ups while remaining searchable. Hundie keeps its own category names and maps them to QBO accounts (`/categories`, `/reports/qbo-export`). `BHG Loan` (was CNB Loan), `Ford Motor Credit - F150`, `Ford Focus`, and `NP Alejandro Siqueira` are liabilities. `2023 F-150 Lightning` is capital. Split a loan draft into principal and interest with the Loan button.

### Refunds & credits — import behavior (C2, since 0.2.2)

Card **refunds/credits** now import as **negative-amount** rows. (Before this change all five issuer parsers dropped them at parse time, so `Refund / credit` was unreachable from card data.) Practically:

- Classify a refund as **`Refund / credit`**. The negative amount keeps it out of the `amount > 0` expense totals automatically; it still shows in the category drill-down and the CSV export (`counts_as_expense = no`).
- Classify a **member/customer card dispute** (issuer pullback) as **`Chargeback`** on GBSL — not `Refund / credit` (voluntary refunds / merchant credits).
- Classify an **unauthorized / stolen charge on your card** as **`Fraudulent charge`** (expense). When the issuer refunds it, classify that negative row as **`Refund / credit`**. Same note on both (e.g. `Fraud — issuer refunding`). Totals stay gross — the refund does not auto-net the fraud expense in Hundie.
- Card **payments** (paying off the card) and **checking deposits / income** are still dropped at import — they are not spend.
- Totals stay **gross**: a refund is a visible row, not auto-netted against the original charge. Net spend = charges − refunds; the netting and tax treatment happen in **QBO**, not here (Hundie is expense control, not the books).
- **Backfill:** to pull in refunds from CSVs imported before this change, **re-import the card CSVs** — dedupe is safe, so existing charges are not duplicated (`npm run import:cards:apply`; bare `import:cards` is dry-run). See [RUN.md](../RUN.md) for `cleanup:ledger-dupes` if legacy double-imports exist.

---

## Review backlog

**File:** `lib/category-review.ts`

Transactions need review when:

- `category_id IS NULL` (Unclassified), or
- category is `Ask My Accountant` (CPA review bucket)

**UI:** `/review/unclassified` · **Unclassified & AMA** toggle next to Select all on transaction lists (`reviewBacklogOnly` in `lib/transaction-filters.ts`).

---

## Operator cheat sheet (common patterns)

| Pattern | Entity | Category |
|---------|--------|----------|
| `GOOGLE *ADS…` | GBSL (or Personal → reclassify) | Advertising & Marketing |
| `GOOGLE *Workspace…` | GBSL / Personal | Software or Dues & Subscriptions |
| `ONLINE TRANSFER … TO SIGNIFY/VISA …` | GBSL | **Credit card payment** (not Labor) |
| `ONLINE TRANSFER … TO BUSINESSLINE …` | GBSL | **Credit card payment** (LOC treated as card) |
| `ZELLE … REFUND` | entity of original charge | **Refund / credit** |
| Member/customer card dispute (issuer pullback) | GBSL | **Chargeback** (not Refund / credit) |
| Unauthorized / stolen charge on your card | entity of the card | **Fraudulent charge** |
| Issuer fraud refund (negative) | same entity | **Refund / credit** |
| `IN *GRACIE BARRA …` ~$125 | GBSL | **Software** (CRM) |
| `IN *GRACIE BARRA …` ~$850–900 | GBSL | **Franchise Fees** |
| `PAST DUE FEE` on rental CC | acaa-austin / pflugerville | **Bank fees** |
| `INTEREST CHARGE:PURCHASES` on rental CC | acaa-austin / pflugerville | **Interest expense (credit card)** |
| Personal CC interest | personal | **Credit card interest (non-deductible)** |

**Notes field:** Use for context (tenant name, refund reason, CPA questions) — saved on classification, included in CSV export. For Amazon card charges, use the **Amazon desk** (`/amazon`): upload a Your Orders export, match shipment → charge, confirm (or split); notes get item summary + order URL automatically. See [AMAZON-DESK.md](./AMAZON-DESK.md).

---

## How suggestions work (Phase 2–3)

**Files:** `lib/suggestions/category-suggestions.ts`, `lib/suggestions/amount-aware-ranking.ts`, `lib/actions/suggestions.ts`, `lib/suggestions/blend-ranking.ts`

1. Extract **vendor search tokens** from description (strips digits, normalizes `GOOGLE *ADS` → `google ads`).
2. Match against:
   - **QB training** (`qb_training_expenses`) — GBSL only
   - **Confirmed ledger** — same entity, same vendor tokens
   - **Suggestion events** — accept/reject weights (`suggestion_events` table)
   - **Amount buckets** — same vendor key, grouped by exact/nearest amount (≥2 prior confirmations)
3. Return top 3 with confidence (high / medium / low). Source may be `amount_match` when amount bucket dominates.

**Amount-aware (shipped on `feature/amount-aware-suggestions`):**

- Same vendor, different category by amount (Gracie Barra $125 = Software, $850 = Franchise Fees)
- Requires **≥2** prior confirmations at that amount bucket before re-ranking kicks in
- Bulk assign uses amount when **>50%** of selected txs share the same amount
- Verify: `npm run verify:amount-aware` · Spec: [PHASE3_PLAN.md § Amount-aware](./PHASE3_PLAN.md#amount-aware-rules-phase-33--shipped)

**Description-token learning:** Google Ads vs Workspace (`ADS` vs `Workspace` substrings).

**Fast operator workflows:**

- **AI Review screen** (`/review/ai`): each vendor-group line has an editable **Entity** + **Category** dropdown (prefilled from the AI suggestion) and an **Assign** button. Assign applies to the **selected** rows in the group (all selected by default; uncheck to exclude). Keeping the AI pick logs an `accept`; overriding the category saves **your** category, logs a `reject` of the AI's pick, and still **trains** the deterministic engine (confirmed history + a reject-credits-chosen rule). Accept-rate by source (AI vs deterministic) shows on `/reports/ai-suggestions`.
- **Find similar** (`/review/<entity>` rows): narrows the list to the same vendor (vendor-key match) and selects them all, so the existing bulk **Assign category** applies to the whole vendor in one click. Scope is the current screen (month/entity); a `Similar:` chip clears it.

---

## Migrations reference (Jun 2026 category work)

| Migration | What |
|-----------|------|
| `20260626120000_seed_personal_categories.sql` | Personal chart (28 categories) |
| `20260627120000_rental_categories_and_account_settings.sql` | Austin ACAA + Pflugerville Schedule E chart |
| `20260629120000_add_transfer_and_rental_categories.sql` | GBSL transfer categories, Personal CC interest, rental Bank fees / CC interest / meals |
| `20260905170000_gbsl_chargeback_category.sql` | GBSL `Chargeback` (expense — member card disputes) |
| `20260905180000_gbsl_chargeback_kind_expense.sql` | Ensure GBSL `Chargeback` kind is expense (fix if seeded as transfer) |
| `20260906000000_fraudulent_charge_category.sql` | `Fraudulent charge` (expense) on Personal, GBSL, Keller, rentals |
| `20260907000000_amazon_desk.sql` | Amazon desk tables (import batches, shipments, charge links) |
| `20260701120000_mortgage_heloc_payment_categories.sql` | `Mortgage payment` + `HELOC payment` (counted) on Pflugerville, Austin ACAA, Personal |

---

## Related docs

- [AMAZON-DESK.md](./AMAZON-DESK.md) — Amazon Orders export → charge linking
- [PHASE3_PLAN.md](./PHASE3_PLAN.md) — learning loop, amount-aware rules (shipped)
- [PERSONAL_CATEGORIES_AND_REPORTS_PLAN.md](./PERSONAL_CATEGORIES_AND_REPORTS_PLAN.md) — Personal chart design
- [PROJECT_CONTEXT.md](./PROJECT_CONTEXT.md) — QB import rules, entity model
