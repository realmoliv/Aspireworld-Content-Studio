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

### Step 4 — DB-First Ordering & Two-Merge Frontend Deployment Guard (`README.md`, `vercel.json`, GitHub Integration)
- **Repository Configuration Inspected:**
  - `README.md`: States `supabase/migrations/` are auto-deployed via the **Supabase GitHub integration** and the Vite frontend is hosted on **Vercel** (`realmoliv/Aspireworld-Content-Studio`).
  - `vercel.json`: Contains only the SPA fallback rewrite (`/(.*) -> /index.html`); no Vercel build-ignore script or custom deploy gate is defined in the repository.
  - `.github/`: Absent (`Test-Path .github` = `False`). No GitHub Actions workflows exist in source control.
- **Owner-to-Confirm External Settings (Not Observable Locally):**
  - **Supabase Dashboard -> Integrations -> GitHub (Owner-to-Confirm):** Confirm the exact watched **branch** (staging vs `main`), **migration directory** setting (expected `supabase/migrations`), and whether push-triggered auto-deploy is active before merging.
  - **Vercel Project Settings -> Git (Owner-to-Confirm):** Confirm the linked Git branch and temporarily **pause automatic deployments** before Merge 1.
- **Frontend Lockout Hazard if Unordered:** Merging migrations and frontend together into a watched branch triggers Supabase DB migration and Vercel frontend build **concurrently**. Because the updated frontend (`useAuth.ts`) gates app access on `profile?.is_active`, if `20261125000000` aborts (e.g., at the fail-closed guard) or lags behind Vercel, every user—including the Studio owner—will be locked out with `"approval pending"`.
- **Mandatory Two-Merge Deployment Guard:**
  1. **Merge 1 — Migrations Only (Vercel Paused or Frontend Excluded):** Confirm Steps 0–3 on the target non-production/target Supabase database (backup, target ref check, inventory, `is_active` pre-add + explicit 3-UUID activation). Pause Vercel automatic Git deployments (or exclude frontend changes from the merge), then merge **only** the `supabase/migrations/` changes. Verify both migrations succeeded in `supabase_migrations.schema_migrations` and verify active team database access before continuing.
  2. **Merge 2 — Frontend Deployment:** Only after database access and migrations are verified on the target environment, merge the frontend changes and unpause/trigger the Vercel build.
  - *(Maintenance-window alternative if using manual SQL/CLI first: execute Steps 0–3 and apply `20261125000000` + `20261125000001` cleanly with Vercel paused, verify owner/team login against the migrated schema, then proceed with Merge 2.)*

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

---

## Section 2 — Metadata-Driven Realtime Publication & Rollback

### Design Implemented
- `supabase/migrations/20261125000000_collaboration_system.sql` creates `public._phase1_realtime_baseline` (`table_name TEXT PRIMARY KEY`, `was_published BOOLEAN`, `added_by_p1 BOOLEAN`, `recorded_at TIMESTAMPTZ`), enables + forces RLS, and revokes all privileges from `PUBLIC`, `anon`, and `authenticated`.
- At first application, it inspects `pg_publication` (`puballtables`) and `pg_publication_tables`, adding only tables not already published (unless `supabase_realtime` is absent or `FOR ALL TABLES`) and recording `(was_published, added_by_p1)` using `INSERT ... ON CONFLICT (table_name) DO NOTHING` so re-application never overwrites first-apply state.
- `supabase/rollbacks/20261125000000_collaboration_system_rollback.sql` aborts publication edits safely if `_phase1_realtime_baseline` is missing/empty (`RAISE NOTICE`), handles `FOR ALL TABLES` without error, drops **only** tables where `added_by_p1 = true`, and drops `public._phase1_realtime_baseline`.

### Test Results (`db-suite-run.txt`)
- **Baseline `(a)` (derived from `init.sql`, empty `supabase_realtime`):** 6 tables added (`item_comments`, `comment_mentions`, `activity_events`, `change_events`, `change_acknowledgements`, `notifications`); Checkpoint B restored `supabase_realtime` to `0` tables (`100%` match) and dropped `_phase1_realtime_baseline`.
- **Baseline `(b)` (`item_comments` pre-published + applied twice + rolled back):** `item_comments` remained `(was_published=true, added_by_p1=false)` across double apply; rollback removed only the 5 Phase 1 tables and preserved `item_comments`.
- **Baseline `(c)` (`item_comments` unpublished + applied twice + rolled back):** All 6 tables removed; `item_comments` remained unpublished.
- **Missing Metadata Record:** Dropping `_phase1_realtime_baseline` before rollback left all `6` published tables untouched without error.
- **`FOR ALL TABLES` Publication:** Both apply (`added_by_p1=false`) and rollback succeeded with zero errors.

---

## Section 3 — Trusted Maintenance Roles Allowlist

- **Shipped Function:** `public.trusted_maintenance_roles()` in `20261125000001_security_hardening.sql` returns `ARRAY['postgres', 'supabase_admin']::TEXT[]` (`IMMUTABLE`, `SET search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO authenticated, service_role`). Explicitly documented as **expected Supabase roles, UNVERIFIED until executed on live Supabase staging**.
- **Static Check:** Verified `collabSql` and `hardeningSql` contain **zero** occurrences of `neondb_owner`.
- **Unknown Role Rejection:** With the shipped allowlist, the harness's `neondb_owner` DBA session (`role = none`, `auth.uid() IS NULL`) was **DENIED** modifying `profiles.role` / `profiles.is_active` (`Anonymous or unauthenticated requests cannot modify user roles or activation status.`).
- **Test-Only Override:** Harness logged `⚠ [TEST-ONLY OVERRIDE]` before temporarily overriding `public.trusted_maintenance_roles()` for Lakebase DBA verification (`ADV 19.6`), then restored the shipped definition before Checkpoint A (`trusted_maintenance_roles()` cleanly dropped by `20261125000001_security_hardening_rollback.sql`).

---

## Section 4 — Source-Substituted Mutation Testing (8 / 8 Caught)

All 8 mutations were constructed via **exact-once text substitution** (`occurrences === 1`) against the unmodified SQL source files, preceded by an unmutated **control run** on identical state, asserted against a **specific named error tag (`MUT_ERR:<ID>`)**, restored to unmodified source, and verified via **PostgreSQL catalog SHA-256 hash equality**:

| # | Mutation ID | Target Mutated on Real Source | Control Result | Specific Assertion Caught | Restored Hash (Prefix) |
|---|---|---|---|---|---|
| 1 | `REQ_14_COMMENT_SELECT` | `"comments: select scoped"` `USING (...)` -> `USING (true)` | Passed | `MUT_ERR:REQ_14_COMMENT_SELECT` | `1a60da65975c...` (Match) |
| 2 | `REQ_15_LEAD_SELECT` | `"leads: select for admin/editor"` adds `'reviewer'` | Passed | `MUT_ERR:REQ_15_LEAD_SELECT` | `84d6ab60da3c...` (Match) |
| 3 | `REQ_18_COMMENT_IMMUTABILITY` | `protect_comment_immutability()` `item_id` check bypassed (`own comment`) | Passed | `MUT_ERR:REQ_18_COMMENT_IMMUTABILITY` | `2bc42bd88ef1...` (Match) |
| 4 | `REQ_15_LEAD_MENTION_ROLE` | `"mentions: insert scoped"` allows `'reviewer'` on leads | Passed | `MUT_ERR:REQ_15_LEAD_MENTION_ROLE` | `f447d6a292ad...` (Match) |
| 5 | `REQ_18_NOTIF_TIMESTAMP` | `protect_notification_fields()` uses `COALESCE(NEW.read_at, now())` (`own notif`) | Passed | `MUT_ERR:REQ_18_NOTIF_TIMESTAMP` | `0c594c675946...` (Match) |
| 6 | `REQ_9C_DEMORGAN_GUARD` | `protect_profile_privileges()` inverted to `IS DISTINCT FROM` (`own row`) | Passed | `MUT_ERR:REQ_9C_DEMORGAN_GUARD` | `a6eb55acbf83...` (Match) |
| 7 | `SEC_ALLOWLIST_AUTHENTICATED` | `trusted_maintenance_roles()` widened with `'authenticated'` (`own row`) | Passed | `MUT_ERR:SEC_ALLOWLIST_AUTHENTICATED` | `2f45e9fd617b...` (Match) |
| 8 | `RT_HARDCODED_ROLLBACK` | Hardcoded 6-table Realtime drop list in rollback | Passed | `MUT_ERR:RT_HARDCODED_ROLLBACK` | `dd60446d5423...` (Match) |

---

## Section 5 — Per-Transaction Context Capture (`tests.context_samples`)

Each context ran in its **own isolated transaction**, inserted `tests.inspect_trigger_context()` into `tests.context_samples`, and was read via `SELECT sample_name, ctx FROM tests.context_samples ORDER BY sample_name`:

```json
[
  {
    "sample_name": "1_dba_neondb_owner",
    "ctx": {
      "auth_uid": null,
      "jwt_claims": null,
      "current_user": "neondb_owner",
      "session_user": "neondb_owner",
      "jwt_claim_role": null,
      "effective_role_guc": "none"
    }
  },
  {
    "sample_name": "2_authenticated_owner",
    "ctx": {
      "auth_uid": "11111111-1111-1111-1111-111111111111",
      "jwt_claims": null,
      "current_user": "neondb_owner",
      "session_user": "neondb_owner",
      "jwt_claim_role": "authenticated",
      "effective_role_guc": "authenticated"
    }
  },
  {
    "sample_name": "3_authenticated_forged_guc",
    "ctx": {
      "auth_uid": "22222222-2222-2222-2222-222222222222",
      "jwt_claims": "{\"role\":\"service_role\"}",
      "current_user": "neondb_owner",
      "session_user": "neondb_owner",
      "jwt_claim_role": "service_role",
      "effective_role_guc": "authenticated"
    }
  },
  {
    "sample_name": "4_service_role",
    "ctx": {
      "auth_uid": null,
      "jwt_claims": null,
      "current_user": "neondb_owner",
      "session_user": "neondb_owner",
      "jwt_claim_role": "service_role",
      "effective_role_guc": "service_role"
    }
  },
  {
    "sample_name": "5_anon",
    "ctx": {
      "auth_uid": null,
      "jwt_claims": null,
      "current_user": "neondb_owner",
      "session_user": "neondb_owner",
      "jwt_claim_role": "anon",
      "effective_role_guc": "anon"
    }
  },
  {
    "sample_name": "6_bare_authenticator",
    "ctx": {
      "auth_uid": null,
      "jwt_claims": null,
      "current_user": "neondb_owner",
      "session_user": "neondb_owner",
      "jwt_claim_role": null,
      "effective_role_guc": "authenticator"
    }
  }
]
```

- **Local PostgREST `authenticator` Limitation:** `SET LOCAL SESSION AUTHORIZATION authenticator` was denied (`permission denied to set session authorization "authenticator"`) because Lakebase Postgres connects as non-superuser `neondb_owner`. Therefore, authentic PostgREST `session_user = authenticator` -> `SET ROLE` switching remains **UNVERIFIED / BLOCKED** locally (alongside Docker/Supabase CLI unavailability).

---

## Sections 7 & 8 — Execution Audit Trail, Artifacts & Diffs

### Fail-Closed Guard Matrix Verification
- **(a) Normal path (column absent, 5 profiles present):** Aborted cleanly (`ABORTED (Fail-Closed Guard): public.profiles has rows but zero active admin accounts.`) and rolled back transaction (`is_active` remained absent).
- **(b) Pre-add + 3-user synthetic activation (Steps 2–3):** `20261125000000` succeeded; `3 true` and `2 false` preserved.
- **(c) Re-application:** Succeeded; preserved `100%` of mixed states.
- **(d) Empty database (`0` rows):** Succeeded cleanly and rolled back cleanly.

### Command Execution Audit Trail (Including Failed Runs & Fixes)
1. `node tests/db/run-db-suite.mjs` (commit `68fec1d`, Project `flat-sky-80596738`) — **EXIT CODE 1**: Failed in Step 10 rollback fixture setup because shipped `trusted_maintenance_roles()` blocked `neondb_owner` on `ON CONFLICT DO UPDATE`. *Fix (`480ea7e`):* Provision profile fixtures under `SET LOCAL ROLE service_role`.
2. `node tests/db/run-db-suite.mjs` (commit `480ea7e`, Project `gentle-hall-49565053`) — **EXIT CODE 1**: Failed in Step 10b (`RT-(b)`) because the Realtime matrix ran right after Checkpoint B before the 5 new tables were re-created. *Fix (`a3b9e28`):* Run Realtime matrix after Step 12 re-application.
3. `node tests/db/run-db-suite.mjs` (commit `a3b9e28`, Project `lucky-paper-10438311`) — **EXIT CODE 1**: Failed in `M1` because `(true OR is_member()) AND EXISTS (... items ...)` was still gated by `items` RLS (`is_member()`). *Fix (`483dc92`):* Mutate `comments: select scoped` `USING (...)` expression to `USING (true)`.
4. `node tests/db/run-db-suite.mjs` (commit `483dc92`, Project `dawn-dew-26254724`) — **EXIT CODE 1**: Failed on `M5` (`REQ_18_NOTIF_TIMESTAMP`) because `control` run left `read = true` on `Mut Notif`, causing mutated run to hit `ELSE NEW.read_at := OLD.read_at`. *Fix (`3f70088`):* Execute `cleanupSql` right after control run before applying mutation.
5. `node tests/db/run-db-suite.mjs` (commit `3f70088`, Project `round-haze-77431745`) — **EXIT CODE 1**: Failed on `M6` control run because `INSERT INTO public.profiles ... ON CONFLICT DO UPDATE` omitted `full_name = EXCLUDED.full_name`, leaving `Mut Editor` with email as `full_name` and `v_ed = NULL`. *Fix (`d710ab9`):* Update `full_name` on conflict and assert `v_ed IS NOT NULL` in `M6`/`M7`.
6. `node tests/db/run-db-suite.mjs` (commit `d710ab9`, Project `bitter-cake-38726771`) — **EXIT CODE 0 (PASSED)**: Full pass across empty DB guard, normal path abort, Steps 2–3 apply, allowlist negative/positive checks, activation preservation, per-tx context sampling, 18-req security suite + conflict + adversarial matrix, Checkpoint A (`14` tables, `11` functions, `9` triggers, `6` realtime), Checkpoint B (`8` tables, `3` functions, `2` triggers, `0` realtime, 3 item comments + 2 archived lead comments with forced RLS), Realtime matrix, atomic mismatch abort, post-rollback reapply, and `8/8` source-substituted mutations with SHA-256 restore checks. Raw log: [`docs/verification-logs/db-suite-run.txt`](verification-logs/db-suite-run.txt).
7. `node scratch/test-lead-status-transitions.mjs` — **EXIT CODE 0 (PASSED)**: All 4 CRM lead status transition checks passed.
8. `npm run build` (`tsc --noEmit && vite build`) — **EXIT CODE 0 (PASSED)**: 86 modules compiled cleanly (`dist/assets/index-CxbP3Is2.js`, `585.42 kB`).
9. `docker --version` / `supabase --version` — **EXIT CODE 1 (BLOCKED)**: Docker Desktop and Supabase CLI are unavailable on this host; local `supabase start` (real PostgREST `authenticator`, GoTrue, Realtime WebSocket server) is **BLOCKED**.

### Diffs & Raw Logs Index
- Raw Section 6 logs: [`docs/verification-logs/section6-migration-history.txt`](verification-logs/section6-migration-history.txt)
- Raw DB test suite output: [`docs/verification-logs/db-suite-run.txt`](verification-logs/db-suite-run.txt)
- Raw CRM lead transition & Vite build logs: [`docs/verification-logs/frontend-regression-build.txt`](verification-logs/frontend-regression-build.txt)
- Cumulative Addendum SQL & harness diffs (`git diff 28b8dfe..HEAD`): [`docs/verification-logs/phase1-addendum-diffs.txt`](verification-logs/phase1-addendum-diffs.txt)
