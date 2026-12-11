import { useCallback, useEffect, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import {
  acknowledgeChangeEvent,
  fetchItemChangeHistory,
  fetchUnacknowledgedChangesForUser,
  isChangeEventUnacknowledgedForUser,
  mergeChangeAcknowledgements,
  mergeChangeEvents,
  type ChangeAcknowledgementRecord,
  type ChangeEventRecord,
  type ChangeServiceResult,
} from '@/lib/changeTracking';
import { createLatestRequestGuard, createRealtimeReconnectHandler } from '@/lib/presence';

export function useChangeTracking(options: {
  userId: string | null | undefined;
  enabled: boolean;
  canAccessLeads: boolean;
  activeItemId: string | null;
}) {
  const { userId, enabled, canAccessLeads, activeItemId } = options;

  const [unacknowledgedEvents, setUnacknowledgedEvents] = useState<ChangeEventRecord[]>([]);
  const [itemEvents, setItemEvents] = useState<ChangeEventRecord[]>([]);
  const [acknowledgements, setAcknowledgements] = useState<ChangeAcknowledgementRecord[]>([]);
  const [loadingItemChanges, setLoadingItemChanges] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [acknowledgingId, setAcknowledgingId] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const unackGuardRef = useRef(createLatestRequestGuard());
  const itemGuardRef = useRef(createLatestRequestGuard());
  const activeItemIdRef = useRef(activeItemId);
  activeItemIdRef.current = activeItemId;
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const acknowledgementsRef = useRef(acknowledgements);
  acknowledgementsRef.current = acknowledgements;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshUnacknowledged = useCallback(async () => {
    if (!enabled || !isSupabaseConfigured || !userId) {
      setUnacknowledgedEvents([]);
      return;
    }
    const token = unackGuardRef.current.next();
    const res = await fetchUnacknowledgedChangesForUser(supabase, userId, canAccessLeads);
    if (!mountedRef.current || !unackGuardRef.current.isLatest(token)) return;
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    setUnacknowledgedEvents(res.data.events);
    setAcknowledgements((prev) => mergeChangeAcknowledgements(prev, res.data.acknowledgements));
  }, [enabled, userId, canAccessLeads]);

  const refreshItemHistory = useCallback(
    async (targetItemId: string | null = activeItemIdRef.current) => {
      if (!enabled || !isSupabaseConfigured || !userId || !targetItemId) {
        setItemEvents([]);
        setLoadingItemChanges(false);
        return;
      }
      const token = itemGuardRef.current.next();
      setLoadingItemChanges(true);
      const res = await fetchItemChangeHistory(supabase, targetItemId);
      if (
        !mountedRef.current ||
        !itemGuardRef.current.isLatest(token) ||
        activeItemIdRef.current !== targetItemId
      ) {
        return;
      }
      setLoadingItemChanges(false);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setError(null);
      setItemEvents(res.data.events);
      setAcknowledgements((prev) => mergeChangeAcknowledgements(prev, res.data.acknowledgements));
    },
    [enabled, userId]
  );

  useEffect(() => {
    setAcknowledgingId(null);
  }, [enabled, userId]);

  useEffect(() => {
    if (!enabled || !isSupabaseConfigured || !userId) {
      unackGuardRef.current.invalidate();
      itemGuardRef.current.invalidate();
      setUnacknowledgedEvents([]);
      setItemEvents([]);
      setAcknowledgements([]);
      setError(null);
      return;
    }
    void refreshUnacknowledged();
  }, [enabled, userId, refreshUnacknowledged]);

  useEffect(() => {
    if (!activeItemId) {
      itemGuardRef.current.invalidate();
      setItemEvents([]);
      setLoadingItemChanges(false);
      return;
    }
    void refreshItemHistory(activeItemId);
  }, [activeItemId, refreshItemHistory]);

  // Realtime sync for change_events & change_acknowledgements with reconnect recovery
  useEffect(() => {
    if (!enabled || !isSupabaseConfigured || !userId) return;

    const reconnect = createRealtimeReconnectHandler(() => {
      void refreshUnacknowledged();
      if (activeItemIdRef.current) {
        void refreshItemHistory(activeItemIdRef.current);
      }
    });

    const channel = supabase
      .channel(`change_tracking:${userId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'change_events' },
        (payload) => {
          if (!mountedRef.current || userIdRef.current !== userId) return;
          if (payload.eventType === 'DELETE') {
            const deletedId = (payload.old as { id?: string } | undefined)?.id;
            if (!deletedId) return;
            setItemEvents((prev) => prev.filter((e) => e.id !== deletedId));
            setUnacknowledgedEvents((prev) => prev.filter((e) => e.id !== deletedId));
            return;
          }
          const ev = payload.new as ChangeEventRecord | undefined;
          if (!ev || !ev.id) return;
          if (!canAccessLeads && ev.entity_type === 'lead') return;

          if (ev.entity_type === 'item' && activeItemIdRef.current === ev.entity_id) {
            setItemEvents((prev) => mergeChangeEvents(prev, [ev]));
          }
          if (isChangeEventUnacknowledgedForUser(ev, acknowledgementsRef.current, userId)) {
            setUnacknowledgedEvents((prev) => mergeChangeEvents(prev, [ev]));
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'change_acknowledgements' },
        (payload) => {
          if (!mountedRef.current || userIdRef.current !== userId) return;
          const ack = payload.new as ChangeAcknowledgementRecord | undefined;
          if (!ack || !ack.change_event_id) return;
          setAcknowledgements((prev) => mergeChangeAcknowledgements(prev, [ack]));
          if (ack.user_id === userId) {
            setUnacknowledgedEvents((prev) =>
              prev.filter((ev) => ev.id !== ack.change_event_id)
            );
          }
        }
      )
      .subscribe((status) => {
        reconnect.handleStatus(status);
      });

    return () => {
      reconnect.dispose();
      void supabase.removeChannel(channel);
    };
  }, [enabled, userId, canAccessLeads, refreshUnacknowledged, refreshItemHistory]);

  const acknowledge = useCallback(
    async (changeEventId: string): Promise<ChangeServiceResult<ChangeAcknowledgementRecord>> => {
      if (!enabled || !isSupabaseConfigured || !userId) {
        return { ok: false, error: 'Sign in required to acknowledge changes.' };
      }
      const startUserId = userId;
      setAcknowledgingId(changeEventId);
      const res = await acknowledgeChangeEvent(supabase, changeEventId, startUserId);
      if (mountedRef.current && userIdRef.current === startUserId) {
        setAcknowledgingId(null);
      }
      if (!res.ok) {
        return res;
      }
      if (mountedRef.current && userIdRef.current === startUserId) {
        setAcknowledgements((prev) => mergeChangeAcknowledgements(prev, [res.data]));
        setUnacknowledgedEvents((prev) => prev.filter((ev) => ev.id !== changeEventId));
      }
      return res;
    },
    [enabled, userId]
  );

  return {
    unacknowledgedEvents,
    itemEvents,
    acknowledgements,
    loadingItemChanges,
    error,
    acknowledgingId,
    acknowledge,
    refreshUnacknowledged,
    refreshItemHistory,
  };
}
