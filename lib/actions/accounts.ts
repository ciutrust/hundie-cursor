"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/require-user";
import type { QboAccountRule } from "@/lib/qbo/account-rules";
import type { AccountDateRule } from "@/lib/queries/accounts";

export async function updateAccountSettings(input: {
  accountId: string;
  defaultEntityId: string;
  dateRules: AccountDateRule[];
  qboAccountRules?: QboAccountRule[];
}) {
  const auth = await requireUser();
  if (auth.error) return { error: auth.error };

  const supabase = auth.supabase;

  const cleanedRules = input.dateRules
    .filter((rule) => rule.entity_slug && (rule.from || rule.until))
    .map((rule) => ({
      ...(rule.from ? { from: rule.from } : {}),
      ...(rule.until ? { until: rule.until } : {}),
      entity_slug: rule.entity_slug,
    }));

  const qboAccountRules = (input.qboAccountRules ?? [])
    .filter((rule) => rule.name !== undefined)
    .map((rule) => ({
      name: rule.name?.trim() ? rule.name.trim() : null,
      ...(rule.from ? { from: rule.from } : {}),
      ...(rule.until ? { until: rule.until } : {}),
      ...(rule.company ? { company: rule.company } : {}),
    }));

  const { error } = await supabase
    .from("accounts")
    .update({
      default_entity_id: input.defaultEntityId,
      date_rules: cleanedRules,
      ...(input.qboAccountRules ? { qbo_account_rules: qboAccountRules } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("id", input.accountId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath("/settings/accounts");
  revalidatePath("/review");
  return { success: true };
}
