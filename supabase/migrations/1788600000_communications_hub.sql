-- Communications hub (#7): plug-and-play channel config + inbound mail.
--
-- platform_secrets holds channel credentials (SMTP/IMAP passwords,
-- WhatsApp token, SMS API key) that super admins paste into the admin
-- portal instead of redeploying edge functions with new env vars.
-- platform_settings is public-read so it can never hold secrets; this
-- table has RLS enabled with NO policies, which means only the service
-- role (edge functions) can read it, same pattern as
-- activation_code_values. Super admins write through the guarded RPCs
-- below and can only ever read back WHICH keys are set, never values.
--
-- inbound_emails stores mail received via the inbound-email webhook
-- (provider push) or fetched by the email-inbox function (IMAP pull),
-- so the admin portal has a persistent mailbox view.

CREATE TABLE IF NOT EXISTS public.platform_secrets (
  name       TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.platform_secrets ENABLE ROW LEVEL SECURITY;
-- No policies = service-role only. Do not add policies for this table.

CREATE TABLE IF NOT EXISTS public.inbound_emails (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id  TEXT,                          -- RFC 822 Message-ID for dedupe
  provider    TEXT NOT NULL DEFAULT 'imap',  -- 'imap' | webhook provider name
  from_addr   TEXT NOT NULL DEFAULT '',
  to_addr     TEXT NOT NULL DEFAULT '',
  subject     TEXT NOT NULL DEFAULT '',
  body_text   TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  read_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS inbound_emails_message_id_uidx
  ON public.inbound_emails (provider, message_id)
  WHERE message_id IS NOT NULL;

ALTER TABLE public.inbound_emails ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "app_users_read_inbound_emails" ON public.inbound_emails;
CREATE POLICY "app_users_read_inbound_emails"
  ON public.inbound_emails FOR SELECT TO authenticated
  USING (public.is_active_app_user());

DROP POLICY IF EXISTS "app_users_update_inbound_emails" ON public.inbound_emails;
CREATE POLICY "app_users_update_inbound_emails"
  ON public.inbound_emails FOR UPDATE TO authenticated
  USING (public.is_active_app_user())
  WITH CHECK (public.is_active_app_user());

-- ─── Secret management RPCs (super admin only) ───

CREATE OR REPLACE FUNCTION public.set_platform_secret(p_name TEXT, p_value TEXT)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'not authorized';
  END IF;
  IF p_name IS NULL OR btrim(p_name) = '' THEN
    RAISE EXCEPTION 'name required';
  END IF;
  INSERT INTO public.platform_secrets (name, value, updated_at)
  VALUES (p_name, p_value, NOW())
  ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_platform_secret(p_name TEXT)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'not authorized';
  END IF;
  DELETE FROM public.platform_secrets WHERE name = p_name;
END;
$$;

-- Names only: lets the UI show "configured" chips without ever
-- returning a secret value to the browser.
CREATE OR REPLACE FUNCTION public.platform_secret_names()
RETURNS SETOF TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'not authorized';
  END IF;
  RETURN QUERY SELECT name FROM public.platform_secrets ORDER BY name;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.set_platform_secret(TEXT, TEXT) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.delete_platform_secret(TEXT) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.platform_secret_names() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.set_platform_secret(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_platform_secret(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.platform_secret_names() TO authenticated;

COMMENT ON TABLE public.platform_secrets IS
  'Channel credentials for the Communications hub. Service-role only; super admins write via set_platform_secret, read names via platform_secret_names.';
