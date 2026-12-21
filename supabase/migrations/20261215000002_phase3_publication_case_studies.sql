-- ============================================================================
-- Phase 3 — Publication Confirmation & Case Studies
-- 1. actual_published_at, confirmed_by, published_url on public.items
-- 2. Append-only public.item_url_history
-- 3. public.case_studies referencing items(id) UNIQUE(source_item_id)
-- ============================================================================

ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS actual_published_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS confirmed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS published_url TEXT;

-- Append-only URL history for published items and post-publish corrections
CREATE TABLE IF NOT EXISTS public.item_url_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id UUID NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  published_url TEXT NOT NULL,
  reason TEXT,
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_item_url_history_item_id
  ON public.item_url_history(item_id, created_at DESC);

ALTER TABLE public.item_url_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "item_url_history_select_member" ON public.item_url_history;
CREATE POLICY "item_url_history_select_member"
  ON public.item_url_history FOR SELECT
  TO authenticated
  USING (public.is_member());

DROP POLICY IF EXISTS "item_url_history_insert_editor" ON public.item_url_history;
CREATE POLICY "item_url_history_insert_editor"
  ON public.item_url_history FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_member() AND public.user_role() IN ('admin', 'editor')
    AND (actor_id IS NULL OR actor_id = auth.uid())
  );

-- Separate case_studies table referencing items(id) UNIQUE(source_item_id)
CREATE TABLE IF NOT EXISTS public.case_studies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_item_id UUID NOT NULL UNIQUE REFERENCES public.items(id) ON DELETE RESTRICT,
  challenge TEXT NOT NULL DEFAULT '',
  execution TEXT NOT NULL DEFAULT '',
  outcome_summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.case_studies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "case_studies_select_member" ON public.case_studies;
CREATE POLICY "case_studies_select_member"
  ON public.case_studies FOR SELECT
  TO authenticated
  USING (public.is_member());

DROP POLICY IF EXISTS "case_studies_insert_editor" ON public.case_studies;
CREATE POLICY "case_studies_insert_editor"
  ON public.case_studies FOR INSERT
  TO authenticated
  WITH CHECK (public.is_member() AND public.user_role() IN ('admin', 'editor'));

DROP POLICY IF EXISTS "case_studies_update_editor" ON public.case_studies;
CREATE POLICY "case_studies_update_editor"
  ON public.case_studies FOR UPDATE
  TO authenticated
  USING (public.is_member() AND public.user_role() IN ('admin', 'editor'))
  WITH CHECK (public.is_member() AND public.user_role() IN ('admin', 'editor'));

DROP POLICY IF EXISTS "case_studies_delete_admin" ON public.case_studies;
CREATE POLICY "case_studies_delete_admin"
  ON public.case_studies FOR DELETE
  TO authenticated
  USING (public.is_member() AND public.user_role() = 'admin');
