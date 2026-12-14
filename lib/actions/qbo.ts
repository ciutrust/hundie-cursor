"use server";

import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireUser } from "@/lib/auth/require-user";
import type { QboAccountRule } from "@/lib/qbo/account-rules";
import { journalToCsv, recategorizeToCsv } from "@/lib/qbo/export-plan";
import { DEFAULT_OWNER_CONTRIBUTION_ACCOUNT } from "@/lib/qbo/gbsl-map";
import type { CategoryKind } from "@/lib/category-kind";
import { getQboExportPreview } from "@/lib/queries/qbo-export";
import { parsePeriodParams } from "@/lib/period";
import { splitLoanAmounts, suggestedMonthlyInterest, matchLoanLender } from "@/lib/qbo/loan-split";
import { splitTransaction } from "@/lib/actions/split-transaction";

const KINDS: CategoryKind[] = [
  "expense",
  "income",
  "transfer",
  "funding",
  "capital",
  "liability",
  "non_deductible",
];

export async function listCreditCards() {
  const auth = await requireUser();
  if (auth.error) return [];
  const { data } = await auth.supabase
    .from("accounts")
    .select("id, display_name")
    .eq("account_type", "credit_card")
    .eq("is_active", true)
    .order("display_name");
  return data ?? [];
}

export async function saveQboAccountRules(input: { accountId: string; rules: QboAccountRule[] }) {
  const auth = await requireUser();
  if (auth.error) return { error: auth.error };
  const rules = input.rules.map((rule) => ({
    name: rule.name?.trim() ? rule.name.trim() : null,
    ...(rule.from ? { from: rule.from } : {}),
    ...(rule.until ? { until: rule.until } : {}),
    ...(rule.company ? { company: rule.company } : {}),
  }));
  const { error } = await auth.supabase
    .from("accounts")
    .update({ qbo_account_rules: rules, updated_at: new Date().toISOString() })
    .eq("id", input.accountId);
  if (error) return { error: error.message };
  revalidatePath("/settings/accounts");
  revalidatePath("/reports/qbo-export");
  return { success: true as const };
}

export async function saveCategoryMapping(input: {
  categoryId: string;
  entityId: string;
  qboCompany: string;
  qboAccountFullName: string;
  qboAccountType: string;
  status: "mapped" | "needs_accountant" | "skip_on_export";
  allowParentPost: boolean;
}) {
  const auth = await requireUser();
  if (auth.error) return { error: auth.error };
  if (!["mapped", "needs_accountant", "skip_on_export"].includes(input.status)) {
    return { error: "Unknown mapping status" };
  }
  const db = auth.supabase as unknown as SupabaseClient;
  const account = input.status === "mapped" ? input.qboAccountFullName.trim() : "";
  if (input.status === "mapped" && !account) return { error: "A mapped category needs a QuickBooks account name." };
  const { error } = await db.from("category_mappings").upsert(
    {
      entity_id: input.entityId,
      category_id: input.categoryId,
      qbo_company: input.qboCompany,
      qbo_account_full_name: account || null,
      qbo_account_type: input.qboAccountType.trim() || null,
      status: input.status,
      allow_parent_post: input.allowParentPost,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "category_id,qbo_company" },
  );
  if (error) return { error: error.message };
  revalidatePath("/categories");
  revalidatePath("/reports/qbo-export");
  return { success: true as const };
}

export async function updateCategoryKind(input: { categoryId: string; kind: CategoryKind }) {
  const auth = await requireUser();
  if (auth.error) return { error: auth.error };
  if (!KINDS.includes(input.kind)) return { error: "Unknown category kind" };
  const { error } = await auth.supabase
    .from("categories")
    .update({ kind: input.kind, updated_at: new Date().toISOString() })
    .eq("id", input.categoryId);
  if (error) return { error: error.message };
  revalidatePath("/categories");
  revalidatePath("/review");
  return { success: true as const };
}

export async function createCategory(input: {
  entityId: string;
  name: string;
  kind: CategoryKind;
  parentId: string | null;
}) {
  const auth = await requireUser();
  if (auth.error) return { error: auth.error };
  const name = input.name.trim();
  if (!name) return { error: "Name is required" };
  if (!KINDS.includes(input.kind)) return { error: "Unknown category kind" };
  if (name.includes(":")) return { error: "Put the parent in the parent field. The name itself should not contain a colon." };

  let fullPath = name;
  if (input.parentId) {
    const { data: parent, error: parentError } = await auth.supabase
      .from("categories")
      .select("id, full_path, entity_id")
      .eq("id", input.parentId)
      .maybeSingle();
    if (parentError) return { error: parentError.message };
    if (!parent || parent.entity_id !== input.entityId) return { error: "Parent category is on a different entity" };
    fullPath = `${parent.full_path}:${name}`;
  }

  const { error } = await auth.supabase.from("categories").insert({
    entity_id: input.entityId,
    name,
    full_path: fullPath,
    parent_id: input.parentId,
    kind: input.kind,
    is_active: true,
  });
  if (error) return { error: error.message };
  revalidatePath("/categories");
  revalidatePath("/review");
  return { success: true as const, fullPath };
}

export async function recordQboExport(input: {
  company: string;
  periodType: string;
  periodAt: string;
  creditAccount?: string;
}) {
  const auth = await requireUser();
  if (auth.error) return { error: auth.error };
  const period = parsePeriodParams({ period: input.periodType, at: input.periodAt });
  if (!period.start) return { error: "Pick a period" };
  const preview = await getQboExportPreview({
    company: input.company,
    period,
    creditAccount: input.creditAccount,
  });
  if (preview.schemaMissing) {
    return { error: "Apply the QBO migrations before exporting. See the list on this page." };
  }
  if (preview.plan.blockers.length > 0) {
    return {
      error: "Export is blocked until every category in this period is mapped or explicitly skipped.",
      blockers: preview.plan.blockers,
    };
  }
  const db = auth.supabase as unknown as SupabaseClient;
  const { data: batch, error: batchError } = await db
    .from("export_batches")
    .insert({
      qbo_company: preview.company,
      period_start: period.start,
      period_end: period.end,
      credit_account: preview.creditAccount || DEFAULT_OWNER_CONTRIBUTION_ACCOUNT,
      recategorize_count: preview.plan.recategorize.length,
      journal_count: preview.plan.journal.length / 2,
      created_by: auth.user?.email ?? auth.user?.id ?? null,
    })
    .select("id")
    .single();
  if (batchError || !batch) return { error: batchError?.message ?? "Could not record the export batch" };

  const now = new Date().toISOString();
  for (const stamp of preview.plan.stamps) {
    const lookup = db
      .from("qbo_links")
      .select("id")
      .eq("transaction_id", stamp.transactionId)
      .eq("qbo_company", preview.company);
    const existing = await (stamp.legId ? lookup.eq("split_id", stamp.legId) : lookup.is("split_id", null)).maybeSingle();
    const payload = {
      transaction_id: stamp.transactionId,
      split_id: stamp.legId,
      qbo_company: preview.company,
      qbo_source_account: stamp.qboSourceAccount,
      export_batch_id: batch.id,
      exported_at: now,
      export_fingerprint: stamp.fingerprint,
      updated_at: now,
    };
    const write = existing.data?.id
      ? await db.from("qbo_links").update(payload).eq("id", existing.data.id)
      : await db.from("qbo_links").insert(payload);
    if (write.error) return { error: write.error.message };
  }

  revalidatePath("/reports/qbo-export");
  return {
    success: true as const,
    recategorizeCsv: recategorizeToCsv(preview.plan.recategorize),
    journalCsv: journalToCsv(preview.plan.journal),
    recategorizeCount: preview.plan.recategorize.length,
    journalCount: preview.plan.journal.length / 2,
  };
}

export async function previewLoanSplit(transactionId: string) {
  const auth = await requireUser();
  if (auth.error) return { error: auth.error };
  const { data: tx, error } = await auth.supabase
    .from("transactions")
    .select("id, amount, description, vendor, classification:classifications!inner(entity_id, category:categories(full_path))")
    .eq("id", transactionId)
    .maybeSingle();
  if (error) return { error: error.message };
  if (!tx) return { error: "Transaction not found" };
  const classification = Array.isArray(tx.classification) ? tx.classification[0] : tx.classification;
  const category = classification?.category;
  const categoryPath = (Array.isArray(category) ? category[0] : category)?.full_path ?? "";
  const lender = matchLoanLender(`${tx.description} ${tx.vendor ?? ""} ${categoryPath}`);
  if (!lender) {
    return { error: "This doesn't look like a BHG or F-150 loan payment. Use Split for anything else." };
  }
  const entityId = classification?.entity_id;
  if (!entityId) return { error: "Classify the entity before splitting the loan." };
  const { data: categories, error: catError } = await auth.supabase
    .from("categories")
    .select("id, full_path")
    .eq("entity_id", entityId)
    .in("full_path", [lender.principalPath, lender.interestPath]);
  if (catError) return { error: catError.message };
  const principal = categories?.find((row) => row.full_path === lender.principalPath);
  const interest = categories?.find((row) => row.full_path === lender.interestPath);
  if (!principal || !interest) {
    return {
      error: `Missing ${lender.principalPath} or ${lender.interestPath} on this entity. Apply the BHG migration, or add those categories first.`,
    };
  }

  const db = auth.supabase as unknown as SupabaseClient;
  const liability = await db
    .from("liabilities")
    .select("name, current_balance, interest_rate")
    .ilike("name", `%${lender.liabilityHint}%`)
    .limit(1);
  const row = ((liability.data ?? []) as Array<{
    name: string;
    current_balance: number | string;
    interest_rate: number | string | null;
  }>)[0];
  const suggested =
    row && row.interest_rate != null
      ? suggestedMonthlyInterest(Number(row.current_balance), Number(row.interest_rate))
      : null;

  return {
    success: true as const,
    lenderLabel: lender.label,
    principalCategoryId: principal.id,
    interestCategoryId: interest.id,
    principalPath: lender.principalPath,
    interestPath: lender.interestPath,
    entityId,
    amount: Number(tx.amount),
    suggestedInterest: suggested,
    liabilityName: row?.name ?? null,
    liabilityBalance: row ? Number(row.current_balance) : null,
    liabilityRate: row?.interest_rate != null ? Number(row.interest_rate) : null,
  };
}

export async function applyLoanSplit(input: {
  transactionId: string;
  entityId: string;
  entitySlug: string;
  principalCategoryId: string;
  interestCategoryId: string;
  interestAmount: number;
}) {
  const auth = await requireUser();
  if (auth.error) return { error: auth.error };
  const { data: tx, error } = await auth.supabase
    .from("transactions")
    .select("amount")
    .eq("id", input.transactionId)
    .maybeSingle();
  if (error) return { error: error.message };
  if (!tx) return { error: "Transaction not found" };
  const split = splitLoanAmounts(Number(tx.amount), input.interestAmount);
  if (!split.ok) return { error: split.error };
  return splitTransaction({
    transactionId: input.transactionId,
    entitySlug: input.entitySlug,
    legs: [
      { entityId: input.entityId, categoryId: input.principalCategoryId, amount: split.principal.toFixed(2) },
      { entityId: input.entityId, categoryId: input.interestCategoryId, amount: split.interest.toFixed(2) },
    ],
  });
}

