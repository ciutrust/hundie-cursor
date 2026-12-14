-- GBSL loan / asset kinds, and rename CNB Loan → BHG Loan.
-- FILE ONLY. Do not apply from the app; the operator applies this after review.
-- Idempotent: re-running the rename matches the new names, and the classification
-- move only touches rows still sitting on the parent.

-- Parent: CNB Loan → BHG Loan (liability).
update categories c
set
  name = 'BHG Loan',
  full_path = 'BHG Loan',
  kind = 'liability',
  updated_at = now()
from entities e
where e.id = c.entity_id
  and e.slug = 'gbsl'
  and c.full_path = 'CNB Loan';

insert into categories (entity_id, name, full_path, kind, is_active)
select e.id, 'BHG Loan', 'BHG Loan', 'liability', true
from entities e
where e.slug = 'gbsl'
on conflict (entity_id, full_path) do update
  set kind = 'liability', updated_at = now();

-- Principal child.
update categories c
set
  name = 'Principal',
  full_path = 'BHG Loan:Principal',
  kind = 'liability',
  updated_at = now()
from entities e
where e.id = c.entity_id
  and e.slug = 'gbsl'
  and c.full_path = 'CNB Loan:Principal';

insert into categories (entity_id, name, full_path, parent_id, kind, is_active)
select e.id, 'Principal', 'BHG Loan:Principal', parent.id, 'liability', true
from entities e
left join categories parent
  on parent.entity_id = e.id and parent.full_path = 'BHG Loan'
where e.slug = 'gbsl'
on conflict (entity_id, full_path) do update
  set
    kind = 'liability',
    name = excluded.name,
    parent_id = coalesce(categories.parent_id, excluded.parent_id),
    updated_at = now();

-- Interest child (expense). Rename a CNB interest row if one was created by hand.
update categories c
set
  name = 'Interest',
  full_path = 'BHG Loan:Interest',
  kind = 'expense',
  updated_at = now()
from entities e
where e.id = c.entity_id
  and e.slug = 'gbsl'
  and c.full_path = 'CNB Loan:Interest';

insert into categories (entity_id, name, full_path, parent_id, kind, is_active)
select e.id, 'Interest', 'BHG Loan:Interest', parent.id, 'expense', true
from entities e
left join categories parent
  on parent.entity_id = e.id and parent.full_path = 'BHG Loan'
where e.slug = 'gbsl'
on conflict (entity_id, full_path) do update
  set
    kind = 'expense',
    name = excluded.name,
    parent_id = coalesce(categories.parent_id, excluded.parent_id),
    updated_at = now();

-- Point the children at the parent after the rename.
update categories child
set parent_id = parent.id, updated_at = now()
from categories parent
join entities e on e.id = parent.entity_id and e.slug = 'gbsl'
where child.entity_id = parent.entity_id
  and parent.full_path = 'BHG Loan'
  and child.full_path in ('BHG Loan:Principal', 'BHG Loan:Interest')
  and child.parent_id is distinct from parent.id;

-- Kind fixes. Explicit (not "only when null") so a QB import that stamped expense is corrected.
update categories c
set kind = v.kind, updated_at = now()
from entities e
join (
  values
    ('Ford Motor Credit - F150', 'liability'),
    ('Ford Motor Credit - F150:Principal', 'liability'),
    ('Ford Motor Credit - F150:Interest', 'expense'),
    ('Ford Focus', 'liability'),
    ('NP Alejandro Siqueira', 'liability'),
    ('2023 F-150 Lightning', 'capital'),
    ('BHG Loan', 'liability'),
    ('BHG Loan:Principal', 'liability'),
    ('BHG Loan:Interest', 'expense')
) as v(full_path, kind) on true
where c.entity_id = e.id
  and e.slug = 'gbsl'
  and c.full_path = v.full_path
  and c.kind is distinct from v.kind;

-- Rows booked on the combined parent (old CNB Loan, now BHG Loan) move to principal.
-- Interest is not guessed here; use the loan-split helper to peel it off.
update classifications cl
set category_id = principal.id
from categories parent
join entities e on e.id = parent.entity_id and e.slug = 'gbsl'
join categories principal
  on principal.entity_id = parent.entity_id
 and principal.full_path = 'BHG Loan:Principal'
where parent.full_path = 'BHG Loan'
  and cl.category_id = parent.id;
