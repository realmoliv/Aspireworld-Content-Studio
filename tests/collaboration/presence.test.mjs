import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  createLatestRequestGuard,
  createRealtimeReconnectHandler,
  formatPresenceContext,
  formatWorkspaceLabel,
  mapRealtimeStatusToConnectionState,
  normalizePresenceState,
  removeItemById,
  routeItemActivityEvent,
  sanitizeWorkspaceForPresence,
  selectItemCollaborators,
  summarizePresence,
  upsertSortedItem,
} from '../../src/lib/presence.ts';

const AKSHAY_ID = '11111111-1111-1111-1111-111111111111';
const AVANI_ID = '22222222-2222-2222-2222-222222222222';
const SANCHIT_ID = '33333333-3333-3333-3333-333333333333';
const UNKNOWN_ID = '99999999-9999-9999-9999-999999999999';
const ITEM_ID = '44444444-4444-4444-4444-444444444444';

const TEAM = [
  { id: AKSHAY_ID, name: 'Akshay Kumar', role: 'Admin', avatar: 'AK', avatarUrl: '/avatars/Akshay.jpg', is_active: true },
  { id: AVANI_ID, name: 'Avani Chauhan', role: 'Editor', avatar: 'AC', avatarUrl: '/avatars/avani.jpg', is_active: true },
  { id: SANCHIT_ID, name: 'Sanchit Razdan', role: 'Reviewer', avatar: 'SR', avatarUrl: '/avatars/Sanchit.jpg', is_active: true },
];

test('sanitizeWorkspaceForPresence never exposes leads or non-UUID item IDs', () => {
  assert.deepEqual(sanitizeWorkspaceForPresence('/leads'), { workspace: 'studio', itemId: null });
  assert.deepEqual(sanitizeWorkspaceForPresence('/leads/123'), { workspace: 'studio', itemId: null });
  assert.deepEqual(sanitizeWorkspaceForPresence(`/items/${ITEM_ID}`), {
    workspace: 'calendar',
    itemId: ITEM_ID,
  });
  assert.deepEqual(sanitizeWorkspaceForPresence('/items/not-a-uuid'), {
    workspace: 'calendar',
    itemId: null,
  });
  assert.deepEqual(sanitizeWorkspaceForPresence('/board'), { workspace: 'board', itemId: null });
  assert.deepEqual(sanitizeWorkspaceForPresence('/notifications'), {
    workspace: 'notifications',
    itemId: null,
  });
  assert.equal(formatWorkspaceLabel('my-work'), 'My work');
});

test('normalizePresenceState ignores unknown/spoofed profiles, merges multi-tab state, and sorts online first', () => {
  const rawState = {
    [UNKNOWN_ID]: [
      {
        userId: UNKNOWN_ID,
        name: 'Spoofed Admin',
        status: 'online',
        workspace: 'leads',
        updatedAt: '2026-12-10T12:00:00Z',
      },
    ],
    [AVANI_ID]: [
      {
        userId: AVANI_ID,
        name: 'Tampered Name',
        status: 'away',
        workspace: 'board',
        updatedAt: '2026-12-10T11:55:00Z',
      },
      {
        userId: AVANI_ID,
        status: 'online',
        workspace: 'calendar',
        itemId: ITEM_ID,
        updatedAt: '2026-12-10T12:00:00Z',
      },
    ],
    [SANCHIT_ID]: [
      {
        userId: SANCHIT_ID,
        status: 'away',
        workspace: 'leads', // invalid/blocked workspace collapses to studio
        updatedAt: '2026-12-10T11:50:00Z',
      },
    ],
  };

  const normalized = normalizePresenceState(rawState, TEAM, AKSHAY_ID);
  assert.equal(normalized.length, 2);
  // Avani is online and comes before Sanchit (away); name comes from verified TEAM profile
  assert.equal(normalized[0].userId, AVANI_ID);
  assert.equal(normalized[0].name, 'Avani Chauhan');
  assert.equal(normalized[0].status, 'online');
  assert.equal(normalized[0].itemId, ITEM_ID);
  assert.equal(normalized[0].isSelf, false);

  assert.equal(normalized[1].userId, SANCHIT_ID);
  assert.equal(normalized[1].status, 'away');
  assert.equal(normalized[1].workspace, 'studio');
});

test('selectItemCollaborators returns only teammates viewing the matching item', () => {
  const presences = normalizePresenceState(
    {
      [AKSHAY_ID]: [{ userId: AKSHAY_ID, status: 'online', workspace: 'calendar', itemId: ITEM_ID }],
      [AVANI_ID]: [{ userId: AVANI_ID, status: 'online', workspace: 'calendar', itemId: ITEM_ID }],
      [SANCHIT_ID]: [{ userId: SANCHIT_ID, status: 'online', workspace: 'board', itemId: null }],
    },
    TEAM,
    AKSHAY_ID
  );

  const collabs = selectItemCollaborators(presences, ITEM_ID);
  assert.deepEqual(
    collabs.map((c) => c.userId),
    [AVANI_ID]
  );
  assert.equal(selectItemCollaborators(presences, 'bad-id').length, 0);
});

test('usePresence and useContentStudio implement untrack/removeChannel cleanup and non-self item sync', () => {
  const presenceSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/hooks/usePresence.ts'),
    'utf8'
  );
  assert.match(presenceSrc, /channel\.untrack\(\)/);
  assert.match(presenceSrc, /removeChannel\(channel\)/);
  assert.match(presenceSrc, /visibilitychange/);

  const studioSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/hooks/useContentStudio.ts'),
    'utf8'
  );
  assert.match(studioSrc, /studio:sync:\$\{userId\}/);
  assert.match(studioSrc, /routeItemActivityEvent\(ev, userId\)/);
  assert.match(studioSrc, /removeChannel\(channel\)/);
});

test('Medium-1: normalizePresenceState fails closed for inactive, missing is_active, unknown UUID, and synthetic members', () => {
  const INACTIVE_ID = '55555555-5555-5555-5555-555555555555';
  const MISSING_ACTIVE_ID = '66666666-6666-6666-6666-666666666666';
  const SYNTHETIC_ID = 'akshay';

  const mixedTeam = [
    { id: AKSHAY_ID, full_name: 'Akshay Kumar', role: 'admin', avatar_initials: 'AK', is_active: true },
    { id: INACTIVE_ID, full_name: 'Inactive User', role: 'editor', avatar_initials: 'IU', is_active: false },
    { id: MISSING_ACTIVE_ID, full_name: 'Unknown Active Flag', role: 'editor', avatar_initials: 'UA' },
    { id: SYNTHETIC_ID, full_name: 'Synthetic Demo', role: 'admin', avatar_initials: 'SD', is_active: true },
  ];

  const rawState = {
    [AKSHAY_ID]: [{ userId: AKSHAY_ID, status: 'online', workspace: 'calendar', updatedAt: '2026-12-10T12:00:00Z' }],
    [INACTIVE_ID]: [{ userId: INACTIVE_ID, status: 'online', workspace: 'calendar', updatedAt: '2026-12-10T12:00:00Z' }],
    [MISSING_ACTIVE_ID]: [{ userId: MISSING_ACTIVE_ID, status: 'online', workspace: 'calendar', updatedAt: '2026-12-10T12:00:00Z' }],
    [UNKNOWN_ID]: [{ userId: UNKNOWN_ID, status: 'online', workspace: 'calendar', updatedAt: '2026-12-10T12:00:00Z' }],
    [SYNTHETIC_ID]: [{ userId: SYNTHETIC_ID, status: 'online', workspace: 'calendar', updatedAt: '2026-12-10T12:00:00Z' }],
  };

  const normalized = normalizePresenceState(rawState, mixedTeam, AKSHAY_ID);
  assert.deepEqual(
    normalized.map((p) => p.userId),
    [AKSHAY_ID]
  );
});

test('Medium-2/3: createLatestRequestGuard discards stale overlapping responses and supports drawer close invalidation', () => {
  const guard = createLatestRequestGuard();
  const reqA = guard.next();
  const reqB = guard.next();
  assert.equal(guard.isLatest(reqA), false);
  assert.equal(guard.isLatest(reqB), true);

  // Closing/switching drawer invalidates in-flight request B
  guard.invalidate();
  assert.equal(guard.isLatest(reqB), false);
});

test('Medium-2/3/4: useContentStudio and App.tsx wire drawer comment sync lifecycle, fetchItems sequencing, and stable loadItemComments', () => {
  const studioSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/hooks/useContentStudio.ts'),
    'utf8'
  );
  const appSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/App.tsx'),
    'utf8'
  );

  // Medium-1: is_active selected and mapped in fetchTeamMembers
  assert.match(studioSrc, /is_active/);
  assert.match(studioSrc, /is_active:\s*p\.is_active === true/);

  // Medium-2: active comment item synced from App.tsx on open/switch/close + timer cleared + latest guard
  assert.match(appSrc, /studio\.setActiveCommentItemId\(selected\?\.id \?\? null\)/);
  assert.match(studioSrc, /clearPendingCommentTimerRef\.current\?\.\(\)/);
  assert.match(studioSrc, /commentFetchGuardRef\.current\.invalidate\(\)/);

  // Medium-3: fetchItems uses request guard and clears error on successful retry
  assert.match(studioSrc, /itemsFetchGuardRef\.current\.next\(\)/);
  assert.match(studioSrc, /setError\(null\);\s*setItems\(mapped\)/);

  // Medium-4: loadItemComments uses itemsRef instead of items in dependency array
  assert.match(studioSrc, /itemsRef\.current\.find/);
  assert.match(studioSrc, /\[enabled,\s*userId\]/);
});

test('Low-2: mapRealtimeStatusToConnectionState maps SUBSCRIBED, CHANNEL_ERROR, TIMED_OUT, and CLOSED accurately', () => {
  assert.equal(mapRealtimeStatusToConnectionState('SUBSCRIBED'), 'connected');
  assert.equal(mapRealtimeStatusToConnectionState('CHANNEL_ERROR'), 'reconnecting');
  assert.equal(mapRealtimeStatusToConnectionState('TIMED_OUT'), 'reconnecting');
  assert.equal(mapRealtimeStatusToConnectionState('CLOSED'), 'disconnected');
});

test('G6.4.10: summarizePresence shows single online member identity, separates away from online, and handles empty/multi-tab states', () => {
  // 1. One online member (even self) shows their avatar and "1 LIVE"
  const single = normalizePresenceState(
    { [AKSHAY_ID]: [{ userId: AKSHAY_ID, status: 'online', workspace: 'calendar' }] },
    TEAM,
    AKSHAY_ID
  );
  const singleSummary = summarizePresence(single, 'connected');
  assert.equal(singleSummary.onlineCount, 1);
  assert.equal(singleSummary.awayCount, 0);
  assert.equal(singleSummary.headerLabel, '1 LIVE');
  assert.deepEqual(singleSummary.headerAvatars.map((m) => m.name), ['Akshay Kumar']);

  // 2 & 3. Multiple online + away: away members are separate and NOT counted as online
  const mixed = normalizePresenceState(
    {
      [AKSHAY_ID]: [{ userId: AKSHAY_ID, status: 'online', workspace: 'calendar' }],
      [AVANI_ID]: [
        { userId: AVANI_ID, status: 'away', workspace: 'board', updatedAt: '2026-12-11T01:00:00Z' },
        { userId: AVANI_ID, status: 'online', workspace: 'my-work', updatedAt: '2026-12-11T01:05:00Z' },
      ],
      [SANCHIT_ID]: [{ userId: SANCHIT_ID, status: 'away', workspace: 'performance' }],
    },
    TEAM,
    AKSHAY_ID
  );
  const mixedSummary = summarizePresence(mixed, 'connected');
  // 4. Multi-tab Avani counts once as online; Sanchit counts as away only
  assert.equal(mixedSummary.onlineCount, 2);
  assert.equal(mixedSummary.awayCount, 1);
  assert.equal(mixedSummary.headerLabel, '2 LIVE');
  assert.deepEqual(mixedSummary.onlineMembers.map((m) => m.userId), [AKSHAY_ID, AVANI_ID]);
  assert.deepEqual(mixedSummary.awayMembers.map((m) => m.userId), [SANCHIT_ID]);

  // 6. Empty / away-only / disconnected states
  const awayOnlySummary = summarizePresence(
    normalizePresenceState(
      { [SANCHIT_ID]: [{ userId: SANCHIT_ID, status: 'away', workspace: 'board' }] },
      TEAM,
      AKSHAY_ID
    ),
    'connected'
  );
  assert.equal(awayOnlySummary.onlineCount, 0);
  assert.equal(awayOnlySummary.awayCount, 1);
  assert.equal(awayOnlySummary.headerLabel, 'OFFLINE');
  assert.equal(awayOnlySummary.headerAvatars.length, 0);

  const emptySummary = summarizePresence([], 'connected');
  assert.equal(emptySummary.headerLabel, 'OFFLINE');
  assert.equal(emptySummary.onlineCount, 0);
});

test('G6.4.10: formatPresenceContext and PresenceBar contract handle valid/invalid item context and Escape/outside close', () => {
  const withValidItem = normalizePresenceState(
    { [AVANI_ID]: [{ userId: AVANI_ID, status: 'online', workspace: 'calendar', itemId: ITEM_ID }] },
    TEAM,
    AKSHAY_ID
  )[0];
  assert.equal(formatPresenceContext(withValidItem), 'Viewing item');

  const withInvalidItem = normalizePresenceState(
    { [AVANI_ID]: [{ userId: AVANI_ID, status: 'online', workspace: 'board', itemId: 'not-a-uuid' }] },
    TEAM,
    AKSHAY_ID
  )[0];
  assert.equal(formatPresenceContext(withInvalidItem), 'Week board');

  const withInvalidWorkspace = {
    ...withValidItem,
    workspace: 'leads',
    itemId: null,
  };
  assert.equal(formatPresenceContext(withInvalidWorkspace), null);

  const barSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/PresenceBar.tsx'),
    'utf8'
  );
  assert.match(barSrc, /aria-expanded=\{open\}/);
  assert.match(barSrc, /event\.key === 'Escape'/);
  assert.match(barSrc, /mousedown/);
  assert.match(barSrc, /TEAM PRESENCE/);
});

test('G6.5.2: createRealtimeReconnectHandler handles initial SUBSCRIBED, CHANNEL_ERROR, TIMED_OUT, CLOSED, repeated callbacks, and dispose', () => {
  let recoveries = 0;
  const handler = createRealtimeReconnectHandler(() => {
    recoveries += 1;
  });

  // 1. Initial SUBSCRIBED does not trigger recovery
  assert.equal(handler.handleStatus('SUBSCRIBED'), false);
  assert.equal(recoveries, 0);

  // 2. CHANNEL_ERROR -> SUBSCRIBED triggers recovery once
  assert.equal(handler.handleStatus('CHANNEL_ERROR'), false);
  assert.equal(handler.hasPendingDisconnect(), true);
  assert.equal(handler.handleStatus('SUBSCRIBED'), true);
  assert.equal(recoveries, 1);
  assert.equal(handler.hasPendingDisconnect(), false);

  // 5. Repeated SUBSCRIBED does not trigger duplicate recovery
  assert.equal(handler.handleStatus('SUBSCRIBED'), false);
  assert.equal(recoveries, 1);

  // 3 & 6. Multiple unhealthy statuses (TIMED_OUT + CHANNEL_ERROR) before SUBSCRIBED trigger once
  handler.handleStatus('TIMED_OUT');
  handler.handleStatus('CHANNEL_ERROR');
  assert.equal(handler.handleStatus('SUBSCRIBED'), true);
  assert.equal(recoveries, 2);

  // 4. CLOSED -> SUBSCRIBED triggers recovery once
  handler.handleStatus('CLOSED');
  assert.equal(handler.handleStatus('SUBSCRIBED'), true);
  assert.equal(recoveries, 3);

  // 7 & 8. dispose() prevents late callbacks after unmount or user/viewer change
  handler.handleStatus('TIMED_OUT');
  handler.dispose();
  assert.equal(handler.hasPendingDisconnect(), false);
  assert.equal(handler.handleStatus('SUBSCRIBED'), false);
  assert.equal(recoveries, 3);
});

test('G6.5.4: routeItemActivityEvent, upsertSortedItem, and removeItemById handle targeted routing, fallback, ordering, and deletion', () => {
  assert.deepEqual(
    routeItemActivityEvent({ entity_type: 'item', entity_id: ITEM_ID, actor_id: AVANI_ID }, AKSHAY_ID),
    { action: 'targeted', itemId: ITEM_ID }
  );
  assert.deepEqual(
    routeItemActivityEvent({ entity_type: 'item', entity_id: ITEM_ID, actor_id: AKSHAY_ID }, AKSHAY_ID),
    { action: 'ignore' }
  );
  assert.deepEqual(
    routeItemActivityEvent({ entity_type: 'lead', entity_id: ITEM_ID, actor_id: AVANI_ID }, AKSHAY_ID),
    { action: 'ignore' }
  );
  assert.deepEqual(
    routeItemActivityEvent({ entity_type: 'item', entity_id: 'not-a-uuid', actor_id: AVANI_ID }, AKSHAY_ID),
    { action: 'full' }
  );
  assert.deepEqual(
    routeItemActivityEvent({ entity_type: 'item', entity_id: null, actor_id: AVANI_ID }, AKSHAY_ID),
    { action: 'full' }
  );

  const list = [
    { id: 'b', date: '2026-12-12', title: 'B' },
    { id: 'a', date: '2026-12-10', title: 'A' },
  ];
  const updated = upsertSortedItem(list, { id: 'b', date: '2026-12-09', title: 'B-early' });
  assert.deepEqual(updated.map((x) => [x.id, x.title]), [
    ['b', 'B-early'],
    ['a', 'A'],
  ]);
  assert.deepEqual(removeItemById(updated, 'a').map((x) => x.id), ['b']);
});
