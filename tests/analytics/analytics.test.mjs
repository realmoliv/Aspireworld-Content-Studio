import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildAnalyticsTrendBuckets,
  computeCurrentBacklogCount,
  computeDeliveryMetrics,
  computePeriodComparison,
  computeWorkloadAnalytics,
  getAnalyticsRangeBounds,
  getIsoWeekBounds,
  getIsoWeekKey,
  getPreviousRangeBounds,
  isStrictCalendarIso,
  toUtcCalendarDate,
} from '../../src/lib/analytics.ts';

const members = [
  { id: 'u1', full_name: 'Avani', role: 'editor', avatar_initials: 'AV', is_active: true },
  { id: 'u2', full_name: 'Sanchit', role: 'editor', avatar_initials: 'SA', is_active: true },
];

const richSummaries = [
  // On-time completed vs original deadline (even if delay_event_count > 0, actual date <= origDue rules)
  {
    item_id: 'i1',
    title: 'On-time Reel',
    status: 'Approved',
    assignee_id: 'u1',
    due_date: '2026-11-20',
    original_due_date: '2026-11-20',
    completed_at: '2026-11-20T23:59:59Z', // exact due date
    created_at: '2026-11-10T09:00:00Z',
    delay_event_count: 1, // accountability record must NOT override actual completion date <= origDue
    revision_count: 0,
    is_excused: false,
  },
  // Late vs original_due_date (Nov 21), ON-TIME vs revised due_date (Nov 25), and EXCUSED
  {
    item_id: 'i2',
    title: 'Late Original / On-time Revised / Excused',
    status: 'Posted',
    assignee_id: 'u2',
    due_date: '2026-11-25',
    original_due_date: '2026-11-21',
    completed_at: '2026-11-24T12:00:00Z',
    created_at: '2026-11-12T09:00:00Z',
    delay_event_count: 1,
    revision_count: 1,
    is_excused: true,
    latest_detected_at: '2026-11-22T01:00:00Z',
  },
  // Incomplete active overdue item (must NOT be in completed-delivery denominator)
  {
    item_id: 'i3',
    title: 'Overdue Carousel',
    status: 'In Design/Edit',
    assignee_id: 'u2',
    due_date: '2026-11-28',
    original_due_date: '2026-11-28',
    created_at: '2026-11-18T09:00:00Z',
    delay_event_count: 1,
    revision_count: 0,
    is_excused: false,
    latest_detected_at: '2026-11-29T01:00:00Z',
  },
  // Incomplete active on-track item with valid deadline
  {
    item_id: 'i3b',
    title: 'On-track Active Item',
    status: 'Briefed',
    assignee_id: 'u1',
    due_date: '2026-12-10',
    original_due_date: '2026-12-10',
    created_at: '2026-11-29T09:00:00Z',
  },
  // Cancelled item (excluded from completion, delivery, and active overdue denominators)
  {
    item_id: 'i4',
    title: 'Cancelled Story',
    status: 'Cancelled',
    assignee_id: 'u1',
    due_date: '2026-11-22',
    original_due_date: '2026-11-22',
    cancelled_at: '2026-11-21T10:00:00Z',
    created_at: '2026-11-15T09:00:00Z',
    is_cancelled: true,
  },
  // Completed item missing deadline
  {
    item_id: 'i5',
    title: 'Missing Deadline Completed',
    status: 'Scheduled',
    assignee_id: null,
    due_date: null,
    original_due_date: null,
    completed_at: '2026-11-30T10:00:00Z',
    created_at: '2026-11-25T09:00:00Z',
  },
  // Completed item missing completed_at timestamp
  {
    item_id: 'i6',
    title: 'Missing Completed Timestamp',
    status: 'Approved',
    assignee_id: 'u1',
    due_date: '2026-11-29',
    original_due_date: '2026-11-29',
    completed_at: null,
    created_at: '2026-11-26T09:00:00Z',
  },
];

test('separates completed-delivery rates from active overdue, preserves excused late, and uses date comparison only', () => {
  const m = computeDeliveryMetrics(richSummaries, {
    accountabilityAvailable: true,
    todayUtc: '2026-12-02',
  });

  assert.equal(m.cancelledCount, 1);
  assert.equal(m.completedCount, 4); // i1, i2, i5, i6

  // Completed-delivery denominator is strictly 2 (i1 on-time, i2 late), NOT 3 (i3 overdue active excluded)
  assert.equal(m.originalDeadline.onTimeCount, 1);
  assert.equal(m.originalDeadline.lateCompletedCount, 1);
  assert.equal(m.originalDeadline.eligibleCompletedCount, 2);
  assert.equal(m.originalDeadline.onTimeRatePct.status, 'ok');
  assert.equal(m.originalDeadline.onTimeRatePct.value, 50); // 1 / 2
  assert.equal(m.originalDeadline.lateCompletionRatePct.value, 50); // 1 / 2
  assert.equal(m.originalDeadline.averageDelayDays.value, 3); // i2: Nov 24 - Nov 21
  assert.equal(m.originalDeadline.missingOriginalDeadlineCount, 1);
  assert.equal(m.originalDeadline.missingCompletionTimestampCount, 1);

  // Separate active overdue metrics: 1 overdue (i3) out of 2 active items with deadlines (i3, i3b)
  assert.equal(m.activeOverdue.overdueCount.status, 'ok');
  assert.equal(m.activeOverdue.overdueCount.value, 1);
  assert.equal(m.activeOverdue.eligibleActiveWithDeadlineCount, 2);
  assert.equal(m.activeOverdue.overdueRatePct.status, 'ok');
  assert.equal(m.activeOverdue.overdueRatePct.value, 50);

  // Revised deadline completed-delivery metrics: i2 completed Nov 24 <= Nov 25 -> 100% on-time, 0% late
  assert.equal(m.revisedDeadline.revisedItemCount, 1);
  assert.equal(m.revisedDeadline.eligibleRevisedCompletedCount, 1);
  assert.equal(m.revisedDeadline.completedOnRevisedCount, 1);
  assert.equal(m.revisedDeadline.completedAfterRevisedCount, 0);
  assert.equal(m.revisedDeadline.onTimeVsRevisedRatePct.value, 100);
  assert.equal(m.revisedDeadline.lateVsRevisedRatePct.value, 0);
  assert.equal(m.revisedDeadline.preOverdueLimitationDisclosed, true);

  // Excused late completion remains in lateCompletedCount AND is counted separately in excused
  assert.equal(m.excused.excusedItemCount, 1);
  assert.equal(m.excused.excusedCompletedCount, 1);
  assert.equal(m.excused.excusedActiveOverdueCount, 0);
});

test('validates DATE and TIMESTAMPTZ inputs strictly and rejects impossible calendar dates', () => {
  assert.equal(isStrictCalendarIso('2026-13-01'), false);
  assert.equal(isStrictCalendarIso('2026-02-30'), false);
  assert.equal(isStrictCalendarIso('2027-02-29'), false);
  assert.equal(isStrictCalendarIso('2028-02-29'), true);

  assert.equal(toUtcCalendarDate('2026-11-20T23:59:59Z'), '2026-11-20');
  assert.equal(toUtcCalendarDate('2026-11-21T01:00:00+05:30'), '2026-11-20'); // 19:30Z
  assert.equal(toUtcCalendarDate('2028-02-29'), '2028-02-29');
  assert.equal(toUtcCalendarDate('2026-13-01'), null);
  assert.equal(toUtcCalendarDate('2026-02-30'), null);
  assert.equal(toUtcCalendarDate('2027-02-29'), null);
  assert.equal(toUtcCalendarDate('not-a-timestamp'), null);
  assert.equal(toUtcCalendarDate(''), null);
  assert.equal(toUtcCalendarDate('   '), null);
  assert.equal(toUtcCalendarDate(null), null);
});

test('same-day vs next-day completion, IST December bucketing for 2026-11-30T20:00:00Z, and ISO week year transitions', () => {
  // Exact ISO week boundary checks
  assert.equal(getIsoWeekKey('2026-12-31'), '2026-W53');
  assert.equal(getIsoWeekKey('2027-01-01'), '2026-W53');
  assert.equal(getIsoWeekKey('2027-01-03'), '2026-W53');
  assert.equal(getIsoWeekKey('2027-01-04'), '2027-W01');
  assert.deepEqual(getIsoWeekBounds('2026-W53'), {
    startDate: '2026-12-28',
    endDate: '2027-01-03',
  });

  // 2026-11-30T20:00:00Z -> 2026-11-30 UTC (on-time vs Nov 30 deadline), 2026-12-01 01:30 IST (December bucket)
  const boundaryItems = [
    {
      item_id: 'tz-ontime',
      title: 'On-time UTC / Dec IST',
      status: 'Approved',
      assignee_id: 'u1',
      due_date: '2026-11-30',
      original_due_date: '2026-11-30',
      completed_at: '2026-11-30T20:00:00Z',
      created_at: '2026-11-30T20:00:00Z',
    },
    {
      item_id: 'tz-late',
      title: 'One Day After Due Date',
      status: 'Approved',
      assignee_id: 'u1',
      due_date: '2026-11-30',
      original_due_date: '2026-11-30',
      completed_at: '2026-12-01T00:05:00Z',
      created_at: '2026-12-31T10:00:00Z', // Dec 2026 calendar month even though ISO week 2026-W53
    },
    {
      item_id: 'tz-jan',
      title: 'Jan 2027 Item in 2026-W53',
      status: 'Approved',
      assignee_id: 'u1',
      due_date: '2027-01-01',
      original_due_date: '2027-01-01',
      completed_at: '2027-01-01T10:00:00Z',
      created_at: '2027-01-01T10:00:00Z',
    },
  ];

  const decBounds = getAnalyticsRangeBounds('custom', '2026-12-01', '2026-12-31');
  const decTrends = buildAnalyticsTrendBuckets(boundaryItems, 'month', decBounds, {
    accountabilityAvailable: true,
  });
  assert.equal(decTrends.buckets.length, 1);
  assert.equal(decTrends.buckets[0].bucketKey, '2026-12');
  assert.equal(decTrends.buckets[0].createdCount, 2); // tz-ontime (IST Dec 1) + tz-late (Dec 31)
  assert.equal(decTrends.buckets[0].completedCount, 2);
  assert.equal(decTrends.buckets[0].onTimeCount, 1); // tz-ontime
  assert.equal(decTrends.buckets[0].lateCompletedCount, 1); // tz-late

  // Calendar-month transitions stay independent of ISO week 2026-W53
  const fullYearTransitionBounds = getAnalyticsRangeBounds('custom', '2026-12-28', '2027-01-04');
  const monthTransition = buildAnalyticsTrendBuckets(boundaryItems, 'month', fullYearTransitionBounds);
  assert.deepEqual(
    monthTransition.buckets.map((b) => b.bucketKey),
    ['2026-12', '2027-01']
  );
  const weekTransition = buildAnalyticsTrendBuckets(boundaryItems, 'iso_week', fullYearTransitionBounds);
  assert.deepEqual(
    weekTransition.buckets.map((b) => b.bucketKey),
    ['2026-W53']
  );
});

test('zero denominators return na_zero_denominator with null value (never 0 or 100%)', () => {
  const m = computeDeliveryMetrics([], { accountabilityAvailable: true, todayUtc: '2026-12-02' });
  assert.equal(m.originalDeadline.onTimeRatePct.status, 'na_zero_denominator');
  assert.equal(m.originalDeadline.onTimeRatePct.value, null);
  assert.equal(m.originalDeadline.lateCompletionRatePct.status, 'na_zero_denominator');
  assert.equal(m.originalDeadline.lateCompletionRatePct.value, null);
  assert.equal(m.originalDeadline.averageDelayDays.status, 'na_zero_denominator');
  assert.equal(m.originalDeadline.averageDelayDays.value, null);
  assert.equal(m.revisedDeadline.onTimeVsRevisedRatePct.status, 'na_zero_denominator');
  assert.equal(m.revisedDeadline.onTimeVsRevisedRatePct.value, null);
  assert.equal(m.revisedDeadline.lateVsRevisedRatePct.status, 'na_zero_denominator');
  assert.equal(m.revisedDeadline.lateVsRevisedRatePct.value, null);
  assert.equal(m.activeOverdue.overdueRatePct.status, 'na_zero_denominator');
  assert.equal(m.activeOverdue.overdueRatePct.value, null);
});

test('inclusive custom date ranges, previous-period comparisons, and unavailable historical metrics', () => {
  const customBounds = getAnalyticsRangeBounds('custom', '2026-11-16', '2026-11-30');
  assert.deepEqual(customBounds, { startDate: '2026-11-16', endDate: '2026-11-30' });
  assert.deepEqual(getPreviousRangeBounds(customBounds), {
    startDate: '2026-11-01',
    endDate: '2026-11-15',
  });

  const cmp = computePeriodComparison(richSummaries, customBounds, { accountabilityAvailable: true });
  assert.equal(cmp.created.supported, true);
  assert.equal(cmp.created.current.value, 4); // i3, i3b, i5, i6
  assert.equal(cmp.created.previous.value, 2); // i1, i2 (i4 cancelled excluded)
  assert.equal(cmp.created.delta.value, 2);
  assert.equal(cmp.historicalBacklog.status, 'unavailable_historical');
  assert.equal(cmp.historicalOverdue.status, 'unavailable_historical');
  assert.equal(cmp.historicalWorkload.status, 'unavailable_historical');

  const pastBacklog = computeCurrentBacklogCount(richSummaries, customBounds, {
    todayUtc: '2026-12-02',
    todayIst: '2026-12-02',
  });
  assert.equal(pastBacklog.status, 'unavailable_historical');
  assert.equal(pastBacklog.value, null);

  const currentMonth = getAnalyticsRangeBounds(
    'this_month',
    undefined,
    undefined,
    new Date('2026-12-02T06:00:00Z')
  );
  const currentBacklog = computeCurrentBacklogCount(richSummaries, currentMonth, {
    todayUtc: '2026-12-02',
    todayIst: '2026-12-02',
  });
  assert.equal(currentBacklog.status, 'ok');
  assert.equal(currentBacklog.value, 2); // i3 + i3b created before Dec 1 and still open
});

test('partial-schema degrades cleanly to partial_data (never 0) and Demo Mode / G4.1 stays UI-free', () => {
  const partialDelivery = computeDeliveryMetrics(richSummaries, {
    accountabilityAvailable: false,
    todayUtc: '2026-12-02',
  });
  assert.equal(partialDelivery.originalDeadline.onTimeRatePct.status, 'partial_data');
  assert.equal(partialDelivery.originalDeadline.onTimeRatePct.value, null);
  assert.equal(partialDelivery.activeOverdue.overdueCount.status, 'partial_data');
  assert.equal(partialDelivery.activeOverdue.overdueCount.value, null);

  const partialWorkload = computeWorkloadAnalytics(members, richSummaries, {
    accountabilityAvailable: false,
    todayUtc: '2026-12-02',
  });
  assert.equal(partialWorkload.snapshotNote, 'current_snapshot_only');
  assert.equal(partialWorkload.teamOverdueTotal.status, 'partial_data');
  assert.equal(partialWorkload.teamOverdueTotal.value, null);
  assert.equal(partialWorkload.historicalWorkload.status, 'unavailable_historical');
  assert.equal(partialWorkload.historicalWorkload.value, null);

  const hookSrc = fs.readFileSync(new URL('../../src/hooks/usePerformanceData.ts', import.meta.url), 'utf8');
  const perfViewSrc = fs.readFileSync(new URL('../../src/views/PerformanceView.tsx', import.meta.url), 'utf8');
  assert.match(hookSrc, /created_at:\s*'2026-11-15T10:00:00Z'/);
  assert.match(hookSrc, /select\('id, created_by, assignee_id, status, post_date, created_at'\)/);
  assert.doesNotMatch(perfViewSrc, /PerformanceAnalyticsSection/);
});
