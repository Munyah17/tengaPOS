-- Auto-print receipts through the POS Printer transport.
--
-- Test Print proved the ESC/POS transports work without any Windows
-- driver (Web Serial opens the Bluetooth-paired COM port straight from
-- the browser). The missing piece was checkout: cashiers hit the
-- OS-dialog "Print" button, which DOES need a driver they can't
-- install. auto_print lets a tenant fire the raw ESC/POS print
-- automatically when the checkout receipt opens -- once the port is
-- granted, no click or gesture is needed at all.

ALTER TABLE public.receipt_configs
  ADD COLUMN IF NOT EXISTS auto_print BOOLEAN NOT NULL DEFAULT false;

-- submit_receipt_config re-emit: adds p_auto_print (NULL = keep the
-- current value, so a save from an older bundle or a caller that
-- doesn't know the field can never silently clear it). The old
-- 16-param signature must be dropped first -- a different arg list
-- would create an overload and PostgREST rejects ambiguous calls.
DROP FUNCTION IF EXISTS public.submit_receipt_config(
  uuid, text, text, text, text, text, text, text, integer, text,
  boolean, text, jsonb, text, text, text, text
);

CREATE OR REPLACE FUNCTION public.submit_receipt_config(
  p_branch_id uuid, p_template_mode text, p_store_name text,
  p_store_address text, p_store_contacts text, p_tin text,
  p_vat_number text, p_footer_message text, p_paper_width_mm integer,
  p_printer_connection text, p_show_pos_print boolean DEFAULT true,
  p_header_message text DEFAULT NULL::text,
  p_custom_lines jsonb DEFAULT '[]'::jsonb,
  p_logo_url text DEFAULT NULL::text, p_bank_details text DEFAULT NULL::text,
  p_com_port text DEFAULT NULL::text, p_printer_name text DEFAULT NULL::text,
  p_auto_print boolean DEFAULT NULL::boolean
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  caller_role TEXT;
  caller_tenant UUID;
  caller_branch UUID;
  target_tenant UUID;
  is_vendor BOOLEAN;
  v_pending BOOLEAN;
  existing_id UUID;
  result_id UUID;
  default_exists BOOLEAN;
BEGIN
  SELECT role, tenant_id, branch_id INTO caller_role, caller_tenant, caller_branch FROM public.users WHERE id = auth.uid();
  is_vendor := caller_role = 'vendor';
  v_pending := NOT is_vendor;

  IF NOT is_vendor AND caller_role != 'shop_manager' THEN
    RAISE EXCEPTION 'Only the business owner or a shop manager can configure receipts';
  END IF;

  IF NOT is_vendor AND (caller_branch IS NULL OR p_branch_id IS DISTINCT FROM caller_branch) THEN
    RAISE EXCEPTION 'Shop managers can only configure their own branch';
  END IF;

  IF p_branch_id IS NOT NULL THEN
    SELECT tenant_id INTO target_tenant FROM public.branches WHERE id = p_branch_id;
    IF target_tenant IS NULL OR target_tenant != caller_tenant THEN
      RAISE EXCEPTION 'Branch not found in your business';
    END IF;
  END IF;

  SELECT id INTO existing_id FROM public.receipt_configs
  WHERE tenant_id = caller_tenant
    AND COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)
      = COALESCE(p_branch_id, '00000000-0000-0000-0000-000000000000'::uuid)
    AND pending_approval = v_pending
  FOR UPDATE;

  IF existing_id IS NOT NULL THEN
    UPDATE public.receipt_configs SET
      template_mode = p_template_mode,
      store_name = p_store_name,
      store_address = p_store_address,
      store_contacts = p_store_contacts,
      tin = p_tin,
      vat_number = p_vat_number,
      footer_message = p_footer_message,
      paper_width_mm = p_paper_width_mm,
      printer_connection = p_printer_connection,
      show_pos_print = COALESCE(p_show_pos_print, true),
      header_message = p_header_message,
      custom_lines = COALESCE(p_custom_lines, '[]'::jsonb),
      logo_url = p_logo_url,
      bank_details = p_bank_details,
      com_port = p_com_port,
      printer_name = p_printer_name,
      auto_print = COALESCE(p_auto_print, auto_print),
      submitted_by = auth.uid(),
      approved_by = CASE WHEN is_vendor THEN auth.uid() ELSE approved_by END,
      approved_at = CASE WHEN is_vendor THEN NOW() ELSE approved_at END,
      updated_at = NOW()
    WHERE id = existing_id
    RETURNING id INTO result_id;
  ELSE
    INSERT INTO public.receipt_configs (
      tenant_id, branch_id, template_mode, store_name, store_address, store_contacts,
      tin, vat_number, footer_message, paper_width_mm, printer_connection, show_pos_print,
      header_message, custom_lines, logo_url, bank_details, com_port, printer_name,
      auto_print, pending_approval, submitted_by, approved_by, approved_at
    ) VALUES (
      caller_tenant, p_branch_id, p_template_mode, p_store_name, p_store_address, p_store_contacts,
      p_tin, p_vat_number, p_footer_message, p_paper_width_mm, p_printer_connection, COALESCE(p_show_pos_print, true),
      p_header_message, COALESCE(p_custom_lines, '[]'::jsonb), p_logo_url, p_bank_details, p_com_port, p_printer_name,
      COALESCE(p_auto_print, false), v_pending, auth.uid(),
      CASE WHEN is_vendor THEN auth.uid() ELSE NULL END,
      CASE WHEN is_vendor THEN NOW() ELSE NULL END
    )
    RETURNING id INTO result_id;
  END IF;

  IF is_vendor AND p_branch_id IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.receipt_configs
      WHERE tenant_id = caller_tenant AND branch_id IS NULL
    ) INTO default_exists;

    IF NOT default_exists THEN
      INSERT INTO public.receipt_configs (
        tenant_id, branch_id, template_mode, store_name, store_address, store_contacts,
        tin, vat_number, footer_message, paper_width_mm, printer_connection, show_pos_print,
        header_message, custom_lines, logo_url, bank_details, com_port, printer_name,
        auto_print, pending_approval, submitted_by, approved_by, approved_at
      ) VALUES (
        caller_tenant, NULL, p_template_mode, p_store_name, p_store_address, p_store_contacts,
        p_tin, p_vat_number, p_footer_message, p_paper_width_mm, p_printer_connection, COALESCE(p_show_pos_print, true),
        p_header_message, COALESCE(p_custom_lines, '[]'::jsonb), p_logo_url, p_bank_details, p_com_port, p_printer_name,
        COALESCE(p_auto_print, false), false, auth.uid(), auth.uid(), NOW()
      );
    END IF;
  END IF;

  RETURN result_id;
END;
$function$;
