import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import {
  mapRealtimeStatusToConnectionState,
  normalizePresenceState,
  PRESENCE_IDLE_TIMEOUT_MS,
  sanitizeWorkspaceForPresence,
  type PresenceStatus,
  type PresenceTeamMember,
  type RealtimeConnectionState,
  type TeammatePresence,
} from '@/lib/presence';

export function usePresence(options: {
  userId: string | null | undefined;
  enabled: boolean;
  pathname: string;
  teamMembers: PresenceTeamMember[];
}) {
  const { userId, enabled, pathname, teamMembers } = options;
  const [teammates, setTeammates] = useState<TeammatePresence[]>([]);
  const [connectionState, setConnectionState] = useState<RealtimeConnectionState>(
    enabled ? 'connecting' : 'disconnected'
  );
  const [localStatus, setLocalStatus] = useState<PresenceStatus>('online');

  const teamMembersRef = useRef<PresenceTeamMember[]>(teamMembers);
  teamMembersRef.current = teamMembers;

  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const subscribedRef = useRef(false);

  const safeContext = useMemo(() => sanitizeWorkspaceForPresence(pathname), [pathname]);
  const payloadRef = useRef({
    userId: userId ?? '',
    status: localStatus,
    workspace: safeContext.workspace,
    itemId: safeContext.itemId,
  });
  payloadRef.current = {
    userId: userId ?? '',
    status: localStatus,
    workspace: safeContext.workspace,
    itemId: safeContext.itemId,
  };

  // Track tab visibility and user activity for online/away status
  useEffect(() => {
    if (!enabled || !isSupabaseConfigured || !userId) {
      setLocalStatus('online');
      return;
    }

    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const resetIdle = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        setLocalStatus('away');
        return;
      }
      setLocalStatus('online');
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => setLocalStatus('away'), PRESENCE_IDLE_TIMEOUT_MS);
    };

    const handleVisibility = () => {
      if (document.hidden) {
        if (idleTimer) clearTimeout(idleTimer);
        setLocalStatus('away');
      } else {
        resetIdle();
      }
    };

    resetIdle();
    window.addEventListener('pointerdown', resetIdle, { passive: true });
    window.addEventListener('keydown', resetIdle, { passive: true });
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      if (idleTimer) clearTimeout(idleTimer);
      window.removeEventListener('pointerdown', resetIdle);
      window.removeEventListener('keydown', resetIdle);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [enabled, userId]);

  // Single Presence channel lifecycle.
  // Trust boundary note: Supabase Presence keys/payloads are client-published without
  // server-side RLS identity enforcement; normalizePresenceState filters to active UUID profiles.
  useEffect(() => {
    if (!enabled || !isSupabaseConfigured || !userId) {
      setTeammates([]);
      setConnectionState(enabled && !isSupabaseConfigured ? 'connected' : 'disconnected');
      subscribedRef.current = false;
      return;
    }

    setConnectionState('connecting');
    const channel = supabase.channel('studio:presence', {
      config: { presence: { key: userId } },
    });
    channelRef.current = channel;

    const syncFromChannel = () => {
      if (channelRef.current !== channel) return;
      const state = channel.presenceState() as Record<string, unknown[]>;
      setTeammates(normalizePresenceState(state, teamMembersRef.current, userId));
    };

    channel
      .on('presence', { event: 'sync' }, syncFromChannel)
      .on('presence', { event: 'join' }, syncFromChannel)
      .on('presence', { event: 'leave' }, syncFromChannel)
      .subscribe(async (status) => {
        if (channelRef.current !== channel) return;
        if (status === 'SUBSCRIBED') {
          subscribedRef.current = true;
          setConnectionState(mapRealtimeStatusToConnectionState(status));
          await channel.track({
            ...payloadRef.current,
            updatedAt: new Date().toISOString(),
          });
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          subscribedRef.current = false;
          setConnectionState(mapRealtimeStatusToConnectionState(status));
        }
      });

    return () => {
      subscribedRef.current = false;
      channelRef.current = null;
      void channel.untrack();
      void supabase.removeChannel(channel);
    };
  }, [enabled, userId]);

  // Re-normalize when teamMembers finishes loading after Presence already synced
  useEffect(() => {
    if (!channelRef.current || !subscribedRef.current || !userId) return;
    const state = channelRef.current.presenceState() as Record<string, unknown[]>;
    setTeammates(normalizePresenceState(state, teamMembers, userId));
  }, [teamMembers, userId]);

  // Re-track when workspace, itemId, or online/away status changes
  useEffect(() => {
    if (!channelRef.current || !subscribedRef.current || !enabled || !userId) return;
    void channelRef.current.track({
      userId,
      status: localStatus,
      workspace: safeContext.workspace,
      itemId: safeContext.itemId,
      updatedAt: new Date().toISOString(),
    });
  }, [enabled, localStatus, safeContext.itemId, safeContext.workspace, userId]);

  return {
    teammates,
    connectionState,
    localStatus,
  };
}
