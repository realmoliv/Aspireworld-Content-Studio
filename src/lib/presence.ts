export type PresenceStatus = 'online' | 'away';
export type RealtimeConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
export type SafeWorkspaceArea =
  | 'calendar'
  | 'board'
  | 'my-work'
  | 'references'
  | 'templates'
  | 'planner'
  | 'performance'
  | 'notifications'
  | 'studio';

export interface PresenceTeamMember {
  id: string;
  role: string;
  name?: string;
  full_name?: string;
  avatar?: string;
  avatar_initials?: string;
  avatarUrl?: string | null;
  avatar_url?: string | null;
  is_active?: boolean | null;
}

export interface TeammatePresence {
  userId: string;
  name: string;
  avatarUrl: string | null;
  initials: string;
  role: string;
  status: PresenceStatus;
  workspace: SafeWorkspaceArea;
  itemId: string | null;
  updatedAt: string;
  isSelf: boolean;
}

export const PRESENCE_IDLE_TIMEOUT_MS = 180_000;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ALLOWED_WORKSPACES = new Set<SafeWorkspaceArea>([
  'calendar',
  'board',
  'my-work',
  'references',
  'templates',
  'planner',
  'performance',
  'notifications',
  'studio',
]);

const WORKSPACE_LABELS: Record<SafeWorkspaceArea, string> = {
  calendar: 'Month overview',
  board: 'Week board',
  'my-work': 'My work',
  references: 'References',
  templates: 'Templates',
  planner: 'Planner',
  performance: 'Performance',
  notifications: 'Notifications',
  studio: 'Content Studio',
};

export function formatWorkspaceLabel(workspace: SafeWorkspaceArea): string {
  return WORKSPACE_LABELS[workspace] ?? 'Content Studio';
}

/**
 * Sanitize the current route into a non-sensitive workspace context.
 * Never exposes `/leads` or lead IDs in Presence payloads.
 */
export function sanitizeWorkspaceForPresence(pathname: string): {
  workspace: SafeWorkspaceArea;
  itemId: string | null;
} {
  const clean = (pathname || '/').split('?')[0].split('#')[0].trim();
  const itemMatch = /^\/items\/([^/]+)$/i.exec(clean);
  if (itemMatch) {
    const candidateId = decodeURIComponent(itemMatch[1]).trim();
    if (UUID_REGEX.test(candidateId)) {
      return { workspace: 'calendar', itemId: candidateId };
    }
    return { workspace: 'calendar', itemId: null };
  }

  const lower = clean.toLowerCase();
  if (lower === '/' || lower.startsWith('/calendar')) return { workspace: 'calendar', itemId: null };
  if (lower.startsWith('/board')) return { workspace: 'board', itemId: null };
  if (lower.startsWith('/my-work')) return { workspace: 'my-work', itemId: null };
  if (lower.startsWith('/references')) return { workspace: 'references', itemId: null };
  if (lower.startsWith('/templates')) return { workspace: 'templates', itemId: null };
  if (lower.startsWith('/planner')) return { workspace: 'planner', itemId: null };
  if (lower.startsWith('/performance')) return { workspace: 'performance', itemId: null };
  if (lower.startsWith('/notifications')) return { workspace: 'notifications', itemId: null };

  // `/leads` and any unrecognized routes collapse to generic `studio`.
  return { workspace: 'studio', itemId: null };
}

/**
 * Map Supabase Realtime channel subscription status to UI connection state.
 * Note: CLOSED maps to 'disconnected', while transient errors/timeouts map to 'reconnecting'.
 */
export function mapRealtimeStatusToConnectionState(status: string): RealtimeConnectionState {
  if (status === 'SUBSCRIBED') return 'connected';
  if (status === 'CLOSED') return 'disconnected';
  if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') return 'reconnecting';
  return 'connecting';
}

/**
 * Normalize raw Supabase Presence state against active, UUID-backed `teamMembers`.
 *
 * Security / Trust Boundary Note (Low-1):
 * Supabase Realtime Presence keys and tracked metadata are client-supplied and are NOT
 * server-authenticated against `auth.uid()` by RLS. This UUID + `is_active === true`
 * allowlist is a filtering measure that excludes unknown, inactive, and synthetic demo
 * profiles and ignores client-supplied display names/roles/avatars; it is NOT proof
 * against an already-authenticated insider publishing another active member's UUID.
 */
export function normalizePresenceState(
  rawState: Record<string, unknown[]>,
  teamMembers: PresenceTeamMember[],
  currentUserId: string | null
): TeammatePresence[] {
  const memberById = new Map<string, PresenceTeamMember>();
  for (const m of teamMembers) {
    // Fail closed: require real UUID and explicit is_active === true
    if (m?.id && UUID_REGEX.test(m.id) && m.is_active === true) {
      memberById.set(m.id, m);
    }
  }

  const merged = new Map<string, TeammatePresence>();

  for (const [key, entries] of Object.entries(rawState || {})) {
    if (!Array.isArray(entries)) continue;
    for (const raw of entries) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = raw as Record<string, unknown>;
      const rawUserId = typeof rec.userId === 'string' ? rec.userId : key;
      if (!UUID_REGEX.test(rawUserId)) continue;

      const member = memberById.get(rawUserId);
      if (!member) continue; // Ignore unknown, inactive, or spoofed identities

      const status: PresenceStatus = rec.status === 'away' ? 'away' : 'online';
      const workspace: SafeWorkspaceArea =
        typeof rec.workspace === 'string' && ALLOWED_WORKSPACES.has(rec.workspace as SafeWorkspaceArea)
          ? (rec.workspace as SafeWorkspaceArea)
          : 'studio';
      const itemId =
        typeof rec.itemId === 'string' && UUID_REGEX.test(rec.itemId) ? rec.itemId : null;
      const updatedAt =
        typeof rec.updatedAt === 'string' && rec.updatedAt.trim()
          ? rec.updatedAt
          : new Date(0).toISOString();

      const prev = merged.get(member.id);
      if (!prev) {
        const displayName = member.name ?? member.full_name ?? 'Team member';
        const initials = member.avatar ?? member.avatar_initials ?? displayName.slice(0, 2).toUpperCase();
        const avatarUrl = member.avatarUrl ?? member.avatar_url ?? null;
        merged.set(member.id, {
          userId: member.id,
          name: displayName,
          avatarUrl,
          initials,
          role: member.role,
          status,
          workspace,
          itemId,
          updatedAt,
          isSelf: Boolean(currentUserId && member.id === currentUserId),
        });
        continue;
      }

      // Multi-tab merge: 'online' beats 'away'; newer updatedAt wins ties
      const nextStatus: PresenceStatus =
        prev.status === 'online' || status === 'online' ? 'online' : 'away';
      const takeNewer = updatedAt.localeCompare(prev.updatedAt) >= 0;
      merged.set(member.id, {
        ...prev,
        status: nextStatus,
        workspace: takeNewer ? workspace : prev.workspace,
        itemId: takeNewer ? itemId : prev.itemId,
        updatedAt: takeNewer ? updatedAt : prev.updatedAt,
      });
    }
  }

  return Array.from(merged.values()).sort((a, b) => {
    if (a.status !== b.status) return a.status === 'online' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function selectItemCollaborators(
  presences: TeammatePresence[],
  itemId: string | null | undefined,
  excludeSelf = true
): TeammatePresence[] {
  if (!itemId || !UUID_REGEX.test(itemId)) return [];
  return presences.filter(
    (p) => p.itemId === itemId && (!excludeSelf || !p.isSelf)
  );
}

/**
 * Latest-request guard to prevent stale async responses from overwriting newer state.
 */
export function createLatestRequestGuard() {
  let latest = 0;
  return {
    next(): number {
      latest += 1;
      return latest;
    },
    isLatest(token: number): boolean {
      return token === latest;
    },
    invalidate(): void {
      latest += 1;
    },
  };
}

export interface PresenceSummary {
  onlineMembers: TeammatePresence[];
  awayMembers: TeammatePresence[];
  onlineCount: number;
  awayCount: number;
  headerAvatars: TeammatePresence[];
  overflowCount: number;
  headerLabel: string;
}

/**
 * Summarize normalized Presence members into accurate online/away lists and header indicator state.
 * Away members are never counted in `onlineCount`.
 */
export function summarizePresence(
  teammates: TeammatePresence[],
  connectionState: RealtimeConnectionState
): PresenceSummary {
  const onlineMembers: TeammatePresence[] = [];
  const awayMembers: TeammatePresence[] = [];

  for (const t of teammates) {
    if (t.status === 'online') {
      onlineMembers.push(t);
    } else {
      awayMembers.push(t);
    }
  }

  const onlineCount = onlineMembers.length;
  const awayCount = awayMembers.length;
  const headerAvatars = onlineMembers.slice(0, 4);
  const overflowCount = Math.max(0, onlineCount - headerAvatars.length);

  let headerLabel = 'OFFLINE';
  if (connectionState === 'connecting') {
    headerLabel = 'CONNECTING';
  } else if (connectionState === 'reconnecting') {
    headerLabel = 'RECONNECTING';
  } else if (connectionState === 'disconnected' || onlineCount === 0) {
    headerLabel = 'OFFLINE';
  } else {
    headerLabel = `${onlineCount} LIVE`;
  }

  return {
    onlineMembers,
    awayMembers,
    onlineCount,
    awayCount,
    headerAvatars,
    overflowCount,
    headerLabel,
  };
}

/**
 * Format a safe workspace or item context label from an already-normalized presence entry.
 * Returns null if the workspace is missing or invalid; never exposes raw lead routes or bad IDs.
 */
export function formatPresenceContext(member: TeammatePresence): string | null {
  if (!member || typeof member.workspace !== 'string') return null;
  if (!ALLOWED_WORKSPACES.has(member.workspace)) return null;
  if (typeof member.itemId === 'string' && UUID_REGEX.test(member.itemId)) {
    return 'Viewing item';
  }
  return formatWorkspaceLabel(member.workspace);
}

/**
 * Tracks Realtime channel disconnect/reconnect transitions so recovery runs
 * once when returning to SUBSCRIBED after CHANNEL_ERROR, TIMED_OUT, or CLOSED,
 * never on initial SUBSCRIBED and never after dispose().
 */
export function createRealtimeReconnectHandler(onRecover: () => void) {
  let sawDisconnect = false;
  let disposed = false;

  return {
    handleStatus(status: string): boolean {
      if (disposed) return false;
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        sawDisconnect = true;
        return false;
      }
      if (status === 'SUBSCRIBED') {
        if (!sawDisconnect) return false;
        sawDisconnect = false;
        onRecover();
        return true;
      }
      return false;
    },
    dispose(): void {
      disposed = true;
      sawDisconnect = false;
    },
    hasPendingDisconnect(): boolean {
      return sawDisconnect;
    },
  };
}

export type ItemActivityRoute =
  | { action: 'ignore' }
  | { action: 'targeted'; itemId: string }
  | { action: 'full' };

/**
 * Route an incoming `activity_events` INSERT payload for `studio:sync`.
 * Valid non-self item events with a UUID `entity_id` use targeted single-item fetch;
 * invalid/missing `entity_id` falls back to full list refresh.
 */
export function routeItemActivityEvent(
  ev: { entity_type?: string | null; entity_id?: string | null; actor_id?: string | null } | null | undefined,
  currentUserId: string | null | undefined
): ItemActivityRoute {
  if (!ev || ev.entity_type !== 'item' || ev.actor_id === currentUserId) {
    return { action: 'ignore' };
  }
  const candidate = typeof ev.entity_id === 'string' ? ev.entity_id.trim() : '';
  if (candidate && UUID_REGEX.test(candidate)) {
    return { action: 'targeted', itemId: candidate };
  }
  return { action: 'full' };
}

/**
 * Insert or replace an item by `id` while preserving ascending `date` order.
 */
export function upsertSortedItem<T extends { id: string; date: string }>(
  items: T[],
  nextItem: T
): T[] {
  const exists = items.some((i) => i.id === nextItem.id);
  const next = exists
    ? items.map((i) => (i.id === nextItem.id ? nextItem : i))
    : [...items, nextItem];
  return next.slice().sort((a, b) => (a.date || '').localeCompare(b.date || ''));
}

/**
 * Remove an item by `id` (used when targeted fetch returns 0 rows: deleted or RLS-hidden).
 */
export function removeItemById<T extends { id: string }>(items: T[], itemId: string): T[] {
  if (!items.some((i) => i.id === itemId)) return items;
  return items.filter((i) => i.id !== itemId);
}
