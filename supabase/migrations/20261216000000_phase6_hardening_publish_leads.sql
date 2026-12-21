-- ============================================================================
-- Phase 6 — Studio Hardening, Scheduled Publishing & Comment-to-Lead Capture
-- 1. Public storage bucket `publish-staging` + RLS policies
-- 2. Staging & auto-publish columns on `public.items`
-- 3. Publishing lifecycle `activity_events` trigger (`trg_items_publishing_activity`)
-- 4. `public.instagram_lead_suggestions` table + RLS policies
-- ============================================================================

-- 1. Public storage bucket for Meta Graph API media staging
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'publish-staging',
  'publish-staging',
  true,
  104857600, -- 100 MB
  ARRAY[
    'image/jpeg',
    'image/png',
    'image/webp',
    'video/mp4',
    'video/quicktime'
  ]
)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Members can read publish-staging" ON storage.objects;
CREATE POLICY "Members can read publish-staging"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'publish-staging'
    AND public.is_member()
  );

DROP POLICY IF EXISTS "Admins and editors can insert publish-staging" ON storage.objects;
CREATE POLICY "Admins and editors can insert publish-staging"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'publish-staging'
    AND public.is_member()
    AND public.user_role() IN ('admin', 'editor')
  );

DROP POLICY IF EXISTS "Admins and editors can update publish-staging" ON storage.objects;
CREATE POLICY "Admins and editors can update publish-staging"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'publish-staging'
    AND public.is_member()
    AND public.user_role() IN ('admin', 'editor')
  )
  WITH CHECK (
    bucket_id = 'publish-staging'
    AND public.is_member()
    AND public.user_role() IN ('admin', 'editor')
  );

DROP POLICY IF EXISTS "Admins and editors can delete publish-staging" ON storage.objects;
CREATE POLICY "Admins and editors can delete publish-staging"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'publish-staging'
    AND public.is_member()
    AND public.user_role() IN ('admin', 'editor')
  );

-- 2. Staging & auto-publish columns on public.items
ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS staged_media_url TEXT,
  ADD COLUMN IF NOT EXISTS staged_media_path TEXT,
  ADD COLUMN IF NOT EXISTS auto_publish_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS publish_idempotency_key TEXT;

CREATE INDEX IF NOT EXISTS idx_items_auto_publish_due
  ON public.items(scheduled_at)
  WHERE status = 'Scheduled' AND auto_publish_enabled = true;

-- 3. Publishing lifecycle activity_events trigger
CREATE OR REPLACE FUNCTION public.fn_items_publishing_activity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_id UUID;
  v_actor_name TEXT := 'System';
  v_event_type TEXT;
  v_summary TEXT;
  v_target_title TEXT;
  v_now_ts TEXT;
BEGIN
  IF OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NEW;
  END IF;

  IF NEW.status = 'Scheduled' THEN
    v_event_type := 'item_scheduled';
  ELSIF NEW.status = 'Posted' THEN
    v_event_type := 'item_published';
  ELSIF NEW.status = 'Publishing Failed' THEN
    v_event_type := 'publishing_failed';
  ELSE
    RETURN NEW;
  END IF;

  v_actor_id := auth.uid();
  IF v_actor_id IS NOT NULL THEN
    SELECT COALESCE(full_name, 'Team Member')
      INTO v_actor_name
      FROM public.profiles
     WHERE id = v_actor_id;
    v_actor_name := COALESCE(v_actor_name, 'Team Member');
  END IF;

  v_target_title := COALESCE(NEW.title, 'Untitled Item');
  v_now_ts := to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS');

  IF v_event_type = 'item_scheduled' THEN
    v_summary := v_actor_name || ' scheduled "' || v_target_title || '"';
  ELSIF v_event_type = 'item_published' THEN
    v_summary := v_actor_name || ' published "' || v_target_title || '"';
  ELSE
    v_summary := 'Publishing failed for "' || v_target_title || '"';
  END IF;

  INSERT INTO public.activity_events (
    event_type,
    entity_type,
    entity_id,
    actor_id,
    actor_name,
    summary,
    metadata,
    dedup_key
  ) VALUES (
    v_event_type,
    'item',
    NEW.id,
    v_actor_id,
    v_actor_name,
    v_summary,
    jsonb_build_object(
      'title', NEW.title,
      'old_status', OLD.status,
      'status', NEW.status,
      'scheduled_at', NEW.scheduled_at,
      'published_url', NEW.published_url,
      'auto_publish_enabled', NEW.auto_publish_enabled,
      'publishing_failure_reason', NEW.publishing_failure_reason
    ),
    'act:item:' || NEW.id::text || ':' || v_event_type || ':' || v_now_ts
  )
  ON CONFLICT (dedup_key) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_items_publishing_activity ON public.items;
CREATE TRIGGER trg_items_publishing_activity
  AFTER UPDATE OF status ON public.items
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_items_publishing_activity();

-- 4. Instagram Comment-to-Lead Suggestions table
CREATE TABLE IF NOT EXISTS public.instagram_lead_suggestions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_item_id UUID REFERENCES public.items(id) ON DELETE CASCADE,
  ig_comment_id TEXT NOT NULL UNIQUE,
  ig_username TEXT NOT NULL,
  comment_text TEXT NOT NULL,
  post_url TEXT,
  matched_keyword TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'added', 'dismissed')),
  converted_lead_id UUID REFERENCES public.leads(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ig_lead_suggestions_status_created
  ON public.instagram_lead_suggestions(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ig_lead_suggestions_source_item
  ON public.instagram_lead_suggestions(source_item_id);

ALTER TABLE public.instagram_lead_suggestions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "instagram_lead_suggestions_select_admin_editor" ON public.instagram_lead_suggestions;
CREATE POLICY "instagram_lead_suggestions_select_admin_editor"
  ON public.instagram_lead_suggestions FOR SELECT
  TO authenticated
  USING (
    public.is_member()
    AND public.user_role() IN ('admin', 'editor')
  );

DROP POLICY IF EXISTS "instagram_lead_suggestions_insert_admin_editor" ON public.instagram_lead_suggestions;
CREATE POLICY "instagram_lead_suggestions_insert_admin_editor"
  ON public.instagram_lead_suggestions FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_member()
    AND public.user_role() IN ('admin', 'editor')
  );

DROP POLICY IF EXISTS "instagram_lead_suggestions_update_admin_editor" ON public.instagram_lead_suggestions;
CREATE POLICY "instagram_lead_suggestions_update_admin_editor"
  ON public.instagram_lead_suggestions FOR UPDATE
  TO authenticated
  USING (
    public.is_member()
    AND public.user_role() IN ('admin', 'editor')
  )
  WITH CHECK (
    public.is_member()
    AND public.user_role() IN ('admin', 'editor')
  );

DROP POLICY IF EXISTS "instagram_lead_suggestions_delete_admin" ON public.instagram_lead_suggestions;
CREATE POLICY "instagram_lead_suggestions_delete_admin"
  ON public.instagram_lead_suggestions FOR DELETE
  TO authenticated
  USING (
    public.is_member()
    AND public.user_role() = 'admin'
  );
