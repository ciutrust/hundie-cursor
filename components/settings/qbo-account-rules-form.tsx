"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveQboAccountRules } from "@/lib/actions/qbo";
import type { QboAccountRule } from "@/lib/qbo/account-rules";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function QboAccountRulesForm({
  accounts,
}: {
  accounts: Array<{ id: string; displayName: string; slug: string; rules: QboAccountRule[] }>;
}) {
  return (
    <section aria-labelledby="qbo-accounts-heading" className="space-y-3">
      <div className="space-y-1">
        <h2 id="qbo-accounts-heading" className="text-xl font-semibold">
          QuickBooks accounts
        </h2>
        <p className="max-w-2xl text-sm text-muted-foreground">
          The QBO bank or card name for each Hundie account. Leave the name empty when that account is not in
          QuickBooks. A from/until window is how Quicksilver stays Capital One only through 2026-06-30. The first
          matching window wins.
        </p>
      </div>
      <ul className="space-y-3">
        {accounts.map((account) => (
          <li key={account.id}>
            <AccountRulesEditor account={account} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function AccountRulesEditor({
  account,
}: {
  account: { id: string; displayName: string; slug: string; rules: QboAccountRule[] };
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [rules, setRules] = useState<QboAccountRule[]>(
    account.rules.length > 0 ? account.rules : [{ name: null, company: "gbsl" }],
  );

  function save(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await saveQboAccountRules({ accountId: account.id, rules });
      if ("error" in result && result.error) {
        setError(result.error);
        return;
      }
      router.refresh();
    });
  }

  return (
    <form onSubmit={save} className="space-y-3 rounded-lg border border-border bg-card p-3">
      <div>
        <p className="font-medium">{account.displayName}</p>
        <p className="text-xs text-muted-foreground">{account.slug}</p>
      </div>
      {rules.map((rule, index) => (
        <fieldset key={index} className="grid gap-2 sm:grid-cols-4">
          <legend className="sr-only">
            Rule {index + 1} for {account.displayName}
          </legend>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor={`${account.id}-name-${index}`}>QBO account name</Label>
            <Input
              id={`${account.id}-name-${index}`}
              value={rule.name ?? ""}
              placeholder="Not in QuickBooks"
              onChange={(event) =>
                setRules((current) =>
                  current.map((item, i) => (i === index ? { ...item, name: event.target.value || null } : item)),
                )
              }
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${account.id}-from-${index}`}>From</Label>
            <Input
              id={`${account.id}-from-${index}`}
              type="date"
              value={rule.from ?? ""}
              onChange={(event) =>
                setRules((current) =>
                  current.map((item, i) => (i === index ? { ...item, from: event.target.value || undefined } : item)),
                )
              }
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${account.id}-until-${index}`}>Until</Label>
            <Input
              id={`${account.id}-until-${index}`}
              type="date"
              value={rule.until ?? ""}
              onChange={(event) =>
                setRules((current) =>
                  current.map((item, i) => (i === index ? { ...item, until: event.target.value || undefined } : item)),
                )
              }
            />
          </div>
        </fieldset>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => setRules((current) => [...current, { name: null, company: rules[0]?.company ?? "gbsl" }])}
        >
          Add date window
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save QuickBooks account"}
        </Button>
      </div>
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
