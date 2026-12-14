import { QboAccountRulesForm } from "@/components/settings/qbo-account-rules-form";
import { getAccountsWithEntities } from "@/lib/queries/accounts";

export default async function QboLinkPage() {
  const accounts = await getAccountsWithEntities();

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-sm font-medium text-primary">Settings</p>
        <h1 className="text-3xl font-semibold tracking-tight">QBO Link</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Each Hundie account and the QuickBooks bank or card it maps to. A blank name means that account is not in
          QuickBooks. From and until dates limit a name to a window, the way Quicksilver is Capital One only through
          2026-06-30. The first matching window wins.
        </p>
      </div>
      <QboAccountRulesForm
        accounts={accounts.map((account) => ({
          id: account.id,
          displayName: account.display_name,
          slug: account.slug,
          rules: account.qbo_account_rules,
        }))}
      />
    </div>
  );
}