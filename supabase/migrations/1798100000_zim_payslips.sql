-- Zimbabwe-standard payslips (HR & Payroll add-on). Two halves:
--
-- 1) Payroll-ready employee details on users: national ID, joining date,
--    department and bank account, the identity block every Zim payslip
--    prints (alongside the existing employee_no / job_title, which cover
--    "Employee Id" and "Designation").
--
-- 2) Itemised earnings/deductions on payroll_entries: the canonical
--    numeric columns (gross_pay, paye, nssa, other_deductions, net_pay)
--    stay the totals every report reads; the JSONB arrays hold the
--    itemised lines printed on the slip (Basic / Housing / Transport /
--    Overtime on the left, PAYE / NSSA / Pension / Medical Aid / Union
--    on the right). NULL = legacy run, payslip falls back to summary
--    lines so old runs still export.

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS national_id TEXT,
  ADD COLUMN IF NOT EXISTS date_of_joining DATE,
  ADD COLUMN IF NOT EXISTS department TEXT,
  ADD COLUMN IF NOT EXISTS bank_name TEXT,
  ADD COLUMN IF NOT EXISTS bank_branch TEXT,
  ADD COLUMN IF NOT EXISTS bank_account_no TEXT;

ALTER TABLE public.payroll_entries
  ADD COLUMN IF NOT EXISTS earnings JSONB,
  ADD COLUMN IF NOT EXISTS deductions JSONB;
