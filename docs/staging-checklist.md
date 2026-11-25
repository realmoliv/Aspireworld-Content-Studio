# Non-Production Supabase Staging Checklist (Phase 1)

**Scope:** Non-production Supabase staging project only. **Do not** run against production, merge PRs to production, or modify real production user accounts.  
**Migrations:** `20261125000000_collaboration_system.sql`, `20261125000001_security_hardening.sql`  
**Reference:** `docs/phase1-deployment-audit.md`

---

## 1. Pre-Flight (Before SQL or Merges)
- [ ] **Confirm Target Project:** Verify Supabase Project Ref and Vercel Preview/Staging URL point to **staging** (not production).
- [ ] **Backup:** Take a staging database backup / snapshot (`pg_dump` or Supabase Dashboard backup).
- [ ] **Owner-to-Confirm GitHub/Vercel Settings:** Confirm **Supabase Dashboard -> Integrations -> GitHub** watched **branch** and migration **directory** (`supabase/migrations`), and **pause** Vercel automatic deployments (or confirm Merge 1 excludes frontend files).

## 2. Database Rollout (Merge 1 — Migrations Only)
- [ ] **Inventory (Read-Only):** In staging SQL Editor, inspect `SELECT id, role FROM public.profiles;` and verify `supabase_migrations.schema_migrations` has no `20261125...` rows (per Environment — UUIDs differ per Supabase project).
- [ ] **Runbook Steps 2–3 (Explicit Activation):** Pre-add `public.profiles.is_active BOOLEAN NOT NULL DEFAULT false` and set `is_active = true` **only** for the verified staging UUIDs of Studio Owner (`admin`), Avani (`editor`), and Sanchit (`editor`), asserting `ROW_COUNT = 3`.
- [ ] **Merge 1 (Migrations Only):** Apply/merge `supabase/migrations/` only. Confirm both `20261125000000` and `20261125000001` record cleanly and all 3 team members retain `is_active = true` and expected roles.

## 3. Live Supabase Verification (5 Items Beyond Local Postgres)
- [ ] **1. Real `admin` Fail-Closed Guard:** Confirm staging Studio Owner (`role = 'admin'`, `is_active = true`) passed `20261125000000` cleanly; verify on a reset/throwaway branch that running `20261125000000` without an active admin aborts and rolls back `is_active`.
- [ ] **2. PostgREST `authenticator` -> `authenticated` & `service_role`:** Using real Supabase HTTP/JWT calls, confirm: active `admin` updates `role`/`is_active`; non-admin update to protected columns fails trigger; `service_role` maintenance update succeeds; `authenticated` and `anon` RPC calls to `public.trusted_maintenance_roles()` fail with permission denied.
- [ ] **3. Supabase SQL Editor Role & Claims (`postgres`):** Confirm SQL Editor `current_user` is in `trusted_maintenance_roles()` (`postgres` / `supabase_admin`) and performs emergency `is_active`/`role` recovery cleanly without unexpected claim conflicts.
- [ ] **4. Live GoTrue Signup (`handle_new_user`):** Sign up a disposable staging test email with spoofed user metadata (`{"role":"admin","is_active":true}`); verify `public.profiles` inserts `role = 'reviewer'` and `is_active = false`, and UI blocks at `"approval pending"` until activated by an admin.
- [ ] **5. Live Realtime WebSockets Under RLS:** Connect two active staging sessions plus one inactive session; write to `item_comments`, `comment_mentions`, `activity_events`, `change_events`, `change_acknowledgements`, and `notifications`; verify live `postgres_changes` delivery to authorized active users only.

## 4. Frontend Rollout (Merge 2) & Signoff
- [ ] **Merge 2 (Frontend):** After Section 2 and Section 3 pass completely, merge/deploy frontend changes (unpause Vercel) and smoke-test logins (`admin` + `editor`s), task/lead updates, comments, notifications, and `"approval pending"` flow.
- [ ] **Rollback Drill (Optional / Recommended):** On staging, test `20261125000001_security_hardening_rollback.sql` then `20261125000000_collaboration_system_rollback.sql` if needed before production window.
- [ ] **Staging Gate Signoff:** All 5 live Supabase checks passed -> Approved for production Merge 1 + Merge 2 window.
