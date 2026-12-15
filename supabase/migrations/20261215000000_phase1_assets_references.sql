-- ============================================================
-- Aspire World Content Studio — Phase 1: Assets & Reference Library
-- Migration: 20261215000000_phase1_assets_references.sql
-- Scope:
--   1. External Google Drive link support on public.item_assets
--   2. Shared public.reference_library table + RLS
--   3. Optional relational link public.item_references.library_ref_id
-- ============================================================

-- 1. Extend public.item_assets for external links (non-destructive)
ALTER TABLE public.item_assets
  ADD COLUMN IF NOT EXISTS asset_type TEXT NOT NULL DEFAULT 'upload'
    CHECK (asset_type IN ('upload', 'external_link')),
  ADD COLUMN IF NOT EXISTS external_url TEXT,
  ADD COLUMN IF NOT EXISTS provider TEXT;

ALTER TABLE public.item_assets
  DROP CONSTRAINT IF EXISTS chk_item_assets_source_fields;

ALTER TABLE public.item_assets
  ADD CONSTRAINT chk_item_assets_source_fields
  CHECK (
    (asset_type = 'upload' AND storage_path IS NOT NULL AND length(trim(storage_path)) > 0)
    OR
    (asset_type = 'external_link' AND external_url IS NOT NULL AND length(trim(external_url)) > 0)
  );

-- 2. Shared Reference Library catalog
CREATE TABLE IF NOT EXISTS public.reference_library (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  label       TEXT        NOT NULL,
  url         TEXT        NOT NULL,
  ref_type    TEXT        NOT NULL DEFAULT 'Inspiration',
  pillar      TEXT        CHECK (pillar IN ('Proof', 'Behind the Scenes', 'Value', 'People', 'Offer', 'Festive')),
  instruction TEXT        NOT NULL DEFAULT '',
  created_by  UUID        REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reference_library_created_at
  ON public.reference_library(created_at DESC);

DROP TRIGGER IF EXISTS trg_reference_library_updated_at ON public.reference_library;
CREATE TRIGGER trg_reference_library_updated_at
  BEFORE UPDATE ON public.reference_library
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.reference_library ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "reference_library: select for members" ON public.reference_library;
CREATE POLICY "reference_library: select for members"
  ON public.reference_library FOR SELECT
  TO authenticated
  USING (public.is_member());

DROP POLICY IF EXISTS "reference_library: insert for admin/editor" ON public.reference_library;
CREATE POLICY "reference_library: insert for admin/editor"
  ON public.reference_library FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_member() AND
    public.user_role() IN ('admin', 'editor')
  );

DROP POLICY IF EXISTS "reference_library: update for admin/editor" ON public.reference_library;
CREATE POLICY "reference_library: update for admin/editor"
  ON public.reference_library FOR UPDATE
  TO authenticated
  USING (
    public.is_member() AND
    public.user_role() IN ('admin', 'editor')
  )
  WITH CHECK (
    public.is_member() AND
    public.user_role() IN ('admin', 'editor')
  );

DROP POLICY IF EXISTS "reference_library: delete for admin" ON public.reference_library;
CREATE POLICY "reference_library: delete for admin"
  ON public.reference_library FOR DELETE
  TO authenticated
  USING (
    public.is_member() AND
    public.user_role() = 'admin'
  );

REVOKE ALL ON TABLE public.reference_library FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.reference_library TO authenticated;
GRANT ALL ON TABLE public.reference_library TO service_role;

-- 3. Link item_references to shared reference_library (optional, preserves ad-hoc refs)
ALTER TABLE public.item_references
  ADD COLUMN IF NOT EXISTS library_ref_id UUID REFERENCES public.reference_library(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_item_references_item_library
  ON public.item_references(item_id, library_ref_id)
  WHERE library_ref_id IS NOT NULL;
