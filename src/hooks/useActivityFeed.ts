import { useCallback, useEffect, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import {
  classifyFetchError,
  createRequestSequencer,
  type FetchClassification,
} from '@/lib/performance';
import {
  buildKeysetCursorFilter,
  filterActivityEventsForViewer,
  mergeActivityPage,
  mergeRecoveredActivityHead,
  prependRealtimeActivityEvent,
  REVIEWER_ALLOWED_ENTITY_TYPES,
  type ActivityEventRecord,
  type ActivityFeedFilters,
} from '@/lib/collaboration';
import { createRealtimeReconnectHandler } from '@/lib/presence';

const ACTIVITY_PAGE_SIZE = 20;

export type ActivityFeedStatus = 'loading' | FetchClassification;

export const DEMO_ACTIVITY_EVENTS: ActivityEventRecord[] = [
  {
    id: 'demo-act-1',
    event_type: 'status_changed',
    entity_type: 'item',
    entity_id: 'demo-1',
    actor_id: 'tm_avani',
    actor_name: 'Avani',
    summary: 'Moved "Client Transformation Reel" to In Review',
    created_at: '2026-12-08T08:30:00Z',
  },
  {
    id: 'demo-act-2',
    event_type: 'comment_added',
    entity_type: 'comment',
    entity_id: 'demo-2',
    actor_id: 'tm_sanchit',
    actor_name: 'Sanchit',
    summary: 'Commented on "Founder Q&A Carousel"',
    created_at: '2026-12-08T07:45:00Z',
  },
  {
    id: 'demo-act-3',
    event_type: 'lead_created',
    entity_type: 'lead',
    entity_id: 'demo-lead-1',
    actor_id: 'tm_akshay',
    actor_name: 'Akshay',
    summary: 'Added new lead "Apex Fitness"',
    created_at: '2026-12-07T16:20:00Z',
  },
];

export interface UseActivityFeedResult {
  events: ActivityEventRecord[];
  status: ActivityFeedStatus;
  errorMessage: string | null;
  hasMore: boolean;
  isLoadingMore: boolean;
  filters: ActivityFeedFilters;
  setFilters: React.Dispatch<React.SetStateAction<ActivityFeedFilters>>;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
}

export function useActivityFeed(
  viewerId: string | null,
  isReviewer: boolean,
  enabled: boolean
): UseActivityFeedResult {
  const [events, setEvents] = useState<ActivityEventRecord[]>([]);
  const [status, setStatus] = useState<ActivityFeedStatus>('loading');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [filters, setFilters] = useState<ActivityFeedFilters>({
    actorId: 'ALL',
    eventType: 'ALL',
    entityType: 'ALL',
  });

  const mountedRef = useRef(true);
  const sequencerRef = useRef(createRequestSequencer());
  const cursorRef = useRef<{ createdAt: string; id: string } | null>(null);
  const eventsRef = useRef<ActivityEventRecord[]>(events);
  eventsRef.current = events;
  const loadMoreLockRef = useRef(false);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const buildQuery = useCallback(
    (activeFilters: ActivityFeedFilters) => {
      let query = supabase
        .from('activity_events')
        .select('id, event_type, entity_type, entity_id, actor_id, actor_name, summary, metadata, dedup_key, created_at')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(ACTIVITY_PAGE_SIZE + 1);

      // Fail-closed client-side query restriction for reviewers (matches RLS).
      if (isReviewer) {
        query = query.in('entity_type', [...REVIEWER_ALLOWED_ENTITY_TYPES]);
        if (
          activeFilters.entityType !== 'ALL' &&
          (REVIEWER_ALLOWED_ENTITY_TYPES as readonly string[]).includes(activeFilters.entityType)
        ) {
          query = query.eq(
            'entity_type',
            activeFilters.entityType as 'item' | 'comment' | 'asset'
          );
        }
      } else if (activeFilters.entityType !== 'ALL') {
        query = query.eq(
          'entity_type',
          activeFilters.entityType as 'item' | 'lead' | 'comment' | 'asset' | 'system'
        );
      }

      if (activeFilters.actorId !== 'ALL') {
        query = query.eq('actor_id', activeFilters.actorId);
      }
      if (activeFilters.eventType !== 'ALL') {
        query = query.eq('event_type', activeFilters.eventType);
      }
      return query;
    },
    [isReviewer]
  );

  const refresh = useCallback(async () => {
    if (!enabled) {
      setEvents([]);
      setStatus('empty');
      setHasMore(false);
      return;
    }

    if (!isSupabaseConfigured || !viewerId) {
      const filtered = filterActivityEventsForViewer(DEMO_ACTIVITY_EVENTS, isReviewer, filters);
      setEvents(filtered);
      setStatus(filtered.length === 0 ? 'empty' : 'ok');
      setErrorMessage(null);
      setHasMore(false);
      return;
    }

    const seqId = sequencerRef.current.next();
    loadMoreLockRef.current = false;
    setIsLoadingMore(false);
    setStatus('loading');
    setErrorMessage(null);
    cursorRef.current = null;

    try {
      const { data, error } = await buildQuery(filters);
      if (!mountedRef.current || !sequencerRef.current.isLatest(seqId)) return;

      if (error) {
        setEvents([]);
        setHasMore(false);
        setStatus(classifyFetchError(error));
        setErrorMessage(error.message || 'Unable to load team activity feed.');
        return;
      }

      const rows = (data as ActivityEventRecord[]) || [];
      const more = rows.length > ACTIVITY_PAGE_SIZE;
      const pageRows = more ? rows.slice(0, ACTIVITY_PAGE_SIZE) : rows;
      const last = pageRows[pageRows.length - 1];
      cursorRef.current = last ? { createdAt: last.created_at, id: last.id } : null;

      setEvents(pageRows);
      setHasMore(more);
      setStatus(pageRows.length === 0 ? 'empty' : 'ok');
    } catch (err: any) {
      if (!mountedRef.current || !sequencerRef.current.isLatest(seqId)) return;
      setEvents([]);
      setHasMore(false);
      setStatus(classifyFetchError(err));
      setErrorMessage(err?.message || 'Unable to load team activity feed.');
    }
  }, [enabled, viewerId, isReviewer, filters, buildQuery]);

  const loadMore = useCallback(async () => {
    if (
      !enabled ||
      !isSupabaseConfigured ||
      !viewerId ||
      !hasMore ||
      isLoadingMore ||
      loadMoreLockRef.current ||
      !cursorRef.current
    ) {
      return;
    }

    loadMoreLockRef.current = true;
    const seqId = sequencerRef.current.next();
    setIsLoadingMore(true);
    setErrorMessage(null);

    try {
      const { createdAt, id } = cursorRef.current;
      const { data, error } = await buildQuery(filters).or(buildKeysetCursorFilter(createdAt, id));
      if (!mountedRef.current || !sequencerRef.current.isLatest(seqId)) return;

      if (error) {
        setErrorMessage(error.message || 'Unable to load more activity events.');
        return;
      }

      const rows = (data as ActivityEventRecord[]) || [];
      const { hasMore: more, nextCursor } = mergeActivityPage([], rows, ACTIVITY_PAGE_SIZE);
      if (nextCursor) cursorRef.current = nextCursor;

      setEvents((prev) => mergeActivityPage(prev, rows, ACTIVITY_PAGE_SIZE).events);
      setHasMore(more);
    } catch (err: any) {
      if (!mountedRef.current || !sequencerRef.current.isLatest(seqId)) return;
      setErrorMessage(err?.message || 'Unable to load more activity events.');
    } finally {
      loadMoreLockRef.current = false;
      if (mountedRef.current) setIsLoadingMore(false);
    }
  }, [enabled, viewerId, hasMore, isLoadingMore, filters, buildQuery]);

  const recoverAfterDisconnect = useCallback(async () => {
    if (!enabled || !isSupabaseConfigured || !viewerId) return;
    const activeFilters = filtersRef.current;
    const seqId = sequencerRef.current.next();
    try {
      const { data, error } = await buildQuery(activeFilters);
      if (!mountedRef.current || !sequencerRef.current.isLatest(seqId) || error) return;
      const rows = (data as ActivityEventRecord[]) || [];
      if (eventsRef.current.length === 0) {
        const more = rows.length > ACTIVITY_PAGE_SIZE;
        const pageRows = more ? rows.slice(0, ACTIVITY_PAGE_SIZE) : rows;
        const last = pageRows[pageRows.length - 1];
        cursorRef.current = last ? { createdAt: last.created_at, id: last.id } : null;
        setEvents(pageRows);
        setHasMore(more);
        setStatus(pageRows.length === 0 ? 'empty' : 'ok');
        return;
      }
      setEvents((prev) =>
        mergeRecoveredActivityHead(
          prev,
          rows,
          isReviewer,
          activeFilters,
          ACTIVITY_PAGE_SIZE
        )
      );
      setStatus('ok');
    } catch {
      // Transient recovery failure leaves current feed intact until next refresh/event
    }
  }, [enabled, viewerId, isReviewer, buildQuery]);

  const recoverRef = useRef(recoverAfterDisconnect);
  recoverRef.current = recoverAfterDisconnect;

  const prevViewerIdRef = useRef<string | null>(viewerId);

  useEffect(() => {
    if (prevViewerIdRef.current !== viewerId) {
      prevViewerIdRef.current = viewerId;
      const reset: ActivityFeedFilters = {
        actorId: 'ALL',
        eventType: 'ALL',
        entityType: 'ALL',
      };
      filtersRef.current = reset;
      setFilters(reset);
      return;
    }
    void refresh();
  }, [viewerId, refresh]);

  // Single deduplicated Realtime subscription with reconnect recovery, cleaned up on unmount.
  useEffect(() => {
    if (!enabled || !isSupabaseConfigured || !viewerId) return;

    const reconnect = createRealtimeReconnectHandler(() => {
      void recoverRef.current();
    });

    const channel = supabase
      .channel(`activity_feed:${viewerId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'activity_events',
        },
        (payload) => {
          const incoming = payload.new as ActivityEventRecord | undefined;
          if (!incoming || !mountedRef.current) return;
          const nextEvents = prependRealtimeActivityEvent(
            eventsRef.current,
            incoming,
            isReviewer,
            filtersRef.current
          );
          if (nextEvents !== eventsRef.current) {
            eventsRef.current = nextEvents;
            setEvents(nextEvents);
            setStatus('ok');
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
  }, [enabled, viewerId, isReviewer]);

  return {
    events,
    status,
    errorMessage,
    hasMore,
    isLoadingMore,
    filters,
    setFilters,
    refresh,
    loadMore,
  };
}
