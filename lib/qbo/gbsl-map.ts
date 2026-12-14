/**
 * GBSL Hundie category → QBO account. Hundie keeps its own names; this is the map.
 * The migration `20261214121000_qbo_category_mappings.sql` inserts the same paths.
 * A path that is not in the live chart is skipped by the SQL (join on full_path).
 */

export type QboMapStatus = "mapped" | "needs_accountant" | "skip_on_export";

export type GbsCategoryMapRow = {
  hundiePath: string;
  qboAccount: string | null;
  qboType: string | null;
  status: QboMapStatus;
  /** Parent may be posted when it is itself the QBO target (Rent Expense rolls up). */
  allowParentPost?: boolean;
};

const expense = (hundiePath: string, qboAccount = hundiePath, allowParentPost = false): GbsCategoryMapRow => ({
  hundiePath,
  qboAccount,
  qboType: "Expense",
  status: "mapped",
  allowParentPost,
});

const SAME_NAME_EXPENSE = [
  "Membership Income",
  "Meals & Entertainment",
  "Contract Labor",
  "Advertising & Marketing",
  "Bank Fees",
  "Office Supplies",
  "Travel",
  "Utilities",
  "Software",
  "Tournament Prep",
  "Interest Expense",
  "Dues & Subscriptions",
  "Merchant Fees",
  "Tournament Fees",
  "Repairs & Maintenance",
  "Franchise Fees",
  "Rent Expense",
  "Events/Supplies",
  "Phone & Internet",
  "Auto Expense",
  "Auto Expense:Parking & Tolls",
  "Auto Expense:Fuel",
  "Continuing Education",
  "Taxes Paid",
  "Legal & Professional Fees",
  "Legal & Professional Fees:Accounting Fees",
  "Legal & Professional Fees:Legal Fees",
  "Legal & Professional Fees:Professional Fees",
  "Insurance",
  "Equipment",
  "Office Expense",
  "Charitable Contributions",
  "Postage",
  "Business Licenses and Permits",
] as const;

const PARENTS = new Set([
  "Meals & Entertainment",
  "Rent Expense",
  "Auto Expense",
  "Legal & Professional Fees",
  "Cost of Goods Sold",
  "Ford Motor Credit - F150",
  "BHG Loan",
  "Owners Equity",
]);

export const GBSL_CATEGORY_MAP: GbsCategoryMapRow[] = [
  ...SAME_NAME_EXPENSE.map((path) => {
    if (path === "Membership Income") {
      return { hundiePath: path, qboAccount: path, qboType: "Income", status: "mapped" as const };
    }
    return expense(path, path, PARENTS.has(path));
  }),
  {
    hundiePath: "Cost of Goods Sold",
    qboAccount: "Cost of Goods Sold",
    qboType: "Cost of Goods Sold",
    status: "mapped",
    allowParentPost: true,
  },
  {
    hundiePath: "Cost of Goods Sold:School Wear",
    qboAccount: "Cost of Goods Sold:School Wear",
    qboType: "Cost of Goods Sold",
    status: "mapped",
  },
  {
    hundiePath: "Job Supplies",
    qboAccount: "Job Supplies",
    qboType: "Cost of Goods Sold",
    status: "mapped",
  },
  expense("Meals (50%)", "Meals & Entertainment"),
  expense("Meals (100%)", "Meals & Entertainment"),
  expense("Entertainment (0%)", "Meals & Entertainment"),
  expense("Rent Expense:US Property Trust", "Rent Expense"),
  expense("Rent Expense:CubeSmart storage", "Rent Expense"),
  expense("Rent Expense:Kobalt Investment", "Rent Expense"),
  expense("Rent Expense:Three77 Park", "Rent Expense"),
  {
    hundiePath: "Owner Contribution",
    qboAccount: "Owners Equity:Owner Contributions",
    qboType: "Equity",
    status: "mapped",
  },
  {
    hundiePath: "Owner Distribution",
    qboAccount: "Owners Equity:Owner Distribution",
    qboType: "Equity",
    status: "mapped",
  },
  {
    hundiePath: "Owners Equity:Owner Distribution",
    qboAccount: "Owners Equity:Owner Distribution",
    qboType: "Equity",
    status: "mapped",
  },
  {
    hundiePath: "Owners Equity",
    qboAccount: "Owners Equity",
    qboType: "Equity",
    status: "mapped",
    allowParentPost: true,
  },
  {
    hundiePath: "Interest income",
    qboAccount: "Interest Income",
    qboType: "Other Income",
    status: "mapped",
  },
  {
    hundiePath: "BHG Loan",
    qboAccount: "BHG Loan",
    qboType: "Long Term Liability",
    status: "mapped",
    allowParentPost: true,
  },
  {
    hundiePath: "BHG Loan:Principal",
    qboAccount: "BHG Loan",
    qboType: "Long Term Liability",
    status: "mapped",
  },
  expense("BHG Loan:Interest", "Interest Expense"),
  {
    hundiePath: "Ford Motor Credit - F150",
    qboAccount: "Ford Motor Credit - F150",
    qboType: "Long Term Liability",
    status: "mapped",
    allowParentPost: true,
  },
  {
    hundiePath: "Ford Motor Credit - F150:Principal",
    qboAccount: "Ford Motor Credit - F150",
    qboType: "Long Term Liability",
    status: "mapped",
  },
  expense("Ford Motor Credit - F150:Interest", "Interest Expense"),
  {
    hundiePath: "Ford Focus",
    qboAccount: "Ford Focus",
    qboType: "Long Term Liability",
    status: "mapped",
  },
  {
    hundiePath: "NP Alejandro Siqueira",
    qboAccount: "NP Alejandro Siqueira",
    qboType: "Long Term Liability",
    status: "mapped",
  },
  {
    hundiePath: "2023 F-150 Lightning",
    qboAccount: "2023 F-150 Lightning",
    qboType: "Fixed Asset",
    status: "mapped",
  },
  expense("Texas franchise tax (margin tax)", "Taxes Paid"),
  {
    hundiePath: "Leasehold Improvements",
    qboAccount: "Leasehold Improvements",
    qboType: "Fixed Asset",
    status: "mapped",
  },
  {
    hundiePath: "Ask My Accountant",
    qboAccount: "Ask My Accountant",
    qboType: "Other Expense",
    status: "mapped",
  },
  { hundiePath: "Credit card payment", qboAccount: null, qboType: null, status: "skip_on_export" },
  { hundiePath: "Internal transfer", qboAccount: null, qboType: null, status: "skip_on_export" },
  ...[
    "Chargeback",
    "Janitorial Supplies",
    "Gift",
    "Intercompany — 136 Anita",
    "Tax Penalty",
    "Taxes and Licenses",
    "Refund / credit",
    "Fraudulent charge",
    "Sales Tax Payable",
    "Credit card rewards / cash back",
  ].map(
    (hundiePath): GbsCategoryMapRow => ({
      hundiePath,
      qboAccount: null,
      qboType: null,
      status: "needs_accountant",
    }),
  ),
];

export const DEFAULT_OWNER_CONTRIBUTION_ACCOUNT = "Owners Equity:Owner Contributions";

/** Hyphen spelling the audit used; the chart uses an em dash. Both are attempted in SQL. */
export const INTERCOMPANY_ANITA_ALIASES = ["Intercompany — 136 Anita", "Intercompany - 136 Anita"];
