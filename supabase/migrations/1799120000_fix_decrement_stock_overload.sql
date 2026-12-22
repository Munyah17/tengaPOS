-- Same overload class as receive_stock: platform_settings_vat_fiscal.sql
-- created decrement_stock(uuid, int); product_decimal_quantities.sql
-- widened it to numeric via CREATE OR REPLACE, which left the int version
-- behind as a second overload with identical parameter names. Nothing
-- calls it today (dead code), but the first rpc('decrement_stock', ...)
-- that ever runs would hit "could not choose the best candidate".
-- The NUMERIC signature is the widened canonical version -- drop the INT.
DROP FUNCTION IF EXISTS public.decrement_stock(UUID, INTEGER);
