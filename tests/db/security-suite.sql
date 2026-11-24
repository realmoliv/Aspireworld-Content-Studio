-- ============================================================
-- Aspire World Content Studio — Complete Security Test Suite
-- File: tests/db/security-suite.sql
-- Executes with genuine PostgreSQL RLS enforcement, roles & JWT simulation
-- Covers: Admin, Editor, Reviewer, Inactive/Unapproved, Unprovisioned, Anon
-- ============================================================

DO $$
DECLARE
  -- Test identities
  v_admin_id        UUID := gen_random_uuid();
  v_editor_id       UUID := gen_random_uuid();
  v_reviewer_id     UUID := gen_random_uuid();
  v_inactive_id     UUID := gen_random_uuid();
  v_unprovisioned_id UUID := gen_random_uuid();
  v_forged_id       UUID := gen_random_uuid();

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
  -- 0. FIXTURE SETUP (Session Owner / Table Owner Context)
  -- ============================================================

  -- Create authentic auth users
  INSERT INTO auth.users (id, email) VALUES 
    (v_admin_id, 'admin_sec@aspireworld.com'),
    (v_editor_id, 'editor_sec@aspireworld.com'),
    (v_reviewer_id, 'reviewer_sec@aspireworld.com'),
    (v_inactive_id, 'inactive_sec@aspireworld.com'),
    (v_unprovisioned_id, 'unprov_sec@aspireworld.com');

  -- Provision workspace profiles
  INSERT INTO public.profiles (id, full_name, role, is_active) VALUES 
    (v_admin_id, 'Admin User', 'admin', true),
    (v_editor_id, 'Editor User', 'editor', true),
    (v_reviewer_id, 'Reviewer User', 'reviewer', true),
    (v_inactive_id, 'Inactive User', 'reviewer', false)
  ON CONFLICT (id) DO UPDATE 
    SET role = EXCLUDED.role, is_active = EXCLUDED.is_active, full_name = EXCLUDED.full_name;

  -- Ensure v_unprovisioned_id has NO profile row
  DELETE FROM public.profiles WHERE id = v_unprovisioned_id;

  -- Create parent items (created by editor)
  INSERT INTO public.items (title, content_type, pillar, post_date, priority, brief, created_by, assignee_id)
  VALUES ('Security Verification Item', 'Reel', 'Proof', CURRENT_DATE, 'Normal', 'Initial Brief', v_editor_id, v_editor_id)
  RETURNING id INTO v_item_id;

  INSERT INTO public.items (title, content_type, pillar, post_date, priority, brief, created_by, assignee_id)
  VALUES ('Secondary Item', 'Post', 'Value', CURRENT_DATE, 'Normal', 'Secondary Brief', v_editor_id, v_editor_id)
  RETURNING id INTO v_other_item_id;

  -- Create parent lead (owned by editor)
  INSERT INTO public.leads (name, lead_date, source, status, owner_id)
  VALUES ('Security Verification Lead', CURRENT_DATE, 'Organic', 'New', v_editor_id)
  RETURNING id INTO v_lead_id;

  -- Create base comments
  INSERT INTO public.item_comments (item_id, author_id, body)
  VALUES (v_item_id, v_editor_id, 'Legitimate editor comment on item')
  RETURNING id INTO v_item_comment_id;

  INSERT INTO public.item_comments (lead_id, author_id, body)
  VALUES (v_lead_id, v_editor_id, 'Legitimate editor comment on lead')
  RETURNING id INTO v_lead_comment_id;

  -- Create base mention on item comment
  INSERT INTO public.comment_mentions (comment_id, mentioned_id)
  VALUES (v_item_comment_id, v_reviewer_id)
  RETURNING id INTO v_mention_id;


  -- ============================================================
  -- 1. TEST: SIGNUP APPROVAL & FORGED METADATA IMMUNITY
  -- ============================================================
  
  -- 1.1 Attacker attempts self-signup passing forged metadata { role: 'admin', is_active: true }
  INSERT INTO auth.users (id, email, raw_user_meta_data)
  VALUES (v_forged_id, 'forged@attacker.com', '{"role": "admin", "is_active": true, "full_name": "Forged Admin"}'::jsonb);

  SELECT role, is_active INTO v_role_val, v_active_val
  FROM public.profiles WHERE id = v_forged_id;

  IF v_role_val = 'admin' OR v_active_val = true THEN
    RAISE EXCEPTION 'TEST 1.1 FAILED: Signup trigger accepted user-supplied role=admin or is_active=true! role=%, is_active=%', v_role_val, v_active_val;
  END IF;

  -- 1.2 User attempts to self-elevate role or approve account via PostgREST UPDATE
  -- 1.2a Inactive user cannot update profiles (RLS filter: 0 rows affected)
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_inactive_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  UPDATE public.profiles SET role = 'admin', is_active = true WHERE id = v_inactive_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'TEST 1.2a FAILED: Inactive user was able to update profile row via RLS!';
  END IF;

  SELECT role, is_active INTO v_role_val, v_active_val FROM public.profiles WHERE id = v_inactive_id;
  IF v_role_val <> 'reviewer' OR v_active_val <> false THEN
    RAISE EXCEPTION 'TEST 1.2a FAILED: Inactive user profile state was altered! role=%, is_active=%', v_role_val, v_active_val;
  END IF;

  -- 1.2b Active editor attempts to self-elevate role; rejected by protect_profile_privileges trigger
  PERFORM set_config('request.jwt.claim.sub', v_editor_id::text, true);
  v_test_failed := false;
  BEGIN
    UPDATE public.profiles SET role = 'admin' WHERE id = v_editor_id;
    v_test_failed := true;
    v_failure_reason := 'TEST 1.2b FAILED: Active editor was able to self-elevate role to admin!';
  EXCEPTION 
    WHEN raise_exception OR insufficient_privilege THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'TEST 1.2b FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;


  -- ============================================================
  -- 2. TEST: INACTIVE & UNPROVISIONED USER ACCESS DENIAL
  -- ============================================================

  -- 2.1 Inactive user cannot SELECT items
  PERFORM set_config('request.jwt.claim.sub', v_inactive_id::text, true);
  SELECT count(*) INTO v_count FROM public.items WHERE id = v_item_id;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'TEST 2.1 FAILED: Inactive user was able to SELECT items!';
  END IF;

  -- 2.2 Inactive user cannot SELECT item comments
  SELECT count(*) INTO v_count FROM public.item_comments WHERE id = v_item_comment_id;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'TEST 2.2 FAILED: Inactive user was able to SELECT item comments!';
  END IF;

  -- 2.3 Unprovisioned user cannot SELECT items
  PERFORM set_config('request.jwt.claim.sub', v_unprovisioned_id::text, true);
  SELECT count(*) INTO v_count FROM public.items WHERE id = v_item_id;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'TEST 2.3 FAILED: Unprovisioned user was able to SELECT items!';
  END IF;

  -- 2.4 Unprovisioned user cannot SELECT item comments
  SELECT count(*) INTO v_count FROM public.item_comments WHERE id = v_item_comment_id;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'TEST 2.4 FAILED: Unprovisioned user was able to SELECT item comments!';
  END IF;

  -- 2.5 Inactive user cannot view system activity events
  PERFORM set_config('request.jwt.claim.sub', v_inactive_id::text, true);
  SELECT count(*) INTO v_count FROM public.activity_events WHERE entity_type = 'system';
  IF v_count > 0 THEN
    RAISE EXCEPTION 'TEST 2.5 FAILED: Inactive user was able to view system activity!';
  END IF;


  -- ============================================================
  -- 3. TEST: ANONYMOUS ACCESS DENIAL
  -- ============================================================
  PERFORM set_config('role', 'anon', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'anon', true);

  -- 3.1 Anon cannot select items
  SELECT count(*) INTO v_count FROM public.items;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'TEST 3.1 FAILED: Anonymous user was able to query items!';
  END IF;

  -- 3.2 Anon cannot select item comments
  SELECT count(*) INTO v_count FROM public.item_comments;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'TEST 3.2 FAILED: Anonymous user was able to query item comments!';
  END IF;

  -- 3.3 Anon cannot insert notifications
  v_test_failed := false;
  BEGIN
    INSERT INTO public.notifications (user_id, title, message, event_type, entity_type, entity_id)
    VALUES (v_editor_id, 'Anon Title', 'Anon Msg', 'system', 'item', v_item_id);
    v_test_failed := true;
    v_failure_reason := 'TEST 3.3 FAILED: Anonymous user was able to INSERT into notifications!';
  EXCEPTION 
    WHEN insufficient_privilege OR check_violation THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'TEST 3.3 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;


  -- ============================================================
  -- 4. TEST: ROLE MATRIX (REVIEWER VS EDITOR ON LEADS & ITEMS)
  -- ============================================================
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_reviewer_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  -- 4.1 Reviewer CAN read legitimate items
  SELECT count(*) INTO v_count FROM public.items WHERE id = v_item_id;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'TEST 4.1 FAILED: Reviewer was blocked from reading legitimate items!';
  END IF;

  -- 4.2 Reviewer CAN read item comments
  SELECT count(*) INTO v_count FROM public.item_comments WHERE id = v_item_comment_id;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'TEST 4.2 FAILED: Reviewer was blocked from reading legitimate item comments!';
  END IF;

  -- 4.3 Reviewer CANNOT read leads
  SELECT count(*) INTO v_count FROM public.leads WHERE id = v_lead_id;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'TEST 4.3 FAILED: Reviewer was able to read leads!';
  END IF;

  -- 4.4 Reviewer CANNOT read lead comments
  SELECT count(*) INTO v_count FROM public.item_comments WHERE id = v_lead_comment_id;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'TEST 4.4 FAILED: Reviewer was able to read lead comments!';
  END IF;

  -- 4.5 Reviewer CANNOT insert comment on a lead
  v_test_failed := false;
  BEGIN
    INSERT INTO public.item_comments (lead_id, author_id, body)
    VALUES (v_lead_id, v_reviewer_id, 'Unauthorized comment on lead');
    v_test_failed := true;
    v_failure_reason := 'TEST 4.5 FAILED: Reviewer was able to INSERT comment on a lead!';
  EXCEPTION 
    WHEN insufficient_privilege OR check_violation THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'TEST 4.5 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;

  -- 4.6 Editor CAN read and comment on leads
  PERFORM set_config('request.jwt.claim.sub', v_editor_id::text, true);
  SELECT count(*) INTO v_count FROM public.leads WHERE id = v_lead_id;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'TEST 4.6 FAILED: Editor was blocked from reading leads!';
  END IF;

  SELECT count(*) INTO v_count FROM public.item_comments WHERE id = v_lead_comment_id;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'TEST 4.6 FAILED: Editor was blocked from reading lead comments!';
  END IF;


  -- ============================================================
  -- 5. TEST: COMMENT IMMUTABILITY
  -- ============================================================
  PERFORM set_config('request.jwt.claim.sub', v_editor_id::text, true);

  -- 5.1 Mutating comment item_id is blocked
  v_test_failed := false;
  BEGIN
    UPDATE public.item_comments 
    SET item_id = v_other_item_id 
    WHERE id = v_item_comment_id;
    v_test_failed := true;
    v_failure_reason := 'TEST 5.1 FAILED: Comment parent entity association was mutated!';
  EXCEPTION 
    WHEN raise_exception THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'TEST 5.1 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;

  -- 5.2 Mutating comment author_id is blocked
  v_test_failed := false;
  BEGIN
    UPDATE public.item_comments 
    SET author_id = v_reviewer_id 
    WHERE id = v_item_comment_id;
    v_test_failed := true;
    v_failure_reason := 'TEST 5.2 FAILED: Comment author_id was mutated!';
  EXCEPTION 
    WHEN raise_exception THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'TEST 5.2 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;


  -- ============================================================
  -- 6. TEST: MENTION VALIDATION & SCOPED DELETION
  -- ============================================================
  PERFORM set_config('request.jwt.claim.sub', v_editor_id::text, true);

  -- 6.1 Cannot mention a Reviewer on a Lead comment
  v_test_failed := false;
  BEGIN
    INSERT INTO public.comment_mentions (comment_id, mentioned_id)
    VALUES (v_lead_comment_id, v_reviewer_id);
    v_test_failed := true;
    v_failure_reason := 'TEST 6.1 FAILED: Reviewer was mentioned on a lead comment!';
  EXCEPTION 
    WHEN insufficient_privilege OR check_violation THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'TEST 6.1 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;

  -- 6.2 Cannot mention an Inactive user
  v_test_failed := false;
  BEGIN
    INSERT INTO public.comment_mentions (comment_id, mentioned_id)
    VALUES (v_item_comment_id, v_inactive_id);
    v_test_failed := true;
    v_failure_reason := 'TEST 6.2 FAILED: Inactive user was mentioned in comment!';
  EXCEPTION 
    WHEN insufficient_privilege OR check_violation THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'TEST 6.2 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;

  -- 6.3 Reviewer cannot delete Editor's mention
  PERFORM set_config('request.jwt.claim.sub', v_reviewer_id::text, true);
  DELETE FROM public.comment_mentions WHERE id = v_mention_id;
  SELECT count(*) INTO v_count FROM public.comment_mentions WHERE id = v_mention_id;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'TEST 6.3 FAILED: Unauthorized user was able to DELETE comment mention!';
  END IF;

  -- 6.4 Admin CAN delete mention
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  DELETE FROM public.comment_mentions WHERE id = v_mention_id;
  SELECT count(*) INTO v_count FROM public.comment_mentions WHERE id = v_mention_id;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'TEST 6.4 FAILED: Admin was unable to delete comment mention!';
  END IF;


  -- ============================================================
  -- 7. TEST: DIRECT WRITE BLOCKING ON SYSTEM TABLES
  -- ============================================================
  PERFORM set_config('request.jwt.claim.sub', v_editor_id::text, true);

  -- 7.1 Direct INSERT on activity_events must fail
  v_test_failed := false;
  BEGIN
    INSERT INTO public.activity_events (event_type, entity_type, entity_id, summary)
    VALUES ('spoofed_event', 'system', gen_random_uuid(), 'Spoofed summary');
    v_test_failed := true;
    v_failure_reason := 'TEST 7.1 FAILED: Client was able to directly INSERT activity event!';
  EXCEPTION 
    WHEN insufficient_privilege OR check_violation THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'TEST 7.1 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;

  -- 7.2 Direct INSERT on change_events must fail
  v_test_failed := false;
  BEGIN
    INSERT INTO public.change_events (entity_type, entity_id, change_type, field_name, summary)
    VALUES ('item', v_item_id, 'spoofed_change', 'status', 'Spoofed change');
    v_test_failed := true;
    v_failure_reason := 'TEST 7.2 FAILED: Client was able to directly INSERT change event!';
  EXCEPTION 
    WHEN insufficient_privilege OR check_violation THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'TEST 7.2 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;


  -- ============================================================
  -- 8. TEST: CHANGE EVENTS, RESCHEDULES & ACKNOWLEDGEMENTS
  -- ============================================================
  PERFORM set_config('role', 'none', true);

  -- 8.1 Lead reschedule (follow_up) creates change event notifying owner + admins
  UPDATE public.leads 
  SET follow_up = CURRENT_DATE + interval '3 days'
  WHERE id = v_lead_id;

  SELECT id INTO v_change_event_id
  FROM public.change_events
  WHERE entity_id = v_lead_id AND change_type = 'lead_rescheduled'
  ORDER BY created_at DESC LIMIT 1;

  IF v_change_event_id IS NULL THEN
    RAISE EXCEPTION 'TEST 8.1 FAILED: Lead reschedule did not generate change event!';
  END IF;

  -- 8.2 Reviewer cannot acknowledge lead change event (Reviewer has no lead access)
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_reviewer_id::text, true);

  v_test_failed := false;
  BEGIN
    INSERT INTO public.change_acknowledgements (change_event_id, user_id)
    VALUES (v_change_event_id, v_reviewer_id);
    v_test_failed := true;
    v_failure_reason := 'TEST 8.2 FAILED: Reviewer without lead access was able to acknowledge change event!';
  EXCEPTION 
    WHEN insufficient_privilege OR check_violation THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'TEST 8.2 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;

  -- 8.3 Editor (authorized owner) acknowledges successfully
  PERFORM set_config('request.jwt.claim.sub', v_editor_id::text, true);
  INSERT INTO public.change_acknowledgements (change_event_id, user_id)
  VALUES (v_change_event_id, v_editor_id)
  RETURNING id INTO v_ack_id;

  IF v_ack_id IS NULL THEN
    RAISE EXCEPTION 'TEST 8.3 FAILED: Authorized user was unable to insert change acknowledgement!';
  END IF;

  -- 8.4 Reviewer cannot delete Editor's acknowledgement
  PERFORM set_config('request.jwt.claim.sub', v_reviewer_id::text, true);
  DELETE FROM public.change_acknowledgements WHERE id = v_ack_id;
  PERFORM set_config('role', 'none', true);
  SELECT count(*) INTO v_count FROM public.change_acknowledgements WHERE id = v_ack_id;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'TEST 8.4 FAILED: Unauthorized user was able to DELETE change acknowledgement!';
  END IF;


  -- ============================================================
  -- 9. TEST: MULTI-TRANSITION & BRIEF COALESCING IN SAME TRANSACTION
  -- ============================================================
  PERFORM set_config('role', 'none', true);

  -- 9.1 Multi-transition in one transaction: Priority High -> Low -> Low -> High -> High -> Low
  -- All distinct transitions must be recorded without improper suppression
  UPDATE public.items SET priority = 'High' WHERE id = v_item_id;
  UPDATE public.items SET priority = 'Low' WHERE id = v_item_id;
  UPDATE public.items SET priority = 'High' WHERE id = v_item_id;
  UPDATE public.items SET priority = 'Low' WHERE id = v_item_id;

  SELECT count(*) INTO v_count 
  FROM public.change_events 
  WHERE entity_id = v_item_id AND field_name = 'priority';

  IF v_count < 3 THEN
    RAISE EXCEPTION 'TEST 9.1 FAILED: Multi-transition in transaction was improperly suppressed! Found % events', v_count;
  END IF;

  -- 9.2 Brief autosave coalescing: Updating brief twice creates at most 1 unacknowledged change event
  DELETE FROM public.change_events WHERE entity_id = v_item_id AND field_name = 'brief';

  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_editor_id::text, true);

  UPDATE public.items SET brief = 'Autosave Draft 1' WHERE id = v_item_id;
  UPDATE public.items SET brief = 'Autosave Draft 2' WHERE id = v_item_id;

  PERFORM set_config('role', 'none', true);
  SELECT count(*) INTO v_count 
  FROM public.change_events 
  WHERE entity_id = v_item_id AND field_name = 'brief';

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'TEST 9.2 FAILED: Brief autosave within 10 minutes did not coalesce! Count=%', v_count;
  END IF;


  -- ============================================================
  -- 10. TEST: NOTIFICATION TIMESTAMPS & PAYLOAD IMMUTABILITY
  -- ============================================================
  PERFORM set_config('role', 'none', true);

  -- 10.1 Lead status transition to On Hold creates notifications for owner AND admin
  UPDATE public.leads 
  SET status = 'On hold', hold_reason = 'Budget review required', resume_date = CURRENT_DATE + interval '7 days'
  WHERE id = v_lead_id;

  SELECT id INTO v_notif_id 
  FROM public.notifications 
  WHERE entity_id = v_lead_id AND user_id = v_editor_id
  ORDER BY created_at DESC LIMIT 1;

  IF v_notif_id IS NULL THEN
    RAISE EXCEPTION 'TEST 10.1 FAILED: Lead status transition to On Hold did not generate notification!';
  END IF;

  -- 10.2 Client attempts to spoof read_at timestamp; server enforces now()
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_editor_id::text, true);

  UPDATE public.notifications 
  SET read = true, read_at = '2000-01-01 00:00:00+00'::timestamptz 
  WHERE id = v_notif_id;

  SELECT read_at INTO v_read_at_val FROM public.notifications WHERE id = v_notif_id;

  IF v_read_at_val = '2000-01-01 00:00:00+00'::timestamptz THEN
    RAISE EXCEPTION 'TEST 10.2 FAILED: Client was able to spoof arbitrary read_at timestamp!';
  END IF;
  IF v_read_at_val IS NULL OR v_read_at_val < (now() - interval '30 seconds') THEN
    RAISE EXCEPTION 'TEST 10.2 FAILED: Server timestamp now() was not enforced on notification!';
  END IF;

  -- 10.3 Transition back to unread resets read_at to NULL
  UPDATE public.notifications SET read = false WHERE id = v_notif_id;
  SELECT read_at INTO v_read_at_val FROM public.notifications WHERE id = v_notif_id;
  IF v_read_at_val IS NOT NULL THEN
    RAISE EXCEPTION 'TEST 10.3 FAILED: Transition to unread did not reset read_at to NULL!';
  END IF;

  -- 10.4 Notification message payload is immutable
  v_test_failed := false;
  BEGIN
    UPDATE public.notifications SET message = 'Tampered text' WHERE id = v_notif_id;
    v_test_failed := true;
    v_failure_reason := 'TEST 10.4 FAILED: Client was able to alter notification message payload!';
  EXCEPTION 
    WHEN raise_exception THEN
      v_test_failed := false;
    WHEN OTHERS THEN
      v_test_failed := true;
      v_failure_reason := 'TEST 10.4 FAILED with unexpected error: ' || SQLERRM;
  END;
  IF v_test_failed THEN RAISE EXCEPTION '%', v_failure_reason; END IF;


  -- ============================================================
  -- 11. CLEANUP (Session Owner Context)
  -- ============================================================
  PERFORM set_config('role', 'none', true);
  DELETE FROM public.items WHERE id IN (v_item_id, v_other_item_id);
  DELETE FROM public.leads WHERE id = v_lead_id;
  DELETE FROM auth.users WHERE id IN (v_admin_id, v_editor_id, v_reviewer_id, v_inactive_id, v_unprovisioned_id, v_forged_id);

  RAISE NOTICE 'SUCCESS: ALL 10 SECURITY SUITE TEST SCENARIOS PASSED WITH RIGOROUS DATABASE ENFORCEMENT.';
END;
$$;
