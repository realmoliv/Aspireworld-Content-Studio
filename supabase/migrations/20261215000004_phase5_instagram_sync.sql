-- ============================================================================
-- Phase 5 — Automated Instagram Graph API (v21.0) Metrics Sync
-- 1. Add ig_media_id, metrics_sync_status, metrics_last_synced_at, metrics_sync_error on public.items
-- 2. Partial index for scheduled cron sync of Posted items with published_url
-- ============================================================================

ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS ig_media_id TEXT,
  ADD COLUMN IF NOT EXISTS metrics_sync_status TEXT,
  ADD COLUMN IF NOT EXISTS metrics_last_synced_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS metrics_sync_error TEXT;

ALTER TABLE public.items
  DROP CONSTRAINT IF EXISTS items_metrics_sync_status_check;

ALTER TABLE public.items
  ADD CONSTRAINT items_metrics_sync_status_check
  CHECK (
    metrics_sync_status IS NULL
    OR metrics_sync_status IN ('idle', 'syncing', 'synced', 'error', 'not_configured')
  );

CREATE INDEX IF NOT EXISTS idx_items_posted_ig_sync
  ON public.items(status, actual_published_at DESC)
  WHERE status = 'Posted' AND published_url IS NOT NULL;
