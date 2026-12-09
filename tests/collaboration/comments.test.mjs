import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  COMMENT_MAX_LENGTH,
  DELETED_COMMENT_PLACEHOLDER,
  assertSingleCommentTarget,
  canEditComment,
  canSoftDeleteComment,
  createComment,
  detectMentionQuery,
  editComment,
  extractMentionedProfileIds,
  fetchActiveMentionCandidates,
  fetchComments,
  filterActiveMentionCandidates,
  formatCommentDisplayBody,
  formatCommentTimestamp,
  isCommentDeleted,
  isCommentEdited,
  isValidUuid,
  resolveMentionDisplayNames,
  softDeleteComment,
  validateCommentBody,
} from '../../src/lib/comments.ts';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const UUID_4 = '44444444-4444-4444-8444-444444444444';
const ITEM_UUID = 'aaaa1111-1111-4111-8111-111111111111';
const LEAD_UUID = 'bbbb1111-1111-4111-8111-111111111111';
const COMMENT_UUID = 'cccc1111-1111-4111-8111-111111111111';

test('[Pure Unit] validateCommentBody rejects empty/whitespace and enforces 2000-char limit', () => {
  assert.equal(validateCommentBody('').ok, false);
  assert.equal(validateCommentBody('   \n\t  ').ok, false);
  assert.equal(validateCommentBody(null).ok, false);

  const exact2000 = 'a'.repeat(COMMENT_MAX_LENGTH);
  const res2000 = validateCommentBody(`  ${exact2000}  `);
  assert.equal(res2000.ok, true);
  if (res2000.ok) assert.equal(res2000.trimmed.length, COMMENT_MAX_LENGTH);

  const over2000 = 'a'.repeat(COMMENT_MAX_LENGTH + 1);
  assert.equal(validateCommentBody(over2000).ok, false);
});

test('[Pure Unit] filterActiveMentionCandidates excludes inactive, synthetic non-UUID, and lead-restricted reviewers', () => {
  const profiles = [
    { id: UUID_1, full_name: 'Avani Sharma', role: 'editor', avatar_initials: 'AS', is_active: true },
    { id: UUID_2, full_name: 'Riya Patel', role: 'reviewer', avatar_initials: 'RP', is_active: true },
    { id: UUID_3, full_name: 'Inactive Member', role: 'editor', avatar_initials: 'IM', is_active: false },
    { id: 'tm_akshay', full_name: 'Akshay Demo', role: 'admin', avatar_initials: 'AD', is_active: true },
    { id: UUID_4, full_name: 'Missing Active Flag', role: 'editor', avatar_initials: 'MA', is_active: null },
  ];

  const itemCandidates = filterActiveMentionCandidates(profiles, 'item');
  assert.deepEqual(itemCandidates.map((c) => c.id), [UUID_1, UUID_2]);

  const leadCandidates = filterActiveMentionCandidates(profiles, 'lead');
  assert.deepEqual(leadCandidates.map((c) => c.id), [UUID_1]);
});

test('[Pure Unit] extractMentionedProfileIds parses @Full Name, deduplicates, ignores emails, and flags unknown/ambiguous names', () => {
  const candidates = filterActiveMentionCandidates(
    [
      { id: UUID_1, full_name: 'Avani Sharma', role: 'editor', is_active: true },
      { id: UUID_2, full_name: 'Riya Patel', role: 'reviewer', is_active: true },
      { id: UUID_3, full_name: 'Alex', role: 'editor', is_active: true },
      { id: UUID_4, full_name: 'Alex', role: 'admin', is_active: true },
    ],
    'item'
  );

  const parsed = extractMentionedProfileIds(
    'Hi @Avani Sharma, please check with @Riya Patel and @Avani Sharma. Email test@example.com or @UnknownUser or @Alex.',
    candidates
  );

  assert.deepEqual(parsed.mentionedIds, [UUID_1, UUID_2]);
  assert.deepEqual(parsed.unresolvedNames, ['UnknownUser']);
  assert.deepEqual(parsed.ambiguousNames, ['Alex']);

  // Autocomplete trigger regex ignores emails and detects @query after start/whitespace
  assert.equal(detectMentionQuery('contact a@b.com'), null);
  assert.equal(detectMentionQuery('hello @ava'), 'ava');
  assert.equal(detectMentionQuery('@'), '');
});

test('[Pure Unit] permission and soft-delete display helpers enforce ownership and deleted placeholder', () => {
  const activeAuthor = { userId: UUID_1, isActive: true, isAdmin: false };
  const otherEditor = { userId: UUID_2, isActive: true, isAdmin: false };
  const admin = { userId: UUID_3, isActive: true, isAdmin: true };
  const inactiveAuthor = { userId: UUID_1, isActive: false, isAdmin: false };

  const liveComment = { authorId: UUID_1, text: 'Secret draft', deletedAt: null };
  const deletedComment = { authorId: UUID_1, text: 'Secret draft', deletedAt: '2026-12-09T00:00:00Z' };

  assert.equal(canEditComment(liveComment, activeAuthor), true);
  assert.equal(canEditComment(liveComment, otherEditor), false);
  assert.equal(canEditComment(liveComment, admin), false);
  assert.equal(canEditComment(liveComment, inactiveAuthor), false);
  assert.equal(canEditComment(deletedComment, activeAuthor), false);

  assert.equal(canSoftDeleteComment(liveComment, activeAuthor), true);
  assert.equal(canSoftDeleteComment(liveComment, otherEditor), false);
  assert.equal(canSoftDeleteComment(liveComment, admin), true);
  assert.equal(canSoftDeleteComment(deletedComment, admin), false);

  assert.equal(formatCommentDisplayBody(liveComment), 'Secret draft');
  assert.equal(formatCommentDisplayBody(deletedComment), DELETED_COMMENT_PLACEHOLDER);
});

test('[Mocked Service Contract] fetchComments validates single target and masks deleted comments', async () => {
  assert.equal(assertSingleCommentTarget({ itemId: ITEM_UUID }).ok, true);
  assert.equal(assertSingleCommentTarget({ leadId: LEAD_UUID }).ok, true);
  assert.equal(assertSingleCommentTarget({ itemId: ITEM_UUID, leadId: LEAD_UUID }).ok, false);
  assert.equal(assertSingleCommentTarget({}).ok, false);
  assert.equal(isValidUuid('tm_akshay'), false);

  let queriedEq = null;
  const mockClient = {
    from: (table) => {
      assert.equal(table, 'item_comments');
      return {
        select: () => ({
          eq: (col, val) => {
            queriedEq = [col, val];
            return {
              order: async () => ({
                data: [
                  {
                    id: COMMENT_UUID,
                    item_id: null,
                    lead_id: LEAD_UUID,
                    author_id: UUID_1,
                    author_name: 'Avani Sharma',
                    body: 'Original leaked text',
                    created_at: '2026-12-09T01:00:00Z',
                    updated_at: '2026-12-09T01:05:00Z',
                    deleted_at: '2026-12-09T01:10:00Z',
                    deleted_by: UUID_1,
                    comment_mentions: [{ mentioned_id: UUID_2 }],
                  },
                ],
                error: null,
              }),
            };
          },
        }),
      };
    },
  };

  const res = await fetchComments(mockClient, { leadId: LEAD_UUID });
  assert.equal(res.ok, true);
  assert.deepEqual(queriedEq, ['lead_id', LEAD_UUID]);
  if (res.ok) {
    assert.equal(res.data[0].id, COMMENT_UUID);
    assert.equal(res.data[0].text, DELETED_COMMENT_PLACEHOLDER);
    assert.deepEqual(res.data[0].mentions, []);
  }
});

test('[Mocked Service Contract] createComment, editComment, softDeleteComment call exact RPCs and propagate errors', async () => {
  const rpcCalls = [];
  const dbRow = {
    id: COMMENT_UUID,
    item_id: ITEM_UUID,
    lead_id: null,
    author_id: UUID_1,
    author_name: 'Avani Sharma',
    body: 'Hello @Riya Patel',
    created_at: '2026-12-09T01:00:00Z',
    updated_at: '2026-12-09T01:00:00Z',
    deleted_at: null,
    deleted_by: null,
  };

  const mockRpcClient = {
    rpc: async (fn, args = {}) => {
      rpcCalls.push({ fn, args });
      if (fn === 'soft_delete_item_comment') {
        return {
          data: [{ ...dbRow, body: DELETED_COMMENT_PLACEHOLDER, deleted_at: '2026-12-09T02:00:00Z', deleted_by: UUID_1 }],
          error: null,
        };
      }
      return { data: [dbRow], error: null };
    },
  };

  const candidates = filterActiveMentionCandidates(
    [{ id: UUID_2, full_name: 'Riya Patel', role: 'reviewer', is_active: true }],
    'item'
  );

  const created = await createComment(mockRpcClient, {
    itemId: ITEM_UUID,
    body: '  Hello @Riya Patel  ',
    activeCandidates: candidates,
  });
  assert.equal(created.ok, true);
  if (created.ok) assert.equal(created.data.id, COMMENT_UUID);

  const edited = await editComment(mockRpcClient, {
    commentId: COMMENT_UUID,
    body: 'Updated @Riya Patel',
    deletedAt: null,
    activeCandidates: candidates,
  });
  assert.equal(edited.ok, true);

  // Editing a deleted comment is rejected before RPC
  const blockedEdit = await editComment(mockRpcClient, {
    commentId: COMMENT_UUID,
    body: 'Should fail',
    deletedAt: '2026-12-09T02:00:00Z',
  });
  assert.equal(blockedEdit.ok, false);

  const deleted = await softDeleteComment(mockRpcClient, { commentId: COMMENT_UUID, deletedAt: null });
  assert.equal(deleted.ok, true);
  if (deleted.ok) assert.equal(deleted.data.text, DELETED_COMMENT_PLACEHOLDER);

  assert.deepEqual(
    rpcCalls.map((c) => c.fn),
    ['create_item_comment_with_mentions', 'update_item_comment_with_mentions', 'soft_delete_item_comment']
  );
  assert.deepEqual(rpcCalls[0].args, {
    p_item_id: ITEM_UUID,
    p_body: 'Hello @Riya Patel',
    p_mentioned_ids: [UUID_2],
  });
  assert.deepEqual(rpcCalls[1].args, {
    p_comment_id: COMMENT_UUID,
    p_body: 'Updated @Riya Patel',
    p_mentioned_ids: [UUID_2],
  });
  assert.deepEqual(rpcCalls[2].args, { p_comment_id: COMMENT_UUID });

  // Error propagation
  const failingClient = {
    rpc: async () => ({ data: null, error: { message: 'RLS denied', code: '42501' } }),
  };
  const errRes = await createComment(failingClient, { itemId: ITEM_UUID, body: 'Valid body' });
  assert.equal(errRes.ok, false);
  if (!errRes.ok) assert.equal(errRes.error, 'RLS denied');
});

test('[Mocked Service Contract] fetchActiveMentionCandidates queries is_active=true profiles only', async () => {
  let eqArgs = null;
  const mockClient = {
    from: (table) => {
      assert.equal(table, 'profiles');
      return {
        select: () => ({
          eq: (col, val) => {
            eqArgs = [col, val];
            return {
              order: async () => ({
                data: [
                  { id: UUID_1, full_name: 'Avani', role: 'editor', avatar_initials: 'A', is_active: true },
                  { id: 'tm_fake', full_name: 'Fake', role: 'editor', avatar_initials: 'F', is_active: true },
                ],
                error: null,
              }),
            };
          },
        }),
      };
    },
  };

  const res = await fetchActiveMentionCandidates(mockClient, 'item');
  assert.deepEqual(eqArgs, ['is_active', true]);
  assert.equal(res.ok, true);
  if (res.ok) assert.deepEqual(res.data.map((m) => m.id), [UUID_1]);
});

test('[Static Source Contract] comments service and hook never write comment_mentions, activity_events, notifications, or DELETE item_comments', () => {
  const serviceSrc = fs.readFileSync(new URL('../../src/lib/comments.ts', import.meta.url), 'utf8');
  const hookSrc = fs.readFileSync(new URL('../../src/hooks/useContentStudio.ts', import.meta.url), 'utf8');

  assert.doesNotMatch(serviceSrc, /\.from\(['"`](comment_mentions|activity_events|notifications)['"`]\)\s*\.\s*(insert|update|upsert|delete)/);
  assert.doesNotMatch(serviceSrc, /\.from\(['"`]item_comments['"`]\)\s*\.\s*delete/);
  assert.doesNotMatch(hookSrc, /\.from\(['"`]item_comments['"`]\)\s*\.\s*(insert|update|delete)/);
  assert.doesNotMatch(hookSrc, /id:\s*`c\$\{Date\.now\(\)\}`/);
});

test('[Pure Unit] isCommentEdited, formatCommentTimestamp, and resolveMentionDisplayNames handle edited, deleted, and mention display states', () => {
  assert.equal(
    isCommentEdited({
      createdAt: '2026-12-09T10:00:00Z',
      updatedAt: '2026-12-09T10:00:01Z',
      deletedAt: null,
    }),
    false
  );
  assert.equal(
    isCommentEdited({
      createdAt: '2026-12-09T10:00:00Z',
      updatedAt: '2026-12-09T10:05:00Z',
      deletedAt: null,
    }),
    true
  );
  assert.equal(
    isCommentEdited({
      createdAt: '2026-12-09T10:00:00Z',
      updatedAt: '2026-12-09T10:05:00Z',
      deletedAt: '2026-12-09T10:06:00Z',
    }),
    false
  );
  assert.equal(isCommentDeleted({ deletedAt: '2026-12-09T10:06:00Z' }), true);
  assert.equal(formatCommentTimestamp({ time: '10:30 AM' }), '10:30 AM');
  assert.ok(formatCommentTimestamp({ createdAt: '2026-12-09T10:00:00Z', time: '' }).length > 0);

  const candidates = filterActiveMentionCandidates(
    [{ id: UUID_1, full_name: 'Avani Sharma', role: 'editor', is_active: true }],
    'item'
  );
  assert.deepEqual(
    resolveMentionDisplayNames(
      { mentions: [{ mentionedId: UUID_1 }, { mentionedId: UUID_2 }], deletedAt: null },
      candidates
    ),
    ['Avani Sharma']
  );
  assert.deepEqual(
    resolveMentionDisplayNames(
      { mentions: [{ mentionedId: UUID_1 }], deletedAt: '2026-12-09T10:06:00Z' },
      candidates
    ),
    []
  );
});

test('[Static UI Contract] DetailDrawer enforces lifecycle permissions, confirmation, duplicate-submit lock, and safe rendering', () => {
  const drawerSrc = fs.readFileSync(new URL('../../src/views/DetailDrawer.tsx', import.meta.url), 'utf8');
  assert.match(drawerSrc, /Loading comments\.\.\./);
  assert.match(drawerSrc, /No comments yet\./);
  assert.match(drawerSrc, /commentSubmitLockRef\.current/);
  assert.match(drawerSrc, /Delete this comment\?/);
  assert.match(drawerSrc, /CONFIRM DELETE/);
  assert.match(drawerSrc, /canEditComment\(/);
  assert.match(drawerSrc, /canSoftDeleteComment\(/);
  assert.match(drawerSrc, /formatCommentDisplayBody\(/);
  assert.match(drawerSrc, /mentionCandidatesError/);
  assert.doesNotMatch(drawerSrc, /dangerouslySetInnerHTML/);
  assert.doesNotMatch(drawerSrc, /lead_id/);
});
