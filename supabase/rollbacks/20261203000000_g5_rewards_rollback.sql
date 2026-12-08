-- ============================================================
-- Rollback: G5.1 & G5.2 Rewards Foundation (Pre-Activation Only)
-- File: 20261203000000_g5_rewards_rollback.sql
-- WARNING: Do NOT run after production rewards or approval
--          events exist; use a forward-fix migration instead.
-- ============================================================

REVOKE ALL ON FUNCTION public.approve_item(UUID) FROM authenticated;
DROP FUNCTION IF EXISTS public.approve_item(UUID);

DROP TRIGGER IF EXISTS trg_01_protect_item_approval_and_workflow ON public.items;
DROP FUNCTION IF EXISTS public.protect_item_approval_and_workflow();

DROP TRIGGER IF EXISTS trg_protect_item_deletion ON public.items;
DROP FUNCTION IF EXISTS public.protect_item_deletion();

DROP TRIGGER IF EXISTS trg_protect_member_badges ON public.member_badges;
DROP TABLE IF EXISTS public.member_badges;
DROP TABLE IF EXISTS public.badge_definitions;

DROP TRIGGER IF EXISTS trg_protect_reward_rules_immutability ON public.reward_rules;
DROP TRIGGER IF EXISTS trg_protect_reward_rules_audit ON public.reward_rules;
DROP TRIGGER IF EXISTS trg_reward_rules_updated_at ON public.reward_rules;
DROP FUNCTION IF EXISTS public.protect_reward_rules_immutability();
DROP TABLE IF EXISTS public.reward_rules;

DROP TRIGGER IF EXISTS trg_protect_item_approval_events ON public.item_approval_events;
DROP TABLE IF EXISTS public.item_approval_events;

DROP TABLE IF EXISTS private._g5_approval_tx_locks;

ALTER TABLE public.items
  DROP COLUMN IF EXISTS is_legacy_approved,
  DROP COLUMN IF EXISTS current_approval_event_id,
  DROP COLUMN IF EXISTS approval_count,
  DROP COLUMN IF EXISTS has_been_approved_once,
  DROP COLUMN IF EXISTS approved_at,
  DROP COLUMN IF EXISTS approved_by,
  DROP COLUMN IF EXISTS submitted_for_review_at,
  DROP COLUMN IF EXISTS size;
