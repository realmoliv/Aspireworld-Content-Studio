import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  classifyItemWorkState,
  computeOnTimeRatePct,
  classifyFetchError,
  classifyFetchState,
  getKolkataDateString,
  getPeriodBoundsKolkata,
  isDateInPeriod,
  isSummaryInPeriod,
  toKolkataDate,
  createRequestSequencer,
  computeMemberScorecards,
  computeLeadManagementScore,
  computeStrategistCalendarScore,
  computeTeamOverview,
  getReversedLedgerIds,
  isLedgerEntryReversible,
  buildHistoricalPerformance,
} from '../../src/lib/performance.ts';

const members = [
  { id: 'u-sanchit', full_name: 'Sanchit Razdan', role: 'editor', avatar_initials: 'SC', is_active: true },
  { id: 'u-akshay', full_name: 'Akshay Kumar', role: 'admin', avatar_initials: 'AK', is_active: true },
  { id: 'u-avani', full_name: 'Avani Chauhan', role: 'editor', avatar_initials: 'AV', is_active: true },
];

test('classifyItemWorkState handles mutually exclusive states and original deadline boundaries', () => {
  const today = '2026-12-01';

  // Cancelled never counts as completed or overdue
  assert.equal(
    classifyItemWorkState({
      item_id: '1',
      title: 'Cancelled past due',
      status: 'Cancelled',
      assignee_id: 'u-avani',
      original_due_date: '2026-11-20',
      due_date: '2026-11-20',
      is_cancelled: true,
      is_overdue: true,
    }, today),
    'cancelled'
  );

  // Completed exactly on original_due_date with 0 delays -> completed_ontime
  assert.equal(
    classifyItemWorkState({
      item_id: '2',
      title: 'On time boundary',
      status: 'Approved',
      assignee_id: 'u-avani',
      original_due_date: '2026-11-30',
      completed_at: '2026-11-30T23:59:59Z',
      is_completed: true,
      delay_event_count: 0,
    }, today),
    'completed_ontime'
  );

  // Completed after original_due_date even if revised due_date was extended -> completed_late
  assert.equal(
    classifyItemWorkState({
      item_id: '3',
      title: 'Revised deadline still late vs original',
      status: 'Posted',
      assignee_id: 'u-avani',
      original_due_date: '2026-11-25',
      due_date: '2026-12-05',
      completed_at: '2026-12-01T10:00:00Z',
      is_completed: true,
      delay_event_count: 1,
    }, today),
    'completed_late'
  );

  // Overdue open item
  assert.equal(
    classifyItemWorkState({
      item_id: '4',
      title: 'Overdue open',
      status: 'In Design/Edit',
      assignee_id: 'u-sanchit',
      original_due_date: '2026-11-28',
      due_date: '2026-11-28',
      is_overdue: true,
    }, today),
    'overdue'
  );

  // Pending item due today (today is NOT > due_date)
  assert.equal(
    classifyItemWorkState({
      item_id: '5',
      title: 'Due today',
      status: 'In Review',
      assignee_id: 'u-sanchit',
      original_due_date: '2026-12-01',
      due_date: '2026-12-01',
      is_overdue: false,
    }, today),
    'pending'
  );
});

test('computeOnTimeRatePct returns null when denominator is 0 and rounds correctly', () => {
  assert.equal(computeOnTimeRatePct(0, 0, 0), null);
  assert.equal(computeOnTimeRatePct(3, 1, 1), 60);
  assert.equal(computeOnTimeRatePct(2, 1, 0), 67);
});

test('Asia/Kolkata period boundaries and timezone edges', () => {
  // 2026-11-30T19:00:00Z is 2026-12-01T00:30:00+05:30 in Asia/Kolkata
  const kolkataDec1 = new Date('2026-11-30T19:00:00Z');
  assert.equal(getKolkataDateString(kolkataDec1), '2026-12-01');

  const monthBounds = getPeriodBoundsKolkata('this_month', kolkataDec1);
  assert.deepEqual(monthBounds, { startDate: '2026-12-01', endDate: '2026-12-01' });

  const rollingBounds = getPeriodBoundsKolkata('last_30_days', kolkataDec1);
  assert.deepEqual(rollingBounds, { startDate: '2026-11-02', endDate: '2026-12-01' });

  assert.equal(isDateInPeriod('2026-11-30T18:30:00Z', 'this_month', kolkataDec1), true);
  assert.equal(isDateInPeriod('2026-11-30T18:29:59Z', 'this_month', kolkataDec1), false);
});

test('classifyFetchError and classifyFetchState distinguish schema_missing, permission_denied, network, empty, partial, ok', () => {
  assert.equal(classifyFetchError({ code: 'PGRST205', message: 'schema cache' }), 'schema_missing');
  assert.equal(classifyFetchError({ code: '42P01', message: 'relation does not exist' }), 'schema_missing');
  assert.equal(classifyFetchError({ code: '42501', message: 'permission denied' }), 'permission_denied');
  assert.equal(classifyFetchError({ status: 403, message: 'row-level security' }), 'permission_denied');
  assert.equal(classifyFetchError({ message: 'Failed to fetch' }), 'network');

  assert.equal(classifyFetchState({ itemCount: 0 }), 'empty');
  assert.equal(classifyFetchState({ itemCount: 3, isPartial: true }), 'partial');
  assert.equal(classifyFetchState({ itemCount: 3 }), 'ok');
});

test('createRequestSequencer discards stale out-of-order responses', () => {
  const seq = createRequestSequencer();
  const r1 = seq.next();
  const r2 = seq.next();
  assert.equal(seq.isLatest(r1), false);
  assert.equal(seq.isLatest(r2), true);
  seq.invalidate();
  assert.equal(seq.isLatest(r2), false);
});

test('computeMemberScorecards preserves alphabetical order, enforces role privacy, and "Private is never 0"', () => {
  const summaries = [
    { item_id: 'i1', title: 'A', status: 'Approved', assignee_id: 'u-avani', original_due_date: '2026-11-20', completed_at: '2026-11-19T10:00:00Z', delay_event_count: 0 },
    { item_id: 'i2', title: 'B', status: 'Posted', assignee_id: 'u-avani', original_due_date: null, completed_at: '2026-11-21T10:00:00Z', delay_event_count: 0 },
    { item_id: 'i3', title: 'C', status: 'In Design/Edit', assignee_id: 'u-sanchit', original_due_date: '2026-11-18', due_date: '2026-11-18', is_overdue: true, delay_event_count: 1 },
    { item_id: 'i4', title: 'D', status: 'Cancelled', assignee_id: 'u-sanchit', original_due_date: '2026-11-18', is_cancelled: true },
  ];
  const scoreTotals = [
    { member_id: 'u-akshay', total_score: 0, ledger_entry_count: 0, last_scored_at: null },
    { member_id: 'u-avani', total_score: 15, ledger_entry_count: 1, last_scored_at: '2026-11-21T10:00:00Z' },
    { member_id: 'u-sanchit', total_score: -10, ledger_entry_count: 1, last_scored_at: '2026-11-19T00:00:00Z' },
  ];

  // Admin sees all scores in alphabetical order (Akshay, Avani, Sanchit) — NEVER sorted by score
  const adminCards = computeMemberScorecards(members, summaries, scoreTotals, {
    isDemoMode: false, isAdmin: true, isEditor: false, isReviewer: false, userId: 'u-akshay',
  }, { todayUtc: '2026-12-01' });
  assert.deepEqual(adminCards.map((c) => c.fullName), ['Akshay Kumar', 'Avani Chauhan', 'Sanchit Razdan']);
  assert.equal(adminCards[1].completedCount, 2);
  assert.equal(adminCards[1].onTimeCount, 1); // no-deadline item excluded from denominator
  assert.equal(adminCards[1].onTimeRatePct, 100);
  assert.equal(adminCards[1].totalScore, 15);
  assert.equal(adminCards[2].overdueCount, 1);
  assert.equal(adminCards[2].cancelledCount, 1);
  assert.equal(adminCards[2].totalScore, -10);

  // Editor sees own score only; teammates are "private" with totalScore === null (never 0)
  const avaniCards = computeMemberScorecards(members, summaries, scoreTotals, {
    isDemoMode: false, isAdmin: false, isEditor: true, isReviewer: false, userId: 'u-avani',
  }, { todayUtc: '2026-12-01' });
  assert.equal(avaniCards[0].scoreVisibility, 'private');
  assert.equal(avaniCards[0].totalScore, null);
  assert.equal(avaniCards[1].scoreVisibility, 'visible');
  assert.equal(avaniCards[1].totalScore, 15);
  assert.equal(avaniCards[2].scoreVisibility, 'private');
  assert.equal(avaniCards[2].totalScore, null);

  // Reviewer sees NO scores (hidden, null) and team overview masks teamScoreTotal
  const reviewerCards = computeMemberScorecards(members, summaries, scoreTotals, {
    isDemoMode: false, isAdmin: false, isEditor: false, isReviewer: true, userId: 'u-rev',
  }, { todayUtc: '2026-12-01' });
  assert.ok(reviewerCards.every((c) => c.scoreVisibility === 'hidden' && c.totalScore === null));
  const revOverview = computeTeamOverview(reviewerCards, summaries, {
    isDemoMode: false, isAdmin: false, isEditor: false, isReviewer: true, userId: 'u-rev',
  }, { todayUtc: '2026-12-01' });
  assert.equal(revOverview.teamScoreVisibility, 'hidden');
  assert.equal(revOverview.teamScoreTotal, null);
});

test('buildHistoricalPerformance nets penalty + reversal to 0 and supports adjustment/reward', () => {
  const ledger = [
    { id: 'l1', event_id: 'delay:1', member_id: 'u-avani', item_id: 'i1', delay_event_id: 'd1', entry_type: 'penalty', point_delta: -10, reason: 'Overdue', source_event_type: 'overdue_task', created_at: '2026-11-10T10:00:00Z' },
    { id: 'l2', event_id: 'reversal:1', member_id: 'u-avani', item_id: 'i1', delay_event_id: 'd1', entry_type: 'reversal', point_delta: 10, reason: 'Excused', source_event_type: 'delay_excused', created_at: '2026-11-12T10:00:00Z' },
    { id: 'l3', event_id: 'manual:1', member_id: 'u-avani', item_id: null, delay_event_id: null, entry_type: 'reward', point_delta: 15, reason: 'Bonus', source_event_type: 'admin_adjustment', created_at: '2026-11-15T10:00:00Z' },
    { id: 'l4', event_id: 'manual:2', member_id: 'u-avani', item_id: null, delay_event_id: null, entry_type: 'adjustment', point_delta: -5, reason: 'Correction', source_event_type: 'admin_adjustment', created_at: '2026-11-20T10:00:00Z' },
  ];
  const buckets = buildHistoricalPerformance(ledger, [], {
    isDemoMode: false, isAdmin: true, isEditor: false, isReviewer: false, userId: 'u-akshay',
  });
  assert.equal(buckets.length, 1);
  assert.equal(buckets[0].periodKey, '2026-11');
  assert.equal(buckets[0].netPointDelta, 10);
  assert.equal(buckets[0].entryCount, 4);

  const reviewerBuckets = buildHistoricalPerformance(ledger, [], {
    isDemoMode: false, isAdmin: false, isEditor: false, isReviewer: true, userId: 'u-rev',
  });
  assert.equal(reviewerBuckets.length, 0);
});

test('isSummaryInPeriod preserves undated open items in This Month / Last 30 Days and converts IST ledger dates', () => {
  const now = new Date('2026-12-01T10:00:00Z');
  const undatedOpen = { item_id: 'o1', title: 'Open', status: 'Briefed', assignee_id: 'u-avani' };
  const undatedDone = { item_id: 'd1', title: 'Done', status: 'Approved', assignee_id: 'u-avani', is_completed: true };
  const undatedCancelled = { item_id: 'c1', title: 'Can', status: 'Cancelled', assignee_id: 'u-avani', is_cancelled: true };
  const oldCompleted = { item_id: 'old', title: 'Old', status: 'Posted', assignee_id: 'u-avani', completed_at: '2026-10-15T10:00:00Z' };

  assert.equal(isSummaryInPeriod(undatedOpen, 'this_month', now), true);
  assert.equal(isSummaryInPeriod(undatedOpen, 'last_30_days', now), true);
  assert.equal(isSummaryInPeriod(undatedDone, 'this_month', now), false);
  assert.equal(isSummaryInPeriod(undatedCancelled, 'this_month', now), false);
  assert.equal(isSummaryInPeriod(oldCompleted, 'this_month', now), false);

  // 2026-11-30T19:00:00Z is 2026-12-01T00:30:00+05:30 (IST)
  assert.equal(toKolkataDate('2026-11-30T19:00:00Z'), '2026-12-01');
  assert.equal(isDateInPeriod('2026-11-30T19:00:00Z', 'this_month', now), true);
});

test('separate refresh and pagination sequencers do not block refresh completion', () => {
  const refreshSeq = createRequestSequencer();
  const pageSeq = createRequestSequencer();

  const r1 = refreshSeq.next();
  const p1 = pageSeq.next();
  assert.equal(refreshSeq.isLatest(r1), true);
  assert.equal(pageSeq.isLatest(p1), true);

  // New refresh invalidates stale pagination, but advancing pagination leaves refresh latest
  const p2 = pageSeq.next();
  assert.equal(refreshSeq.isLatest(r1), true);
  assert.equal(pageSeq.isLatest(p2), true);

  const r2 = refreshSeq.next();
  pageSeq.invalidate();
  assert.equal(refreshSeq.isLatest(r2), true);
  assert.equal(pageSeq.isLatest(p2), false);
});

test('usePerformanceData clears stale data on error and enforces role query suppression', () => {
  const hookSrc = fs.readFileSync(new URL('../../src/hooks/usePerformanceData.ts', import.meta.url), 'utf8');
  assert.match(hookSrc, /clearLoadedData\(\)/);
  assert.match(hookSrc, /refreshSequencerRef/);
  assert.match(hookSrc, /paginationSequencerRef/);
  assert.match(hookSrc, /!viewerAuth\.isReviewer && \(viewerAuth\.isAdmin \|\| \(viewerAuth\.isEditor && Boolean\(viewerAuth\.userId\)\)\)/);
  assert.match(hookSrc, /viewerAuth\.isEditor && viewerAuth\.userId \? q\.eq\('member_id', viewerAuth\.userId\) : q/);
  assert.match(hookSrc, /select\('id, owner_id, status, follow_up, lead_date, created_at, activity_log'\)/);
});

test('role-aware scorecards credit lead creator/assigner/updater rather than passive assignee', () => {
  const leads = [
    // Akshay entered & assigned to Sanchit; Sanchit has NOT updated it -> Akshay gets +5 (entered) +5 (assigned) = +10, Sanchit gets 0
    {
      id: 'l1',
      owner_id: 'u-sanchit',
      status: 'New',
      follow_up: '2026-12-08',
      activity_log: [{ author: 'Akshay Kumar', action: 'Lead created and assigned to Sanchit', type: 'note' }],
    },
    // Akshay entered & closed -> +5 (entered) +5 (updated) +15 (closed) = +25
    {
      id: 'l2',
      owner_id: 'u-akshay',
      status: 'Closed',
      follow_up: '2026-11-25',
      activity_log: [
        { author: 'Akshay Kumar', action: 'Lead created', type: 'note' },
        { author: 'Akshay Kumar', action: 'Akshay Kumar changed lead status from Qualified to Closed.', type: 'status' },
      ],
    },
    // Entered by Akshay, assigned to Avani, overdue follow-up -> Akshay +10, Avani -5 overdue
    {
      id: 'l3',
      owner_id: 'u-avani',
      status: 'New',
      follow_up: '2026-11-20',
      activity_log: [{ author: 'Akshay Kumar', action: 'Lead created and assigned to Avani', type: 'note' }],
    },
  ];
  const calendarItems = [
    { id: 'c1', created_by: 'u-akshay', status: 'Approved' }, // +5 +3 = +8
    { id: 'c2', created_by: 'u-akshay', status: 'Briefed' }, // +5
    { id: 'c3', created_by: 'u-avani', status: 'Posted' }, // editor does not get Strategist bonus
  ];

  const akshayLeads = computeLeadManagementScore(
    { id: 'u-akshay', full_name: 'Akshay Kumar' },
    leads,
    '2026-12-01'
  );
  assert.equal(akshayLeads.leadScore, 45); // l1 (+10) + l2 (+25) + l3 (+10)
  assert.equal(akshayLeads.leadsAddedCount, 3);
  assert.equal(akshayLeads.leadsManagedCount, 3);

  // Sanchit did not enter or update l1, so Sanchit gets 0 despite being owner_id
  const sanchitLeads = computeLeadManagementScore(
    { id: 'u-sanchit', full_name: 'Sanchit Razdan' },
    leads,
    '2026-12-01'
  );
  assert.equal(sanchitLeads.leadScore, 0);

  const akshayCal = computeStrategistCalendarScore('u-akshay', 'admin', calendarItems);
  assert.equal(akshayCal.strategistScore, 13);
  assert.equal(akshayCal.calendarItemsCreated, 2);
  assert.equal(computeStrategistCalendarScore('u-avani', 'editor', calendarItems).strategistScore, null);

  const scoreTotals = [
    { member_id: 'u-akshay', total_score: 0, ledger_entry_count: 0, last_scored_at: null },
    { member_id: 'u-avani', total_score: 15, ledger_entry_count: 1, last_scored_at: null },
    { member_id: 'u-sanchit', total_score: -5, ledger_entry_count: 1, last_scored_at: null },
  ];

  const adminCards = computeMemberScorecards(members, [], scoreTotals, {
    isDemoMode: false, isAdmin: true, isEditor: false, isReviewer: false, userId: 'u-akshay',
  }, { todayUtc: '2026-12-01', todayKolkata: '2026-12-01', leads, calendarItems });

  assert.equal(adminCards[0].fullName, 'Akshay Kumar');
  assert.equal(adminCards[0].deliveryScore, 0);
  assert.equal(adminCards[0].leadScore, 45);
  assert.equal(adminCards[0].strategistScore, 13);
  assert.equal(adminCards[0].totalScore, 58);

  assert.equal(adminCards[1].fullName, 'Avani Chauhan');
  assert.equal(adminCards[1].deliveryScore, 15);
  assert.equal(adminCards[1].leadScore, -5); // overdue on l3
  assert.equal(adminCards[1].strategistScore, null);
  assert.equal(adminCards[1].totalScore, 10);

  // Editor sees only own breakdown; teammates remain private (null)
  const editorCards = computeMemberScorecards(members, [], scoreTotals, {
    isDemoMode: false, isAdmin: false, isEditor: true, isReviewer: false, userId: 'u-avani',
  }, { todayUtc: '2026-12-01', todayKolkata: '2026-12-01', leads, calendarItems });
  assert.equal(editorCards[0].scoreVisibility, 'private');
  assert.equal(editorCards[0].leadScore, null);
  assert.equal(editorCards[0].strategistScore, null);
  assert.equal(editorCards[0].totalScore, null);
  assert.equal(editorCards[1].totalScore, 10);
});

test('getReversedLedgerIds and isLedgerEntryReversible disable already-reversed originals and reversal rows', () => {
  const entries = [
    { id: 'e1', event_id: 'delay:1', member_id: 'u-avani', item_id: 'i1', delay_event_id: 'd1', entry_type: 'penalty', point_delta: -10, reason: 'Overdue', source_event_type: 'overdue_task', reversal_of_id: null, created_at: '2026-11-10T10:00:00Z' },
    { id: 'e2', event_id: 'reversal:e1', member_id: 'u-avani', item_id: 'i1', delay_event_id: 'd1', entry_type: 'reversal', point_delta: 10, reason: 'Excused', source_event_type: 'delay_excused', reversal_of_id: 'e1', created_at: '2026-11-11T10:00:00Z' },
    { id: 'e3', event_id: 'manual:1', member_id: 'u-avani', item_id: null, delay_event_id: null, entry_type: 'reward', point_delta: 5, reason: 'Bonus', source_event_type: 'admin_adjustment', reversal_of_id: null, created_at: '2026-11-12T10:00:00Z' },
  ];

  const reversedIds = getReversedLedgerIds(entries);
  assert.equal(reversedIds.has('e1'), true);
  assert.equal(isLedgerEntryReversible(entries[0], reversedIds), false); // already reversed
  assert.equal(isLedgerEntryReversible(entries[1], reversedIds), false); // reversal itself
  assert.equal(isLedgerEntryReversible(entries[2], reversedIds), true);  // eligible

  const hookSrc = fs.readFileSync(new URL('../../src/hooks/usePerformanceData.ts', import.meta.url), 'utf8');
  assert.match(hookSrc, /reversal_of_id/);
});
