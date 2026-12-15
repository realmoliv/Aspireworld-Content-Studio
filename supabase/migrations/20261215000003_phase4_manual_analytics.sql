-- ============================================================================
-- Phase 4 — Manual Analytics (append-only, NULL-preserving snapshots)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.item_metric_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id UUID NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'meta_graph_api')),
  captured_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  captured_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  notes TEXT,
  views INTEGER CHECK (views IS NULL OR views >= 0),
  reach INTEGER CHECK (reach IS NULL OR reach >= 0),
  likes INTEGER CHECK (likes IS NULL OR likes >= 0),
  comments_count INTEGER CHECK (comments_count IS NULL OR comments_count >= 0),
  shares INTEGER CHECK (shares IS NULL OR shares >= 0),
  saves INTEGER CHECK (saves IS NULL OR saves >= 0),
  profile_visits INTEGER CHECK (profile_visits IS NULL OR profile_visits >= 0),
  follows INTEGER CHECK (follows IS NULL OR follows >= 0),
  link_clicks INTEGER CHECK (link_clicks IS NULL OR link_clicks >= 0),
  avg_watch_time_sec NUMERIC(8,2) CHECK (avg_watch_time_sec IS NULL OR avg_watch_time_sec >= 0),
  CONSTRAINT chk_item_metric_snapshots_non_empty CHECK (
    views IS NOT NULL
    OR reach IS NOT NULL
    OR likes IS NOT NULL
    OR comments_count IS NOT NULL
    OR shares IS NOT NULL
    OR saves IS NOT NULL
    OR profile_visits IS NOT NULL
    OR follows IS NOT NULL
    OR link_clicks IS NOT NULL
    OR avg_watch_time_sec IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS idx_item_metric_snapshots_item_id
  ON public.item_metric_snapshots(item_id, captured_at DESC);

ALTER TABLE public.item_metric_snapshots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "item_metric_snapshots_select_member" ON public.item_metric_snapshots;
CREATE POLICY "item_metric_snapshots_select_member"
  ON public.item_metric_snapshots FOR SELECT
  TO authenticated
  USING (public.is_member());

DROP POLICY IF EXISTS "item_metric_snapshots_insert_editor" ON public.item_metric_snapshots;
CREATE POLICY "item_metric_snapshots_insert_editor"
  ON public.item_metric_snapshots FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_member() AND public.user_role() IN ('admin', 'editor')
    AND (captured_by IS NULL OR captured_by = auth.uid())
  );
