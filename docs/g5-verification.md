# G5.1–G5.2 Verification Report

**Branch:** `feat/g5-stage1-rewards`  
**Accepted Implementation Commit:** `d5c3d92` (verified clean base `056dcda`, parent `ac53f5f`)  
**Fix Commits Applied in Verification Pass:**
- `1d6c0f3` — `fix(rewards): allow shadow approval with reward_skip_reason='rules_inactive'`
- `2001053` — `fix(items): reset status and approval metadata when duplicating items`
- `4192bcf` — `fix(db): qualify _g5_approval_tx_locks alias in approve_item`
- `d5c3d92` — `test(rewards): add isolated Postgres live verification suite and report`

---

## 1. Phase A — Static Audit Summary

1. **Git State (`056dcda`):** Parent confirmed `ac53f5f`, 18 files changed, all G5.1–G5.2 scope (zero unrelated G4 work or prototype leftovers). `usePerformanceData.ts` and `PerformanceView.tsx` diffs add only G5 data hooks and `<RewardsSection />`.
2. **Migration & Rollback Spec Audit (`20261203000000_g5_rewards.sql` & `20261203000000_g5_rewards_rollback.sql`):**
   - **PASS:** Active admin/reviewer non-self approval (`approve_item` lines 425–450).
   - **PASS:** `items.size` nullable with **no `DEFAULT`**, rejected if `NULL` on approval (`34`, `439`).
   - **PASS:** Grandfathering (`Approved`/`Scheduled`/`Posted` -> `has_been_approved_once = true`, `is_legacy_approved = true`, `0` retroactive rewards, `Scheduled -> Posted` preserved).
   - **PASS:** `reward_rules` seeded inactive (`3`/`5`/`8`/`+2`), `point_delta`/`rule_key` immutable, admin-only toggle audited in `activity_events`.
   - **PASS:** 50/50 split (`floor(pool * 0.5)` creator / remainder assignee; `solo` when `created_by = assignee_id`), IST submission on-time (`Asia/Kolkata`), permanent `score_ledger` `event_id` idempotency.
   - **FIXED (Phase C):** Inactive rules previously blocked `approve_item()`; updated so approval succeeds with `reward_issued = false`, `reward_skip_reason = 'rules_inactive'`, and `0` ledger rows.
   - **FIXED (Phase C):** Ambiguous `item_id` PL/pgSQL variable in `DELETE FROM private._g5_approval_tx_locks` qualified as `l.item_id`.
3. **Code Paths Changing `items.status` or Inserting Items:**
   - `AddItemDrawer.tsx` -> `useContentStudio.createItem()` (explicit `size` required, `Approved`/`Scheduled`/`Posted` blocked by validation & `BEFORE INSERT` trigger).
   - `App.tsx` `duplicate()` -> **FIXED (Phase C):** resets `status: 'Idea'` and clears approval metadata before `createItem()`.
   - `BoardView.tsx` & `DetailDrawer.tsx` -> route `'Approved'` exclusively to `approveItem()` (`supabase.rpc('approve_item')`), while `useContentStudio.updateItem()` explicitly rejects `patch.status === 'Approved'`.
4. **Test Classification (109 pre-existing/unit tests + 14 live DB checks):**
   - **Unit / Domain / Validation:** `tests/rewards/rewards.test.mjs` (4 tests), `tests/items/item-validation.test.mjs`, `tests/accountability/accountability.test.mjs`, `tests/analytics/analytics.test.mjs`, `tests/analytics/analytics-ui.test.mjs`, `tests/auth/auth.test.mjs`, `tests/leads/lead-validation.test.mjs`, `tests/performance/performance.test.mjs` — **108 passed, 0 failed**.
   - **Static SQL Contract:** `tests/db/run-g5-suite.mjs` (5 static SQL/rollback checks passed; 1 skipped without `TEST_DATABASE_URL`).
   - **Real Isolated Postgres 17 Execution:** `tests/db/run-g5-live.mjs` — **14 / 14 passed (`LIVE_EXIT:0`)**, labeled **"isolated Postgres, not Supabase-verified"**.

---

## 2. Phase B — Real Database Execution Results (`isolated Postgres, not Supabase-verified`)

Executed via `node tests/db/run-g5-live.mjs` (`LIVE_EXIT:0`, ephemeral Lakebase Postgres 17 `delicate-mud-27609450`):

| Check | Result |
|---|---|
| Full migration chain (`init` -> `storage` -> `lead_tracker` -> `collaboration` -> `security_hardening` -> `g1_accountability` -> `profile_avatars` schema -> `g5_rewards`) | **PASS** |
| Grandfathering (`Scheduled` legacy item -> `is_legacy_approved = true`, `0` rewards, `Scheduled -> Posted` works) | **PASS** |
| Shadow mode (`reward_rules` inactive -> approval succeeds, `reward_issued = false`, `reward_skip_reason = 'rules_inactive'`, `0` ledger rows) | **PASS** |
| Rules governance (non-admin denied, admin cannot edit `point_delta`, admin toggle audited in `activity_events`) | **PASS** |
| Shadow edge case (approved during shadow -> reopened -> re-approved after activation -> `reward_issued = false`, `reward_skip_reason = 'already_rewarded'`, `0` ledger rows) | **PASS** |
| Auth boundaries (`admin` ok, `reviewer` ok, `editor` denied, assignee self-approval denied, inactive reviewer denied, `anon` denied) | **PASS** |
| Bypass attempts (`authenticated` & `service_role` direct `Approved`/`approved_by`/`approved_at` denied, forged `app.*` GUC denied, `INSERT Approved` denied, `In Review -> Scheduled` denied, reopened skip denied) | **PASS** |
| `size IS NULL` rejected with readable error | **PASS** |
| Rewards & IST boundaries (`small` `1/2`, `medium` `2/3`, `large` `4/4`, on-time `+2` `1/1` vs late `0`, IST midnight SQL boundary, `solo`, inactive creator retains share) | **PASS** |
| Idempotency (duplicate call & reopen+re-approve issue `0` extra ledger rows) | **PASS** |
| Atomicity (forced failure on 2nd ledger row rolls back `items.status`, `item_approval_events`, and 1st ledger row) | **PASS** |
| Concurrency (two parallel `approve_item()` calls on separate connections -> exactly `1` succeeds, `1` reward set) | **PASS** |
| Deletion guard (draft item deletable; approved/rewarded item blocked) | **PASS** |
| G1a regression (`submit_item_delay_revision`, `admin_reverse_score_entry`, `score_ledger` net totals) | **PASS** |
| Rollback & Re-apply (`20261203000000_g5_rewards_rollback.sql` restores pre-G5 baseline with `0` mismatches, re-applies cleanly) | **PASS** |

---

## 3. Accepted G5.1 / G5.2 Behavior, Migration Requirements & Known Limitations

### 3.1 Accepted G5.1 / G5.2 Behavior
- **Approval Authority:** Only active `admin` or active `reviewer` profiles (`is_active = true`, `role IN ('admin', 'reviewer')`) may approve items via `approve_item(UUID)`, and never when `auth.uid() = assignee_id`.
- **Required Item Size:** `items.size` is nullable with **no database `DEFAULT`**; existing rows remain `NULL` until edited, new item creation requires explicit `small`/`medium`/`large`, and `approve_item()` rejects `NULL` or invalid `size`.
- **Reward Pools & 50/50 Split:** Base pools (`small=3`, `medium=5`, `large=8`) + separate on-time bonus (`+2` when `(submitted_for_review_at AT TIME ZONE 'Asia/Kolkata')::date <= due_date`); late completions earn full base points and `0` on-time bonus. Creator receives `floor(pool * 0.5)`, assignee receives the remainder; `created_by = assignee_id` issues one `:solo` payout.
- **Permanent Idempotency & Accounting Separation:** `score_ledger.event_id` (`reward:base:<item_id>:...`, `reward:ontime:<item_id>:...`) and `has_been_approved_once` prevent duplicate payouts across reopens/retries. Rewards and penalties are displayed separately; reviewers see no scores.
- **Grandfathering & Retention:** Pre-existing `Approved`, `Scheduled`, and `Posted` items are marked `has_been_approved_once = true` and `is_legacy_approved = true` with zero retroactive rewards, keeping `Scheduled -> Posted` functional. Draft items remain deletable; items with `item_approval_events`, `score_ledger`, `item_delay_events`, `item_delay_revisions`, or `member_badges` are blocked from deletion.

### 3.2 Migration Requirements & Known Limitations
- **Additive, DB-First Deployment:** `supabase/migrations/20261203000000_g5_rewards.sql` must be applied **before** deploying the frontend bundle. Post-activation rollback via `DROP TABLE ... CASCADE` is prohibited; use forward-fix migrations once real rewards exist.
- **Known Limitations:**
  - Live database checks ran on isolated Lakebase Postgres 17 (**not Supabase-verified**); production Supabase Auth/PostgREST/Realtime behavior and live row counts remain `UNVERIFIED` until production deployment.
  - Weekly IST consistency streaks, `item_eligibility_snapshots`, `member_weekly_streaks`, and badge-awarding logic are deferred to G5.3.

### 3.3 Operational Consequence of Approving Items While `reward_rules` Are Inactive
- When `reward_rules` are inactive (`is_active = false`, e.g., during initial shadow deployment), `approve_item()` **never blocks approval**: the item transitions to `'Approved'`, `has_been_approved_once` is permanently set to `true`, and `item_approval_events` records `reward_issued = false` with `reward_skip_reason = 'rules_inactive'` and zero `score_ledger` rows.
- **Operational Consequence:** Because the first-approval-only rule is permanent, **any item first approved while rules are inactive will not earn completion or on-time rewards later**—even if `reward_rules` are subsequently activated and the item is reopened and re-approved (`reward_issued = false`, `reward_skip_reason = 'already_rewarded'`). Admins must activate `reward_rules` before approving items intended to earn live points.

### 3.4 Rollback Diff Summary
- **Rollback Diff (`20261203000000_g5_rewards_rollback.sql`):** Verified 0 mismatches across `tables`, `columns`, `constraints`, `indexes`, `policies`, `grants`, `functions`, and `triggers` against the pre-G5 snapshot (`isolated Postgres, not Supabase-verified`).

---

## 4. `DECISION NEEDED`, `BLOCKED` & Pre-Existing Migration Findings

- **`DECISION NEEDED`:** None for Stage 1 (G5.1–G5.2).
- **`BLOCKED` (Environment / Production-Only):**
  1. **Live Supabase production verification (`UNVERIFIED`):** No production DB connection, `.env`, or `supabase` CLI was used.
- **Separate Pre-Existing Migration Defect (Untouched):**
  - `supabase/migrations/20261130000001_profile_avatars.sql` (statement #4) contains a pre-existing 35-character UUID typo (`a4c145b3-08a8-4792-a105-c10432e58c6`, missing 1 hex character) in a `WHERE id = ...::uuid` seed `UPDATE`. Per strict scope rules, this legacy migration was **not** modified; `tests/db/run-g5-live.mjs` applies its `ALTER TABLE` schema change and skips its seed `UPDATE`s.

---

## 5. Production Deployment Prerequisites (DB-First Order)

1. Verify read-only against production that no prior G5 tables or `reward:*` ledger entries exist.
2. **DB-first:** Apply `supabase/migrations/20261203000000_g5_rewards.sql` to production **before** deploying frontend changes (rules remain seeded `is_active = false` for shadow validation).
3. Verify legacy `Approved`/`Scheduled`/`Posted` items are grandfathered (`is_legacy_approved = true`) with zero retroactive ledger rows.
4. Deploy frontend bundle (`feat/g5-stage1-rewards` build), verify shadow-mode approvals (`reward_skip_reason = 'rules_inactive'`), then activate `reward_rules` as admin when ready.

---

## 6. Final Verdict

**PASS (for local Stage 1 / G5.1–G5.2 acceptance)** — isolated Postgres 17 live suite (`14/14` checks, `LIVE_EXIT:0`), unit/regression suite (`108/108` non-skipped), and `npm run build` (`EXIT:0`) all passed. Ready for your review before any merge or production migration.
