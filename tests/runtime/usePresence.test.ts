import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createMockSupabase } from './mockSupabase';
import { PRESENCE_IDLE_TIMEOUT_MS } from '@/lib/presence';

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

import { usePresence } from '@/hooks/usePresence';

const AKSHAY_ID = '11111111-1111-1111-1111-111111111111';
const AVANI_ID = '22222222-2222-2222-2222-222222222222';
const TEAM = [
  { id: AKSHAY_ID, full_name: 'Akshay Kumar', role: 'admin', avatar_initials: 'AK', is_active: true },
  { id: AVANI_ID, full_name: 'Avani Chauhan', role: 'editor', avatar_initials: 'AC', is_active: true },
];

describe('usePresence (mounted React 19 hook)', () => {
  beforeEach(() => {
    mockClient = createMockSupabase();
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    cleanup();
  });

  it('subscribes, tracks initial payload, normalizes online/away state, and maps connection statuses', async () => {
    const { result } = renderHook(() =>
      usePresence({
        userId: AKSHAY_ID,
        enabled: true,
        pathname: '/calendar',
        teamMembers: TEAM,
      })
    );

    const ch = mockClient.channels[0];
    expect(ch.name).toBe('studio:presence');
    expect(result.current.connectionState).toBe('connecting');

    await act(async () => {
      await ch.emitStatus('SUBSCRIBED');
    });
    expect(result.current.connectionState).toBe('connected');
    expect(ch.trackedPayloads.length).toBeGreaterThanOrEqual(1);

    act(() => {
      ch.emitPresence('sync', {
        [AKSHAY_ID]: [{ userId: AKSHAY_ID, status: 'online', workspace: 'calendar', updatedAt: '2026-12-11T01:00:00Z' }],
        [AVANI_ID]: [{ userId: AVANI_ID, status: 'away', workspace: 'board', updatedAt: '2026-12-11T01:00:00Z' }],
      });
    });
    expect(result.current.teammates.map((t) => [t.userId, t.status])).toEqual([
      [AKSHAY_ID, 'online'],
      [AVANI_ID, 'away'],
    ]);

    await act(async () => {
      await ch.emitStatus('CHANNEL_ERROR');
    });
    expect(result.current.connectionState).toBe('reconnecting');

    await act(async () => {
      await ch.emitStatus('CLOSED');
    });
    expect(result.current.connectionState).toBe('disconnected');
  });

  it('transitions to away on visibilitychange and after 180s idle timeout', async () => {
    vi.useFakeTimers();

    const { result } = renderHook(() =>
      usePresence({
        userId: AKSHAY_ID,
        enabled: true,
        pathname: '/board',
        teamMembers: TEAM,
      })
    );

    const ch = mockClient.channels[0];
    await act(async () => {
      await ch.emitStatus('SUBSCRIBED');
    });
    expect(result.current.localStatus).toBe('online');

    // Visibility hidden -> away immediately
    act(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current.localStatus).toBe('away');

    // Visibility visible -> online immediately
    act(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current.localStatus).toBe('online');

    // 180s idle timeout -> away
    act(() => {
      vi.advanceTimersByTime(PRESENCE_IDLE_TIMEOUT_MS);
    });
    expect(result.current.localStatus).toBe('away');

    // User pointerdown resets idle -> online
    act(() => {
      window.dispatchEvent(new Event('pointerdown'));
    });
    expect(result.current.localStatus).toBe('online');
  });

  it('calls untrack() and removeChannel() on cleanup and isolates old channel callbacks on user switch', async () => {
    const { result, rerender, unmount } = renderHook(
      ({ uid }) =>
        usePresence({
          userId: uid,
          enabled: true,
          pathname: '/calendar',
          teamMembers: TEAM,
        }),
      { initialProps: { uid: AKSHAY_ID } }
    );

    const oldCh = mockClient.channels[0];
    await act(async () => {
      await oldCh.emitStatus('SUBSCRIBED');
    });

    rerender({ uid: AVANI_ID });
    expect(oldCh.untrackCalls).toBe(1);
    expect(oldCh.removed).toBe(true);

    const newCh = mockClient.channels[1];
    await act(async () => {
      await newCh.emitStatus('SUBSCRIBED');
    });
    expect(result.current.connectionState).toBe('connected');

    // Old channel presence event must not overwrite new viewer state
    act(() => {
      oldCh.emitPresence('sync', {
        [AKSHAY_ID]: [{ userId: AKSHAY_ID, status: 'online', workspace: 'calendar' }],
      });
    });
    expect(result.current.teammates).toEqual([]);

    unmount();
    expect(newCh.untrackCalls).toBe(1);
    expect(newCh.removed).toBe(true);
  });
});
