import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const migrationSql = fs.readFileSync(
  new URL('../../supabase/migrations/20261208000000_g6_2_comments_mentions.sql', import.meta.url),
  'utf8'
);

const dbTypesSrc = fs.readFileSync(
  new URL('../../src/lib/database.types.ts', import.meta.url),
  'utf8'
);

test('G6.2 migration adds soft-delete columns, body constraints, and revokes client DELETE', () => {
  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ/);
  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS deleted_by UUID REFERENCES public\.profiles\(id\)/);
  assert.match(migrationSql, /CHECK \(char_length\(trim\(body\)\) > 0 AND char_length\(body\) <= 2000\)/);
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
});
