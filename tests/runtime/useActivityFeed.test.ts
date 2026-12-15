import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import React from 'react';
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

import { DEMO_ACTIVITY_EVENTS, useActivityFeed } from '@/hooks/useActivityFeed';
import { EVENT_TYPE_OPTIONS, MyWorkView } from '@/views/MyWorkView';

const USER_1 = '11111111-1111-1111-1111-111111111111';
const USER_2 = '22222222-2222-2222-2222-222222222222';

function makeEvent(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    event_type: 'status_changed',
    entity_type: 'item',
    entity_id: '33333333-3333-3333-3333-333333333333',
    actor_id: USER_2,
    actor_name: 'Avani',
    summary: `Summary ${id}`,
    metadata: {},
    dedup_key: `key-${id}`,
    created_at: '2026-12-11T02:00:00Z',
    ...overrides,
  };
}

describe('useActivityFeed (mounted React 19 hook)', () => {
  beforeEach(() => {
    mockClient = createMockSupabase();
  });

  afterEach(() => {
    cleanup();
  });

  it('loads initial page, supports loadMore pagination, and enforces reviewer entity_type filtering', async () => {
    const page1 = Array.from({ length: 21 }, (_, i) =>
      makeEvent(`p1-${i}`, {
        created_at: `2026-12-11T02:${String(20 - (i % 20)).padStart(2, '0')}:00Z`,
      })
    );
    const page2 = [makeEvent('p2-0', { created_at: '2026-12-11T01:00:00Z' })];
    let seenInFilter: unknown[] = [];

    mockClient = createMockSupabase({
      fromHandler: async (_table, state) => {
        if (state.ins.length > 0) seenInFilter = state.ins[0][1];
        if (state.ors.length > 0) return { data: page2, error: null };
        return { data: page1, error: null };
      },
    });

    const { result } = renderHook(() => useActivityFeed(USER_1, true, true));

    await waitFor(() => expect(result.current.status).toBe('ok'));
    expect((seenInFilter as string[]).slice().sort()).toEqual(['asset', 'comment', 'item']);
    expect(result.current.events.length).toBe(20);
    expect(result.current.hasMore).toBe(true);

    await act(async () => {
      await result.current.loadMore();
    });
    expect(result.current.events.length).toBe(21);
    expect(result.current.hasMore).toBe(false);
    expect(result.current.events[20].id).toBe('p2-0');
  });

  it('prepends Realtime INSERT (blocking reviewer lead events) and recovers once after disconnect without duplicates', async () => {
    let fetchCount = 0;
    const initial = [makeEvent('e-1', { created_at: '2026-12-11T02:00:00Z' })];
    const recoveredHead = [
      makeEvent('e-missed', { created_at: '2026-12-11T04:00:00Z' }),
      makeEvent('e-1', { created_at: '2026-12-11T02:00:00Z' }),
    ];

    mockClient = createMockSupabase({
      fromHandler: async () => {
        fetchCount += 1;
        return { data: fetchCount === 1 ? initial : recoveredHead, error: null };
      },
    });

    const { result } = renderHook(() => useActivityFeed(USER_1, true, true));
    await waitFor(() => expect(result.current.status).toBe('ok'));
    expect(fetchCount).toBe(1);

    const ch = mockClient.channels[0];

    // Initial SUBSCRIBED must NOT trigger a redundant recovery fetch
    await act(async () => {
      await ch.emitStatus('SUBSCRIBED');
    });
    expect(fetchCount).toBe(1);

    // Reviewer must NOT receive lead Realtime INSERT
    act(() => {
      ch.emitPostgres('activity_events', 'INSERT', {
        new: makeEvent('e-lead', { entity_type: 'lead', created_at: '2026-12-11T03:00:00Z' }),
      });
    });
    expect(result.current.events.map((e) => e.id)).toEqual(['e-1']);

    // Disconnect -> SUBSCRIBED triggers one recovery merge without duplicating e-1
    await act(async () => {
      await ch.emitStatus('TIMED_OUT');
      await ch.emitStatus('CHANNEL_ERROR');
      await ch.emitStatus('SUBSCRIBED');
    });
    await waitFor(() =>
      expect(result.current.events.map((e) => e.id)).toEqual(['e-missed', 'e-1'])
    );
    expect(fetchCount).toBe(2);
  });

  it('cleans up channel on unmount and prevents old viewer callbacks from refreshing new viewer', async () => {
    let fetchCount = 0;
    mockClient = createMockSupabase({
      fromHandler: async () => {
        fetchCount += 1;
        return { data: [makeEvent(`e-${fetchCount}`)], error: null };
      },
    });

    const { rerender, unmount } = renderHook(
      ({ uid }) => useActivityFeed(uid, false, true),
      { initialProps: { uid: USER_1 } }
    );

    await waitFor(() => expect(fetchCount).toBe(1));
    const oldChannel = mockClient.channels[0];

    rerender({ uid: USER_2 });
    await waitFor(() => expect(fetchCount).toBe(2));
    expect(oldChannel.removed).toBe(true);

    // Old channel disconnect/reconnect must NOT trigger recovery for USER_2
    await act(async () => {
      await oldChannel.emitStatus('CHANNEL_ERROR');
      await oldChannel.emitStatus('SUBSCRIBED');
    });
    expect(fetchCount).toBe(2);

    unmount();
    expect(mockClient.channels[1].removed).toBe(true);
  });

  it('G6.6.3-R: aligns demo/UI event types, preserves empty state on filtered-out Realtime INSERT, and resets filters on viewerId switch', async () => {
    expect(DEMO_ACTIVITY_EVENTS.some((e) => e.event_type === 'status_changed')).toBe(true);
    expect(DEMO_ACTIVITY_EVENTS.some((e) => e.event_type === 'item_status_changed')).toBe(false);
    expect(EVENT_TYPE_OPTIONS.map(([val]) => val)).toContain('status_changed');
    expect(EVENT_TYPE_OPTIONS.map(([val]) => val)).toContain('assignee_changed');
    expect(EVENT_TYPE_OPTIONS.map(([val]) => val)).toContain('task_overdue');

    mockClient = createMockSupabase({
      fromHandler: async () => ({ data: [], error: null }),
    });

    const { result, rerender } = renderHook(
      ({ uid }) => useActivityFeed(uid, false, true),
      { initialProps: { uid: USER_1 } }
    );

    await waitFor(() => expect(result.current.status).toBe('empty'));

    act(() => {
      result.current.setFilters({
        actorId: USER_2,
        eventType: 'status_changed',
        entityType: 'score',
      });
    });

    await waitFor(() => expect(result.current.status).toBe('empty'));
    const ch = mockClient.channels[mockClient.channels.length - 1];

    // Filtered-out Realtime INSERT (wrong event_type) must preserve status === 'empty'
    act(() => {
      ch.emitPostgres('activity_events', 'INSERT', {
        new: makeEvent('e-ignored', { event_type: 'comment_added', entity_type: 'comment' }),
      });
    });
    expect(result.current.events).toEqual([]);
    expect(result.current.status).toBe('empty');

    // Matching Realtime INSERT updates feed and sets status === 'ok'
    act(() => {
      ch.emitPostgres('activity_events', 'INSERT', {
        new: makeEvent('e-match', {
          actor_id: USER_2,
          event_type: 'status_changed',
          entity_type: 'score',
        }),
      });
    });
    expect(result.current.events.map((e) => e.id)).toEqual(['e-match']);
    expect(result.current.status).toBe('ok');

    // Switching viewerId resets all activity filters to ALL
    rerender({ uid: USER_2 });
    await waitFor(() =>
      expect(result.current.filters).toEqual({
        actorId: 'ALL',
        eventType: 'ALL',
        entityType: 'ALL',
      })
    );
  });

  it('G6.6.3-R: MyWorkView resets teammate selection on user switch and hides score entity option from reviewers', () => {
    const teamMembers = [
      { id: USER_1, full_name: 'Akshay', role: 'admin' as const, avatar_initials: 'AK', is_active: true },
      { id: USER_2, full_name: 'Avani', role: 'editor' as const, avatar_initials: 'AV', is_active: true },
    ];
    const mockFeed = {
      events: [],
      status: 'empty' as const,
      errorMessage: null,
      hasMore: false,
      isLoadingMore: false,
      filters: { actorId: 'ALL', eventType: 'ALL', entityType: 'ALL' },
      setFilters: vi.fn(),
      refresh: vi.fn(async () => {}),
      loadMore: vi.fn(async () => {}),
    };

    const { rerender } = render(
      React.createElement(MyWorkView, {
        items: [],
        teamMembers,
        currentUserId: USER_1,
        canApprove: true,
        isAdmin: true,
        isReviewer: false,
        activityFeed: mockFeed,
        onOpenItem: vi.fn(),
      })
    );

    const entitySelect = screen.getByLabelText('Filter by entity type') as HTMLSelectElement;
    expect(Array.from(entitySelect.options).map((o) => o.value)).toContain('score');

    const teammateSelect = screen.getByLabelText('Select teammate') as HTMLSelectElement;
    fireEvent.change(teammateSelect, { target: { value: USER_1 } });
    expect(teammateSelect.value).toBe(USER_1);

    // Switch to USER_2 -> teammate selection resets and resolves default (USER_1, non-self)
    rerender(
      React.createElement(MyWorkView, {
        items: [],
        teamMembers,
        currentUserId: USER_2,
        canApprove: false,
        isAdmin: false,
        isReviewer: true,
        activityFeed: mockFeed,
        onOpenItem: vi.fn(),
      })
    );
    expect(teammateSelect.value).toBe(USER_1);

    // Reviewer entity options must NOT include score or lead
    const reviewerEntityValues = Array.from(
      (screen.getByLabelText('Filter by entity type') as HTMLSelectElement).options
    ).map((o) => o.value);
    expect(reviewerEntityValues).not.toContain('score');
    expect(reviewerEntityValues).not.toContain('lead');
  });
});
