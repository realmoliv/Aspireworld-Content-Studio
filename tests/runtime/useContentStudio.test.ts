import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createMockSupabase } from './mockSupabase';

let mockClient = createMockSupabase();

vi.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    channel: (name: string, opts?: unknown) => mockClient.channel(name, opts),
    removeChannel: (ch: any) => mockClient.removeChannel(ch),
    from: (table: string) => mockClient.from(table),
    rpc: (fn: string, args?: Record<string, unknown>) => mockClient.rpc(fn, args),
  },
}));

import { useContentStudio } from '@/hooks/useContentStudio';

const USER_1 = '11111111-1111-1111-1111-111111111111';
const USER_2 = '22222222-2222-2222-2222-222222222222';
const ITEM_1 = '33333333-3333-3333-3333-333333333333';

function makeDbItem(id: string, title: string) {
  return {
    id,
    title,
    content_type: 'Reel',
    pillar: 'Educate',
    goal: 'Reach',
    post_date: '2026-12-11',
    post_time: '18:30:00',
    status: 'Draft',
    size: null,
    submitted_for_review_at: null,
    approved_by: null,
    approved_at: null,
    has_been_approved_once: false,
    approval_count: 0,
    current_approval_event_id: null,
    is_legacy_approved: false,
    assignee_id: USER_1,
    created_by: USER_1,
    priority: 'Medium',
    brief: '',
    due_date: null,
    original_due_date: null,
    copy_on_screen: '',
    copy_caption: '',
    copy_hashtags: '',
    copy_cta: '',
    copy_script: '',
    item_references: [],
    item_shots: [],
    item_assets: [],
    item_checklist: [],
    item_comments: [],
    verify_date: null,
  };
}

describe('useContentStudio Realtime synchronization (mounted React 19 hook)', () => {
  beforeEach(() => {
    mockClient = createMockSupabase();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('does not duplicate fetchItems on initial SUBSCRIBED, and recovers items + open item comments once on reconnect', async () => {
    let itemsFetchCount = 0;
    let commentsFetchCount = 0;

    mockClient = createMockSupabase({
      fromHandler: async (table) => {
        if (table === 'items') {
          itemsFetchCount += 1;
          return { data: [makeDbItem(ITEM_1, `Title v${itemsFetchCount}`)], error: null };
        }
        if (table === 'item_comments') {
          commentsFetchCount += 1;
          return {
            data: [
              {
                id: 'c-1',
                item_id: ITEM_1,
                lead_id: null,
                author_id: USER_2,
                author_name: 'Avani',
                body: 'Recovered comment',
                created_at: '2026-12-11T03:00:00Z',
                updated_at: '2026-12-11T03:00:00Z',
                deleted_at: null,
                deleted_by: null,
                comment_mentions: [],
              },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      },
    });

    const { result } = renderHook(() =>
      useContentStudio(USER_1, { enabled: true, canWrite: true, canComment: true })
    );

    await waitFor(() => expect(result.current.isLoaded).toBe(true));
    expect(itemsFetchCount).toBe(1);

    const syncChannel = mockClient.channels.find((c) => c.name === `studio:sync:${USER_1}`)!;
    expect(syncChannel).toBeTruthy();

    // Initial SUBSCRIBED must NOT trigger extra fetch
    await act(async () => {
      await syncChannel.emitStatus('SUBSCRIBED');
    });
    expect(itemsFetchCount).toBe(1);

    // Open item drawer for ITEM_1
    act(() => {
      result.current.setActiveCommentItemId(ITEM_1);
    });

    // Disconnect -> SUBSCRIBED refreshes both items and open item comments once
    await act(async () => {
      await syncChannel.emitStatus('CHANNEL_ERROR');
      await syncChannel.emitStatus('SUBSCRIBED');
    });

    await waitFor(() => expect(itemsFetchCount).toBe(2));
    await waitFor(() => expect(commentsFetchCount).toBe(1));
    expect(result.current.items[0].title).toBe('Title v2');
    expect(result.current.items[0].comments[0].text).toBe('Recovered comment');
  });

  it('cancels pending debounce timers on unmount and ignores old user channel callbacks after switch', async () => {
    let itemsFetchCount = 0;
    mockClient = createMockSupabase({
      fromHandler: async (table) => {
        if (table === 'items') {
          itemsFetchCount += 1;
          return { data: [makeDbItem(ITEM_1, `Title ${itemsFetchCount}`)], error: null };
        }
        return { data: [], error: null };
      },
    });

    const { result, rerender, unmount } = renderHook(
      ({ uid }) => useContentStudio(uid, { enabled: true }),
      { initialProps: { uid: USER_1 } }
    );

    await waitFor(() => expect(result.current.isLoaded).toBe(true));
    expect(itemsFetchCount).toBe(1);

    const oldSync = mockClient.channels.find((c) => c.name === `studio:sync:${USER_1}`)!;

    // Switch to USER_2 -> old channel is removed
    rerender({ uid: USER_2 });
    await waitFor(() => expect(itemsFetchCount).toBe(2));
    expect(oldSync.removed).toBe(true);

    // Old channel reconnect must NOT refresh USER_2
    await act(async () => {
      await oldSync.emitStatus('TIMED_OUT');
      await oldSync.emitStatus('SUBSCRIBED');
    });
    expect(itemsFetchCount).toBe(2);

    // Trigger debounced Realtime item event on new channel, then unmount before 500ms fires
    vi.useFakeTimers();
    const newSync = mockClient.channels.find((c) => c.name === `studio:sync:${USER_2}`)!;
    act(() => {
      newSync.emitPostgres('activity_events', 'INSERT', {
        new: { entity_type: 'item', actor_id: USER_1 },
      });
    });
    unmount();
    expect(newSync.removed).toBe(true);

    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(itemsFetchCount).toBe(2);
  });

  it('discards stale fetchItems responses when a newer refresh resolves first', async () => {
    let resolveSlow: ((val: any) => void) | null = null;
    let callNum = 0;

    mockClient = createMockSupabase({
      fromHandler: async (table) => {
        if (table !== 'items') return { data: [], error: null };
        callNum += 1;
        if (callNum === 1) {
          return new Promise((resolve) => {
            resolveSlow = resolve;
          });
        }
        return { data: [makeDbItem(ITEM_1, 'Fresh Title')], error: null };
      },
    });

    const { result } = renderHook(() => useContentStudio(USER_1, { enabled: true }));

    // Wait until initial loadAll() has started the slow items fetch (callNum === 1)
    await waitFor(() => expect(resolveSlow).toBeTypeOf('function'));

    // Trigger a second refresh while initial fetch is still in flight
    await act(async () => {
      await result.current.refreshItems();
    });
    expect(result.current.items[0].title).toBe('Fresh Title');

    // Now resolve the older slow fetch — stale response must be discarded
    await act(async () => {
      resolveSlow?.({ data: [makeDbItem(ITEM_1, 'Stale Title')], error: null });
      await Promise.resolve();
    });
    expect(result.current.items[0].title).toBe('Fresh Title');
  });

  it('G6.5.4: targets valid item events, coalesces repeated events, preserves untouched items, and maps comments/mentions/accountability', async () => {
    const ITEM_2 = '44444444-4444-4444-4444-444444444444';
    const ITEM_3 = '55555555-5555-5555-5555-555555555555';
    let fullListCount = 0;
    const targetedCounts: Record<string, number> = {};

    mockClient = createMockSupabase({
      fromHandler: async (table, state) => {
        if (table === 'items') {
          const idEq = state.eqs.find(([col]) => col === 'id');
          if (idEq) {
            const targetId = String(idEq[1]);
            targetedCounts[targetId] = (targetedCounts[targetId] || 0) + 1;
            return {
              data: [
                {
                  ...makeDbItem(targetId, `Targeted ${targetId}`),
                  item_checklist: [{ id: 'chk-1', label: 'Edit', done: true, sort_order: 0 }],
                  item_comments:
                    targetId === ITEM_1
                      ? [
                          {
                            id: 'c-targeted-1',
                            item_id: ITEM_1,
                            lead_id: null,
                            author_id: USER_2,
                            author_name: 'Avani',
                            body: 'Targeted @Avani comment',
                            created_at: '2026-12-11T04:00:00Z',
                            updated_at: '2026-12-11T04:00:00Z',
                            deleted_at: null,
                            deleted_by: null,
                            comment_mentions: [{ mentioned_id: USER_2 }],
                          },
                        ]
                      : [],
                },
              ],
              error: null,
            };
          }
          fullListCount += 1;
          return {
            data: [
              makeDbItem(ITEM_1, 'Initial 1'),
              makeDbItem(ITEM_2, 'Initial 2'),
              makeDbItem(ITEM_3, 'Untouched 3'),
            ],
            error: null,
          };
        }
        if (table === 'item_accountability_summary') {
          const idEq = state.eqs.find(([col]) => col === 'item_id');
          if (idEq && String(idEq[1]) === ITEM_1) {
            return { data: [{ item_id: ITEM_1, is_overdue: true, delay_event_count: 1 }], error: null };
          }
        }
        return { data: [], error: null };
      },
    });

    const { result } = renderHook(() => useContentStudio(USER_1, { enabled: true }));
    await waitFor(() => expect(result.current.isLoaded).toBe(true));
    expect(fullListCount).toBe(1);

    vi.useFakeTimers();
    const syncChannel = mockClient.channels.find((c) => c.name === `studio:sync:${USER_1}`)!;

    // Repeated events for ITEM_1 within 500ms + one event for ITEM_2 (ITEM_3 untouched)
    act(() => {
      syncChannel.emitPostgres('activity_events', 'INSERT', {
        new: { entity_type: 'item', entity_id: ITEM_1, actor_id: USER_2 },
      });
      syncChannel.emitPostgres('activity_events', 'INSERT', {
        new: { entity_type: 'item', entity_id: ITEM_1, actor_id: USER_2 },
      });
      syncChannel.emitPostgres('activity_events', 'INSERT', {
        new: { entity_type: 'item', entity_id: ITEM_2, actor_id: USER_2 },
      });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    // Zero extra full-list fetches; ITEM_1 coalesced to 1 targeted fetch, ITEM_2 fetched 1 time
    expect(fullListCount).toBe(1);
    expect(targetedCounts[ITEM_1]).toBe(1);
    expect(targetedCounts[ITEM_2]).toBe(1);

    const updated1 = result.current.items.find((i) => i.id === ITEM_1)!;
    const updated2 = result.current.items.find((i) => i.id === ITEM_2)!;
    const untouched3 = result.current.items.find((i) => i.id === ITEM_3)!;
    expect(updated1.title).toBe(`Targeted ${ITEM_1}`);
    expect(updated1.checklist[0].done).toBe(true);
    expect(updated1.isOverdue).toBe(true);
    expect(updated1.comments[0].text).toBe('Targeted @Avani comment');
    expect(updated1.comments[0].mentions[0].mentionedId).toBe(USER_2);
    expect(updated2.title).toBe(`Targeted ${ITEM_2}`);
    expect(untouched3.title).toBe('Untouched 3');
  });

  it('G6.5.4: removes deleted/RLS-hidden items on empty targeted result and falls back to full refresh on invalid ID or error', async () => {
    const ITEM_2 = '44444444-4444-4444-4444-444444444444';
    let fullListCount = 0;
    let simulateTargetedError = false;
    let simulateDeleted = false;

    mockClient = createMockSupabase({
      fromHandler: async (table, state) => {
        if (table === 'items') {
          const idEq = state.eqs.find(([col]) => col === 'id');
          if (idEq) {
            if (simulateTargetedError) {
              return { data: null, error: { message: 'Temporary failure' } };
            }
            if (simulateDeleted) {
              return { data: [], error: null };
            }
            return { data: [makeDbItem(String(idEq[1]), 'Updated')], error: null };
          }
          fullListCount += 1;
          return {
            data: [makeDbItem(ITEM_1, `Full v${fullListCount}`), makeDbItem(ITEM_2, 'Keep 2')],
            error: null,
          };
        }
        return { data: [], error: null };
      },
    });

    const { result } = renderHook(() => useContentStudio(USER_1, { enabled: true }));
    await waitFor(() => expect(result.current.isLoaded).toBe(true));
    expect(fullListCount).toBe(1);

    vi.useFakeTimers();
    const syncChannel = mockClient.channels.find((c) => c.name === `studio:sync:${USER_1}`)!;

    // 1. Deleted / RLS-hidden item -> 0 rows removes item without full fetch
    simulateDeleted = true;
    act(() => {
      syncChannel.emitPostgres('activity_events', 'INSERT', {
        new: { entity_type: 'item', entity_id: ITEM_1, actor_id: USER_2 },
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(fullListCount).toBe(1);
    expect(result.current.items.map((i) => i.id)).toEqual([ITEM_2]);

    // 2. Targeted query error -> falls back to full fetchItems()
    simulateDeleted = false;
    simulateTargetedError = true;
    act(() => {
      syncChannel.emitPostgres('activity_events', 'INSERT', {
        new: { entity_type: 'item', entity_id: ITEM_2, actor_id: USER_2 },
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(fullListCount).toBe(2);

    // 3. Invalid entity_id -> falls back to full fetchItems()
    simulateTargetedError = false;
    act(() => {
      syncChannel.emitPostgres('activity_events', 'INSERT', {
        new: { entity_type: 'item', entity_id: 'not-a-uuid', actor_id: USER_2 },
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(fullListCount).toBe(3);

    // 4. Missing (null) entity_id -> falls back to full fetchItems()
    act(() => {
      syncChannel.emitPostgres('activity_events', 'INSERT', {
        new: { entity_type: 'item', entity_id: null, actor_id: USER_2 },
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(fullListCount).toBe(4);
  });

  it('G6.5.4: prevents stale targeted responses from overwriting newer targeted or full fetches', async () => {
    let resolveSlowTargeted: ((val: any) => void) | null = null;
    let targetedCall = 0;
    let fullListCount = 0;

    mockClient = createMockSupabase({
      fromHandler: async (table, state) => {
        if (table === 'items') {
          const idEq = state.eqs.find(([col]) => col === 'id');
          if (idEq) {
            targetedCall += 1;
            if (targetedCall === 1) {
              return new Promise((resolve) => {
                resolveSlowTargeted = resolve;
              });
            }
            return { data: [makeDbItem(ITEM_1, 'Newer Targeted')], error: null };
          }
          fullListCount += 1;
          return { data: [makeDbItem(ITEM_1, `Full v${fullListCount}`)], error: null };
        }
        return { data: [], error: null };
      },
    });

    const { result } = renderHook(() => useContentStudio(USER_1, { enabled: true }));
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    vi.useFakeTimers();
    const syncChannel = mockClient.channels.find((c) => c.name === `studio:sync:${USER_1}`)!;

    // Start slow targeted fetch #1
    act(() => {
      syncChannel.emitPostgres('activity_events', 'INSERT', {
        new: { entity_type: 'item', entity_id: ITEM_1, actor_id: USER_2 },
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(resolveSlowTargeted).toBeTypeOf('function');

    // Trigger full refresh while targeted #1 is still in flight
    await act(async () => {
      await result.current.refreshItems();
    });
    expect(result.current.items[0].title).toBe('Full v2');

    // Now resolve slow targeted #1 — must be superseded by full refresh epoch
    await act(async () => {
      resolveSlowTargeted?.({ data: [makeDbItem(ITEM_1, 'Stale Targeted')], error: null });
      await Promise.resolve();
    });
    expect(result.current.items[0].title).toBe('Full v2');
  });

  it('G6.5.4: prevents older targeted response from overwriting newer targeted response for same item', async () => {
    let resolveSlowTargeted: ((val: any) => void) | null = null;
    let targetedCall = 0;

    mockClient = createMockSupabase({
      fromHandler: async (table, state) => {
        if (table === 'items') {
          const idEq = state.eqs.find(([col]) => col === 'id');
          if (idEq) {
            targetedCall += 1;
            if (targetedCall === 1) {
              return new Promise((resolve) => {
                resolveSlowTargeted = resolve;
              });
            }
            return { data: [makeDbItem(ITEM_1, 'Newer Targeted')], error: null };
          }
          return { data: [makeDbItem(ITEM_1, 'Initial')], error: null };
        }
        return { data: [], error: null };
      },
    });

    const { result } = renderHook(() => useContentStudio(USER_1, { enabled: true }));
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    vi.useFakeTimers();
    const syncChannel = mockClient.channels.find((c) => c.name === `studio:sync:${USER_1}`)!;

    // Start slow targeted #1
    act(() => {
      syncChannel.emitPostgres('activity_events', 'INSERT', {
        new: { entity_type: 'item', entity_id: ITEM_1, actor_id: USER_2 },
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(resolveSlowTargeted).toBeTypeOf('function');

    // Start fast targeted #2 for same ITEM_1
    act(() => {
      syncChannel.emitPostgres('activity_events', 'INSERT', {
        new: { entity_type: 'item', entity_id: ITEM_1, actor_id: USER_2 },
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(result.current.items[0].title).toBe('Newer Targeted');

    // Now resolve slow targeted #1 — must NOT overwrite 'Newer Targeted'
    await act(async () => {
      resolveSlowTargeted?.({ data: [makeDbItem(ITEM_1, 'Stale Targeted')], error: null });
      await Promise.resolve();
    });
    expect(result.current.items[0].title).toBe('Newer Targeted');
  });

  it('G6.5.4: cancels pending per-item timers on unmount, isolates in-flight targeted fetch on user switch, and syncs open-item comments live', async () => {
    let targetedCount = 0;
    let resolveInFlightTargeted: ((val: any) => void) | null = null;
    let commentsFetchCount = 0;

    mockClient = createMockSupabase({
      fromHandler: async (table, state) => {
        if (table === 'items') {
          const idEq = state.eqs.find(([col]) => col === 'id');
          if (idEq) {
            targetedCount += 1;
            if (targetedCount === 1) {
              return new Promise((resolve) => {
                resolveInFlightTargeted = resolve;
              });
            }
            return { data: [makeDbItem(ITEM_1, 'Targeted After Switch')], error: null };
          }
          return { data: [makeDbItem(ITEM_1, 'Initial')], error: null };
        }
        if (table === 'item_comments') {
          commentsFetchCount += 1;
          return {
            data: [
              {
                id: 'c-live-1',
                item_id: ITEM_1,
                lead_id: null,
                author_id: USER_2,
                author_name: 'Avani',
                body: 'Live comment sync',
                created_at: '2026-12-11T05:00:00Z',
                updated_at: '2026-12-11T05:00:00Z',
                deleted_at: null,
                deleted_by: null,
                comment_mentions: [],
              },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      },
    });

    const { result, rerender, unmount } = renderHook(
      ({ uid }) => useContentStudio(uid, { enabled: true, canComment: true }),
      { initialProps: { uid: USER_1 } }
    );
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    vi.useFakeTimers();
    const sync1 = mockClient.channels.find((c) => c.name === `studio:sync:${USER_1}`)!;

    // 1. Open-item live item_comments Realtime refresh (250ms debounce)
    act(() => {
      result.current.setActiveCommentItemId(ITEM_1);
      sync1.emitPostgres('item_comments', 'INSERT', { new: { item_id: ITEM_1 } });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(commentsFetchCount).toBe(1);
    expect(result.current.items[0].comments[0].text).toBe('Live comment sync');

    // 2. Start in-flight targeted fetch for USER_1, then switch to USER_2 before it resolves
    act(() => {
      sync1.emitPostgres('activity_events', 'INSERT', {
        new: { entity_type: 'item', entity_id: ITEM_1, actor_id: USER_2 },
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(resolveInFlightTargeted).toBeTypeOf('function');

    vi.useRealTimers();
    rerender({ uid: USER_2 });
    await waitFor(() =>
      expect(mockClient.channels.some((c) => c.name === `studio:sync:${USER_2}`)).toBe(true)
    );

    // Resolve old USER_1 in-flight targeted fetch — must NOT mutate USER_2's items
    await act(async () => {
      resolveInFlightTargeted?.({ data: [makeDbItem(ITEM_1, 'Old User Stale')], error: null });
      await Promise.resolve();
    });
    expect(result.current.items[0].title).toBe('Initial');

    // 3. Queue a pending per-item timer on USER_2, then unmount before 500ms -> timer cancelled
    vi.useFakeTimers();
    const sync2 = mockClient.channels.find((c) => c.name === `studio:sync:${USER_2}`)!;
    const countBeforeUnmount = targetedCount;
    act(() => {
      sync2.emitPostgres('activity_events', 'INSERT', {
        new: { entity_type: 'item', entity_id: ITEM_1, actor_id: USER_1 },
      });
    });
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(targetedCount).toBe(countBeforeUnmount);
  });

  it('falls back to BASE_ITEMS_SELECT when Phase 2-4 child relations are not yet migrated (PGRST200)', async () => {
    let selectCalls = 0;
    mockClient = createMockSupabase({
      fromHandler: async (table, state) => {
        if (table === 'items') {
          selectCalls += 1;
          if ((state.selectCols || '').includes('item_tasks')) {
            return {
              data: null,
              error: {
                code: 'PGRST200',
                message: "Could not find a relationship between 'items' and 'item_tasks' in the schema cache",
              },
            };
          }
          return {
            data: [makeDbItem(ITEM_1, 'Pre-Migration Item')],
            error: null,
          };
        }
        return { data: [], error: null };
      },
    });

    const { result } = renderHook(() => useContentStudio(USER_1, { enabled: true }));
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    expect(selectCalls).toBe(2);
    expect(result.current.dbTablesMissing).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.items).toHaveLength(1);
    expect(result.current.items[0].title).toBe('Pre-Migration Item');
  });
});
