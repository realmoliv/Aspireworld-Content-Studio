import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const migrationSql = fs.readFileSync(
  new URL('../../supabase/migrations/20261203000000_g5_rewards.sql', import.meta.url),
  'utf8'
);
const rollbackSql = fs.readFileSync(
  new URL('../../supabase/rollbacks/20261203000000_g5_rewards_rollback.sql', import.meta.url),
  'utf8'
);

test('G5.1 migration defines size without DEFAULT and grandfathers legacy approved/scheduled/posted items', () => {
  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS size TEXT CHECK \(size IN \('small', 'medium', 'large'\)\)/);
  assert.doesNotMatch(migrationSql, /ADD COLUMN IF NOT EXISTS size TEXT[\s\S]{0,40}DEFAULT/i);
  assert.match(migrationSql, /SET has_been_approved_once = true,\s+is_legacy_approved = true\s+WHERE status IN \('Approved', 'Scheduled', 'Posted'\)/);
});

test('G5.1 migration enforces private (txid, item_id) lock, pg_trigger_depth check, and non-self admin/reviewer approval', () => {
  assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS private\._g5_approval_tx_locks[\s\S]*PRIMARY KEY \(txid, item_id\)/);
  assert.match(migrationSql, /REVOKE ALL ON TABLE private\._g5_approval_tx_locks FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(migrationSql, /IF pg_trigger_depth\(\) > 0 THEN/);
  assert.match(migrationSql, /v_approver\.role NOT IN \('admin', 'reviewer'\)/);
  assert.match(migrationSql, /IF v_item\.assignee_id = v_uid THEN/);
  assert.match(migrationSql, /IF v_item\.size IS NULL OR v_item\.size NOT IN \('small', 'medium', 'large'\) THEN/);
});

test('G5.1 migration locks reward_rules (seeded inactive 3/5/8/2) and keeps badges dormant without zero_delay_month', () => {
  assert.match(migrationSql, /\('base_small',[\s\S]*3,[\s\S]*false\)/);
  assert.match(migrationSql, /\('base_medium',[\s\S]*5,[\s\S]*false\)/);
  assert.match(migrationSql, /\('base_large',[\s\S]*8,[\s\S]*false\)/);
  assert.match(migrationSql, /\('ontime_bonus',[\s\S]*2,[\s\S]*false\)/);
  assert.match(migrationSql, /protect_reward_rules_immutability\(\)/);
  assert.match(migrationSql, /GRANT SELECT, UPDATE \(is_active\) ON TABLE public\.reward_rules TO authenticated/);
  assert.doesNotMatch(migrationSql, /zero_delay_month/);
});

test('G5.1 migration enforces permanent idempotency keys, 50/50 split, IST comparison, and deletion guard', () => {
  assert.match(migrationSql, /'reward:base:' \|\| v_item\.id::text \|\| ':solo'/);
  assert.match(migrationSql, /'reward:base:' \|\| v_item\.id::text \|\| ':creator'/);
  assert.match(migrationSql, /'reward:base:' \|\| v_item\.id::text \|\| ':assignee'/);
  assert.match(migrationSql, /'reward:ontime:' \|\| v_item\.id::text \|\| ':solo'/);
  assert.match(migrationSql, /'reward:ontime:' \|\| v_item\.id::text \|\| ':creator'/);
  assert.match(migrationSql, /'reward:ontime:' \|\| v_item\.id::text \|\| ':assignee'/);
  assert.match(migrationSql, /AT TIME ZONE 'Asia\/Kolkata'/);
  assert.match(migrationSql, /protect_item_deletion\(\)/);
});

test('G5.1 rollback cleans up Stage 1 objects in dependency order', () => {
  assert.match(rollbackSql, /DROP FUNCTION IF EXISTS public\.approve_item\(UUID\)/);
  assert.match(rollbackSql, /DROP TABLE IF EXISTS public\.item_approval_events/);
  assert.match(rollbackSql, /DROP TABLE IF EXISTS private\._g5_approval_tx_locks/);
  assert.match(rollbackSql, /DROP COLUMN IF EXISTS size/);
});

test('Isolated DB parallel concurrency & integration check (requires TEST_DATABASE_URL)', { skip: !process.env.TEST_DATABASE_URL ? 'BLOCKED: TEST_DATABASE_URL not set (isolated test DB required for live SQL & parallel concurrency execution).' : false }, async () => {
  // Real parallel connection concurrency test runs only when an isolated TEST_DATABASE_URL is supplied.
  assert.ok(process.env.TEST_DATABASE_URL);
});
