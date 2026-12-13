-- Support ticket notifications -> email + WhatsApp + SMS.
--
-- Asked for live: when a support ticket is logged (by staff or by a
-- tenant -- the INSERT policy covers both), the ops team should hear
-- about it on every channel, not just when someone happens to open the
-- Support page.
--
--   * Email    -> 'ticket_created_admin' template via email_outbox
--                 (goes to the ops SMTP mailbox like every *_admin alert).
--   * WhatsApp -> send-whatsapp-notification 'support_ticket_admin'
--                 template. No-ops until the Meta template is approved and
--                 WHATSAPP_TEMPLATE_SUPPORT_TICKET_ADMIN is set — same
--                 "not configured yet" pattern as every WhatsApp send.
--   * SMS      -> send-sms-notification, a generic gateway function that
--                 no-ops until SMS_API_URL/SMS_API_KEY are configured.
--
-- Recipient numbers for WhatsApp/SMS come from platform_settings key
-- 'ops_notify' = { "whatsapp": "+263...", "sms": "+263..." } — editable
-- from the admin portal (Communications) without touching env secrets.
-- Until set, only the email leg fires.

CREATE OR REPLACE FUNCTION public.notify_support_ticket()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  service_key TEXT;
  tenant_name TEXT;
  ops_notify  JSONB;
  wa_number   TEXT;
  sms_number  TEXT;
  ticket_ref  TEXT;
BEGIN
  PERFORM public.queue_email(NEW.tenant_id, 'ticket_created_admin', jsonb_build_object(
    'ticket_no', NEW.ticket_no,
    'subject',   NEW.subject,
    'priority',  NEW.priority
  ));

  SELECT name INTO tenant_name FROM public.tenants WHERE id = NEW.tenant_id;

  SELECT value INTO ops_notify FROM public.platform_settings WHERE key = 'ops_notify';
  wa_number  := NULLIF(TRIM(ops_notify->>'whatsapp'), '');
  sms_number := NULLIF(TRIM(ops_notify->>'sms'), '');

  IF wa_number IS NULL AND sms_number IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT decrypted_secret INTO service_key FROM vault.decrypted_secrets WHERE name = 'service_role_key';
  IF service_key IS NULL THEN RETURN NEW; END IF;

  ticket_ref := 'TKT-' || LPAD(NEW.ticket_no::text, 4, '0');

  IF wa_number IS NOT NULL THEN
    PERFORM net.http_post(
      url := 'https://ajxephsnqdepupxkvlji.supabase.co/functions/v1/send-whatsapp-notification',
      headers := jsonb_build_object('Authorization', 'Bearer ' || service_key, 'Content-Type', 'application/json'),
      body := jsonb_build_object(
        'phone', wa_number,
        'template', 'support_ticket_admin',
        'template_params', jsonb_build_array(ticket_ref, COALESCE(tenant_name, 'Internal'), NEW.subject, NEW.priority)
      )
    );
  END IF;

  IF sms_number IS NOT NULL THEN
    PERFORM net.http_post(
      url := 'https://ajxephsnqdepupxkvlji.supabase.co/functions/v1/send-sms-notification',
      headers := jsonb_build_object('Authorization', 'Bearer ' || service_key, 'Content-Type', 'application/json'),
      body := jsonb_build_object(
        'phone', sms_number,
        'message', 'tengaPOS ticket ' || ticket_ref || ' (' || UPPER(NEW.priority) || '): ' ||
                   LEFT(NEW.subject, 100) || COALESCE(' - ' || tenant_name, '')
      )
    );
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.notify_support_ticket() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_support_ticket ON public.support_tickets;
CREATE TRIGGER trg_notify_support_ticket
  AFTER INSERT ON public.support_tickets
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_support_ticket();
