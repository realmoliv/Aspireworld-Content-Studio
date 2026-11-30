-- ============================================================
-- Aspire World Content Studio — Collaboration & Visibility System
-- Phase 1 Migration Rollback Script
-- File: supabase/rollbacks/20261125000000_collaboration_system_rollback.sql
-- ============================================================

BEGIN;

-- ************************************************************
-- PRE-ROLLBACK DATA PRESERVATION & ATOMIC VALIDATION
-- Automatically backs up lead comments to a secured, timestamped archive table.
-- Validates row counts before performing any destructive schema operations.
-- Aborts atomically if any validation fails.
-- ************************************************************
DO $$
DECLARE
  v_backup_table text;
  v_source_count int := 0;
  v_backup_count int := 0;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'item_comments' AND column_name = 'lead_id'
  ) THEN
    SELECT count(*) INTO v_source_count FROM public.item_comments WHERE lead_id IS NOT NULL;
    
    IF v_source_count > 0 THEN
      v_backup_table := '_backup_lead_comments_' || to_char(now(), 'YYYYMMDD_HH24MISS');
      
      -- Create archive table
      EXECUTE format('CREATE TABLE public.%I AS SELECT * FROM public.item_comments WHERE lead_id IS NOT NULL;', v_backup_table);
      
      -- Secure archive table immediately: Enable RLS, Force RLS, and Revoke all client privileges
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', v_backup_table);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', v_backup_table);
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated;', v_backup_table);
      
      -- Validate that the backup row count exactly equals the source row count
      EXECUTE format('SELECT count(*) FROM public.%I;', v_backup_table) INTO v_backup_count;
      
      IF v_backup_count <> v_source_count THEN
        RAISE EXCEPTION 'ROLLBACK ABORTED: Backup row count (%) does not match source row count (%). Database left untouched.', v_backup_count, v_source_count;
      END IF;
      
      RAISE NOTICE 'Preserved % lead comments into public.% with strict RLS and revoked privileges.', v_backup_count, v_backup_table;
    END IF;
  END IF;
END;
$$;


-- ************************************************************
-- 1. RESTORE EXACT PRE-MIGRATION REALTIME PUBLICATION STATE (METADATA-DRIVEN)
-- ************************************************************
DO $$
DECLARE
  v_rec RECORD;
  v_pub_exists boolean := false;
  v_puballtables boolean := false;
  v_meta_count int := 0;
BEGIN
  IF to_regclass('public._phase1_realtime_baseline') IS NULL THEN
    RAISE NOTICE 'ROLLBACK NOTICE: public._phase1_realtime_baseline record is missing; leaving supabase_realtime publication unmodified.';
    RETURN;
  END IF;

  SELECT count(*) INTO v_meta_count FROM public._phase1_realtime_baseline;
  IF v_meta_count = 0 THEN
    RAISE NOTICE 'ROLLBACK NOTICE: public._phase1_realtime_baseline record is empty; leaving supabase_realtime publication unmodified.';
    DROP TABLE IF EXISTS public._phase1_realtime_baseline;
    RETURN;
  END IF;

  SELECT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
    INTO v_pub_exists;

  IF v_pub_exists THEN
    SELECT puballtables INTO v_puballtables
    FROM pg_publication
    WHERE pubname = 'supabase_realtime';
  END IF;

  IF NOT v_pub_exists THEN
    RAISE NOTICE 'ROLLBACK NOTICE: publication supabase_realtime does not exist; skipping publication changes.';
  ELSIF v_puballtables THEN
    RAISE NOTICE 'ROLLBACK NOTICE: publication supabase_realtime is FOR ALL TABLES; skipping DROP TABLE.';
  ELSE
    -- Remove ONLY tables recorded as added by Phase 1
    FOR v_rec IN
      SELECT table_name
      FROM public._phase1_realtime_baseline
      WHERE added_by_p1 = true
      ORDER BY table_name
    LOOP
      IF EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = v_rec.table_name
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I;', v_rec.table_name);
      END IF;
    END LOOP;
  END IF;

  DROP TABLE IF EXISTS public._phase1_realtime_baseline;
END;
$$;


-- ************************************************************
-- 2. DROP COLLABORATION TRIGGERS AND FUNCTIONS
-- ************************************************************
DROP TRIGGER IF EXISTS trg_comment_mention_notification ON public.comment_mentions;
DROP FUNCTION IF EXISTS public.handle_comment_mention_notification();

DROP TRIGGER IF EXISTS trg_comment_collaboration_events ON public.item_comments;
DROP FUNCTION IF EXISTS public.handle_comment_collaboration_events();

DROP TRIGGER IF EXISTS trg_lead_change_tracking ON public.leads;
DROP FUNCTION IF EXISTS public.handle_lead_change_tracking();

DROP TRIGGER IF EXISTS trg_item_change_tracking ON public.items;
DROP FUNCTION IF EXISTS public.handle_item_change_tracking();

DROP TRIGGER IF EXISTS trg_protect_notification_fields ON public.notifications;
DROP FUNCTION IF EXISTS public.protect_notification_fields();

DROP TRIGGER IF EXISTS trg_protect_comment_immutability ON public.item_comments;
DROP FUNCTION IF EXISTS public.protect_comment_immutability();

DROP TRIGGER IF EXISTS trg_protect_profile_privileges ON public.profiles;
DROP FUNCTION IF EXISTS public.protect_profile_privileges();


-- ************************************************************
-- 3. DROP NEW PHASE 1 TABLES (STRICT ORDER, NO CASCADE)
-- ************************************************************
DROP TABLE IF EXISTS public.comment_mentions;
DROP TABLE IF EXISTS public.change_acknowledgements;
DROP TABLE IF EXISTS public.notifications;
DROP TABLE IF EXISTS public.change_events;
DROP TABLE IF EXISTS public.activity_events;


-- ************************************************************
-- 4. RECONCILE item_comments BACK TO BASELINE STATE
-- ************************************************************
DROP POLICY IF EXISTS "comments: select scoped" ON public.item_comments;
DROP POLICY IF EXISTS "comments: insert scoped" ON public.item_comments;
DROP POLICY IF EXISTS "comments: update own comment" ON public.item_comments;
DROP POLICY IF EXISTS "comments: delete scoped" ON public.item_comments;

DROP INDEX IF EXISTS public.idx_item_comments_item_id;
DROP INDEX IF EXISTS public.idx_item_comments_lead_id;
DROP INDEX IF EXISTS public.idx_item_comments_created_at;

ALTER TABLE public.item_comments DROP CONSTRAINT IF EXISTS chk_comment_target;

-- Safely purge lead comments (archived in _backup_lead_comments_<timestamp>)
DELETE FROM public.item_comments WHERE item_id IS NULL;

-- Restore NOT NULL constraint on item_id
ALTER TABLE public.item_comments ALTER COLUMN item_id SET NOT NULL;

-- Drop added columns safely
ALTER TABLE public.item_comments DROP COLUMN IF EXISTS lead_id;
ALTER TABLE public.item_comments DROP COLUMN IF EXISTS author_name;
ALTER TABLE public.item_comments DROP COLUMN IF EXISTS updated_at;

-- Restore exact baseline RLS policies from 20261114000000_init.sql
CREATE POLICY "item_comments: select for authenticated"
  ON public.item_comments FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "item_comments: insert for authenticated"
  ON public.item_comments FOR INSERT
  TO authenticated
  WITH CHECK (true);

CREATE POLICY "item_comments: update own comment"
  ON public.item_comments FOR UPDATE
  TO authenticated
  USING (author_id = auth.uid())
  WITH CHECK (author_id = auth.uid());

CREATE POLICY "item_comments: delete for admin"
  ON public.item_comments FOR DELETE
  TO authenticated
  USING (public.user_role() = 'admin');


-- ************************************************************
-- 5. RESTORE BASELINE items AND leads SELECT POLICIES
-- ************************************************************
DROP POLICY IF EXISTS "items: select for members" ON public.items;
CREATE POLICY "items: select for authenticated"
  ON public.items FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "leads: select for admin/editor" ON public.leads;
CREATE POLICY "leads: select for admin/editor"
  ON public.leads FOR SELECT
  TO authenticated
  USING (public.user_role() IN ('admin', 'editor'));


-- ************************************************************
-- 6. RECONCILE profiles TABLE & MEMBERSHIP POLICIES
-- ************************************************************
DROP POLICY IF EXISTS "profiles: update for own or admin" ON public.profiles;
CREATE POLICY "profiles: update own row"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- Restore original handle_new_user() trigger from 20261114000000_init.sql
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
DECLARE
  _full_name TEXT;
  _initials  TEXT;
BEGIN
  -- Derive full_name from metadata or fall back to email
  _full_name := COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.email);

  -- Build initials: first letter of each word, uppercased, max 2 chars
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

  INSERT INTO public.profiles (id, full_name, avatar_initials)
  VALUES (NEW.id, _full_name, _initials)
  ON CONFLICT (id) DO UPDATE
  SET full_name = EXCLUDED.full_name,
      avatar_initials = EXCLUDED.avatar_initials;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Drop is_active column added in Phase 1
ALTER TABLE public.profiles DROP COLUMN IF EXISTS is_active;


-- ************************************************************
-- 7. DROP is_member() AND RESTORE ORIGINAL user_role()
-- ************************************************************
DROP FUNCTION IF EXISTS public.is_member();

CREATE OR REPLACE FUNCTION public.user_role()
RETURNS TEXT AS $$
DECLARE
  _role TEXT;
BEGIN
  SELECT role INTO _role FROM public.profiles WHERE id = auth.uid();
  RETURN COALESCE(_role, 'editor');
END;
$$ LANGUAGE plpgsql SECURITY DEFINER STABLE;

REVOKE ALL ON FUNCTION public.user_role() FROM PUBLIC, authenticated;
GRANT ALL ON FUNCTION public.user_role() TO PUBLIC;
GRANT ALL ON FUNCTION public.user_role() TO service_role;

COMMIT;
