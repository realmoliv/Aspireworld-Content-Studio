import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import {
  buildNotificationReadPatch,
  formatDemoWriteNotice,
  mapAccountabilityError,
  type NotificationRecord,
} from '@/lib/accountability';
import {
  applyMarkAllReadLocally,
  applyMarkReadLocally,
  applyRealtimeNotificationUpdate,
  createNotificationRequestSequencer,
  fetchNotificationsPage,
  fetchUnreadNotificationCount,
  filterNotifications,
  mergeNotificationsPage,
  mergeRealtimeNotificationInsert,
  NOTIFICATIONS_PAGE_SIZE,
  type NotificationCursor,
  type NotificationFilter,
} from '@/lib/notifications';

export type NotificationsStatus = 'idle' | 'loading' | 'ok' | 'schema_missing' | 'permission_denied' | 'network';

const HEADER_RECENT_LIMIT = 15;

const DEMO_NOTIFICATIONS: NotificationRecord[] = [
  {
    id: 'demo-notif-1',
    user_id: 'tm_akshay',
    change_event_id: null,
    comment_id: null,
    title: 'Item Overdue',
    message: 'Item "Diwali Offer Carousel" is past due date 2026-11-26.',
    event_type: 'task_overdue',
    entity_type: 'item',
    entity_id: 'demo-3',
    action_url: null,
    read: false,
    read_at: null,
    created_at: '2026-11-27T00:05:00Z',
  },
];

export function useNotifications(userId: string | null | undefined, enabled: boolean) {
  const [status, setStatus] = useState<NotificationsStatus>('idle');
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [recentNotifications, setRecentNotifications] = useState<NotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [filter, setFilter] = useState<NotificationFilter>('all');
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const cursorRef = useRef<NotificationCursor | null>(null);
  const filterRef = useRef<NotificationFilter>(filter);
  filterRef.current = filter;
  const sequencerRef = useRef(createNotificationRequestSequencer());

  const fetchNotifications = useCallback(
    async (requestedFilter: NotificationFilter = filterRef.current) => {
      if (!enabled) return;

      const { seq, filter: requestFilter } = sequencerRef.current.beginFetch(requestedFilter);

      if (!isSupabaseConfigured) {
        if (!sequencerRef.current.isFetchCurrent(seq)) return;
        setRecentNotifications(DEMO_NOTIFICATIONS);
        setNotifications(filterNotifications(DEMO_NOTIFICATIONS, requestFilter));
        setUnreadCount(DEMO_NOTIFICATIONS.filter((n) => !n.read).length);
        setHasMore(false);
        cursorRef.current = null;
        setStatus('ok');
        setErrorMessage(null);
        return;
      }

      if (!userId) {
        if (!sequencerRef.current.isFetchCurrent(seq)) return;
        setNotifications([]);
        setRecentNotifications([]);
        setUnreadCount(0);
        setHasMore(false);
        cursorRef.current = null;
        setStatus('idle');
        return;
      }

      setStatus('loading');
      setLoadingMore(false);

      const [pageRes, countRes] = await Promise.all([
        fetchNotificationsPage(supabase, userId, {
          limit: NOTIFICATIONS_PAGE_SIZE,
          filter: requestFilter,
        }),
        fetchUnreadNotificationCount(supabase, userId),
      ]);

      if (!sequencerRef.current.isFetchCurrent(seq)) {
        return;
      }

      if (!pageRes.ok) {
        const mappedStatus =
          pageRes.errorKind === 'schema_missing' || pageRes.errorKind === 'permission_denied'
            ? pageRes.errorKind
            : 'network';
        setStatus(mappedStatus);
        setErrorMessage(pageRes.errorMessage || 'Failed to load notifications.');
        return;
      }

      setNotifications(pageRes.rows);
      if (requestFilter === 'all') {
        setRecentNotifications(pageRes.rows.slice(0, HEADER_RECENT_LIMIT));
      }
      setHasMore(pageRes.hasMore);
      cursorRef.current = pageRes.nextCursor;
      setUnreadCount(
        countRes.ok ? countRes.count : pageRes.rows.filter((n) => !n.read).length
      );
      setStatus('ok');
      setErrorMessage(null);
    },
    [enabled, userId]
  );

  const loadMore = useCallback(async () => {
    if (!enabled || !isSupabaseConfigured || !userId || loadingMore || !hasMore || !cursorRef.current) {
      return;
    }

    const { seq, filter: requestFilter, cursor: requestCursor } =
      sequencerRef.current.beginLoadMore(filterRef.current, cursorRef.current);

    if (!requestCursor) return;

    setLoadingMore(true);
    try {
      const res = await fetchNotificationsPage(supabase, userId, {
        limit: NOTIFICATIONS_PAGE_SIZE,
        cursor: requestCursor,
        filter: requestFilter,
      });

      if (!sequencerRef.current.isLoadMoreCurrent(seq, requestFilter)) {
        return;
      }

      if (!res.ok) {
        setErrorMessage(res.errorMessage || 'Failed to load more notifications.');
        return;
      }

      setNotifications((prev) => mergeNotificationsPage(prev, res.rows, requestFilter));
      setHasMore(res.hasMore);
      cursorRef.current = res.nextCursor;
    } finally {
      if (sequencerRef.current.isLoadMoreCurrent(seq, requestFilter)) {
        setLoadingMore(false);
      }
    }
  }, [enabled, hasMore, loadingMore, userId]);

  useEffect(() => {
    if (!enabled) {
      sequencerRef.current.invalidateAll();
      setNotifications([]);
      setRecentNotifications([]);
      setUnreadCount(0);
      setHasMore(false);
      setLoadingMore(false);
      cursorRef.current = null;
      setStatus('idle');
      return;
    }
    void fetchNotifications(filter);
  }, [enabled, filter, fetchNotifications]);

  // Single deduplicated Realtime subscription for own notifications (INSERT + UPDATE + reconnect sync)
  useEffect(() => {
    if (!enabled || !isSupabaseConfigured || !userId) return;

    let sawDisconnect = false;
    const channel = supabase
      .channel(`notifications:${userId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const incoming = payload.new as NotificationRecord | undefined;
          if (!incoming || !incoming.id) return;
          let wasNewUnread = false;
          setRecentNotifications((prev) => {
            const res = mergeRealtimeNotificationInsert(prev, incoming, 'all');
            wasNewUnread = res.insertedNewUnread;
            return res.rows.slice(0, HEADER_RECENT_LIMIT);
          });
          setNotifications((prev) => {
            const res = mergeRealtimeNotificationInsert(prev, incoming, filterRef.current);
            if (!wasNewUnread) wasNewUnread = res.insertedNewUnread;
            return res.rows;
          });
          if (wasNewUnread) {
            setUnreadCount((c) => c + 1);
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const updated = payload.new as NotificationRecord | undefined;
          if (!updated || !updated.id) return;
          let delta = 0;
          setRecentNotifications((prev) => {
            const res = applyRealtimeNotificationUpdate(prev, updated, 'all');
            delta = res.unreadDelta;
            return res.rows.slice(0, HEADER_RECENT_LIMIT);
          });
          setNotifications((prev) => {
            const res = applyRealtimeNotificationUpdate(prev, updated, filterRef.current);
            if (delta === 0) delta = res.unreadDelta;
            return res.rows;
          });
          if (delta !== 0) {
            setUnreadCount((c) => Math.max(0, c + delta));
          }
        }
      )
      .subscribe((subStatus) => {
        if (subStatus === 'CHANNEL_ERROR' || subStatus === 'TIMED_OUT' || subStatus === 'CLOSED') {
          sawDisconnect = true;
        } else if (subStatus === 'SUBSCRIBED' && sawDisconnect) {
          sawDisconnect = false;
          void fetchNotifications(filterRef.current);
        }
      });

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [enabled, fetchNotifications, userId]);

  const markAsRead = useCallback(
    async (notificationId: string): Promise<{ ok: boolean; message?: string }> => {
      const patch = buildNotificationReadPatch();
      if (!isSupabaseConfigured) {
        let decremented = false;
        setRecentNotifications((prev) => {
          const res = applyMarkReadLocally(prev, notificationId, patch.read_at, 'all');
          decremented = res.decremented;
          return res.rows;
        });
        setNotifications((prev) => {
          const res = applyMarkReadLocally(prev, notificationId, patch.read_at, filterRef.current);
          if (!decremented) decremented = res.decremented;
          return res.rows;
        });
        if (decremented) setUnreadCount((c) => Math.max(0, c - 1));
        return { ok: true, message: formatDemoWriteNotice('Marked notification read.') };
      }

      if (!userId) return { ok: false, message: 'Sign in required.' };
      try {
        const { error } = await supabase
          .from('notifications')
          .update(patch)
          .eq('id', notificationId)
          .eq('user_id', userId);
        if (error) {
          return { ok: false, message: mapAccountabilityError(error).message };
        }
        let decremented = false;
        setRecentNotifications((prev) => {
          const res = applyMarkReadLocally(prev, notificationId, patch.read_at, 'all');
          decremented = res.decremented;
          return res.rows;
        });
        setNotifications((prev) => {
          const res = applyMarkReadLocally(prev, notificationId, patch.read_at, filterRef.current);
          if (!decremented) decremented = res.decremented;
          return res.rows;
        });
        if (decremented) {
          setUnreadCount((c) => Math.max(0, c - 1));
        }
        return { ok: true };
      } catch (err) {
        return { ok: false, message: mapAccountabilityError(err).message };
      }
    },
    [userId]
  );

  const markAllRead = useCallback(async (): Promise<{ ok: boolean; message?: string }> => {
    const patch = buildNotificationReadPatch();
    if (!isSupabaseConfigured) {
      setRecentNotifications((prev) => applyMarkAllReadLocally(prev, patch.read_at, 'all'));
      setNotifications((prev) => applyMarkAllReadLocally(prev, patch.read_at, filterRef.current));
      setUnreadCount(0);
      return { ok: true, message: formatDemoWriteNotice('All notifications marked read.') };
    }

    if (!userId) return { ok: false, message: 'Sign in required.' };
    try {
      const { error } = await supabase
        .from('notifications')
        .update(patch)
        .eq('user_id', userId)
        .eq('read', false);
      if (error) {
        return { ok: false, message: mapAccountabilityError(error).message };
      }
      setRecentNotifications((prev) => applyMarkAllReadLocally(prev, patch.read_at, 'all'));
      setNotifications((prev) => applyMarkAllReadLocally(prev, patch.read_at, filterRef.current));
      setUnreadCount(0);
      return { ok: true, message: 'All notifications marked read.' };
    } catch (err) {
      return { ok: false, message: mapAccountabilityError(err).message };
    }
  }, [userId]);

  return {
    status,
    notifications,
    recentNotifications,
    unreadCount,
    filter,
    setFilter,
    hasMore,
    loadingMore,
    loadMore,
    errorMessage,
    refresh: () => fetchNotifications(filterRef.current),
    markAsRead,
    markAllRead,
  };
}
