-- ============================================================
-- Aspire World Content Studio — G6.2 Comments & @Mentions
-- Soft-delete, body constraints, zero-preview activity/notifications,
-- historical preview redaction, and atomic comment + mention RPCs.
-- Migration: 20261208000000_g6_2_comments_mentions.sql
-- ============================================================

-- ************************************************************
-- 1. EXTEND public.item_comments FOR SOFT-DELETE & VALIDATION
-- ************************************************************

ALTER TABLE public.item_comments
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.item_comments
  DROP CONSTRAINT IF EXISTS chk_comment_body_valid;

ALTER TABLE public.item_comments
  ADD CONSTRAINT chk_comment_body_valid
  CHECK (char_length(trim(body)) > 0 AND char_length(body) <= 2000) NOT VALID;

CREATE INDEX IF NOT EXISTS idx_item_comments_active_item
  ON public.item_comments(item_id, created_at ASC)
  WHERE item_id IS NOT NULL AND deleted_at IS NULL;


-- ************************************************************
-- 2. TIGHTEN RLS & REVOKE CLIENT HARD-DELETE ACCESS
-- ************************************************************

DROP POLICY IF EXISTS "comments: delete scoped" ON public.item_comments;
REVOKE DELETE ON public.item_comments FROM authenticated;

DROP POLICY IF EXISTS "comments: update own comment" ON public.item_comments;
CREATE POLICY "comments: update own comment"
  ON public.item_comments FOR UPDATE
  TO authenticated
  USING (
    public.is_member() AND
    author_id = auth.uid() AND
    deleted_at IS NULL AND
    (
      (
        item_id IS NOT NULL AND
        EXISTS (SELECT 1 FROM public.items i WHERE i.id = item_comments.item_id)
      )
      OR
      (
        lead_id IS NOT NULL AND
        public.user_role() IN ('admin', 'editor') AND
        EXISTS (SELECT 1 FROM public.leads l WHERE l.id = item_comments.lead_id)
      )
    )
  )
  WITH CHECK (
    public.is_member() AND
    author_id = auth.uid() AND
    deleted_at IS NULL AND
    (
      (
        item_id IS NOT NULL AND
        EXISTS (SELECT 1 FROM public.items i WHERE i.id = item_comments.item_id)
      )
      OR
      (
        lead_id IS NOT NULL AND
        public.user_role() IN ('admin', 'editor') AND
        EXISTS (SELECT 1 FROM public.leads l WHERE l.id = item_comments.lead_id)
      )
    )
  );

DROP POLICY IF EXISTS "mentions: insert scoped" ON public.comment_mentions;
CREATE POLICY "mentions: insert scoped"
  ON public.comment_mentions FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_member() AND
    EXISTS (
      SELECT 1 FROM public.item_comments c
      WHERE c.id = comment_mentions.comment_id
        AND c.author_id = auth.uid()
        AND c.deleted_at IS NULL
        AND (
          (
            c.item_id IS NOT NULL AND
            EXISTS (SELECT 1 FROM public.items i WHERE i.id = c.item_id)
          )
          OR
          (
            c.lead_id IS NOT NULL AND
            public.user_role() IN ('admin', 'editor') AND
            EXISTS (SELECT 1 FROM public.leads l WHERE l.id = c.lead_id)
          )
        )
    )
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      JOIN public.item_comments c ON c.id = comment_mentions.comment_id
      WHERE p.id = comment_mentions.mentioned_id
        AND p.is_active = true
        AND (
          (c.item_id IS NOT NULL AND p.role IN ('admin', 'editor', 'reviewer'))
          OR
          (c.lead_id IS NOT NULL AND p.role IN ('admin', 'editor'))
        )
    )
  );

DROP POLICY IF EXISTS "mentions: delete scoped" ON public.comment_mentions;
CREATE POLICY "mentions: delete scoped"
  ON public.comment_mentions FOR DELETE
  TO authenticated
  USING (
    public.is_member() AND
    EXISTS (
      SELECT 1 FROM public.item_comments c
      WHERE c.id = comment_mentions.comment_id
        AND c.deleted_at IS NULL
        AND (
          (
            c.item_id IS NOT NULL AND
            EXISTS (SELECT 1 FROM public.items i WHERE i.id = c.item_id)
          )
          OR
          (
            c.lead_id IS NOT NULL AND
            public.user_role() IN ('admin', 'editor') AND
            EXISTS (SELECT 1 FROM public.leads l WHERE l.id = c.lead_id)
          )
        )
        AND (c.author_id = auth.uid() OR public.user_role() = 'admin')
    )
  );


-- ************************************************************
-- 3. IMMUTABILITY & NOTIFICATION REDACTION PROTECTION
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

-- SECURITY INVOKER so current_user reflects 'authenticated'/'anon' on direct client
-- updates, while trusted SECURITY DEFINER soft_delete_item_comment() can redact
-- legacy comment preview messages without weakening client read-only field protection.
CREATE OR REPLACE FUNCTION public.protect_notification_fields()
RETURNS TRIGGER AS $$
DECLARE
  v_is_redaction BOOLEAN := false;
BEGIN
  IF (OLD.user_id IS DISTINCT FROM NEW.user_id) OR
     (OLD.change_event_id IS DISTINCT FROM NEW.change_event_id) OR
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
      AND NEW.message LIKE '%[Comment deleted]%'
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


-- ************************************************************
-- 4. ZERO-PREVIEW ACTIVITY & NOTIFICATION TRIGGERS
-- ************************************************************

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
  IF NEW.author_name IS NULL OR TRIM(NEW.author_name) = '' THEN
    SELECT COALESCE(full_name, 'Team Member') INTO v_actor_name
    FROM public.profiles WHERE id = NEW.author_id;
    NEW.author_name := v_actor_name;
  ELSE
    v_actor_name := NEW.author_name;
  END IF;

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
      user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
    ) VALUES (
      v_affected_user, NULL, 'New Comment',
      v_actor_name || ' commented on "' || v_parent_title || '".',
      'comment_added', v_entity_type, v_entity_id, v_action_url
    );
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_comment_collaboration_events ON public.item_comments;
CREATE TRIGGER trg_comment_collaboration_events
  BEFORE INSERT ON public.item_comments
  FOR EACH ROW EXECUTE FUNCTION public.handle_comment_collaboration_events();

CREATE OR REPLACE FUNCTION public.handle_comment_update_activity()
RETURNS TRIGGER AS $$
DECLARE
  v_actor_id UUID;
  v_actor_name TEXT := 'Team Member';
  v_parent_title TEXT := 'Unknown Entity';
  v_entity_type TEXT;
  v_entity_id UUID;
  v_now_ts TEXT;
BEGIN
  v_now_ts := to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS');

  IF NEW.item_id IS NOT NULL THEN
    v_entity_type := 'item';
    v_entity_id := NEW.item_id;
    SELECT COALESCE(title, 'Untitled Item') INTO v_parent_title
    FROM public.items WHERE id = NEW.item_id;
  ELSIF NEW.lead_id IS NOT NULL THEN
    v_entity_type := 'lead';
    v_entity_id := NEW.lead_id;
    SELECT COALESCE(name, 'Unnamed Lead') INTO v_parent_title
    FROM public.leads WHERE id = NEW.lead_id;
  END IF;

  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
    v_actor_id := COALESCE(NEW.deleted_by, auth.uid(), OLD.author_id);
    IF v_actor_id IS NOT NULL THEN
      SELECT COALESCE(full_name, 'Team Member') INTO v_actor_name
      FROM public.profiles WHERE id = v_actor_id;
    END IF;

    INSERT INTO public.activity_events (
      event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
    ) VALUES (
      'comment_deleted', v_entity_type, v_entity_id, v_actor_id, v_actor_name,
      v_actor_name || ' deleted a comment on ' || v_entity_type || ' "' || v_parent_title || '"',
      jsonb_build_object(
        'comment_id', NEW.id,
        'entity_type', v_entity_type,
        'entity_id', v_entity_id
      ),
      'act:comment:' || NEW.id::text || ':deleted:' || v_now_ts
    );
    RETURN NEW;
  END IF;

  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NULL AND OLD.body IS DISTINCT FROM NEW.body THEN
    v_actor_id := NEW.author_id;
    v_actor_name := COALESCE(NULLIF(TRIM(NEW.author_name), ''), 'Team Member');
    IF v_actor_id IS NOT NULL THEN
      SELECT COALESCE(full_name, v_actor_name) INTO v_actor_name
      FROM public.profiles WHERE id = v_actor_id;
    END IF;

    INSERT INTO public.activity_events (
      event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
    ) VALUES (
      'comment_edited', v_entity_type, v_entity_id, v_actor_id, v_actor_name,
      v_actor_name || ' edited a comment on ' || v_entity_type || ' "' || v_parent_title || '"',
      jsonb_build_object(
        'comment_id', NEW.id,
        'entity_type', v_entity_type,
        'entity_id', v_entity_id
      ),
      'act:comment:' || NEW.id::text || ':edited:' || v_now_ts
    );
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_comment_update_activity ON public.item_comments;
CREATE TRIGGER trg_comment_update_activity
  AFTER UPDATE ON public.item_comments
  FOR EACH ROW EXECUTE FUNCTION public.handle_comment_update_activity();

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
      user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
    ) VALUES (
      NEW.mentioned_id, NULL,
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
-- 5. ATOMIC COMMENT & MENTION RPCs
-- ************************************************************

CREATE OR REPLACE FUNCTION public.create_item_comment_with_mentions(
  p_item_id UUID,
  p_body TEXT,
  p_mentioned_ids UUID[] DEFAULT '{}'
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
  v_trimmed TEXT;
  v_comment public.item_comments%ROWTYPE;
  v_dedup_ids UUID[];
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT public.is_member() THEN
    RAISE EXCEPTION 'Unauthorized: active workspace membership required.';
  END IF;

  IF p_item_id IS NULL THEN
    RAISE EXCEPTION 'Item ID is required.';
  END IF;

  v_trimmed := trim(COALESCE(p_body, ''));
  IF char_length(v_trimmed) = 0 THEN
    RAISE EXCEPTION 'Comment body cannot be empty.';
  END IF;
  IF char_length(p_body) > 2000 THEN
    RAISE EXCEPTION 'Comment body cannot exceed 2000 characters.';
  END IF;

  INSERT INTO public.item_comments (item_id, author_id, body)
  VALUES (p_item_id, v_uid, p_body)
  RETURNING * INTO v_comment;

  SELECT COALESCE(array_agg(DISTINCT m_id), '{}')
  INTO v_dedup_ids
  FROM unnest(COALESCE(p_mentioned_ids, '{}')) AS m_id
  WHERE m_id IS NOT NULL;

  IF array_length(v_dedup_ids, 1) > 0 THEN
    INSERT INTO public.comment_mentions (comment_id, mentioned_id)
    SELECT v_comment.id, m_id
    FROM unnest(v_dedup_ids) AS m_id;
  END IF;

  RETURN QUERY
  SELECT
    v_comment.id,
    v_comment.item_id,
    v_comment.lead_id,
    v_comment.author_id,
    v_comment.author_name,
    v_comment.body,
    v_comment.created_at,
    v_comment.updated_at,
    v_comment.deleted_at,
    v_comment.deleted_by;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.create_item_comment_with_mentions(UUID, TEXT, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_item_comment_with_mentions(UUID, TEXT, UUID[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.update_item_comment_with_mentions(
  p_comment_id UUID,
  p_body TEXT,
  p_mentioned_ids UUID[] DEFAULT '{}'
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
  v_trimmed TEXT;
  v_comment public.item_comments%ROWTYPE;
  v_dedup_ids UUID[];
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT public.is_member() THEN
    RAISE EXCEPTION 'Unauthorized: active workspace membership required.';
  END IF;

  IF p_comment_id IS NULL THEN
    RAISE EXCEPTION 'Comment ID is required.';
  END IF;

  v_trimmed := trim(COALESCE(p_body, ''));
  IF char_length(v_trimmed) = 0 THEN
    RAISE EXCEPTION 'Comment body cannot be empty.';
  END IF;
  IF char_length(p_body) > 2000 THEN
    RAISE EXCEPTION 'Comment body cannot exceed 2000 characters.';
  END IF;

  UPDATE public.item_comments c
  SET body = p_body
  WHERE c.id = p_comment_id
    AND c.deleted_at IS NULL
  RETURNING * INTO v_comment;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found, deleted, or not authorized to edit.';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT m_id), '{}')
  INTO v_dedup_ids
  FROM unnest(COALESCE(p_mentioned_ids, '{}')) AS m_id
  WHERE m_id IS NOT NULL;

  DELETE FROM public.comment_mentions cm
  WHERE cm.comment_id = p_comment_id
    AND NOT (cm.mentioned_id = ANY(v_dedup_ids));

  IF array_length(v_dedup_ids, 1) > 0 THEN
    INSERT INTO public.comment_mentions (comment_id, mentioned_id)
    SELECT p_comment_id, m_id
    FROM unnest(v_dedup_ids) AS m_id
    ON CONFLICT (comment_id, mentioned_id) DO NOTHING;
  END IF;

  RETURN QUERY
  SELECT
    v_comment.id,
    v_comment.item_id,
    v_comment.lead_id,
    v_comment.author_id,
    v_comment.author_name,
    v_comment.body,
    v_comment.created_at,
    v_comment.updated_at,
    v_comment.deleted_at,
    v_comment.deleted_by;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.update_item_comment_with_mentions(UUID, TEXT, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_item_comment_with_mentions(UUID, TEXT, UUID[]) TO authenticated;

-- Narrowly scoped SECURITY DEFINER RPC so an authorized admin (or the comment author)
-- can soft-delete a comment and redact any legacy body previews in activity_events / notifications.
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
    SELECT EXISTS (SELECT 1 FROM public.items i WHERE i.id = v_comment.item_id)
    INTO v_has_access;
  ELSIF v_comment.lead_id IS NOT NULL THEN
    v_entity_type := 'lead';
    v_entity_id := v_comment.lead_id;
    v_has_access := (v_role IN ('admin', 'editor')) AND EXISTS (
      SELECT 1 FROM public.leads l WHERE l.id = v_comment.lead_id
    );
  END IF;

  IF NOT v_has_access THEN
    RAISE EXCEPTION 'Not authorized to access this comment.';
  END IF;

  IF v_comment.author_id IS DISTINCT FROM v_uid AND v_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only the comment author or an admin can delete this comment.';
  END IF;

  UPDATE public.item_comments c
  SET deleted_at = now(),
      deleted_by = v_uid,
      body = '[Comment deleted]'
  WHERE c.id = p_comment_id
  RETURNING * INTO v_updated;

  -- Narrowly scoped redaction of pre-G6.2 historical comment previews
  UPDATE public.activity_events ae
  SET metadata = (ae.metadata - 'body_preview') || jsonb_build_object('body_redacted', true)
  WHERE ae.metadata->>'comment_id' = p_comment_id::text
    AND ae.metadata ? 'body_preview';

  UPDATE public.notifications n
  SET message = regexp_replace(n.message, ': .*$', ' [Comment deleted]')
  WHERE n.entity_type = v_entity_type
    AND n.entity_id = v_entity_id
    AND n.event_type IN ('comment_added', 'mention')
    AND char_length(n.message) >= char_length(': ' || LEFT(v_comment.body, 80))
    AND right(n.message, char_length(': ' || LEFT(v_comment.body, 80))) = ': ' || LEFT(v_comment.body, 80);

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
