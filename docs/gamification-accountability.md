# AspireWorld Content Studio — G1a Accountability & Score Ledger (Database Foundation)

**Branch:** `feature/g1-accountability` (branched from `phase1-hardening-staging` `1616698`)  
**Scope:** **G1a Database-Only** (due-date columns, delay events/revisions/excuses, append-only score ledger, admin-configurable penalty policy, RLS, concurrency idempotency, rollback, and isolated DB verification). **NO UI changes** (G1b UI is deferred). P0 typing fix (`fix/typing-latency`) is untouched.

---

## 1. Repository & Phase 1 Inspection Summary

- Inspected `supabase/migrations/20261114000000_init.sql`, `20261124170000_lead_tracker_enhancements.sql`, `20261125000000_collaboration_system.sql`, and `20261125000001_security_hardening.sql`.
- Confirmed zero prior `due_date`, `score_ledger`, `penalty_policies`, `delay`, or `pg_cron` objects existed (`post_date` on `public.items` represents publish date and emits `'deadline_changed'` in `handle_item_change_tracking()`).
- Existing Phase 1 helpers `public.is_member()` and `public.user_role()` (requiring `profiles.is_active = true`), `public.trusted_maintenance_roles()`, `public.activity_events`, `public.change_events`, and `public.notifications` are reused cleanly without altering existing migrations.

---

## 2. Database Objects & Policies Added

**Migration:** [20261130000000_g1_accountability.sql](file:///c:/Users/kumar/OneDrive/Desktop/AW-update/Aspire%20World%20Content%20Studio/supabase/migrations/20261130000000_g1_accountability.sql)  
**Rollback:** [20261130000000_g1_accountability_rollback.sql](file:///c:/Users/kumar/OneDrive/Desktop/AW-update/Aspire%20World%20Content%20Studio/supabase/rollbacks/20261130000000_g1_accountability_rollback.sql)

### Schema Additions & Tables
1. **`public.items` (Additive columns & status support):**
   - Added nullable `due_date DATE`, `original_due_date DATE`, `completed_at TIMESTAMPTZ`, `cancelled_at TIMESTAMPTZ`. `post_date` is never conflated with `due_date`.
   - Updated `items_status_check` to include `'Cancelled'` alongside existing statuses (`'Idea'`, `'Briefed'`, `'In Design/Edit'`, `'In Review'`, `'Approved'`, `'Scheduled'`, `'Posted'`).
   - Added partial index `idx_items_due_date_open`.
   - Trigger `trg_items_deadline_immutability` (`protect_item_deadline_immutability()`, `SECURITY INVOKER`): auto-captures `original_due_date` from initial `due_date`, rejects setting `original_due_date` when `due_date IS NULL`, forbids modifying or clearing `original_due_date` once set, prevents direct client `UPDATE` on `due_date` once overdue/delayed (enforcing `submit_item_delay_revision()`), and maintains `completed_at` / `cancelled_at`.
   - Trigger `trg_items_accountability_events` (`handle_item_accountability_events()`, `SECURITY DEFINER`): logs `'task_completed_after_delay'` into `activity_events` when a previously delayed item completes.
2. **`public.penalty_policies`:**
   - Columns: `id`, `event_type` (`'overdue_task' | 'positive_reward_placeholder'`), `point_delta` (checked `<= 0` for penalties, `>= 0` for rewards), `description`, `is_active`, `created_by`, `updated_by`, `created_at`, `updated_at`.
   - Unique active policy index `uq_active_penalty_policy_event_type (event_type) WHERE is_active = true`.
   - **Zero seeded / hardcoded penalty rows.** If no active policy exists, delay events are recorded with `0` points and no negative ledger deduction.
   - RLS: active members can `SELECT`; only active `admin` can write (`INSERT`/`UPDATE`/`DELETE`).
3. **`public.item_delay_events` (Append-only):**
   - Columns: `id`, `item_id`, `member_id`, `original_due_date`, `effective_due_date`, `event_type` (`'overdue_initial' | 'overdue_revised'`), `detected_at`.
   - Idempotency keys: `CONSTRAINT uq_item_delay_event UNIQUE (item_id, effective_due_date)` (one delay event per missed deadline, supporting repeated `'overdue_revised'` misses) plus partial unique index `uq_item_delay_initial (item_id, original_due_date) WHERE event_type = 'overdue_initial'`.
   - Stores **no score amounts**. Protected by `trg_protect_delay_events` (`BEFORE UPDATE OR DELETE` raises exception), `ON DELETE RESTRICT` FKs, and `REVOKE ALL` / `GRANT SELECT TO authenticated`.
   - RLS: visible to all active members who can see the parent item (including `reviewer`).
4. **`public.item_delay_revisions` (Append-only history):**
   - Stores every mandatory explanation (`reason`, min 3 trimmed chars), `submitted_by`, `previous_due_date`, `revised_due_date` (`> original_due_date`), `original_due_date`, and `created_at`.
   - Protected by `trg_protect_delay_revisions`, `ON DELETE RESTRICT` FKs, and `SELECT`-only grant; RLS scoped to active members who can see the item.
5. **`public.item_delay_excuses` (Append-only admin excuse log):**
   - `delay_event_id UNIQUE`, `excused_by`, `reason`, `reversal_ledger_id` -> `score_ledger(id)`.
   - Marks a delay excused without editing `item_delay_events` or `score_ledger`, and reuses any prior manual reversal without deadlock.
6. **`public.score_ledger` (Append-only auditable ledger):**
   - Columns: `id`, `event_id UNIQUE`, `member_id`, `item_id`, `delay_event_id`, `policy_id`, `entry_type` (`'penalty' | 'reversal' | 'adjustment' | 'reward'`), signed `point_delta`, `reason`, `actor_id`, `source_event_type`, `source_event_id`, `reversal_of_id`, `metadata`, `created_at`.
   - Indexes: `uq_score_ledger_reversal_of` (at most 1 reversal per entry) and `uq_score_ledger_delay_penalty` (at most 1 penalty per delay event).
   - **No `INSERT`, `UPDATE`, or `DELETE` grants to `authenticated` or `anon`**, `TRUNCATE` revoked from `service_role`, `ON DELETE RESTRICT` FKs preserving audit history, plus `trg_protect_score_ledger` (`BEFORE UPDATE OR DELETE` blocks mutation even for `service_role`).
   - RLS: `"score_ledger: select own or admin"` restricts reads strictly to `public.is_member() AND (member_id = auth.uid() OR public.user_role() = 'admin')`.
7. **Derived Views (`WITH (security_invoker = true)`):**
   - `public.item_accountability_summary`: derives `is_overdue`, `is_completed`, `is_cancelled`, `delay_event_count`, `revision_count`, `is_excused` (scoped to latest delay event), `needs_delay_explanation`, `latest_delay_reason`, `latest_revised_due_date` using UTC server date `(now() AT TIME ZONE 'UTC')::date`. Exposes zero scores or lead data.
   - `public.member_score_totals`: derives `total_score = COALESCE(SUM(point_delta), 0)` over `score_ledger`, scoped to `member_id = auth.uid() OR public.user_role() = 'admin'` (preserving historical totals of deactivated members for `admin`).
8. **Activity Scoping Extension:**
   - Extended `activity_events.entity_type` CHECK to include `'score'` and updated `"activity: select scoped"` so `'score'` events are visible **only** to admins or the matching `score_ledger.member_id`.
9. **RPCs (`SECURITY DEFINER SET search_path = public, pg_temp`):**
   - `public.record_overdue_events(p_as_of_date DATE DEFAULT NULL)`: idempotent overdue scan (delegating per-item recording to private `_record_single_overdue_item()`) across open items past `(now() AT TIME ZONE 'UTC')::date`. Rejects non-null `p_as_of_date` from clients (`_is_trusted_backend_context()` required for custom date). Masks `points_applied` and `ledger_entry_id` as `NULL` in returned rows if caller is neither backend, `admin`, nor the item's `assignee_id`.
   - `public.submit_item_delay_revision(p_item_id, p_reason, p_revised_due_date)`: restricted to assigned `editor` or `admin`; enforces non-empty reason, `revised_due_date > original_due_date`, `revised_due_date > current due_date`, and `>= UTC today`; invokes `_record_single_overdue_item()` if already past due (matching `record_overdue_events()` audit/notifications identically); appends to `item_delay_revisions`, updates `items.due_date` (`original_due_date` untouched), emits `'delay_reason_submitted'`, `'revised_deadline_submitted'`, `change_events`, and `notifications`.
   - `public.excuse_item_delay(p_delay_event_id, p_reason)`: `admin` only; locks delay event `FOR UPDATE`, inserts `'reversal'` row into `score_ledger` (or links existing reversal if reversed manually first), then inserts append-only `item_delay_excuses` row and `'score_reversed'` / `'delay_excused'` events.
   - `public.admin_reverse_score_entry(p_ledger_id, p_reason)` & `public.admin_adjust_score(p_member_id, p_point_delta, p_reason, p_item_id, p_idempotency_key)`: `admin` only, `'manual:'`-namespaced idempotency key with payload verification, append-only.

---

## 3. Owner-Decided Backfill Proposal (NOT Applied)

Existing rows in `public.items` intentionally have `due_date = NULL` and `original_due_date = NULL` so no historic publish dates (`post_date`) silently trigger false penalties. Proposed options for owner approval before production rollout:
1. **Option A (Recommended):** Leave pre-G1 historical items with `due_date = NULL` (`only new or explicitly scheduled open tasks opt into due_date`).
2. **Option B:** Backfill `due_date` & `original_due_date` solely on open non-terminal items (`status NOT IN ('Approved', 'Scheduled', 'Posted', 'Cancelled')`) with future `post_date >= CURRENT_DATE`, leaving past items un-penalized.

---

## 4. Verification Results (**Isolated Lakebase Postgres 17 — NOT Supabase-verified**)

| Suite / Command | Result | Coverage & Environment Notes |
|---|---:|---|
| `node tests/db/run-g1a-suite.mjs` | **Exit `0`** | Isolated Lakebase Postgres 17 (`shiny-sound-19539059`, torn down cleanly). Covers Tests 1–14, zero-policy `0`-pt overdue, **10 real parallel connections** for `record_overdue_events()` (`1` event / `1` penalty) & **10 real parallel connections** for `excuse_item_delay()` (`1` excuse / `1` reversal), `'Cancelled'` status-flip bypass rejection, repeated `'overdue_revised'` tracking, `reverse->excuse` non-deadlock, `ON DELETE RESTRICT` + `TRUNCATE` revoke, inactive/deactivated handling, RPC score masking, Phase 1 `security-suite.sql`, and populated-DB rollback cleanup + 9-category SHA-256 parity (`20261130000000_g1_accountability_rollback.sql`). **NOT Supabase-verified.** |
| `node tests/db/run-db-suite.mjs` | **Exit `0`** | Isolated Lakebase Postgres 17 (`patient-smoke-60486348`). All Phase 1 fail-closed guards, allowlist ACLs, Checkpoints A/B, Realtime matrix, and 8/8 mutations passed. **NOT Supabase-verified.** |
| `npm run build` | **Exit `0`** | `tsc --noEmit && vite build` (`86` modules). |
| `node scratch/test-lead-status-transitions.mjs` | **Exit `0`** | Existing lead transition suite (`4/4` tests). |

### Known Limitations & Staging Checks (**BLOCKED on Real Supabase Until Staging**)
- **Not Supabase-verified:** Live PostgREST HTTP RPC exposure (`record_overdue_events`, `submit_item_delay_revision`, `excuse_item_delay`), GoTrue JWT session claims, and Supabase Realtime WebSocket behavior could not be verified locally (`BLOCKED` by no-production rule and absence of local Supabase CLI/Docker).
- **`pg_cron` / Scheduler Availability (Staging Check):** Do not assume `pg_cron` is enabled on the Supabase plan. On staging, check `SELECT extname FROM pg_extension WHERE extname = 'pg_cron';`. If unavailable or disabled, call `record_overdue_events()` idempotently from dashboard open / Edge Function / external cron; all calls remain safe under concurrency.
- **Unresolved Decisions (Owner):** Exact `overdue_task` point value (default `0` until admin creates an active `penalty_policies` row), future positive reward values (`positive_reward_placeholder`), existing open-item `due_date` backfill choice (Option A vs B), and G1b UI rollout scope.

---

## 5. How to Test Locally

```powershell
node tests/db/run-g1a-suite.mjs; Write-Output "EXIT_CODE=$LASTEXITCODE"
node tests/db/run-db-suite.mjs; Write-Output "EXIT_CODE=$LASTEXITCODE"
npm run build; Write-Output "EXIT_CODE=$LASTEXITCODE"
```
