-- ============================================================
-- Aspire World Content Studio — Security Hardening Migration
-- Phase 1 Security Corrections: In-Place Authorization Hardening & User Preservation
-- Migration: 20261125000001_security_hardening.sql
-- ============================================================

-- ************************************************************
-- 1. PRESERVE EXISTING USER ACCOUNTS & PROFILES IN PLACE
-- ************************************************************
-- Strict preservation policy:
-- 1. Zero deletion of Auth users or profiles.
-- 2. Zero bulk deactivation or resetting of roles/is_active flags.
-- 3. All existing user UUIDs, roles, and authentication identities remain intact.
--    No blanket UPDATE on profiles.is_active is performed here.


-- ************************************************************
-- 2. TRUSTED MAINTENANCE ROLE ALLOWLIST & protect_profile_privileges
-- ************************************************************
-- Expected Supabase maintenance roles for direct DBA sessions (psql, SQL Editor, migrations).
-- UNVERIFIED: 'postgres' and 'supabase_admin' are expected Supabase roles and remain
-- unverified against live Supabase staging until executed there.
CREATE OR REPLACE FUNCTION public.trusted_maintenance_roles()
RETURNS TEXT[] AS $$
  SELECT ARRAY['postgres', 'supabase_admin']::TEXT[];
$$ LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.trusted_maintenance_roles() FROM PUBLIC, authenticated, anon;
GRANT EXECUTE ON FUNCTION public.trusted_maintenance_roles() TO service_role;

-- Redesigned around kernel-enforced execution context rather than client-modifiable custom session settings:
-- 1. Direct database administration context (SQL Editor, migrations, psql, DBA session):
--    Identified by session_user membership in public.trusted_maintenance_roles() (excluding anon,
--    authenticated, authenticator, and service_role) AND absence of assumed client roles or JWT claims.
-- 2. Genuine service-role backend requests (Edge Functions, internal Admin API):
--    Intended policy: Authorized to modify profile roles/activation ONLY when running under
--    kernel-enforced PostgreSQL role 'service_role' (cannot be assumed via SET ROLE by client roles).
-- 3. Untrusted client requests through PostgREST (authenticated or anonymous):
--    Anonymous requests and unauthenticated callers (NULL auth.uid()) are strictly rejected.
--    Authenticated callers (role = 'authenticated') MUST report public.user_role() = 'admin'.
--    Client-forged custom settings (e.g., request.jwt.claim.role = 'service_role')
--    are strictly ignored whenever the caller's effective role is 'authenticated'.

CREATE OR REPLACE FUNCTION public.protect_profile_privileges()
RETURNS TRIGGER AS $$
DECLARE
  v_effective_role TEXT;
  v_jwt_role TEXT;
BEGIN
  -- Only validate if privileged columns (role or is_active) are being modified.
  -- Return early ONLY when NEITHER role NOR is_active changed.
  IF (OLD.role IS NOT DISTINCT FROM NEW.role) AND (OLD.is_active IS NOT DISTINCT FROM NEW.is_active) THEN
    RETURN NEW;
  END IF;

  -- 1. Read effective PostgreSQL engine role (kernel-enforced via SET ROLE)
  v_effective_role := NULLIF(current_setting('role', true), '');

  -- 2. Read custom JWT claim role set by PostgREST
  v_jwt_role := NULLIF(COALESCE(
    current_setting('request.jwt.claim.role', true),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  ), '');

  -- 3. Direct DBA context (psql, SQL Editor, migrations):
  -- Connecting session_user must be explicitly listed in public.trusted_maintenance_roles()
  -- (never anon, authenticated, authenticator, service_role, or unrecognized roles),
  -- with no assumed client role and no PostgREST JWT claim present.
  IF session_user = ANY(public.trusted_maintenance_roles()) AND
     session_user NOT IN ('anon', 'authenticated', 'authenticator', 'service_role') AND
     (v_effective_role IS NULL OR v_effective_role IN ('none', session_user) OR v_effective_role = ANY(public.trusted_maintenance_roles())) AND
     (v_jwt_role IS NULL OR v_jwt_role = '') THEN
    RETURN NEW;
  END IF;

  -- 4. Genuine service-role backend context:
  -- Intended policy: Service-role backend operations (Edge Functions, Admin API) are authorized
  -- to manage profile roles and activation status ONLY when running under the kernel-enforced
  -- PostgreSQL role 'service_role' (via PostgREST authenticator SET ROLE service_role, or direct
  -- service_role connection). An ordinary authenticated/anon caller cannot SET ROLE service_role.
  IF (
       v_effective_role = 'service_role'
       OR (session_user = 'service_role' AND (v_effective_role IS NULL OR v_effective_role IN ('none', 'service_role')))
     )
     AND session_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  -- 5. Untrusted / Client contexts:
  -- Any request running under 'anon' or with NULL auth.uid() is strictly rejected.
  IF v_effective_role = 'anon' OR v_jwt_role = 'anon' OR session_user = 'anon' OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Anonymous or unauthenticated requests cannot modify user roles or activation status.';
  END IF;

  -- 6. Authenticated client context:
  -- If running as 'authenticated', client-forged custom claims claiming to be 'service_role' are untrusted.
  -- The user MUST be an active workspace administrator.
  IF public.user_role() = 'admin' THEN
    RETURN NEW;
  END IF;

  -- All other callers (ordinary members attempting self-promotion, self-activation, or cross-user edits) are rejected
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
-- If an existing identity is encountered, role and is_active are NEVER overwritten.

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
DECLARE
  _full_name TEXT;
  _initials  TEXT;
BEGIN
  _full_name := COALESCE(NULLIF(TRIM(NEW.raw_user_meta_data->>'full_name'), ''), NULLIF(TRIM(NEW.email), ''), 'Team Member');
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
