import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const migrationSql = fs.readFileSync(
  new URL('../../supabase/migrations/20261208000000_g6_2_comments_mentions.sql', import.meta.url),
  'utf8'
);

const hardeningSql = fs.readFileSync(
  new URL('../../supabase/migrations/20261209000000_g6_2_comment_hardening.sql', import.meta.url),
  'utf8'
);

const dbTypesSrc = fs.readFileSync(
  new URL('../../src/lib/database.types.ts', import.meta.url),
  'utf8'
);

test('G6.2 migration adds soft-delete columns, body constraints, and revokes client DELETE', () => {
  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ/);
  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS deleted_by UUID REFERENCES public\.profiles\(id\)/);
  assert.match(
    migrationSql,
    /ALTER TABLE public\.item_comments\s+ADD CONSTRAINT chk_comment_body_valid\s+CHECK \(char_length\(trim\(body\)\) > 0 AND char_length\(body\) <= 2000\) NOT VALID;/
  );
  assert.match(migrationSql, /DROP POLICY IF EXISTS "comments: delete scoped" ON public\.item_comments;/);
  assert.match(migrationSql, /REVOKE DELETE ON public\.item_comments FROM authenticated;/);
});

test('G6.2 migration blocks edits and mentions on soft-deleted comments', () => {
  assert.match(migrationSql, /IF OLD\.deleted_at IS NOT NULL THEN\s*RAISE EXCEPTION 'Deleted comments cannot be modified\.';/);
  assert.match(migrationSql, /NEW\.body := '\[Comment deleted\]';/);
  assert.match(migrationSql, /c\.deleted_at IS NULL/);
});

test('G6.2 migration emits comment_added, comment_edited, comment_deleted without body previews', () => {
  assert.match(migrationSql, /'comment_added'/);
  assert.match(migrationSql, /'comment_edited'/);
  assert.match(migrationSql, /'comment_deleted'/);
  // Ensure new activity/notification triggers do not store body_preview or body substrings
  assert.doesNotMatch(migrationSql, /'body_preview',\s*LEFT\(/);
  assert.doesNotMatch(migrationSql, /LEFT\(NEW\.body/);
  assert.doesNotMatch(migrationSql, /LEFT\(v_comment\.body,\s*80\)\s*,/);
  // Historical preview redaction on soft delete
  assert.match(migrationSql, /ae\.metadata - 'body_preview'/);
  assert.match(migrationSql, /UPDATE public\.notifications n/);
});

test('G6.2 migration enforces atomic RPC security, search_path, and restricted EXECUTE grants', () => {
  assert.match(
    migrationSql,
    /CREATE OR REPLACE FUNCTION public\.create_item_comment_with_mentions[\s\S]*?SECURITY INVOKER SET search_path = public, pg_temp/
  );
  assert.match(
    migrationSql,
    /CREATE OR REPLACE FUNCTION public\.update_item_comment_with_mentions[\s\S]*?SECURITY INVOKER SET search_path = public, pg_temp/
  );
  assert.match(
    migrationSql,
    /CREATE OR REPLACE FUNCTION public\.soft_delete_item_comment[\s\S]*?SECURITY DEFINER SET search_path = public, pg_temp/
  );
  assert.match(
    migrationSql,
    /REVOKE ALL ON FUNCTION public\.create_item_comment_with_mentions\(UUID, TEXT, UUID\[\]\) FROM PUBLIC, anon;/
  );
  assert.match(
    migrationSql,
    /REVOKE ALL ON FUNCTION public\.update_item_comment_with_mentions\(UUID, TEXT, UUID\[\]\) FROM PUBLIC, anon;/
  );
  assert.match(
    migrationSql,
    /REVOKE ALL ON FUNCTION public\.soft_delete_item_comment\(UUID\) FROM PUBLIC, anon;/
  );
});

test('database.types.ts matches G6.2 item_comments columns and RPC signatures', () => {
  assert.match(dbTypesSrc, /item_comments:\s*\{[\s\S]*?deleted_at: string \| null;/);
  assert.match(dbTypesSrc, /item_comments:\s*\{[\s\S]*?deleted_by: string \| null;/);
  assert.match(dbTypesSrc, /item_comments:\s*\{[\s\S]*?updated_at: string;/);
  assert.match(dbTypesSrc, /create_item_comment_with_mentions:\s*\{/);
  assert.match(dbTypesSrc, /update_item_comment_with_mentions:\s*\{/);
  assert.match(dbTypesSrc, /soft_delete_item_comment:\s*\{/);
  assert.match(dbTypesSrc, /notifications:\s*\{[\s\S]*?comment_id: string \| null;/);
});

test('[Static SQL Contract] G6.2.1c adds notifications.comment_id FK, index, and unique-only historical backfill', () => {
  assert.match(
    hardeningSql,
    /ADD COLUMN IF NOT EXISTS comment_id UUID REFERENCES public\.item_comments\(id\) ON DELETE SET NULL/
  );
  assert.match(hardeningSql, /CREATE INDEX IF NOT EXISTS idx_notifications_comment_id/);
  // Conservative backfill: only when match_count = 1 (identical comments on same parent or edited-then-deleted remain NULL)
  assert.match(hardeningSql, /COUNT\(\*\) OVER \(PARTITION BY n\.id\) AS match_count/);
  assert.match(hardeningSql, /AND cm\.match_count = 1/);
  // Comment and mention notification triggers populate comment_id
  assert.match(hardeningSql, /INSERT INTO public\.notifications \(\s*user_id, change_event_id, comment_id,/);
});

test('[Static SQL Contract] G6.2.1c redacts notifications by exact comment_id without greedy regex (preserves colon titles)', () => {
  assert.doesNotMatch(hardeningSql, /regexp_replace\(/);
  assert.match(hardeningSql, /WHERE n\.comment_id = p_comment_id/);
  assert.match(hardeningSql, /left\(n\.message, char_length\(n\.message\) - char_length\(v_legacy_suffix\)\) \|\| ' \[Comment deleted\]'/);
});

test('[Static SQL Contract] G6.2.1c blocks author_name spoofing on direct INSERT and UPDATE', () => {
  assert.match(hardeningSql, /\(OLD\.author_name IS DISTINCT FROM NEW\.author_name\)/);
  assert.match(
    hardeningSql,
    /SELECT COALESCE\(NULLIF\(TRIM\(full_name\), ''\), 'Team Member'\) INTO v_actor_name[\s\S]*?FROM public\.profiles[\s\S]*?WHERE id = NEW\.author_id;\s*v_actor_name := COALESCE\(v_actor_name, 'Team Member'\);\s*NEW\.author_name := v_actor_name;/
  );
  // Atomic create RPC does not accept an author_name parameter
  assert.doesNotMatch(migrationSql, /create_item_comment_with_mentions\([^)]*author_name/);
});

test('[Static SQL Contract] G6.2.1c uses NOT VALID for chk_comment_body_valid and tightens notification redaction suffix', () => {
  assert.match(
    hardeningSql,
    /ALTER TABLE public\.item_comments\s+ADD CONSTRAINT chk_comment_body_valid\s+CHECK \(char_length\(trim\(body\)\) > 0 AND char_length\(body\) <= 2000\) NOT VALID;/
  );
  assert.match(hardeningSql, /\(OLD\.comment_id IS DISTINCT FROM NEW\.comment_id\)/);
  assert.match(
    hardeningSql,
    /v_is_redaction := \(\s*current_user NOT IN \('authenticated', 'anon'\)\s*AND OLD\.event_type IN \('comment_added', 'mention'\)\s*AND NEW\.message LIKE '%\[Comment deleted\]'\s*\);/
  );
});

test('[Static SQL Contract] Ordered G6.2 migration sequence never synchronously validates chk_comment_body_valid', () => {
  const ordered = [
    { name: '20261208000000_g6_2_comments_mentions.sql', sql: migrationSql },
    { name: '20261209000000_g6_2_comment_hardening.sql', sql: hardeningSql },
  ];
  for (const { name, sql } of ordered) {
    assert.match(
      sql,
      /ALTER TABLE public\.item_comments\s+ADD CONSTRAINT chk_comment_body_valid\s+CHECK \(char_length\(trim\(body\)\) > 0 AND char_length\(body\) <= 2000\) NOT VALID;/,
      `${name} must add chk_comment_body_valid with NOT VALID`
    );
    assert.doesNotMatch(
      sql,
      /VALIDATE\s+CONSTRAINT\s+chk_comment_body_valid/i,
      `${name} must not run VALIDATE CONSTRAINT chk_comment_body_valid`
    );
  }
});
