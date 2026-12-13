-- Granular per-user permissions + privilege-column guards.
--
-- Asked for live: roles alone are too coarse -- the owner needs to pick
-- exactly what each staff member can access (60+ individual permissions
-- managed from Staff Management / Staff Accounts in the portal).
--
--   * users.permissions / app_users.permissions: JSONB array of
--     permission keys (see src/lib/permissions.js for the catalog).
--     NULL = "follow the role's defaults" -- zero behavior change for
--     every existing account.
--
--   * guard_user_privilege_columns(): pre-existing hole -- the
--     users_own_profile and app_users_update self-edit policies let ANY
--     signed-in user UPDATE their own row, including role/is_active.
--     A cashier could already have made themselves 'vendor' today; a
--     permissions column would make it worse (self-grant any scope).
--     This BEFORE UPDATE trigger pins the privilege columns
--     (role, tenant_id, is_active, permissions) unless the caller is a
--     manager: same-tenant vendor/shop_manager for `users`,
--     super_admin for `app_users`. Ordinary self-edits (name, phone,
--     username, job_title) still go through untouched.

ALTER TABLE public.users ADD COLUMN IF NOT EXISTS permissions JSONB;
ALTER TABLE public.app_users ADD COLUMN IF NOT EXISTS permissions JSONB;

CREATE OR REPLACE FUNCTION public.guard_user_privilege_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Nothing privilege-sensitive changed -> let the update through.
  IF NOT (NEW.role IS DISTINCT FROM OLD.role
          OR NEW.permissions IS DISTINCT FROM OLD.permissions
          OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
          OR NEW.is_active IS DISTINCT FROM OLD.is_active) THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'users' THEN
    -- Platform staff can edit anyone; inside a tenant only the vendor and
    -- shop managers may change a colleague's privileges.
    IF public.is_active_app_user()
       OR EXISTS (
            SELECT 1 FROM public.users u
            WHERE u.id = auth.uid()
              AND u.tenant_id = OLD.tenant_id
              AND u.role IN ('vendor', 'shop_manager')
          ) THEN
      RETURN NEW;
    END IF;
  ELSE -- app_users
    IF EXISTS (
      SELECT 1 FROM public.app_users au
      WHERE au.id = auth.uid() AND au.role = 'super_admin' AND au.is_active
    ) THEN
      RETURN NEW;
    END IF;
  END IF;

  -- Non-manager touching a privilege column: keep their other field
  -- changes but silently restore the protected ones.
  NEW.role        := OLD.role;
  NEW.permissions := OLD.permissions;
  NEW.is_active   := OLD.is_active;
  IF TG_TABLE_NAME = 'users' THEN
    NEW.tenant_id := OLD.tenant_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_user_privileges ON public.users;
CREATE TRIGGER trg_guard_user_privileges
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_user_privilege_columns();

DROP TRIGGER IF EXISTS trg_guard_app_user_privileges ON public.app_users;
CREATE TRIGGER trg_guard_app_user_privileges
  BEFORE UPDATE ON public.app_users
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_user_privilege_columns();
