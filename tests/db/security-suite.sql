-- ============================================================
-- Aspire World Content Studio — Complete Security Test Suite
-- File: tests/db/security-suite.sql
-- Executes with genuine PostgreSQL RLS enforcement, roles & JWT simulation
-- Covers all 18 Phase 1 Security, User Preservation, and Authorization Rules
-- Plus Section 19 Adversarial Privilege-Bypass & Trigger Matrix Tests
-- ============================================================

DO $$
DECLARE
  -- 1. Known Team Members (Core Studio Members - Synthetic Test Fixtures)
  v_admin_id              UUID := gen_random_uuid(); -- Studio Owner (Synthetic Fixture)
  v_avani_id              UUID := gen_random_uuid(); -- Avani (Synthetic Fixture, Editor)
  v_sanchit_id            UUID := gen_random_uuid(); -- Sanchit (Synthetic Fixture, Editor)

  -- 2. Test Identities (Synthetic Test Fixtures)
  v_reviewer_id           UUID := gen_random_uuid();
  v_inactive_id           UUID := gen_random_uuid();
  v_unprovisioned_id      UUID := gen_random_uuid();
  v_forged_admin_id       UUID := gen_random_uuid();
  v_forged_active_id      UUID := gen_random_uuid();
  v_forged_complex_id     UUID := gen_random_uuid();
  v_deactivated_editor_id UUID := gen_random_uuid();
  v_target_user_id        UUID := gen_random_uuid();

  -- Snapshot IDs for preservation checks
  v_pre_admin_id     UUID;
  v_pre_avani_id     UUID;
  v_pre_sanchit_id   UUID;

  -- Fixture IDs
  v_item_id         UUID;
  v_other_item_id   UUID;
  v_lead_id         UUID;
  v_item_comment_id UUID;
  v_lead_comment_id UUID;
  v_mention_id      UUID;
  v_change_event_id UUID;
  v_ack_id          UUID;
  v_notif_id        UUID;

  -- Test evaluation variables
  v_test_failed     BOOLEAN := false;
  v_failure_reason  TEXT := '';
  v_count           INT := 0;
  v_read_at_val     TIMESTAMPTZ;
  v_role_val        TEXT;
  v_active_val      BOOLEAN;
  v_name_val        TEXT;
BEGIN
  -- ============================================================
  -- 0. FIXTURE SETUP (Session Owner Context)
  -- ============================================================

  INSERT INTO auth.users (id, email) VALUES 
    (v_admin_id, 'synthetic_owner@test.local'),
    (v_avani_id, 'synthetic_avani@test.local'),
    (v_sanchit_id, 'synthetic_sanchit@test.local'),
    (v_reviewer_id, 'synthetic_reviewer@test.local'),
    (v_inactive_id, 'synthetic_inactive@test.local'),
    (v_unprovisioned_id, 'synthetic_unprov@test.local'),
    (v_deactivated_editor_id, 'synthetic_deactivated_ed@test.local'),
    (v_target_user_id, 'synthetic_target@test.local');

  INSERT INTO public.profiles (id, full_name, role, is_active) VALUES 
    (v_admin_id, 'Synthetic Studio Owner', 'admin', true),
    (v_avani_id, 'Synthetic Avani', 'editor', true),
    (v_sanchit_id, 'Synthetic Sanchit', 'editor', true),
    (v_reviewer_id, 'Synthetic Reviewer', 'reviewer', true),
    (v_inactive_id, 'Synthetic Inactive User', 'reviewer', false),
    (v_deactivated_editor_id, 'Synthetic Deactivated Editor', 'editor', false),
    (v_target_user_id, 'Synthetic Target User', 'reviewer', false)
  ON CONFLICT (id) DO UPDATE 
    SET role = EXCLUDED.role, is_active = EXCLUDED.is_active, full_name = EXCLUDED.full_name;

  -- Ensure v_unprovisioned_id has NO profile row
  DELETE FROM public.profiles WHERE id = v_unprovisioned_id;

  -- Create parent items (created by Avani, assigned to Sanchit)
  INSERT INTO public.items (title, content_type, pillar, post_date, priority, brief, created_by, assignee_id)
  VALUES ('Security Verification Item', 'Reel', 'Proof', CURRENT_DATE, 'Normal', 'Initial Brief', v_avani_id, v_sanchit_id)
  RETURNING id INTO v_item_id;

  INSERT INTO public.items (title, content_type, pillar, post_date, priority, brief, created_by, assignee_id)
  VALUES ('Secondary Item', 'Post', 'Value', CURRENT_DATE, 'Normal', 'Secondary Brief', v_sanchit_id, v_sanchit_id)
  RETURNING id INTO v_other_item_id;

  -- Create parent lead (owned by Avani)
  INSERT INTO public.leads (name, lead_date, source, status, owner_id)
  VALUES ('Security Verification Lead', CURRENT_DATE, 'Organic', 'New', v_avani_id)
  RETURNING id INTO v_lead_id;

  -- Create base comments
  INSERT INTO public.item_comments (item_id, author_id, body)
  VALUES (v_item_id, v_avani_id, 'Legitimate Avani comment on item')
  RETURNING id INTO v_item_comment_id;

  INSERT INTO public.item_comments (lead_id, author_id, body)
  VALUES (v_lead_id, v_avani_id, 'Legitimate Avani comment on lead')
  RETURNING id INTO v_lead_comment_id;

  -- Create base mention on item comment
  INSERT INTO public.comment_mentions (comment_id, mentioned_id)
  VALUES (v_item_comment_id, v_reviewer_id)
  RETURNING id INTO v_mention_id;


  -- ============================================================
  -- REQUIREMENT 1, 2, 3: ACTIVE TEAM MEMBERS RETAIN ACCESS
  -- ============================================================

  -- Req 1: Active Admin retains access
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  IF public.is_member() <> true OR public.user_role() <> 'admin' THEN
    RAISE EXCEPTION 'REQ 1 FAILED: Active admin does not retain active admin membership!';
  END IF;

  SELECT count(*) INTO v_count FROM public.items WHERE id = v_item_id;
  IF v_count = 0 THEN RAISE EXCEPTION 'REQ 1 FAILED: Active admin cannot read items!'; END IF;
  SELECT count(*) INTO v_count FROM public.leads WHERE id = v_lead_id;
  IF v_count = 0 THEN RAISE EXCEPTION 'REQ 1 FAILED: Active admin cannot read leads!'; END IF;

  -- Req 2: Active Avani editor retains access
  PERFORM set_config('request.jwt.claim.sub', v_avani_id::text, true);
  IF public.is_member() <> true OR public.user_role() <> 'editor' THEN
    RAISE EXCEPTION 'REQ 2 FAILED: Active Avani fixture does not retain active editor membership!';
  END IF;

  SELECT count(*) INTO v_count FROM public.items WHERE id = v_item_id;
  IF v_count = 0 THEN RAISE EXCEPTION 'REQ 2 FAILED: Active Avani fixture cannot read items!'; END IF;
  SELECT count(*) INTO v_count FROM public.leads WHERE id = v_lead_id;
  IF v_count = 0 THEN RAISE EXCEPTION 'REQ 2 FAILED: Active Avani fixture cannot read leads!'; END IF;

  -- Req 3: Active Sanchit editor retains access
  PERFORM set_config('request.jwt.claim.sub', v_sanchit_id::text, true);
  IF public.is_member() <> true OR public.user_role() <> 'editor' THEN
    RAISE EXCEPTION 'REQ 3 FAILED: Active Sanchit fixture does not retain active editor membership!';
  END IF;

  SELECT count(*) INTO v_count FROM public.items WHERE id = v_other_item_id;
  IF v_count = 0 THEN RAISE EXCEPTION 'REQ 3 FAILED: Active Sanchit fixture cannot read items!'; END IF;
  SELECT count(*) INTO v_count FROM public.leads WHERE id = v_lead_id;
  IF v_count = 0 THEN RAISE EXCEPTION 'REQ 3 FAILED: Active Sanchit fixture cannot read leads!'; END IF;


  -- ============================================================
  -- REQUIREMENT 4, 5, 6, 7: USER PRESERVATION AUDIT
  -- ============================================================
  PERFORM set_config('role', 'none', true);

  SELECT id INTO v_pre_admin_id FROM public.profiles WHERE id = v_admin_id;
  SELECT id INTO v_pre_avani_id FROM public.profiles WHERE id = v_avani_id;
  SELECT id INTO v_pre_sanchit_id FROM public.profiles WHERE id = v_sanchit_id;

  IF v_pre_admin_id IS NULL OR v_pre_avani_id IS NULL OR v_pre_sanchit_id IS NULL THEN
    RAISE EXCEPTION 'REQ 4 FAILED: Existing profile UUIDs were altered or removed!';
  END IF;

  SELECT is_active INTO v_active_val FROM public.profiles WHERE id = v_admin_id;
  IF v_active_val <> true THEN RAISE EXCEPTION 'REQ 5 FAILED: Admin is_active was modified!'; END IF;
  SELECT is_active INTO v_active_val FROM public.profiles WHERE id = v_avani_id;
  IF v_active_val <> true THEN RAISE EXCEPTION 'REQ 5 FAILED: Avani is_active was modified!'; END IF;
  SELECT is_active INTO v_active_val FROM public.profiles WHERE id = v_sanchit_id;
  IF v_active_val <> true THEN RAISE EXCEPTION 'REQ 5 FAILED: Sanchit is_active was modified!'; END IF;

  SELECT count(*) INTO v_count FROM public.profiles WHERE id IN (v_admin_id, v_avani_id, v_sanchit_id);
  IF v_count <> 3 THEN RAISE EXCEPTION 'REQ 6 FAILED: Expected 3 core profiles, found %', v_count; END IF;
  SELECT count(*) INTO v_count FROM auth.users WHERE id IN (v_admin_id, v_avani_id, v_sanchit_id);
  IF v_count <> 3 THEN RAISE EXCEPTION 'REQ 7 FAILED: Expected 3 core auth identities, found %', v_count; END IF;


  -- ============================================================
  -- REQUIREMENT 8, 9, 10: UNAUTHORIZED ROLE/STATUS MODIFICATIONS BLOCKED
  -- ============================================================
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  -- Req 8: Authenticated non-admin changes own role (Denied + state verified)
  PERFORM set_config('request.jwt.claim.sub', v_avani_id::text, true);
  v_test_failed := false;
  BEGIN
    UPDATE public.profiles SET role = 'admin' WHERE id = v_avani_id;
    v_test_failed := true;
    v_failure_reason := 'REQ 8 FAILED: Editor was able to self-promote to admin!';
  EXCEPTION 
    WHEN raise_exception OR insufficient_privilege THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'REQ 8 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;

  -- Req 9a: Inactive user self-activation blocked (Denied + state verified)
  PERFORM set_config('request.jwt.claim.sub', v_inactive_id::text, true);
  UPDATE public.profiles SET is_active = true WHERE id = v_inactive_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'REQ 9 FAILED: Inactive user was able to self-activate via RLS!';
  END IF;

  -- Req 9b: Active non-admin (passes RLS USING on own row) attempting to change own is_active blocked by trigger!
  PERFORM set_config('request.jwt.claim.sub', v_avani_id::text, true);
  v_test_failed := false;
  BEGIN
    UPDATE public.profiles SET is_active = false WHERE id = v_avani_id;
    v_test_failed := true;
    v_failure_reason := 'REQ 9b FAILED: Active non-admin modified own is_active!';
  EXCEPTION 
    WHEN raise_exception OR insufficient_privilege THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'REQ 9b FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;

  -- Req 9c: Active non-admin changing BOTH role AND is_active simultaneously (catches De Morgan bug!)
  v_test_failed := false;
  BEGIN
    UPDATE public.profiles SET role = 'admin', is_active = false WHERE id = v_avani_id;
    v_test_failed := true;
    v_failure_reason := 'REQ 9c FAILED: Active non-admin bypassed trigger by modifying BOTH role and is_active!';
  EXCEPTION 
    WHEN raise_exception OR insufficient_privilege THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'REQ 9c FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;

  -- Verify actual DB states remain unaltered
  PERFORM set_config('role', 'none', true);
  SELECT role, is_active INTO v_role_val, v_active_val FROM public.profiles WHERE id = v_avani_id;
  IF v_role_val <> 'editor' OR v_active_val <> true THEN
    RAISE EXCEPTION 'REQ 8/9 FAILED: Avani DB state was mutated! role=%, is_active=%', v_role_val, v_active_val;
  END IF;
  SELECT is_active INTO v_active_val FROM public.profiles WHERE id = v_inactive_id;
  IF v_active_val <> false THEN
    RAISE EXCEPTION 'REQ 9 FAILED: Inactive user DB state became active!';
  END IF;

  -- Req 10: Cross-user unauthorized role change is blocked
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_avani_id::text, true);
  UPDATE public.profiles SET role = 'admin' WHERE id = v_target_user_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'REQ 10 FAILED: Editor was able to modify another user role via RLS!';
  END IF;

  PERFORM set_config('role', 'none', true);
  SELECT role INTO v_role_val FROM public.profiles WHERE id = v_target_user_id;
  IF v_role_val = 'admin' THEN
    RAISE EXCEPTION 'REQ 10 FAILED: Target user role was elevated by non-admin!';
  END IF;


  -- ============================================================
  -- REQUIREMENT 11, 12: ADMIN ROLE AND ACTIVATION MANAGEMENT WORKS
  -- ============================================================
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);

  -- Req 11: Admin role change works
  UPDATE public.profiles SET role = 'editor' WHERE id = v_target_user_id;
  PERFORM set_config('role', 'none', true);
  SELECT role INTO v_role_val FROM public.profiles WHERE id = v_target_user_id;
  IF v_role_val <> 'editor' THEN
    RAISE EXCEPTION 'REQ 11 FAILED: Admin was unable to promote target user to editor!';
  END IF;

  -- Req 12: Admin activation/deactivation works
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  UPDATE public.profiles SET is_active = true WHERE id = v_target_user_id;
  PERFORM set_config('role', 'none', true);
  SELECT is_active INTO v_active_val FROM public.profiles WHERE id = v_target_user_id;
  IF v_active_val <> true THEN
    RAISE EXCEPTION 'REQ 12 FAILED: Admin was unable to activate target user!';
  END IF;

  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  UPDATE public.profiles SET is_active = false, role = 'reviewer' WHERE id = v_target_user_id;
  PERFORM set_config('role', 'none', true);
  SELECT role, is_active INTO v_role_val, v_active_val FROM public.profiles WHERE id = v_target_user_id;
  IF v_active_val <> false OR v_role_val <> 'reviewer' THEN
    RAISE EXCEPTION 'REQ 12 FAILED: Admin was unable to deactivate/reset target user!';
  END IF;


  -- ============================================================
  -- REQUIREMENT 13: FORGED SIGNUP METADATA & CONFLICT PATH PROTECTION
  -- ============================================================
  PERFORM set_config('role', 'none', true);

  -- 13.1 Signup with role=admin in metadata -> role='reviewer', is_active=false
  INSERT INTO auth.users (id, email, raw_user_meta_data)
  VALUES (v_forged_admin_id, 'forged_admin@attacker.local', '{"role": "admin", "full_name": "Forged Admin"}'::jsonb);

  SELECT role, is_active INTO v_role_val, v_active_val
  FROM public.profiles WHERE id = v_forged_admin_id;
  IF v_role_val <> 'reviewer' OR v_active_val <> false THEN
    RAISE EXCEPTION 'REQ 13.1 FAILED: Signup trigger accepted forged role=admin! role=%, is_active=%', v_role_val, v_active_val;
  END IF;

  -- 13.2 Signup with is_active=true in metadata -> role='reviewer', is_active=false
  INSERT INTO auth.users (id, email, raw_user_meta_data)
  VALUES (v_forged_active_id, 'forged_active@attacker.local', '{"is_active": true, "full_name": "Forged Active"}'::jsonb);

  SELECT role, is_active INTO v_role_val, v_active_val
  FROM public.profiles WHERE id = v_forged_active_id;
  IF v_role_val <> 'reviewer' OR v_active_val <> false THEN
    RAISE EXCEPTION 'REQ 13.2 FAILED: Signup trigger accepted forged is_active=true! role=%, is_active=%', v_role_val, v_active_val;
  END IF;

  -- 13.3 Signup with extensive plausible privilege fields & empty full_name
  INSERT INTO auth.users (id, email, raw_user_meta_data)
  VALUES (
    v_forged_complex_id,
    'forged_complex@attacker.local',
    '{"role": "editor", "is_active": true, "is_admin": true, "approved": true, "permissions": ["admin", "leads"], "app_metadata": {"role": "admin"}, "full_name": "   "}'::jsonb
  );

  SELECT role, is_active, full_name INTO v_role_val, v_active_val, v_name_val
  FROM public.profiles WHERE id = v_forged_complex_id;
  IF v_role_val <> 'reviewer' OR v_active_val <> false OR v_name_val <> 'forged_complex@attacker.local' THEN
    RAISE EXCEPTION 'REQ 13.3 FAILED: Complex forged signup failed! role=%, is_active=%, full_name=%', v_role_val, v_active_val, v_name_val;
  END IF;

  -- 13.4 Conflict path ON CONFLICT (id) against existing active admin AND deactivated editor
  -- Attach temporary UPDATE trigger invoking public.handle_new_user() to exercise ON CONFLICT (id) SQL path directly
  CREATE TRIGGER trg_test_handle_new_user_conflict
    AFTER UPDATE ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

  -- 13.4a Conflict on active admin with malicious downgrade/deactivation metadata
  UPDATE auth.users
  SET raw_user_meta_data = '{"role": "reviewer", "is_active": false, "full_name": "Admin Conflict Name"}'::jsonb
  WHERE id = v_admin_id;

  SELECT role, is_active, full_name INTO v_role_val, v_active_val, v_name_val
  FROM public.profiles WHERE id = v_admin_id;
  IF v_role_val <> 'admin' OR v_active_val <> true OR v_name_val <> 'Admin Conflict Name' THEN
    DROP TRIGGER IF EXISTS trg_test_handle_new_user_conflict ON auth.users;
    RAISE EXCEPTION 'REQ 13.4a FAILED: Conflict altered existing admin role or activation! role=%, is_active=%', v_role_val, v_active_val;
  END IF;

  -- 13.4b Conflict on deactivated editor with malicious escalation/activation metadata
  UPDATE auth.users
  SET raw_user_meta_data = '{"role": "admin", "is_active": true, "full_name": "Deactivated Conflict Name"}'::jsonb
  WHERE id = v_deactivated_editor_id;

  DROP TRIGGER IF EXISTS trg_test_handle_new_user_conflict ON auth.users;

  SELECT role, is_active INTO v_role_val, v_active_val
  FROM public.profiles WHERE id = v_deactivated_editor_id;
  IF v_role_val <> 'editor' OR v_active_val <> false THEN
    RAISE EXCEPTION 'REQ 13.4b FAILED: Conflict elevated or activated deactivated editor! role=%, is_active=%', v_role_val, v_active_val;
  END IF;


  -- ============================================================
  -- REQUIREMENT 14: INACTIVE / UNPROVISIONED USERS CANNOT ACCESS PROTECTED RECORDS
  -- ============================================================
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_inactive_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  SELECT count(*) INTO v_count FROM public.items WHERE id = v_item_id;
  IF v_count > 0 THEN RAISE EXCEPTION 'REQ 14 FAILED: Inactive user was able to SELECT items!'; END IF;

  SELECT count(*) INTO v_count FROM public.leads WHERE id = v_lead_id;
  IF v_count > 0 THEN RAISE EXCEPTION 'REQ 14 FAILED: Inactive user was able to SELECT leads!'; END IF;

  SELECT count(*) INTO v_count FROM public.item_comments WHERE id = v_item_comment_id;
  IF v_count > 0 THEN RAISE EXCEPTION 'REQ 14 FAILED: Inactive user was able to SELECT item comments!'; END IF;

  PERFORM set_config('request.jwt.claim.sub', v_unprovisioned_id::text, true);
  SELECT count(*) INTO v_count FROM public.items WHERE id = v_item_id;
  IF v_count > 0 THEN RAISE EXCEPTION 'REQ 14 FAILED: Unprovisioned user was able to SELECT items!'; END IF;


  -- ============================================================
  -- REQUIREMENT 15: REVIEWERS CANNOT ACCESS LEADS
  -- ============================================================
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_reviewer_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  SELECT count(*) INTO v_count FROM public.items WHERE id = v_item_id;
  IF v_count = 0 THEN RAISE EXCEPTION 'REQ 15 FAILED: Reviewer was blocked from reading items!'; END IF;

  SELECT count(*) INTO v_count FROM public.leads WHERE id = v_lead_id;
  IF v_count > 0 THEN RAISE EXCEPTION 'REQ 15 FAILED: Reviewer was able to read leads!'; END IF;

  SELECT count(*) INTO v_count FROM public.item_comments WHERE id = v_lead_comment_id;
  IF v_count > 0 THEN RAISE EXCEPTION 'REQ 15 FAILED: Reviewer was able to read lead comments!'; END IF;

  v_test_failed := false;
  BEGIN
    INSERT INTO public.comment_mentions (comment_id, mentioned_id)
    VALUES (v_lead_comment_id, v_reviewer_id);
    v_test_failed := true;
    v_failure_reason := 'REQ 15 FAILED: Reviewer was mentioned on a lead comment!';
  EXCEPTION 
    WHEN insufficient_privilege OR check_violation THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'REQ 15 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;


  -- ============================================================
  -- REQUIREMENT 16: ANONYMOUS USERS CANNOT ACCESS PROTECTED DATA OR MODIFY PROFILES
  -- ============================================================
  PERFORM set_config('role', 'anon', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'anon', true);

  SELECT count(*) INTO v_count FROM public.items;
  IF v_count > 0 THEN RAISE EXCEPTION 'REQ 16 FAILED: Anonymous user was able to query items!'; END IF;

  v_test_failed := false;
  BEGIN
    SELECT count(*) INTO v_count FROM public.item_comments;
    IF v_count > 0 THEN
      v_test_failed := true;
      v_failure_reason := 'REQ 16 FAILED: Anonymous user was able to query item comments!';
    END IF;
  EXCEPTION 
    WHEN insufficient_privilege THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'REQ 16 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;

  v_test_failed := false;
  BEGIN
    UPDATE public.profiles SET role = 'admin', is_active = true WHERE id = v_target_user_id;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count > 0 THEN
      v_test_failed := true;
      v_failure_reason := 'REQ 16 FAILED: Anonymous user was able to modify profile row!';
    END IF;
  EXCEPTION 
    WHEN insufficient_privilege OR raise_exception THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'REQ 16 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;

  PERFORM set_config('role', 'none', true);
  SELECT role, is_active INTO v_role_val, v_active_val FROM public.profiles WHERE id = v_target_user_id;
  IF v_role_val <> 'reviewer' OR v_active_val <> false THEN
    RAISE EXCEPTION 'REQ 16 FAILED: Anonymous attempt mutated target profile DB state!';
  END IF;


  -- ============================================================
  -- REQUIREMENT 17: GENUINE SERVICE ROLE OPERATIONS WORK AS INTENDED
  -- ============================================================
  PERFORM set_config('role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  UPDATE public.profiles SET role = 'editor', is_active = true WHERE id = v_target_user_id;
  PERFORM set_config('role', 'none', true);
  SELECT role, is_active INTO v_role_val, v_active_val FROM public.profiles WHERE id = v_target_user_id;
  IF v_role_val <> 'editor' OR v_active_val <> true THEN
    RAISE EXCEPTION 'REQ 17 FAILED: Service-role update of protected fields did not persist!';
  END IF;

  -- Restore target user via service_role
  PERFORM set_config('role', 'service_role', true);
  UPDATE public.profiles SET role = 'reviewer', is_active = false WHERE id = v_target_user_id;


  -- ============================================================
  -- REQUIREMENT 18: COLLABORATION & NOTIFICATION BEHAVIOR FUNCTIONAL
  -- ============================================================
  PERFORM set_config('role', 'none', true);

  UPDATE public.leads 
  SET follow_up = CURRENT_DATE + interval '5 days'
  WHERE id = v_lead_id;

  SELECT id INTO v_change_event_id
  FROM public.change_events
  WHERE entity_id = v_lead_id AND change_type = 'lead_rescheduled'
  ORDER BY created_at DESC LIMIT 1;

  IF v_change_event_id IS NULL THEN
    RAISE EXCEPTION 'REQ 18 FAILED: Lead reschedule did not generate change event!';
  END IF;

  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_avani_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  INSERT INTO public.change_acknowledgements (change_event_id, user_id)
  VALUES (v_change_event_id, v_avani_id)
  RETURNING id INTO v_ack_id;

  IF v_ack_id IS NULL THEN
    RAISE EXCEPTION 'REQ 18 FAILED: Avani was unable to acknowledge change event!';
  END IF;

  PERFORM set_config('role', 'none', true);
  UPDATE public.leads 
  SET status = 'On hold', hold_reason = 'Client awaiting budget approval', resume_date = CURRENT_DATE + interval '10 days'
  WHERE id = v_lead_id;

  SELECT id INTO v_notif_id 
  FROM public.notifications 
  WHERE entity_id = v_lead_id AND user_id = v_avani_id
  ORDER BY created_at DESC LIMIT 1;

  IF v_notif_id IS NULL THEN
    RAISE EXCEPTION 'REQ 18 FAILED: Lead status transition to On hold did not generate notification!';
  END IF;

  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_avani_id::text, true);
  UPDATE public.notifications 
  SET read = true, read_at = '2000-01-01 00:00:00+00'::timestamptz 
  WHERE id = v_notif_id;

  SELECT read_at INTO v_read_at_val FROM public.notifications WHERE id = v_notif_id;
  IF v_read_at_val = '2000-01-01 00:00:00+00'::timestamptz THEN
    RAISE EXCEPTION 'REQ 18 FAILED: Client was able to spoof arbitrary read_at timestamp!';
  END IF;


  -- ============================================================
  -- 19. ADVERSARIAL PRIVILEGE-BYPASS ATTEMPTS & DBA PROTECTED-COLUMN TESTS
  -- ============================================================

  -- 19.1 Forged request.jwt.claim.role = 'service_role' while authenticated (role change)
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_avani_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  v_test_failed := false;
  BEGIN
    UPDATE public.profiles SET role = 'admin' WHERE id = v_avani_id;
    v_test_failed := true;
    v_failure_reason := 'ADV 19.1 FAILED: Authenticated user bypassed trigger by setting request.jwt.claim.role = service_role!';
  EXCEPTION 
    WHEN raise_exception OR insufficient_privilege THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'ADV 19.1 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;

  -- 19.2 Forged request.jwt.claims JSON with role=service_role while authenticated (both role & is_active!)
  PERFORM set_config('request.jwt.claims', '{"role": "service_role", "sub": "' || v_avani_id::text || '"}'::text, true);

  v_test_failed := false;
  BEGIN
    UPDATE public.profiles SET role = 'admin', is_active = false WHERE id = v_avani_id;
    v_test_failed := true;
    v_failure_reason := 'ADV 19.2 FAILED: Authenticated user bypassed trigger by forging request.jwt.claims JSON!';
  EXCEPTION 
    WHEN raise_exception OR insufficient_privilege THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'ADV 19.2 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;

  -- 19.3 Cross-user role & activation modification with forged service_role claim
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role": "service_role", "sub": "' || v_avani_id::text || '"}'::text, true);

  v_test_failed := false;
  BEGIN
    UPDATE public.profiles SET role = 'admin', is_active = true WHERE id = v_target_user_id;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count > 0 THEN
      v_test_failed := true;
      v_failure_reason := 'ADV 19.3 FAILED: Authenticated user modified another user role using forged service_role claim!';
    END IF;
  EXCEPTION 
    WHEN raise_exception OR insufficient_privilege THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'ADV 19.3 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;

  -- 19.4 Inactive user forges service_role claim to self-activate
  PERFORM set_config('request.jwt.claim.sub', v_inactive_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  v_test_failed := false;
  BEGIN
    UPDATE public.profiles SET is_active = true WHERE id = v_inactive_id;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count > 0 THEN
      v_test_failed := true;
      v_failure_reason := 'ADV 19.4 FAILED: Inactive user self-activated by forging service_role claim!';
    END IF;
  EXCEPTION 
    WHEN raise_exception OR insufficient_privilege THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'ADV 19.4 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;

  -- 19.5 Authenticated caller clears UID to mimic DBA while running under authenticated role
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  v_test_failed := false;
  BEGIN
    UPDATE public.profiles SET role = 'admin' WHERE id = v_target_user_id;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count > 0 THEN
      v_test_failed := true;
      v_failure_reason := 'ADV 19.5 FAILED: Client modified profile by clearing UID while running under authenticated role!';
    END IF;
  EXCEPTION 
    WHEN raise_exception OR insufficient_privilege THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'ADV 19.5 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;

  -- Verify resulting DB states after all adversarial attempts
  PERFORM set_config('role', 'none', true);
  SELECT role, is_active INTO v_role_val, v_active_val FROM public.profiles WHERE id = v_avani_id;
  IF v_role_val <> 'editor' OR v_active_val <> true THEN
    RAISE EXCEPTION 'ADV 19.1/19.2 FAILED: Avani DB state altered! role=%, is_active=%', v_role_val, v_active_val;
  END IF;
  SELECT role, is_active INTO v_role_val, v_active_val FROM public.profiles WHERE id = v_target_user_id;
  IF v_role_val <> 'reviewer' OR v_active_val <> false THEN
    RAISE EXCEPTION 'ADV 19.3/19.5 FAILED: Target DB state altered! role=%, is_active=%', v_role_val, v_active_val;
  END IF;
  SELECT is_active INTO v_active_val FROM public.profiles WHERE id = v_inactive_id;
  IF v_active_val <> false THEN
    RAISE EXCEPTION 'ADV 19.4 FAILED: Inactive user activated!';
  END IF;

  -- 19.6 Direct DBA / database owner session modifying PROTECTED fields (role AND is_active!)
  PERFORM set_config('role', 'none', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  UPDATE public.profiles SET role = 'editor', is_active = true WHERE id = v_target_user_id;
  SELECT role, is_active INTO v_role_val, v_active_val FROM public.profiles WHERE id = v_target_user_id;
  IF v_role_val <> 'editor' OR v_active_val <> true THEN
    RAISE EXCEPTION 'ADV 19.6 FAILED: Direct DBA session failed to update protected role/is_active! role=%, is_active=%', v_role_val, v_active_val;
  END IF;

  -- Restore target user back via DBA
  UPDATE public.profiles SET role = 'reviewer', is_active = false WHERE id = v_target_user_id;
  SELECT role, is_active INTO v_role_val, v_active_val FROM public.profiles WHERE id = v_target_user_id;
  IF v_role_val <> 'reviewer' OR v_active_val <> false THEN
    RAISE EXCEPTION 'ADV 19.6 FAILED: Direct DBA session failed to restore protected role/is_active!';
  END IF;


  -- ============================================================
  -- CLEANUP (Session Owner Context)
  -- ============================================================
  PERFORM set_config('role', 'none', true);
  DELETE FROM public.items WHERE id IN (v_item_id, v_other_item_id);
  DELETE FROM public.leads WHERE id = v_lead_id;
  DELETE FROM auth.users WHERE id IN (
    v_admin_id, v_avani_id, v_sanchit_id, v_reviewer_id,
    v_inactive_id, v_unprovisioned_id, v_forged_admin_id,
    v_forged_active_id, v_forged_complex_id, v_deactivated_editor_id, v_target_user_id
  );

  RAISE NOTICE 'SUCCESS: ALL 18 SECURITY SUITE REQUIREMENTS + ADVERSARIAL BYPASS & CONFLICT TESTS PASSED.';
END;
$$;
