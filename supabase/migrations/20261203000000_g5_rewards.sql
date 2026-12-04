-- ============================================================
-- Aspire World Content Studio — G5.1 & G5.2 Rewards Foundation
-- Scope: Approval workflow (admin/reviewer, non-self), required
--        item size (no default), immutable approval history &
--        grandfathering, locked reward_rules, 50/50 creator/
--        assignee allocation, permanent ledger idempotency, and
--        dormant badge schema (weekly streaks & badge awarding
--        deferred to next phase).
-- Migration: 20261203000000_g5_rewards.sql
-- ============================================================

-- ************************************************************
-- 1. PRIVATE APPROVAL CAPABILITY TABLE
-- ************************************************************

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS private._g5_approval_tx_locks (
  txid       BIGINT      NOT NULL,
  item_id    UUID        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (txid, item_id)
);

REVOKE ALL ON TABLE private._g5_approval_tx_locks FROM PUBLIC, anon, authenticated, service_role;


-- ************************************************************
-- 2. ITEM COLUMNS & LEGACY GRANDFATHERING (NO DEFAULT SIZE)
-- ************************************************************

ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS size TEXT CHECK (size IN ('small', 'medium', 'large')),
  ADD COLUMN IF NOT EXISTS submitted_for_review_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES public.profiles(id),
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS has_been_approved_once BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS approval_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS current_approval_event_id UUID,
  ADD COLUMN IF NOT EXISTS is_legacy_approved BOOLEAN NOT NULL DEFAULT false;

-- Grandfather existing Approved, Scheduled, and Posted items without retroactive rewards.
UPDATE public.items
SET has_been_approved_once = true,
    is_legacy_approved = true
WHERE status IN ('Approved', 'Scheduled', 'Posted')
  AND (has_been_approved_once = false OR is_legacy_approved = false);


-- ************************************************************
-- 3. IMMUTABLE APPROVAL EVENT AUDIT TRAIL
-- ************************************************************

CREATE TABLE IF NOT EXISTS public.item_approval_events (
  id                               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id                          UUID        NOT NULL REFERENCES public.items(id) ON DELETE RESTRICT,
  approver_id                      UUID        NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  approver_name_snapshot           TEXT        NOT NULL,
  assignee_id_snapshot             UUID        NOT NULL,
  created_by_snapshot              UUID        NOT NULL,
  size_snapshot                    TEXT        NOT NULL CHECK (size_snapshot IN ('small', 'medium', 'large')),
  due_date_snapshot                DATE,
  submitted_for_review_at_snapshot TIMESTAMPTZ NOT NULL,
  approved_at                      TIMESTAMPTZ NOT NULL DEFAULT now(),
  approval_seq                     INTEGER     NOT NULL CHECK (approval_seq >= 1),
  is_first_approval                BOOLEAN     NOT NULL,
  is_on_time                       BOOLEAN     NOT NULL,
  reward_issued                    BOOLEAN     NOT NULL,
  reward_skip_reason               TEXT        CHECK (reward_skip_reason IS NULL OR reward_skip_reason IN ('rules_inactive', 'already_rewarded')),
  CONSTRAINT uq_item_approval_seq UNIQUE (item_id, approval_seq)
);

CREATE INDEX IF NOT EXISTS idx_item_approval_events_item
  ON public.item_approval_events(item_id, approval_seq DESC);

CREATE INDEX IF NOT EXISTS idx_item_approval_events_approver
  ON public.item_approval_events(approver_id, approved_at DESC);

DROP TRIGGER IF EXISTS trg_protect_item_approval_events ON public.item_approval_events;
CREATE TRIGGER trg_protect_item_approval_events
  BEFORE UPDATE OR DELETE ON public.item_approval_events
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();


-- ************************************************************
-- 4. LOCKED REWARD RULES (SEEDED INACTIVE, AUDITED ACTIVATION)
-- ************************************************************

CREATE TABLE IF NOT EXISTS public.reward_rules (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_key    TEXT        NOT NULL UNIQUE
                          CHECK (rule_key IN ('base_small', 'base_medium', 'base_large', 'ontime_bonus')),
  title       TEXT        NOT NULL,
  point_delta INTEGER     NOT NULL CHECK (point_delta > 0),
  description TEXT        NOT NULL DEFAULT '',
  is_active   BOOLEAN     NOT NULL DEFAULT false,
  created_by  UUID        REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by  UUID        REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.reward_rules (rule_key, title, point_delta, description, is_active)
VALUES
  ('base_small',   'Small Item Base Reward',  3, 'Base completion pool (3 pts) shared 50/50 between creator and assignee on first approval.', false),
  ('base_medium',  'Medium Item Base Reward', 5, 'Base completion pool (5 pts) shared 50/50 (creator floor, assignee remainder) on first approval.', false),
  ('base_large',   'Large Item Base Reward',  8, 'Base completion pool (8 pts) shared 50/50 between creator and assignee on first approval.', false),
  ('ontime_bonus', 'On-Time Submission Bonus', 2, 'Additional +2 pts shared 50/50 when submitted for review on or before due date (IST).', false)
ON CONFLICT (rule_key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.protect_reward_rules_immutability()
RETURNS TRIGGER AS $$
DECLARE
  v_uid UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'reward_rules rows cannot be deleted.';
  END IF;

  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'reward_rules is locked; new rules cannot be inserted after seeding.';
  END IF;

  -- TG_OP = 'UPDATE': only active workspace admins may toggle is_active; amounts & keys are immutable.
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT public.is_member() OR public.user_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only active workspace administrators can activate or deactivate reward rules.';
  END IF;

  IF NEW.rule_key IS DISTINCT FROM OLD.rule_key OR NEW.point_delta IS DISTINCT FROM OLD.point_delta THEN
    RAISE EXCEPTION 'Reward rule keys and point_delta values are immutable.';
  END IF;

  NEW.title := OLD.title;
  NEW.description := OLD.description;
  NEW.created_by := OLD.created_by;
  NEW.created_at := OLD.created_at;
  NEW.updated_by := v_uid;

  IF NEW.is_active IS DISTINCT FROM OLD.is_active THEN
    INSERT INTO public.activity_events (
      event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata
    ) VALUES (
      CASE WHEN NEW.is_active THEN 'reward_rule_activated' ELSE 'reward_rule_deactivated' END,
      'system',
      OLD.id,
      v_uid,
      COALESCE((SELECT full_name FROM public.profiles WHERE id = v_uid), 'Admin'),
      format('%s (%s) %s by admin', OLD.title, OLD.rule_key, CASE WHEN NEW.is_active THEN 'activated' ELSE 'deactivated' END),
      jsonb_build_object(
        'rule_key', OLD.rule_key,
        'point_delta', OLD.point_delta,
        'previous_is_active', OLD.is_active,
        'new_is_active', NEW.is_active
      )
    );
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_reward_rules_updated_at ON public.reward_rules;
CREATE TRIGGER trg_reward_rules_updated_at
  BEFORE UPDATE ON public.reward_rules
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_protect_reward_rules_audit ON public.reward_rules;
CREATE TRIGGER trg_protect_reward_rules_audit
  BEFORE INSERT OR UPDATE ON public.reward_rules
  FOR EACH ROW EXECUTE FUNCTION public.protect_penalty_policy_audit();

DROP TRIGGER IF EXISTS trg_protect_reward_rules_immutability ON public.reward_rules;
CREATE TRIGGER trg_protect_reward_rules_immutability
  BEFORE INSERT OR UPDATE OR DELETE ON public.reward_rules
  FOR EACH ROW EXECUTE FUNCTION public.protect_reward_rules_immutability();

REVOKE ALL ON FUNCTION public.protect_reward_rules_immutability() FROM PUBLIC, anon, authenticated, service_role;


-- ************************************************************
-- 5. DORMANT BADGE DEFINITIONS & MEMBER BADGES (DEFERRED LOGIC)
-- ************************************************************

CREATE TABLE IF NOT EXISTS public.badge_definitions (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  badge_key     TEXT        NOT NULL UNIQUE
                            CHECK (badge_key IN ('first_on_time', 'streak_5')),
  title         TEXT        NOT NULL,
  description   TEXT        NOT NULL DEFAULT '',
  is_repeatable BOOLEAN     NOT NULL DEFAULT false,
  is_active     BOOLEAN     NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.badge_definitions (badge_key, title, description, is_repeatable, is_active)
VALUES
  ('first_on_time', 'First On-Time Delivery', 'Dormant until badge awarding phase.', false, false),
  ('streak_5',      '5-Week Consistency Streak', 'Dormant until weekly consistency phase.', true, false)
ON CONFLICT (badge_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.member_badges (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id  UUID        NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  badge_id   UUID        NOT NULL REFERENCES public.badge_definitions(id) ON DELETE RESTRICT,
  period_key TEXT        NOT NULL DEFAULT 'lifetime',
  item_id    UUID        REFERENCES public.items(id) ON DELETE RESTRICT,
  metadata   JSONB       NOT NULL DEFAULT '{}'::jsonb,
  awarded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_member_badge_period UNIQUE (member_id, badge_id, period_key)
);

CREATE INDEX IF NOT EXISTS idx_member_badges_member
  ON public.member_badges(member_id, awarded_at DESC);

DROP TRIGGER IF EXISTS trg_protect_member_badges ON public.member_badges;
CREATE TRIGGER trg_protect_member_badges
  BEFORE UPDATE OR DELETE ON public.member_badges
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();


-- ************************************************************
-- 6. WORKFLOW PROTECTION, SUBMISSION TIMESTAMP & DELETE GUARD
-- ************************************************************

CREATE OR REPLACE FUNCTION public.protect_item_approval_and_workflow()
RETURNS TRIGGER AS $$
DECLARE
  v_has_lock BOOLEAN := false;
  v_is_reopen BOOLEAN := false;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IN ('Approved', 'Scheduled', 'Posted') THEN
      RAISE EXCEPTION 'Items cannot be inserted directly with status %.', NEW.status;
    END IF;
    IF NEW.approved_by IS NOT NULL
       OR NEW.approved_at IS NOT NULL
       OR NEW.current_approval_event_id IS NOT NULL
       OR COALESCE(NEW.has_been_approved_once, false)
       OR COALESCE(NEW.approval_count, 0) <> 0
       OR COALESCE(NEW.is_legacy_approved, false) THEN
      RAISE EXCEPTION 'Approval metadata cannot be supplied on item creation.';
    END IF;

    IF NEW.status = 'In Review' THEN
      NEW.submitted_for_review_at := now();
    ELSE
      NEW.submitted_for_review_at := NULL;
    END IF;

    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  IF NEW.is_legacy_approved IS DISTINCT FROM OLD.is_legacy_approved THEN
    -- Only reopening an existing legacy-approved item may clear is_legacy_approved.
    v_is_reopen := OLD.status IN ('Approved', 'Scheduled', 'Posted')
      AND NEW.status IN ('Idea', 'Briefed', 'In Design/Edit', 'In Review');
    IF NOT (v_is_reopen AND NEW.is_legacy_approved = false) THEN
      RAISE EXCEPTION 'is_legacy_approved cannot be modified directly.';
    END IF;
  END IF;

  v_is_reopen := OLD.status IN ('Approved', 'Scheduled', 'Posted')
    AND NEW.status IN ('Idea', 'Briefed', 'In Design/Edit', 'In Review');

  IF v_is_reopen THEN
    NEW.current_approval_event_id := NULL;
    NEW.is_legacy_approved := false;
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
    -- Preserve has_been_approved_once, approval_count, and item_approval_events permanently.
    NEW.has_been_approved_once := OLD.has_been_approved_once;
    NEW.approval_count := OLD.approval_count;
  END IF;

  -- Check capability lock when transitioning to Approved or touching protected approval fields.
  IF (NEW.status = 'Approved' AND OLD.status IS DISTINCT FROM 'Approved')
     OR (NOT v_is_reopen AND (
          NEW.approved_by IS DISTINCT FROM OLD.approved_by
          OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
          OR NEW.has_been_approved_once IS DISTINCT FROM OLD.has_been_approved_once
          OR NEW.approval_count IS DISTINCT FROM OLD.approval_count
          OR NEW.current_approval_event_id IS DISTINCT FROM OLD.current_approval_event_id
        )) THEN
    SELECT EXISTS (
      SELECT 1
      FROM private._g5_approval_tx_locks l
      WHERE l.txid = txid_current()
        AND l.item_id = NEW.id
    ) INTO v_has_lock;

    IF NOT v_has_lock THEN
      RAISE EXCEPTION 'Items can only be approved through approve_item(). Direct approval or metadata edits are prohibited.';
    END IF;
  END IF;

  -- Gate Scheduled / Posted transitions on active approval (or grandfathered legacy approval).
  IF NEW.status IN ('Scheduled', 'Posted') AND OLD.status IS DISTINCT FROM NEW.status THEN
    IF OLD.status NOT IN ('Approved', 'Scheduled', 'Posted')
       OR (OLD.current_approval_event_id IS NULL AND NOT OLD.is_legacy_approved) THEN
      RAISE EXCEPTION 'Item must be Approved via approve_item() before moving to %.', NEW.status;
    END IF;
  END IF;

  -- Manage submitted_for_review_at strictly on the server.
  IF NEW.status = 'In Review' AND OLD.status IS DISTINCT FROM 'In Review' THEN
    NEW.submitted_for_review_at := now();
  ELSIF NEW.status IN ('Idea', 'Briefed', 'In Design/Edit') THEN
    NEW.submitted_for_review_at := NULL;
  ELSIF NEW.submitted_for_review_at IS DISTINCT FROM OLD.submitted_for_review_at THEN
    RAISE EXCEPTION 'submitted_for_review_at is server-managed and cannot be edited directly.';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, private, pg_temp;

DROP TRIGGER IF EXISTS trg_01_protect_item_approval_and_workflow ON public.items;
CREATE TRIGGER trg_01_protect_item_approval_and_workflow
  BEFORE INSERT OR UPDATE ON public.items
  FOR EACH ROW EXECUTE FUNCTION public.protect_item_approval_and_workflow();

REVOKE ALL ON FUNCTION public.protect_item_approval_and_workflow() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.protect_item_deletion()
RETURNS TRIGGER AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.item_approval_events WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM public.score_ledger WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM public.item_delay_events WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM public.item_delay_revisions WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM public.member_badges WHERE item_id = OLD.id) THEN
    RAISE EXCEPTION 'Items with approval events, score ledger entries, delay history, or badges cannot be deleted; cancel the item instead.';
  END IF;

  RETURN OLD;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_protect_item_deletion ON public.items;
CREATE TRIGGER trg_protect_item_deletion
  BEFORE DELETE ON public.items
  FOR EACH ROW EXECUTE FUNCTION public.protect_item_deletion();

REVOKE ALL ON FUNCTION public.protect_item_deletion() FROM PUBLIC, anon, authenticated, service_role;


-- ************************************************************
-- 7. APPROVE_ITEM RPC (ADMIN OR REVIEWER, NON-SELF, FAIL-CLOSED)
-- ************************************************************

CREATE OR REPLACE FUNCTION public.approve_item(p_item_id UUID)
RETURNS TABLE (
  approval_event_id UUID,
  item_id           UUID,
  reward_issued     BOOLEAN,
  base_points       INTEGER,
  ontime_points     INTEGER
) AS $$
DECLARE
  v_uid           UUID;
  v_approver      RECORD;
  v_item          RECORD;
  v_rule_small    RECORD;
  v_rule_medium   RECORD;
  v_rule_large    RECORD;
  v_rule_ontime   RECORD;
  v_base_pool     INTEGER;
  v_ontime_pool   INTEGER := 0;
  v_is_first      BOOLEAN;
  v_rules_active  BOOLEAN;
  v_reward_issued BOOLEAN;
  v_skip_reason   TEXT;
  v_seq           INTEGER;
  v_submitted_ist DATE;
  v_is_on_time    BOOLEAN;
  v_event_id      UUID := gen_random_uuid();
  v_now           TIMESTAMPTZ := now();
  v_creator_base  INTEGER;
  v_assignee_base INTEGER;
  v_creator_ot    INTEGER;
  v_assignee_ot   INTEGER;
BEGIN
  -- Supplementary trigger-depth guard (lock table + privilege separation is primary).
  IF pg_trigger_depth() > 0 THEN
    RAISE EXCEPTION 'Nested trigger calls to approve_item() are prohibited.';
  END IF;

  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to approve items.';
  END IF;

  SELECT id, full_name, role, is_active
  INTO v_approver
  FROM public.profiles
  WHERE id = v_uid;

  IF NOT FOUND OR NOT COALESCE(v_approver.is_active, false) THEN
    RAISE EXCEPTION 'Active user profile is required to approve items.';
  END IF;

  IF v_approver.role NOT IN ('admin', 'reviewer') THEN
    RAISE EXCEPTION 'Only active admins or reviewers can approve items.';
  END IF;

  SELECT * INTO v_item
  FROM public.items
  WHERE id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Item not found.';
  END IF;

  IF v_item.status IS DISTINCT FROM 'In Review' THEN
    RAISE EXCEPTION 'Only items in "In Review" status can be approved (current status: %).', v_item.status;
  END IF;

  IF v_item.size IS NULL OR v_item.size NOT IN ('small', 'medium', 'large') THEN
    RAISE EXCEPTION 'Item size (small, medium, or large) must be set before approval.';
  END IF;

  IF v_item.created_by IS NULL THEN
    RAISE EXCEPTION 'Item creator is required before approval.';
  END IF;

  IF v_item.assignee_id IS NULL THEN
    RAISE EXCEPTION 'Item must have an assignee before approval.';
  END IF;

  IF v_item.assignee_id = v_uid THEN
    RAISE EXCEPTION 'Self-approval is prohibited: assignee cannot approve their own item.';
  END IF;

  IF v_item.submitted_for_review_at IS NULL THEN
    RAISE EXCEPTION 'Submission timestamp missing; move item into In Review cleanly before approving.';
  END IF;

  -- Fail closed if any required reward rule is missing or has invalid amount;
  -- inactive rules allow approval to succeed with reward_issued = false and reward_skip_reason = 'rules_inactive'.
  SELECT * INTO v_rule_small  FROM public.reward_rules WHERE rule_key = 'base_small';
  SELECT * INTO v_rule_medium FROM public.reward_rules WHERE rule_key = 'base_medium';
  SELECT * INTO v_rule_large  FROM public.reward_rules WHERE rule_key = 'base_large';
  SELECT * INTO v_rule_ontime FROM public.reward_rules WHERE rule_key = 'ontime_bonus';

  IF v_rule_small.id IS NULL
     OR v_rule_medium.id IS NULL
     OR v_rule_large.id IS NULL
     OR v_rule_ontime.id IS NULL THEN
    RAISE EXCEPTION 'Required reward_rules rows are missing; approval aborted (fail-closed).';
  END IF;

  v_base_pool := CASE v_item.size
    WHEN 'small'  THEN v_rule_small.point_delta
    WHEN 'medium' THEN v_rule_medium.point_delta
    WHEN 'large'  THEN v_rule_large.point_delta
  END;

  IF COALESCE(v_base_pool, 0) <= 0 OR COALESCE(v_rule_ontime.point_delta, 0) <= 0 THEN
    RAISE EXCEPTION 'Invalid reward rule configuration.';
  END IF;

  v_is_first := NOT COALESCE(v_item.has_been_approved_once, false);
  v_rules_active := v_rule_small.is_active
    AND v_rule_medium.is_active
    AND v_rule_large.is_active
    AND v_rule_ontime.is_active;

  IF NOT v_is_first THEN
    v_reward_issued := false;
    v_skip_reason := 'already_rewarded';
  ELSIF NOT v_rules_active THEN
    v_reward_issued := false;
    v_skip_reason := 'rules_inactive';
  ELSE
    v_reward_issued := true;
    v_skip_reason := NULL;
  END IF;

  v_seq := COALESCE(v_item.approval_count, 0) + 1;
  v_submitted_ist := (v_item.submitted_for_review_at AT TIME ZONE 'Asia/Kolkata')::date;
  v_is_on_time := (v_item.due_date IS NOT NULL AND v_submitted_ist <= v_item.due_date);

  IF v_reward_issued AND v_is_on_time THEN
    v_ontime_pool := v_rule_ontime.point_delta;
  END IF;

  INSERT INTO public.item_approval_events (
    id, item_id, approver_id, approver_name_snapshot,
    assignee_id_snapshot, created_by_snapshot, size_snapshot,
    due_date_snapshot, submitted_for_review_at_snapshot,
    approved_at, approval_seq, is_first_approval, is_on_time, reward_issued, reward_skip_reason
  ) VALUES (
    v_event_id, v_item.id, v_uid, COALESCE(v_approver.full_name, 'Reviewer'),
    v_item.assignee_id, v_item.created_by, v_item.size,
    v_item.due_date, v_item.submitted_for_review_at,
    v_now, v_seq, v_is_first, v_is_on_time, v_reward_issued, v_skip_reason
  );

  INSERT INTO private._g5_approval_tx_locks (txid, item_id)
  VALUES (txid_current(), v_item.id);

  BEGIN
    UPDATE public.items
    SET status = 'Approved',
        approved_by = v_uid,
        approved_at = v_now,
        has_been_approved_once = true,
        approval_count = v_seq,
        current_approval_event_id = v_event_id,
        is_legacy_approved = false
    WHERE id = v_item.id;
  EXCEPTION WHEN OTHERS THEN
    DELETE FROM private._g5_approval_tx_locks l WHERE l.txid = txid_current() AND l.item_id = v_item.id;
    RAISE;
  END;

  DELETE FROM private._g5_approval_tx_locks l WHERE l.txid = txid_current() AND l.item_id = v_item.id;

  IF v_reward_issued THEN
    IF v_item.created_by = v_item.assignee_id THEN
      INSERT INTO public.score_ledger (
        event_id, member_id, item_id, entry_type, point_delta,
        reason, actor_id, source_event_type, source_event_id, metadata
      ) VALUES (
        'reward:base:' || v_item.id::text || ':solo',
        v_item.assignee_id,
        v_item.id,
        'reward',
        v_base_pool,
        format('Completion reward (%s) for "%s"', v_item.size, COALESCE(v_item.title, 'Untitled Item')),
        v_uid,
        'item_approved',
        v_event_id,
        jsonb_build_object('role', 'solo', 'size', v_item.size, 'approval_event_id', v_event_id)
      )
      ON CONFLICT (event_id) DO NOTHING;

      IF v_ontime_pool > 0 THEN
        INSERT INTO public.score_ledger (
          event_id, member_id, item_id, entry_type, point_delta,
          reason, actor_id, source_event_type, source_event_id, metadata
        ) VALUES (
          'reward:ontime:' || v_item.id::text || ':solo',
          v_item.assignee_id,
          v_item.id,
          'reward',
          v_ontime_pool,
          format('On-time submission bonus for "%s"', COALESCE(v_item.title, 'Untitled Item')),
          v_uid,
          'item_approved',
          v_event_id,
          jsonb_build_object('role', 'solo', 'due_date', v_item.due_date, 'submitted_ist', v_submitted_ist, 'approval_event_id', v_event_id)
        )
        ON CONFLICT (event_id) DO NOTHING;
      END IF;
    ELSE
      v_creator_base  := floor(v_base_pool * 0.5)::integer;
      v_assignee_base := v_base_pool - v_creator_base;

      INSERT INTO public.score_ledger (
        event_id, member_id, item_id, entry_type, point_delta,
        reason, actor_id, source_event_type, source_event_id, metadata
      ) VALUES (
        'reward:base:' || v_item.id::text || ':creator',
        v_item.created_by,
        v_item.id,
        'reward',
        v_creator_base,
        format('Creator completion share (%s) for "%s"', v_item.size, COALESCE(v_item.title, 'Untitled Item')),
        v_uid,
        'item_approved',
        v_event_id,
        jsonb_build_object('role', 'creator', 'size', v_item.size, 'approval_event_id', v_event_id)
      )
      ON CONFLICT (event_id) DO NOTHING;

      INSERT INTO public.score_ledger (
        event_id, member_id, item_id, entry_type, point_delta,
        reason, actor_id, source_event_type, source_event_id, metadata
      ) VALUES (
        'reward:base:' || v_item.id::text || ':assignee',
        v_item.assignee_id,
        v_item.id,
        'reward',
        v_assignee_base,
        format('Assignee completion share (%s) for "%s"', v_item.size, COALESCE(v_item.title, 'Untitled Item')),
        v_uid,
        'item_approved',
        v_event_id,
        jsonb_build_object('role', 'assignee', 'size', v_item.size, 'approval_event_id', v_event_id)
      )
      ON CONFLICT (event_id) DO NOTHING;

      IF v_ontime_pool > 0 THEN
        v_creator_ot  := floor(v_ontime_pool * 0.5)::integer;
        v_assignee_ot := v_ontime_pool - v_creator_ot;

        INSERT INTO public.score_ledger (
          event_id, member_id, item_id, entry_type, point_delta,
          reason, actor_id, source_event_type, source_event_id, metadata
        ) VALUES (
          'reward:ontime:' || v_item.id::text || ':creator',
          v_item.created_by,
          v_item.id,
          'reward',
          v_creator_ot,
          format('Creator on-time submission bonus for "%s"', COALESCE(v_item.title, 'Untitled Item')),
          v_uid,
          'item_approved',
          v_event_id,
          jsonb_build_object('role', 'creator', 'due_date', v_item.due_date, 'submitted_ist', v_submitted_ist, 'approval_event_id', v_event_id)
        )
        ON CONFLICT (event_id) DO NOTHING;

        INSERT INTO public.score_ledger (
          event_id, member_id, item_id, entry_type, point_delta,
          reason, actor_id, source_event_type, source_event_id, metadata
        ) VALUES (
          'reward:ontime:' || v_item.id::text || ':assignee',
          v_item.assignee_id,
          v_item.id,
          'reward',
          v_assignee_ot,
          format('Assignee on-time submission bonus for "%s"', COALESCE(v_item.title, 'Untitled Item')),
          v_uid,
          'item_approved',
          v_event_id,
          jsonb_build_object('role', 'assignee', 'due_date', v_item.due_date, 'submitted_ist', v_submitted_ist, 'approval_event_id', v_event_id)
        )
        ON CONFLICT (event_id) DO NOTHING;
      END IF;
    END IF;
  END IF;

  approval_event_id := v_event_id;
  item_id           := v_item.id;
  reward_issued     := v_reward_issued;
  base_points       := CASE WHEN v_reward_issued THEN v_base_pool ELSE 0 END;
  ontime_points     := v_ontime_pool;
  RETURN NEXT;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, private, pg_temp;

REVOKE ALL ON FUNCTION public.approve_item(UUID) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.approve_item(UUID) TO authenticated;


-- ************************************************************
-- 8. ROW LEVEL SECURITY & GRANTS
-- ************************************************************

ALTER TABLE public.item_approval_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_rules         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.badge_definitions    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.member_badges        ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "item_approval_events: select for members" ON public.item_approval_events;
CREATE POLICY "item_approval_events: select for members"
  ON public.item_approval_events FOR SELECT TO authenticated
  USING (public.is_member());

DROP POLICY IF EXISTS "reward_rules: select for members" ON public.reward_rules;
DROP POLICY IF EXISTS "reward_rules: update for admin" ON public.reward_rules;
CREATE POLICY "reward_rules: select for members"
  ON public.reward_rules FOR SELECT TO authenticated
  USING (public.is_member());
CREATE POLICY "reward_rules: update for admin"
  ON public.reward_rules FOR UPDATE TO authenticated
  USING (public.is_member() AND public.user_role() = 'admin')
  WITH CHECK (public.is_member() AND public.user_role() = 'admin');

DROP POLICY IF EXISTS "badge_definitions: select for members" ON public.badge_definitions;
CREATE POLICY "badge_definitions: select for members"
  ON public.badge_definitions FOR SELECT TO authenticated
  USING (public.is_member());

DROP POLICY IF EXISTS "member_badges: select own or admin" ON public.member_badges;
CREATE POLICY "member_badges: select own or admin"
  ON public.member_badges FOR SELECT TO authenticated
  USING (
    public.is_member() AND
    (member_id = auth.uid() OR public.user_role() = 'admin')
  );

REVOKE ALL ON TABLE public.item_approval_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.item_approval_events TO authenticated;
GRANT ALL ON TABLE public.item_approval_events TO service_role;

REVOKE ALL ON TABLE public.reward_rules FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE (is_active) ON TABLE public.reward_rules TO authenticated;
GRANT ALL ON TABLE public.reward_rules TO service_role;

REVOKE ALL ON TABLE public.badge_definitions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.badge_definitions TO authenticated;
GRANT ALL ON TABLE public.badge_definitions TO service_role;

REVOKE ALL ON TABLE public.member_badges FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.member_badges TO authenticated;
GRANT ALL ON TABLE public.member_badges TO service_role;
