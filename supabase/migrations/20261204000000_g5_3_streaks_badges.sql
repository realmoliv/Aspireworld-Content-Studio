-- ============================================================
-- Aspire World Content Studio — G5.3 Weekly IST Consistency & Badges
-- Scope: Append-only item_eligibility_snapshots, monotonic
--        evaluation_version sequence, member_weekly_streaks,
--        recalculate_member_streaks() + finalize_completed_weeks(),
--        item_delay_revisions & reversal recalculation hooks,
--        dormant-by-default badge awarding (first_on_time, streak_5),
--        and append-only admin-only badge revocations.
-- Migration: 20261204000000_g5_3_streaks_badges.sql
-- ============================================================

-- ************************************************************
-- 1. EPOCH CONFIG & MONOTONIC EVALUATION SEQUENCE
-- ************************************************************

CREATE TABLE IF NOT EXISTS public.g5_streak_config (
  id             INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  epoch_week_ist DATE    NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.g5_streak_config (id, epoch_week_ist)
VALUES (1, date_trunc('week', now() AT TIME ZONE 'Asia/Kolkata')::date)
ON CONFLICT (id) DO NOTHING;

DROP TRIGGER IF EXISTS trg_protect_g5_streak_config ON public.g5_streak_config;
CREATE TRIGGER trg_protect_g5_streak_config
  BEFORE UPDATE OR DELETE ON public.g5_streak_config
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

REVOKE ALL ON TABLE public.g5_streak_config FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.g5_streak_config TO authenticated;
GRANT ALL ON TABLE public.g5_streak_config TO service_role;

CREATE SEQUENCE IF NOT EXISTS public.g5_streak_eval_version_seq;


-- ************************************************************
-- 2. APPEND-ONLY ITEM ELIGIBILITY SNAPSHOTS
-- ************************************************************

CREATE TABLE IF NOT EXISTS public.item_eligibility_snapshots (
  id                BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id           UUID        NOT NULL,
  assignee_id       UUID,
  prev_assignee_id  UUID,
  status            TEXT        NOT NULL,
  due_date          DATE,
  original_due_date DATE,
  event_source      TEXT        NOT NULL CHECK (event_source IN ('insert', 'update', 'delete')),
  recorded_at       TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  week_start_ist    DATE        NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_item_elig_snapshots_item_order
  ON public.item_eligibility_snapshots(item_id, recorded_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_item_elig_snapshots_assignee_week
  ON public.item_eligibility_snapshots(assignee_id, week_start_ist);

DROP TRIGGER IF EXISTS trg_protect_item_eligibility_snapshots ON public.item_eligibility_snapshots;
CREATE TRIGGER trg_protect_item_eligibility_snapshots
  BEFORE UPDATE OR DELETE ON public.item_eligibility_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

ALTER TABLE public.item_eligibility_snapshots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "item_eligibility_snapshots: select for members" ON public.item_eligibility_snapshots;
CREATE POLICY "item_eligibility_snapshots: select for members"
  ON public.item_eligibility_snapshots FOR SELECT TO authenticated
  USING (public.is_member());

REVOKE ALL ON TABLE public.item_eligibility_snapshots FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.item_eligibility_snapshots TO authenticated;
GRANT ALL ON TABLE public.item_eligibility_snapshots TO service_role;


-- ************************************************************
-- 3. MEMBER WEEKLY STREAKS TABLE
-- ************************************************************

CREATE TABLE IF NOT EXISTS public.member_weekly_streaks (
  member_id          UUID        NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  week_start_ist     DATE        NOT NULL,
  outcome            TEXT        NOT NULL CHECK (outcome IN ('qualify', 'pause', 'break', 'pending')),
  streak_count       INTEGER     NOT NULL CHECK (streak_count >= 0),
  is_finalized       BOOLEAN     NOT NULL DEFAULT false,
  evaluation_version BIGINT      NOT NULL,
  evaluated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, week_start_ist)
);

CREATE INDEX IF NOT EXISTS idx_member_weekly_streaks_week
  ON public.member_weekly_streaks(week_start_ist DESC, member_id);

ALTER TABLE public.member_weekly_streaks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "member_weekly_streaks: select own or admin" ON public.member_weekly_streaks;
CREATE POLICY "member_weekly_streaks: select own or admin"
  ON public.member_weekly_streaks FOR SELECT TO authenticated
  USING (
    public.is_member()
    AND public.user_role() <> 'reviewer'
    AND (member_id = auth.uid() OR public.user_role() = 'admin')
  );

REVOKE ALL ON TABLE public.member_weekly_streaks FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.member_weekly_streaks TO authenticated;
GRANT ALL ON TABLE public.member_weekly_streaks TO service_role;


-- ************************************************************
-- 4. APPEND-ONLY BADGE REVOCATIONS & ACTIVE BADGES VIEW
-- ************************************************************

CREATE TABLE IF NOT EXISTS public.member_badge_revocations (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  member_badge_id UUID        NOT NULL UNIQUE REFERENCES public.member_badges(id) ON DELETE RESTRICT,
  revoked_by      UUID        NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  reason          TEXT        NOT NULL CHECK (char_length(trim(reason)) >= 5),
  revoked_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_protect_member_badge_revocations ON public.member_badge_revocations;
CREATE TRIGGER trg_protect_member_badge_revocations
  BEFORE UPDATE OR DELETE ON public.member_badge_revocations
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

ALTER TABLE public.member_badge_revocations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "member_badge_revocations: select own or admin" ON public.member_badge_revocations;
CREATE POLICY "member_badge_revocations: select own or admin"
  ON public.member_badge_revocations FOR SELECT TO authenticated
  USING (
    public.is_member() AND (
      public.user_role() = 'admin'
      OR EXISTS (
        SELECT 1 FROM public.member_badges mb
        WHERE mb.id = member_badge_revocations.member_badge_id
          AND mb.member_id = auth.uid()
      )
    )
  );

REVOKE ALL ON TABLE public.member_badge_revocations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.member_badge_revocations TO authenticated;
GRANT ALL ON TABLE public.member_badge_revocations TO service_role;

CREATE OR REPLACE VIEW public.active_member_badges
WITH (security_invoker = true) AS
SELECT mb.*
FROM public.member_badges mb
WHERE NOT EXISTS (
  SELECT 1
  FROM public.member_badge_revocations r
  WHERE r.member_badge_id = mb.id
);

GRANT SELECT ON public.active_member_badges TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.revoke_member_badge(
  p_member_badge_id UUID,
  p_reason          TEXT
)
RETURNS UUID AS $$
DECLARE
  v_uid           UUID;
  v_admin_name    TEXT;
  v_badge_row     RECORD;
  v_revocation_id UUID;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT public.is_member() OR public.user_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only active workspace administrators can revoke badges.';
  END IF;

  IF p_reason IS NULL OR char_length(trim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'Revocation reason is required (minimum 5 characters).';
  END IF;

  SELECT full_name INTO v_admin_name
  FROM public.profiles
  WHERE id = v_uid AND is_active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active administrator profile required.';
  END IF;

  SELECT * INTO v_badge_row
  FROM public.member_badges
  WHERE id = p_member_badge_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Member badge record not found.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.member_badge_revocations WHERE member_badge_id = p_member_badge_id) THEN
    RAISE EXCEPTION 'Badge % has already been revoked.', p_member_badge_id;
  END IF;

  INSERT INTO public.member_badge_revocations (member_badge_id, revoked_by, reason)
  VALUES (p_member_badge_id, v_uid, trim(p_reason))
  RETURNING id INTO v_revocation_id;

  INSERT INTO public.activity_events (
    event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata
  ) VALUES (
    'badge_revoked',
    'system',
    p_member_badge_id,
    v_uid,
    COALESCE(v_admin_name, 'Admin'),
    format('Badge award %s revoked by admin', p_member_badge_id),
    jsonb_build_object(
      'member_badge_id', p_member_badge_id,
      'member_id', v_badge_row.member_id,
      'badge_id', v_badge_row.badge_id,
      'reason', trim(p_reason),
      'revocation_id', v_revocation_id
    )
  );

  RETURN v_revocation_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.revoke_member_badge(UUID, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.revoke_member_badge(UUID, TEXT) TO authenticated;


-- ************************************************************
-- 5. STREAK RECALCULATION, LAZY FINALIZATION & BADGE AWARDING
-- ************************************************************

CREATE OR REPLACE FUNCTION public.recalculate_member_streaks(
  p_member_id     UUID,
  p_from_week_ist DATE DEFAULT NULL
)
RETURNS VOID AS $$
DECLARE
  v_epoch          DATE;
  v_current_week   DATE := date_trunc('week', now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_start_week     DATE;
  v_w              DATE;
  v_w_start_utc    TIMESTAMPTZ;
  v_w_end_utc      TIMESTAMPTZ;
  v_prev_streak    INTEGER := 0;
  v_new_streak     INTEGER;
  v_outcome        TEXT;
  v_is_final       BOOLEAN;
  v_has_delay      BOOLEAN;
  v_has_completion BOOLEAN;
  v_has_eligible   BOOLEAN;
  v_version        BIGINT;
  v_streak5_badge  RECORD;
BEGIN
  IF p_member_id IS NULL THEN
    RETURN;
  END IF;

  -- Serialize concurrent recalculations for this member.
  PERFORM pg_advisory_xact_lock(hashtext('g5_streak:' || p_member_id::text));

  SELECT epoch_week_ist INTO v_epoch FROM public.g5_streak_config WHERE id = 1;
  v_epoch := COALESCE(v_epoch, v_current_week);

  v_start_week := GREATEST(v_epoch, COALESCE(p_from_week_ist, v_epoch));
  IF v_start_week > v_current_week THEN
    v_start_week := v_current_week;
  END IF;

  SELECT COALESCE(streak_count, 0) INTO v_prev_streak
  FROM public.member_weekly_streaks
  WHERE member_id = p_member_id
    AND week_start_ist = v_start_week - 7;

  v_prev_streak := COALESCE(v_prev_streak, 0);
  v_version := nextval('public.g5_streak_eval_version_seq');

  SELECT id, is_active INTO v_streak5_badge
  FROM public.badge_definitions
  WHERE badge_key = 'streak_5';

  v_w := v_start_week;
  WHILE v_w <= v_current_week LOOP
    v_w_start_utc := (v_w::timestamp AT TIME ZONE 'Asia/Kolkata');
    v_w_end_utc   := ((v_w + 7)::timestamp AT TIME ZONE 'Asia/Kolkata');
    v_is_final    := (v_w < v_current_week);

    -- 1. Any unexcused delay attributable to p_member_id in week v_w
    SELECT EXISTS (
      SELECT 1
      FROM public.item_delay_events d
      WHERE d.member_id = p_member_id
        AND (d.effective_due_date + 1) BETWEEN v_w AND (v_w + 6)
        AND NOT EXISTS (
          SELECT 1 FROM public.item_delay_excuses e WHERE e.delay_event_id = d.id
        )
    ) INTO v_has_delay;

    -- 2. First-approval assignee/solo base reward (non-reversed) in week v_w (IST)
    --    Creator shares and on-time bonus rows never count toward completion.
    SELECT EXISTS (
      SELECT 1
      FROM public.score_ledger s
      JOIN public.item_approval_events a ON a.id = s.source_event_id
      WHERE s.member_id = p_member_id
        AND s.entry_type = 'reward'
        AND (s.event_id LIKE 'reward:base:%:assignee' OR s.event_id LIKE 'reward:base:%:solo')
        AND a.is_first_approval = true
        AND (a.approved_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN v_w AND (v_w + 6)
        AND NOT EXISTS (
          SELECT 1
          FROM public.score_ledger rev
          WHERE rev.reversal_of_id = s.id
            AND rev.entry_type = 'reversal'
        )
    ) INTO v_has_completion;

    -- 3. Eligible active-work snapshot interval overlapping [v_w_start_utc, v_w_end_utc)
    WITH ordered AS (
      SELECT
        s.item_id,
        s.assignee_id,
        s.status,
        s.recorded_at,
        COALESCE(
          LEAD(s.recorded_at) OVER (PARTITION BY s.item_id ORDER BY s.recorded_at ASC, s.id ASC),
          CASE WHEN s.event_source = 'delete' THEN s.recorded_at ELSE now() END
        ) AS next_ts
      FROM public.item_eligibility_snapshots s
    )
    SELECT EXISTS (
      SELECT 1
      FROM ordered o
      WHERE o.assignee_id = p_member_id
        AND o.status IN ('Briefed', 'In Design/Edit', 'In Review')
        AND o.recorded_at < o.next_ts
        AND o.recorded_at < v_w_end_utc
        AND o.next_ts > v_w_start_utc
    ) INTO v_has_eligible;

    IF v_has_delay THEN
      v_outcome    := 'break';
      v_new_streak := 0;
    ELSIF v_has_completion THEN
      v_outcome    := 'qualify';
      v_new_streak := v_prev_streak + 1;
    ELSIF v_is_final AND v_has_eligible THEN
      v_outcome    := 'break';
      v_new_streak := 0;
    ELSIF NOT v_is_final THEN
      v_outcome    := 'pending';
      v_new_streak := v_prev_streak;
    ELSE
      v_outcome    := 'pause';
      v_new_streak := v_prev_streak;
    END IF;

    INSERT INTO public.member_weekly_streaks (
      member_id, week_start_ist, outcome, streak_count, is_finalized, evaluation_version, evaluated_at
    ) VALUES (
      p_member_id, v_w, v_outcome, v_new_streak, v_is_final, v_version, now()
    )
    ON CONFLICT (member_id, week_start_ist) DO UPDATE SET
      outcome            = EXCLUDED.outcome,
      streak_count       = EXCLUDED.streak_count,
      is_finalized       = EXCLUDED.is_finalized,
      evaluation_version = EXCLUDED.evaluation_version,
      evaluated_at       = EXCLUDED.evaluated_at
    WHERE public.member_weekly_streaks.evaluation_version < EXCLUDED.evaluation_version;

    -- Award streak_5 badge only when badge definition is explicitly active.
    IF v_streak5_badge.id IS NOT NULL
       AND v_streak5_badge.is_active
       AND v_outcome = 'qualify'
       AND v_new_streak >= 5
       AND (v_new_streak % 5) = 0 THEN
      INSERT INTO public.member_badges (member_id, badge_id, period_key, metadata)
      VALUES (
        p_member_id,
        v_streak5_badge.id,
        'streak:' || v_w::text || ':milestone:' || v_new_streak::text,
        jsonb_build_object('week_start_ist', v_w, 'streak_count', v_new_streak)
      )
      ON CONFLICT (member_id, badge_id, period_key) DO NOTHING;
    END IF;

    v_prev_streak := v_new_streak;
    v_w := v_w + 7;
  END LOOP;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.recalculate_member_streaks(UUID, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_member_streaks(UUID, DATE) TO service_role;

CREATE OR REPLACE FUNCTION public.finalize_completed_weeks(p_member_id UUID DEFAULT NULL)
RETURNS INTEGER AS $$
DECLARE
  v_epoch        DATE;
  v_current_week DATE := date_trunc('week', now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_rec          RECORD;
  v_count        INTEGER := 0;
  v_from_week    DATE;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_member() THEN
    RAISE EXCEPTION 'Workspace membership required.';
  END IF;

  SELECT epoch_week_ist INTO v_epoch FROM public.g5_streak_config WHERE id = 1;
  v_epoch := COALESCE(v_epoch, v_current_week);

  FOR v_rec IN
    SELECT p.id
    FROM public.profiles p
    WHERE p.role <> 'reviewer'
      AND (p_member_id IS NULL OR p.id = p_member_id)
  LOOP
    SELECT MIN(gs.w::date) INTO v_from_week
    FROM generate_series(v_epoch::timestamp, v_current_week::timestamp, interval '7 days') AS gs(w)
    LEFT JOIN public.member_weekly_streaks m
      ON m.member_id = v_rec.id
     AND m.week_start_ist = gs.w::date
    WHERE m.week_start_ist IS NULL
       OR (gs.w::date < v_current_week AND m.is_finalized = false);

    IF v_from_week IS NOT NULL THEN
      PERFORM public.recalculate_member_streaks(v_rec.id, v_from_week);
      v_count := v_count + 1;
    END IF;
  END LOOP;

  RETURN v_count;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.finalize_completed_weeks(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finalize_completed_weeks(UUID) TO authenticated, service_role;


-- ************************************************************
-- 6. SNAPSHOT & RECALCULATION TRIGGERS
-- ************************************************************

CREATE OR REPLACE FUNCTION public.record_item_eligibility_snapshot()
RETURNS TRIGGER AS $$
DECLARE
  v_now      TIMESTAMPTZ := clock_timestamp();
  v_week_ist DATE := date_trunc('week', v_now AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.item_eligibility_snapshots (
      item_id, assignee_id, prev_assignee_id, status, due_date, original_due_date, event_source, recorded_at, week_start_ist
    ) VALUES (
      NEW.id, NEW.assignee_id, NULL, NEW.status, NEW.due_date, NEW.original_due_date, 'insert', v_now, v_week_ist
    );
    IF NEW.assignee_id IS NOT NULL THEN
      PERFORM public.recalculate_member_streaks(NEW.assignee_id, v_week_ist);
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    INSERT INTO public.item_eligibility_snapshots (
      item_id, assignee_id, prev_assignee_id, status, due_date, original_due_date, event_source, recorded_at, week_start_ist
    ) VALUES (
      OLD.id, OLD.assignee_id, OLD.assignee_id, 'Deleted', OLD.due_date, OLD.original_due_date, 'delete', v_now, v_week_ist
    );
    IF OLD.assignee_id IS NOT NULL THEN
      PERFORM public.recalculate_member_streaks(OLD.assignee_id, v_week_ist);
    END IF;
    RETURN OLD;
  END IF;

  -- TG_OP = 'UPDATE': record only when assignee, status, or due_date actually changes.
  IF OLD.assignee_id IS DISTINCT FROM NEW.assignee_id
     OR OLD.status IS DISTINCT FROM NEW.status
     OR OLD.due_date IS DISTINCT FROM NEW.due_date THEN
    INSERT INTO public.item_eligibility_snapshots (
      item_id, assignee_id, prev_assignee_id, status, due_date, original_due_date, event_source, recorded_at, week_start_ist
    ) VALUES (
      NEW.id, NEW.assignee_id, OLD.assignee_id, NEW.status, NEW.due_date, NEW.original_due_date, 'update', v_now, v_week_ist
    );

    IF OLD.assignee_id IS NOT NULL THEN
      PERFORM public.recalculate_member_streaks(OLD.assignee_id, v_week_ist);
    END IF;
    IF NEW.assignee_id IS NOT NULL AND NEW.assignee_id IS DISTINCT FROM OLD.assignee_id THEN
      PERFORM public.recalculate_member_streaks(NEW.assignee_id, v_week_ist);
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_90_record_item_eligibility_snapshot ON public.items;
CREATE TRIGGER trg_90_record_item_eligibility_snapshot
  AFTER INSERT OR UPDATE ON public.items
  FOR EACH ROW EXECUTE FUNCTION public.record_item_eligibility_snapshot();

DROP TRIGGER IF EXISTS trg_z_record_item_delete_snapshot ON public.items;
CREATE TRIGGER trg_z_record_item_delete_snapshot
  BEFORE DELETE ON public.items
  FOR EACH ROW EXECUTE FUNCTION public.record_item_eligibility_snapshot();

REVOKE ALL ON FUNCTION public.record_item_eligibility_snapshot() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.handle_g5_streak_dependencies()
RETURNS TRIGGER AS $$
DECLARE
  v_week_ist   DATE;
  v_delay      RECORD;
  v_orig_led   RECORD;
  v_app_ev     RECORD;
  v_badge      RECORD;
  v_assignee   UUID;
BEGIN
  IF TG_TABLE_NAME = 'item_approval_events' THEN
    v_week_ist := date_trunc('week', NEW.approved_at AT TIME ZONE 'Asia/Kolkata')::date;

    IF NEW.is_first_approval AND NEW.is_on_time AND NEW.reward_issued THEN
      SELECT id, is_active INTO v_badge
      FROM public.badge_definitions
      WHERE badge_key = 'first_on_time';

      IF v_badge.id IS NOT NULL AND v_badge.is_active THEN
        INSERT INTO public.member_badges (member_id, badge_id, period_key, item_id, metadata)
        VALUES (
          NEW.assignee_id_snapshot,
          v_badge.id,
          'lifetime',
          NEW.item_id,
          jsonb_build_object('approval_event_id', NEW.id)
        )
        ON CONFLICT (member_id, badge_id, period_key) DO NOTHING;
      END IF;
    END IF;

    PERFORM public.recalculate_member_streaks(NEW.assignee_id_snapshot, v_week_ist);
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'item_delay_events' THEN
    IF NEW.member_id IS NOT NULL THEN
      v_week_ist := date_trunc('week', (NEW.effective_due_date + 1)::timestamp)::date;
      PERFORM public.recalculate_member_streaks(NEW.member_id, v_week_ist);
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'item_delay_excuses' THEN
    SELECT member_id, effective_due_date INTO v_delay
    FROM public.item_delay_events
    WHERE id = NEW.delay_event_id;

    IF FOUND AND v_delay.member_id IS NOT NULL THEN
      v_week_ist := date_trunc('week', (v_delay.effective_due_date + 1)::timestamp)::date;
      PERFORM public.recalculate_member_streaks(v_delay.member_id, v_week_ist);
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'item_delay_revisions' THEN
    SELECT assignee_id INTO v_assignee FROM public.items WHERE id = NEW.item_id;
    IF v_assignee IS NOT NULL THEN
      v_week_ist := date_trunc('week', NEW.created_at AT TIME ZONE 'Asia/Kolkata')::date;
      PERFORM public.recalculate_member_streaks(v_assignee, v_week_ist);
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'score_ledger' THEN
    IF NEW.entry_type = 'reward'
       AND (NEW.event_id LIKE 'reward:base:%:assignee' OR NEW.event_id LIKE 'reward:base:%:solo') THEN
      SELECT approved_at, assignee_id_snapshot INTO v_app_ev
      FROM public.item_approval_events
      WHERE id = NEW.source_event_id;

      IF FOUND THEN
        v_week_ist := date_trunc('week', v_app_ev.approved_at AT TIME ZONE 'Asia/Kolkata')::date;
        PERFORM public.recalculate_member_streaks(v_app_ev.assignee_id_snapshot, v_week_ist);
      END IF;
    ELSIF NEW.entry_type = 'reversal' AND NEW.reversal_of_id IS NOT NULL THEN
      SELECT * INTO v_orig_led FROM public.score_ledger WHERE id = NEW.reversal_of_id;
      IF FOUND
         AND v_orig_led.entry_type = 'reward'
         AND (v_orig_led.event_id LIKE 'reward:base:%:assignee' OR v_orig_led.event_id LIKE 'reward:base:%:solo') THEN
        SELECT approved_at, assignee_id_snapshot INTO v_app_ev
        FROM public.item_approval_events
        WHERE id = v_orig_led.source_event_id;

        IF FOUND THEN
          v_week_ist := date_trunc('week', v_app_ev.approved_at AT TIME ZONE 'Asia/Kolkata')::date;
          PERFORM public.recalculate_member_streaks(v_app_ev.assignee_id_snapshot, v_week_ist);
        END IF;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_g5_3_approval_streaks ON public.item_approval_events;
CREATE TRIGGER trg_g5_3_approval_streaks
  AFTER INSERT ON public.item_approval_events
  FOR EACH ROW EXECUTE FUNCTION public.handle_g5_streak_dependencies();

DROP TRIGGER IF EXISTS trg_g5_3_delay_streaks ON public.item_delay_events;
CREATE TRIGGER trg_g5_3_delay_streaks
  AFTER INSERT ON public.item_delay_events
  FOR EACH ROW EXECUTE FUNCTION public.handle_g5_streak_dependencies();

DROP TRIGGER IF EXISTS trg_g5_3_excuse_streaks ON public.item_delay_excuses;
CREATE TRIGGER trg_g5_3_excuse_streaks
  AFTER INSERT ON public.item_delay_excuses
  FOR EACH ROW EXECUTE FUNCTION public.handle_g5_streak_dependencies();

DROP TRIGGER IF EXISTS trg_g5_3_revision_streaks ON public.item_delay_revisions;
CREATE TRIGGER trg_g5_3_revision_streaks
  AFTER INSERT ON public.item_delay_revisions
  FOR EACH ROW EXECUTE FUNCTION public.handle_g5_streak_dependencies();

DROP TRIGGER IF EXISTS trg_g5_3_reversal_streaks ON public.score_ledger;
CREATE TRIGGER trg_g5_3_reversal_streaks
  AFTER INSERT ON public.score_ledger
  FOR EACH ROW EXECUTE FUNCTION public.handle_g5_streak_dependencies();

REVOKE ALL ON FUNCTION public.handle_g5_streak_dependencies() FROM PUBLIC, anon, authenticated, service_role;
