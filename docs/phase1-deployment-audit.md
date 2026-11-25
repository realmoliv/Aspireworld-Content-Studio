# Phase 1 Deployment Audit & Operations Runbook

**Date:** 2026-11-25  
**Branch:** `phase1-hardening-staging`  
**Owner Migration History Decision:** **Choice A** (Verified from owner-supplied Supabase SQL Editor screenshots on `2026-11-25`: `is_active_exists = false`, `collab_tables_exist = false`, `recent_migrations = NULL`, 3 existing rows in `public.profiles` all currently have `role = 'admin'`. Note: `20261124170000_lead_tracker_enhancements.sql` also returned `NULL` in `recent_migrations`). Editing `20261125000000` and `20261125000001` in place on the unpushed branch `phase1-hardening-staging` is authorized, keeping changes cleanly structured.  
**Fail-Closed Guard Decision:** **Option B (Refined)** — after `ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT false`, abort inside the migration transaction if `public.profiles` has `>= 1` row AND `0` rows with `role = 'admin' AND is_active = true`. Empty databases (`0` profile rows) pass.

---

## Section 1 — Deployment Runbook

### Step 0 — Mandatory Backup & Environment Verification (Before Any Command)
1. Confirm the target Supabase project reference is **NOT** production before running staging steps (verify in Supabase Dashboard Project Settings -> General; only proceed to production after staging verification completes and explicit production window is approved).
2. Take a full database backup before executing any DDL/DML:
   - Via Supabase Dashboard: Database -> Backups -> Create / verify recent backup snapshot, **OR**
   - Via `pg_dump` against the verified target database into a secure encrypted local path outside the git repository.

### Step 1 — Read-Only Environment Inventory (Run Separately in EACH Environment)
UUIDs differ between environments (`staging` vs `production` vs `local`). The owner must run this read-only inventory in the Supabase SQL Editor separately for **each** target environment (never cross-reuse UUIDs; the AI agent never queries production):

```sql
-- 1A. Migration history & schema state check
SELECT
  EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'profiles'
            AND column_name = 'is_active')                             AS is_active_exists,
  EXISTS (SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_name IN ('activity_events','change_events','notifications')) AS collab_tables_exist,
  (SELECT string_agg(version, ', ' ORDER BY version)
   FROM supabase_migrations.schema_migrations
   WHERE version >= '20261124')                                        AS recent_migrations;

-- 1B. Existing identities & profiles inventory (also inspects is_active if column already exists)
SELECT u.id, u.email, p.full_name, p.role, u.created_at
FROM auth.users u
LEFT JOIN public.profiles p ON p.id = u.id
ORDER BY u.created_at;

-- 1C. Only run 1C if 1A reports is_active_exists = true (checks for bulk-set values from any prior run):
-- SELECT id, full_name, role, is_active FROM public.profiles ORDER BY created_at;
```

- **Important:** List all returned rows and identify any extra/unexpected profiles. **Do NOT delete or deactivate extra profiles automatically**; leave unknown/extra profiles with `is_active = false`.
- **Owner-Verified Current Snapshot Note (from 2026-11-25 screenshots):** In the inspected project, `is_active_exists = false`, `collab_tables_exist = false`, `recent_migrations = NULL`, and all 3 current rows in `public.profiles` had `role = 'admin'`. Step 3 below intentionally preserves existing `role` values; if Avani or Sanchit are intended to have `role = 'editor'` rather than `'admin'`, review and set their `role` separately with your DBA/admin judgment after verification.

### Step 2 — Pre-Add `is_active` Column (As `postgres` in Supabase SQL Editor)
Before merging/pushing migrations on an environment that already contains rows in `public.profiles`, add the column with default `false`:

```sql
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT false;
```

### Step 3 — Owner-Controlled Profile Activation (Required Before Migration)
Replace the three placeholder UUIDs with the exact verified UUIDs from Step 1B of **that specific environment**. This template intentionally does **not** alter `role` (roles already exist) and intentionally fails if any placeholder is left unreplaced or if fewer/more than 3 rows match:

```sql
-- TEMPLATE: errors until real UUIDs are pasted, because placeholders are not valid UUIDs
DO $$
DECLARE n int;
BEGIN
  UPDATE public.profiles SET is_active = true
  WHERE id IN ('<<OWNER_UUID>>'::uuid, '<<UUID_2>>'::uuid, '<<UUID_3>>'::uuid);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 3 THEN RAISE EXCEPTION 'Expected exactly 3 profiles, updated %', n; END IF;
END $$;
```

- **Fail-Closed Guard Enforcement:** Section 1.2 of `20261125000000_collaboration_system.sql` acts as the transactional enforcement of Step 3: if `public.profiles` has `>= 1` row and `0` rows have `role = 'admin' AND is_active = true`, the migration raises an exception and rolls back cleanly inside its own transaction. Note that the guard verifies that at least one active `admin` exists (preventing total admin lockout), not whether the other two team profiles are active.

### Step 4 — DB-First Ordering & Deployment Synchronization (`README.md`, `vercel.json`, GitHub Integration)
- **Repository Configuration Inspected:**
  - `README.md`: States `supabase/migrations/` are auto-deployed via the **Supabase GitHub integration** and the Vite frontend is hosted on **Vercel** (`realmoliv/Aspireworld-Content-Studio`).
  - `vercel.json`: Contains only the SPA fallback rewrite (`/(.*) -> /index.html`); no Vercel build-ignore script or custom deploy gate is defined in the repository.
  - `.github/`: Absent (`Test-Path .github` = `False`). No GitHub Actions workflows exist in source control.
- **What Remains Unknown:** External dashboard configuration on Vercel (auto-deploy branch, production branch override, deploy hooks, whether auto-deploy is paused) and Supabase Dashboard GitHub integration settings (linked branch, staging vs production mapping, manual vs automatic sync) cannot be observed from local files.
- **Enforcing DB-First Ordering (Mandatory):** Merging a PR/branch into `main` can trigger Supabase DB migration and Vercel frontend build **concurrently**, risking a race where newly deployed frontend code hits a database before migrations finish. Enforce DB-first order using one of two procedures:
  1. **Recommended:** Pause Vercel automatic Git deployments (Vercel Project Settings -> Git -> Ignored Build Step or pause auto-deploy) *before* executing Steps 2–3 and merging migrations; apply & verify DB migrations on the target Supabase project first, verify schema/health, then unpause/trigger the Vercel deploy.
  2. **Alternative:** Execute Steps 2–3 and apply `20261125000000` + `20261125000001` manually to the verified Supabase project during a maintenance window *before* merging to `main` (note: record versions in `supabase_migrations.schema_migrations` if applying via CLI, or use `supabase db push` on that branch first).

### Normal Path Hazard & Guard Options Analysis
- **Lockout Hazard on Normal Path:** Without Steps 2–3, running `ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT false;` sets every pre-existing profile to `is_active = false`. Because `public.user_role()` and `public.is_member()` require `is_active = true`, all users—including admins—would be locked out of the application.
- **Options Considered (Option B Refined Adopted):**
  - *Option A (Runbook-only / Non-blocking DDL):* Relies entirely on operator discipline; a misordered auto-deploy silently locks out everyone. Rejected.
  - *Option B (Refined — Adopted):* Inside `20261125000000_collaboration_system.sql`, after `ADD COLUMN IF NOT EXISTS is_active`, `RAISE EXCEPTION` if `public.profiles` is non-empty and has zero rows with `role = 'admin' AND is_active = true`. Empty databases (`0` rows) pass unblocked for CI / `supabase db reset`. Non-empty databases that skipped Steps 2–3 abort atomically and roll back with zero partial schema changes.
  - *Option C (`RAISE WARNING` only):* Automated GitHub/CI pipelines succeed with warnings hidden in logs, still causing silent lockout. Rejected.

### Break-Glass Recovery Procedure (If All Profiles Are Ever Inactive)
Run in Supabase Dashboard SQL Editor (as `postgres`):
```sql
-- 1. Standard recovery as postgres (permitted directly by trusted_maintenance_roles()):
UPDATE public.profiles
SET is_active = true
WHERE id = '<<OWNER_UUID>>'::uuid;
```
If `trg_protect_profile_privileges` blocks the update for any unexpected reason (e.g., if `session_user` in a future host environment is not in `public.trusted_maintenance_roles()`):
```sql
BEGIN;
ALTER TABLE public.profiles DISABLE TRIGGER trg_protect_profile_privileges;
UPDATE public.profiles
SET is_active = true, role = 'admin'
WHERE id = '<<OWNER_UUID>>'::uuid;
ALTER TABLE public.profiles ENABLE TRIGGER trg_protect_profile_privileges;

-- Verify trigger is re-enabled ('O' = origin enabled) and owner profile is active admin:
SELECT c.relname, t.tgname, t.tgenabled
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
WHERE c.relname = 'profiles' AND t.tgname = 'trg_protect_profile_privileges';

SELECT id, role, is_active
FROM public.profiles
WHERE id = '<<OWNER_UUID>>'::uuid;
COMMIT;
```

---

## Section 6 — Migration History Audit (Baseline Check)

Raw command outputs are archived in [`docs/verification-logs/section6-migration-history.txt`](verification-logs/section6-migration-history.txt).

### Findings
1. **Presence on `main` / `origin/main`:** `20261125000000_collaboration_system.sql` and `20261125000001_security_hardening.sql` do **NOT** exist on `main` or `origin/main`. Both `main` and `origin/main` sit at `fbe109193b92705d56f382f98b86196417a3c803`, whose latest migration is `supabase/migrations/20261124170000_lead_tracker_enhancements.sql`.
2. **History on `phase1-hardening-staging`:**
   - `abae090`: Created `supabase/migrations/20261125000000_collaboration_system.sql` (which originally contained `UPDATE public.profiles SET is_active = true WHERE is_active = false;`).
   - `28b8dfe`: Edited `20261125000000_collaboration_system.sql` in place to remove lines 16–19 (that bulk `UPDATE`).
   - `phase1-hardening-staging` exists locally only (not pushed to `origin`).
3. **Local Environment / Tooling Evidence:**
   - `supabase/.temp/cli-latest` is `0` bytes; no `supabase/config.toml` or local applied-migration state exists.
   - `docker` and `supabase` CLI are **NOT** installed on this host (`CommandNotFoundException`, exit code `1`). Therefore local `supabase start` testing is **BLOCKED**.
   - `.github/` directory does not exist in the repository (`Test-Path .github` -> `False`). GitHub integration (if enabled) is configured outside source control in the Supabase / Vercel dashboards.
4. **Remote Migration Application Uncertainty (Stop Condition Triggered):**
   - Per project restrictions, no remote Supabase database was queried.
   - Consequently, it is **NOT** verifiable from local files alone whether any earlier version of `20261125000000_collaboration_system.sql` (e.g. `abae090` or an earlier SQL Editor run) was ever applied to any remote project.
   - Because Addendum Section 6 states: *"If `20261125000000` exists on `main`, or any earlier version may have been applied to any remote, do NOT edit it. Report and wait for my decision"*, migration edits for Sections 1–5 are paused pending your decision.

### Owner Verification & Decision Required

Before editing any migration for Sections 1–5:

1. **Remote Migration History Check (Owner Read-Only SQL in Supabase SQL Editor on each non-production/production project):**
   ```sql
   SELECT version, name, inserted_at
   FROM supabase_migrations.schema_migrations
   ORDER BY version;

   SELECT column_name, column_default, is_nullable
   FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'is_active';
   ```
   - **If `20261125000000` WAS applied remotely:** Tell me so I can restore `20261125000000_collaboration_system.sql` to its exact previously-applied state (without rewriting history) and place Sections 2–3 (`_phase1_realtime_baseline` metadata tracking, `public.trusted_maintenance_roles()`, etc.) into a new forward migration (`20261125000002_...`).
   - **If `20261125000000` was NEVER applied to any remote:** Confirm explicitly that editing `20261125000000` / `20261125000001` on the unpushed branch `phase1-hardening-staging` is authorized (or instruct me to put Sections 2–3 into `20261125000002_...` anyway).

2. **Fail-Closed Guard Design Options (Decision Needed for Runbook / Migration):**
   - Because removing the blanket backfill leaves all existing profiles `is_active = false` on a fresh `is_active` installation (temporary total lockout until Step 3 runs), should Phase 1 later enforce a fail-closed guard?
     - **Option A (Runbook-only / Non-blocking DDL):** Keep DDL applying cleanly, immediately followed by Step 3 owner activation SQL in a maintenance window (no DDL abort, avoids partial-migration blockage with Supabase GitHub auto-deploy).
     - **Option B (Migration `END` Assertion Guard):** Add a `DO $$` check aborting if `NOT EXISTS (SELECT 1 FROM public.profiles WHERE role = 'admin' AND is_active = true)` — **Note:** incompatible with headless Supabase GitHub auto-deploy unless an admin was pre-activated or activated out-of-band first, because the transaction would always roll back on a fresh DB!
     - **Option C (Pre-existing `is_active` Guard / Notice only):** Raise a loud `RAISE WARNING` when 0 active admins exist, alerting the operator without breaking automated pipelines, paired with manual Step 3 SQL.
