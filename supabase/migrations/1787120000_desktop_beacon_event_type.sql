-- ============================================================
-- Allow 'client_beacon' in desktop_license_events.type
-- Run ONCE in Supabase Dashboard > SQL Editor. Idempotent.
--
-- The /v1/beacon route records unsigned tamper/clone reports from
-- installs that can't sign (copied folders have no usable device
-- key). Without this the inserts fail the CHECK silently.
-- ============================================================

ALTER TABLE public.desktop_license_events
  DROP CONSTRAINT IF EXISTS desktop_license_events_type_check;
ALTER TABLE public.desktop_license_events
  ADD CONSTRAINT desktop_license_events_type_check
  CHECK (type IN (
    'activation_failed', 'signature_fail', 'device_cloned',
    'unauthorized_build', 'update_probe_denied',
    'device_revoked', 'device_suspended', 'device_reinstated',
    'device_deleted', 'license_issued', 'manual_report',
    'client_beacon'
  ));
