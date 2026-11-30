-- ============================================================
-- Rollback for 20261130000001_profile_avatars.sql
-- ============================================================

ALTER TABLE public.profiles
  DROP COLUMN IF EXISTS avatar_url;
