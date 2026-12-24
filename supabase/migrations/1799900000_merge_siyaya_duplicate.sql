-- Merge the duplicate 'Siyaya Fit' tenant into the operating one.
--
-- Two tenants called 'Siyaya Fit' existed: 3dd44564 (created 2026-07-15,
-- the original setup) and 613c0aad (created 2026-07-24, a second full
-- signup nine days later that became the operating account -- 5,799
-- orders / 5,641 job cards). The owner suspected branch-adding duplicated
-- the account, but no such code path exists: the branch-payment callback
-- only ever inserts into branches. The duplicate is a second signup --
-- nothing in signup warns that the business name is already registered.
--
-- The merge itself is trivial because the duplicate NEVER operated: zero
-- orders, job cards, products, customers, transactions, expenses,
-- suppliers, shifts. Its only contents are 3 user rows and 3 branch rows
-- (whose names -- 'Mashwede Branch', 'Geneva', 'Chitungwiza CA' -- are
-- already represented in the operating tenant). It was already
-- soft-deleted. Every tenant FK is ON DELETE CASCADE (verified), so
-- deleting the tenant row removes those 6 rows with it. The orphaned
-- auth.users accounts cannot reach any tenant and die on their own.
--
-- Nothing is re-pointed because there is nothing to re-point: the
-- operating tenant 613c0aad is untouched by this migration.

-- Paper trail first, mirroring what the Super Admin delete flow writes.
INSERT INTO public.audit_logs (actor_id, actor_email, action, target_type, target_id, details)
VALUES (
  NULL,
  'devin-merge',
  'tenant_merged_away',
  'tenant',
  '3dd44564-fa89-4abc-96da-750e27f93835',
  jsonb_build_object(
    'tenant_name', 'Siyaya Fit',
    'merged_into', '613c0aad-141d-4aad-aa72-510c64987452',
    'reason', 'Duplicate signup with zero operational data; operating tenant is the merge survivor',
    'carried_over', 'nothing -- duplicate never operated'
  )
);

DELETE FROM public.tenants WHERE id = '3dd44564-fa89-4abc-96da-750e27f93835';
