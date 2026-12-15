import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildKeysetCursorFilter,
  filterActivityEventsForViewer,
  mergeActivityPage,
  mergeRecoveredActivityHead,
  prependRealtimeActivityEvent,
  resolveEffectiveTeammateId,
  selectMyWorkBuckets,
  selectTeamOverdueOverview,
  selectTeammateWorkload,
  sliceBucketItems,
} from '../../src/lib/collaboration.ts';
import { classifyFetchError } from '../../src/lib/performance.ts';

test('selectMyWorkBuckets groups assigned, created, overdue (G1a flag), and non-self awaitingApproval', () => {
  const items = [
    { id: '1', title: 'Open Assigned', status: 'In Design/Edit', date: '2026-12-10', assigneeId: 'u1', createdBy: 'u2', isOverdue: true },
    { id: '2', title: 'Created & Approved', status: 'Approved', date: '2026-12-09', assigneeId: 'u2', createdBy: 'u1', isOverdue: false },
    { id: '3', title: 'Own In Review', status: 'In Review', date: '2026-12-11', assigneeId: 'u1', createdBy: 'u2', isOverdue: false },
    { id: '4', title: 'Peer In Review', status: 'In Review', date: '2026-12-12', assigneeId: 'u2', createdBy: 'u3', isOverdue: true },
  ];

  const reviewerBuckets = selectMyWorkBuckets(items, { userId: 'u1', canApprove: true });
  assert.deepEqual(reviewerBuckets.assignedToMe.map((i) => i.id), ['1', '3']);
  assert.deepEqual(reviewerBuckets.createdByMe.map((i) => i.id), ['2']);
  // Personal overdue includes u1's overdue open assignment (#1), excludes non-overdue (#3) and u2's overdue (#4)
  assert.deepEqual(reviewerBuckets.overdue.map((i) => i.id), ['1']);
  // Reviewer/Admin must NOT see own In Review item (#3) in awaitingApproval
  assert.deepEqual(reviewerBuckets.awaitingApproval.map((i) => i.id), ['4']);

  const editorBuckets = selectMyWorkBuckets(items, { userId: 'u1', canApprove: false });
  assert.equal(editorBuckets.awaitingApproval.length, 0);
  assert.deepEqual(editorBuckets.overdue.map((i) => i.id), ['1']);
});

test('selectTeammateWorkload counts open assigned items and overdue count without scores', () => {
  const items = [
    { id: '1', title: 'A', status: 'Briefed', date: '2026-12-10', assigneeId: 'u2', isOverdue: true },
    { id: '2', title: 'B', status: 'Posted', date: '2026-12-09', assigneeId: 'u2', isOverdue: false },
    { id: '3', title: 'C', status: 'In Review', date: '2026-12-11', assigneeId: 'u2', isOverdue: false },
    { id: '4', title: 'D', status: 'Idea', date: '2026-12-12', assigneeId: 'u3', isOverdue: true },
  ];

  const workload = selectTeammateWorkload(items, 'u2');
  assert.deepEqual(workload.openItems.map((i) => i.id), ['1', '3']);
  assert.equal(workload.overdueCount, 1);
  assert.deepEqual(selectTeammateWorkload(items, ''), { openItems: [], overdueCount: 0 });
});

test('resolveEffectiveTeammateId handles async load, preserved selection, removed member, self-only, and empty team', () => {
  assert.equal(resolveEffectiveTeammateId('', [], 'u1'), '');
  // After async teamMembers load, picks first non-self teammate
  assert.equal(resolveEffectiveTeammateId('', [{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }], 'u1'), 'u2');
  // Preserves valid user selection
  assert.equal(resolveEffectiveTeammateId('u3', [{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }], 'u1'), 'u3');
  // Falls back if previously selected member disappears
  assert.equal(resolveEffectiveTeammateId('u99', [{ id: 'u1' }, { id: 'u2' }], 'u1'), 'u2');
  // Falls back to current user if only current user exists
  assert.equal(resolveEffectiveTeammateId('', [{ id: 'u1' }], 'u1'), 'u1');
});

test('selectTeamOverdueOverview aggregates studio-wide overdue by assignee for admin and returns null for non-admin', () => {
  const members = [
    { id: 'u1', full_name: 'Avani' },
    { id: 'u2', full_name: 'Sanchit' },
  ];
  const items = [
    { id: '1', title: 'A', status: 'Briefed', date: '2026-12-10', assigneeId: 'u1', isOverdue: true },
    { id: '2', title: 'B', status: 'In Review', date: '2026-12-10', assigneeId: 'u2', isOverdue: true },
    { id: '3', title: 'C', status: 'In Design/Edit', date: '2026-12-10', assigneeId: 'u2', isOverdue: true },
    { id: '4', title: 'D', status: 'Posted', date: '2026-12-10', assigneeId: 'u1', isOverdue: true },
    { id: '5', title: 'E', status: 'Briefed', date: '2026-12-10', assigneeId: 'u1', isOverdue: false },
  ];

  assert.equal(selectTeamOverdueOverview(items, members, false), null);
  const adminOverview = selectTeamOverdueOverview(items, members, true);
  assert.equal(adminOverview?.totalOverdue, 3);
  assert.deepEqual(adminOverview?.byAssignee, [
    { memberId: 'u2', name: 'Sanchit', count: 2 },
    { memberId: 'u1', name: 'Avani', count: 1 },
  ]);
});

test('filterActivityEventsForViewer and prependRealtimeActivityEvent enforce reviewer gating and dedup', () => {
  const events = [
    { id: 'e1', event_type: 'item_created', entity_type: 'item', entity_id: 'i1', actor_id: 'u1', actor_name: 'Avani', summary: 'Created item', created_at: '2026-12-08T08:00:00Z' },
    { id: 'e2', event_type: 'lead_created', entity_type: 'lead', entity_id: 'l1', actor_id: 'u2', actor_name: 'Akshay', summary: 'Created lead', created_at: '2026-12-08T07:00:00Z' },
    { id: 'e3', event_type: 'reward_rule_activated', entity_type: 'system', entity_id: 's1', actor_id: 'u2', actor_name: 'Akshay', summary: 'Activated rule', created_at: '2026-12-08T06:00:00Z' },
  ];

  const allFilters = { actorId: 'ALL', eventType: 'ALL', entityType: 'ALL' };
  const reviewerView = filterActivityEventsForViewer(events, true, allFilters);
  assert.deepEqual(reviewerView.map((e) => e.id), ['e1']);

  const adminView = filterActivityEventsForViewer(events, false, allFilters);
  assert.deepEqual(adminView.map((e) => e.id), ['e1', 'e2', 'e3']);

  // Realtime prepend rejects lead events for reviewers & deduplicates existing ids
  const afterLead = prependRealtimeActivityEvent(
    reviewerView,
    { id: 'e4', event_type: 'lead_updated', entity_type: 'lead', entity_id: 'l2', actor_id: 'u2', actor_name: 'Akshay', summary: 'Lead', created_at: '2026-12-08T09:00:00Z' },
    true,
    allFilters
  );
  assert.equal(afterLead.length, 1);

  const afterDup = prependRealtimeActivityEvent(reviewerView, events[0], true, allFilters);
  assert.equal(afterDup.length, 1);
});

test('buildKeysetCursorFilter builds deterministic created_at/id keyset filter and classifyFetchError handles error states', () => {
  assert.equal(
    buildKeysetCursorFilter('2026-12-08T08:00:00Z', 'uuid-1'),
    'created_at.lt.2026-12-08T08:00:00Z,and(created_at.eq.2026-12-08T08:00:00Z,id.lt.uuid-1)'
  );
  assert.equal(classifyFetchError({ code: 'PGRST205', message: 'schema cache' }), 'schema_missing');
  assert.equal(classifyFetchError({ code: '42501', message: 'permission denied' }), 'permission_denied');
  assert.equal(classifyFetchError({ message: 'Failed to fetch' }), 'network');
});

test('useActivityFeed restricts reviewer queries client-side and cleans up Realtime channel on unmount', () => {
  const hookSrc = fs.readFileSync(new URL('../../src/hooks/useActivityFeed.ts', import.meta.url), 'utf8');
  assert.match(hookSrc, /if\s*\(isReviewer\)\s*\{\s*query\s*=\s*query\.in\('entity_type',\s*\[\.\.\.REVIEWER_ALLOWED_ENTITY_TYPES\]\)/);
  assert.match(hookSrc, /supabase\.removeChannel\(channel\)/);
  assert.match(hookSrc, /loadMoreLockRef\.current/);
  assert.match(hookSrc, /Unable to load more activity events\./);
});

test('filterActivityEventsForViewer filters by actorId, eventType, and entityType', () => {
  const events = [
    { id: '1', event_type: 'item_created', entity_type: 'item', entity_id: 'i1', actor_id: 'u1', actor_name: 'A', summary: 'S1', created_at: '2026-12-08T10:00:00Z' },
    { id: '2', event_type: 'comment_added', entity_type: 'comment', entity_id: 'c1', actor_id: 'u2', actor_name: 'B', summary: 'S2', created_at: '2026-12-08T09:00:00Z' },
    { id: '3', event_type: 'item_created', entity_type: 'item', entity_id: 'i2', actor_id: 'u2', actor_name: 'B', summary: 'S3', created_at: '2026-12-08T08:00:00Z' },
  ];

  assert.deepEqual(
    filterActivityEventsForViewer(events, false, { actorId: 'u2', eventType: 'ALL', entityType: 'ALL' }).map((e) => e.id),
    ['2', '3']
  );
  assert.deepEqual(
    filterActivityEventsForViewer(events, false, { actorId: 'ALL', eventType: 'item_created', entityType: 'ALL' }).map((e) => e.id),
    ['1', '3']
  );
  assert.deepEqual(
    filterActivityEventsForViewer(events, false, { actorId: 'ALL', eventType: 'ALL', entityType: 'comment' }).map((e) => e.id),
    ['2']
  );
  assert.deepEqual(
    filterActivityEventsForViewer(events, false, { actorId: 'u2', eventType: 'item_created', entityType: 'item' }).map((e) => e.id),
    ['3']
  );
});

test('prependRealtimeActivityEvent deduplicates by dedup_key and enforces maxItems cap', () => {
  const filters = { actorId: 'ALL', eventType: 'ALL', entityType: 'ALL' };
  const initial = [
    { id: 'e1', event_type: 'item_created', entity_type: 'item', entity_id: 'i1', actor_id: 'u1', actor_name: 'A', summary: 'S1', created_at: '2026-12-08T10:00:00Z', dedup_key: 'dk-1' },
    { id: 'e2', event_type: 'item_created', entity_type: 'item', entity_id: 'i2', actor_id: 'u1', actor_name: 'A', summary: 'S2', created_at: '2026-12-08T09:00:00Z', dedup_key: 'dk-2' },
  ];

  // Different id but matching dedup_key is ignored
  const afterDedupKey = prependRealtimeActivityEvent(
    initial,
    { id: 'e3', event_type: 'item_created', entity_type: 'item', entity_id: 'i1', actor_id: 'u1', actor_name: 'A', summary: 'S1', created_at: '2026-12-08T10:01:00Z', dedup_key: 'dk-1' },
    false,
    filters,
    2
  );
  assert.deepEqual(afterDedupKey.map((e) => e.id), ['e1', 'e2']);

  // New event prepends and respects maxItems=2
  const afterCap = prependRealtimeActivityEvent(
    initial,
    { id: 'e4', event_type: 'item_created', entity_type: 'item', entity_id: 'i4', actor_id: 'u1', actor_name: 'A', summary: 'S4', created_at: '2026-12-08T11:00:00Z', dedup_key: 'dk-4' },
    false,
    filters,
    2
  );
  assert.deepEqual(afterCap.map((e) => e.id), ['e4', 'e1']);
});

test('mergeActivityPage computes hasMore, nextCursor, and deduplicates by id and dedup_key', () => {
  const existing = [
    { id: 'e1', event_type: 'item_created', entity_type: 'item', entity_id: 'i1', actor_id: 'u1', actor_name: 'A', summary: 'S1', created_at: '2026-12-08T10:00:00Z', dedup_key: 'dk-1' },
  ];
  const incoming = [
    { id: 'e1', event_type: 'item_created', entity_type: 'item', entity_id: 'i1', actor_id: 'u1', actor_name: 'A', summary: 'S1', created_at: '2026-12-08T10:00:00Z', dedup_key: 'dk-1' },
    { id: 'e2-dup', event_type: 'item_created', entity_type: 'item', entity_id: 'i1', actor_id: 'u1', actor_name: 'A', summary: 'S1', created_at: '2026-12-08T09:30:00Z', dedup_key: 'dk-1' },
    { id: 'e2', event_type: 'item_created', entity_type: 'item', entity_id: 'i2', actor_id: 'u1', actor_name: 'A', summary: 'S2', created_at: '2026-12-08T09:00:00Z', dedup_key: 'dk-2' },
    { id: 'e3', event_type: 'item_created', entity_type: 'item', entity_id: 'i3', actor_id: 'u1', actor_name: 'A', summary: 'S3', created_at: '2026-12-08T08:00:00Z', dedup_key: 'dk-3' },
  ];

  // With pageSize = 3 and 4 incoming rows, hasMore is true and only first 3 are considered
  const page = mergeActivityPage(existing, incoming, 3);
  assert.equal(page.hasMore, true);
  assert.deepEqual(page.nextCursor, { createdAt: '2026-12-08T09:00:00Z', id: 'e2' });
  assert.deepEqual(page.events.map((e) => e.id), ['e1', 'e2']);

  // Exact pageSize means hasMore is false
  const exact = mergeActivityPage([], incoming.slice(0, 2), 2);
  assert.equal(exact.hasMore, false);
});

test('sliceBucketItems handles empty, under-cap, exact-cap, and over-cap lists', () => {
  assert.deepEqual(sliceBucketItems([], 12), { visible: [], overflowCount: 0 });
  assert.deepEqual(sliceBucketItems([1, 2, 3], 12), { visible: [1, 2, 3], overflowCount: 0 });
  const twelve = Array.from({ length: 12 }, (_, idx) => idx);
  assert.deepEqual(sliceBucketItems(twelve, 12), { visible: twelve, overflowCount: 0 });
  const fifteen = Array.from({ length: 15 }, (_, idx) => idx);
  const sliced = sliceBucketItems(fifteen, 12);
  assert.equal(sliced.visible.length, 12);
  assert.equal(sliced.overflowCount, 3);
});

test('G6.5.2: mergeRecoveredActivityHead deduplicates overlapping pages, preserves created_at DESC id DESC order, and enforces reviewer privacy', () => {
  const existing = [
    { id: 'e2', event_type: 'status_changed', entity_type: 'item', entity_id: 'i2', actor_id: 'u1', actor_name: 'Akshay', summary: 'Updated item 2', dedup_key: 'k2', created_at: '2026-12-11T09:00:00Z' },
    { id: 'e1', event_type: 'item_created', entity_type: 'item', entity_id: 'i1', actor_id: 'u1', actor_name: 'Akshay', summary: 'Created item 1 (page 2)', dedup_key: 'k1', created_at: '2026-12-11T08:00:00Z' },
  ];

  const incomingFromReconnect = [
    { id: 'e4', event_type: 'lead_created', entity_type: 'lead', entity_id: 'l1', actor_id: 'u1', actor_name: 'Akshay', summary: 'Sensitive lead', dedup_key: 'k4', created_at: '2026-12-11T10:05:00Z' },
    { id: 'e3', event_type: 'comment_added', entity_type: 'comment', entity_id: 'c1', actor_id: 'u2', actor_name: 'Avani', summary: 'Missed comment', dedup_key: 'k3', created_at: '2026-12-11T10:00:00Z' },
    { id: 'e2-dup', event_type: 'status_changed', entity_type: 'item', entity_id: 'i2', actor_id: 'u1', actor_name: 'Akshay', summary: 'Updated item 2', dedup_key: 'k2', created_at: '2026-12-11T09:00:00Z' },
  ];

  const filters = { actorId: 'ALL', eventType: 'ALL', entityType: 'ALL' };
  const mergedForReviewer = mergeRecoveredActivityHead(existing, incomingFromReconnect, true, filters, 20);
  // Reviewer excludes lead event e4, deduplicates k2, prepends missed comment e3, and retains page-2 event e1
  assert.deepEqual(mergedForReviewer.map((e) => e.id), ['e3', 'e2', 'e1']);

  const mergedForAdmin = mergeRecoveredActivityHead(existing, incomingFromReconnect, false, filters, 20);
  assert.deepEqual(mergedForAdmin.map((e) => e.id), ['e4', 'e3', 'e2', 'e1']);
});

test('G6.6.3-R: filterActivityEventsForViewer matches status_changed, assignee_changed, task_overdue, and restricts score entity for reviewers', () => {
  const events = [
    { id: '1', event_type: 'status_changed', entity_type: 'item', entity_id: 'i1', actor_id: 'u1', actor_name: 'Akshay', summary: 'Status', created_at: '2026-12-11T08:00:00Z' },
    { id: '2', event_type: 'assignee_changed', entity_type: 'item', entity_id: 'i2', actor_id: 'u1', actor_name: 'Akshay', summary: 'Assigned', created_at: '2026-12-11T08:05:00Z' },
    { id: '3', event_type: 'task_overdue', entity_type: 'item', entity_id: 'i3', actor_id: null, actor_name: 'System', summary: 'Overdue', created_at: '2026-12-11T08:10:00Z' },
    { id: '4', event_type: 'score_adjusted', entity_type: 'score', entity_id: 's1', actor_id: 'u1', actor_name: 'Akshay', summary: 'Score', created_at: '2026-12-11T08:15:00Z' },
  ];

  assert.deepEqual(
    filterActivityEventsForViewer(events, false, { actorId: 'ALL', eventType: 'status_changed', entityType: 'ALL' }).map((e) => e.id),
    ['1']
  );
  assert.deepEqual(
    filterActivityEventsForViewer(events, false, { actorId: 'ALL', eventType: 'assignee_changed', entityType: 'ALL' }).map((e) => e.id),
    ['2']
  );
  assert.deepEqual(
    filterActivityEventsForViewer(events, false, { actorId: 'ALL', eventType: 'task_overdue', entityType: 'ALL' }).map((e) => e.id),
    ['3']
  );
  assert.deepEqual(
    filterActivityEventsForViewer(events, false, { actorId: 'ALL', eventType: 'ALL', entityType: 'score' }).map((e) => e.id),
    ['4']
  );
  // Reviewer cannot see score entity events
  assert.deepEqual(
    filterActivityEventsForViewer(events, true, { actorId: 'ALL', eventType: 'ALL', entityType: 'score' }).map((e) => e.id),
    []
  );
});
