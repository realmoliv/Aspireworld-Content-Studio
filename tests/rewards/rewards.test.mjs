import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMemberAccountSummaries,
  computeApprovalRewardAllocation,
  extractRewardHistory,
  getLatestMemberWeeklyStreak,
  isCompletionRewardLedgerEntry,
  isSubmissionOnTimeIst,
  splitRewardPool,
} from '../../src/lib/rewards.ts';

test('splitRewardPool splits 50/50 (creator floor, assignee remainder) and pays solo once', () => {
  const small = splitRewardPool(3, 'creator-1', 'assignee-1');
  assert.deepEqual(small, { pool: 3, isSolo: false, creatorPoints: 1, assigneePoints: 2, soloPoints: 0 });

  const medium = splitRewardPool(5, 'creator-1', 'assignee-1');
  assert.deepEqual(medium, { pool: 5, isSolo: false, creatorPoints: 2, assigneePoints: 3, soloPoints: 0 });

  const large = splitRewardPool(8, 'creator-1', 'assignee-1');
  assert.deepEqual(large, { pool: 8, isSolo: false, creatorPoints: 4, assigneePoints: 4, soloPoints: 0 });

  const solo = splitRewardPool(5, 'user-1', 'user-1');
  assert.deepEqual(solo, { pool: 5, isSolo: true, creatorPoints: 0, assigneePoints: 0, soloPoints: 5 });
});

test('computeApprovalRewardAllocation awards full base on late completion and +2 on-time bonus separately', () => {
  const onTime = computeApprovalRewardAllocation('medium', true, 'c1', 'a1');
  assert.equal(onTime.base.creatorPoints, 2);
  assert.equal(onTime.base.assigneePoints, 3);
  assert.equal(onTime.ontime.creatorPoints, 1);
  assert.equal(onTime.ontime.assigneePoints, 1);
  assert.equal(onTime.totalPool, 7);

  const late = computeApprovalRewardAllocation('large', false, 'c1', 'a1');
  assert.equal(late.base.creatorPoints, 4);
  assert.equal(late.base.assigneePoints, 4);
  assert.equal(late.ontime.pool, 0);
  assert.equal(late.totalPool, 8);
});

test('isSubmissionOnTimeIst evaluates Asia/Kolkata midnight boundaries accurately', () => {
  // 2026-12-03T18:29:59Z == 2026-12-03 23:59:59 IST -> on time for 2026-12-03
  assert.equal(isSubmissionOnTimeIst('2026-12-03T18:29:59Z', '2026-12-03'), true);
  // 2026-12-03T18:30:00Z == 2026-12-04 00:00:00 IST -> late for 2026-12-03
  assert.equal(isSubmissionOnTimeIst('2026-12-03T18:30:00Z', '2026-12-03'), false);
  // Missing due date -> no on-time bonus
  assert.equal(isSubmissionOnTimeIst('2026-12-03T10:00:00Z', null), false);
});

test('buildMemberAccountSummaries separates rewards from penalties and hides all scores from reviewers', () => {
  const members = [
    { id: 'u1', full_name: 'Avani', role: 'editor', avatar_initials: 'AV', is_active: true },
    { id: 'u2', full_name: 'Sanchit', role: 'editor', avatar_initials: 'SA', is_active: true },
  ];
  const ledger = [
    { id: 'l1', member_id: 'u1', entry_type: 'reward', point_delta: 3, reason: 'Base share', created_at: '2026-12-01T10:00:00Z' },
    { id: 'l2', member_id: 'u1', entry_type: 'reward', point_delta: 1, reason: 'On-time bonus', created_at: '2026-12-01T10:00:00Z' },
    { id: 'l3', member_id: 'u1', entry_type: 'penalty', point_delta: -5, reason: 'Overdue', created_at: '2026-12-02T10:00:00Z' },
    { id: 'l4', member_id: 'u2', entry_type: 'reward', point_delta: 2, reason: 'Base share', created_at: '2026-12-01T10:00:00Z' },
  ];

  // Reviewer sees nothing
  assert.deepEqual(
    buildMemberAccountSummaries(members, ledger, {
      isDemoMode: false,
      isAdmin: false,
      isEditor: false,
      isReviewer: true,
      userId: 'rev-1',
    }),
    []
  );

  // Editor sees own separated totals only
  const editorView = buildMemberAccountSummaries(members, ledger, {
    isDemoMode: false,
    isAdmin: false,
    isEditor: true,
    isReviewer: false,
    userId: 'u1',
  });
  assert.equal(editorView[0].visibility, 'visible');
  assert.equal(editorView[0].rewardPoints, 4);
  assert.equal(editorView[0].penaltyPoints, -5);
  assert.equal(editorView[0].netPoints, -1);
  assert.equal(editorView[1].visibility, 'private');

  // Reward history excludes penalties
  const history = extractRewardHistory(ledger);
  assert.equal(history.length, 3);
  assert.ok(history.every((h) => h.entry_type === 'reward'));
});

test('isCompletionRewardLedgerEntry accepts base assignee/solo only and excludes creator/ontime', () => {
  assert.equal(isCompletionRewardLedgerEntry({ entry_type: 'reward', event_id: 'reward:base:1:assignee' }), true);
  assert.equal(isCompletionRewardLedgerEntry({ entry_type: 'reward', event_id: 'reward:base:1:solo' }), true);
  assert.equal(isCompletionRewardLedgerEntry({ entry_type: 'reward', event_id: 'reward:base:1:creator' }), false);
  assert.equal(isCompletionRewardLedgerEntry({ entry_type: 'reward', event_id: 'reward:ontime:1:assignee' }), false);
  assert.equal(isCompletionRewardLedgerEntry({ entry_type: 'reward', event_id: 'reward:ontime:1:solo' }), false);
  assert.equal(isCompletionRewardLedgerEntry({ entry_type: 'penalty', event_id: 'reward:base:1:assignee' }), false);
});

test('getLatestMemberWeeklyStreak picks the newest IST week row for a member', () => {
  const streak = getLatestMemberWeeklyStreak(
    [
      { member_id: 'u1', week_start_ist: '2026-11-23', outcome: 'qualify', streak_count: 1, is_finalized: true, evaluation_version: 1, evaluated_at: '' },
      { member_id: 'u1', week_start_ist: '2026-11-30', outcome: 'qualify', streak_count: 2, is_finalized: false, evaluation_version: 2, evaluated_at: '' },
      { member_id: 'u2', week_start_ist: '2026-11-30', outcome: 'break', streak_count: 0, is_finalized: true, evaluation_version: 3, evaluated_at: '' },
    ],
    'u1'
  );
  assert.deepEqual(streak, {
    currentStreak: 2,
    latestWeekIst: '2026-11-30',
    latestOutcome: 'qualify',
    isFinalized: false,
  });
});
