-- ============================================================
-- Aspire World Content Studio — G6.2.1c Hardening Migration
-- Adds exact notifications.comment_id FK + provably-unique backfill,
-- deterministic non-regex message redaction, author_name spoofing
-- protection, NOT VALID body check compatibility, and exact
-- [Comment deleted] suffix check on notification redaction.
-- Migration: 20261209000000_g6_2_comment_hardening.sql
-- ============================================================

-- ************************************************************
-- 1. ADD notifications.comment_id FK & INDEX
-- ************************************************************

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS comment_id UUID REFERENCES public.item_comments(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_comment_id
  ON public.notifications(comment_id)
  WHERE comment_id IS NOT NULL;


-- ************************************************************
-- 2. CONSERVATIVE, PROVABLY-UNIQUE HISTORICAL BACKFILL
-- ************************************************************
-- Only backfill historical notifications (comment_id IS NULL) where
-- EXACTLY ONE active item_comments row matches parent entity, timestamp
-- window, and exact legacy preview suffix. Ambiguous (0 or >1 matches,
-- e.g. identical comments on the same parent or edited-then-deleted
-- legacy comments) remain unassociated (comment_id IS NULL) rather than
-- guessing.

WITH candidate_matches AS (
  SELECT
    n.id AS notification_id,
    c.id AS matched_comment_id,
    COUNT(*) OVER (PARTITION BY n.id) AS match_count
  FROM public.notifications n
  JOIN public.item_comments c
    ON (
      (n.entity_type = 'item' AND c.item_id = n.entity_id)
      OR (n.entity_type = 'lead' AND c.lead_id = n.entity_id)
    )
  WHERE n.comment_id IS NULL
    AND n.event_type IN ('comment_added', 'mention')
    AND c.deleted_at IS NULL
    AND (
      (n.event_type = 'comment_added' AND n.created_at BETWEEN c.created_at - interval '5 seconds' AND c.created_at + interval '5 seconds')
      OR (n.event_type = 'mention' AND n.created_at >= c.created_at - interval '5 seconds')
    )
    AND char_length(n.message) >= char_length(': ' || LEFT(c.body, 80))
    AND right(n.message, char_length(': ' || LEFT(c.body, 80))) = ': ' || LEFT(c.body, 80)
)
UPDATE public.notifications n
SET comment_id = cm.matched_comment_id
FROM candidate_matches cm
WHERE n.id = cm.notification_id
  AND cm.match_count = 1
  AND n.comment_id IS NULL;


-- ************************************************************
-- 3. BODY CONSTRAINT COMPATIBILITY (NOT VALID FOR LEGACY ROWS)
-- ************************************************************
-- Ensures all new inserts and updates are strictly validated without
-- failing on unverified historical rows.

ALTER TABLE public.item_comments
  DROP CONSTRAINT IF EXISTS chk_comment_body_valid;

ALTER TABLE public.item_comments
  ADD CONSTRAINT chk_comment_body_valid
  CHECK (char_length(trim(body)) > 0 AND char_length(body) <= 2000) NOT VALID;


-- ************************************************************
-- 4. PROTECT author_name AGAINST SPOOFING ON INSERT & UPDATE
-- ************************************************************

CREATE OR REPLACE FUNCTION public.protect_comment_immutability()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Deleted comments cannot be modified.';
  END IF;

  IF (OLD.item_id IS DISTINCT FROM NEW.item_id) OR
     (OLD.lead_id IS DISTINCT FROM NEW.lead_id) OR
     (OLD.author_id IS DISTINCT FROM NEW.author_id) OR
     (OLD.author_name IS DISTINCT FROM NEW.author_name) OR
     (OLD.created_at IS DISTINCT FROM NEW.created_at) THEN
    RAISE EXCEPTION 'Cannot modify entity associations, author, or creation timestamp of an existing comment.';
  END IF;

  IF NEW.deleted_at IS NOT NULL THEN
    IF current_user IN ('authenticated', 'anon') THEN
      IF auth.uid() IS NULL OR (OLD.author_id IS DISTINCT FROM auth.uid() AND public.user_role() IS DISTINCT FROM 'admin') THEN
        RAISE EXCEPTION 'Not authorized to delete this comment.';
      END IF;
    END IF;
    NEW.deleted_at := now();
    NEW.deleted_by := COALESCE(NEW.deleted_by, auth.uid());
    NEW.body := '[Comment deleted]';
  ELSE
    IF NEW.deleted_by IS NOT NULL THEN
      RAISE EXCEPTION 'deleted_by can only be set when soft-deleting a comment.';
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_protect_comment_immutability ON public.item_comments;
CREATE TRIGGER trg_protect_comment_immutability
  BEFORE UPDATE ON public.item_comments
  FOR EACH ROW EXECUTE FUNCTION public.protect_comment_immutability();


-- ************************************************************
-- 5. TIGHTEN protect_notification_fields() & POPULATE comment_id
-- ************************************************************

CREATE OR REPLACE FUNCTION public.protect_notification_fields()
RETURNS TRIGGER AS $$
DECLARE
  v_is_redaction BOOLEAN := false;
BEGIN
  IF (OLD.user_id IS DISTINCT FROM NEW.user_id) OR
     (OLD.change_event_id IS DISTINCT FROM NEW.change_event_id) OR
     (OLD.comment_id IS DISTINCT FROM NEW.comment_id) OR
     (OLD.title IS DISTINCT FROM NEW.title) OR
     (OLD.event_type IS DISTINCT FROM NEW.event_type) OR
     (OLD.entity_type IS DISTINCT FROM NEW.entity_type) OR
     (OLD.entity_id IS DISTINCT FROM NEW.entity_id) OR
     (OLD.action_url IS DISTINCT FROM NEW.action_url) OR
     (OLD.created_at IS DISTINCT FROM NEW.created_at) THEN
    RAISE EXCEPTION 'Only read status can be updated on notifications.';
  END IF;

  IF OLD.message IS DISTINCT FROM NEW.message THEN
    v_is_redaction := (
      current_user NOT IN ('authenticated', 'anon')
      AND OLD.event_type IN ('comment_added', 'mention')
      AND NEW.message LIKE '%[Comment deleted]'
    );
    IF NOT v_is_redaction THEN
      RAISE EXCEPTION 'Only read status can be updated on notifications.';
    END IF;
  END IF;

  IF NEW.read = true AND OLD.read = false THEN
    NEW.read_at := now();
  ELSIF NEW.read = false THEN
    NEW.read_at := NULL;
  ELSE
    NEW.read_at := OLD.read_at;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_protect_notification_fields ON public.notifications;
CREATE TRIGGER trg_protect_notification_fields
  BEFORE UPDATE ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.protect_notification_fields();

-- Always resolve author_name from profiles on BEFORE INSERT (prevents direct-INSERT spoofing).
CREATE OR REPLACE FUNCTION public.set_comment_author_name()
RETURNS TRIGGER AS $$
DECLARE
  v_actor_name TEXT := 'Team Member';
BEGIN
  SELECT COALESCE(NULLIF(TRIM(full_name), ''), 'Team Member') INTO v_actor_name
  FROM public.profiles
  WHERE id = NEW.author_id;
  v_actor_name := COALESCE(v_actor_name, 'Team Member');
  NEW.author_name := v_actor_name;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_comment_author_name ON public.item_comments;
CREATE TRIGGER trg_comment_author_name
  BEFORE INSERT ON public.item_comments
  FOR EACH ROW EXECUTE FUNCTION public.set_comment_author_name();

-- AFTER INSERT so NEW.id already exists in item_comments for notifications.comment_id FK.
CREATE OR REPLACE FUNCTION public.handle_comment_collaboration_events()
RETURNS TRIGGER AS $$
DECLARE
  v_actor_name TEXT := 'Team Member';
  v_parent_title TEXT := 'Unknown Entity';
  v_entity_type TEXT;
  v_entity_id UUID;
  v_affected_user UUID;
  v_action_url TEXT;
  v_now_ts TEXT;
BEGIN
  v_actor_name := COALESCE(NULLIF(TRIM(NEW.author_name), ''), 'Team Member');
  v_now_ts := to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS');

  IF NEW.item_id IS NOT NULL THEN
    v_entity_type := 'item';
    v_entity_id := NEW.item_id;
    SELECT COALESCE(title, 'Untitled Item'), assignee_id INTO v_parent_title, v_affected_user
    FROM public.items WHERE id = NEW.item_id;
    v_action_url := '/#item-' || NEW.item_id::text;
  ELSIF NEW.lead_id IS NOT NULL THEN
    v_entity_type := 'lead';
    v_entity_id := NEW.lead_id;
    SELECT COALESCE(name, 'Unnamed Lead'), owner_id INTO v_parent_title, v_affected_user
    FROM public.leads WHERE id = NEW.lead_id;
    v_action_url := '/#leads';
  END IF;

  INSERT INTO public.activity_events (
    event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
  ) VALUES (
    'comment_added', v_entity_type, v_entity_id, NEW.author_id, v_actor_name,
    v_actor_name || ' commented on ' || v_entity_type || ' "' || v_parent_title || '"',
    jsonb_build_object(
      'comment_id', NEW.id,
      'entity_type', v_entity_type,
      'entity_id', v_entity_id
    ),
    'act:comment:' || NEW.id::text || ':added:' || v_now_ts
  );

  IF v_affected_user IS NOT NULL AND v_affected_user IS DISTINCT FROM NEW.author_id THEN
    INSERT INTO public.notifications (
      user_id, change_event_id, comment_id, title, message, event_type, entity_type, entity_id, action_url
    ) VALUES (
      v_affected_user, NULL, NEW.id, 'New Comment',
      v_actor_name || ' commented on "' || v_parent_title || '".',
      'comment_added', v_entity_type, v_entity_id, v_action_url
    );
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_comment_collaboration_events ON public.item_comments;
CREATE TRIGGER trg_comment_collaboration_events
  AFTER INSERT ON public.item_comments
  FOR EACH ROW EXECUTE FUNCTION public.handle_comment_collaboration_events();

-- Populate notifications.comment_id = v_comment.id on mention notifications.
CREATE OR REPLACE FUNCTION public.handle_comment_mention_notification()
RETURNS TRIGGER AS $$
DECLARE
  v_comment RECORD;
  v_actor_name TEXT;
  v_target_title TEXT;
  v_action_url TEXT;
  v_entity_type TEXT;
  v_entity_id UUID;
BEGIN
  SELECT c.id, c.item_id, c.lead_id, c.author_id, c.deleted_at, COALESCE(p.full_name, 'Team Member') AS author_name
  INTO v_comment
  FROM public.item_comments c
  LEFT JOIN public.profiles p ON p.id = c.author_id
  WHERE c.id = NEW.comment_id;

  IF NOT FOUND OR v_comment.deleted_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  v_actor_name := v_comment.author_name;

  IF v_comment.item_id IS NOT NULL THEN
    v_entity_type := 'item';
    v_entity_id := v_comment.item_id;
    SELECT COALESCE(title, 'Untitled Item') INTO v_target_title FROM public.items WHERE id = v_comment.item_id;
    v_action_url := '/#item-' || v_comment.item_id::text;
  ELSIF v_comment.lead_id IS NOT NULL THEN
    v_entity_type := 'lead';
    v_entity_id := v_comment.lead_id;
    SELECT COALESCE(name, 'Unnamed Lead') INTO v_target_title FROM public.leads WHERE id = v_comment.lead_id;
    v_action_url := '/#leads';
  END IF;

  IF NEW.mentioned_id IS DISTINCT FROM v_comment.author_id THEN
    INSERT INTO public.notifications (
      user_id, change_event_id, comment_id, title, message, event_type, entity_type, entity_id, action_url
    ) VALUES (
      NEW.mentioned_id, NULL, v_comment.id,
      'Mentioned in Comment',
      v_actor_name || ' mentioned you in a comment on "' || v_target_title || '".',
      'mention',
      v_entity_type,
      v_entity_id,
      v_action_url
    );
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_comment_mention_notification ON public.comment_mentions;
CREATE TRIGGER trg_comment_mention_notification
  AFTER INSERT ON public.comment_mentions
  FOR EACH ROW EXECUTE FUNCTION public.handle_comment_mention_notification();


-- ************************************************************
-- 6. EXACT comment_id + DETERMINISTIC NOTIFICATION REDACTION
-- ************************************************************

CREATE OR REPLACE FUNCTION public.soft_delete_item_comment(
  p_comment_id UUID
)
RETURNS TABLE (
  id UUID,
  item_id UUID,
  lead_id UUID,
  author_id UUID,
  author_name TEXT,
  body TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  deleted_by UUID
) AS $$
DECLARE
  v_uid UUID;
  v_role TEXT;
  v_comment public.item_comments%ROWTYPE;
  v_updated public.item_comments%ROWTYPE;
  v_has_access BOOLEAN := false;
  v_entity_type TEXT;
  v_entity_id UUID;
  v_parent_title TEXT := 'Unknown Entity';
  v_author_name TEXT := 'Team Member';
  v_legacy_suffix TEXT;
BEGIN
  v_uid := auth.uid();
  v_role := public.user_role();

  IF v_uid IS NULL OR NOT public.is_member() THEN
    RAISE EXCEPTION 'Unauthorized: active workspace membership required.';
  END IF;

  IF p_comment_id IS NULL THEN
    RAISE EXCEPTION 'Comment ID is required.';
  END IF;

  SELECT * INTO v_comment
  FROM public.item_comments c
  WHERE c.id = p_comment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found.';
  END IF;

  IF v_comment.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Comment has already been deleted.';
  END IF;

  IF v_comment.item_id IS NOT NULL THEN
    v_entity_type := 'item';
    v_entity_id := v_comment.item_id;
    SELECT i.title INTO v_parent_title
    FROM public.items i
    WHERE i.id = v_comment.item_id;
    v_has_access := FOUND;
    v_parent_title := COALESCE(v_parent_title, 'Untitled Item');
  ELSIF v_comment.lead_id IS NOT NULL THEN
    v_entity_type := 'lead';
    v_entity_id := v_comment.lead_id;
    IF v_role IN ('admin', 'editor') THEN
      SELECT l.name INTO v_parent_title
      FROM public.leads l
      WHERE l.id = v_comment.lead_id;
      v_has_access := FOUND;
      v_parent_title := COALESCE(v_parent_title, 'Unnamed Lead');
    END IF;
  END IF;

  IF NOT v_has_access THEN
    RAISE EXCEPTION 'Not authorized to access this comment.';
  END IF;

  IF v_comment.author_id IS DISTINCT FROM v_uid AND v_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only the comment author or an admin can delete this comment.';
  END IF;

  v_author_name := COALESCE(NULLIF(TRIM(v_comment.author_name), ''), 'Team Member');
  v_legacy_suffix := ': ' || LEFT(v_comment.body, 80);

  UPDATE public.item_comments c
  SET deleted_at = now(),
      deleted_by = v_uid,
      body = '[Comment deleted]'
  WHERE c.id = p_comment_id
  RETURNING * INTO v_updated;

  -- Exact comment_id redaction of activity_events
  UPDATE public.activity_events ae
  SET metadata = (ae.metadata - 'body_preview') || jsonb_build_object('body_redacted', true)
  WHERE ae.metadata->>'comment_id' = p_comment_id::text
    AND ae.metadata ? 'body_preview';

  -- Exact comment_id redaction of notifications with deterministic suffix removal
  -- (never uses greedy regex, parent-only matching, or approximate timestamps)
  UPDATE public.notifications n
  SET message = CASE
    WHEN char_length(n.message) >= char_length(v_legacy_suffix)
      AND right(n.message, char_length(v_legacy_suffix)) = v_legacy_suffix
    THEN left(n.message, char_length(n.message) - char_length(v_legacy_suffix)) || ' [Comment deleted]'
    WHEN n.event_type = 'mention'
    THEN v_author_name || ' mentioned you in a comment on "' || v_parent_title || '" [Comment deleted]'
    ELSE v_author_name || ' commented on "' || v_parent_title || '" [Comment deleted]'
  END
  WHERE n.comment_id = p_comment_id
    AND n.event_type IN ('comment_added', 'mention');

  RETURN QUERY
  SELECT
    v_updated.id,
    v_updated.item_id,
    v_updated.lead_id,
    v_updated.author_id,
    v_updated.author_name,
    v_updated.body,
    v_updated.created_at,
    v_updated.updated_at,
    v_updated.deleted_at,
    v_updated.deleted_by;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.soft_delete_item_comment(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.soft_delete_item_comment(UUID) TO authenticated;
