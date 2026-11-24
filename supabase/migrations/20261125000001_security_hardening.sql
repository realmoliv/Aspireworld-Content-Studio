-- ============================================================
-- Aspire World Content Studio — Security Hardening Migration
-- Phase 1 Security Corrections: Safe Profile Activation & Privilege Protection
-- Migration: 20261125000001_security_hardening.sql
-- ============================================================

-- ************************************************************
-- 1. DEACTIVATE HISTORICAL PROFILES (ZERO BLANKET TRUST)
-- ************************************************************
-- Under the baseline init.sql, handle_new_user() defaulted role to 'editor'.
-- To prevent unauthorized legacy accounts or test signups from gaining active
-- access without explicit verification, deactivate all historical profiles.
-- Legitimate team members must be activated through explicit administrative
-- approval or project owner allowlist execution.

UPDATE public.profiles
SET is_active = false
WHERE is_active = true;

-- Note for Project Owner / Administrator:
-- To activate verified team members, execute the following in the Supabase SQL Editor:
--   UPDATE public.profiles SET is_active = true WHERE id IN ('<verified_team_member_uuid_1>', '<verified_team_member_uuid_2>');


-- ************************************************************
-- 2. HARDEN TRIGGER: protect_profile_privileges
-- ************************************************************
-- Differentiates execution contexts without naive NULL-UID checks or blind current_user bypasses:
-- 1. Direct database administration (SQL Editor, migrations, psql, DBA session):
--    Identified by absence of PostgREST JWT claims and connecting session_user is not a client role.
-- 2. Service-role backend requests (Edge Functions, internal admin API):
--    Identified by verified service_role claim.
-- 3. Client requests through PostgREST:
--    Anonymous requests (anon role or NULL auth.uid()) are strictly rejected.
--    Authenticated callers must report public.user_role() = 'admin'.
--    Self-promotions and self-activations by non-admins are aborted.

CREATE OR REPLACE FUNCTION public.protect_profile_privileges()
RETURNS TRIGGER AS $$
DECLARE
  v_jwt_role TEXT;
  v_effective_role TEXT;
BEGIN
  -- Only validate if privileged columns (role or is_active) are being modified
  IF (OLD.role IS NOT DISTINCT FROM NEW.role) AND (OLD.is_active IS NOT DISTINCT FROM NEW.is_active) THEN
    RETURN NEW;
  END IF;

  -- Read JWT role set by PostgREST authenticator
  v_jwt_role := NULLIF(COALESCE(
    current_setting('request.jwt.claim.role', true),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  ), '');

  -- Read effective PostgreSQL role if explicitly set (e.g. SET LOCAL ROLE anon / authenticated)
  v_effective_role := NULLIF(current_setting('role', true), '');

  -- 1. Direct database administration context (SQL Editor, migrations, psql, DBA session)
  -- Characterized by absence of PostgREST JWT claims AND connecting session_user is not a client role
  IF v_jwt_role IS NULL AND (v_effective_role IS NULL OR v_effective_role IN ('none', 'postgres', session_user)) THEN
    IF session_user NOT IN ('anon', 'authenticated') THEN
      RETURN NEW;
    END IF;
  END IF;

  -- 2. Service-role backend request from Supabase backend (e.g. Edge Functions)
  IF v_jwt_role = 'service_role' OR v_effective_role = 'service_role' THEN
    RETURN NEW;
  END IF;

  -- 3. Client request through PostgREST (authenticated or anonymous)
  -- Anonymous requests are strictly rejected
  IF v_jwt_role = 'anon' OR v_effective_role = 'anon' OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Anonymous or unauthenticated requests cannot modify user roles or activation status.';
  END IF;

  -- Authenticated client callers MUST be active workspace administrators
  IF public.user_role() = 'admin' THEN
    RETURN NEW;
  END IF;

  -- All other callers (ordinary members attempting self-promotion or self-activation) are rejected
  RAISE EXCEPTION 'Only workspace administrators can modify user roles or activation status.';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_protect_profile_privileges ON public.profiles;
CREATE TRIGGER trg_protect_profile_privileges
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_privileges();

REVOKE ALL ON FUNCTION public.protect_profile_privileges() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.protect_profile_privileges() TO authenticated, service_role;


-- ************************************************************
-- 3. ENSURE IMMUTABILITY OF SIGNUP METADATA IN handle_new_user()
-- ************************************************************
-- Self-signups MUST always enter as inactive reviewers.
-- Any user-supplied 'role', 'is_active', or approval metadata is strictly ignored.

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

  -- Force non-privileged role ('reviewer') and inactive status (false) regardless of client input
  INSERT INTO public.profiles (id, full_name, avatar_initials, role, is_active)
  VALUES (NEW.id, _full_name, _initials, 'reviewer', false)
  ON CONFLICT (id) DO UPDATE
  SET full_name = EXCLUDED.full_name,
      avatar_initials = EXCLUDED.avatar_initials;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;
