-- ============================================================
-- Aspire World Content Studio — Rollback for Security Hardening Migration
-- Reverts 20261125000001_security_hardening.sql
-- File: supabase/rollbacks/20261125000001_security_hardening_rollback.sql
-- ============================================================

BEGIN;

-- Restore previous protect_profile_privileges() from 20261125000000
CREATE OR REPLACE FUNCTION public.protect_profile_privileges()
RETURNS TRIGGER AS $$
BEGIN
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

DROP TRIGGER IF EXISTS trg_protect_profile_privileges ON public.profiles;
CREATE TRIGGER trg_protect_profile_privileges
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_privileges();

COMMIT;
