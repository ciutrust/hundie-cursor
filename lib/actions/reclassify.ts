"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logSuggestionEvent, type SuggestionOutcome } from "@/lib/actions/suggestion-events";
import { chunk } from "@/lib/supabase/chunk";
import { mentionsMissingColumn } from "@/lib/supabase/errors";
import { createClient } from "@/lib/supabase/server";

export type ReclassifyInput = {
  classificationId: string;
  entityId: string;
  categoryId: string | null;
  notes: string | null;
  month: string;
  entitySlug: string;
  /** Set when the category is Credit card payment. */
  paidAccountId?: string | null;
  suggestionOutcome?: SuggestionOutcome | null;
};

export type BulkReclassifyInput = {
  classificationIds: string[];
  entityId: string;
  categoryId: string | null;
  entitySlug: string;
  /** When set, stamps this note onto every selected row. Omit to leave existing notes unchanged. */
  notes?: string | null;
  suggestionOutcome?: SuggestionOutcome | null;
};

export async function reclassifyTransaction(input: ReclassifyInput) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { error: "Not authenticated" };
  }

  const notes = input.notes?.trim() || null;
  const paidAccountId = await paidAccountForCategory(supabase, input.categoryId, input.paidAccountId);

  if (input.categoryId) {
    const guard = await assertCategoryAssignable(supabase, input.categoryId, input.entityId);
    if (guard) return guard;
  }

  const classifiedAt = new Date().toISOString();
  const payload = {
    entity_id: input.entityId,
    category_id: input.categoryId,
    notes,
    classified_by: user.email ?? user.id,
    classified_at: classifiedAt,
  };
  let { error } = await supabase
    .from("classifications")
    .update({ ...payload, paid_account_id: paidAccountId })
    .eq("id", input.classificationId);
  if (error && mentionsMissingColumn(error, "paid_account_id")) {
    const fallback = await supabase.from("classifications").update(payload).eq("id", input.classificationId);
    error = fallback.error;
  }

  if (error) {
    return { error: error.message };
  }

  if (input.suggestionOutcome) {
    await logSuggestionEvent(input.suggestionOutcome, user.email ?? user.id);
  }

  revalidatePath("/review");
  revalidatePath(`/review/${input.entitySlug}`);
  revalidatePath("/review/unclassified");
  // The /transactions browser and the expense-report detail render these same rows, so an edit made
  // from either surface has to refresh them too. The detail route needs its own dynamic-path
  // invalidation — revalidatePath("/expense-reports") does NOT match "/expense-reports/0001".
  revalidatePath("/transactions");
  revalidatePath("/reports/transactions");
  revalidatePath("/expense-reports");
  revalidatePath("/expense-reports/[number]", "page");

  return { success: true };
}

export async function bulkReclassifyTransactions(input: BulkReclassifyInput) {
  if (input.classificationIds.length === 0) {
    return { error: "No transactions selected" };
  }

  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { error: "Not authenticated" };
  }

  if (input.categoryId) {
    const guard = await assertCategoryAssignable(supabase, input.categoryId, input.entityId);
    if (guard) return guard;
  }

  // A2: chunk the id list — select-all / find-similar can exceed ~420 ids, and `.in()` on a PATCH
  // rides the URL, so an unchunked bulk reclassify would 400 and save nothing.
  const classifiedAt = new Date().toISOString();
  const notesProvided = input.notes !== undefined;
  const notes = notesProvided ? input.notes?.trim() || null : undefined;
  for (const ids of chunk(input.classificationIds, 200)) {
    const payload = {
      entity_id: input.entityId,
      category_id: input.categoryId,
      classified_by: user.email ?? user.id,
      classified_at: classifiedAt,
      ...(notesProvided ? { notes } : {}),
    };
    let { error } = await supabase
      .from("classifications")
      .update({ ...payload, paid_account_id: null })
      .in("id", ids);
    if (error && mentionsMissingColumn(error, "paid_account_id")) {
      const fallback = await supabase.from("classifications").update(payload).in("id", ids);
      error = fallback.error;
    }

    if (error) {
      return { error: error.message };
    }
  }

  if (input.suggestionOutcome) {
    await logSuggestionEvent(input.suggestionOutcome, user.email ?? user.id);
  }

  revalidatePath("/review");
  revalidatePath(`/review/${input.entitySlug}`);
  revalidatePath("/review/unclassified");
  // The /transactions browser and the expense-report detail render these same rows, so an edit made
  // from either surface has to refresh them too. The detail route needs its own dynamic-path
  // invalidation — revalidatePath("/expense-reports") does NOT match "/expense-reports/0001".
  revalidatePath("/transactions");
  revalidatePath("/reports/transactions");
  revalidatePath("/expense-reports");
  revalidatePath("/expense-reports/[number]", "page");

  return { success: true, count: input.classificationIds.length };
}

async function assertCategoryAssignable(
  supabase: Awaited<ReturnType<typeof createClient>>,
  categoryId: string,
  entityId: string,
): Promise<{ error: string } | null> {
  const { data: category, error: categoryError } = await supabase
    .from("categories")
    .select("entity_id, full_path")
    .eq("id", categoryId)
    .maybeSingle();
  if (categoryError) return { error: categoryError.message };
  if (!category || category.entity_id !== entityId) {
    return { error: "Category does not belong to the selected entity" };
  }

  const { data: children, error: childError } = await supabase
    .from("categories")
    .select("id")
    .eq("parent_id", categoryId);
  if (childError) return { error: childError.message };
  if (!children || children.length === 0) return null;

  const db = supabase as unknown as SupabaseClient;
  const { data: mapping, error: mapError } = await db
    .from("category_mappings")
    .select("allow_parent_post")
    .eq("category_id", categoryId)
    .maybeSingle();
  if (mapError) return null;
  if (!mapping?.allow_parent_post) {
    return {
      error: `${category.full_path} has sub-accounts. Pick a child. Posting here is allowed only when the QuickBooks mapping says this parent is the QBO account (for example Rent Expense).`,
    };
  }
  return null;
}

async function paidAccountForCategory(
  supabase: Awaited<ReturnType<typeof createClient>>,
  categoryId: string | null,
  paidAccountId: string | null | undefined,
): Promise<string | null> {
  if (!categoryId) return null;
  const { data: category } = await supabase.from("categories").select("full_path").eq("id", categoryId).maybeSingle();
  if (category?.full_path !== "Credit card payment") return null;
  return paidAccountId ?? null;
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}
