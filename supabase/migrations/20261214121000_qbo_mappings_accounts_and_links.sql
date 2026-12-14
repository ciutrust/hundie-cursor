-- QBO mapping, per-account QBO names (with date windows), match keys, and export batches.
-- FILE ONLY. Do not apply from the app; the operator applies this after review.
-- Hundie category names stay as they are. This maps them to QBO accounts.

alter table accounts
  add column if not exists qbo_account_rules jsonb not null default '[]'::jsonb;

alter table classifications
  add column if not exists paid_account_id uuid references accounts (id) on delete set null;

create index if not exists classifications_paid_account_id_idx
  on classifications (paid_account_id)
  where paid_account_id is not null;

-- Authenticated operators can add and retitle categories (kind included).
drop policy if exists "Authenticated users can insert categories" on categories;
create policy "Authenticated users can insert categories"
  on categories for insert to authenticated with check (true);

drop policy if exists "Authenticated users can update categories" on categories;
create policy "Authenticated users can update categories"
  on categories for update to authenticated using (true) with check (true);

create table if not exists category_mappings (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references entities (id) on delete cascade,
  category_id uuid not null references categories (id) on delete cascade,
  qbo_company text not null,
  qbo_account_full_name text,
  qbo_account_type text,
  status text not null check (status in ('mapped', 'needs_accountant', 'skip_on_export')),
  allow_parent_post boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (category_id, qbo_company)
);

create index if not exists category_mappings_entity_id_idx on category_mappings (entity_id);

alter table category_mappings enable row level security;

drop policy if exists "Authenticated users can read category_mappings" on category_mappings;
create policy "Authenticated users can read category_mappings"
  on category_mappings for select to authenticated using (true);

drop policy if exists "Authenticated users can insert category_mappings" on category_mappings;
create policy "Authenticated users can insert category_mappings"
  on category_mappings for insert to authenticated with check (true);

drop policy if exists "Authenticated users can update category_mappings" on category_mappings;
create policy "Authenticated users can update category_mappings"
  on category_mappings for update to authenticated using (true) with check (true);

drop policy if exists "Authenticated users can delete category_mappings" on category_mappings;
create policy "Authenticated users can delete category_mappings"
  on category_mappings for delete to authenticated using (true);

create table if not exists export_batches (
  id uuid primary key default gen_random_uuid(),
  qbo_company text not null,
  period_start date not null,
  period_end date not null,
  credit_account text not null,
  recategorize_count int not null default 0,
  journal_count int not null default 0,
  created_at timestamptz not null default now(),
  created_by text
);

alter table export_batches enable row level security;

drop policy if exists "Authenticated users can read export_batches" on export_batches;
create policy "Authenticated users can read export_batches"
  on export_batches for select to authenticated using (true);

drop policy if exists "Authenticated users can insert export_batches" on export_batches;
create policy "Authenticated users can insert export_batches"
  on export_batches for insert to authenticated with check (true);

create table if not exists qbo_links (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references transactions (id) on delete cascade,
  split_id uuid references transaction_splits (id) on delete cascade,
  qbo_company text not null,
  qbo_source_account text,
  qbo_category text,
  qbo_txn_ref text,
  qbo_matched_at timestamptz,
  export_batch_id uuid references export_batches (id) on delete set null,
  exported_at timestamptz,
  export_fingerprint text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists qbo_links_whole_uidx
  on qbo_links (transaction_id, qbo_company)
  where split_id is null;

create unique index if not exists qbo_links_split_uidx
  on qbo_links (split_id, qbo_company)
  where split_id is not null;

create index if not exists qbo_links_transaction_id_idx on qbo_links (transaction_id);

alter table qbo_links enable row level security;

drop policy if exists "Authenticated users can read qbo_links" on qbo_links;
create policy "Authenticated users can read qbo_links"
  on qbo_links for select to authenticated using (true);

drop policy if exists "Authenticated users can insert qbo_links" on qbo_links;
create policy "Authenticated users can insert qbo_links"
  on qbo_links for insert to authenticated with check (true);

drop policy if exists "Authenticated users can update qbo_links" on qbo_links;
create policy "Authenticated users can update qbo_links"
  on qbo_links for update to authenticated using (true) with check (true);

-- Account → QBO bank/card. null name = not in that company. First matching window wins
-- (see lib/qbo/account-rules.ts). Keller names are stored only; that company is not connected.
update accounts set qbo_account_rules = '[{"company":"gbsl","name":"Navigate Business Checking℠ (3196)"}]'::jsonb
where slug = 'wf-gbsl-checking';

update accounts set qbo_account_rules = '[{"company":"gbsl","name":"Visa 0577"}]'::jsonb
where slug = 'wf-gbsl-cc';

update accounts set qbo_account_rules = $qbo$[{"company":"gbsl","name":"Claudia's WF Business 1576 (was 8363)"}]$qbo$::jsonb
where slug = 'wf-gbsl-claudia-cc';

update accounts set qbo_account_rules = '[{"company":"gbsl","name":"Line of Credit 4670"}]'::jsonb
where slug = 'wf-gbsl-business-line';

update accounts set qbo_account_rules = '[
  {"company":"gbsl","name":"Capital One","until":"2026-06-30"},
  {"company":"gbsl","name":null,"from":"2026-07-01"}
]'::jsonb
where slug = 'cap-one-quicksilver-claudia';

update accounts set qbo_account_rules = '[{"name":null}]'::jsonb
where slug in (
  'amex-alex-personal',
  'citi-aadvantage-alex',
  'citi-strata-claudia',
  'united-chase-claudia',
  'wf-personal-cc',
  'cap-one-alex-platinum',
  'wf-personal-checking',
  'cap-one-acaa-austin',
  'wf-anita-checking'
);

update accounts set qbo_account_rules = '[{"company":"keller","name":"Keller Services LLC (7142)"}]'::jsonb
where slug = 'wf-keller-services-checking';

update accounts set qbo_account_rules = '[{"company":"keller","name":"Jroots Keller Academ (1622)"}]'::jsonb
where slug = 'wf-keller-jroots-checking';

update accounts set qbo_account_rules = '[{"company":"keller","name":"MasterCard (0448)"}]'::jsonb
where slug = 'wf-keller-services-cc';

-- Category map. Missing Hundie paths are skipped (the notice below lists them).
insert into category_mappings (
  entity_id, category_id, qbo_company, qbo_account_full_name, qbo_account_type, status, allow_parent_post
)
select e.id, c.id, 'gbsl', v.qbo_account, v.qbo_type, v.status, v.allow_parent
from entities e
join (
  values
    ('Membership Income', 'Membership Income', 'Income', 'mapped', false),
    ('Meals & Entertainment', 'Meals & Entertainment', 'Expense', 'mapped', true),
    ('Contract Labor', 'Contract Labor', 'Expense', 'mapped', false),
    ('Advertising & Marketing', 'Advertising & Marketing', 'Expense', 'mapped', false),
    ('Bank Fees', 'Bank Fees', 'Expense', 'mapped', false),
    ('Office Supplies', 'Office Supplies', 'Expense', 'mapped', false),
    ('Travel', 'Travel', 'Expense', 'mapped', false),
    ('Utilities', 'Utilities', 'Expense', 'mapped', false),
    ('Software', 'Software', 'Expense', 'mapped', false),
    ('Tournament Prep', 'Tournament Prep', 'Expense', 'mapped', false),
    ('Interest Expense', 'Interest Expense', 'Expense', 'mapped', false),
    ('Dues & Subscriptions', 'Dues & Subscriptions', 'Expense', 'mapped', false),
    ('Merchant Fees', 'Merchant Fees', 'Expense', 'mapped', false),
    ('Tournament Fees', 'Tournament Fees', 'Expense', 'mapped', false),
    ('Repairs & Maintenance', 'Repairs & Maintenance', 'Expense', 'mapped', false),
    ('Franchise Fees', 'Franchise Fees', 'Expense', 'mapped', false),
    ('Rent Expense', 'Rent Expense', 'Expense', 'mapped', true),
    ('Events/Supplies', 'Events/Supplies', 'Expense', 'mapped', false),
    ('Phone & Internet', 'Phone & Internet', 'Expense', 'mapped', false),
    ('Auto Expense', 'Auto Expense', 'Expense', 'mapped', true),
    ('Auto Expense:Parking & Tolls', 'Auto Expense:Parking & Tolls', 'Expense', 'mapped', false),
    ('Auto Expense:Fuel', 'Auto Expense:Fuel', 'Expense', 'mapped', false),
    ('Continuing Education', 'Continuing Education', 'Expense', 'mapped', false),
    ('Taxes Paid', 'Taxes Paid', 'Expense', 'mapped', false),
    ('Legal & Professional Fees', 'Legal & Professional Fees', 'Expense', 'mapped', true),
    ('Legal & Professional Fees:Accounting Fees', 'Legal & Professional Fees:Accounting Fees', 'Expense', 'mapped', false),
    ('Legal & Professional Fees:Legal Fees', 'Legal & Professional Fees:Legal Fees', 'Expense', 'mapped', false),
    ('Legal & Professional Fees:Professional Fees', 'Legal & Professional Fees:Professional Fees', 'Expense', 'mapped', false),
    ('Insurance', 'Insurance', 'Expense', 'mapped', false),
    ('Equipment', 'Equipment', 'Expense', 'mapped', false),
    ('Office Expense', 'Office Expense', 'Expense', 'mapped', false),
    ('Charitable Contributions', 'Charitable Contributions', 'Expense', 'mapped', false),
    ('Postage', 'Postage', 'Expense', 'mapped', false),
    ('Business Licenses and Permits', 'Business Licenses and Permits', 'Expense', 'mapped', false),
    ('Cost of Goods Sold', 'Cost of Goods Sold', 'Cost of Goods Sold', 'mapped', true),
    ('Cost of Goods Sold:School Wear', 'Cost of Goods Sold:School Wear', 'Cost of Goods Sold', 'mapped', false),
    ('Job Supplies', 'Job Supplies', 'Cost of Goods Sold', 'mapped', false),
    ('Meals (50%)', 'Meals & Entertainment', 'Expense', 'mapped', false),
    ('Meals (100%)', 'Meals & Entertainment', 'Expense', 'mapped', false),
    ('Entertainment (0%)', 'Meals & Entertainment', 'Expense', 'mapped', false),
    ('Rent Expense:US Property Trust', 'Rent Expense', 'Expense', 'mapped', false),
    ('Rent Expense:CubeSmart storage', 'Rent Expense', 'Expense', 'mapped', false),
    ('Rent Expense:Kobalt Investment', 'Rent Expense', 'Expense', 'mapped', false),
    ('Rent Expense:Three77 Park', 'Rent Expense', 'Expense', 'mapped', false),
    ('Owner Contribution', 'Owners Equity:Owner Contributions', 'Equity', 'mapped', false),
    ('Owner Distribution', 'Owners Equity:Owner Distribution', 'Equity', 'mapped', false),
    ('Owners Equity:Owner Distribution', 'Owners Equity:Owner Distribution', 'Equity', 'mapped', false),
    ('Owners Equity', 'Owners Equity', 'Equity', 'mapped', true),
    ('Interest income', 'Interest Income', 'Other Income', 'mapped', false),
    ('BHG Loan', 'BHG Loan', 'Long Term Liability', 'mapped', true),
    ('BHG Loan:Principal', 'BHG Loan', 'Long Term Liability', 'mapped', false),
    ('BHG Loan:Interest', 'Interest Expense', 'Expense', 'mapped', false),
    ('Ford Motor Credit - F150', 'Ford Motor Credit - F150', 'Long Term Liability', 'mapped', true),
    ('Ford Motor Credit - F150:Principal', 'Ford Motor Credit - F150', 'Long Term Liability', 'mapped', false),
    ('Ford Motor Credit - F150:Interest', 'Interest Expense', 'Expense', 'mapped', false),
    ('Ford Focus', 'Ford Focus', 'Long Term Liability', 'mapped', false),
    ('NP Alejandro Siqueira', 'NP Alejandro Siqueira', 'Long Term Liability', 'mapped', false),
    ('2023 F-150 Lightning', '2023 F-150 Lightning', 'Fixed Asset', 'mapped', false),
    ('Texas franchise tax (margin tax)', 'Taxes Paid', 'Expense', 'mapped', false),
    ('Leasehold Improvements', 'Leasehold Improvements', 'Fixed Asset', 'mapped', false),
    ('Ask My Accountant', 'Ask My Accountant', 'Other Expense', 'mapped', false),
    ('Credit card payment', null, null, 'skip_on_export', false),
    ('Internal transfer', null, null, 'skip_on_export', false),
    ('Chargeback', null, null, 'needs_accountant', false),
    ('Janitorial Supplies', null, null, 'needs_accountant', false),
    ('Gift', null, null, 'needs_accountant', false),
    ('Intercompany — 136 Anita', null, null, 'needs_accountant', false),
    ('Intercompany - 136 Anita', null, null, 'needs_accountant', false),
    ('Tax Penalty', null, null, 'needs_accountant', false),
    ('Taxes and Licenses', null, null, 'needs_accountant', false),
    ('Refund / credit', null, null, 'needs_accountant', false),
    ('Fraudulent charge', null, null, 'needs_accountant', false),
    ('Sales Tax Payable', null, null, 'needs_accountant', false),
    ('Credit card rewards / cash back', null, null, 'needs_accountant', false)
) as v(hundie_path, qbo_account, qbo_type, status, allow_parent)
  on true
join categories c
  on c.entity_id = e.id
 and c.full_path = v.hundie_path
where e.slug = 'gbsl'
on conflict (category_id, qbo_company) do update
  set
    qbo_account_full_name = excluded.qbo_account_full_name,
    qbo_account_type = excluded.qbo_account_type,
    status = excluded.status,
    allow_parent_post = excluded.allow_parent_post,
    updated_at = now();
