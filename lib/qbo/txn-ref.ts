/** Stable key for one QBO export line: date, absolute amount, source account, Num. */
export function qboTxnRef(parts: {
  transactionDate: string;
  amount: number | string;
  sourceAccount?: string | null;
  transactionNum?: string | null;
}): string {
  const amount = Math.abs(Number(parts.amount)).toFixed(2);
  const source = (parts.sourceAccount ?? "").trim();
  const num = (parts.transactionNum ?? "").trim();
  return `${parts.transactionDate}|${amount}|${source}|${num}`;
}

export function exportFingerprint(parts: {
  date: string;
  amount: number;
  targetAccount: string;
  sourceAccount: string | null;
  payee: string;
  categoryId: string | null;
  legId: string | null;
}): string {
  return [
    parts.date,
    parts.amount.toFixed(2),
    parts.targetAccount,
    parts.sourceAccount ?? "",
    parts.payee,
    parts.categoryId ?? "",
    parts.legId ?? "",
  ].join("|");
}
