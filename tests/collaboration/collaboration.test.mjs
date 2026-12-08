import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildKeysetCursorFilter,
  filterActivityEventsForViewer,
  prependRealtimeActivityEvent,
  resolveEffectiveTeammateId,
  selectMyWorkBuckets,
  selectTeamOverdueOverview,
  selectTeammateWorkload,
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
});
