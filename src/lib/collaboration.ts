export interface MyWorkItemLike {
  id: string;
  title: string;
  status: string;
  date: string;
  dueDate?: string | null;
  assignee?: string;
  assigneeId?: string | null;
  createdBy?: string | null;
  isOverdue?: boolean;
  isExcused?: boolean;
  size?: 'small' | 'medium' | 'large' | null;
}

export interface MyWorkBuckets<T extends MyWorkItemLike = MyWorkItemLike> {
  assignedToMe: T[];
  createdByMe: T[];
  overdue: T[];
  awaitingApproval: T[];
}

export interface TeammateWorkloadSummary<T extends MyWorkItemLike = MyWorkItemLike> {
  openItems: T[];
  overdueCount: number;
}

export interface ActivityEventRecord {
  id: string;
  event_type: string;
  entity_type: 'item' | 'lead' | 'comment' | 'asset' | 'system' | string;
  entity_id: string;
  actor_id: string | null;
  actor_name: string;
  summary: string;
  metadata?: Record<string, unknown>;
  dedup_key?: string | null;
  created_at: string;
}

export interface ActivityFeedFilters {
  actorId: string;
  eventType: string;
  entityType: string;
}

const COMPLETED_OR_CLOSED_STATUSES = new Set(['Approved', 'Scheduled', 'Posted', 'Cancelled']);
export const REVIEWER_ALLOWED_ENTITY_TYPES = ['item', 'asset', 'comment'] as const;

export function selectMyWorkBuckets<T extends MyWorkItemLike>(
  items: T[],
  options: { userId?: string | null; canApprove: boolean }
): MyWorkBuckets<T> {
  const uid = options.userId || null;
  const assignedToMe: T[] = [];
  const createdByMe: T[] = [];
  const overdue: T[] = [];
  const awaitingApproval: T[] = [];

  for (const item of items) {
    const isOpen = !COMPLETED_OR_CLOSED_STATUSES.has(item.status);
    if (uid && isOpen && item.assigneeId === uid) {
      assignedToMe.push(item);
    }
    if (uid && item.createdBy === uid) {
      createdByMe.push(item);
    }
    // Reuse existing G1a/G3 overdue flag strictly; personal Overdue bucket is scoped to current user's open assignments.
    if (uid && isOpen && item.assigneeId === uid && Boolean(item.isOverdue)) {
      overdue.push(item);
    }
    if (
      options.canApprove &&
      item.status === 'In Review' &&
      Boolean(item.assigneeId) &&
      (!uid || item.assigneeId !== uid)
    ) {
      awaitingApproval.push(item);
    }
  }

  return { assignedToMe, createdByMe, overdue, awaitingApproval };
}

export function resolveEffectiveTeammateId(
  selectedTeammateId: string,
  members: Array<{ id: string }>,
  currentUserId?: string | null
): string {
  if (members.length === 0) return '';
  if (selectedTeammateId && members.some((m) => m.id === selectedTeammateId)) {
    return selectedTeammateId;
  }
  return members.find((m) => m.id !== currentUserId)?.id || members[0]?.id || '';
}

export function selectTeammateWorkload<T extends MyWorkItemLike>(
  items: T[],
  memberId: string
): TeammateWorkloadSummary<T> {
  if (!memberId) {
    return { openItems: [], overdueCount: 0 };
  }
  const openItems = items.filter(
    (item) => item.assigneeId === memberId && !COMPLETED_OR_CLOSED_STATUSES.has(item.status)
  );
  const overdueCount = openItems.filter((item) => Boolean(item.isOverdue)).length;
  return { openItems, overdueCount };
}

export interface TeamOverdueAssigneeGroup {
  memberId: string | null;
  name: string;
  count: number;
}

export interface TeamOverdueOverview {
  totalOverdue: number;
  byAssignee: TeamOverdueAssigneeGroup[];
}

export function selectTeamOverdueOverview<T extends MyWorkItemLike>(
  items: T[],
  members: Array<{ id: string; full_name: string }>,
  isAdmin: boolean
): TeamOverdueOverview | null {
  if (!isAdmin) return null;

  const memberNameById = new Map(members.map((m) => [m.id, m.full_name]));
  const counts = new Map<string, TeamOverdueAssigneeGroup>();
  let totalOverdue = 0;

  for (const item of items) {
    if (COMPLETED_OR_CLOSED_STATUSES.has(item.status) || !Boolean(item.isOverdue)) continue;
    totalOverdue += 1;
    const key = item.assigneeId || '__unassigned__';
    const existing = counts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(key, {
        memberId: item.assigneeId || null,
        name: item.assigneeId ? (memberNameById.get(item.assigneeId) || item.assignee || 'Assigned Member') : 'Unassigned',
        count: 1,
      });
    }
  }

  const byAssignee = Array.from(counts.values()).sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name)
  );

  return { totalOverdue, byAssignee };
}

export function isActivityVisibleToViewer(
  event: Pick<ActivityEventRecord, 'entity_type'>,
  isReviewer: boolean
): boolean {
  if (!isReviewer) return true;
  return (REVIEWER_ALLOWED_ENTITY_TYPES as readonly string[]).includes(event.entity_type);
}

export function matchesActivityFilters(
  event: ActivityEventRecord,
  filters: ActivityFeedFilters
): boolean {
  if (filters.actorId !== 'ALL' && event.actor_id !== filters.actorId) return false;
  if (filters.eventType !== 'ALL' && event.event_type !== filters.eventType) return false;
  if (filters.entityType !== 'ALL' && event.entity_type !== filters.entityType) return false;
  return true;
}

export function filterActivityEventsForViewer(
  events: ActivityEventRecord[],
  isReviewer: boolean,
  filters: ActivityFeedFilters
): ActivityEventRecord[] {
  return events.filter(
    (e) => isActivityVisibleToViewer(e, isReviewer) && matchesActivityFilters(e, filters)
  );
}

export function buildKeysetCursorFilter(cursorCreatedAt: string, cursorId: string): string {
  return `created_at.lt.${cursorCreatedAt},and(created_at.eq.${cursorCreatedAt},id.lt.${cursorId})`;
}

export function prependRealtimeActivityEvent(
  prev: ActivityEventRecord[],
  incoming: ActivityEventRecord,
  isReviewer: boolean,
  filters: ActivityFeedFilters,
  maxItems = 100
): ActivityEventRecord[] {
  if (!isActivityVisibleToViewer(incoming, isReviewer) || !matchesActivityFilters(incoming, filters)) {
    return prev;
  }
  if (prev.some((e) => e.id === incoming.id || (incoming.dedup_key && e.dedup_key === incoming.dedup_key))) {
    return prev;
  }
  return [incoming, ...prev].slice(0, maxItems);
}

export function mergeActivityPage(
  existing: ActivityEventRecord[],
  incoming: ActivityEventRecord[],
  pageSize = 20
): {
  events: ActivityEventRecord[];
  hasMore: boolean;
  nextCursor: { createdAt: string; id: string } | null;
} {
  const hasMore = incoming.length > pageSize;
  const pageRows = hasMore ? incoming.slice(0, pageSize) : incoming;
  const last = pageRows[pageRows.length - 1];
  const nextCursor = last ? { createdAt: last.created_at, id: last.id } : null;

  const seenIds = new Set(existing.map((e) => e.id));
  const seenDedupKeys = new Set(
    existing.map((e) => e.dedup_key).filter((k): k is string => Boolean(k))
  );
  const appended = pageRows.filter((row) => {
    if (seenIds.has(row.id)) return false;
    if (row.dedup_key && seenDedupKeys.has(row.dedup_key)) return false;
    seenIds.add(row.id);
    if (row.dedup_key) seenDedupKeys.add(row.dedup_key);
    return true;
  });

  return {
    events: [...existing, ...appended],
    hasMore,
    nextCursor,
  };
}

export function sliceBucketItems<T>(
  list: T[],
  limit = 12
): { visible: T[]; overflowCount: number } {
  const safeLimit = Math.max(0, limit);
  const visible = list.slice(0, safeLimit);
  return {
    visible,
    overflowCount: Math.max(0, list.length - visible.length),
  };
}

/**
 * Merge newly fetched head-page activity events after a Realtime reconnect
 * into existing paginated state without duplicating entries or resetting pagination.
 */
export function mergeRecoveredActivityHead(
  existing: ActivityEventRecord[],
  incoming: ActivityEventRecord[],
  isReviewer: boolean,
  filters: ActivityFeedFilters,
  pageSize = 20
): ActivityEventRecord[] {
  const headRows = filterActivityEventsForViewer(
    incoming.slice(0, pageSize),
    isReviewer,
    filters
  );
  if (headRows.length === 0) return existing;

  const merged: ActivityEventRecord[] = [];
  const seenIds = new Set<string>();
  const seenDedupKeys = new Set<string>();

  for (const row of [...existing, ...headRows]) {
    if (!row || !row.id) continue;
    if (seenIds.has(row.id)) continue;
    if (row.dedup_key && seenDedupKeys.has(row.dedup_key)) continue;
    seenIds.add(row.id);
    if (row.dedup_key) seenDedupKeys.add(row.dedup_key);
    merged.push(row);
  }

  return merged.sort((a, b) => {
    const tCmp = b.created_at.localeCompare(a.created_at);
    return tCmp !== 0 ? tCmp : b.id.localeCompare(a.id);
  });
}
