import { rowsToCsv } from "@/lib/csv";
import type { CategoryKind } from "@/lib/category-kind";
import { resolvedCategoryKind } from "@/lib/category-kind";
import type { QboMapStatus } from "@/lib/qbo/gbsl-map";
import { DEFAULT_OWNER_CONTRIBUTION_ACCOUNT } from "@/lib/qbo/gbsl-map";
import { exportFingerprint } from "@/lib/qbo/txn-ref";

export type ExportPlanLine = {
  transactionId: string;
  legId: string | null;
  date: string;
  amount: number;
  payee: string;
  description: string;
  categoryId: string | null;
  categoryPath: string | null;
  storedKind?: string | null;
  /** QBO bank/card name for this date, or null when the Hundie account is not in QBO. */
  qboSourceAccount: string | null;
  mappingStatus: QboMapStatus | null;
  qboTargetAccount: string | null;
  priorQboCategory: string | null;
  priorFingerprint: string | null;
  /** This leg's parent was already exported as one whole row. */
  priorWholeExported?: boolean;
  paidCardName: string | null;
};

export type RecategorizeRow = {
  date: string;
  qboBankAccount: string;
  payee: string;
  amount: string;
  qboCurrentCategory: string;
  targetAccount: string;
};

export type JournalRow = {
  journalNo: string;
  journalDate: string;
  accountName: string;
  debit: string;
  credit: string;
  description: string;
  name: string;
};

export type ExportBlocker = {
  categoryPath: string;
  status: "unmapped" | "needs_accountant";
  count: number;
  amount: number;
};

export type SplitAfterExport = {
  transactionId: string;
  date: string;
  payee: string;
  amount: number;
  description: string;
};

export type ExportPlan = {
  recategorize: RecategorizeRow[];
  journal: JournalRow[];
  blockers: ExportBlocker[];
  /** Legs of a charge that was already sent to QBO as one line. Omitted from the files until acknowledged. */
  splitAfterExport: SplitAfterExport[];
  skipped: Array<{ reason: string; count: number }>;
  warnings: string[];
  alreadyExported: number;
  /** Rows the export action should stamp, including the fingerprint it wrote. */
  stamps: Array<{
    transactionId: string;
    legId: string | null;
    fingerprint: string;
    qboSourceAccount: string | null;
    targetAccount: string;
  }>;
};

const SKIP_TRANSFER_REASON = "skip: transfer, QBO feed handles it";

function money(amount: number): string {
  return Math.abs(amount).toFixed(2);
}

export function isoToUsDate(iso: string): string {
  const [year, month, day] = iso.split("-");
  if (!year || !month || !day) return iso;
  return `${month}/${day}/${year}`;
}

function bump(map: Map<string, number>, key: string) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

/**
 * Decide which lines recategorize (QBO already has the bank row), which become an
 * owner-paid journal (the account is not in QBO on that date), and which block the file.
 * Transfers, card payments, and refunds are skipped. Unmapped and needs_accountant
 * categories block. A line already exported with the same fingerprint is left out.
 */
export function buildExportPlan(
  lines: ExportPlanLine[],
  options?: { creditAccount?: string; includeSplitReplacements?: boolean },
): ExportPlan {
  const creditAccount = options?.creditAccount?.trim() || DEFAULT_OWNER_CONTRIBUTION_ACCOUNT;
  const recategorize: RecategorizeRow[] = [];
  const journal: JournalRow[] = [];
  const stamps: ExportPlan["stamps"] = [];
  const skipCounts = new Map<string, number>();
  const blockerMap = new Map<string, ExportBlocker>();
  const splitAfterExport: SplitAfterExport[] = [];
  const warnings: string[] = [];
  let alreadyExported = 0;
  let cardPaymentsMissingCard = 0;
  let journalSeq = 0;

  for (const line of lines) {
    const kind: CategoryKind = resolvedCategoryKind(line.categoryPath, line.storedKind);
    const path = line.categoryPath?.trim() || "Uncategorized";

    if (path === "Credit card payment" && !line.paidCardName) cardPaymentsMissingCard += 1;

    if (!line.categoryPath || kind === "transfer") {
      if (!line.categoryPath) {
        addBlocker(blockerMap, "Uncategorized", "unmapped", line.amount);
        continue;
      }
      bump(skipCounts, SKIP_TRANSFER_REASON);
      continue;
    }

    if (line.mappingStatus === "skip_on_export") {
      bump(skipCounts, SKIP_TRANSFER_REASON);
      continue;
    }

    if (!line.mappingStatus || line.mappingStatus === "needs_accountant" || !line.qboTargetAccount) {
      addBlocker(
        blockerMap,
        path,
        line.mappingStatus === "needs_accountant" ? "needs_accountant" : "unmapped",
        line.amount,
      );
      continue;
    }

    const target = line.qboTargetAccount;
    if (!line.qboSourceAccount && target === creditAccount) {
      bump(skipCounts, "skip: target is already the owner-contribution credit");
      continue;
    }

    const payee = line.payee.trim() || line.description.trim() || path;
    const fingerprint = exportFingerprint({
      date: line.date,
      amount: line.amount,
      targetAccount: target,
      sourceAccount: line.qboSourceAccount,
      payee,
      categoryId: line.categoryId,
      legId: line.legId,
    });
    if (line.priorFingerprint && line.priorFingerprint === fingerprint) {
      alreadyExported += 1;
      continue;
    }

    if (line.legId && line.priorWholeExported) {
      splitAfterExport.push({
        transactionId: line.transactionId,
        date: line.date,
        payee,
        amount: line.amount,
        description: line.description,
      });
      if (!options?.includeSplitReplacements) continue;
    }

    stamps.push({
      transactionId: line.transactionId,
      legId: line.legId,
      fingerprint,
      qboSourceAccount: line.qboSourceAccount,
      targetAccount: target,
    });

    if (line.qboSourceAccount) {
      recategorize.push({
        date: line.date,
        qboBankAccount: line.qboSourceAccount,
        payee,
        amount: line.amount.toFixed(2),
        qboCurrentCategory: line.priorQboCategory ?? "",
        targetAccount: target,
      });
      continue;
    }

    journalSeq += 1;
    const journalNo = `H${line.date.replace(/-/g, "")}-${journalSeq}`;
    const journalDate = isoToUsDate(line.date);
    const description = line.description.trim() || payee;
    const abs = money(line.amount);
    const outflow = line.amount >= 0;
    journal.push(
      {
        journalNo,
        journalDate,
        accountName: outflow ? target : creditAccount,
        debit: abs,
        credit: "",
        description,
        name: payee,
      },
      {
        journalNo,
        journalDate,
        accountName: outflow ? creditAccount : target,
        debit: "",
        credit: abs,
        description,
        name: payee,
      },
    );
  }

  if (cardPaymentsMissingCard > 0) {
    warnings.push(
      `${cardPaymentsMissingCard} credit card payment${cardPaymentsMissingCard === 1 ? "" : "s"} do not say which card was paid. They are still skipped (the QBO feed has the payment); set the card on the row when you know it.`,
    );
  }

  return {
    recategorize,
    journal,
    blockers: [...blockerMap.values()].sort((a, b) => b.amount - a.amount || a.categoryPath.localeCompare(b.categoryPath)),
    splitAfterExport,
    skipped: [...skipCounts.entries()].map(([reason, count]) => ({ reason, count })),
    warnings,
    alreadyExported,
    stamps,
  };
}

function addBlocker(
  map: Map<string, ExportBlocker>,
  categoryPath: string,
  status: ExportBlocker["status"],
  amount: number,
) {
  const key = `${status}|${categoryPath}`;
  const existing = map.get(key);
  if (existing) {
    existing.count += 1;
    existing.amount += Math.abs(amount);
    return;
  }
  map.set(key, { categoryPath, status, count: 1, amount: Math.abs(amount) });
}

export function recategorizeToCsv(rows: RecategorizeRow[]): string {
  return rowsToCsv(
    ["date", "qbo_bank_account", "payee", "amount", "qbo_current_category", "hundie_target_qbo_account"],
    rows.map((row) => [
      row.date,
      row.qboBankAccount,
      row.payee,
      row.amount,
      row.qboCurrentCategory,
      row.targetAccount,
    ]),
  );
}

export function journalToCsv(rows: JournalRow[]): string {
  return rowsToCsv(
    ["JournalNo", "JournalDate", "AccountName", "Debits", "Credits", "Description", "Name"],
    rows.map((row) => [
      row.journalNo,
      row.journalDate,
      row.accountName,
      row.debit,
      row.credit,
      row.description,
      row.name,
    ]),
  );
}
