-- ============================================================================
-- Phase 2 — Publishing Lifecycle Foundation
-- 1. Extensible public.content_types registry (replaces hardcoded CHECK on items)
-- 2. 'Publishing Failed' status + scheduling/timezone/publisher columns on items
-- 3. Append-only public.item_schedule_history
-- 4. Parent content & contributor readiness table public.item_tasks
-- ============================================================================

-- 1. Extensible content_types registry
CREATE TABLE IF NOT EXISTS public.content_types (
  slug TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  default_checklist JSONB NOT NULL DEFAULT '[]'::jsonb,
  requires_published_url BOOLEAN NOT NULL DEFAULT true,
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.content_types ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "content_types_select_member" ON public.content_types;
CREATE POLICY "content_types_select_member"
  ON public.content_types FOR SELECT
  TO authenticated
  USING (public.is_member());

DROP POLICY IF EXISTS "content_types_insert_admin" ON public.content_types;
CREATE POLICY "content_types_insert_admin"
  ON public.content_types FOR INSERT
  TO authenticated
  WITH CHECK (public.is_member() AND public.user_role() = 'admin');

DROP POLICY IF EXISTS "content_types_update_admin" ON public.content_types;
CREATE POLICY "content_types_update_admin"
  ON public.content_types FOR UPDATE
  TO authenticated
  USING (public.is_member() AND public.user_role() = 'admin')
  WITH CHECK (public.is_member() AND public.user_role() = 'admin');

DROP POLICY IF EXISTS "content_types_delete_admin" ON public.content_types;
CREATE POLICY "content_types_delete_admin"
  ON public.content_types FOR DELETE
  TO authenticated
  USING (public.is_member() AND public.user_role() = 'admin');

INSERT INTO public.content_types (slug, label, requires_published_url, sort_order)
VALUES
  ('Reel', 'Reel', true, 1),
  ('Post', 'Post', true, 2),
  ('Carousel', 'Carousel', true, 3),
  ('Story', 'Story', false, 4),
  ('Story series', 'Story series', false, 5),
  ('Festival Creative', 'Festival Creative', true, 6),
  ('Feed Video', 'Feed Video', true, 7),
  ('UGC Video', 'UGC Video', true, 8)
ON CONFLICT (slug) DO NOTHING;

-- Drop any legacy CHECK constraint on public.items.content_type and link FK to content_types
DO $$
DECLARE
  v_con_name TEXT;
BEGIN
  FOR v_con_name IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'items'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%content_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.items DROP CONSTRAINT IF EXISTS %I', v_con_name);
  END LOOP;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'items'
      AND c.conname = 'items_content_type_fkey'
  ) THEN
    ALTER TABLE public.items
      ADD CONSTRAINT items_content_type_fkey
      FOREIGN KEY (content_type)
      REFERENCES public.content_types(slug)
      ON UPDATE CASCADE;
  END IF;
END $$;

-- 2. Formalize 'Publishing Failed' in items_status_check + add scheduling columns
ALTER TABLE public.items
  DROP CONSTRAINT IF EXISTS items_status_check;

ALTER TABLE public.items
  ADD CONSTRAINT items_status_check
  CHECK (status IN (
    'Idea',
    'Briefed',
    'In Design/Edit',
    'In Review',
    'Approved',
    'Scheduled',
    'Posted',
    'Publishing Failed',
    'Cancelled'
  ));

ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS scheduled_timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  ADD COLUMN IF NOT EXISTS scheduling_method TEXT,
  ADD COLUMN IF NOT EXISTS publisher_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS publishing_failure_reason TEXT;

ALTER TABLE public.items
  DROP CONSTRAINT IF EXISTS items_scheduling_method_check;

ALTER TABLE public.items
  ADD CONSTRAINT items_scheduling_method_check
  CHECK (
    scheduling_method IS NULL
    OR scheduling_method IN ('meta_business_suite', 'external_scheduler', 'manual', 'studio_api')
  );

-- 3. Append-only public.item_schedule_history
CREATE TABLE IF NOT EXISTS public.item_schedule_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id UUID NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  scheduled_at TIMESTAMPTZ NOT NULL,
  scheduled_timezone TEXT NOT NULL,
  scheduling_method TEXT NOT NULL CHECK (
    scheduling_method IN ('meta_business_suite', 'external_scheduler', 'manual', 'studio_api')
  ),
  publisher_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  reason TEXT,
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_item_schedule_history_item_id
  ON public.item_schedule_history(item_id, created_at DESC);

ALTER TABLE public.item_schedule_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "item_schedule_history_select_member" ON public.item_schedule_history;
CREATE POLICY "item_schedule_history_select_member"
  ON public.item_schedule_history FOR SELECT
  TO authenticated
  USING (public.is_member());

DROP POLICY IF EXISTS "item_schedule_history_insert_member" ON public.item_schedule_history;
CREATE POLICY "item_schedule_history_insert_member"
  ON public.item_schedule_history FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_member() AND public.user_role() IN ('admin', 'editor')
    AND (actor_id IS NULL OR actor_id = auth.uid())
  );

-- 4. Parent content & contributor readiness table public.item_tasks
CREATE TABLE IF NOT EXISTS public.item_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id UUID NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  role_label TEXT NOT NULL,
  assignee_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'done', 'skipped')),
  is_required BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_item_tasks_item_id
  ON public.item_tasks(item_id, sort_order ASC, created_at ASC);

ALTER TABLE public.item_tasks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "item_tasks_select_member" ON public.item_tasks;
CREATE POLICY "item_tasks_select_member"
  ON public.item_tasks FOR SELECT
  TO authenticated
  USING (public.is_member());

DROP POLICY IF EXISTS "item_tasks_insert_editor" ON public.item_tasks;
CREATE POLICY "item_tasks_insert_editor"
  ON public.item_tasks FOR INSERT
  TO authenticated
  WITH CHECK (public.is_member() AND public.user_role() IN ('admin', 'editor'));

DROP POLICY IF EXISTS "item_tasks_update_editor" ON public.item_tasks;
CREATE POLICY "item_tasks_update_editor"
  ON public.item_tasks FOR UPDATE
  TO authenticated
  USING (public.is_member() AND public.user_role() IN ('admin', 'editor'))
  WITH CHECK (public.is_member() AND public.user_role() IN ('admin', 'editor'));

DROP POLICY IF EXISTS "item_tasks_delete_editor" ON public.item_tasks;
CREATE POLICY "item_tasks_delete_editor"
  ON public.item_tasks FOR DELETE
  TO authenticated
  USING (public.is_member() AND public.user_role() IN ('admin', 'editor'));
