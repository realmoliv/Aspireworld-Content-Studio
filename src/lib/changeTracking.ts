export interface ChangeEventRecord {
  id: string;
  entity_type: 'item' | 'lead';
  entity_id: string;
  change_type: string;
  field_name: string;
  old_value: string | null;
  new_value: string | null;
  actor_id: string | null;
  actor_name: string;
  affected_user_ids: string[];
  summary: string;
  metadata?: Record<string, unknown> | null;
  dedup_key?: string | null;
  created_at: string;
}

export interface ChangeAcknowledgementRecord {
  id: string;
  change_event_id: string;
  user_id: string;
  acknowledged_at: string;
}

export type ChangeServiceResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FIELD_LABELS: Record<string, string> = {
  item: 'Item created',
  status: 'Status',
  assignee_id: 'Assignee',
  priority: 'Priority',
  post_date: 'Post date',
  brief: 'Creative brief',
  due_date: 'Due date',
  follow_up: 'Follow-up date',
  resume_date: 'Resume date',
  owner_id: 'Lead owner',
};

export function formatChangeFieldLabel(fieldName: string): string {
  return FIELD_LABELS[fieldName] ?? fieldName.replace(/_/g, ' ');
}

export function formatChangeValue(
  fieldName: string,
  value: string | null | undefined,
  teamMembers: Array<{ id: string; full_name: string }> = []
): string {
  if (value === null || value === undefined || value.trim() === '') {
    return 'None';
  }
  if ((fieldName === 'assignee_id' || fieldName === 'owner_id') && UUID_REGEX.test(value.trim())) {
    const matched = teamMembers.find((m) => m.id === value.trim());
    if (matched) return matched.full_name;
  }
  if (fieldName === 'brief' && value.length > 140) {
    return `${value.slice(0, 137)}...`;
  }
  return value;
}

/**
 * Matches RLS policy `change_ack: insert affected only`:
 * only authenticated workspace members in `affected_user_ids` can acknowledge.
 */
export function canUserAcknowledgeChangeEvent(
  event: Pick<ChangeEventRecord, 'affected_user_ids'>,
  userId: string | null | undefined
): boolean {
  if (!userId || !UUID_REGEX.test(userId)) return false;
  return Array.isArray(event.affected_user_ids) && event.affected_user_ids.includes(userId);
}

export function isChangeEventAcknowledgedByUser(
  changeEventId: string,
  acks: ChangeAcknowledgementRecord[],
  userId: string | null | undefined
): boolean {
  if (!userId) return false;
  return acks.some((a) => a.change_event_id === changeEventId && a.user_id === userId);
}

/**
 * Unacknowledged for `userId` when user is affected, not the actor who made the change,
 * and has no matching row in `change_acknowledgements`.
 */
export function isChangeEventUnacknowledgedForUser(
  event: ChangeEventRecord,
  acks: ChangeAcknowledgementRecord[],
  userId: string | null | undefined
): boolean {
  if (!userId || !canUserAcknowledgeChangeEvent(event, userId)) return false;
  if (event.actor_id && event.actor_id === userId) return false;
  return !isChangeEventAcknowledgedByUser(event.id, acks, userId);
}

/**
 * Enforce role-based entity visibility client-side (matching RLS):
 * reviewers cannot view lead change events.
 */
export function filterVisibleChangeEvents(
  events: ChangeEventRecord[],
  canAccessLeads: boolean
): ChangeEventRecord[] {
  return events.filter((ev) => canAccessLeads || ev.entity_type !== 'lead');
}

export function mergeChangeAcknowledgements(
  existing: ChangeAcknowledgementRecord[],
  incoming: ChangeAcknowledgementRecord[]
): ChangeAcknowledgementRecord[] {
  const byPair = new Map<string, ChangeAcknowledgementRecord>();
  for (const row of [...existing, ...incoming]) {
    if (!row || !row.change_event_id || !row.user_id) continue;
    byPair.set(`${row.change_event_id}:${row.user_id}`, row);
  }
  return Array.from(byPair.values()).sort((a, b) =>
    b.acknowledged_at.localeCompare(a.acknowledged_at)
  );
}

export function mergeChangeEvents(
  existing: ChangeEventRecord[],
  incoming: ChangeEventRecord[]
): ChangeEventRecord[] {
  const byId = new Map<string, ChangeEventRecord>();
  for (const row of [...existing, ...incoming]) {
    if (!row || !row.id) continue;
    byId.set(row.id, row);
  }
  return Array.from(byId.values()).sort((a, b) => {
    const t = b.created_at.localeCompare(a.created_at);
    return t !== 0 ? t : b.id.localeCompare(a.id);
  });
}

export async function fetchItemChangeHistory(
  client: any,
  itemId: string
): Promise<ChangeServiceResult<{ events: ChangeEventRecord[]; acknowledgements: ChangeAcknowledgementRecord[] }>> {
  if (!itemId || !UUID_REGEX.test(itemId)) {
    return { ok: true, data: { events: [], acknowledgements: [] } };
  }
  try {
    const { data: eventsData, error: eventsErr } = await client
      .from('change_events')
      .select(
        'id, entity_type, entity_id, change_type, field_name, old_value, new_value, actor_id, actor_name, affected_user_ids, summary, metadata, dedup_key, created_at'
      )
      .eq('entity_type', 'item')
      .eq('entity_id', itemId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(50);

    if (eventsErr) {
      return { ok: false, error: eventsErr.message || 'Unable to load change history.' };
    }

    const events = (eventsData as ChangeEventRecord[]) || [];
    if (events.length === 0) {
      return { ok: true, data: { events: [], acknowledgements: [] } };
    }

    const eventIds = events.map((e) => e.id);
    const { data: acksData, error: acksErr } = await client
      .from('change_acknowledgements')
      .select('id, change_event_id, user_id, acknowledged_at')
      .in('change_event_id', eventIds);

    if (acksErr) {
      return { ok: false, error: acksErr.message || 'Unable to load change acknowledgements.' };
    }

    return {
      ok: true,
      data: {
        events,
        acknowledgements: (acksData as ChangeAcknowledgementRecord[]) || [],
      },
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Unable to load change history.' };
  }
}

export async function fetchUnacknowledgedChangesForUser(
  client: any,
  userId: string,
  canAccessLeads: boolean
): Promise<ChangeServiceResult<{ events: ChangeEventRecord[]; acknowledgements: ChangeAcknowledgementRecord[] }>> {
  if (!userId || !UUID_REGEX.test(userId)) {
    return { ok: true, data: { events: [], acknowledgements: [] } };
  }
  try {
    let query = client
      .from('change_events')
      .select(
        'id, entity_type, entity_id, change_type, field_name, old_value, new_value, actor_id, actor_name, affected_user_ids, summary, metadata, dedup_key, created_at'
      )
      .contains('affected_user_ids', [userId])
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(50);

    if (!canAccessLeads) {
      query = query.eq('entity_type', 'item');
    }

    const { data: eventsData, error: eventsErr } = await query;
    if (eventsErr) {
      return { ok: false, error: eventsErr.message || 'Unable to load unacknowledged changes.' };
    }

    const visibleEvents = filterVisibleChangeEvents(
      (eventsData as ChangeEventRecord[]) || [],
      canAccessLeads
    );
    if (visibleEvents.length === 0) {
      return { ok: true, data: { events: [], acknowledgements: [] } };
    }

    const eventIds = visibleEvents.map((e) => e.id);
    const { data: acksData, error: acksErr } = await client
      .from('change_acknowledgements')
      .select('id, change_event_id, user_id, acknowledged_at')
      .eq('user_id', userId)
      .in('change_event_id', eventIds);

    if (acksErr) {
      return { ok: false, error: acksErr.message || 'Unable to load acknowledgements.' };
    }

    const acks = (acksData as ChangeAcknowledgementRecord[]) || [];
    const unacknowledged = visibleEvents.filter((ev) =>
      isChangeEventUnacknowledgedForUser(ev, acks, userId)
    );

    return {
      ok: true,
      data: {
        events: unacknowledged,
        acknowledgements: acks,
      },
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Unable to load unacknowledged changes.' };
  }
}

export async function acknowledgeChangeEvent(
  client: any,
  changeEventId: string,
  userId: string
): Promise<ChangeServiceResult<ChangeAcknowledgementRecord>> {
  if (!changeEventId || !UUID_REGEX.test(changeEventId) || !userId || !UUID_REGEX.test(userId)) {
    return { ok: false, error: 'Invalid change event or user identity.' };
  }
  try {
    const nowIso = new Date().toISOString();
    const { data, error } = await client
      .from('change_acknowledgements')
      .insert({
        change_event_id: changeEventId,
        user_id: userId,
        acknowledged_at: nowIso,
      })
      .select('id, change_event_id, user_id, acknowledged_at')
      .single();

    if (error) {
      // Unique constraint violation (23505) means already acknowledged — treat idempotently
      if (error.code === '23505') {
        return {
          ok: true,
          data: {
            id: `ack-${changeEventId}-${userId}`,
            change_event_id: changeEventId,
            user_id: userId,
            acknowledged_at: nowIso,
          },
        };
      }
      return { ok: false, error: error.message || 'Unable to acknowledge change.' };
    }

    return {
      ok: true,
      data: (data as ChangeAcknowledgementRecord) || {
        id: `ack-${changeEventId}-${userId}`,
        change_event_id: changeEventId,
        user_id: userId,
        acknowledged_at: nowIso,
      },
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Unable to acknowledge change.' };
  }
}
