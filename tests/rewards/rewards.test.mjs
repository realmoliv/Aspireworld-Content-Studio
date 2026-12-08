import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMemberAccountSummaries,
  classifyRewardLedgerEntry,
  computeApprovalRewardAllocation,
  extractRewardHistory,
  formatRecentWeeklyStreaks,
  getLatestMemberWeeklyStreak,
  isCompletionRewardLedgerEntry,
  isSubmissionOnTimeIst,
  splitRewardPool,
  summarizeRewardBreakdown,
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

test('classifyRewardLedgerEntry and summarizeRewardBreakdown separate base allocations, on-time bonuses, reversals, and malformed IDs', () => {
  assert.equal(
    classifyRewardLedgerEntry({ entry_type: 'reward', event_id: 'reward:base:item1:creator' }).label,
    'Creator Share'
  );
  assert.equal(
    classifyRewardLedgerEntry({ entry_type: 'reward', event_id: 'reward:ontime:item1:assignee' }).label,
    'Assignee Share · On-Time'
  );
  assert.equal(
    classifyRewardLedgerEntry({ entry_type: 'reward', event_id: 'reward:base:item2:solo' }).label,
    'Solo'
  );
  assert.deepEqual(
    classifyRewardLedgerEntry({ entry_type: 'reward', event_id: 'unexpected:malformed' }),
    { rewardKind: 'other', recipientRole: 'other', label: 'Reward' }
  );
  assert.deepEqual(
    classifyRewardLedgerEntry({ entry_type: 'reward', event_id: '' }),
    { rewardKind: 'other', recipientRole: 'other', label: 'Reward' }
  );

  // Small (3 -> 1/2), Medium (5 -> 2/3), Large (8 -> 4/4), On-Time (+2 -> 1/1)
  assert.deepEqual(splitRewardPool(3, 'c1', 'a1'), { pool: 3, isSolo: false, creatorPoints: 1, assigneePoints: 2, soloPoints: 0 });
  assert.deepEqual(splitRewardPool(5, 'c1', 'a1'), { pool: 5, isSolo: false, creatorPoints: 2, assigneePoints: 3, soloPoints: 0 });
  assert.deepEqual(splitRewardPool(8, 'c1', 'a1'), { pool: 8, isSolo: false, creatorPoints: 4, assigneePoints: 4, soloPoints: 0 });
  assert.deepEqual(splitRewardPool(2, 'c1', 'a1'), { pool: 2, isSolo: false, creatorPoints: 1, assigneePoints: 1, soloPoints: 0 });

  const entries = [
    // Active creator base share (+2)
    { id: 'r1', member_id: 'u1', item_id: 'i1', delay_event_id: null, entry_type: 'reward', event_id: 'reward:base:i1:creator', point_delta: 2, reason: '', source_event_type: 'item_approved', created_at: '' },
    // Active assignee base share (+3) + active assignee on-time bonus (+1)
    { id: 'r2', member_id: 'u1', item_id: 'i2', delay_event_id: null, entry_type: 'reward', event_id: 'reward:base:i2:assignee', point_delta: 3, reason: '', source_event_type: 'item_approved', created_at: '' },
    { id: 'r3', member_id: 'u1', item_id: 'i2', delay_event_id: null, entry_type: 'reward', event_id: 'reward:ontime:i2:assignee', point_delta: 1, reason: '', source_event_type: 'item_approved', created_at: '' },
    // Active solo base (+5) + solo on-time (+2)
    { id: 'r4', member_id: 'u1', item_id: 'i3', delay_event_id: null, entry_type: 'reward', event_id: 'reward:base:i3:solo', point_delta: 5, reason: '', source_event_type: 'item_approved', created_at: '' },
    { id: 'r5', member_id: 'u1', item_id: 'i3', delay_event_id: null, entry_type: 'reward', event_id: 'reward:ontime:i3:solo', point_delta: 2, reason: '', source_event_type: 'item_approved', created_at: '' },
    // Fully reversed base reward (+4) and its reversal (-4)
    { id: 'r6', member_id: 'u1', item_id: 'i4', delay_event_id: null, entry_type: 'reward', event_id: 'reward:base:i4:assignee', point_delta: 4, reason: '', source_event_type: 'item_approved', created_at: '' },
    { id: 'rev6', member_id: 'u1', item_id: 'i4', delay_event_id: null, entry_type: 'reversal', event_id: 'reversal:r6', point_delta: -4, reason: 'Admin reversal', source_event_type: 'admin_reversal', reversal_of_id: 'r6', created_at: '' },
    // Fully reversed on-time bonus (+1) and its reversal (-1)
    { id: 'r7', member_id: 'u1', item_id: 'i5', delay_event_id: null, entry_type: 'reward', event_id: 'reward:ontime:i5:creator', point_delta: 1, reason: '', source_event_type: 'item_approved', created_at: '' },
    { id: 'rev7', member_id: 'u1', item_id: 'i5', delay_event_id: null, entry_type: 'reversal', event_id: 'reversal:r7', point_delta: -1, reason: 'Admin reversal', source_event_type: 'admin_reversal', reversal_of_id: 'r7', created_at: '' },
    // Malformed reward entry should not pollute base or on-time buckets
    { id: 'r8', member_id: 'u1', item_id: null, delay_event_id: null, entry_type: 'reward', event_id: 'malformed_id', point_delta: 99, reason: '', source_event_type: 'manual', created_at: '' },
    // Penalty row should not affect reward breakdown
    { id: 'p1', member_id: 'u1', item_id: 'i6', delay_event_id: 'd1', entry_type: 'penalty', event_id: 'delay:d1', point_delta: -5, reason: '', source_event_type: 'overdue_task', created_at: '' },
  ];

  const breakdown = summarizeRewardBreakdown(entries, 'u1');
  assert.deepEqual(breakdown, {
    creatorPoints: 2,
    assigneePoints: 3,
    soloPoints: 5,
    ontimeBonusPoints: 3,
  });

  // Base allocations + on-time bonuses == net active earned reward points (2 + 3 + 5 + 3 = 13)
  const netStandardRewards = entries
    .filter(
      (e) =>
        e.member_id === 'u1' &&
        (e.event_id.startsWith('reward:base:') || e.event_id.startsWith('reward:ontime:') || e.event_id.startsWith('reversal:'))
    )
    .reduce((acc, e) => acc + e.point_delta, 0);
  assert.equal(
    breakdown.creatorPoints + breakdown.assigneePoints + breakdown.soloPoints + breakdown.ontimeBonusPoints,
    netStandardRewards
  );
});

test('formatRecentWeeklyStreaks orders newest weeks first and preserves pause/break/qualify/pending states', () => {
  const recent = formatRecentWeeklyStreaks(
    [
      { member_id: 'u1', week_start_ist: '2026-11-16', outcome: 'pause', streak_count: 1, is_finalized: true, evaluation_version: 1, evaluated_at: '' },
      { member_id: 'u1', week_start_ist: '2026-11-23', outcome: 'break', streak_count: 0, is_finalized: true, evaluation_version: 2, evaluated_at: '' },
      { member_id: 'u1', week_start_ist: '2026-11-30', outcome: 'qualify', streak_count: 1, is_finalized: false, evaluation_version: 3, evaluated_at: '' },
    ],
    'u1',
    2
  );
  assert.equal(recent.length, 2);
  assert.equal(recent[0].weekStartIst, '2026-11-30');
  assert.equal(recent[0].outcome, 'qualify');
  assert.equal(recent[1].outcome, 'break');
});
