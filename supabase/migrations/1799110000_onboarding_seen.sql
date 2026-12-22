-- Onboarding is "first login only" per USER, not per device: the tour's
-- seen flag lived only in localStorage, so a cache clear, a new browser,
-- or a refresh mid-tour re-popped it. A server-side flag makes once mean
-- once. to_jsonb(u.*) in get_my_profile() picks the column up on the
-- profile payload automatically.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS onboarding_seen BOOLEAN NOT NULL DEFAULT false;
