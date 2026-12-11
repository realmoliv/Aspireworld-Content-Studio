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
});
