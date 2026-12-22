-- Siyaya Fit: strip cross-branch staff grants.
--
-- Owner directive, Dec 2026: branches are separate -- each branch has its
-- own staff, and the vendor is the only one who sees everything. But the
-- branch-scope system treats user_branches grants as visibility, and three
-- staff held cross-branch grants: Tafara (Main manager) could see Geneva,
-- Faithe (Geneva manager) could see Main, Ruvarashe (Main supervisor) could
-- see Geneva. Every data row in this tenant is correctly branch-tagged
-- (zero branchless orders/job_cards/expenses/cash-ups/transactions), so
-- these grants are the entire remaining cross-branch leak -- the
-- 'inter-mixing' the client kept reporting. The vendor account is
-- branchless and role-exempt in every branch_scope policy, which already
-- matches the intended model exactly.

DELETE FROM public.user_branches ub
USING public.users u
WHERE u.id = ub.user_id
  AND u.tenant_id = '613c0aad-141d-4aad-aa72-510c64987452'
  -- Only cross-branch grants: a grant to the user's own home branch is
  -- redundant but harmless, and harmless isn't ours to clean today.
  AND ub.branch_id IS DISTINCT FROM u.branch_id;
