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

import { useChangeTracking } from '@/hooks/useChangeTracking';

const AKSHAY_ID = '11111111-1111-1111-1111-111111111111';
const AVANI_ID = '22222222-2222-2222-2222-222222222222';
const ITEM_1 = '33333333-3333-3333-3333-333333333333';
const EV_1 = '44444444-4444-4444-4444-444444444444';
const EV_2 = '55555555-5555-5555-5555-555555555555';

function makeChangeEvent(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    entity_type: 'item',
    entity_id: ITEM_1,
    change_type: 'item_date_changed',
    field_name: 'post_date',
    old_value: '2026-12-10',
    new_value: '2026-12-12',
    actor_id: AKSHAY_ID,
    actor_name: 'Akshay Kumar',
    affected_user_ids: [AKSHAY_ID, AVANI_ID],
    summary: `Change ${id}`,
    metadata: {},
    dedup_key: `ce:${id}`,
    created_at: '2026-12-11T04:00:00Z',
    ...overrides,
  };
}

describe('useChangeTracking (mounted React 19 hook)', () => {
  beforeEach(() => {
    mockClient = createMockSupabase();
  });

  afterEach(() => {
    cleanup();
  });

  it('loads unacknowledged changes and item history, and acknowledges per-user', async () => {
    const ev1 = makeChangeEvent(EV_1);
    mockClient = createMockSupabase({
      fromHandler: async (table, state) => {
        if (table === 'change_events') {
          return { data: [ev1], error: null };
        }
        if (table === 'change_acknowledgements') {
          if (state.insertPayload) {
            return {
              data: {
                id: 'ack-new',
                change_event_id: EV_1,
                user_id: AVANI_ID,
                acknowledged_at: '2026-12-11T05:00:00Z',
              },
              error: null,
            };
          }
          return { data: [], error: null };
        }
        return { data: [], error: null };
      },
    });

    const { result } = renderHook(() =>
      useChangeTracking({
        userId: AVANI_ID,
        enabled: true,
        canAccessLeads: false,
        activeItemId: ITEM_1,
      })
    );

    await waitFor(() => expect(result.current.unacknowledgedEvents.length).toBe(1));
    expect(result.current.itemEvents.map((e) => e.id)).toEqual([EV_1]);

    await act(async () => {
      const res = await result.current.acknowledge(EV_1);
      expect(res.ok).toBe(true);
    });
    expect(result.current.unacknowledgedEvents).toEqual([]);
    expect(result.current.acknowledgements.length).toBe(1);
  });

  it('receives live Realtime change_events and change_acknowledgements, enforces reviewer lead block, and recovers on reconnect', async () => {
    let fetchCount = 0;
    mockClient = createMockSupabase({
      fromHandler: async (table) => {
        if (table === 'change_events') {
          fetchCount += 1;
          return { data: [makeChangeEvent(EV_1)], error: null };
        }
        return { data: [], error: null };
      },
    });

    const { result, unmount } = renderHook(() =>
      useChangeTracking({
        userId: AVANI_ID,
        enabled: true,
        canAccessLeads: false,
        activeItemId: ITEM_1,
      })
    );

    await waitFor(() => expect(result.current.unacknowledgedEvents.length).toBe(1));
    const ch = mockClient.channels.find((c) => c.name === `change_tracking:${AVANI_ID}`)!;

    // Lead change event must be ignored when canAccessLeads is false
    act(() => {
      ch.emitPostgres('change_events', 'INSERT', {
        new: makeChangeEvent('lead-ev', { entity_type: 'lead' }),
      });
    });
    expect(result.current.unacknowledgedEvents.map((e) => e.id)).toEqual([EV_1]);

    // Item change event appears live
    act(() => {
      ch.emitPostgres('change_events', 'INSERT', {
        new: makeChangeEvent(EV_2, { created_at: '2026-12-11T05:00:00Z' }),
      });
    });
    expect(result.current.unacknowledgedEvents.map((e) => e.id)).toEqual([EV_2, EV_1]);
    expect(result.current.itemEvents.map((e) => e.id)).toEqual([EV_2, EV_1]);

    // Another user's acknowledgement does NOT clear Avani's unacknowledged list
    act(() => {
      ch.emitPostgres('change_acknowledgements', 'INSERT', {
        new: {
          id: 'ack-other',
          change_event_id: EV_2,
          user_id: AKSHAY_ID,
          acknowledged_at: '2026-12-11T05:05:00Z',
        },
      });
    });
    expect(result.current.unacknowledgedEvents.map((e) => e.id)).toEqual([EV_2, EV_1]);

    // Avani's own acknowledgement clears EV_2 from unacknowledged list
    act(() => {
      ch.emitPostgres('change_acknowledgements', 'INSERT', {
        new: {
          id: 'ack-avani',
          change_event_id: EV_2,
          user_id: AVANI_ID,
          acknowledged_at: '2026-12-11T05:06:00Z',
        },
      });
    });
    expect(result.current.unacknowledgedEvents.map((e) => e.id)).toEqual([EV_1]);

    // Disconnect -> SUBSCRIBED triggers reconnect recovery
    const countBeforeReconnect = fetchCount;
    await act(async () => {
      await ch.emitStatus('CHANNEL_ERROR');
      await ch.emitStatus('SUBSCRIBED');
    });
    await waitFor(() => expect(fetchCount).toBeGreaterThan(countBeforeReconnect));

    unmount();
    expect(ch.removed).toBe(true);
  });

  it('handles user switching, active item switching with stale response rejection, and query/ack errors', async () => {
    const ITEM_2 = '66666666-6666-6666-6666-666666666666';
    let resolveSlowItem1: ((val: any) => void) | null = null;
    let resolveInFlightAck: ((val: any) => void) | null = null;
    let failItemQuery = false;
    let failAck = false;

    mockClient = createMockSupabase({
      fromHandler: async (table, state) => {
        if (table === 'change_events') {
          const isItemQuery = state.eqs.some(([col, val]) => col === 'entity_id' && val === ITEM_1);
          if (isItemQuery) {
            if (failItemQuery) return { data: null, error: { message: 'Item history query failed' } };
            return new Promise((resolve) => {
              resolveSlowItem1 = resolve;
            });
          }
          const isItem2Query = state.eqs.some(([col, val]) => col === 'entity_id' && val === ITEM_2);
          if (isItem2Query) {
            return { data: [makeChangeEvent(EV_2, { entity_id: ITEM_2 })], error: null };
          }
          // Unacknowledged query per user
          const isAkshay = state.containsList.some(
            ([col, vals]) => col === 'affected_user_ids' && vals[0] === AKSHAY_ID
          );
          return {
            data: isAkshay ? [] : [makeChangeEvent(EV_1)],
            error: null,
          };
        }
        if (table === 'change_acknowledgements') {
          if (state.insertPayload) {
            if (failAck) {
              return { data: null, error: { code: '42501', message: 'Permission denied' } };
            }
            return new Promise((resolve) => {
              resolveInFlightAck = resolve;
            });
          }
          return { data: [], error: null };
        }
        return { data: [], error: null };
      },
    });

    const { result, rerender } = renderHook(
      ({ uid, itemId }: { uid: string; itemId: string | null }) =>
        useChangeTracking({
          userId: uid,
          enabled: true,
          canAccessLeads: false,
          activeItemId: itemId,
        }),
      { initialProps: { uid: AVANI_ID, itemId: ITEM_1 as string | null } }
    );

    await waitFor(() => expect(result.current.unacknowledgedEvents.length).toBe(1));
    await waitFor(() => expect(resolveSlowItem1).toBeTypeOf('function'));

    // 1. Switch active item from ITEM_1 -> ITEM_2 before ITEM_1 resolves
    rerender({ uid: AVANI_ID, itemId: ITEM_2 });
    await waitFor(() => expect(result.current.itemEvents.map((e) => e.id)).toEqual([EV_2]));

    // Resolve stale ITEM_1 response — must NOT overwrite ITEM_2 history
    await act(async () => {
      resolveSlowItem1?.({ data: [makeChangeEvent(EV_1)], error: null });
      await Promise.resolve();
    });
    expect(result.current.itemEvents.map((e) => e.id)).toEqual([EV_2]);

    // 2. Start in-flight acknowledge for AVANI, then switch user to AKSHAY before it resolves
    let ackPromise: Promise<any>;
    act(() => {
      ackPromise = result.current.acknowledge(EV_1);
    });
    expect(result.current.acknowledgingId).toBe(EV_1);
    await waitFor(() => expect(resolveInFlightAck).toBeTypeOf('function'));

    rerender({ uid: AKSHAY_ID, itemId: null });
    await waitFor(() => expect(result.current.unacknowledgedEvents).toEqual([]));
    expect(result.current.itemEvents).toEqual([]);
    expect(result.current.acknowledgingId).toBeNull();

    // Resolve AVANI's old acknowledge — must NOT pollute AKSHAY's acknowledgements, error, or loading state
    await act(async () => {
      resolveInFlightAck?.({
        data: {
          id: 'ack-old-user',
          change_event_id: EV_1,
          user_id: AVANI_ID,
          acknowledged_at: '2026-12-11T05:10:00Z',
        },
        error: null,
      });
      await ackPromise!;
    });
    expect(result.current.acknowledgements).toEqual([]);
    expect(result.current.error).toBeNull();
    expect(result.current.acknowledgingId).toBeNull();

    // Subsequent acknowledgement initiated by AKSHAY works cleanly
    resolveInFlightAck = null;
    let akshayAckPromise: Promise<any>;
    act(() => {
      akshayAckPromise = result.current.acknowledge(EV_2);
    });
    expect(result.current.acknowledgingId).toBe(EV_2);
    await waitFor(() => expect(resolveInFlightAck).toBeTypeOf('function'));

    await act(async () => {
      resolveInFlightAck?.({
        data: {
          id: 'ack-akshay',
          change_event_id: EV_2,
          user_id: AKSHAY_ID,
          acknowledged_at: '2026-12-11T05:12:00Z',
        },
        error: null,
      });
      const akshayRes = await akshayAckPromise!;
      expect(akshayRes.ok).toBe(true);
    });
    expect(result.current.acknowledgingId).toBeNull();
    expect(result.current.error).toBeNull();
    expect(result.current.acknowledgements.map((a) => a.id)).toEqual(['ack-akshay']);

    // 3. Query error surfaces in hook.error and non-23505 ack error returns { ok: false }
    failItemQuery = true;
    rerender({ uid: AKSHAY_ID, itemId: ITEM_1 });
    await waitFor(() => expect(result.current.error).toBe('Item history query failed'));

    failAck = true;
    await act(async () => {
      const errRes = await result.current.acknowledge(EV_1);
      expect(errRes.ok).toBe(false);
    });
  });
});
