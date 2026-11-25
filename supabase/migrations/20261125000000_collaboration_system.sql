-- ============================================================
-- Aspire World Content Studio — Collaboration & Visibility System
-- Phase 1 Migration: Activity Feed, Change Tracking, Acknowledgements,
-- Scoped Comments & Mentions, and Notifications
-- Migration: 20261125000000_collaboration_system.sql
-- ============================================================

-- ************************************************************
-- 1. HARDEN WORKSPACE MEMBERSHIP: profiles.is_active & HELPER FUNCTIONS
-- ************************************************************

-- 1.1 Add approval/active flag on public.profiles (default false for self-signups and unverified accounts)
-- NOTE: No blanket backfill UPDATE is executed here. Existing profiles default to is_active = false
-- until an authorized owner/DBA explicitly activates verified studio members. If is_active already
-- exists (e.g., on reapplication), every existing is_active value is preserved untouched.
ALTER TABLE public.profiles 
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT false;

-- 1.2 Fail-closed guard (Option B, refined):
-- Abort cleanly inside this migration's transaction if public.profiles already contains rows
-- but zero active admin profiles exist (role = 'admin' AND is_active = true).
-- Empty databases (fresh supabase db reset, CI, new dev setups) pass with 0 rows.
-- Existing non-empty databases MUST follow Runbook Steps 2-3 (pre-add is_active and activate
-- verified team members including at least one admin) before this migration runs.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.profiles)
     AND NOT EXISTS (
       SELECT 1 FROM public.profiles
       WHERE role = 'admin' AND is_active = true
     ) THEN
    RAISE EXCEPTION 'ABORTED (Fail-Closed Guard): public.profiles has rows but zero active admin accounts (role = ''admin'' AND is_active = true). Run deployment runbook Steps 2-3 before applying 20261125000000_collaboration_system.sql.';
  END IF;
END;
$$;

-- 1.3 Harden user_role(): Returns explicit role only if user has active profile; NULL otherwise
CREATE OR REPLACE FUNCTION public.user_role()
RETURNS TEXT AS $$
DECLARE
  _role TEXT;
BEGIN
  SELECT role INTO _role 
  FROM public.profiles 
  WHERE id = auth.uid() AND is_active = true;
  RETURN _role;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.user_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.user_role() TO authenticated, service_role;

-- 1.4 Harden is_member(): Verifies active, approved workspace profile with authorized role
CREATE OR REPLACE FUNCTION public.is_member()
RETURNS BOOLEAN AS $$
BEGIN
  RETURN (auth.uid() IS NOT NULL) AND EXISTS (
    SELECT 1 FROM public.profiles 
    WHERE id = auth.uid() 
      AND is_active = true 
      AND role IN ('admin', 'editor', 'reviewer')
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.is_member() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_member() TO authenticated, service_role;

-- 1.5 Update handle_new_user() trigger: Default to inactive ('reviewer', is_active = false)
-- Ignores all user-supplied metadata for role and is_active to prevent privilege escalation on signup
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

  INSERT INTO public.profiles (id, full_name, avatar_initials, role, is_active)
  VALUES (NEW.id, _full_name, _initials, 'reviewer', false)
  ON CONFLICT (id) DO UPDATE
  SET full_name = EXCLUDED.full_name,
      avatar_initials = EXCLUDED.avatar_initials;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 1.6 Trigger to prevent non-admins from modifying their own role or is_active flag
CREATE OR REPLACE FUNCTION public.protect_profile_privileges()
RETURNS TRIGGER AS $$
BEGIN
  -- If executed outside an authenticated client context (e.g. database migrations, administrative seeds, or DBA maintenance where auth.uid() is null), permit:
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

-- 1.7 Tighten profiles UPDATE policy: Own row updates allowed for members; full update for admins
DROP POLICY IF EXISTS "profiles: update own row" ON public.profiles;
DROP POLICY IF EXISTS "profiles: update for own or admin" ON public.profiles;

CREATE POLICY "profiles: update for own or admin"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (
    (auth.uid() = id AND public.is_member()) OR
    public.user_role() = 'admin'
  )
  WITH CHECK (
    (auth.uid() = id AND public.is_member()) OR
    public.user_role() = 'admin'
  );


-- ************************************************************
-- 2. TIGHTEN BASELINE items AND leads SELECT POLICIES
-- ************************************************************

-- 2.1 items: Replace open USING (true) policy with active workspace membership
DROP POLICY IF EXISTS "items: select for authenticated" ON public.items;
DROP POLICY IF EXISTS "items: select for members" ON public.items;

CREATE POLICY "items: select for members"
  ON public.items FOR SELECT
  TO authenticated
  USING (public.is_member());

-- 2.2 leads: Explicitly require active workspace membership in addition to admin/editor role
DROP POLICY IF EXISTS "leads: select for admin/editor" ON public.leads;

CREATE POLICY "leads: select for admin/editor"
  ON public.leads FOR SELECT
  TO authenticated
  USING (
    public.is_member() AND 
    public.user_role() IN ('admin', 'editor')
  );


-- ************************************************************
-- 3. EXTEND EXISTING item_comments TABLE
-- ************************************************************

ALTER TABLE public.item_comments 
  ALTER COLUMN item_id DROP NOT NULL;

ALTER TABLE public.item_comments 
  ADD COLUMN IF NOT EXISTS lead_id UUID REFERENCES public.leads(id) ON DELETE CASCADE;

ALTER TABLE public.item_comments 
  ADD COLUMN IF NOT EXISTS author_name TEXT;

ALTER TABLE public.item_comments 
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE public.item_comments 
  DROP CONSTRAINT IF EXISTS chk_comment_target;

ALTER TABLE public.item_comments 
  ADD CONSTRAINT chk_comment_target CHECK (
    (item_id IS NOT NULL AND lead_id IS NULL) OR
    (item_id IS NULL AND lead_id IS NOT NULL)
  );

CREATE INDEX IF NOT EXISTS idx_item_comments_item_id ON public.item_comments(item_id) WHERE item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_item_comments_lead_id ON public.item_comments(lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_item_comments_created_at ON public.item_comments(created_at DESC);


-- ************************************************************
-- 4. CREATE comment_mentions TABLE
-- ************************************************************

CREATE TABLE IF NOT EXISTS public.comment_mentions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  comment_id   UUID NOT NULL REFERENCES public.item_comments(id) ON DELETE CASCADE,
  mentioned_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_comment_mention UNIQUE (comment_id, mentioned_id)
);

CREATE INDEX IF NOT EXISTS idx_comment_mentions_comment_id ON public.comment_mentions(comment_id);
CREATE INDEX IF NOT EXISTS idx_comment_mentions_mentioned_id ON public.comment_mentions(mentioned_id);


-- ************************************************************
-- 5. CREATE activity_events TABLE
-- ************************************************************

CREATE TABLE IF NOT EXISTS public.activity_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type  TEXT NOT NULL,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('item', 'lead', 'comment', 'asset', 'system')),
  entity_id   UUID NOT NULL,
  actor_id    UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_name  TEXT NOT NULL DEFAULT 'System',
  summary     TEXT NOT NULL,
  metadata    JSONB NOT NULL DEFAULT '{}'::jsonb,
  dedup_key   TEXT UNIQUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_activity_events_created_at ON public.activity_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_events_entity ON public.activity_events(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_activity_events_actor ON public.activity_events(actor_id);


-- ************************************************************
-- 6. CREATE change_events TABLE
-- ************************************************************

CREATE TABLE IF NOT EXISTS public.change_events (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type       TEXT NOT NULL CHECK (entity_type IN ('item', 'lead')),
  entity_id         UUID NOT NULL,
  change_type       TEXT NOT NULL,
  field_name        TEXT NOT NULL,
  old_value         TEXT,
  new_value         TEXT,
  actor_id          UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_name        TEXT NOT NULL DEFAULT 'System',
  affected_user_ids UUID[] NOT NULL DEFAULT '{}',
  summary           TEXT NOT NULL,
  metadata          JSONB NOT NULL DEFAULT '{}'::jsonb,
  dedup_key         TEXT UNIQUE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_change_events_created_at ON public.change_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_change_events_entity ON public.change_events(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_change_events_affected ON public.change_events USING gin (affected_user_ids);


-- ************************************************************
-- 7. CREATE change_acknowledgements TABLE
-- ************************************************************

CREATE TABLE IF NOT EXISTS public.change_acknowledgements (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  change_event_id UUID NOT NULL REFERENCES public.change_events(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  acknowledged_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_change_ack UNIQUE (change_event_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_change_ack_event ON public.change_acknowledgements(change_event_id);
CREATE INDEX IF NOT EXISTS idx_change_ack_user ON public.change_acknowledgements(user_id);


-- ************************************************************
-- 8. CREATE notifications TABLE
-- ************************************************************

CREATE TABLE IF NOT EXISTS public.notifications (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  change_event_id UUID REFERENCES public.change_events(id) ON DELETE CASCADE,
  title           TEXT NOT NULL,
  message         TEXT NOT NULL,
  event_type      TEXT NOT NULL,
  entity_type     TEXT NOT NULL,
  entity_id       UUID NOT NULL,
  action_url      TEXT,
  read            BOOLEAN NOT NULL DEFAULT false,
  read_at         TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_notifications_change_event_recipient UNIQUE (user_id, change_event_id)
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON public.notifications(user_id, read) WHERE NOT read;
CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON public.notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_change_event ON public.notifications(change_event_id);


-- ************************************************************
-- 9. ROW LEVEL SECURITY (RLS) POLICIES
-- ************************************************************

ALTER TABLE public.item_comments           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.comment_mentions        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_events         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.change_events           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.change_acknowledgements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications           ENABLE ROW LEVEL SECURITY;

-- 9.1 item_comments RLS
DROP POLICY IF EXISTS "item_comments: select for authenticated" ON public.item_comments;
DROP POLICY IF EXISTS "item_comments: insert for authenticated" ON public.item_comments;
DROP POLICY IF EXISTS "item_comments: update own comment" ON public.item_comments;
DROP POLICY IF EXISTS "item_comments: delete for admin" ON public.item_comments;
DROP POLICY IF EXISTS "comments: select scoped" ON public.item_comments;
DROP POLICY IF EXISTS "comments: insert scoped" ON public.item_comments;
DROP POLICY IF EXISTS "comments: update own comment" ON public.item_comments;
DROP POLICY IF EXISTS "comments: delete scoped" ON public.item_comments;

CREATE POLICY "comments: select scoped"
  ON public.item_comments FOR SELECT
  TO authenticated
  USING (
    public.is_member() AND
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

CREATE POLICY "comments: insert scoped"
  ON public.item_comments FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_member() AND
    author_id = auth.uid() AND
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

CREATE POLICY "comments: update own comment"
  ON public.item_comments FOR UPDATE
  TO authenticated
  USING (
    public.is_member() AND
    author_id = auth.uid() AND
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

CREATE POLICY "comments: delete scoped"
  ON public.item_comments FOR DELETE
  TO authenticated
  USING (
    public.is_member() AND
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
    AND
    (
      author_id = auth.uid() OR
      public.user_role() = 'admin'
    )
  );

-- 9.2 comment_mentions RLS
DROP POLICY IF EXISTS "mentions: select scoped" ON public.comment_mentions;
DROP POLICY IF EXISTS "mentions: insert scoped" ON public.comment_mentions;
DROP POLICY IF EXISTS "mentions: delete scoped" ON public.comment_mentions;

CREATE POLICY "mentions: select scoped"
  ON public.comment_mentions FOR SELECT
  TO authenticated
  USING (
    public.is_member() AND
    EXISTS (
      SELECT 1 FROM public.item_comments c
      WHERE c.id = comment_mentions.comment_id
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
  );

CREATE POLICY "mentions: insert scoped"
  ON public.comment_mentions FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_member() AND
    EXISTS (
      SELECT 1 FROM public.item_comments c
      WHERE c.id = comment_mentions.comment_id
        AND c.author_id = auth.uid()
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

CREATE POLICY "mentions: delete scoped"
  ON public.comment_mentions FOR DELETE
  TO authenticated
  USING (
    public.is_member() AND
    EXISTS (
      SELECT 1 FROM public.item_comments c
      WHERE c.id = comment_mentions.comment_id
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

-- 9.3 activity_events RLS
DROP POLICY IF EXISTS "activity: select scoped" ON public.activity_events;
DROP POLICY IF EXISTS "activity: delete for admin" ON public.activity_events;

CREATE POLICY "activity: select scoped"
  ON public.activity_events FOR SELECT
  TO authenticated
  USING (
    public.is_member() AND
    (
      (
        entity_type = 'item' AND 
        EXISTS (SELECT 1 FROM public.items i WHERE i.id = activity_events.entity_id)
      )
      OR
      (
        entity_type = 'lead' AND 
        public.user_role() IN ('admin', 'editor') AND 
        EXISTS (SELECT 1 FROM public.leads l WHERE l.id = activity_events.entity_id)
      )
      OR
      (
        entity_type = 'asset' AND 
        EXISTS (
          SELECT 1 FROM public.item_assets a 
          JOIN public.items i ON i.id = a.item_id 
          WHERE a.id = activity_events.entity_id
        )
      )
      OR
      (
        entity_type = 'comment' AND 
        EXISTS (
          SELECT 1 FROM public.item_comments c
          WHERE c.id = activity_events.entity_id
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
      )
      OR
      (
        entity_type = 'system' AND (
          public.user_role() = 'admin' OR 
          COALESCE(metadata->>'admin_only', 'false') = 'false'
        )
      )
    )
  );

CREATE POLICY "activity: delete for admin"
  ON public.activity_events FOR DELETE
  TO authenticated
  USING (
    public.is_member() AND 
    public.user_role() = 'admin'
  );

-- 9.4 change_events RLS
DROP POLICY IF EXISTS "change_events: select scoped" ON public.change_events;
DROP POLICY IF EXISTS "change_events: delete for admin" ON public.change_events;

CREATE POLICY "change_events: select scoped"
  ON public.change_events FOR SELECT
  TO authenticated
  USING (
    public.is_member() AND
    (
      (
        entity_type = 'item' AND 
        EXISTS (SELECT 1 FROM public.items i WHERE i.id = change_events.entity_id)
      )
      OR
      (
        entity_type = 'lead' AND 
        public.user_role() IN ('admin', 'editor') AND 
        EXISTS (SELECT 1 FROM public.leads l WHERE l.id = change_events.entity_id)
      )
    )
  );

CREATE POLICY "change_events: delete for admin"
  ON public.change_events FOR DELETE
  TO authenticated
  USING (
    public.is_member() AND 
    public.user_role() = 'admin'
  );

-- 9.5 change_acknowledgements RLS
DROP POLICY IF EXISTS "change_ack: select scoped" ON public.change_acknowledgements;
DROP POLICY IF EXISTS "change_ack: insert affected only" ON public.change_acknowledgements;
DROP POLICY IF EXISTS "change_ack: delete own or admin" ON public.change_acknowledgements;

CREATE POLICY "change_ack: select scoped"
  ON public.change_acknowledgements FOR SELECT
  TO authenticated
  USING (
    public.is_member() AND
    EXISTS (
      SELECT 1 FROM public.change_events ce
      WHERE ce.id = change_acknowledgements.change_event_id
        AND (
          (
            ce.entity_type = 'item' AND 
            EXISTS (SELECT 1 FROM public.items i WHERE i.id = ce.entity_id)
          )
          OR
          (
            ce.entity_type = 'lead' AND 
            public.user_role() IN ('admin', 'editor') AND 
            EXISTS (SELECT 1 FROM public.leads l WHERE l.id = ce.entity_id)
          )
        )
    )
  );

CREATE POLICY "change_ack: insert affected only"
  ON public.change_acknowledgements FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_member() AND
    user_id = auth.uid() AND
    EXISTS (
      SELECT 1 FROM public.change_events ce
      WHERE ce.id = change_acknowledgements.change_event_id
        AND auth.uid() = ANY(ce.affected_user_ids)
        AND (
          (
            ce.entity_type = 'item' AND 
            EXISTS (SELECT 1 FROM public.items i WHERE i.id = ce.entity_id)
          )
          OR
          (
            ce.entity_type = 'lead' AND 
            public.user_role() IN ('admin', 'editor') AND 
            EXISTS (SELECT 1 FROM public.leads l WHERE l.id = ce.entity_id)
          )
        )
    )
  );

CREATE POLICY "change_ack: delete own or admin"
  ON public.change_acknowledgements FOR DELETE
  TO authenticated
  USING (
    public.is_member() AND
    EXISTS (
      SELECT 1 FROM public.change_events ce
      WHERE ce.id = change_acknowledgements.change_event_id
        AND (
          (
            ce.entity_type = 'item' AND 
            EXISTS (SELECT 1 FROM public.items i WHERE i.id = ce.entity_id)
          )
          OR
          (
            ce.entity_type = 'lead' AND 
            public.user_role() IN ('admin', 'editor') AND 
            EXISTS (SELECT 1 FROM public.leads l WHERE l.id = ce.entity_id)
          )
        )
    ) AND
    (
      user_id = auth.uid() OR
      public.user_role() = 'admin'
    )
  );

-- 9.6 notifications RLS
DROP POLICY IF EXISTS "notifications: select own" ON public.notifications;
DROP POLICY IF EXISTS "notifications: update own read status" ON public.notifications;
DROP POLICY IF EXISTS "notifications: delete own or admin" ON public.notifications;

CREATE POLICY "notifications: select own"
  ON public.notifications FOR SELECT
  TO authenticated
  USING (
    public.is_member() AND 
    user_id = auth.uid()
  );

CREATE POLICY "notifications: update own read status"
  ON public.notifications FOR UPDATE
  TO authenticated
  USING (
    public.is_member() AND 
    user_id = auth.uid()
  )
  WITH CHECK (
    public.is_member() AND 
    user_id = auth.uid()
  );

CREATE POLICY "notifications: delete own or admin"
  ON public.notifications FOR DELETE
  TO authenticated
  USING (
    public.is_member() AND
    (
      user_id = auth.uid() OR
      public.user_role() = 'admin'
    )
  );


-- ************************************************************
-- 10. INTEGRITY & SECURITY TRIGGERS
-- ************************************************************

CREATE OR REPLACE FUNCTION public.protect_comment_immutability()
RETURNS TRIGGER AS $$
BEGIN
  IF (OLD.item_id IS DISTINCT FROM NEW.item_id) OR
     (OLD.lead_id IS DISTINCT FROM NEW.lead_id) OR
     (OLD.author_id IS DISTINCT FROM NEW.author_id) OR
     (OLD.created_at IS DISTINCT FROM NEW.created_at) THEN
    RAISE EXCEPTION 'Cannot modify entity associations, author, or creation timestamp of an existing comment.';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_protect_comment_immutability ON public.item_comments;
CREATE TRIGGER trg_protect_comment_immutability
  BEFORE UPDATE ON public.item_comments
  FOR EACH ROW EXECUTE FUNCTION public.protect_comment_immutability();

CREATE OR REPLACE FUNCTION public.protect_notification_fields()
RETURNS TRIGGER AS $$
BEGIN
  IF (OLD.user_id IS DISTINCT FROM NEW.user_id) OR
     (OLD.change_event_id IS DISTINCT FROM NEW.change_event_id) OR
     (OLD.title IS DISTINCT FROM NEW.title) OR
     (OLD.message IS DISTINCT FROM NEW.message) OR
     (OLD.event_type IS DISTINCT FROM NEW.event_type) OR
     (OLD.entity_type IS DISTINCT FROM NEW.entity_type) OR
     (OLD.entity_id IS DISTINCT FROM NEW.entity_id) OR
     (OLD.action_url IS DISTINCT FROM NEW.action_url) OR
     (OLD.created_at IS DISTINCT FROM NEW.created_at) THEN
    RAISE EXCEPTION 'Only read status can be updated on notifications.';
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
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_protect_notification_fields ON public.notifications;
CREATE TRIGGER trg_protect_notification_fields
  BEFORE UPDATE ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.protect_notification_fields();


-- ************************************************************
-- 11. COLLABORATION LOGIC TRIGGERS (Activity & Changes)
-- ************************************************************

CREATE OR REPLACE FUNCTION public.handle_item_change_tracking()
RETURNS TRIGGER AS $$
DECLARE
  v_actor_id UUID;
  v_actor_name TEXT := 'System';
  v_rec RECORD;
  v_target_title TEXT;
  v_affected_users UUID[] := '{}';
  v_ce_id UUID;
  v_existing_ce_id UUID;
  v_now_ts TEXT;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NOT NULL THEN
    SELECT COALESCE(full_name, 'Team Member') INTO v_actor_name
    FROM public.profiles WHERE id = v_actor_id;
  END IF;

  v_target_title := COALESCE(NEW.title, 'Untitled Item');
  v_now_ts := to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS');

  IF TG_OP = 'INSERT' THEN
    IF NEW.assignee_id IS NOT NULL THEN
      v_affected_users := array_append(v_affected_users, NEW.assignee_id);
    END IF;
    IF NEW.created_by IS NOT NULL AND NEW.created_by <> ALL(v_affected_users) THEN
      v_affected_users := array_append(v_affected_users, NEW.created_by);
    END IF;

    INSERT INTO public.activity_events (
      event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
    ) VALUES (
      'item_created', 'item', NEW.id, v_actor_id, v_actor_name,
      v_actor_name || ' created item "' || v_target_title || '"',
      jsonb_build_object(
        'title', NEW.title,
        'content_type', NEW.content_type,
        'pillar', NEW.pillar,
        'status', NEW.status,
        'priority', NEW.priority,
        'post_date', NEW.post_date,
        'assignee_id', NEW.assignee_id
      ),
      'act:item:' || NEW.id::text || ':created:' || v_now_ts
    );

    IF array_length(v_affected_users, 1) > 0 THEN
      INSERT INTO public.change_events (
        entity_type, entity_id, change_type, field_name, old_value, new_value,
        actor_id, actor_name, affected_user_ids, summary, metadata, dedup_key
      ) VALUES (
        'item', NEW.id, 'item_created', 'item', NULL, v_target_title,
        v_actor_id, v_actor_name, v_affected_users,
        v_actor_name || ' created item "' || v_target_title || '"',
        jsonb_build_object('item_id', NEW.id, 'title', NEW.title),
        'ce:item:' || NEW.id::text || ':created:' || v_now_ts
      ) RETURNING id INTO v_ce_id;

      FOR v_rec IN SELECT unnest(v_affected_users) AS uid LOOP
        IF v_rec.uid IS DISTINCT FROM v_actor_id THEN
          INSERT INTO public.notifications (
            user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
          ) VALUES (
            v_rec.uid, v_ce_id, 'New Item Created',
            v_actor_name || ' created item "' || v_target_title || '" assigned to you.',
            'item_created', 'item', NEW.id, '/#item-' || NEW.id::text
          ) ON CONFLICT (user_id, change_event_id) DO NOTHING;
        END IF;
      END LOOP;
    END IF;

    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  IF TG_OP = 'UPDATE' THEN
    IF OLD.assignee_id IS NOT NULL THEN
      v_affected_users := array_append(v_affected_users, OLD.assignee_id);
    END IF;
    IF NEW.assignee_id IS NOT NULL AND NEW.assignee_id <> ALL(v_affected_users) THEN
      v_affected_users := array_append(v_affected_users, NEW.assignee_id);
    END IF;
    IF NEW.created_by IS NOT NULL AND NEW.created_by <> ALL(v_affected_users) THEN
      v_affected_users := array_append(v_affected_users, NEW.created_by);
    END IF;

    -- Track status change
    IF OLD.status IS DISTINCT FROM NEW.status THEN
      INSERT INTO public.activity_events (
        event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
      ) VALUES (
        'status_changed', 'item', NEW.id, v_actor_id, v_actor_name,
        v_actor_name || ' changed status of "' || v_target_title || '" from ' || COALESCE(OLD.status, 'None') || ' to ' || COALESCE(NEW.status, 'None'),
        jsonb_build_object('old_status', OLD.status, 'new_status', NEW.status),
        'act:item:' || NEW.id::text || ':status:' || v_now_ts
      );

      IF array_length(v_affected_users, 1) > 0 THEN
        INSERT INTO public.change_events (
          entity_type, entity_id, change_type, field_name, old_value, new_value,
          actor_id, actor_name, affected_user_ids, summary, metadata, dedup_key
        ) VALUES (
          'item', NEW.id, 'item_status_changed', 'status', OLD.status, NEW.status,
          v_actor_id, v_actor_name, v_affected_users,
          v_actor_name || ' changed status of "' || v_target_title || '" to ' || COALESCE(NEW.status, 'None'),
          jsonb_build_object('old_status', OLD.status, 'new_status', NEW.status),
          'ce:item:' || NEW.id::text || ':status:' || v_now_ts
        ) RETURNING id INTO v_ce_id;

        FOR v_rec IN SELECT unnest(v_affected_users) AS uid LOOP
          IF v_rec.uid IS DISTINCT FROM v_actor_id THEN
            INSERT INTO public.notifications (
              user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
            ) VALUES (
              v_rec.uid, v_ce_id, 'Item Status Updated',
              v_actor_name || ' changed status of "' || v_target_title || '" to ' || COALESCE(NEW.status, 'None'),
              'item_status_changed', 'item', NEW.id, '/#item-' || NEW.id::text
            ) ON CONFLICT (user_id, change_event_id) DO NOTHING;
          END IF;
        END LOOP;
      END IF;
    END IF;

    -- Track assignee change
    IF OLD.assignee_id IS DISTINCT FROM NEW.assignee_id THEN
      INSERT INTO public.activity_events (
        event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
      ) VALUES (
        'assignee_changed', 'item', NEW.id, v_actor_id, v_actor_name,
        v_actor_name || ' reassigned "' || v_target_title || '"',
        jsonb_build_object('old_assignee_id', OLD.assignee_id, 'new_assignee_id', NEW.assignee_id),
        'act:item:' || NEW.id::text || ':assignee:' || v_now_ts
      );

      IF array_length(v_affected_users, 1) > 0 THEN
        INSERT INTO public.change_events (
          entity_type, entity_id, change_type, field_name, old_value, new_value,
          actor_id, actor_name, affected_user_ids, summary, metadata, dedup_key
        ) VALUES (
          'item', NEW.id, 'item_assignee_changed', 'assignee_id', OLD.assignee_id::text, NEW.assignee_id::text,
          v_actor_id, v_actor_name, v_affected_users,
          v_actor_name || ' reassigned "' || v_target_title || '"',
          jsonb_build_object('old_assignee_id', OLD.assignee_id, 'new_assignee_id', NEW.assignee_id),
          'ce:item:' || NEW.id::text || ':assignee:' || v_now_ts
        ) RETURNING id INTO v_ce_id;

        IF NEW.assignee_id IS NOT NULL AND NEW.assignee_id IS DISTINCT FROM v_actor_id THEN
          INSERT INTO public.notifications (
            user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
          ) VALUES (
            NEW.assignee_id, v_ce_id, 'Item Assigned to You',
            v_actor_name || ' assigned item "' || v_target_title || '" to you.',
            'item_assigned', 'item', NEW.id, '/#item-' || NEW.id::text
          ) ON CONFLICT (user_id, change_event_id) DO NOTHING;
        END IF;
      END IF;
    END IF;

    -- Track priority change
    IF OLD.priority IS DISTINCT FROM NEW.priority THEN
      INSERT INTO public.activity_events (
        event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
      ) VALUES (
        'priority_changed', 'item', NEW.id, v_actor_id, v_actor_name,
        v_actor_name || ' changed priority of "' || v_target_title || '" from ' || COALESCE(OLD.priority, 'None') || ' to ' || COALESCE(NEW.priority, 'None'),
        jsonb_build_object('old_priority', OLD.priority, 'new_priority', NEW.priority),
        'act:item:' || NEW.id::text || ':priority:' || v_now_ts
      );

      IF array_length(v_affected_users, 1) > 0 THEN
        INSERT INTO public.change_events (
          entity_type, entity_id, change_type, field_name, old_value, new_value,
          actor_id, actor_name, affected_user_ids, summary, metadata, dedup_key
        ) VALUES (
          'item', NEW.id, 'item_priority_changed', 'priority', OLD.priority, NEW.priority,
          v_actor_id, v_actor_name, v_affected_users,
          v_actor_name || ' changed priority of "' || v_target_title || '" to ' || COALESCE(NEW.priority, 'None'),
          jsonb_build_object('old_priority', OLD.priority, 'new_priority', NEW.priority),
          'ce:item:' || NEW.id::text || ':priority:' || v_now_ts
        ) RETURNING id INTO v_ce_id;

        FOR v_rec IN SELECT unnest(v_affected_users) AS uid LOOP
          IF v_rec.uid IS DISTINCT FROM v_actor_id THEN
            INSERT INTO public.notifications (
              user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
            ) VALUES (
              v_rec.uid, v_ce_id, 'Item Priority Updated',
              v_actor_name || ' changed priority of "' || v_target_title || '" to ' || COALESCE(NEW.priority, 'None'),
              'item_priority_changed', 'item', NEW.id, '/#item-' || NEW.id::text
            ) ON CONFLICT (user_id, change_event_id) DO NOTHING;
          END IF;
        END LOOP;
      END IF;
    END IF;

    -- Track post_date change (Mandatory for acknowledgement workflow)
    IF OLD.post_date IS DISTINCT FROM NEW.post_date THEN
      INSERT INTO public.activity_events (
        event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
      ) VALUES (
        'deadline_changed', 'item', NEW.id, v_actor_id, v_actor_name,
        v_actor_name || ' changed post date of "' || v_target_title || '" to ' || COALESCE(NEW.post_date::text, 'Unscheduled'),
        jsonb_build_object('old_post_date', OLD.post_date, 'new_post_date', NEW.post_date),
        'act:item:' || NEW.id::text || ':date:' || v_now_ts
      );

      IF array_length(v_affected_users, 1) > 0 THEN
        INSERT INTO public.change_events (
          entity_type, entity_id, change_type, field_name, old_value, new_value,
          actor_id, actor_name, affected_user_ids, summary, metadata, dedup_key
        ) VALUES (
          'item', NEW.id, 'item_date_changed', 'post_date', OLD.post_date::text, NEW.post_date::text,
          v_actor_id, v_actor_name, v_affected_users,
          v_actor_name || ' changed post date of "' || v_target_title || '" to ' || COALESCE(NEW.post_date::text, 'Unscheduled'),
          jsonb_build_object('old_post_date', OLD.post_date, 'new_post_date', NEW.post_date),
          'ce:item:' || NEW.id::text || ':date:' || v_now_ts
        ) RETURNING id INTO v_ce_id;

        FOR v_rec IN SELECT unnest(v_affected_users) AS uid LOOP
          IF v_rec.uid IS DISTINCT FROM v_actor_id THEN
            INSERT INTO public.notifications (
              user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
            ) VALUES (
              v_rec.uid, v_ce_id, 'Item Post Date Changed',
              v_actor_name || ' changed post date of "' || v_target_title || '" to ' || COALESCE(NEW.post_date::text, 'Unscheduled'),
              'item_date_changed', 'item', NEW.id, '/#item-' || NEW.id::text
            ) ON CONFLICT (user_id, change_event_id) DO NOTHING;
          END IF;
        END LOOP;
      END IF;
    END IF;

    -- Track brief change (with 10-minute autosave coalescing for unacknowledged change events)
    IF OLD.brief IS DISTINCT FROM NEW.brief THEN
      -- Record activity event always
      INSERT INTO public.activity_events (
        event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
      ) VALUES (
        'brief_updated', 'item', NEW.id, v_actor_id, v_actor_name,
        v_actor_name || ' updated the creative brief for "' || v_target_title || '"',
        jsonb_build_object('item_id', NEW.id),
        'act:item:' || NEW.id::text || ':brief:' || v_now_ts
      );

      IF array_length(v_affected_users, 1) > 0 THEN
        -- Check for unacknowledged change event within last 10 minutes by same actor
        SELECT ce.id INTO v_existing_ce_id
        FROM public.change_events ce
        WHERE ce.entity_type = 'item'
          AND ce.entity_id = NEW.id
          AND ce.field_name = 'brief'
          AND ce.actor_id = v_actor_id
          AND ce.created_at >= (now() - interval '10 minutes')
          AND NOT EXISTS (
            SELECT 1 FROM public.change_acknowledgements ca WHERE ca.change_event_id = ce.id
          )
        ORDER BY ce.created_at DESC
        LIMIT 1;

        IF v_existing_ce_id IS NOT NULL THEN
          -- Coalesce: update the existing unacknowledged change event rather than creating duplicate notifications
          UPDATE public.change_events
          SET new_value = NEW.brief,
              metadata = jsonb_build_object('item_id', NEW.id, 'coalesced', true)
          WHERE id = v_existing_ce_id;
        ELSE
          INSERT INTO public.change_events (
            entity_type, entity_id, change_type, field_name, old_value, new_value,
            actor_id, actor_name, affected_user_ids, summary, metadata, dedup_key
          ) VALUES (
            'item', NEW.id, 'item_brief_changed', 'brief', OLD.brief, NEW.brief,
            v_actor_id, v_actor_name, v_affected_users,
            v_actor_name || ' updated creative brief for "' || v_target_title || '"',
            jsonb_build_object('item_id', NEW.id),
            'ce:item:' || NEW.id::text || ':brief:' || v_now_ts
          ) RETURNING id INTO v_ce_id;

          FOR v_rec IN SELECT unnest(v_affected_users) AS uid LOOP
            IF v_rec.uid IS DISTINCT FROM v_actor_id THEN
              INSERT INTO public.notifications (
                user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
              ) VALUES (
                v_rec.uid, v_ce_id, 'Creative Brief Updated',
                v_actor_name || ' updated creative brief for "' || v_target_title || '"',
                'item_brief_changed', 'item', NEW.id, '/#item-' || NEW.id::text
              ) ON CONFLICT (user_id, change_event_id) DO NOTHING;
            END IF;
          END LOOP;
        END IF;
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_item_change_tracking ON public.items;
CREATE TRIGGER trg_item_change_tracking
  AFTER INSERT OR UPDATE ON public.items
  FOR EACH ROW EXECUTE FUNCTION public.handle_item_change_tracking();

CREATE OR REPLACE FUNCTION public.handle_lead_change_tracking()
RETURNS TRIGGER AS $$
DECLARE
  v_actor_id UUID;
  v_actor_name TEXT := 'System';
  v_target_name TEXT;
  v_affected_users UUID[] := '{}';
  v_admin_users UUID[] := '{}';
  v_rec RECORD;
  v_ce_id UUID;
  v_now_ts TEXT;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NOT NULL THEN
    SELECT COALESCE(full_name, 'Team Member') INTO v_actor_name
    FROM public.profiles WHERE id = v_actor_id;
  END IF;

  v_target_name := COALESCE(NEW.name, 'Unnamed Lead');
  v_now_ts := to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS');

  -- Retrieve active admin user IDs for escalation / hold notifications
  SELECT array_agg(id) INTO v_admin_users
  FROM public.profiles 
  WHERE role = 'admin' AND is_active = true;
  IF v_admin_users IS NULL THEN v_admin_users := '{}'; END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.owner_id IS NOT NULL THEN
      v_affected_users := array_append(v_affected_users, NEW.owner_id);
    END IF;

    INSERT INTO public.activity_events (
      event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
    ) VALUES (
      'lead_created', 'lead', NEW.id, v_actor_id, v_actor_name,
      v_actor_name || ' captured lead "' || v_target_name || '" (' || COALESCE(NEW.source, 'Direct') || ')',
      jsonb_build_object(
        'name', NEW.name,
        'source', NEW.source,
        'status', NEW.status,
        'owner_id', NEW.owner_id
      ),
      'act:lead:' || NEW.id::text || ':created:' || v_now_ts
    );

    IF array_length(v_affected_users, 1) > 0 THEN
      INSERT INTO public.change_events (
        entity_type, entity_id, change_type, field_name, old_value, new_value,
        actor_id, actor_name, affected_user_ids, summary, metadata, dedup_key
      ) VALUES (
        'lead', NEW.id, 'lead_created', 'lead', NULL, v_target_name,
        v_actor_id, v_actor_name, v_affected_users,
        v_actor_name || ' captured lead "' || v_target_name || '"',
        jsonb_build_object('lead_id', NEW.id, 'name', NEW.name),
        'ce:lead:' || NEW.id::text || ':created:' || v_now_ts
      ) RETURNING id INTO v_ce_id;

      FOR v_rec IN SELECT unnest(v_affected_users) AS uid LOOP
        IF v_rec.uid IS DISTINCT FROM v_actor_id THEN
          INSERT INTO public.notifications (
            user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
          ) VALUES (
            v_rec.uid, v_ce_id, 'New Lead Assigned',
            v_actor_name || ' assigned lead "' || v_target_name || '" to you.',
            'lead_created', 'lead', NEW.id, '/#leads'
          ) ON CONFLICT (user_id, change_event_id) DO NOTHING;
        END IF;
      END LOOP;
    END IF;

    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  IF TG_OP = 'UPDATE' THEN
    IF OLD.owner_id IS NOT NULL THEN
      v_affected_users := array_append(v_affected_users, OLD.owner_id);
    END IF;
    IF NEW.owner_id IS NOT NULL AND NEW.owner_id <> ALL(v_affected_users) THEN
      v_affected_users := array_append(v_affected_users, NEW.owner_id);
    END IF;

    -- Track status change (including On Hold transitions)
    IF OLD.status IS DISTINCT FROM NEW.status THEN
      INSERT INTO public.activity_events (
        event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
      ) VALUES (
        'lead_status_changed', 'lead', NEW.id, v_actor_id, v_actor_name,
        v_actor_name || ' updated lead "' || v_target_name || '" status from ' || COALESCE(OLD.status, 'None') || ' to ' || COALESCE(NEW.status, 'None'),
        jsonb_build_object(
          'old_status', OLD.status,
          'new_status', NEW.status,
          'hold_reason', NEW.hold_reason,
          'resume_date', NEW.resume_date,
          'follow_up', NEW.follow_up
        ),
        'act:lead:' || NEW.id::text || ':status:' || v_now_ts
      );

      -- Recipients for status change: owner; plus admins if status transitions to On Hold / On hold
      DECLARE
        v_status_recipients UUID[] := v_affected_users;
      BEGIN
        IF NEW.status IN ('On Hold', 'On hold') THEN
          SELECT array_agg(DISTINCT uid) INTO v_status_recipients
          FROM unnest(array_cat(v_status_recipients, v_admin_users)) AS uid;
        END IF;

        IF array_length(v_status_recipients, 1) > 0 THEN
          INSERT INTO public.change_events (
            entity_type, entity_id, change_type, field_name, old_value, new_value,
            actor_id, actor_name, affected_user_ids, summary, metadata, dedup_key
          ) VALUES (
            'lead', NEW.id, 'lead_status_changed', 'status', OLD.status, NEW.status,
            v_actor_id, v_actor_name, v_status_recipients,
            v_actor_name || ' changed status of lead "' || v_target_name || '" to ' || COALESCE(NEW.status, 'None'),
            jsonb_build_object(
              'old_status', OLD.status,
              'new_status', NEW.status,
              'hold_reason', NEW.hold_reason,
              'resume_date', NEW.resume_date
            ),
            'ce:lead:' || NEW.id::text || ':status:' || v_now_ts
          ) RETURNING id INTO v_ce_id;

          FOR v_rec IN SELECT unnest(v_status_recipients) AS uid LOOP
            IF v_rec.uid IS DISTINCT FROM v_actor_id THEN
              INSERT INTO public.notifications (
                user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
              ) VALUES (
                v_rec.uid, v_ce_id, 'Lead Status Updated',
                v_actor_name || ' changed status of lead "' || v_target_name || '" to ' || COALESCE(NEW.status, 'None'),
                'lead_status_changed', 'lead', NEW.id, '/#leads'
              ) ON CONFLICT (user_id, change_event_id) DO NOTHING;
            END IF;
          END LOOP;
        END IF;
      END;
    END IF;

    -- Track owner change
    IF OLD.owner_id IS DISTINCT FROM NEW.owner_id THEN
      INSERT INTO public.activity_events (
        event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
      ) VALUES (
        'lead_owner_changed', 'lead', NEW.id, v_actor_id, v_actor_name,
        v_actor_name || ' reassigned lead "' || v_target_name || '"',
        jsonb_build_object('old_owner_id', OLD.owner_id, 'new_owner_id', NEW.owner_id),
        'act:lead:' || NEW.id::text || ':owner:' || v_now_ts
      );

      IF array_length(v_affected_users, 1) > 0 THEN
        INSERT INTO public.change_events (
          entity_type, entity_id, change_type, field_name, old_value, new_value,
          actor_id, actor_name, affected_user_ids, summary, metadata, dedup_key
        ) VALUES (
          'lead', NEW.id, 'lead_owner_changed', 'owner_id', OLD.owner_id::text, NEW.owner_id::text,
          v_actor_id, v_actor_name, v_affected_users,
          v_actor_name || ' reassigned lead "' || v_target_name || '"',
          jsonb_build_object('old_owner_id', OLD.owner_id, 'new_owner_id', NEW.owner_id),
          'ce:lead:' || NEW.id::text || ':owner:' || v_now_ts
        ) RETURNING id INTO v_ce_id;

        IF NEW.owner_id IS NOT NULL AND NEW.owner_id IS DISTINCT FROM v_actor_id THEN
          INSERT INTO public.notifications (
            user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
          ) VALUES (
            NEW.owner_id, v_ce_id, 'Lead Assigned to You',
            v_actor_name || ' reassigned lead "' || v_target_name || '" to you.',
            'lead_assigned', 'lead', NEW.id, '/#leads'
          ) ON CONFLICT (user_id, change_event_id) DO NOTHING;
        END IF;
      END IF;
    END IF;

    -- Track follow-up / resume date adjustments (Mandatory for acknowledgement workflow)
    IF OLD.follow_up IS DISTINCT FROM NEW.follow_up OR OLD.resume_date IS DISTINCT FROM NEW.resume_date THEN
      INSERT INTO public.activity_events (
        event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
      ) VALUES (
        'lead_date_changed', 'lead', NEW.id, v_actor_id, v_actor_name,
        v_actor_name || ' updated schedule for lead "' || v_target_name || '"',
        jsonb_build_object(
          'old_follow_up', OLD.follow_up,
          'new_follow_up', NEW.follow_up,
          'old_resume_date', OLD.resume_date,
          'new_resume_date', NEW.resume_date
        ),
        'act:lead:' || NEW.id::text || ':date:' || v_now_ts
      );

      DECLARE
        v_reschedule_recipients UUID[];
      BEGIN
        SELECT array_agg(DISTINCT uid) INTO v_reschedule_recipients
        FROM unnest(array_cat(v_affected_users, v_admin_users)) AS uid;

        IF array_length(v_reschedule_recipients, 1) > 0 THEN
          INSERT INTO public.change_events (
            entity_type, entity_id, change_type, field_name, old_value, new_value,
            actor_id, actor_name, affected_user_ids, summary, metadata, dedup_key
          ) VALUES (
            'lead', NEW.id, 'lead_rescheduled', 'follow_up', OLD.follow_up::text, NEW.follow_up::text,
            v_actor_id, v_actor_name, v_reschedule_recipients,
            v_actor_name || ' rescheduled lead "' || v_target_name || '"',
            jsonb_build_object('resume_date', NEW.resume_date, 'follow_up', NEW.follow_up),
            'ce:lead:' || NEW.id::text || ':date:' || v_now_ts
          ) RETURNING id INTO v_ce_id;

          FOR v_rec IN SELECT unnest(v_reschedule_recipients) AS uid LOOP
            IF v_rec.uid IS DISTINCT FROM v_actor_id THEN
              INSERT INTO public.notifications (
                user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
              ) VALUES (
                v_rec.uid, v_ce_id, 'Lead Rescheduled',
                v_actor_name || ' rescheduled lead "' || v_target_name || '"',
                'lead_rescheduled', 'lead', NEW.id, '/#leads'
              ) ON CONFLICT (user_id, change_event_id) DO NOTHING;
            END IF;
          END LOOP;
        END IF;
      END;
    END IF;

    -- Track hold reason adjustments
    IF OLD.hold_reason IS DISTINCT FROM NEW.hold_reason THEN
      INSERT INTO public.activity_events (
        event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
      ) VALUES (
        'lead_hold_reason_changed', 'lead', NEW.id, v_actor_id, v_actor_name,
        v_actor_name || ' updated hold reason for lead "' || v_target_name || '"',
        jsonb_build_object('old_reason', OLD.hold_reason, 'new_reason', NEW.hold_reason),
        'act:lead:' || NEW.id::text || ':hold_reason:' || v_now_ts
      );
    END IF;

    RETURN NEW;
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_lead_change_tracking ON public.leads;
CREATE TRIGGER trg_lead_change_tracking
  AFTER INSERT OR UPDATE ON public.leads
  FOR EACH ROW EXECUTE FUNCTION public.handle_lead_change_tracking();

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
      'entity_id', v_entity_id,
      'body_preview', LEFT(NEW.body, 100)
    ),
    'act:comment:' || NEW.id::text || ':added:' || v_now_ts
  );

  IF v_affected_user IS NOT NULL AND v_affected_user IS DISTINCT FROM NEW.author_id THEN
    INSERT INTO public.notifications (
      user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
    ) VALUES (
      v_affected_user, NULL, 'New Comment',
      v_actor_name || ' commented on "' || v_parent_title || '": ' || LEFT(NEW.body, 80),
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
  SELECT c.id, c.item_id, c.lead_id, c.author_id, c.body, COALESCE(p.full_name, 'Team Member') AS author_name
  INTO v_comment
  FROM public.item_comments c
  LEFT JOIN public.profiles p ON p.id = c.author_id
  WHERE c.id = NEW.comment_id;

  IF NOT FOUND THEN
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
      v_actor_name || ' mentioned you in a comment on "' || v_target_title || '": ' || LEFT(v_comment.body, 80),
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
-- 12. GRANT PERMISSIONS TO authenticated AND service_role
-- ************************************************************

GRANT SELECT, INSERT, UPDATE, DELETE ON public.item_comments TO authenticated;
GRANT ALL ON public.item_comments TO service_role;

GRANT SELECT, INSERT, DELETE ON public.comment_mentions TO authenticated;
GRANT ALL ON public.comment_mentions TO service_role;

GRANT SELECT ON public.activity_events TO authenticated;
GRANT ALL ON public.activity_events TO service_role;

GRANT SELECT ON public.change_events TO authenticated;
GRANT ALL ON public.change_events TO service_role;

GRANT SELECT, INSERT, DELETE ON public.change_acknowledgements TO authenticated;
GRANT ALL ON public.change_acknowledgements TO service_role;

GRANT SELECT, UPDATE, DELETE ON public.notifications TO authenticated;
GRANT ALL ON public.notifications TO service_role;


-- ************************************************************
-- 13. ENABLE SUPABASE REALTIME REPLICATION (WITH FIRST-APPLY METADATA TRACKING)
-- ************************************************************

-- Private insert-only metadata table capturing each table's pre-Phase-1 publication state.
-- RLS enabled & forced with zero client grants; re-applying never overwrites baseline records.
CREATE TABLE IF NOT EXISTS public._phase1_realtime_baseline (
  table_name    TEXT PRIMARY KEY,
  was_published BOOLEAN NOT NULL,
  added_by_p1   BOOLEAN NOT NULL,
  recorded_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public._phase1_realtime_baseline ENABLE ROW LEVEL SECURITY;
ALTER TABLE public._phase1_realtime_baseline FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public._phase1_realtime_baseline FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  v_table text;
  v_pub_exists boolean := false;
  v_puballtables boolean := false;
  v_already_published boolean := false;
  v_tables text[] := ARRAY[
    'item_comments',
    'comment_mentions',
    'activity_events',
    'change_events',
    'change_acknowledgements',
    'notifications'
  ];
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
    INTO v_pub_exists;

  IF v_pub_exists THEN
    SELECT puballtables INTO v_puballtables
    FROM pg_publication
    WHERE pubname = 'supabase_realtime';
  END IF;

  IF NOT v_pub_exists THEN
    FOREACH v_table IN ARRAY v_tables
    LOOP
      INSERT INTO public._phase1_realtime_baseline (table_name, was_published, added_by_p1)
      VALUES (v_table, false, false)
      ON CONFLICT (table_name) DO NOTHING;
    END LOOP;
    RAISE NOTICE 'Publication supabase_realtime not found; recorded unpublished baseline state without modifying publication.';
  ELSIF v_puballtables THEN
    FOREACH v_table IN ARRAY v_tables
    LOOP
      INSERT INTO public._phase1_realtime_baseline (table_name, was_published, added_by_p1)
      VALUES (v_table, true, false)
      ON CONFLICT (table_name) DO NOTHING;
    END LOOP;
    RAISE NOTICE 'Publication supabase_realtime is FOR ALL TABLES; recorded baseline without ALTER PUBLICATION ADD TABLE.';
  ELSE
    FOREACH v_table IN ARRAY v_tables
    LOOP
      SELECT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = v_table
      ) INTO v_already_published;

      IF NOT v_already_published THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', v_table);
      END IF;

      -- Insert-only: ON CONFLICT DO NOTHING ensures re-application never overwrites first-apply state
      INSERT INTO public._phase1_realtime_baseline (table_name, was_published, added_by_p1)
      VALUES (v_table, v_already_published, NOT v_already_published)
      ON CONFLICT (table_name) DO NOTHING;
    END LOOP;
  END IF;
END;
$$;
