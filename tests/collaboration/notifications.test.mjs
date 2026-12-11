import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  applyMarkAllReadLocally,
  applyMarkReadLocally,
  applyRealtimeNotificationUpdate,
  createNotificationRequestSequencer,
  dedupeNotifications,
  fetchNotificationsPage,
  fetchUnreadNotificationCount,
  filterNotifications,
  formatNotificationEventLabel,
  INITIAL_NOTIFICATION_FEED_STATE,
  mergeNotificationsPage,
  mergeRealtimeNotificationInsert,
  notificationFeedReducer,
  resolveNotificationTarget,
} from '../../src/lib/notifications.ts';

const USER_ID = '11111111-1111-1111-1111-111111111111';
const ITEM_ID = '22222222-2222-2222-2222-222222222222';
const LEAD_ID = '33333333-3333-3333-3333-333333333333';

function makeNotif(overrides = {}) {
  return {
    id: overrides.id ?? 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    user_id: USER_ID,
    change_event_id: null,
    comment_id: null,
    title: 'New Comment',
    message: 'Avani commented on "Launch Reel".',
    event_type: 'comment_added',
    entity_type: 'item',
    entity_id: ITEM_ID,
    action_url: `/#item-${ITEM_ID}`,
    read: false,
    read_at: null,
    created_at: '2026-12-10T10:00:00Z',
    ...overrides,
  };
}

test('dedupeNotifications and mergeNotificationsPage keep created_at DESC, id DESC order without duplicates', () => {
  const n1 = makeNotif({ id: 'n-1', created_at: '2026-12-10T10:00:00Z' });
  const n2 = makeNotif({ id: 'n-2', created_at: '2026-12-10T11:00:00Z' });
  const n3 = makeNotif({ id: 'n-3', created_at: '2026-12-10T10:00:00Z' });

  const deduped = dedupeNotifications([n1, n2, n1, n3]);
  assert.deepEqual(
    deduped.map((n) => n.id),
    ['n-2', 'n-3', 'n-1']
  );

  const unreadOnly = mergeNotificationsPage(
    [n2],
    [makeNotif({ id: 'n-4', read: true, created_at: '2026-12-10T09:00:00Z' }), n1],
    'unread'
  );
  assert.deepEqual(
    unreadOnly.map((n) => n.id),
    ['n-2', 'n-1']
  );
});

test('Realtime insert and update handle deduplication, unread deltas, and G6.2 redaction updates', () => {
  const n1 = makeNotif({ id: 'n-1', read: false });
  const dup = mergeRealtimeNotificationInsert([n1], n1, 'all');
  assert.equal(dup.insertedNewUnread, false);
  assert.equal(dup.rows.length, 1);

  const n2 = makeNotif({ id: 'n-2', read: false, created_at: '2026-12-10T10:05:00Z' });
  const inserted = mergeRealtimeNotificationInsert([n1], n2, 'all');
  assert.equal(inserted.insertedNewUnread, true);
  assert.deepEqual(
    inserted.rows.map((n) => n.id),
    ['n-2', 'n-1']
  );

  // Cross-tab read update removes item when viewing unread filter
  const readUpdate = applyRealtimeNotificationUpdate(
    inserted.rows,
    { ...n2, read: true, read_at: '2026-12-10T10:06:00Z' },
    'unread'
  );
  assert.equal(readUpdate.unreadDelta, -1);
  assert.deepEqual(
    readUpdate.rows.map((n) => n.id),
    ['n-1']
  );

  // G6.2 soft-delete redaction update updates message in place
  const redactedUpdate = applyRealtimeNotificationUpdate(
    [n1],
    { ...n1, message: 'Avani commented on "Launch Reel" [Comment deleted]' },
    'all'
  );
  assert.equal(redactedUpdate.unreadDelta, 0);
  assert.match(redactedUpdate.rows[0].message, /\[Comment deleted\]$/);
});

test('applyMarkReadLocally and applyMarkAllReadLocally respect active filter', () => {
  const n1 = makeNotif({ id: 'n-1', read: false });
  const n2 = makeNotif({ id: 'n-2', read: false });

  const one = applyMarkReadLocally([n1, n2], 'n-1', '2026-12-10T12:00:00Z', 'unread');
  assert.equal(one.decremented, true);
  assert.deepEqual(
    one.rows.map((n) => n.id),
    ['n-2']
  );

  const all = applyMarkAllReadLocally([n1, n2], '2026-12-10T12:00:00Z', 'all');
  assert.equal(filterNotifications(all, 'unread').length, 0);
  assert.equal(all.length, 2);
});

test('resolveNotificationTarget enforces reviewer lead block and deleted/missing target checks', () => {
  const itemNotif = makeNotif();
  assert.deepEqual(
    resolveNotificationTarget(itemNotif, {
      canAccessLeads: false,
      itemIds: new Set([ITEM_ID]),
      isLoaded: true,
    }),
    { kind: 'route', path: `/items/${ITEM_ID}` }
  );

  assert.deepEqual(
    resolveNotificationTarget(itemNotif, {
      canAccessLeads: true,
      itemIds: new Set(),
      isLoaded: true,
    }),
    { kind: 'missing', reason: 'This item is no longer available or was removed.' }
  );

  const leadNotif = makeNotif({
    entity_type: 'lead',
    entity_id: LEAD_ID,
    action_url: '/#leads',
    event_type: 'lead_assigned',
  });
  assert.deepEqual(
    resolveNotificationTarget(leadNotif, {
      canAccessLeads: false,
      leadIds: new Set([LEAD_ID]),
      isLoaded: true,
    }),
    { kind: 'blocked', reason: 'Lead notifications are only accessible to editors and administrators.' }
  );
  assert.deepEqual(
    resolveNotificationTarget(leadNotif, {
      canAccessLeads: true,
      leadIds: new Set([LEAD_ID]),
      isLoaded: true,
    }),
    { kind: 'route', path: '/leads' }
  );
  assert.deepEqual(
    resolveNotificationTarget(leadNotif, {
      canAccessLeads: true,
      leadIds: new Set(),
      isLoaded: true,
    }),
    { kind: 'missing', reason: 'This lead is no longer available or was removed.' }
  );

  const sysNotif = makeNotif({
    entity_type: 'system',
    entity_id: '44444444-4444-4444-4444-444444444444',
    action_url: null,
  });
  assert.deepEqual(resolveNotificationTarget(sysNotif, { canAccessLeads: true }), { kind: 'none' });
});

test('fetchNotificationsPage and fetchUnreadNotificationCount handle pagination and error states', async () => {
  const rows = [
    makeNotif({ id: 'n-3', created_at: '2026-12-10T10:03:00Z' }),
    makeNotif({ id: 'n-2', created_at: '2026-12-10T10:02:00Z' }),
    makeNotif({ id: 'n-1', created_at: '2026-12-10T10:01:00Z' }),
  ];

  const mockOkClient = {
    from() {
      return {
        select(_cols, opts) {
          if (opts?.head) {
            return {
              eq() {
                return this;
              },
              then(resolve) {
                return Promise.resolve({ count: 7, error: null }).then(resolve);
              },
            };
          }
          return {
            eq() { return this; },
            order() { return this; },
            limit() { return this; },
            or() { return this; },
            then(resolve) {
              return Promise.resolve({ data: rows, error: null }).then(resolve);
            },
          };
        },
      };
    },
  };

  const page = await fetchNotificationsPage(mockOkClient, USER_ID, { limit: 2 });
  assert.equal(page.ok, true);
  assert.equal(page.hasMore, true);
  assert.equal(page.rows.length, 2);
  assert.deepEqual(page.nextCursor, { createdAt: '2026-12-10T10:02:00Z', id: 'n-2' });

  const countRes = await fetchUnreadNotificationCount(mockOkClient, USER_ID);
  assert.equal(countRes.ok, true);
  assert.equal(countRes.count, 7);

  const mockErrClient = {
    from() {
      return {
        select() {
          return {
            eq() { return this; },
            order() { return this; },
            limit() { return this; },
            then(resolve) {
              return Promise.resolve({
                data: null,
                error: { code: '42501', message: 'permission denied for table notifications' },
              }).then(resolve);
            },
          };
        },
      };
    },
  };

  const denied = await fetchNotificationsPage(mockErrClient, USER_ID, { limit: 20 });
  assert.equal(denied.ok, false);
  assert.equal(denied.errorKind, 'permission_denied');
});

test('formatNotificationEventLabel and hook security/cleanup contracts hold', () => {
  assert.equal(formatNotificationEventLabel('mention'), 'Mentioned you');
  assert.equal(formatNotificationEventLabel('comment_added'), 'New comment');

  const hookSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/hooks/useNotifications.ts'),
    'utf8'
  );
  assert.match(hookSrc, /filter:\s*`user_id=eq\.\$\{userId\}`/);
  assert.match(hookSrc, /removeChannel\(channel\)/);
  assert.match(hookSrc, /buildNotificationReadPatch\(\)/);
});

test('createNotificationRequestSequencer rejects stale All response after Unread resolves first and stale loadMore after filter switch', async () => {
  const seq = createNotificationRequestSequencer();
  let state = { filter: 'all', ids: ['initial'] };

  // 1. All request starts
  const allReq = seq.beginFetch('all');
  // 2. Unread request starts before All resolves
  const unreadReq = seq.beginFetch('unread');

  // 3. Unread resolves first
  await Promise.resolve();
  if (seq.isFetchCurrent(unreadReq.seq)) {
    state = { filter: unreadReq.filter, ids: ['unread-only-1'] };
  }
  assert.deepEqual(state, { filter: 'unread', ids: ['unread-only-1'] });

  // 4. Stale All resolves last — must NOT overwrite Unread state
  await Promise.resolve();
  if (seq.isFetchCurrent(allReq.seq)) {
    state = { filter: allReq.filter, ids: ['stale-all-1', 'stale-all-2'] };
  }
  assert.deepEqual(state, { filter: 'unread', ids: ['unread-only-1'] });

  // 5. Stale loadMore after filter switch must be discarded
  const allReset = seq.beginFetch('all');
  assert.equal(seq.isFetchCurrent(allReset.seq), true);
  const pageReq = seq.beginLoadMore('all', { createdAt: '2026-12-10T10:00:00Z', id: 'n-1' });
  const switchedToUnread = seq.beginFetch('unread');
  assert.equal(seq.isFetchCurrent(switchedToUnread.seq), true);
  assert.equal(seq.isLoadMoreCurrent(pageReq.seq, pageReq.filter), false);
});

test('App.tsx wires independent header recentNotifications and toast feedback for Mark All Read', () => {
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.match(appSrc, /items:\s*notificationsState\.recentNotifications/);
  assert.match(appSrc, /onMarkAllRead:\s*handleMarkAllRead/);
  assert.match(appSrc, /handleMarkAllRead[\s\S]*setToast/);
});

test('G6.5.1: notificationFeedReducer handles INSERT, duplicate INSERT, read INSERT, UPDATE, duplicate UPDATE, markAsRead, markAllRead, and non-negative clamping', () => {
  const n1 = makeNotif({ id: 'n-1', read: false, created_at: '2026-12-11T01:00:00Z' });
  const n2Read = makeNotif({ id: 'n-2', read: true, read_at: '2026-12-11T00:30:00Z', created_at: '2026-12-11T00:30:00Z' });
  const n3 = makeNotif({ id: 'n-3', read: false, created_at: '2026-12-11T02:00:00Z' });

  // 1. New unread INSERT increments unreadCount once
  let state = notificationFeedReducer(INITIAL_NOTIFICATION_FEED_STATE, {
    type: 'REALTIME_INSERT',
    incoming: n1,
    filter: 'all',
    headerLimit: 15,
  });
  assert.equal(state.unreadCount, 1);
  assert.equal(state.recentNotifications.length, 1);
  assert.equal(state.notifications.length, 1);

  // 2. Duplicate INSERT does not increment twice
  state = notificationFeedReducer(state, {
    type: 'REALTIME_INSERT',
    incoming: n1,
    filter: 'all',
    headerLimit: 15,
  });
  assert.equal(state.unreadCount, 1);

  // 3. Read INSERT does not increment
  state = notificationFeedReducer(state, {
    type: 'REALTIME_INSERT',
    incoming: n2Read,
    filter: 'all',
    headerLimit: 15,
  });
  assert.equal(state.unreadCount, 1);

  // 4. Unread-to-read UPDATE decrements once
  state = notificationFeedReducer(state, {
    type: 'REALTIME_UPDATE',
    updated: { ...n1, read: true, read_at: '2026-12-11T01:10:00Z' },
    filter: 'all',
    headerLimit: 15,
  });
  assert.equal(state.unreadCount, 0);

  // 5. Duplicate UPDATE does not decrement below 0 or change count twice
  state = notificationFeedReducer(state, {
    type: 'REALTIME_UPDATE',
    updated: { ...n1, read: true, read_at: '2026-12-11T01:10:00Z' },
    filter: 'all',
    headerLimit: 15,
  });
  assert.equal(state.unreadCount, 0);

  // 6. Read-to-unread UPDATE increments once
  state = notificationFeedReducer(state, {
    type: 'REALTIME_UPDATE',
    updated: { ...n1, read: false, read_at: null },
    filter: 'all',
    headerLimit: 15,
  });
  assert.equal(state.unreadCount, 1);

  // 7. MARK_READ on already-read notification does not decrement
  state = notificationFeedReducer(state, {
    type: 'MARK_READ',
    notificationId: 'n-2',
    readAt: '2026-12-11T01:15:00Z',
    filter: 'all',
  });
  assert.equal(state.unreadCount, 1);

  // 8. Optimistic MARK_READ followed by Realtime UPDATE does not double-decrement
  state = notificationFeedReducer(state, {
    type: 'MARK_READ',
    notificationId: 'n-1',
    readAt: '2026-12-11T01:20:00Z',
    filter: 'all',
  });
  assert.equal(state.unreadCount, 0);
  state = notificationFeedReducer(state, {
    type: 'REALTIME_UPDATE',
    updated: { ...n1, read: true, read_at: '2026-12-11T01:20:00Z' },
    filter: 'all',
    headerLimit: 15,
  });
  assert.equal(state.unreadCount, 0);

  // 9. MARK_ALL_READ resets unreadCount to 0 and keeps counts non-negative
  state = notificationFeedReducer(state, {
    type: 'REALTIME_INSERT',
    incoming: n3,
    filter: 'unread',
    headerLimit: 15,
  });
  assert.equal(state.unreadCount, 1);
  state = notificationFeedReducer(state, {
    type: 'MARK_ALL_READ',
    readAt: '2026-12-11T02:05:00Z',
    filter: 'unread',
  });
  assert.equal(state.unreadCount, 0);
  assert.equal(state.notifications.length, 0);
  assert.equal(state.recentNotifications.every((r) => r.read), true);
});

test('G6.5.1: header recentNotifications and history notifications remain independent across unread filter fetches and pagination', () => {
  const recent1 = makeNotif({ id: 'rec-1', read: false, created_at: '2026-12-11T03:00:00Z' });
  const recent2 = makeNotif({ id: 'rec-2', read: true, created_at: '2026-12-11T02:00:00Z' });
  const olderPage2 = makeNotif({ id: 'old-3', read: false, created_at: '2026-12-11T01:00:00Z' });

  let state = notificationFeedReducer(INITIAL_NOTIFICATION_FEED_STATE, {
    type: 'SET_FETCHED',
    rows: [recent1, recent2],
    updateRecent: true,
    unreadCount: 2,
    headerLimit: 15,
  });

  // Switching history to unread filter preserves recentNotifications (which still includes recent2)
  state = notificationFeedReducer(state, {
    type: 'SET_FETCHED',
    rows: [recent1],
    updateRecent: false,
    unreadCount: 2,
    headerLimit: 15,
  });
  assert.deepEqual(state.recentNotifications.map((r) => r.id), ['rec-1', 'rec-2']);
  assert.deepEqual(state.notifications.map((r) => r.id), ['rec-1']);

  // Appending page 2 to history does not pollute header recentNotifications
  state = notificationFeedReducer(state, {
    type: 'APPEND_PAGE',
    rows: [olderPage2],
    filter: 'unread',
  });
  assert.deepEqual(state.notifications.map((r) => r.id), ['rec-1', 'old-3']);
  assert.deepEqual(state.recentNotifications.map((r) => r.id), ['rec-1', 'rec-2']);

  // Confirm useNotifications.ts uses useReducer(notificationFeedReducer, ...) without updater closure mutations
  const hookSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/hooks/useNotifications.ts'),
    'utf8'
  );
  assert.match(hookSrc, /useReducer\(\s*notificationFeedReducer/);
  assert.doesNotMatch(hookSrc, /wasNewUnread|decremented\s*=/);
});
