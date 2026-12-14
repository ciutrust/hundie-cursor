import { parseQboAccountRules } from "@/lib/qbo/account-rules";
import { createClient } from "@/lib/supabase/server";

export type AccountDateRule = {
  from?: string;
  until?: string;
  entity_slug: string;
};

export type AccountWithEntity = {
  id: string;
  display_name: string;
  slug: string;
  account_type: string;
  issuer_parser: string;
  mixed_use: boolean;
  date_rules: AccountDateRule[];
  qbo_account_rules: import("@/lib/qbo/account-rules").QboAccountRule[];
  default_entity: { id: string; name: string; slug: string } | null;
};

export async function getAccountsWithEntities(): Promise<AccountWithEntity[]> {
  const supabase = await createClient();
  const select = `
      id,
      display_name,
      slug,
      account_type,
      issuer_parser,
      mixed_use,
      date_rules,
      qbo_account_rules,
      default_entity:entities!accounts_default_entity_id_fkey(id, name, slug)
    `;
  let { data, error } = await supabase.from("accounts").select(select).eq("is_active", true).order("display_name");

  // The column arrives with the QBO migration. Until then the accounts page still loads.
  if (error && /qbo_account_rules/i.test(error.message)) {
    const fallback = await supabase
      .from("accounts")
      .select(
        `
        id,
        display_name,
        slug,
        account_type,
        issuer_parser,
        mixed_use,
        date_rules,
        default_entity:entities!accounts_default_entity_id_fkey(id, name, slug)
      `,
      )
      .eq("is_active", true)
      .order("display_name");
    data = (fallback.data ?? []).map((row) => ({ ...row, qbo_account_rules: [] }));
    error = fallback.error;
  }

  if (error) throw error;

  return (data ?? []).map((row) => ({
    id: row.id,
    display_name: row.display_name,
    slug: row.slug,
    account_type: row.account_type,
    issuer_parser: row.issuer_parser,
    mixed_use: row.mixed_use,
    date_rules: Array.isArray(row.date_rules) ? (row.date_rules as AccountDateRule[]) : [],
    qbo_account_rules: parseQboAccountRules(
      "qbo_account_rules" in row ? (row as { qbo_account_rules: unknown }).qbo_account_rules : [],
    ),
    default_entity: row.default_entity,
  }));
}
