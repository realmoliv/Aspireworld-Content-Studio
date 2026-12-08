-- ============================================================
-- Rollback: G5.3 Weekly IST Consistency & Badges (Pre-Activation Only)
-- File: 20261204000000_g5_3_streaks_badges_rollback.sql
-- WARNING: Do NOT run after production streak/badge records exist.
-- ============================================================

DROP TRIGGER IF EXISTS trg_g5_3_reversal_streaks ON public.score_ledger;
DROP TRIGGER IF EXISTS trg_g5_3_revision_streaks ON public.item_delay_revisions;
DROP TRIGGER IF EXISTS trg_g5_3_excuse_streaks ON public.item_delay_excuses;
DROP TRIGGER IF EXISTS trg_g5_3_delay_streaks ON public.item_delay_events;
DROP TRIGGER IF EXISTS trg_g5_3_approval_streaks ON public.item_approval_events;
DROP FUNCTION IF EXISTS public.handle_g5_streak_dependencies();

DROP TRIGGER IF EXISTS trg_z_record_item_delete_snapshot ON public.items;
DROP TRIGGER IF EXISTS trg_90_record_item_eligibility_snapshot ON public.items;
DROP FUNCTION IF EXISTS public.record_item_eligibility_snapshot();

REVOKE ALL ON FUNCTION public.finalize_completed_weeks(UUID) FROM authenticated, service_role;
DROP FUNCTION IF EXISTS public.finalize_completed_weeks(UUID);
DROP FUNCTION IF EXISTS public.recalculate_member_streaks(UUID, DATE);

REVOKE ALL ON FUNCTION public.revoke_member_badge(UUID, TEXT) FROM authenticated;
DROP FUNCTION IF EXISTS public.revoke_member_badge(UUID, TEXT);
DROP VIEW IF EXISTS public.active_member_badges;

DROP TRIGGER IF EXISTS trg_protect_member_badge_revocations ON public.member_badge_revocations;
DROP TABLE IF EXISTS public.member_badge_revocations;

DROP TABLE IF EXISTS public.member_weekly_streaks;

DROP TRIGGER IF EXISTS trg_protect_item_eligibility_snapshots ON public.item_eligibility_snapshots;
DROP TABLE IF EXISTS public.item_eligibility_snapshots;

DROP SEQUENCE IF EXISTS public.g5_streak_eval_version_seq;

DROP TRIGGER IF EXISTS trg_protect_g5_streak_config ON public.g5_streak_config;
DROP TABLE IF EXISTS public.g5_streak_config;
