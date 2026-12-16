-- 1797300000 gave bar_tabs / bar_tab_items / happy_hour_rules a tenant
-- SELECT policy + an app_users (platform staff) manage policy but no tenant
-- WRITE policy -- the age_verifications pattern (tenant_access FOR ALL) was
-- missed, so every cashier-side insert/update hit RLS and failed. Adds the
-- tenant policies, same role list as age_verifications / prescription_dispenses.
--
-- Exception: happy_hour_rules writes are manager-scoped. The rules reprice
-- checkout server-side inside process_checkout -- a staff-level rule write
-- would be an unaudited discount grant.

DROP POLICY IF EXISTS "bar_tabs_tenant_access" ON public.bar_tabs;
CREATE POLICY "bar_tabs_tenant_access"
  ON public.bar_tabs FOR ALL
  USING (tenant_id = get_user_tenant_id() AND get_user_role() = ANY (ARRAY['vendor', 'shop_manager', 'supervisor', 'cashier', 'shop_assistant']))
  WITH CHECK (tenant_id = get_user_tenant_id() AND get_user_role() = ANY (ARRAY['vendor', 'shop_manager', 'supervisor', 'cashier', 'shop_assistant']));

DROP POLICY IF EXISTS "bar_tab_items_tenant_access" ON public.bar_tab_items;
CREATE POLICY "bar_tab_items_tenant_access"
  ON public.bar_tab_items FOR ALL
  USING (tenant_id = get_user_tenant_id() AND get_user_role() = ANY (ARRAY['vendor', 'shop_manager', 'supervisor', 'cashier', 'shop_assistant']))
  WITH CHECK (tenant_id = get_user_tenant_id() AND get_user_role() = ANY (ARRAY['vendor', 'shop_manager', 'supervisor', 'cashier', 'shop_assistant']));

DROP POLICY IF EXISTS "happy_hour_rules_tenant_access" ON public.happy_hour_rules;
CREATE POLICY "happy_hour_rules_tenant_access"
  ON public.happy_hour_rules FOR ALL
  USING (tenant_id = get_user_tenant_id() AND get_user_role() = ANY (ARRAY['vendor', 'shop_manager', 'supervisor']))
  WITH CHECK (tenant_id = get_user_tenant_id() AND get_user_role() = ANY (ARRAY['vendor', 'shop_manager', 'supervisor']));
