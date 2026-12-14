import type { SupabaseClient } from "@supabase/supabase-js";
import type { PeriodRange } from "@/lib/period";
import { parseQboAccountRules, qboAccountForDate } from "@/lib/qbo/account-rules";
import { buildExportPlan, type ExportPlan, type ExportPlanLine } from "@/lib/qbo/export-plan";
import { DEFAULT_OWNER_CONTRIBUTION_ACCOUNT } from "@/lib/qbo/gbsl-map";
import { fetchLedgerExpenseLines } from "@/lib/queries/ledger-expense-lines";
import { createClient } from "@/lib/supabase/server";
import { chunk } from "@/lib/supabase/chunk";

export type QboExportPreview = {
  company: string;
  periodLabel: string;
  creditAccount: string;
  schemaMissing: boolean;
  plan: ExportPlan;
};

function missingSchema(message: string | undefined): boolean {
  return /does not exist|schema cache|category_mappings|qbo_links|qbo_account_rules/i.test(message ?? "");
}

export async function listParentCategoryPostings(entityId: string) {
  const supabase = await createClient();
  const { data: categories, error } = await supabase
    .from("categories")
    .select("id, parent_id, full_path")
    .eq("entity_id", entityId)
    .eq("is_active", true);
  if (error || !categories) return [];
  const parentIds = [
    ...new Set(categories.map((category) => category.parent_id).filter((id): id is string => Boolean(id))),
  ];
  if (parentIds.length === 0) return [];
  const { data, error: txError } = await supabase
    .from("transactions")
    .select(
      "id, transaction_date, amount, description, classification:classifications!inner(category:categories(full_path))",
    )
    .in("classification.category_id", parentIds)
    .order("transaction_date", { ascending: false })
    .limit(40);
  if (txError) return [];
  return (data ?? []).map((row) => {
    const classification = Array.isArray(row.classification) ? row.classification[0] : row.classification;
    const category = classification?.category;
    const path = (Array.isArray(category) ? category[0] : category)?.full_path ?? "";
    return {
      id: row.id,
      date: row.transaction_date,
      amount: Number(row.amount),
      description: row.description,
      category: path,
    };
  });
}

export async function getQboExportPreview(input: {
  company: string;
  period: PeriodRange;
  creditAccount?: string;
  includeSplitReplacements?: boolean;
}): Promise<QboExportPreview> {
  const company = input.company === "keller" ? "keller" : "gbsl";
  const creditAccount = input.creditAccount?.trim() || DEFAULT_OWNER_CONTRIBUTION_ACCOUNT;
  const supabase = await createClient();
  const db = supabase as unknown as SupabaseClient;

  const { data: entity, error: entityError } = await supabase
    .from("entities")
    .select("id")
    .eq("slug", company)
    .maybeSingle();
  if (entityError) throw entityError;
  if (!entity) {
    return {
      company,
      periodLabel: input.period.label,
      creditAccount,
      schemaMissing: false,
      plan: buildExportPlan([]),
    };
  }

  const accountsQuery = await supabase.from("accounts").select("id, slug, display_name, qbo_account_rules");
  if (accountsQuery.error && missingSchema(accountsQuery.error.message)) {
    return {
      company,
      periodLabel: input.period.label,
      creditAccount,
      schemaMissing: true,
      plan: buildExportPlan([]),
    };
  }
  if (accountsQuery.error) throw accountsQuery.error;

  const accounts = new Map(
    (accountsQuery.data ?? []).map((account) => [
      account.id,
      {
        slug: account.slug,
        name: account.display_name,
        rules: parseQboAccountRules(account.qbo_account_rules),
      },
    ]),
  );

  const { data: categories, error: categoryError } = await supabase
    .from("categories")
    .select("id, full_path, kind")
    .eq("entity_id", entity.id);
  if (categoryError) throw categoryError;
  const categoryById = new Map((categories ?? []).map((category) => [category.id, category]));

  const mappingsQuery = await db
    .from("category_mappings")
    .select("category_id, status, qbo_account_full_name")
    .eq("qbo_company", company);
  if (mappingsQuery.error && missingSchema(mappingsQuery.error.message)) {
    return {
      company,
      periodLabel: input.period.label,
      creditAccount,
      schemaMissing: true,
      plan: buildExportPlan([]),
    };
  }
  if (mappingsQuery.error) throw mappingsQuery.error;
  const mappingByCategory = new Map(
    ((mappingsQuery.data ?? []) as Array<{
      category_id: string;
      status: "mapped" | "needs_accountant" | "skip_on_export";
      qbo_account_full_name: string | null;
    }>).map((row) => [row.category_id, row]),
  );

  const lines = await fetchLedgerExpenseLines({
    supabase,
    start: input.period.start,
    end: input.period.end,
    entityId: entity.id,
  });

  const transactionIds = [...new Set(lines.map((line) => line.id))];
  const paidByTransaction = new Map<string, string | null>();
  const linkKey = (transactionId: string, legId: string | null) => `${transactionId}|${legId ?? ""}`;
  const links = new Map<string, { qbo_category: string | null; export_fingerprint: string | null }>();

  for (const ids of chunk(transactionIds, 200)) {
    const paid = await supabase
      .from("classifications")
      .select("transaction_id, paid_account_id")
      .in("transaction_id", ids);
    if (paid.error) throw paid.error;
    for (const row of paid.data ?? []) {
      const account = row.paid_account_id ? accounts.get(row.paid_account_id) : null;
      paidByTransaction.set(row.transaction_id, account?.name ?? null);
    }

    const linked = await db
      .from("qbo_links")
      .select("transaction_id, split_id, qbo_category, export_fingerprint")
      .eq("qbo_company", company)
      .in("transaction_id", ids);
    if (linked.error && missingSchema(linked.error.message)) {
      return {
        company,
        periodLabel: input.period.label,
        creditAccount,
        schemaMissing: true,
        plan: buildExportPlan([]),
      };
    }
    if (linked.error) throw linked.error;
    for (const row of (linked.data ?? []) as Array<{
      transaction_id: string;
      split_id: string | null;
      qbo_category: string | null;
      export_fingerprint: string | null;
    }>) {
      links.set(linkKey(row.transaction_id, row.split_id), {
        qbo_category: row.qbo_category,
        export_fingerprint: row.export_fingerprint,
      });
    }
  }

  const planLines: ExportPlanLine[] = lines.map((line) => {
    const account = line.account?.id ? accounts.get(line.account.id) : null;
    const category = line.classification.category_id
      ? categoryById.get(line.classification.category_id)
      : null;
    const mapping = line.classification.category_id
      ? mappingByCategory.get(line.classification.category_id)
      : undefined;
    const link = links.get(linkKey(line.id, line.legId));
    const whole = links.get(linkKey(line.id, null));
    return {
      transactionId: line.id,
      legId: line.legId,
      date: line.transaction_date,
      amount: line.amount,
      payee: line.vendor?.trim() || line.description,
      description: line.description,
      categoryId: line.classification.category_id,
      categoryPath: category?.full_path ?? line.classification.category?.full_path ?? null,
      storedKind: category?.kind ?? line.classification.category?.kind ?? null,
      qboSourceAccount: account ? qboAccountForDate(account.rules, line.transaction_date, company) : null,
      mappingStatus: mapping?.status ?? null,
      qboTargetAccount: mapping?.qbo_account_full_name ?? null,
      priorQboCategory: link?.qbo_category ?? whole?.qbo_category ?? null,
      priorFingerprint: link?.export_fingerprint ?? null,
      priorWholeExported: Boolean(line.legId && whole?.export_fingerprint),
      paidCardName: paidByTransaction.get(line.id) ?? null,
    };
  });

  return {
    company,
    periodLabel: input.period.label,
    creditAccount,
    schemaMissing: false,
    plan: buildExportPlan(planLines, {
      creditAccount,
      includeSplitReplacements: input.includeSplitReplacements,
    }),
  };
}
