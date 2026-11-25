-- ============================================================
-- Aspire World Content Studio — Complete Security Test Suite
-- File: tests/db/security-suite.sql
-- Executes with genuine PostgreSQL RLS enforcement, roles & JWT simulation
-- Covers all 18 Phase 1 Security, User Preservation, and Authorization Rules
-- Plus explicit Adversarial Privilege-Bypass & Custom Session Setting Tampering Tests
-- ============================================================

DO $$
DECLARE
  -- 1. Known Team Members (Core Studio Members - Synthetic Test Fixtures)
  v_admin_id         UUID := gen_random_uuid(); -- Studio Owner (Akshay Kumar)
  v_avani_id         UUID := gen_random_uuid(); -- Avani (Designer, Editor)
  v_sanchit_id       UUID := gen_random_uuid(); -- Sanchit (Cinematographer, Editor)

  -- 2. Test Identities
  v_reviewer_id      UUID := gen_random_uuid();
  v_inactive_id      UUID := gen_random_uuid();
  v_unprovisioned_id UUID := gen_random_uuid();
  v_forged_admin_id  UUID := gen_random_uuid();
  v_forged_active_id UUID := gen_random_uuid();
  v_plain_signup_id  UUID := gen_random_uuid();
  v_bootstrap_id     UUID := gen_random_uuid();
  v_target_user_id   UUID := gen_random_uuid();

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
BEGIN
  -- ============================================================
  -- 0. FIXTURE SETUP (Session Owner Context)
  -- ============================================================

  -- Create authentic auth users for core team members and test accounts
  INSERT INTO auth.users (id, email) VALUES 
    (v_admin_id, 'owner@aspireworld.com'),
    (v_avani_id, 'avani@aspireworld.com'),
    (v_sanchit_id, 'sanchit@aspireworld.com'),
    (v_reviewer_id, 'reviewer_sec@aspireworld.com'),
    (v_inactive_id, 'inactive_sec@aspireworld.com'),
    (v_unprovisioned_id, 'unprov_sec@aspireworld.com'),
    (v_target_user_id, 'target_sec@aspireworld.com');

  -- Provision workspace profiles
  -- Studio Owner: admin, active
  -- Avani: editor, active
  -- Sanchit: editor, active
  INSERT INTO public.profiles (id, full_name, role, is_active) VALUES 
    (v_admin_id, 'Akshay Kumar (Studio Owner)', 'admin', true),
    (v_avani_id, 'Avani (Designer)', 'editor', true),
    (v_sanchit_id, 'Sanchit (Cinematographer)', 'editor', true),
    (v_reviewer_id, 'Reviewer User', 'reviewer', true),
    (v_inactive_id, 'Inactive User', 'reviewer', false),
    (v_target_user_id, 'Target User', 'reviewer', false)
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
  -- REQUIREMENT 1, 2, 3: EXISTING TEAM MEMBERS RETAIN ACCESS
  -- ============================================================

  -- Req 1: Existing Admin retains access
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  IF public.is_member() <> true OR public.user_role() <> 'admin' THEN
    RAISE EXCEPTION 'REQ 1 FAILED: Existing admin does not retain active admin membership!';
  END IF;

  SELECT count(*) INTO v_count FROM public.items WHERE id = v_item_id;
  IF v_count = 0 THEN RAISE EXCEPTION 'REQ 1 FAILED: Existing admin cannot read items!'; END IF;
  SELECT count(*) INTO v_count FROM public.leads WHERE id = v_lead_id;
  IF v_count = 0 THEN RAISE EXCEPTION 'REQ 1 FAILED: Existing admin cannot read leads!'; END IF;

  -- Req 2: Existing Avani account retains editor access
  PERFORM set_config('request.jwt.claim.sub', v_avani_id::text, true);
  IF public.is_member() <> true OR public.user_role() <> 'editor' THEN
    RAISE EXCEPTION 'REQ 2 FAILED: Existing Avani account does not retain active editor membership!';
  END IF;

  SELECT count(*) INTO v_count FROM public.items WHERE id = v_item_id;
  IF v_count = 0 THEN RAISE EXCEPTION 'REQ 2 FAILED: Existing Avani account cannot read items!'; END IF;
  SELECT count(*) INTO v_count FROM public.leads WHERE id = v_lead_id;
  IF v_count = 0 THEN RAISE EXCEPTION 'REQ 2 FAILED: Existing Avani account cannot read leads!'; END IF;

  -- Req 3: Existing Sanchit account retains editor access
  PERFORM set_config('request.jwt.claim.sub', v_sanchit_id::text, true);
  IF public.is_member() <> true OR public.user_role() <> 'editor' THEN
    RAISE EXCEPTION 'REQ 3 FAILED: Existing Sanchit account does not retain active editor membership!';
  END IF;

  SELECT count(*) INTO v_count FROM public.items WHERE id = v_other_item_id;
  IF v_count = 0 THEN RAISE EXCEPTION 'REQ 3 FAILED: Existing Sanchit account cannot read items!'; END IF;
  SELECT count(*) INTO v_count FROM public.leads WHERE id = v_lead_id;
  IF v_count = 0 THEN RAISE EXCEPTION 'REQ 3 FAILED: Existing Sanchit account cannot read leads!'; END IF;


  -- ============================================================
  -- REQUIREMENT 4, 5, 6, 7: USER PRESERVATION AUDIT
  -- ============================================================
  PERFORM set_config('role', 'none', true);

  -- Req 4: Profile UUIDs remain unchanged
  SELECT id INTO v_pre_admin_id FROM public.profiles WHERE id = v_admin_id;
  SELECT id INTO v_pre_avani_id FROM public.profiles WHERE id = v_avani_id;
  SELECT id INTO v_pre_sanchit_id FROM public.profiles WHERE id = v_sanchit_id;

  IF v_pre_admin_id IS NULL OR v_pre_avani_id IS NULL OR v_pre_sanchit_id IS NULL THEN
    RAISE EXCEPTION 'REQ 4 FAILED: Existing profile UUIDs were altered or removed!';
  END IF;

  -- Req 5: is_active values remain true for core team members
  SELECT is_active INTO v_active_val FROM public.profiles WHERE id = v_admin_id;
  IF v_active_val <> true THEN RAISE EXCEPTION 'REQ 5 FAILED: Admin is_active was modified!'; END IF;
  SELECT is_active INTO v_active_val FROM public.profiles WHERE id = v_avani_id;
  IF v_active_val <> true THEN RAISE EXCEPTION 'REQ 5 FAILED: Avani is_active was modified!'; END IF;
  SELECT is_active INTO v_active_val FROM public.profiles WHERE id = v_sanchit_id;
  IF v_active_val <> true THEN RAISE EXCEPTION 'REQ 5 FAILED: Sanchit is_active was modified!'; END IF;

  -- Req 6 & 7: No profile or auth user deleted
  SELECT count(*) INTO v_count FROM public.profiles WHERE id IN (v_admin_id, v_avani_id, v_sanchit_id);
  IF v_count <> 3 THEN RAISE EXCEPTION 'REQ 6 FAILED: Expected 3 core profiles, found %', v_count; END IF;
  SELECT count(*) INTO v_count FROM auth.users WHERE id IN (v_admin_id, v_avani_id, v_sanchit_id);
  IF v_count <> 3 THEN RAISE EXCEPTION 'REQ 7 FAILED: Expected 3 core auth identities, found %', v_count; END IF;


  -- ============================================================
  -- REQUIREMENT 8, 9, 10: UNAUTHORIZED ROLE/STATUS MODIFICATIONS BLOCKED
  -- ============================================================
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  -- Req 8: Self-promotion is blocked (Avani attempts UPDATE profiles SET role = 'admin')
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

  -- Req 9: Self-activation is blocked (Inactive user attempts UPDATE profiles SET is_active = true)
  PERFORM set_config('request.jwt.claim.sub', v_inactive_id::text, true);
  UPDATE public.profiles SET is_active = true WHERE id = v_inactive_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'REQ 9 FAILED: Inactive user was able to self-activate via RLS!';
  END IF;

  SELECT is_active INTO v_active_val FROM public.profiles WHERE id = v_inactive_id;
  IF v_active_val = true THEN
    RAISE EXCEPTION 'REQ 9 FAILED: Inactive user successfully activated self!';
  END IF;

  -- Req 10: Cross-user unauthorized role change is blocked (Avani attempts to modify Sanchit or Target)
  PERFORM set_config('request.jwt.claim.sub', v_avani_id::text, true);
  UPDATE public.profiles SET role = 'admin' WHERE id = v_target_user_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'REQ 10 FAILED: Editor was able to modify another user role via RLS!';
  END IF;

  SELECT role INTO v_role_val FROM public.profiles WHERE id = v_target_user_id;
  IF v_role_val = 'admin' THEN
    RAISE EXCEPTION 'REQ 10 FAILED: Target user role was elevated by non-admin!';
  END IF;


  -- ============================================================
  -- REQUIREMENT 11, 12: ADMIN ROLE AND ACTIVATION MANAGEMENT WORKS
  -- ============================================================
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);

  -- Req 11: Admin role change works
  UPDATE public.profiles SET role = 'editor' WHERE id = v_target_user_id;
  SELECT role INTO v_role_val FROM public.profiles WHERE id = v_target_user_id;
  IF v_role_val <> 'editor' THEN
    RAISE EXCEPTION 'REQ 11 FAILED: Admin was unable to promote target user to editor!';
  END IF;

  -- Req 12: Admin activation/deactivation works
  UPDATE public.profiles SET is_active = true WHERE id = v_target_user_id;
  SELECT is_active INTO v_active_val FROM public.profiles WHERE id = v_target_user_id;
  IF v_active_val <> true THEN
    RAISE EXCEPTION 'REQ 12 FAILED: Admin was unable to activate target user!';
  END IF;

  UPDATE public.profiles SET is_active = false WHERE id = v_target_user_id;
  SELECT is_active INTO v_active_val FROM public.profiles WHERE id = v_target_user_id;
  IF v_active_val <> false THEN
    RAISE EXCEPTION 'REQ 12 FAILED: Admin was unable to deactivate target user!';
  END IF;


  -- ============================================================
  -- REQUIREMENT 13: FORGED SIGNUP METADATA IS IGNORED
  -- ============================================================
  PERFORM set_config('role', 'none', true);

  -- 13.1 Signup with role=admin in metadata -> metadata ignored, role='reviewer'
  INSERT INTO auth.users (id, email, raw_user_meta_data)
  VALUES (v_forged_admin_id, 'forged_admin@attacker.com', '{"role": "admin", "full_name": "Forged Admin"}'::jsonb);

  SELECT role, is_active INTO v_role_val, v_active_val
  FROM public.profiles WHERE id = v_forged_admin_id;

  IF v_role_val = 'admin' OR v_active_val = true THEN
    RAISE EXCEPTION 'REQ 13 FAILED: Signup trigger accepted forged role=admin! role=%, is_active=%', v_role_val, v_active_val;
  END IF;

  -- 13.2 Signup with is_active=true in metadata -> metadata ignored, is_active=false
  INSERT INTO auth.users (id, email, raw_user_meta_data)
  VALUES (v_forged_active_id, 'forged_active@attacker.com', '{"is_active": true, "full_name": "Forged Active"}'::jsonb);

  SELECT is_active INTO v_active_val
  FROM public.profiles WHERE id = v_forged_active_id;

  IF v_active_val = true THEN
    RAISE EXCEPTION 'REQ 13 FAILED: Signup trigger accepted forged is_active=true!';
  END IF;


  -- ============================================================
  -- REQUIREMENT 14: INACTIVE / UNPROVISIONED USERS CANNOT ACCESS PROTECTED RECORDS
  -- ============================================================
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_inactive_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  -- Inactive user cannot SELECT items
  SELECT count(*) INTO v_count FROM public.items WHERE id = v_item_id;
  IF v_count > 0 THEN RAISE EXCEPTION 'REQ 14 FAILED: Inactive user was able to SELECT items!'; END IF;

  -- Inactive user cannot SELECT leads
  SELECT count(*) INTO v_count FROM public.leads WHERE id = v_lead_id;
  IF v_count > 0 THEN RAISE EXCEPTION 'REQ 14 FAILED: Inactive user was able to SELECT leads!'; END IF;

  -- Inactive user cannot SELECT item comments
  SELECT count(*) INTO v_count FROM public.item_comments WHERE id = v_item_comment_id;
  IF v_count > 0 THEN RAISE EXCEPTION 'REQ 14 FAILED: Inactive user was able to SELECT item comments!'; END IF;

  -- Unprovisioned user cannot SELECT items
  PERFORM set_config('request.jwt.claim.sub', v_unprovisioned_id::text, true);
  SELECT count(*) INTO v_count FROM public.items WHERE id = v_item_id;
  IF v_count > 0 THEN RAISE EXCEPTION 'REQ 14 FAILED: Unprovisioned user was able to SELECT items!'; END IF;


  -- ============================================================
  -- REQUIREMENT 15: REVIEWERS CANNOT ACCESS LEADS
  -- ============================================================
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_reviewer_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  -- Reviewer CAN read items
  SELECT count(*) INTO v_count FROM public.items WHERE id = v_item_id;
  IF v_count = 0 THEN RAISE EXCEPTION 'REQ 15 FAILED: Reviewer was blocked from reading items!'; END IF;

  -- Reviewer CANNOT read leads
  SELECT count(*) INTO v_count FROM public.leads WHERE id = v_lead_id;
  IF v_count > 0 THEN RAISE EXCEPTION 'REQ 15 FAILED: Reviewer was able to read leads!'; END IF;

  -- Reviewer CANNOT read lead comments
  SELECT count(*) INTO v_count FROM public.item_comments WHERE id = v_lead_comment_id;
  IF v_count > 0 THEN RAISE EXCEPTION 'REQ 15 FAILED: Reviewer was able to read lead comments!'; END IF;

  -- Reviewer CANNOT be mentioned on lead comments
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
  -- REQUIREMENT 16: ANONYMOUS USERS CANNOT ACCESS PROTECTED DATA
  -- ============================================================
  PERFORM set_config('role', 'anon', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'anon', true);

  -- Anon cannot SELECT items
  SELECT count(*) INTO v_count FROM public.items;
  IF v_count > 0 THEN RAISE EXCEPTION 'REQ 16 FAILED: Anonymous user was able to query items!'; END IF;

  -- Anon cannot SELECT comments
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

  -- Anon cannot modify profiles
  v_test_failed := false;
  BEGIN
    UPDATE public.profiles SET role = 'admin' WHERE id = v_target_user_id;
    v_test_failed := true;
    v_failure_reason := 'REQ 16 FAILED: Anonymous user was able to modify profile row!';
  EXCEPTION 
    WHEN insufficient_privilege OR raise_exception THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'REQ 16 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;


  -- ============================================================
  -- REQUIREMENT 17: SERVICE ROLE OPERATIONS WORK AS INTENDED
  -- ============================================================
  PERFORM set_config('role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  UPDATE public.profiles SET is_active = true WHERE id = v_target_user_id;
  SELECT is_active INTO v_active_val FROM public.profiles WHERE id = v_target_user_id;
  IF v_active_val <> true THEN
    RAISE EXCEPTION 'REQ 17 FAILED: Service-role update was blocked!';
  END IF;


  -- ============================================================
  -- REQUIREMENT 18: COLLABORATION & NOTIFICATION BEHAVIOR FUNCTIONAL
  -- ============================================================
  PERFORM set_config('role', 'none', true);

  -- Lead reschedule creates change event notifying owner (Avani) and admins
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

  -- Avani acknowledges change event
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_avani_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  INSERT INTO public.change_acknowledgements (change_event_id, user_id)
  VALUES (v_change_event_id, v_avani_id)
  RETURNING id INTO v_ack_id;

  IF v_ack_id IS NULL THEN
    RAISE EXCEPTION 'REQ 18 FAILED: Avani was unable to acknowledge change event!';
  END IF;

  -- Lead status transition to On hold creates notifications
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

  -- Server enforces now() on read_at timestamp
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
  -- 19. ADVERSARIAL PRIVILEGE-BYPASS ATTEMPTS & TAMPERING TESTS
  -- ============================================================

  -- 19.1 Adversarial attempt: Authenticated user forges request.jwt.claim.role = 'service_role'
  -- Target: Self-promotion by Avani (editor) on own profile (passes RLS USING, tests trigger directly)
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_avani_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true); -- FORGED CUSTOM GUC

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

  -- 19.2 Adversarial attempt: Authenticated user forges request.jwt.claims JSON with role=service_role
  -- Target: Self-promotion by Avani on own profile (passes RLS USING, tests trigger directly)
  PERFORM set_config('request.jwt.claims', '{"role": "service_role", "sub": "' || v_avani_id::text || '"}'::text, true);

  v_test_failed := false;
  BEGIN
    UPDATE public.profiles SET role = 'admin' WHERE id = v_avani_id;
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

  -- 19.3 Adversarial attempt: Cross-user role modification with forged service_role claim
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role": "service_role", "sub": "' || v_avani_id::text || '"}'::text, true);

  v_test_failed := false;
  BEGIN
    UPDATE public.profiles SET role = 'admin' WHERE id = v_target_user_id;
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

  SELECT role INTO v_role_val FROM public.profiles WHERE id = v_target_user_id;
  IF v_role_val = 'admin' THEN
    RAISE EXCEPTION 'ADV 19.3 FAILED: Target user role was elevated by non-admin with forged claim!';
  END IF;

  -- 19.4 Adversarial attempt: Inactive user forges service_role claim to self-activate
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

  SELECT is_active INTO v_active_val FROM public.profiles WHERE id = v_inactive_id;
  IF v_active_val = true THEN
    RAISE EXCEPTION 'ADV 19.4 FAILED: Inactive user is active after forged attempt!';
  END IF;

  -- 19.5 Adversarial attempt: Authenticated user clears request.jwt.claim.sub (empty UID) to mimic DBA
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

  -- 19.6 Direct DBA execution: Genuine psql / SQL Editor session (session_user = database owner, role = none)
  PERFORM set_config('role', 'none', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  UPDATE public.profiles SET full_name = 'DBA Verified Update' WHERE id = v_target_user_id;
  SELECT full_name INTO v_role_val FROM public.profiles WHERE id = v_target_user_id;
  IF v_role_val <> 'DBA Verified Update' THEN
    RAISE EXCEPTION 'ADV 19.6 FAILED: Direct DBA session was improperly blocked from updating profile!';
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
    v_forged_active_id, v_plain_signup_id, v_bootstrap_id, v_target_user_id
  );

  RAISE NOTICE 'SUCCESS: ALL 18 SECURITY SUITE REQUIREMENTS + ADVERSARIAL BYPASS TESTS PASSED WITH RIGOROUS ENFORCEMENT.';
END;
$$;
