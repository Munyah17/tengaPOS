-- Tenant names: trim whitespace on write, normalize what exists.
--
-- Live bug, Dec 2026: four tenants carry trailing spaces in their names
-- ('Visiintel ', 'Pachoto Restaurant ', ...). The trailing space is
-- invisible everywhere the name renders, so the Super Admin permanent-
-- delete confirmation ('type the exact business name') could never be
-- satisfied -- those businesses were undeletable. Edge whitespace is
-- never meaningful in a display name; trim it on write the same way
-- branch names were handled in 1799500000.

UPDATE public.tenants SET name = trim(name) WHERE name <> trim(name);

CREATE OR REPLACE FUNCTION public.tenant_trim_name()
RETURNS trigger
LANGUAGE plpgsql
AS $trg$
BEGIN
  NEW.name := trim(NEW.name);
  IF NEW.name = '' THEN
    RAISE EXCEPTION 'Business name cannot be empty';
  END IF;
  RETURN NEW;
END;
$trg$;

REVOKE EXECUTE ON FUNCTION public.tenant_trim_name() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS tenants_trim_name ON public.tenants;
CREATE TRIGGER tenants_trim_name
  BEFORE INSERT OR UPDATE OF name ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.tenant_trim_name();
