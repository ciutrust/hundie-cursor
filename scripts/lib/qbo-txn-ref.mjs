/** Plain-node twin of lib/qbo/txn-ref.ts `qboTxnRef`. Keep the format identical. */
export function qboTxnRef(parts) {
  const amount = Math.abs(Number(parts.amount)).toFixed(2);
  const source = (parts.sourceAccount ?? "").trim();
  const num = (parts.transactionNum ?? "").trim();
  return `${parts.transactionDate}|${amount}|${source}|${num}`;
}
