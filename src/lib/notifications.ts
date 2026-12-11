import {
  mapAccountabilityError,
  parseNotificationRoute,
  type AccountabilityErrorKind,
  type NotificationRecord,
} from './accountability.ts';

export type NotificationFilter = 'all' | 'unread';

export interface NotificationCursor {
  createdAt: string;
  id: string;
}

export interface FetchNotificationsPageOptions {
  limit?: number;
  cursor?: NotificationCursor | null;
  filter?: NotificationFilter;
}

export interface FetchNotificationsPageResult {
  ok: boolean;
  rows: NotificationRecord[];
  hasMore: boolean;
  nextCursor: NotificationCursor | null;
  errorKind?: AccountabilityErrorKind;
  errorMessage?: string;
}

export interface FetchUnreadCountResult {
  ok: boolean;
  count: number;
  errorKind?: AccountabilityErrorKind;
  errorMessage?: string;
}

export type NotificationTargetResolution =
  | { kind: 'route'; path: string }
  | { kind: 'blocked'; reason: string }
  | { kind: 'missing'; reason: string }
  | { kind: 'none' };

export const NOTIFICATIONS_PAGE_SIZE = 20;

export const NOTIFICATION_SELECT_COLUMNS =
  'id, user_id, change_event_id, comment_id, title, message, event_type, entity_type, entity_id, action_url, read, read_at, created_at';

const EVENT_TYPE_LABELS: Record<string, string> = {
  item_assigned: 'Item assigned',
  item_status_changed: 'Status updated',
  item_date_changed: 'Date changed',
  item_brief_changed: 'Brief updated',
  lead_created: 'Lead assigned',
  lead_status_changed: 'Lead status',
  lead_assigned: 'Lead reassigned',
  lead_rescheduled: 'Lead rescheduled',
  task_overdue: 'Overdue',
  score_adjusted: 'Score adjusted',
  score_reversed: 'Score reversed',
  revised_deadline_submitted: 'Deadline revised',
  comment_added: 'New comment',
  mention: 'Mentioned you',
};

export function formatNotificationEventLabel(eventType: string): string {
  return EVENT_TYPE_LABELS[eventType] ?? eventType.replace(/_/g, ' ');
}

export interface NotificationRequestSequencer {
  beginFetch: (filter: NotificationFilter) => { seq: number; filter: NotificationFilter };
  isFetchCurrent: (seq: number) => boolean;
  beginLoadMore: (
    filter: NotificationFilter,
    cursor: NotificationCursor | null
  ) => { seq: number; filter: NotificationFilter; cursor: NotificationCursor | null };
  isLoadMoreCurrent: (seq: number, filter: NotificationFilter) => boolean;
  invalidateAll: () => void;
}

/**
 * Tracks monotonic request IDs for initial fetches and keyset pagination so
 * out-of-order or pre-filter-switch responses cannot overwrite newer state.
 */
export function createNotificationRequestSequencer(): NotificationRequestSequencer {
  let fetchSeq = 0;
  let loadMoreSeq = 0;
  let activeFilter: NotificationFilter = 'all';

  return {
    beginFetch(filter: NotificationFilter) {
      fetchSeq += 1;
      loadMoreSeq += 1; // invalidate any in-flight pagination for a prior view
      activeFilter = filter;
      return { seq: fetchSeq, filter };
    },
    isFetchCurrent(seq: number) {
      return seq === fetchSeq;
    },
    beginLoadMore(filter: NotificationFilter, cursor: NotificationCursor | null) {
      loadMoreSeq += 1;
      return { seq: loadMoreSeq, filter, cursor };
    },
    isLoadMoreCurrent(seq: number, filter: NotificationFilter) {
      return seq === loadMoreSeq && filter === activeFilter;
    },
    invalidateAll() {
      fetchSeq += 1;
      loadMoreSeq += 1;
    },
  };
}

export function buildNotificationCursor(row: Pick<NotificationRecord, 'created_at' | 'id'>): NotificationCursor {
  return { createdAt: row.created_at, id: row.id };
}

function compareNotificationsDesc(a: NotificationRecord, b: NotificationRecord): number {
  const timeCmp = b.created_at.localeCompare(a.created_at);
  if (timeCmp !== 0) return timeCmp;
  return b.id.localeCompare(a.id);
}

export function dedupeNotifications(rows: NotificationRecord[]): NotificationRecord[] {
  const byId = new Map<string, NotificationRecord>();
  for (const row of rows) {
    if (!row || !row.id) continue;
    byId.set(row.id, row);
  }
  return Array.from(byId.values()).sort(compareNotificationsDesc);
}

export function filterNotifications(
  rows: NotificationRecord[],
  filter: NotificationFilter
): NotificationRecord[] {
  if (filter === 'unread') {
    return rows.filter((row) => !row.read);
  }
  return rows;
}

export function mergeNotificationsPage(
  existing: NotificationRecord[],
  incoming: NotificationRecord[],
  filter: NotificationFilter
): NotificationRecord[] {
  return filterNotifications(dedupeNotifications([...existing, ...incoming]), filter);
}

export function mergeRealtimeNotificationInsert(
  existing: NotificationRecord[],
  incoming: NotificationRecord,
  filter: NotificationFilter
): { rows: NotificationRecord[]; insertedNewUnread: boolean } {
  if (!incoming || !incoming.id) {
    return { rows: existing, insertedNewUnread: false };
  }
  const alreadyExists = existing.some((row) => row.id === incoming.id);
  if (alreadyExists) {
    return { rows: existing, insertedNewUnread: false };
  }
  const insertedNewUnread = !incoming.read;
  if (filter === 'unread' && incoming.read) {
    return { rows: existing, insertedNewUnread };
  }
  return {
    rows: dedupeNotifications([incoming, ...existing]),
    insertedNewUnread,
  };
}

export function applyRealtimeNotificationUpdate(
  existing: NotificationRecord[],
  updated: NotificationRecord,
  filter: NotificationFilter
): { rows: NotificationRecord[]; unreadDelta: number } {
  if (!updated || !updated.id) {
    return { rows: existing, unreadDelta: 0 };
  }
  const prev = existing.find((row) => row.id === updated.id);
  let unreadDelta = 0;
  if (prev) {
    if (!prev.read && updated.read) unreadDelta = -1;
    else if (prev.read && !updated.read) unreadDelta = 1;
  }

  const next = prev
    ? existing.map((row) => (row.id === updated.id ? updated : row))
    : [updated, ...existing];

  return {
    rows: filterNotifications(dedupeNotifications(next), filter),
    unreadDelta,
  };
}

export function applyMarkReadLocally(
  existing: NotificationRecord[],
  notificationId: string,
  readAt: string,
  filter: NotificationFilter
): { rows: NotificationRecord[]; decremented: boolean } {
  const target = existing.find((row) => row.id === notificationId);
  const decremented = Boolean(target && !target.read);
  const updated = existing.map((row) =>
    row.id === notificationId ? { ...row, read: true, read_at: readAt } : row
  );
  return {
    rows: filterNotifications(updated, filter),
    decremented,
  };
}

export function applyMarkAllReadLocally(
  existing: NotificationRecord[],
  readAt: string,
  filter: NotificationFilter
): NotificationRecord[] {
  const updated = existing.map((row) => (row.read ? row : { ...row, read: true, read_at: readAt }));
  return filterNotifications(updated, filter);
}

/**
 * Resolve a notification click target while enforcing role permissions and
 * gracefully handling deleted or inaccessible items/leads.
 */
export function resolveNotificationTarget(
  notification: Pick<NotificationRecord, 'action_url' | 'entity_type' | 'entity_id'>,
  options: {
    canAccessLeads: boolean;
    itemIds?: ReadonlySet<string>;
    leadIds?: ReadonlySet<string>;
    isLoaded?: boolean;
  }
): NotificationTargetResolution {
  const itemRoute = parseNotificationRoute(
    notification.action_url,
    notification.entity_type,
    notification.entity_id
  );

  if (itemRoute && itemRoute.startsWith('/items/')) {
    const itemId = itemRoute.slice('/items/'.length);
    if (options.isLoaded && options.itemIds && !options.itemIds.has(itemId)) {
      return {
        kind: 'missing',
        reason: 'This item is no longer available or was removed.',
      };
    }
    return { kind: 'route', path: itemRoute };
  }

  const isLeadTarget =
    notification.entity_type === 'lead' || notification.action_url?.trim() === '/#leads';

  if (isLeadTarget) {
    if (!options.canAccessLeads) {
      return {
        kind: 'blocked',
        reason: 'Lead notifications are only accessible to editors and administrators.',
      };
    }
    if (
      options.isLoaded &&
      options.leadIds &&
      notification.entity_type === 'lead' &&
      notification.entity_id &&
      !options.leadIds.has(notification.entity_id)
    ) {
      return {
        kind: 'missing',
        reason: 'This lead is no longer available or was removed.',
      };
    }
    return { kind: 'route', path: '/leads' };
  }

  return { kind: 'none' };
}

export async function fetchNotificationsPage(
  client: any,
  userId: string,
  options: FetchNotificationsPageOptions = {}
): Promise<FetchNotificationsPageResult> {
  const limit = Math.max(1, Math.min(options.limit ?? NOTIFICATIONS_PAGE_SIZE, 100));
  const filter = options.filter ?? 'all';
  const cursor = options.cursor ?? null;

  try {
    let query = client
      .from('notifications')
      .select(NOTIFICATION_SELECT_COLUMNS)
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit + 1);

    if (filter === 'unread') {
      query = query.eq('read', false);
    }

    if (cursor) {
      query = query.or(
        `created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`
      );
    }

    const { data, error } = await query;
    if (error) {
      const mapped = mapAccountabilityError(error);
      return {
        ok: false,
        rows: [],
        hasMore: false,
        nextCursor: null,
        errorKind: mapped.kind,
        errorMessage: mapped.message,
      };
    }

    const raw = ((data as NotificationRecord[]) || []).filter((r) => Boolean(r?.id));
    const hasMore = raw.length > limit;
    const rows = hasMore ? raw.slice(0, limit) : raw;
    const last = rows.length > 0 ? rows[rows.length - 1] : null;

    return {
      ok: true,
      rows,
      hasMore,
      nextCursor: hasMore && last ? buildNotificationCursor(last) : null,
    };
  } catch (err) {
    const mapped = mapAccountabilityError(err);
    return {
      ok: false,
      rows: [],
      hasMore: false,
      nextCursor: null,
      errorKind: mapped.kind,
      errorMessage: mapped.message,
    };
  }
}

export async function fetchUnreadNotificationCount(
  client: any,
  userId: string
): Promise<FetchUnreadCountResult> {
  try {
    const { count, error } = await client
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('read', false);

    if (error) {
      const mapped = mapAccountabilityError(error);
      return {
        ok: false,
        count: 0,
        errorKind: mapped.kind,
        errorMessage: mapped.message,
      };
    }

    return {
      ok: true,
      count: typeof count === 'number' ? count : 0,
    };
  } catch (err) {
    const mapped = mapAccountabilityError(err);
    return {
      ok: false,
      count: 0,
      errorKind: mapped.kind,
      errorMessage: mapped.message,
    };
  }
}

export interface NotificationFeedState {
  notifications: NotificationRecord[];
  recentNotifications: NotificationRecord[];
  unreadCount: number;
}

export const INITIAL_NOTIFICATION_FEED_STATE: NotificationFeedState = {
  notifications: [],
  recentNotifications: [],
  unreadCount: 0,
};

export type NotificationFeedAction =
  | {
      type: 'SET_FETCHED';
      rows: NotificationRecord[];
      recentRows?: NotificationRecord[];
      updateRecent: boolean;
      unreadCount: number;
      headerLimit: number;
    }
  | {
      type: 'APPEND_PAGE';
      rows: NotificationRecord[];
      filter: NotificationFilter;
    }
  | {
      type: 'REALTIME_INSERT';
      incoming: NotificationRecord;
      filter: NotificationFilter;
      headerLimit: number;
    }
  | {
      type: 'REALTIME_UPDATE';
      updated: NotificationRecord;
      filter: NotificationFilter;
      headerLimit: number;
    }
  | {
      type: 'MARK_READ';
      notificationId: string;
      readAt: string;
      filter: NotificationFilter;
    }
  | {
      type: 'MARK_ALL_READ';
      readAt: string;
      filter: NotificationFilter;
    }
  | {
      type: 'RESET';
    };

/**
 * Pure, atomic reducer for notification history, header recent list, and unreadCount.
 * Eliminates React 19 deferred updater closure side-effects and double-counting.
 */
export function notificationFeedReducer(
  state: NotificationFeedState,
  action: NotificationFeedAction
): NotificationFeedState {
  switch (action.type) {
    case 'RESET':
      return INITIAL_NOTIFICATION_FEED_STATE;

    case 'SET_FETCHED':
      return {
        notifications: action.rows,
        recentNotifications: action.updateRecent
          ? (action.recentRows ?? action.rows).slice(0, action.headerLimit)
          : state.recentNotifications,
        unreadCount: Math.max(0, action.unreadCount),
      };

    case 'APPEND_PAGE':
      return {
        ...state,
        notifications: mergeNotificationsPage(state.notifications, action.rows, action.filter),
      };

    case 'REALTIME_INSERT': {
      const { incoming, filter, headerLimit } = action;
      if (!incoming || !incoming.id) return state;

      const alreadyKnown =
        state.recentNotifications.some((row) => row.id === incoming.id) ||
        state.notifications.some((row) => row.id === incoming.id);

      const recentRes = mergeRealtimeNotificationInsert(state.recentNotifications, incoming, 'all');
      const historyRes = mergeRealtimeNotificationInsert(state.notifications, incoming, filter);
      const increment = !alreadyKnown && !incoming.read ? 1 : 0;

      return {
        recentNotifications: recentRes.rows.slice(0, headerLimit),
        notifications: historyRes.rows,
        unreadCount: Math.max(0, state.unreadCount + increment),
      };
    }

    case 'REALTIME_UPDATE': {
      const { updated, filter, headerLimit } = action;
      if (!updated || !updated.id) return state;

      const prev =
        state.recentNotifications.find((row) => row.id === updated.id) ??
        state.notifications.find((row) => row.id === updated.id);

      let delta = 0;
      if (prev) {
        if (!prev.read && updated.read) delta = -1;
        else if (prev.read && !updated.read) delta = 1;
      }

      const inRecent = state.recentNotifications.some((row) => row.id === updated.id);
      const nextRecent = inRecent
        ? applyRealtimeNotificationUpdate(state.recentNotifications, updated, 'all').rows.slice(
            0,
            headerLimit
          )
        : state.recentNotifications;

      const nextHistory = applyRealtimeNotificationUpdate(
        state.notifications,
        updated,
        filter
      ).rows;

      return {
        recentNotifications: nextRecent,
        notifications: nextHistory,
        unreadCount: Math.max(0, state.unreadCount + delta),
      };
    }

    case 'MARK_READ': {
      const { notificationId, readAt, filter } = action;
      const target =
        state.recentNotifications.find((row) => row.id === notificationId) ??
        state.notifications.find((row) => row.id === notificationId);
      const decrement = target && !target.read ? 1 : 0;

      return {
        recentNotifications: applyMarkReadLocally(
          state.recentNotifications,
          notificationId,
          readAt,
          'all'
        ).rows,
        notifications: applyMarkReadLocally(state.notifications, notificationId, readAt, filter)
          .rows,
        unreadCount: Math.max(0, state.unreadCount - decrement),
      };
    }

    case 'MARK_ALL_READ':
      return {
        recentNotifications: applyMarkAllReadLocally(
          state.recentNotifications,
          action.readAt,
          'all'
        ),
        notifications: applyMarkAllReadLocally(state.notifications, action.readAt, action.filter),
        unreadCount: 0,
      };
  }
}
