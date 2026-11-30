-- ============================================================
-- Rollback for 20261130000000_g1_accountability.sql
-- Restores schema cleanly to Phase 1 post-hardening state.
-- ============================================================

-- 1. Drop views
DROP VIEW IF EXISTS public.member_score_totals;
DROP VIEW IF EXISTS public.item_accountability_summary;

-- 2. Drop G1a RPCs & triggers
REVOKE ALL ON FUNCTION public.record_overdue_events(DATE) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.record_overdue_events(DATE);

REVOKE ALL ON FUNCTION public.submit_item_delay_revision(UUID, TEXT, DATE) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.submit_item_delay_revision(UUID, TEXT, DATE);

REVOKE ALL ON FUNCTION public.excuse_item_delay(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.excuse_item_delay(UUID, TEXT);

REVOKE ALL ON FUNCTION public.admin_reverse_score_entry(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.admin_reverse_score_entry(UUID, TEXT);

REVOKE ALL ON FUNCTION public.admin_adjust_score(UUID, INTEGER, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.admin_adjust_score(UUID, INTEGER, TEXT, UUID, TEXT);

REVOKE ALL ON FUNCTION public._is_trusted_backend_context() FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public._is_trusted_backend_context();

DROP TRIGGER IF EXISTS trg_items_accountability_events ON public.items;
DROP FUNCTION IF EXISTS public.handle_item_accountability_events();

DROP TRIGGER IF EXISTS trg_items_deadline_immutability ON public.items;
DROP FUNCTION IF EXISTS public.protect_item_deadline_immutability();

DROP TRIGGER IF EXISTS trg_protect_score_ledger ON public.score_ledger;
DROP TRIGGER IF EXISTS trg_protect_delay_events ON public.item_delay_events;
DROP TRIGGER IF EXISTS trg_protect_delay_revisions ON public.item_delay_revisions;
DROP TRIGGER IF EXISTS trg_protect_delay_excuses ON public.item_delay_excuses;
DROP FUNCTION IF EXISTS public.prevent_append_only_mutation();

DROP TRIGGER IF EXISTS trg_protect_penalty_policy_audit ON public.penalty_policies;
DROP TRIGGER IF EXISTS trg_penalty_policies_updated_at ON public.penalty_policies;
DROP FUNCTION IF EXISTS public.protect_penalty_policy_audit();

-- 3. Restore activity_events policy & constraint BEFORE dropping score_ledger (policy references score_ledger)
DELETE FROM public.activity_events WHERE entity_type = 'score';

DROP POLICY IF EXISTS "activity: select scoped" ON public.activity_events;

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

ALTER TABLE public.activity_events
  DROP CONSTRAINT IF EXISTS activity_events_entity_type_check;

ALTER TABLE public.activity_events
  ADD CONSTRAINT activity_events_entity_type_check
  CHECK (entity_type IN ('item', 'lead', 'comment', 'asset', 'system'));

-- 4. Drop G1a tables in dependency order
DROP TABLE IF EXISTS public.item_delay_excuses;
DROP TABLE IF EXISTS public.score_ledger;
DROP TABLE IF EXISTS public.item_delay_revisions;
DROP TABLE IF EXISTS public.item_delay_events;
DROP TABLE IF EXISTS public.penalty_policies;

-- 5. Restore public.items columns and status constraint
DROP INDEX IF EXISTS public.idx_items_due_date_open;

UPDATE public.items
SET status = 'Idea'
WHERE status = 'Cancelled';

ALTER TABLE public.items
  DROP CONSTRAINT IF EXISTS items_status_check;

ALTER TABLE public.items
  ADD CONSTRAINT items_status_check
  CHECK (status IN (
    'Idea', 'Briefed', 'In Design/Edit',
    'In Review', 'Approved', 'Scheduled', 'Posted'
  ));

ALTER TABLE public.items
  DROP COLUMN IF EXISTS cancelled_at,
  DROP COLUMN IF EXISTS completed_at,
  DROP COLUMN IF EXISTS original_due_date,
  DROP COLUMN IF EXISTS due_date;

