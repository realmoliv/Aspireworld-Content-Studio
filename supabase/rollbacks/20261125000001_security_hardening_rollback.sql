-- ============================================================
-- Aspire World Content Studio — Rollback for Security Hardening Migration
-- Reverts 20261125000001_security_hardening.sql
-- File: supabase/rollbacks/20261125000001_security_hardening_rollback.sql
-- Restores exact pre-hardening function definitions, permissions, triggers & metadata
-- ============================================================

BEGIN;

-- 1. Restore previous protect_profile_privileges() from 20261125000000
CREATE OR REPLACE FUNCTION public.protect_profile_privileges()
RETURNS TRIGGER AS $$
BEGIN
  -- If executed outside an authenticated client context (e.g. database migrations, administrative seeds, or DBA maintenance where auth.uid() is null), permit:
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF (OLD.role IS DISTINCT FROM NEW.role) OR (OLD.is_active IS DISTINCT FROM NEW.is_active) THEN
    IF public.user_role() IS DISTINCT FROM 'admin' THEN
      RAISE EXCEPTION 'Only workspace administrators can modify user roles or activation status.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 2. Restore function permissions (20261125000000 did not revoke PUBLIC on protect_profile_privileges)
REVOKE ALL ON FUNCTION public.protect_profile_privileges() FROM authenticated, service_role;
GRANT ALL ON FUNCTION public.protect_profile_privileges() TO PUBLIC;
GRANT ALL ON FUNCTION public.protect_profile_privileges() TO service_role;

-- 3. Drop trusted_maintenance_roles() added by security hardening
DROP FUNCTION IF EXISTS public.trusted_maintenance_roles();

-- 4. Restore trigger definition
DROP TRIGGER IF EXISTS trg_protect_profile_privileges ON public.profiles;
CREATE TRIGGER trg_protect_profile_privileges
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_privileges();

-- 4. Restore previous handle_new_user() from 20261125000000
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
DECLARE
  _full_name TEXT;
  _initials  TEXT;
BEGIN
  _full_name := COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.email);
  _initials := UPPER(LEFT(
    ARRAY_TO_STRING(
      ARRAY(
        SELECT LEFT(word, 1)
        FROM unnest(STRING_TO_ARRAY(TRIM(_full_name), ' ')) AS word
        WHERE word <> ''
        LIMIT 2
      ),
      ''
    ),
    2
  ));

  INSERT INTO public.profiles (id, full_name, avatar_initials, role, is_active)
  VALUES (NEW.id, _full_name, _initials, 'reviewer', false)
  ON CONFLICT (id) DO UPDATE
  SET full_name = EXCLUDED.full_name,
      avatar_initials = EXCLUDED.avatar_initials;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

COMMIT;
