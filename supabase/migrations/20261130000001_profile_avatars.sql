-- ============================================================
-- Aspire World Content Studio — Team Profile Avatars
-- Migration: 20261130000001_profile_avatars.sql
-- Scope: Additive, idempotent avatar_url column on public.profiles
--        and UUID-scoped photo mapping for the 3 existing members.
--        Does NOT modify role, is_active, auth triggers, or RLS.
-- ============================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS avatar_url TEXT;

-- Map verified existing studio member UUIDs to static public avatar assets
UPDATE public.profiles
SET avatar_url = '/avatars/Akshay.jpg'
WHERE id = 'c16fedd3-3c09-48cc-ae63-26659cdfa34d'::uuid;

UPDATE public.profiles
SET avatar_url = '/avatars/avani.jpg'
WHERE id = '13bc7bb0-38bb-4231-bbb1-3de256919a28'::uuid;

UPDATE public.profiles
SET avatar_url = '/avatars/Sanchit.jpg'
WHERE id = 'a4c145b3-08a8-4792-a105-c10432e258c6'::uuid;
