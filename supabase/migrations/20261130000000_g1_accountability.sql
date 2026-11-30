-- ============================================================
-- Aspire World Content Studio — G1a Accountability & Score Ledger
-- Scope: Database schema, deadline immutability, overdue detection,
--        append-only score ledger, penalty policies, RLS, and RPCs.
-- Migration: 20261130000000_g1_accountability.sql
-- ============================================================

-- ************************************************************
-- 1. ADDITIVE DEADLINE & COMPLETION COLUMNS ON public.items
-- ************************************************************
-- Keep post_date untouched (content publish date != internal accountability deadline).
-- Do NOT perform an unapproved backfill of due_date; existing rows stay NULL
-- until explicitly set or backfilled under an owner-approved policy.

ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS due_date DATE,
  ADD COLUMN IF NOT EXISTS original_due_date DATE,
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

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
    'Cancelled'
  ));

CREATE INDEX IF NOT EXISTS idx_items_due_date_open
  ON public.items(due_date)
  WHERE due_date IS NOT NULL
    AND status NOT IN ('Approved', 'Scheduled', 'Posted', 'Cancelled');

-- Note: Completed/cancelled timestamps reflect current status cleanly if items already exist.
UPDATE public.items
SET completed_at = COALESCE(completed_at, updated_at, now())
WHERE status IN ('Approved', 'Scheduled', 'Posted')
  AND completed_at IS NULL;


-- ************************************************************
-- 2. PENALTY POLICIES TABLE (Admin-Configurable, Zero Hardcoded Amounts)
-- ************************************************************

CREATE TABLE IF NOT EXISTS public.penalty_policies (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type  TEXT        NOT NULL DEFAULT 'overdue_task'
                          CHECK (event_type IN ('overdue_task', 'positive_reward_placeholder')),
  point_delta INTEGER     NOT NULL,
  description TEXT        NOT NULL DEFAULT '',
  is_active   BOOLEAN     NOT NULL DEFAULT true,
  created_by  UUID        REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by  UUID        REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_penalty_policy_sign CHECK (
    (event_type = 'overdue_task' AND point_delta <= 0) OR
    (event_type = 'positive_reward_placeholder' AND point_delta >= 0)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_penalty_policy_event_type
  ON public.penalty_policies(event_type)
  WHERE is_active = true;

DROP TRIGGER IF EXISTS trg_penalty_policies_updated_at ON public.penalty_policies;
CREATE TRIGGER trg_penalty_policies_updated_at
  BEFORE UPDATE ON public.penalty_policies
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE FUNCTION public.protect_penalty_policy_audit()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF auth.uid() IS NOT NULL THEN
      NEW.created_by := auth.uid();
      NEW.updated_by := auth.uid();
    END IF;
    RETURN NEW;
  END IF;

  NEW.created_by := OLD.created_by;
  NEW.created_at := OLD.created_at;
  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_protect_penalty_policy_audit ON public.penalty_policies;
CREATE TRIGGER trg_protect_penalty_policy_audit
  BEFORE INSERT OR UPDATE ON public.penalty_policies
  FOR EACH ROW EXECUTE FUNCTION public.protect_penalty_policy_audit();

REVOKE ALL ON FUNCTION public.protect_penalty_policy_audit() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.protect_penalty_policy_audit() TO authenticated, service_role;


-- ************************************************************
-- 3. DELAY EVENTS, DELAY REVISIONS & APPEND-ONLY EXCUSES
-- ************************************************************

-- 3.1 Immutable overdue delay event records (idempotent per missed deadline)
-- Note: Score point values are NOT stored here so delay visibility for active
-- teammates and reviewers never leaks personal score deductions.
CREATE TABLE IF NOT EXISTS public.item_delay_events (
  id                 UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id            UUID        NOT NULL REFERENCES public.items(id) ON DELETE RESTRICT,
  member_id          UUID        REFERENCES public.profiles(id) ON DELETE RESTRICT,
  original_due_date  DATE        NOT NULL,
  effective_due_date DATE        NOT NULL,
  event_type         TEXT        NOT NULL DEFAULT 'overdue_initial'
                                 CHECK (event_type IN ('overdue_initial', 'overdue_revised')),
  detected_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_item_delay_event UNIQUE (item_id, effective_due_date)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_item_delay_initial
  ON public.item_delay_events(item_id, original_due_date)
  WHERE event_type = 'overdue_initial';

CREATE INDEX IF NOT EXISTS idx_item_delay_events_item ON public.item_delay_events(item_id);
CREATE INDEX IF NOT EXISTS idx_item_delay_events_member ON public.item_delay_events(member_id);

-- 3.2 Append-only delay explanations & revised deadlines
CREATE TABLE IF NOT EXISTS public.item_delay_revisions (
  id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id           UUID        NOT NULL REFERENCES public.items(id) ON DELETE RESTRICT,
  delay_event_id    UUID        REFERENCES public.item_delay_events(id) ON DELETE RESTRICT,
  submitted_by      UUID        NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  previous_due_date DATE        NOT NULL,
  revised_due_date  DATE        NOT NULL,
  original_due_date DATE        NOT NULL,
  reason            TEXT        NOT NULL CHECK (char_length(trim(reason)) >= 3),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_item_delay_rev_after_original CHECK (revised_due_date > original_due_date)
);

CREATE INDEX IF NOT EXISTS idx_item_delay_revisions_item ON public.item_delay_revisions(item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_item_delay_revisions_event ON public.item_delay_revisions(delay_event_id);

-- 3.3 Append-only admin excuse records (marks delay excused without mutating events or ledger)
CREATE TABLE IF NOT EXISTS public.item_delay_excuses (
  id                 UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  delay_event_id     UUID        NOT NULL UNIQUE REFERENCES public.item_delay_events(id) ON DELETE RESTRICT,
  excused_by         UUID        NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  reason             TEXT        NOT NULL CHECK (char_length(trim(reason)) >= 3),
  reversal_ledger_id UUID,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);


-- ************************************************************
-- 4. APPEND-ONLY PERFORMANCE SCORE LEDGER
-- ************************************************************

CREATE TABLE IF NOT EXISTS public.score_ledger (
  id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          TEXT        NOT NULL UNIQUE,
  member_id         UUID        NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  item_id           UUID        REFERENCES public.items(id) ON DELETE RESTRICT,
  delay_event_id    UUID        REFERENCES public.item_delay_events(id) ON DELETE RESTRICT,
  policy_id         UUID        REFERENCES public.penalty_policies(id) ON DELETE RESTRICT,
  entry_type        TEXT        NOT NULL CHECK (entry_type IN ('penalty', 'reversal', 'adjustment', 'reward')),
  point_delta       INTEGER     NOT NULL,
  reason            TEXT        NOT NULL CHECK (char_length(trim(reason)) >= 3),
  actor_id          UUID        REFERENCES public.profiles(id) ON DELETE RESTRICT,
  source_event_type TEXT        NOT NULL,
  source_event_id   UUID,
  reversal_of_id    UUID        REFERENCES public.score_ledger(id) ON DELETE RESTRICT,
  metadata          JSONB       NOT NULL DEFAULT '{}'::jsonb,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_score_ledger_member_created ON public.score_ledger(member_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_score_ledger_item ON public.score_ledger(item_id) WHERE item_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_score_ledger_reversal_of
  ON public.score_ledger(reversal_of_id)
  WHERE reversal_of_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_score_ledger_delay_penalty
  ON public.score_ledger(delay_event_id)
  WHERE delay_event_id IS NOT NULL AND entry_type = 'penalty';

ALTER TABLE public.item_delay_excuses
  DROP CONSTRAINT IF EXISTS fk_item_delay_excuses_reversal_ledger;
ALTER TABLE public.item_delay_excuses
  ADD CONSTRAINT fk_item_delay_excuses_reversal_ledger
  FOREIGN KEY (reversal_ledger_id) REFERENCES public.score_ledger(id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION public.prevent_append_only_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only; UPDATE and DELETE are prohibited.', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_protect_score_ledger ON public.score_ledger;
CREATE TRIGGER trg_protect_score_ledger
  BEFORE UPDATE OR DELETE ON public.score_ledger
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

DROP TRIGGER IF EXISTS trg_protect_delay_events ON public.item_delay_events;
CREATE TRIGGER trg_protect_delay_events
  BEFORE UPDATE OR DELETE ON public.item_delay_events
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

DROP TRIGGER IF EXISTS trg_protect_delay_revisions ON public.item_delay_revisions;
CREATE TRIGGER trg_protect_delay_revisions
  BEFORE UPDATE OR DELETE ON public.item_delay_revisions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

DROP TRIGGER IF EXISTS trg_protect_delay_excuses ON public.item_delay_excuses;
CREATE TRIGGER trg_protect_delay_excuses
  BEFORE UPDATE OR DELETE ON public.item_delay_excuses
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

REVOKE ALL ON FUNCTION public.prevent_append_only_mutation() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.prevent_append_only_mutation() TO authenticated, service_role;


-- ************************************************************
-- 5. ITEMS DEADLINE IMMUTABILITY & COMPLETION TRIGGERS
-- ************************************************************

CREATE OR REPLACE FUNCTION public.protect_item_deadline_immutability()
RETURNS TRIGGER AS $$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.due_date IS NOT NULL THEN
      IF NEW.original_due_date IS NOT NULL AND NEW.original_due_date IS DISTINCT FROM NEW.due_date THEN
        RAISE EXCEPTION 'original_due_date must match initial due_date on item creation.';
      END IF;
      NEW.original_due_date := NEW.due_date;
    ELSIF NEW.original_due_date IS NOT NULL THEN
      RAISE EXCEPTION 'original_due_date cannot be set when due_date is NULL.';
    END IF;

    IF NEW.status IN ('Approved', 'Scheduled', 'Posted') THEN
      NEW.completed_at := COALESCE(NEW.completed_at, now());
      NEW.cancelled_at := NULL;
    ELSIF NEW.status = 'Cancelled' THEN
      NEW.cancelled_at := COALESCE(NEW.cancelled_at, now());
      NEW.completed_at := NULL;
    ELSE
      NEW.completed_at := NULL;
      NEW.cancelled_at := NULL;
    END IF;

    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  IF OLD.original_due_date IS NOT NULL AND NEW.original_due_date IS DISTINCT FROM OLD.original_due_date THEN
    RAISE EXCEPTION 'original_due_date is immutable once set.';
  END IF;

  IF OLD.original_due_date IS NULL AND NEW.due_date IS NULL AND NEW.original_due_date IS NOT NULL THEN
    RAISE EXCEPTION 'original_due_date cannot be set when due_date is NULL.';
  END IF;

  IF OLD.original_due_date IS NULL AND NEW.due_date IS NOT NULL THEN
    IF NEW.original_due_date IS NOT NULL AND NEW.original_due_date IS DISTINCT FROM NEW.due_date THEN
      RAISE EXCEPTION 'Initial original_due_date must equal initial due_date.';
    END IF;
    NEW.original_due_date := NEW.due_date;
  END IF;

  IF OLD.original_due_date IS NOT NULL AND NEW.due_date IS NULL THEN
    RAISE EXCEPTION 'due_date cannot be cleared once original_due_date is established.';
  END IF;

  -- Direct client UPDATE cannot bypass submit_item_delay_revision() once past due or delayed,
  -- even if the caller flips status through 'Cancelled' or terminal states first.
  -- Because this trigger is SECURITY INVOKER, current_user is 'authenticated'/'anon' on direct
  -- client writes, whereas vetted SECURITY DEFINER RPC submit_item_delay_revision executes as owner.
  IF OLD.due_date IS NOT NULL AND NEW.due_date IS DISTINCT FROM OLD.due_date THEN
    IF current_user IN ('authenticated', 'anon') AND (
      v_today > OLD.due_date
      OR EXISTS (SELECT 1 FROM public.item_delay_events de WHERE de.item_id = OLD.id)
    ) THEN
      RAISE EXCEPTION 'Overdue item deadlines must be revised through submit_item_delay_revision() with a mandatory reason.';
    END IF;
  END IF;

  IF NEW.status IN ('Approved', 'Scheduled', 'Posted') THEN
    NEW.completed_at := COALESCE(OLD.completed_at, now());
    NEW.cancelled_at := NULL;
  ELSIF NEW.status = 'Cancelled' THEN
    NEW.cancelled_at := COALESCE(OLD.cancelled_at, now());
    NEW.completed_at := NULL;
  ELSE
    NEW.completed_at := NULL;
    NEW.cancelled_at := NULL;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_items_deadline_immutability ON public.items;
CREATE TRIGGER trg_items_deadline_immutability
  BEFORE INSERT OR UPDATE ON public.items
  FOR EACH ROW EXECUTE FUNCTION public.protect_item_deadline_immutability();

REVOKE ALL ON FUNCTION public.protect_item_deadline_immutability() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.protect_item_deadline_immutability() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.handle_item_accountability_events()
RETURNS TRIGGER AS $$
DECLARE
  v_actor_id UUID;
  v_actor_name TEXT := 'System';
  v_now_ts TEXT;
BEGIN
  IF OLD.status NOT IN ('Approved', 'Scheduled', 'Posted')
     AND NEW.status IN ('Approved', 'Scheduled', 'Posted')
     AND EXISTS (SELECT 1 FROM public.item_delay_events de WHERE de.item_id = NEW.id) THEN
    v_actor_id := auth.uid();
    IF v_actor_id IS NOT NULL THEN
      SELECT COALESCE(full_name, 'Team Member') INTO v_actor_name
      FROM public.profiles WHERE id = v_actor_id;
    END IF;
    v_now_ts := to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS');

    INSERT INTO public.activity_events (
      event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
    ) VALUES (
      'task_completed_after_delay',
      'item',
      NEW.id,
      v_actor_id,
      v_actor_name,
      v_actor_name || ' completed delayed item "' || COALESCE(NEW.title, 'Untitled Item') || '"',
      jsonb_build_object(
        'item_id', NEW.id,
        'status', NEW.status,
        'original_due_date', NEW.original_due_date,
        'due_date', NEW.due_date
      ),
      'act:item:' || NEW.id::text || ':completed_after_delay:' || v_now_ts
    ) ON CONFLICT (dedup_key) DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_items_accountability_events ON public.items;
CREATE TRIGGER trg_items_accountability_events
  AFTER UPDATE ON public.items
  FOR EACH ROW EXECUTE FUNCTION public.handle_item_accountability_events();

REVOKE ALL ON FUNCTION public.handle_item_accountability_events() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.handle_item_accountability_events() TO service_role;


-- ************************************************************
-- 6. EXTEND activity_events FOR MEMBER-SCOPED 'score' EVENTS
-- ************************************************************

ALTER TABLE public.activity_events
  DROP CONSTRAINT IF EXISTS activity_events_entity_type_check;

ALTER TABLE public.activity_events
  ADD CONSTRAINT activity_events_entity_type_check
  CHECK (entity_type IN ('item', 'lead', 'comment', 'asset', 'system', 'score'));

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
      OR
      (
        entity_type = 'score' AND (
          public.user_role() = 'admin' OR
          EXISTS (
            SELECT 1 FROM public.score_ledger sl
            WHERE sl.id = activity_events.entity_id
              AND sl.member_id = auth.uid()
          )
        )
      )
    )
  );


-- ************************************************************
-- 7. ACCOUNTABILITY ENGINE FUNCTIONS (IDEMPOTENT & CONCURRENCY-SAFE)
-- ************************************************************

CREATE OR REPLACE FUNCTION public._is_trusted_backend_context()
RETURNS BOOLEAN AS $$
DECLARE
  v_effective_role TEXT;
  v_jwt_role TEXT;
BEGIN
  v_effective_role := NULLIF(current_setting('role', true), '');
  v_jwt_role := NULLIF(COALESCE(
    current_setting('request.jwt.claim.role', true),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  ), '');

  IF session_user = ANY(public.trusted_maintenance_roles()) AND
     session_user NOT IN ('anon', 'authenticated', 'authenticator', 'service_role') AND
     (v_effective_role IS NULL OR v_effective_role IN ('none', session_user) OR v_effective_role = ANY(public.trusted_maintenance_roles())) AND
     (v_jwt_role IS NULL OR v_jwt_role = '') THEN
    RETURN true;
  END IF;

  IF (
       v_effective_role = 'service_role'
       OR (session_user = 'service_role' AND (v_effective_role IS NULL OR v_effective_role IN ('none', 'service_role')))
     )
     AND session_user NOT IN ('anon', 'authenticated') THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public._is_trusted_backend_context() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._is_trusted_backend_context() TO service_role;

-- 7.0 Shared internal helper for recording one overdue event + side effects identically
-- whether triggered by record_overdue_events() or submit_item_delay_revision().
CREATE OR REPLACE FUNCTION public._record_single_overdue_item(
  p_item_id           UUID,
  p_title             TEXT,
  p_assignee_id       UUID,
  p_original_due_date DATE,
  p_due_date          DATE,
  p_policy_id         UUID,
  p_policy_points     INTEGER,
  p_admin_users       UUID[]
)
RETURNS TABLE (
  delay_event_id  UUID,
  points_applied  INTEGER,
  ledger_entry_id UUID
) AS $$
DECLARE
  v_event_type      TEXT;
  v_delay_id        UUID;
  v_ce_id           UUID;
  v_ledger_id       UUID;
  v_points          INTEGER := 0;
  v_assignee_active BOOLEAN := false;
  v_notify_users    UUID[] := COALESCE(p_admin_users, '{}');
  v_rec             RECORD;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.item_delay_events de
    WHERE de.item_id = p_item_id AND de.event_type = 'overdue_initial'
  ) THEN
    v_event_type := 'overdue_revised';
  ELSE
    v_event_type := 'overdue_initial';
  END IF;

  INSERT INTO public.item_delay_events (
    item_id, member_id, original_due_date, effective_due_date, event_type
  ) VALUES (
    p_item_id, p_assignee_id, p_original_due_date, p_due_date, v_event_type
  )
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_delay_id;

  -- Only the single winning transaction proceeds for this overdue event
  IF v_delay_id IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO public.activity_events (
    event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
  ) VALUES (
    'task_overdue',
    'item',
    p_item_id,
    NULL,
    'System',
    'Item "' || COALESCE(p_title, 'Untitled Item') || '" missed deadline ' || p_due_date::text,
    jsonb_build_object(
      'delay_event_id', v_delay_id,
      'event_type', v_event_type,
      'original_due_date', p_original_due_date,
      'effective_due_date', p_due_date
    ),
    'act:delay:' || v_delay_id::text
  ) ON CONFLICT (dedup_key) DO NOTHING;

  IF p_assignee_id IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.profiles p WHERE p.id = p_assignee_id AND p.is_active = true
    ) INTO v_assignee_active;
    IF v_assignee_active AND p_assignee_id <> ALL(v_notify_users) THEN
      v_notify_users := array_append(v_notify_users, p_assignee_id);
    END IF;
  END IF;

  IF array_length(v_notify_users, 1) > 0 THEN
    INSERT INTO public.change_events (
      entity_type, entity_id, change_type, field_name, old_value, new_value,
      actor_id, actor_name, affected_user_ids, summary, metadata, dedup_key
    ) VALUES (
      'item', p_item_id, 'item_overdue', 'due_date', p_original_due_date::text, p_due_date::text,
      NULL, 'System', v_notify_users,
      'Item "' || COALESCE(p_title, 'Untitled Item') || '" became overdue',
      jsonb_build_object('delay_event_id', v_delay_id, 'event_type', v_event_type, 'due_date', p_due_date),
      'ce:delay:' || v_delay_id::text
    )
    ON CONFLICT (dedup_key) DO NOTHING
    RETURNING id INTO v_ce_id;

    IF v_ce_id IS NOT NULL THEN
      FOR v_rec IN SELECT unnest(v_notify_users) AS uid LOOP
        INSERT INTO public.notifications (
          user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
        ) VALUES (
          v_rec.uid, v_ce_id, 'Item Overdue',
          'Item "' || COALESCE(p_title, 'Untitled Item') || '" is past due date ' || p_due_date::text || '.',
          'task_overdue', 'item', p_item_id, '/#item-' || p_item_id::text
        ) ON CONFLICT (user_id, change_event_id) DO NOTHING;
      END LOOP;
    END IF;
  END IF;

  -- Apply score penalty only when active policy has negative point_delta and assignee is active
  IF p_policy_id IS NOT NULL AND COALESCE(p_policy_points, 0) <> 0 AND p_assignee_id IS NOT NULL AND v_assignee_active THEN
    v_points := p_policy_points;
    INSERT INTO public.score_ledger (
      event_id, member_id, item_id, delay_event_id, policy_id,
      entry_type, point_delta, reason, actor_id, source_event_type, source_event_id, metadata
    ) VALUES (
      'delay:' || v_delay_id::text,
      p_assignee_id,
      p_item_id,
      v_delay_id,
      p_policy_id,
      'penalty',
      v_points,
      'Missed due date (' || p_due_date::text || ') for "' || COALESCE(p_title, 'Untitled Item') || '"',
      NULL,
      'overdue_task',
      v_delay_id,
      jsonb_build_object('event_type', v_event_type, 'original_due_date', p_original_due_date, 'effective_due_date', p_due_date)
    )
    ON CONFLICT (event_id) DO NOTHING
    RETURNING id INTO v_ledger_id;

    IF v_ledger_id IS NOT NULL THEN
      INSERT INTO public.activity_events (
        event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
      ) VALUES (
        'score_adjusted',
        'score',
        v_ledger_id,
        NULL,
        'System',
        'Score adjusted (' || v_points::text || ' pts) for overdue item "' || COALESCE(p_title, 'Untitled Item') || '"',
        jsonb_build_object('member_id', p_assignee_id, 'point_delta', v_points, 'item_id', p_item_id, 'delay_event_id', v_delay_id, 'event_type', v_event_type),
        'act:score:' || v_ledger_id::text
      ) ON CONFLICT (dedup_key) DO NOTHING;

      INSERT INTO public.notifications (
        user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
      ) VALUES (
        p_assignee_id, NULL, 'Performance Score Adjusted',
        'Score changed by ' || v_points::text || ' pts due to overdue item "' || COALESCE(p_title, 'Untitled Item') || '".',
        'score_adjusted', 'item', p_item_id, '/#item-' || p_item_id::text
      );
    END IF;
  END IF;

  delay_event_id := v_delay_id;
  points_applied := CASE WHEN v_ledger_id IS NOT NULL THEN v_points ELSE 0 END;
  ledger_entry_id := v_ledger_id;
  RETURN NEXT;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public._record_single_overdue_item(UUID, TEXT, UUID, DATE, DATE, UUID, INTEGER, UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._record_single_overdue_item(UUID, TEXT, UUID, DATE, DATE, UUID, INTEGER, UUID[]) TO service_role;

-- 7.1 record_overdue_events(p_as_of_date DATE DEFAULT NULL)
-- Idempotent overdue scan safe under 10+ parallel connections & scheduled jobs.
-- Uses server-side UTC date strictly; clients cannot supply custom evaluation dates.
CREATE OR REPLACE FUNCTION public.record_overdue_events(p_as_of_date DATE DEFAULT NULL)
RETURNS TABLE (
  delay_event_id  UUID,
  item_id         UUID,
  member_id       UUID,
  points_applied  INTEGER,
  ledger_entry_id UUID
) AS $$
DECLARE
  v_is_backend BOOLEAN;
  v_as_of DATE;
  v_policy RECORD;
  v_points INTEGER := 0;
  v_item RECORD;
  v_admin_users UUID[] := '{}';
  v_res RECORD;
BEGIN
  v_is_backend := public._is_trusted_backend_context();

  IF NOT v_is_backend THEN
    IF NOT public.is_member() OR auth.uid() IS NULL THEN
      RAISE EXCEPTION 'Unauthorized: active workspace membership required.';
    END IF;
    IF p_as_of_date IS NOT NULL THEN
      RAISE EXCEPTION 'Clients cannot supply custom evaluation dates.';
    END IF;
    v_as_of := (now() AT TIME ZONE 'UTC')::date;
  ELSE
    v_as_of := COALESCE(p_as_of_date, (now() AT TIME ZONE 'UTC')::date);
  END IF;

  SELECT id, point_delta INTO v_policy
  FROM public.penalty_policies
  WHERE event_type = 'overdue_task' AND is_active = true
  LIMIT 1;

  IF FOUND THEN
    v_points := v_policy.point_delta;
  ELSE
    v_points := 0;
  END IF;

  SELECT COALESCE(array_agg(id), '{}') INTO v_admin_users
  FROM public.profiles
  WHERE role = 'admin' AND is_active = true;

  FOR v_item IN
    SELECT i.id, i.title, i.assignee_id, i.due_date, i.original_due_date, i.status
    FROM public.items i
    WHERE i.due_date IS NOT NULL
      AND i.original_due_date IS NOT NULL
      AND v_as_of > i.due_date
      AND i.status NOT IN ('Approved', 'Scheduled', 'Posted', 'Cancelled')
    ORDER BY i.id
  LOOP
    SELECT * INTO v_res
    FROM public._record_single_overdue_item(
      v_item.id,
      v_item.title,
      v_item.assignee_id,
      v_item.original_due_date,
      v_item.due_date,
      v_policy.id,
      v_points,
      v_admin_users
    )
    LIMIT 1;

    IF v_res.delay_event_id IS NULL THEN
      CONTINUE;
    END IF;

    delay_event_id := v_res.delay_event_id;
    item_id := v_item.id;
    member_id := v_item.assignee_id;
    IF v_is_backend OR public.user_role() = 'admin' OR v_item.assignee_id = auth.uid() THEN
      points_applied := COALESCE(v_res.points_applied, 0);
      ledger_entry_id := v_res.ledger_entry_id;
    ELSE
      points_applied := NULL;
      ledger_entry_id := NULL;
    END IF;
    RETURN NEXT;
  END LOOP;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.record_overdue_events(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_overdue_events(DATE) TO authenticated, service_role;

-- 7.2 submit_item_delay_revision(p_item_id, p_reason, p_revised_due_date)
CREATE OR REPLACE FUNCTION public.submit_item_delay_revision(
  p_item_id UUID,
  p_reason TEXT,
  p_revised_due_date DATE
)
RETURNS UUID AS $$
DECLARE
  v_uid UUID;
  v_role TEXT;
  v_today DATE := (now() AT TIME ZONE 'UTC')::date;
  v_item RECORD;
  v_actor_name TEXT := 'Team Member';
  v_delay_event_id UUID;
  v_revision_id UUID;
  v_policy RECORD;
  v_points INTEGER := 0;
  v_notify_users UUID[] := '{}';
  v_admin_users UUID[] := '{}';
  v_ce_id UUID;
  v_rec RECORD;
BEGIN
  IF NOT public.is_member() OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Active workspace membership is required.';
  END IF;

  v_uid := auth.uid();
  v_role := public.user_role();

  SELECT * INTO v_item
  FROM public.items
  WHERE id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Item not found.';
  END IF;

  IF v_role <> 'admin' AND NOT (v_role = 'editor' AND v_item.assignee_id = v_uid) THEN
    RAISE EXCEPTION 'Only the assigned team member or an administrator can submit a delay explanation for this item.';
  END IF;

  IF v_item.due_date IS NULL OR v_item.original_due_date IS NULL THEN
    RAISE EXCEPTION 'Item must have an assigned due_date before submitting a delay revision.';
  END IF;

  IF v_item.status IN ('Approved', 'Scheduled', 'Posted', 'Cancelled') THEN
    RAISE EXCEPTION 'Completed or cancelled items cannot receive delay revisions.';
  END IF;

  IF p_reason IS NULL OR char_length(trim(p_reason)) < 3 THEN
    RAISE EXCEPTION 'Delay explanation reason is mandatory (minimum 3 characters).';
  END IF;

  IF p_revised_due_date IS NULL THEN
    RAISE EXCEPTION 'Revised delivery date is mandatory.';
  END IF;

  IF p_revised_due_date <= v_item.original_due_date THEN
    RAISE EXCEPTION 'Revised delivery date (%) must be later than original deadline (%).', p_revised_due_date, v_item.original_due_date;
  END IF;

  IF p_revised_due_date <= v_item.due_date THEN
    RAISE EXCEPTION 'Revised delivery date (%) must be later than current due date (%).', p_revised_due_date, v_item.due_date;
  END IF;

  IF p_revised_due_date < v_today THEN
    RAISE EXCEPTION 'Revised delivery date (%) cannot be in the past (%).', p_revised_due_date, v_today;
  END IF;

  SELECT COALESCE(full_name, 'Team Member') INTO v_actor_name
  FROM public.profiles WHERE id = v_uid;

  SELECT COALESCE(array_agg(id), '{}') INTO v_admin_users
  FROM public.profiles WHERE role = 'admin' AND is_active = true;

  -- Ensure overdue event & standard audit/notifications are recorded idempotently if item passed due_date
  IF v_today > v_item.due_date THEN
    SELECT id, point_delta INTO v_policy
    FROM public.penalty_policies
    WHERE event_type = 'overdue_task' AND is_active = true
    LIMIT 1;
    IF FOUND THEN
      v_points := v_policy.point_delta;
    ELSE
      v_points := 0;
    END IF;

    PERFORM * FROM public._record_single_overdue_item(
      v_item.id,
      v_item.title,
      v_item.assignee_id,
      v_item.original_due_date,
      v_item.due_date,
      v_policy.id,
      v_points,
      v_admin_users
    );

    SELECT de.id INTO v_delay_event_id
    FROM public.item_delay_events de
    WHERE de.item_id = v_item.id
    ORDER BY (de.effective_due_date = v_item.due_date) DESC, de.detected_at DESC, de.id DESC
    LIMIT 1;
  ELSE
    SELECT id INTO v_delay_event_id
    FROM public.item_delay_events
    WHERE item_id = v_item.id
    ORDER BY detected_at DESC, id DESC
    LIMIT 1;
  END IF;

  INSERT INTO public.item_delay_revisions (
    item_id, delay_event_id, submitted_by, previous_due_date, revised_due_date, original_due_date, reason
  ) VALUES (
    v_item.id, v_delay_event_id, v_uid, v_item.due_date, p_revised_due_date, v_item.original_due_date, trim(p_reason)
  ) RETURNING id INTO v_revision_id;

  UPDATE public.items
  SET due_date = p_revised_due_date
  WHERE id = v_item.id;

  INSERT INTO public.activity_events (
    event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
  ) VALUES (
    'delay_reason_submitted',
    'item',
    v_item.id,
    v_uid,
    v_actor_name,
    v_actor_name || ' submitted delay reason for "' || COALESCE(v_item.title, 'Untitled Item') || '": ' || LEFT(trim(p_reason), 120),
    jsonb_build_object('revision_id', v_revision_id, 'reason', trim(p_reason), 'delay_event_id', v_delay_event_id),
    'act:delay_reason:' || v_revision_id::text
  ) ON CONFLICT (dedup_key) DO NOTHING;

  INSERT INTO public.activity_events (
    event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
  ) VALUES (
    'revised_deadline_submitted',
    'item',
    v_item.id,
    v_uid,
    v_actor_name,
    v_actor_name || ' revised deadline of "' || COALESCE(v_item.title, 'Untitled Item') || '" to ' || p_revised_due_date::text,
    jsonb_build_object('revision_id', v_revision_id, 'previous_due_date', v_item.due_date, 'revised_due_date', p_revised_due_date, 'original_due_date', v_item.original_due_date),
    'act:delay_revised:' || v_revision_id::text
  ) ON CONFLICT (dedup_key) DO NOTHING;

  SELECT COALESCE(array_agg(id), '{}') INTO v_admin_users
  FROM public.profiles WHERE role = 'admin' AND is_active = true;
  v_notify_users := v_admin_users;
  IF v_item.created_by IS NOT NULL AND v_item.created_by <> ALL(v_notify_users) THEN
    v_notify_users := array_append(v_notify_users, v_item.created_by);
  END IF;
  IF v_item.assignee_id IS NOT NULL AND v_item.assignee_id <> ALL(v_notify_users) THEN
    v_notify_users := array_append(v_notify_users, v_item.assignee_id);
  END IF;

  IF array_length(v_notify_users, 1) > 0 THEN
    INSERT INTO public.change_events (
      entity_type, entity_id, change_type, field_name, old_value, new_value,
      actor_id, actor_name, affected_user_ids, summary, metadata, dedup_key
    ) VALUES (
      'item', v_item.id, 'item_deadline_revised', 'due_date', v_item.due_date::text, p_revised_due_date::text,
      v_uid, v_actor_name, v_notify_users,
      v_actor_name || ' revised due date of "' || COALESCE(v_item.title, 'Untitled Item') || '" to ' || p_revised_due_date::text,
      jsonb_build_object('revision_id', v_revision_id, 'reason', trim(p_reason), 'original_due_date', v_item.original_due_date),
      'ce:delay_rev:' || v_revision_id::text
    ) RETURNING id INTO v_ce_id;

    FOR v_rec IN SELECT unnest(v_notify_users) AS uid LOOP
      IF v_rec.uid IS DISTINCT FROM v_uid THEN
        INSERT INTO public.notifications (
          user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
        ) VALUES (
          v_rec.uid, v_ce_id, 'Revised Deadline Submitted',
          v_actor_name || ' revised due date of "' || COALESCE(v_item.title, 'Untitled Item') || '" to ' || p_revised_due_date::text || '.',
          'revised_deadline_submitted', 'item', v_item.id, '/#item-' || v_item.id::text
        ) ON CONFLICT (user_id, change_event_id) DO NOTHING;
      END IF;
    END LOOP;
  END IF;

  RETURN v_revision_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.submit_item_delay_revision(UUID, TEXT, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_item_delay_revision(UUID, TEXT, DATE) TO authenticated, service_role;

-- 7.3 excuse_item_delay(p_delay_event_id, p_reason)
-- Admin-only: marks delay event excused via append-only item_delay_excuses + reversal row in score_ledger.
CREATE OR REPLACE FUNCTION public.excuse_item_delay(
  p_delay_event_id UUID,
  p_reason TEXT
)
RETURNS UUID AS $$
DECLARE
  v_admin_id UUID;
  v_admin_name TEXT := 'Admin';
  v_delay RECORD;
  v_penalty RECORD;
  v_excuse_id UUID;
  v_reversal_id UUID;
  v_created_reversal BOOLEAN := false;
BEGIN
  IF NOT public.is_member() OR public.user_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only workspace administrators can excuse delays.';
  END IF;

  IF p_reason IS NULL OR char_length(trim(p_reason)) < 3 THEN
    RAISE EXCEPTION 'Excuse reason is mandatory (minimum 3 characters).';
  END IF;

  v_admin_id := auth.uid();
  SELECT COALESCE(full_name, 'Admin') INTO v_admin_name
  FROM public.profiles WHERE id = v_admin_id;

  SELECT * INTO v_delay
  FROM public.item_delay_events
  WHERE id = p_delay_event_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delay event not found.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.item_delay_excuses WHERE delay_event_id = p_delay_event_id) THEN
    RAISE EXCEPTION 'Delay event % has already been excused.', p_delay_event_id;
  END IF;

  v_excuse_id := gen_random_uuid();

  SELECT * INTO v_penalty
  FROM public.score_ledger
  WHERE delay_event_id = p_delay_event_id
    AND entry_type = 'penalty'
  LIMIT 1;

  IF FOUND AND v_penalty.point_delta <> 0 THEN
    -- Reuse an existing manual reversal if admin_reverse_score_entry() ran first, so excusing never deadlocks.
    SELECT id INTO v_reversal_id
    FROM public.score_ledger
    WHERE reversal_of_id = v_penalty.id
    LIMIT 1;

    IF v_reversal_id IS NULL THEN
      INSERT INTO public.score_ledger (
        event_id, member_id, item_id, delay_event_id, policy_id,
        entry_type, point_delta, reason, actor_id, source_event_type, source_event_id, reversal_of_id
      ) VALUES (
        'reversal:' || v_penalty.id::text,
        v_penalty.member_id,
        v_penalty.item_id,
        p_delay_event_id,
        v_penalty.policy_id,
        'reversal',
        -v_penalty.point_delta,
        'Excused delay: ' || trim(p_reason),
        v_admin_id,
        'delay_excused',
        v_excuse_id,
        v_penalty.id
      )
      ON CONFLICT (event_id) DO NOTHING
      RETURNING id INTO v_reversal_id;

      IF v_reversal_id IS NOT NULL THEN
        v_created_reversal := true;
      ELSE
        SELECT id INTO v_reversal_id
        FROM public.score_ledger
        WHERE reversal_of_id = v_penalty.id
        LIMIT 1;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.item_delay_excuses (
    id, delay_event_id, excused_by, reason, reversal_ledger_id
  ) VALUES (
    v_excuse_id, p_delay_event_id, v_admin_id, trim(p_reason), v_reversal_id
  );

  IF v_created_reversal THEN
    INSERT INTO public.activity_events (
      event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
    ) VALUES (
      'score_reversed',
      'score',
      v_reversal_id,
      v_admin_id,
      v_admin_name,
      v_admin_name || ' reversed penalty (' || (-v_penalty.point_delta)::text || ' pts) for excused delay',
      jsonb_build_object('member_id', v_penalty.member_id, 'reversal_of_id', v_penalty.id, 'delay_event_id', p_delay_event_id, 'reason', trim(p_reason)),
      'act:score_rev:' || v_reversal_id::text
    ) ON CONFLICT (dedup_key) DO NOTHING;

    INSERT INTO public.notifications (
      user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
    ) VALUES (
      v_penalty.member_id, NULL, 'Delay Excused & Score Restored',
      v_admin_name || ' excused a delayed item penalty (' || (-v_penalty.point_delta)::text || ' pts restored).',
      'score_reversed', 'item', v_penalty.item_id, '/#item-' || v_penalty.item_id::text
    );
  END IF;

  INSERT INTO public.activity_events (
    event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
  ) VALUES (
    'delay_excused',
    'item',
    v_delay.item_id,
    v_admin_id,
    v_admin_name,
    v_admin_name || ' marked delay as excused: ' || LEFT(trim(p_reason), 120),
    jsonb_build_object('delay_event_id', p_delay_event_id, 'excuse_id', v_excuse_id, 'reason', trim(p_reason)),
    'act:delay_excuse:' || v_excuse_id::text
  ) ON CONFLICT (dedup_key) DO NOTHING;

  RETURN v_excuse_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.excuse_item_delay(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.excuse_item_delay(UUID, TEXT) TO authenticated, service_role;

-- 7.4 admin_reverse_score_entry(p_ledger_id, p_reason)
CREATE OR REPLACE FUNCTION public.admin_reverse_score_entry(
  p_ledger_id UUID,
  p_reason TEXT
)
RETURNS UUID AS $$
DECLARE
  v_admin_id UUID;
  v_admin_name TEXT := 'Admin';
  v_target RECORD;
  v_reversal_id UUID;
BEGIN
  IF NOT public.is_member() OR public.user_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only workspace administrators can reverse score entries.';
  END IF;

  IF p_reason IS NULL OR char_length(trim(p_reason)) < 3 THEN
    RAISE EXCEPTION 'Reversal reason is mandatory (minimum 3 characters).';
  END IF;

  v_admin_id := auth.uid();
  SELECT COALESCE(full_name, 'Admin') INTO v_admin_name
  FROM public.profiles WHERE id = v_admin_id;

  SELECT * INTO v_target
  FROM public.score_ledger
  WHERE id = p_ledger_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Score ledger entry not found.';
  END IF;

  IF v_target.entry_type = 'reversal' THEN
    RAISE EXCEPTION 'Cannot reverse a reversal entry.';
  END IF;

  INSERT INTO public.score_ledger (
    event_id, member_id, item_id, delay_event_id, policy_id,
    entry_type, point_delta, reason, actor_id, source_event_type, source_event_id, reversal_of_id
  ) VALUES (
    'reversal:' || v_target.id::text,
    v_target.member_id,
    v_target.item_id,
    v_target.delay_event_id,
    v_target.policy_id,
    'reversal',
    -v_target.point_delta,
    trim(p_reason),
    v_admin_id,
    'admin_reversal',
    v_target.id,
    v_target.id
  )
  ON CONFLICT (event_id) DO NOTHING
  RETURNING id INTO v_reversal_id;

  IF v_reversal_id IS NULL THEN
    RAISE EXCEPTION 'Score entry % has already been reversed.', p_ledger_id;
  END IF;

  INSERT INTO public.activity_events (
    event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
  ) VALUES (
    'score_reversed',
    'score',
    v_reversal_id,
    v_admin_id,
    v_admin_name,
    v_admin_name || ' reversed score entry (' || (-v_target.point_delta)::text || ' pts): ' || LEFT(trim(p_reason), 100),
    jsonb_build_object('member_id', v_target.member_id, 'reversal_of_id', v_target.id, 'point_delta', -v_target.point_delta),
    'act:score_rev:' || v_reversal_id::text
  ) ON CONFLICT (dedup_key) DO NOTHING;

  INSERT INTO public.notifications (
    user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
  ) VALUES (
    v_target.member_id, NULL, 'Performance Score Reversal',
    v_admin_name || ' reversed a score adjustment (' || (-v_target.point_delta)::text || ' pts).',
    'score_reversed', COALESCE(CASE WHEN v_target.item_id IS NOT NULL THEN 'item' END, 'system'), COALESCE(v_target.item_id, v_reversal_id),
    CASE WHEN v_target.item_id IS NOT NULL THEN '/#item-' || v_target.item_id::text ELSE NULL END
  );

  RETURN v_reversal_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.admin_reverse_score_entry(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reverse_score_entry(UUID, TEXT) TO authenticated, service_role;

-- 7.5 admin_adjust_score(p_member_id, p_point_delta, p_reason, p_item_id, p_idempotency_key)
CREATE OR REPLACE FUNCTION public.admin_adjust_score(
  p_member_id UUID,
  p_point_delta INTEGER,
  p_reason TEXT,
  p_item_id UUID DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS UUID AS $$
DECLARE
  v_admin_id UUID;
  v_admin_name TEXT := 'Admin';
  v_trimmed_key TEXT;
  v_event_key TEXT;
  v_entry_type TEXT;
  v_ledger_id UUID;
  v_existing RECORD;
BEGIN
  IF NOT public.is_member() OR public.user_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only workspace administrators can adjust performance scores.';
  END IF;

  IF p_point_delta IS NULL OR p_point_delta = 0 THEN
    RAISE EXCEPTION 'Point delta must be a non-zero integer.';
  END IF;

  IF p_reason IS NULL OR char_length(trim(p_reason)) < 3 THEN
    RAISE EXCEPTION 'Adjustment reason is mandatory (minimum 3 characters).';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_member_id AND is_active = true) THEN
    RAISE EXCEPTION 'Target member does not exist or is inactive.';
  END IF;

  v_admin_id := auth.uid();
  SELECT COALESCE(full_name, 'Admin') INTO v_admin_name
  FROM public.profiles WHERE id = v_admin_id;

  v_trimmed_key := NULLIF(trim(p_idempotency_key), '');
  IF v_trimmed_key IS NOT NULL THEN
    v_event_key := CASE WHEN v_trimmed_key LIKE 'manual:%' THEN v_trimmed_key ELSE 'manual:' || v_trimmed_key END;
  ELSE
    v_event_key := 'manual:' || gen_random_uuid()::text;
  END IF;
  v_entry_type := CASE WHEN p_point_delta > 0 THEN 'reward' ELSE 'adjustment' END;

  INSERT INTO public.score_ledger (
    event_id, member_id, item_id, entry_type, point_delta, reason, actor_id, source_event_type
  ) VALUES (
    v_event_key, p_member_id, p_item_id, v_entry_type, p_point_delta, trim(p_reason), v_admin_id, 'admin_adjustment'
  )
  ON CONFLICT (event_id) DO NOTHING
  RETURNING id INTO v_ledger_id;

  IF v_ledger_id IS NULL THEN
    SELECT id, member_id, point_delta INTO v_existing
    FROM public.score_ledger WHERE event_id = v_event_key;
    IF v_existing.member_id IS DISTINCT FROM p_member_id OR v_existing.point_delta IS DISTINCT FROM p_point_delta THEN
      RAISE EXCEPTION 'Idempotency key % already used for a different score adjustment payload.', v_event_key;
    END IF;
    RETURN v_existing.id;
  END IF;

  INSERT INTO public.activity_events (
    event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key
  ) VALUES (
    'score_adjusted',
    'score',
    v_ledger_id,
    v_admin_id,
    v_admin_name,
    v_admin_name || ' recorded ' || CASE WHEN p_point_delta > 0 THEN '+' ELSE '' END || p_point_delta::text || ' pts: ' || LEFT(trim(p_reason), 100),
    jsonb_build_object('member_id', p_member_id, 'point_delta', p_point_delta, 'item_id', p_item_id),
    'act:score_adj:' || v_ledger_id::text
  ) ON CONFLICT (dedup_key) DO NOTHING;

  INSERT INTO public.notifications (
    user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url
  ) VALUES (
    p_member_id, NULL, 'Performance Score Adjusted',
    v_admin_name || ' adjusted your score by ' || CASE WHEN p_point_delta > 0 THEN '+' ELSE '' END || p_point_delta::text || ' pts.',
    'score_adjusted', COALESCE(CASE WHEN p_item_id IS NOT NULL THEN 'item' END, 'system'), COALESCE(p_item_id, v_ledger_id),
    CASE WHEN p_item_id IS NOT NULL THEN '/#item-' || p_item_id::text ELSE NULL END
  );

  RETURN v_ledger_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.admin_adjust_score(UUID, INTEGER, TEXT, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_adjust_score(UUID, INTEGER, TEXT, UUID, TEXT) TO authenticated, service_role;


-- ************************************************************
-- 8. DERIVED ACCOUNTABILITY & SCORE VIEWS (security_invoker)
-- ************************************************************

CREATE OR REPLACE VIEW public.item_accountability_summary
WITH (security_invoker = true) AS
SELECT
  i.id AS item_id,
  i.title,
  i.status,
  i.assignee_id,
  i.due_date,
  i.original_due_date,
  i.completed_at,
  i.cancelled_at,
  (i.status IN ('Approved', 'Scheduled', 'Posted')) AS is_completed,
  (i.status = 'Cancelled') AS is_cancelled,
  (
    i.due_date IS NOT NULL
    AND (now() AT TIME ZONE 'UTC')::date > i.due_date
    AND i.status NOT IN ('Approved', 'Scheduled', 'Posted', 'Cancelled')
  ) AS is_overdue,
  COALESCE(ev.delay_event_count, 0) AS delay_event_count,
  COALESCE(rev.revision_count, 0) AS revision_count,
  COALESCE(ex.is_excused, false) AS is_excused,
  (
    (
      i.due_date IS NOT NULL
      AND (now() AT TIME ZONE 'UTC')::date > i.due_date
      AND i.status NOT IN ('Approved', 'Scheduled', 'Posted', 'Cancelled')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.item_delay_revisions r
      WHERE r.item_id = i.id
        AND r.revised_due_date >= (now() AT TIME ZONE 'UTC')::date
    )
  ) AS needs_delay_explanation,
  ev.latest_detected_at,
  rev.latest_delay_reason,
  rev.latest_revised_due_date
FROM public.items i
LEFT JOIN LATERAL (
  SELECT
    COUNT(*)::INT AS delay_event_count,
    MAX(de.detected_at) AS latest_detected_at
  FROM public.item_delay_events de
  WHERE de.item_id = i.id
) ev ON true
LEFT JOIN LATERAL (
  SELECT
    COUNT(*)::INT AS revision_count,
    (ARRAY_AGG(r.reason ORDER BY r.created_at DESC))[1] AS latest_delay_reason,
    (ARRAY_AGG(r.revised_due_date ORDER BY r.created_at DESC))[1] AS latest_revised_due_date
  FROM public.item_delay_revisions r
  WHERE r.item_id = i.id
) rev ON true
LEFT JOIN LATERAL (
  SELECT COALESCE((
    SELECT EXISTS (
      SELECT 1 FROM public.item_delay_excuses ex2 WHERE ex2.delay_event_id = latest_de.id
    )
    FROM public.item_delay_events latest_de
    WHERE latest_de.item_id = i.id
    ORDER BY latest_de.detected_at DESC, latest_de.id DESC
    LIMIT 1
  ), false) AS is_excused
) ex ON true;

CREATE OR REPLACE VIEW public.member_score_totals
WITH (security_invoker = true) AS
SELECT
  p.id AS member_id,
  p.full_name,
  p.role,
  p.is_active,
  COALESCE(SUM(l.point_delta), 0)::BIGINT AS total_score,
  COUNT(l.id)::INT AS ledger_entry_count,
  MAX(l.created_at) AS last_scored_at
FROM public.profiles p
LEFT JOIN public.score_ledger l ON l.member_id = p.id
WHERE public.is_member()
  AND (
    (
      public.user_role() = 'admin'
      AND (
        p.is_active = true
        OR EXISTS (SELECT 1 FROM public.score_ledger sl WHERE sl.member_id = p.id)
      )
    )
    OR (p.id = auth.uid() AND p.is_active = true)
  )
GROUP BY p.id, p.full_name, p.role, p.is_active;


-- ************************************************************
-- 9. ROW LEVEL SECURITY & GRANTS FOR NEW OBJECTS
-- ************************************************************

ALTER TABLE public.penalty_policies     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.item_delay_events    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.item_delay_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.item_delay_excuses   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.score_ledger         ENABLE ROW LEVEL SECURITY;

-- penalty_policies
DROP POLICY IF EXISTS "penalty_policies: select for members" ON public.penalty_policies;
DROP POLICY IF EXISTS "penalty_policies: write for admin" ON public.penalty_policies;

CREATE POLICY "penalty_policies: select for members"
  ON public.penalty_policies FOR SELECT
  TO authenticated
  USING (public.is_member());

CREATE POLICY "penalty_policies: write for admin"
  ON public.penalty_policies FOR ALL
  TO authenticated
  USING (public.is_member() AND public.user_role() = 'admin')
  WITH CHECK (public.is_member() AND public.user_role() = 'admin');

-- item_delay_events (visible to all active members who can see the item; no client writes)
DROP POLICY IF EXISTS "item_delay_events: select scoped" ON public.item_delay_events;
CREATE POLICY "item_delay_events: select scoped"
  ON public.item_delay_events FOR SELECT
  TO authenticated
  USING (
    public.is_member() AND
    EXISTS (SELECT 1 FROM public.items i WHERE i.id = item_delay_events.item_id)
  );

-- item_delay_revisions (visible to all active members who can see the item; append via RPC only)
DROP POLICY IF EXISTS "item_delay_revisions: select scoped" ON public.item_delay_revisions;
CREATE POLICY "item_delay_revisions: select scoped"
  ON public.item_delay_revisions FOR SELECT
  TO authenticated
  USING (
    public.is_member() AND
    EXISTS (SELECT 1 FROM public.items i WHERE i.id = item_delay_revisions.item_id)
  );

-- item_delay_excuses (visible to all active members who can see the item; append via RPC only)
DROP POLICY IF EXISTS "item_delay_excuses: select scoped" ON public.item_delay_excuses;
CREATE POLICY "item_delay_excuses: select scoped"
  ON public.item_delay_excuses FOR SELECT
  TO authenticated
  USING (
    public.is_member() AND
    EXISTS (
      SELECT 1 FROM public.item_delay_events de
      JOIN public.items i ON i.id = de.item_id
      WHERE de.id = item_delay_excuses.delay_event_id
    )
  );

-- score_ledger (scores visible strictly to the member themselves and admins; no client INSERT/UPDATE/DELETE)
DROP POLICY IF EXISTS "score_ledger: select own or admin" ON public.score_ledger;
CREATE POLICY "score_ledger: select own or admin"
  ON public.score_ledger FOR SELECT
  TO authenticated
  USING (
    public.is_member() AND
    (member_id = auth.uid() OR public.user_role() = 'admin')
  );

-- Explicit Grants (Zero UPDATE/DELETE/INSERT on append-only tables for client roles)
REVOKE ALL ON TABLE public.penalty_policies FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.penalty_policies TO authenticated;
GRANT ALL ON TABLE public.penalty_policies TO service_role;

REVOKE ALL ON TABLE public.item_delay_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.item_delay_events TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.item_delay_events TO service_role;

REVOKE ALL ON TABLE public.item_delay_revisions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.item_delay_revisions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.item_delay_revisions TO service_role;

REVOKE ALL ON TABLE public.item_delay_excuses FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.item_delay_excuses TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.item_delay_excuses TO service_role;

REVOKE ALL ON TABLE public.score_ledger FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.score_ledger TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.score_ledger TO service_role;

REVOKE ALL ON public.item_accountability_summary FROM PUBLIC, anon;
GRANT SELECT ON public.item_accountability_summary TO authenticated, service_role;

REVOKE ALL ON public.member_score_totals FROM PUBLIC, anon;
GRANT SELECT ON public.member_score_totals TO authenticated, service_role;
