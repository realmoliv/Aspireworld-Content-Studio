# Phase 1 Deployment Audit (Section 6 Stop Gate)

**Date:** 2026-11-25T16:08:00+05:30  
**Branch:** `phase1-hardening-staging`  
**Starting Commit:** `28b8dfe43a02a482d9558df46ce7df31bc032dfb`  
**Status:** **PAUSED AT SECTION 6 GATE — AWAITING OWNER DECISION BEFORE EDITING MIGRATIONS**

---

## Section 6 — Migration History Audit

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
