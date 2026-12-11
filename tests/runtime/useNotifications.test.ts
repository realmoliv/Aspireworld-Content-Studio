import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createMockSupabase, type MockFromHandler } from './mockSupabase';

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

import { useNotifications } from '@/hooks/useNotifications';

const USER_1 = '11111111-1111-1111-1111-111111111111';
const USER_2 = '22222222-2222-2222-2222-222222222222';

function makeRow(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    user_id: USER_1,
    change_event_id: null,
    comment_id: null,
    title: `Title ${id}`,
    message: `Message ${id}`,
    event_type: 'comment_added',
    entity_type: 'item',
    entity_id: '33333333-3333-3333-3333-333333333333',
    action_url: null,
    read: false,
    read_at: null,
    created_at: '2026-12-11T02:00:00Z',
    ...overrides,
  };
}

describe('useNotifications (mounted React 19 hook)', () => {
  beforeEach(() => {
    mockClient = createMockSupabase();
  });

  afterEach(() => {
    cleanup();
  });

  it('loads initial feed, recentNotifications, and exact unreadCount', async () => {
    const rows = [
      makeRow('n-1', { read: false, created_at: '2026-12-11T03:00:00Z' }),
      makeRow('n-2', { read: true, read_at: '2026-12-11T02:30:00Z', created_at: '2026-12-11T02:00:00Z' }),
    ];

    mockClient = createMockSupabase({
      fromHandler: async (_table, state) => {
        if (state.selectOpts && (state.selectOpts as any).head) {
          return { count: 5, error: null };
        }
        return { data: rows, error: null };
      },
    });

    const { result } = renderHook(() => useNotifications(USER_1, true));

    await waitFor(() => expect(result.current.status).toBe('ok'));
    expect(result.current.notifications.map((n) => n.id)).toEqual(['n-1', 'n-2']);
    expect(result.current.recentNotifications.map((n) => n.id)).toEqual(['n-1', 'n-2']);
    expect(result.current.unreadCount).toBe(5);
  });

  it('increments unreadCount once on Realtime INSERT and ignores duplicate INSERT', async () => {
    mockClient = createMockSupabase({
      fromHandler: async (_table, state) =>
        (state.selectOpts as any)?.head ? { count: 1, error: null } : { data: [makeRow('n-1')], error: null },
    });

    const { result } = renderHook(() => useNotifications(USER_1, true));
    await waitFor(() => expect(result.current.status).toBe('ok'));
    expect(result.current.unreadCount).toBe(1);

    const ch = mockClient.channels[0];
    const incoming = makeRow('n-2', { read: false, created_at: '2026-12-11T04:00:00Z' });

    act(() => {
      ch.emitPostgres('notifications', 'INSERT', { new: incoming });
    });
    expect(result.current.unreadCount).toBe(2);
    expect(result.current.notifications[0].id).toBe('n-2');

    // Duplicate INSERT must not increment twice
    act(() => {
      ch.emitPostgres('notifications', 'INSERT', { new: incoming });
    });
    expect(result.current.unreadCount).toBe(2);
  });

  it('handles Realtime UPDATE read/unread transitions and optimistic markAsRead without double-decrement', async () => {
    const n1 = makeRow('n-1', { read: false });
    mockClient = createMockSupabase({
      fromHandler: async (_table, state) => {
        if (state.updatePatch) return { data: null, error: null };
        if ((state.selectOpts as any)?.head) return { count: 1, error: null };
        return { data: [n1], error: null };
      },
    });

    const { result } = renderHook(() => useNotifications(USER_1, true));
    await waitFor(() => expect(result.current.status).toBe('ok'));
    expect(result.current.unreadCount).toBe(1);

    // Optimistic markAsRead decrements from 1 -> 0
    await act(async () => {
      const res = await result.current.markAsRead('n-1');
      expect(res.ok).toBe(true);
    });
    expect(result.current.unreadCount).toBe(0);

    // Subsequent Realtime UPDATE for the same notification must NOT double-decrement
    const ch = mockClient.channels[0];
    act(() => {
      ch.emitPostgres('notifications', 'UPDATE', {
        new: { ...n1, read: true, read_at: '2026-12-11T05:00:00Z' },
      });
    });
    expect(result.current.unreadCount).toBe(0);

    // Read -> Unread UPDATE increments 0 -> 1
    act(() => {
      ch.emitPostgres('notifications', 'UPDATE', {
        new: { ...n1, read: false, read_at: null },
      });
    });
    expect(result.current.unreadCount).toBe(1);
  });

  it('handles markAllRead and keeps recentNotifications independent when switching to Unread filter', async () => {
    const n1 = makeRow('n-1', { read: false, created_at: '2026-12-11T03:00:00Z' });
    const n2 = makeRow('n-2', { read: true, created_at: '2026-12-11T02:00:00Z' });

    mockClient = createMockSupabase({
      fromHandler: async (_table, state) => {
        if (state.updatePatch) return { data: null, error: null };
        if ((state.selectOpts as any)?.head) return { count: 1, error: null };
        const isUnreadOnly = state.eqs.some(([col, val]) => col === 'read' && val === false);
        return { data: isUnreadOnly ? [n1] : [n1, n2], error: null };
      },
    });

    const { result } = renderHook(() => useNotifications(USER_1, true));
    await waitFor(() => expect(result.current.status).toBe('ok'));
    expect(result.current.recentNotifications.map((r) => r.id)).toEqual(['n-1', 'n-2']);

    act(() => {
      result.current.setFilter('unread');
    });
    await waitFor(() => expect(result.current.notifications.map((r) => r.id)).toEqual(['n-1']));
    // Header recentNotifications retains n-1 and n-2
    expect(result.current.recentNotifications.map((r) => r.id)).toEqual(['n-1', 'n-2']);

    await act(async () => {
      const res = await result.current.markAllRead();
      expect(res.ok).toBe(true);
    });
    expect(result.current.unreadCount).toBe(0);
    expect(result.current.notifications).toEqual([]);
    expect(result.current.recentNotifications.every((r) => r.read)).toBe(true);
  });

  it('discards stale fetch responses when filter switches and cleans up obsolete channel on unmount/user switch', async () => {
    let resolveFirstAll!: (val: any) => void;
    let firstAllBlocked = true;

    const fromHandler: MockFromHandler = async (_table, state) => {
      if ((state.selectOpts as any)?.head) return { count: 1, error: null };
      const isUnread = state.eqs.some(([col, val]) => col === 'read' && val === false);
      if (!isUnread && firstAllBlocked) {
        firstAllBlocked = false;
        return new Promise((resolve) => {
          resolveFirstAll = resolve;
        });
      }
      return {
        data: [makeRow(isUnread ? 'fresh-unread' : 'fresh-all')],
        error: null,
      };
    };

    mockClient = createMockSupabase({ fromHandler });
    const { result, rerender, unmount } = renderHook(
      ({ uid }) => useNotifications(uid, true),
      { initialProps: { uid: USER_1 } }
    );

    // Switch filter to unread while initial All request is still pending
    act(() => {
      result.current.setFilter('unread');
    });
    await waitFor(() =>
      expect(result.current.notifications.map((n) => n.id)).toEqual(['fresh-unread'])
    );

    // Resolve the stale All response — must NOT overwrite unread list
    await act(async () => {
      resolveFirstAll({ data: [makeRow('stale-all')], error: null });
      await Promise.resolve();
    });
    expect(result.current.notifications.map((n) => n.id)).toEqual(['fresh-unread']);

    const firstChannel = mockClient.channels[0];
    rerender({ uid: USER_2 });
    expect(firstChannel.removed).toBe(true);
    unmount();
    expect(mockClient.channels[1].removed).toBe(true);
  });

  it('guards in-flight markAsRead and markAllRead across user switches without mutating new user state', async () => {
    let resolveMarkRead!: (val: any) => void;
    let resolveMarkAll!: (val: any) => void;

    const user1Row = makeRow('u1-n1', { user_id: USER_1, read: false });
    const user2Row = makeRow('u2-n1', { user_id: USER_2, read: false });

    mockClient = createMockSupabase({
      fromHandler: async (_table, state) => {
        if (state.updatePatch) {
          const isMarkAll = state.eqs.some(([col, val]) => col === 'read' && val === false);
          return new Promise((resolve) => {
            if (isMarkAll) resolveMarkAll = resolve;
            else resolveMarkRead = resolve;
          });
        }
        const targetUid = state.eqs.find(([col]) => col === 'user_id')?.[1];
        if ((state.selectOpts as any)?.head) {
          return { count: 1, error: null };
        }
        return {
          data: [targetUid === USER_2 ? user2Row : user1Row],
          error: null,
        };
      },
    });

    const { result, rerender } = renderHook(
      ({ uid }) => useNotifications(uid, true),
      { initialProps: { uid: USER_1 } }
    );

    await waitFor(() => expect(result.current.notifications[0]?.id).toBe('u1-n1'));
    expect(result.current.unreadCount).toBe(1);

    // 1. User 1 starts markAsRead, switches to User 2 before it resolves
    let markReadPromise: Promise<{ ok: boolean; message?: string }>;
    act(() => {
      markReadPromise = result.current.markAsRead('u1-n1');
    });
    await waitFor(() => expect(resolveMarkRead).toBeTypeOf('function'));

    rerender({ uid: USER_2 });
    await waitFor(() => expect(result.current.notifications[0]?.id).toBe('u2-n1'));
    expect(result.current.unreadCount).toBe(1);

    // Resolve User 1's markAsRead — must NOT decrement or mutate User 2's state
    await act(async () => {
      resolveMarkRead({ data: null, error: null });
      const res = await markReadPromise!;
      expect(res.ok).toBe(false);
    });
    expect(result.current.notifications[0]?.id).toBe('u2-n1');
    expect(result.current.notifications[0]?.read).toBe(false);
    expect(result.current.unreadCount).toBe(1);

    // 2. User 2 starts markAllRead, switches back to User 1 before it resolves
    let markAllPromise: Promise<{ ok: boolean; message?: string }>;
    act(() => {
      markAllPromise = result.current.markAllRead();
    });
    await waitFor(() => expect(resolveMarkAll).toBeTypeOf('function'));

    rerender({ uid: USER_1 });
    await waitFor(() => expect(result.current.notifications[0]?.id).toBe('u1-n1'));
    expect(result.current.unreadCount).toBe(1);

    // Resolve User 2's markAllRead — must NOT clear User 1's unreadCount or notifications
    await act(async () => {
      resolveMarkAll({ data: null, error: null });
      const res = await markAllPromise!;
      expect(res.ok).toBe(false);
    });
    expect(result.current.notifications[0]?.id).toBe('u1-n1');
    expect(result.current.notifications[0]?.read).toBe(false);
    expect(result.current.unreadCount).toBe(1);
  });
});
