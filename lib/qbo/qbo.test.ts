import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { qboAccountForDate, SEEDED_QBO_ACCOUNT_RULES } from "@/lib/qbo/account-rules";
import { buildExportPlan, isoToUsDate, journalToCsv, recategorizeToCsv } from "@/lib/qbo/export-plan";
import { GBSL_CATEGORY_MAP } from "@/lib/qbo/gbsl-map";
import { matchLoanLender, splitLoanAmounts, suggestedMonthlyInterest } from "@/lib/qbo/loan-split";
import { parentPostPolicy } from "@/lib/qbo/parent-post";
import { qboTxnRef } from "@/lib/qbo/txn-ref";
import manifest from "@/app/manifest";
import { isMobileUserAgent, landingPathForUserAgent, standaloneCaptureLaunchTarget } from "@/lib/mobile-landing";
import type { ExportPlanLine } from "@/lib/qbo/export-plan";

function line(partial: Partial<ExportPlanLine> & Pick<ExportPlanLine, "date" | "amount">): ExportPlanLine {
  return {
    transactionId: partial.transactionId ?? "tx-1",
    legId: partial.legId ?? null,
    date: partial.date,
    amount: partial.amount,
    payee: partial.payee ?? "Vendor",
    description: partial.description ?? "VENDOR PURCHASE",
    categoryId: partial.categoryId ?? "cat-1",
    categoryPath: partial.categoryPath ?? "Software",
    storedKind: partial.storedKind,
    qboSourceAccount: partial.qboSourceAccount === undefined ? "Visa 0577" : partial.qboSourceAccount,
    mappingStatus: partial.mappingStatus === undefined ? "mapped" : partial.mappingStatus,
    qboTargetAccount: partial.qboTargetAccount === undefined ? "Software" : partial.qboTargetAccount,
    priorQboCategory: partial.priorQboCategory ?? null,
    priorFingerprint: partial.priorFingerprint ?? null,
    priorWholeExported: partial.priorWholeExported,
    paidCardName: partial.paidCardName ?? null,
  };
}

describe("QBO account date windows", () => {
  const quicksilver = SEEDED_QBO_ACCOUNT_RULES["cap-one-quicksilver-claudia"];

  it("maps Quicksilver to Capital One through 2026-06-30 and to nothing after", () => {
    expect(qboAccountForDate(quicksilver, "2026-06-30", "gbsl")).toBe("Capital One");
    expect(qboAccountForDate(quicksilver, "2026-07-01", "gbsl")).toBeNull();
    expect(qboAccountForDate(quicksilver, "2025-01-01", "gbsl")).toBe("Capital One");
  });

  it("keeps personal cards out of QBO and stores Keller names", () => {
    expect(qboAccountForDate(SEEDED_QBO_ACCOUNT_RULES["amex-alex-personal"], "2026-03-01", "gbsl")).toBeNull();
    expect(qboAccountForDate(SEEDED_QBO_ACCOUNT_RULES["wf-keller-services-checking"], "2026-03-01", "keller")).toBe(
      "Keller Services LLC (7142)",
    );
    expect(qboAccountForDate(SEEDED_QBO_ACCOUNT_RULES["wf-gbsl-checking"], "2026-03-01", "gbsl")).toBe(
      "Navigate Business Checking℠ (3196)",
    );
  });
});

describe("QBO export plan", () => {
  it("recategorizes a QBO-fed row and journals an owner-paid personal-card charge", () => {
    const plan = buildExportPlan([
      line({ transactionId: "fed", date: "2026-03-02", amount: 40, qboSourceAccount: "Visa 0577" }),
      line({
        transactionId: "owner",
        date: "2026-03-03",
        amount: 18.5,
        qboSourceAccount: null,
        payee: "Amazon",
        description: "AMAZON",
        qboTargetAccount: "Office Supplies",
        categoryPath: "Office Supplies",
      }),
    ]);
    expect(plan.blockers).toEqual([]);
    expect(plan.recategorize).toEqual([
      {
        date: "2026-03-02",
        qboBankAccount: "Visa 0577",
        payee: "Vendor",
        amount: "40.00",
        qboCurrentCategory: "",
        targetAccount: "Software",
      },
    ]);
    expect(plan.journal.map((row) => [row.accountName, row.debit, row.credit])).toEqual([
      ["Office Supplies", "18.50", ""],
      ["Owners Equity:Owner Contributions", "", "18.50"],
    ]);
    expect(journalToCsv(plan.journal)).toContain("JournalNo,JournalDate,AccountName,Debits,Credits,Description,Name");
    expect(journalToCsv(plan.journal)).toContain("03/03/2026");
    expect(recategorizeToCsv(plan.recategorize)).toContain("hundie_target_qbo_account");
  });

  it("blocks unmapped and needs_accountant rows and skips transfers even when they need an accountant", () => {
    const plan = buildExportPlan([
      line({
        transactionId: "ama-wait",
        date: "2026-04-01",
        amount: 12,
        categoryPath: "Janitorial Supplies",
        mappingStatus: "needs_accountant",
        qboTargetAccount: null,
      }),
      line({
        transactionId: "refund",
        date: "2026-04-02",
        amount: -9,
        categoryPath: "Refund / credit",
        storedKind: "transfer",
        mappingStatus: "needs_accountant",
        qboTargetAccount: null,
      }),
      line({
        transactionId: "payment",
        date: "2026-04-03",
        amount: 500,
        categoryPath: "Credit card payment",
        mappingStatus: "skip_on_export",
        qboTargetAccount: null,
        paidCardName: null,
      }),
    ]);
    expect(plan.recategorize).toEqual([]);
    expect(plan.journal).toEqual([]);
    expect(plan.blockers).toEqual([
      { categoryPath: "Janitorial Supplies", status: "needs_accountant", count: 1, amount: 12 },
    ]);
    expect(plan.skipped.reduce((sum, row) => sum + row.count, 0)).toBe(2);
    expect(plan.warnings[0]).toMatch(/credit card payment/i);
  });

  it("holds split legs that were already exported as one line until that is acknowledged", () => {
    const held = buildExportPlan([
      line({
        transactionId: "loan",
        legId: "leg-principal",
        date: "2026-05-10",
        amount: 5105.61,
        priorWholeExported: true,
        qboTargetAccount: "BHG Loan",
        categoryPath: "BHG Loan:Principal",
      }),
    ]);
    expect(held.recategorize).toEqual([]);
    expect(held.journal).toEqual([]);
    expect(held.splitAfterExport).toHaveLength(1);

    const released = buildExportPlan(
      [
        line({
          transactionId: "loan",
          legId: "leg-principal",
          date: "2026-05-10",
          amount: 5105.61,
          priorWholeExported: true,
          qboTargetAccount: "BHG Loan",
          categoryPath: "BHG Loan:Principal",
        }),
      ],
      { includeSplitReplacements: true },
    );
    expect(released.recategorize).toHaveLength(1);
    expect(released.stamps[0]?.legId).toBe("leg-principal");
  });

  it("leaves a row out when it was already exported with the same fingerprint", () => {
    const first = buildExportPlan([line({ date: "2026-05-01", amount: 10 })]);
    const again = buildExportPlan([
      line({ date: "2026-05-01", amount: 10, priorFingerprint: first.stamps[0].fingerprint }),
    ]);
    expect(again.recategorize).toEqual([]);
    expect(again.alreadyExported).toBe(1);
  });

  it("uses a configurable credit account", () => {
    const plan = buildExportPlan(
      [line({ date: "2026-05-02", amount: 5, qboSourceAccount: null, qboTargetAccount: "Software" })],
      { creditAccount: "Owner Equity:Contributions" },
    );
    expect(plan.journal[1].accountName).toBe("Owner Equity:Contributions");
  });
});

describe("loan split", () => {
  it("recognizes the BHG draft and suggests interest from balance and rate", () => {
    expect(matchLoanLender("CNB BANK TRANSFER LOAN PAYMENT")?.id).toBe("bhg");
    expect(matchLoanLender("FORD CREDIT F150")?.principalPath).toBe("Ford Motor Credit - F150:Principal");
    expect(suggestedMonthlyInterest(70501.64, 11.99)).toBe(704.43);
    expect(splitLoanAmounts(5810.04, 704.43)).toEqual({ ok: true, principal: 5105.61, interest: 704.43 });
    expect(splitLoanAmounts(100, 100).ok).toBe(false);
  });
});

describe("parent categories", () => {
  it("blocks a parent unless the mapping says it is the QBO target", () => {
    expect(parentPostPolicy({ hasChildren: true, allowParentPost: false })).toBe("block");
    expect(parentPostPolicy({ hasChildren: true, allowParentPost: true })).toBe("warn");
    expect(parentPostPolicy({ hasChildren: false, allowParentPost: false })).toBe("ok");
  });
});

describe("GBSL map seed", () => {
  it("has unique Hundie paths and the SQL migration names every one of them", () => {
    const paths = GBSL_CATEGORY_MAP.map((row) => row.hundiePath);
    expect(new Set(paths).size).toBe(paths.length);
    const sql = readFileSync(
      "supabase/migrations/20261214121000_qbo_mappings_accounts_and_links.sql",
      "utf8",
    );
    for (const path of paths) {
      expect(sql, path).toContain(`'${path.replace(/'/g, "''")}'`);
    }
    expect(GBSL_CATEGORY_MAP.find((row) => row.hundiePath === "Ask My Accountant")?.qboAccount).toBe(
      "Ask My Accountant",
    );
    expect(GBSL_CATEGORY_MAP.find((row) => row.hundiePath === "Meals (50%)")?.qboAccount).toBe(
      "Meals & Entertainment",
    );
    expect(GBSL_CATEGORY_MAP.find((row) => row.hundiePath === "Rent Expense")?.allowParentPost).toBe(true);
  });
});

describe("mobile landing", () => {
  it("sends phones to the accounts page and leaves desktop on review", () => {
    expect(landingPathForUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)")).toBe(
      "/settings/accounts",
    );
    expect(isMobileUserAgent("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)")).toBe(false);
    expect(landingPathForUserAgent("Mozilla/5.0 (Macintosh)")).toBe("/review");
  });

  it("sends a home-screen launch that still opens Capture over to Accounts", () => {
    expect(
      standaloneCaptureLaunchTarget({
        standalone: true,
        navigationPath: "/capture",
        navigationType: "navigate",
      }),
    ).toBe("/settings/accounts");
    expect(
      standaloneCaptureLaunchTarget({
        standalone: true,
        navigationPath: "/capture",
        navigationType: "reload",
      }),
    ).toBeNull();
    expect(
      standaloneCaptureLaunchTarget({
        standalone: false,
        navigationPath: "/capture",
        navigationType: "navigate",
      }),
    ).toBeNull();
    expect(
      standaloneCaptureLaunchTarget({
        standalone: true,
        navigationPath: "/settings/accounts",
        navigationType: "navigate",
      }),
    ).toBeNull();
  });

  it("starts the installed app at the site root so a phone can be sent to Accounts", () => {
    const webApp = manifest();
    expect(webApp.start_url).toBe("/");
    expect(webApp.scope).toBe("/");
  });
});

describe("qbo txn ref", () => {
  it("is stable for the same QBO line", () => {
    expect(
      qboTxnRef({
        transactionDate: "2026-03-02",
        amount: -40,
        sourceAccount: "Visa 0577",
        transactionNum: "1001",
      }),
    ).toBe("2026-03-02|40.00|Visa 0577|1001");
    expect(isoToUsDate("2026-03-02")).toBe("03/02/2026");
  });
});
