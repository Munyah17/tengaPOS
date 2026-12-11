-- ZIMRA device signing material
-- Production FDMS validates receiptDeviceSignature: the receipt hash must be
-- signed with the device's RSA private key, and the device certificate is
-- presented for mTLS on live endpoints. Both are issued during ZIMRA device
-- registration (IssueCertificate) and stored server-side only, the browser
-- never needs them, edge functions read them with the service role.

ALTER TABLE public.tenant_fiscal_configs
  ADD COLUMN IF NOT EXISTS device_private_key  TEXT, -- PKCS#8 PEM, ECDSA P-256
  ADD COLUMN IF NOT EXISTS device_certificate  TEXT; -- PEM cert returned by ZIMRA
