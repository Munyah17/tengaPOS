-- Super-admin seat override for desktop terminal licenses.
-- NULL = computed entitlement (plan seats + paid once-off purchases).
-- An integer REPLACES the computed cap — lets Super Admin grant a custom
-- number of devices to a license (e.g. a supermarket with many tills)
-- without the tenant needing a matching plan or purchase count.
alter table public.tenants
  add column if not exists desktop_seat_override integer
    check (desktop_seat_override is null or desktop_seat_override >= 0);

comment on column public.tenants.desktop_seat_override is
  'Super-admin desktop seat cap. NULL = computed (plan seats + paid purchases).';
