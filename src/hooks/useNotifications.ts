import { useCallback, useEffect, useState } from 'react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import {
  buildNotificationReadPatch,
  formatDemoWriteNotice,
  mapAccountabilityError,
  type NotificationRecord,
} from '@/lib/accountability';

export type NotificationsStatus = 'idle' | 'loading' | 'ok' | 'schema_missing' | 'permission_denied' | 'network';

const DEMO_NOTIFICATIONS: NotificationRecord[] = [
  {
    id: 'demo-notif-1',
    user_id: 'tm_akshay',
    change_event_id: null,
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
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fetchNotifications = useCallback(async () => {
    if (!enabled) return;

    if (!isSupabaseConfigured) {
      setNotifications(DEMO_NOTIFICATIONS);
      setStatus('ok');
      setErrorMessage(null);
      return;
    }

    if (!userId) {
      setNotifications([]);
      setStatus('idle');
      return;
    }

    setStatus('loading');
    try {
      const { data, error } = await supabase
        .from('notifications')
        .select('id, user_id, change_event_id, title, message, event_type, entity_type, entity_id, action_url, read, read_at, created_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(30);

      if (error) {
        const mapped = mapAccountabilityError(error);
        const mappedStatus =
          mapped.kind === 'schema_missing' || mapped.kind === 'permission_denied'
            ? mapped.kind
            : 'network';
        setStatus(mappedStatus);
        setErrorMessage(mapped.message);
        return;
      }

      setNotifications((data as NotificationRecord[]) || []);
      setStatus('ok');
      setErrorMessage(null);
    } catch (err) {
      const mapped = mapAccountabilityError(err);
      setStatus(
        mapped.kind === 'schema_missing' || mapped.kind === 'permission_denied' ? mapped.kind : 'network'
      );
      setErrorMessage(mapped.message);
    }
  }, [enabled, userId]);

  useEffect(() => {
    if (!enabled) {
      setNotifications([]);
      setStatus('idle');
      return;
    }
    fetchNotifications();
  }, [enabled, fetchNotifications]);

  // Single deduplicated Realtime subscription for own notifications
  useEffect(() => {
    if (!enabled || !isSupabaseConfigured || !userId) return;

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
          setNotifications((prev) => {
            if (prev.some((n) => n.id === incoming.id)) return prev;
            return [incoming, ...prev].slice(0, 30);
          });
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [enabled, userId]);

  const markAsRead = useCallback(
    async (notificationId: string): Promise<{ ok: boolean; message?: string }> => {
      const patch = buildNotificationReadPatch();
      if (!isSupabaseConfigured) {
        setNotifications((prev) =>
          prev.map((n) => (n.id === notificationId ? { ...n, read: true, read_at: patch.read_at } : n))
        );
        return { ok: true, message: formatDemoWriteNotice('Marked notification read.') };
      }

      if (!userId) return { ok: false };
      try {
        const { error } = await supabase
          .from('notifications')
          .update(patch)
          .eq('id', notificationId)
          .eq('user_id', userId);
        if (error) {
          return { ok: false, message: mapAccountabilityError(error).message };
        }
        setNotifications((prev) =>
          prev.map((n) => (n.id === notificationId ? { ...n, read: true, read_at: patch.read_at } : n))
        );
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
      setNotifications((prev) => prev.map((n) => ({ ...n, read: true, read_at: patch.read_at })));
      return { ok: true, message: formatDemoWriteNotice('All notifications marked read.') };
    }

    if (!userId) return { ok: false };
    try {
      const { error } = await supabase
        .from('notifications')
        .update(patch)
        .eq('user_id', userId)
        .eq('read', false);
      if (error) {
        return { ok: false, message: mapAccountabilityError(error).message };
      }
      setNotifications((prev) => prev.map((n) => ({ ...n, read: true, read_at: patch.read_at })));
      return { ok: true };
    } catch (err) {
      return { ok: false, message: mapAccountabilityError(err).message };
    }
  }, [userId]);

  const unreadCount = notifications.filter((n) => !n.read).length;

  return {
    status,
    notifications,
    unreadCount,
    errorMessage,
    refresh: fetchNotifications,
    markAsRead,
    markAllRead,
  };
}
