export type LoanLender = {
  id: string;
  label: string;
  principalPath: string;
  interestPath: string;
  /** Match the transaction description or the current category path. */
  pattern: RegExp;
  /** Substring used to find a liabilities row for a suggested interest amount. */
  liabilityHint: string;
};

export const LOAN_LENDERS: LoanLender[] = [
  {
    id: "bhg",
    label: "BHG Loan",
    principalPath: "BHG Loan:Principal",
    interestPath: "BHG Loan:Interest",
    pattern: /\b(bhg|cnb)\b|loan payment/i,
    liabilityHint: "BHG",
  },
  {
    id: "f150",
    label: "Ford Motor Credit - F150",
    principalPath: "Ford Motor Credit - F150:Principal",
    interestPath: "Ford Motor Credit - F150:Interest",
    pattern: /f-?\s?150|lightning|ford motor credit/i,
    liabilityHint: "F-150",
  },
];

export function matchLoanLender(text: string): LoanLender | null {
  const haystack = text.trim();
  if (!haystack) return null;
  return LOAN_LENDERS.find((lender) => lender.pattern.test(haystack)) ?? null;
}

/** Monthly interest from a liability's balance and annual rate (percent). */
export function suggestedMonthlyInterest(balance: number, annualRatePercent: number): number | null {
  if (!Number.isFinite(balance) || !Number.isFinite(annualRatePercent)) return null;
  if (balance <= 0 || annualRatePercent <= 0) return null;
  return Math.round(((balance * (annualRatePercent / 100)) / 12) * 100) / 100;
}

export function splitLoanAmounts(
  paymentAmount: number,
  interestAmount: number,
): { ok: true; principal: number; interest: number } | { ok: false; error: string } {
  if (!Number.isFinite(paymentAmount) || paymentAmount === 0) {
    return { ok: false, error: "This payment has no amount to split." };
  }
  if (!Number.isFinite(interestAmount)) {
    return { ok: false, error: "Enter the interest amount." };
  }
  const sign = Math.sign(paymentAmount);
  const interest = Math.round(Math.abs(interestAmount) * 100) / 100;
  const payment = Math.round(Math.abs(paymentAmount) * 100) / 100;
  if (interest <= 0) return { ok: false, error: "Interest has to be more than zero. Use a normal category if there is no interest." };
  if (interest >= payment) return { ok: false, error: "Interest has to be less than the whole payment." };
  const principal = Math.round((payment - interest) * 100) / 100;
  return { ok: true, principal: principal * sign, interest: interest * sign };
}
