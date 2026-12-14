/**
 * QuickBooks account names for a Hundie bank/card, with the same from/until shape as
 * accounts.date_rules. `name: null` means the account is not in that QBO company on
 * those dates (personal cards, and Quicksilver after it moves to Personal).
 *
 * The first rule whose window contains the date wins. A rule with neither bound matches
 * every date that reaches it.
 */

export type QboAccountRule = {
  name: string | null;
  from?: string;
  until?: string;
  company?: string;
};

export function parseQboAccountRules(value: unknown): QboAccountRule[] {
  if (!Array.isArray(value)) return [];
  const rules: QboAccountRule[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const name = row.name === null ? null : typeof row.name === "string" ? row.name : null;
    if (row.name !== null && typeof row.name !== "string") continue;
    const rule: QboAccountRule = { name };
    if (typeof row.from === "string" && row.from) rule.from = row.from;
    if (typeof row.until === "string" && row.until) rule.until = row.until;
    if (typeof row.company === "string" && row.company) rule.company = row.company;
    rules.push(rule);
  }
  return rules;
}

export function qboAccountForDate(
  rules: QboAccountRule[],
  isoDate: string,
  company?: string,
): string | null {
  for (const rule of rules) {
    if (company && rule.company && rule.company !== company) continue;
    if (rule.from && isoDate < rule.from) continue;
    if (rule.until && isoDate > rule.until) continue;
    return rule.name;
  }
  return null;
}

/** Seeded in the migration. Kept here so the date-window tests lock the Quicksilver cutover. */
export const SEEDED_QBO_ACCOUNT_RULES: Record<string, QboAccountRule[]> = {
  "wf-gbsl-checking": [{ company: "gbsl", name: "Navigate Business Checking℠ (3196)" }],
  "wf-gbsl-cc": [{ company: "gbsl", name: "Visa 0577" }],
  "wf-gbsl-claudia-cc": [{ company: "gbsl", name: "Claudia's WF Business 1576 (was 8363)" }],
  "wf-gbsl-business-line": [{ company: "gbsl", name: "Line of Credit 4670" }],
  "cap-one-quicksilver-claudia": [
    { company: "gbsl", name: "Capital One", until: "2026-06-30" },
    { company: "gbsl", name: null, from: "2026-07-01" },
  ],
  "amex-alex-personal": [{ name: null }],
  "citi-aadvantage-alex": [{ name: null }],
  "citi-strata-claudia": [{ name: null }],
  "united-chase-claudia": [{ name: null }],
  "wf-personal-cc": [{ name: null }],
  "cap-one-alex-platinum": [{ name: null }],
  "wf-personal-checking": [{ name: null }],
  "cap-one-acaa-austin": [{ name: null }],
  "wf-anita-checking": [{ name: null }],
  "wf-keller-services-checking": [{ company: "keller", name: "Keller Services LLC (7142)" }],
  "wf-keller-jroots-checking": [{ company: "keller", name: "Jroots Keller Academ (1622)" }],
  "wf-keller-services-cc": [{ company: "keller", name: "MasterCard (0448)" }],
};
