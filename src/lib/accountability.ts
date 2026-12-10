export type AccountabilityErrorKind =
  | 'schema_missing'
  | 'permission_denied'
  | 'network'
  | 'validation'
  | 'conflict'
  | 'unknown';

export interface MappedAccountabilityError {
  kind: AccountabilityErrorKind;
  message: string;
}

export interface DelayEventRecord {
  id: string;
  item_id: string;
  member_id: string | null;
  original_due_date: string;
  effective_due_date: string;
  event_type: 'overdue_initial' | 'overdue_revised' | string;
  detected_at: string;
}

export interface DelayRevisionRecord {
  id: string;
  item_id: string;
  delay_event_id: string | null;
  submitted_by: string;
  previous_due_date: string;
  revised_due_date: string;
  original_due_date: string;
  reason: string;
  created_at: string;
}

export interface DelayExcuseRecord {
  id: string;
  delay_event_id: string;
  excused_by: string;
  reason: string;
  reversal_ledger_id: string | null;
  created_at: string;
}

export interface NotificationRecord {
  id: string;
  user_id: string;
  change_event_id: string | null;
  comment_id?: string | null;
  title: string;
  message: string;
  event_type: string;
  entity_type: string;
  entity_id: string;
  action_url: string | null;
  read: boolean;
  read_at: string | null;
  created_at: string;
}

const LOCKED_ITEM_STATUSES = new Set(['Approved', 'Scheduled', 'Posted', 'Cancelled']);
const ITEM_HASH_URL_REGEX = /^\/#item-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Get today's date in YYYY-MM-DD (UTC, matching G1a SQL `(now() AT TIME ZONE 'UTC')::date`). */
export function getTodayUtcDate(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Validate strict YYYY-MM-DD calendar date without overflow (e.g., rejects 2026-02-30). */
export function isValidIsoDate(dateStr?: string | null): boolean {
  if (!dateStr) return false;
  const trimmed = dateStr.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

/** Shift a YYYY-MM-DD UTC calendar date by `deltaDays`. */
export function shiftUtcDate(yyyyMmDd: string, deltaDays: number): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

/**
 * Compute the minimum valid revised due date in UTC:
 * strictly after max(original_due_date, due_date) AND >= today UTC.
 */
export function getMinRevisedDueDateUtc(
  originalDueDate?: string | null,
  currentDueDate?: string | null,
  todayUtc: string = getTodayUtcDate()
): string {
  const candidates: string[] = [];
  if (isValidIsoDate(originalDueDate)) candidates.push(originalDueDate!.trim());
  if (isValidIsoDate(currentDueDate)) candidates.push(currentDueDate!.trim());

  if (candidates.length === 0) return todayUtc;
  const maxDeadline = candidates.sort()[candidates.length - 1];
  const dayAfterMax = shiftUtcDate(maxDeadline, 1);
  return dayAfterMax > todayUtc ? dayAfterMax : todayUtc;
}

/** Check if the viewer is permitted to submit a delay revision for a specific item. */
export function canSubmitDelayRevisionForItem(
  viewer: { isDemoMode: boolean; isAdmin: boolean; isEditor: boolean; userId?: string | null },
  item: { assigneeId?: string | null; status: string }
): boolean {
  if (LOCKED_ITEM_STATUSES.has(item.status)) return false;
  if (viewer.isDemoMode || viewer.isAdmin) return true;
  if (viewer.isEditor && viewer.userId && item.assigneeId === viewer.userId) return true;
  return false;
}

/** Validate delay revision inputs against G1a RPC rules + UX 5-char minimum reason. */
export function validateDelayRevisionInput(input: {
  originalDueDate?: string | null;
  currentDueDate?: string | null;
  revisedDueDate: string;
  reason: string;
  status: string;
  todayUtc?: string;
}): {
  valid: boolean;
  errors: { revisedDueDate?: string; reason?: string; general?: string };
} {
  const errors: { revisedDueDate?: string; reason?: string; general?: string } = {};
  const todayUtc = input.todayUtc || getTodayUtcDate();

  if (LOCKED_ITEM_STATUSES.has(input.status)) {
    errors.general = 'Completed or cancelled items cannot receive delay revisions.';
  } else if (!isValidIsoDate(input.originalDueDate) || !isValidIsoDate(input.currentDueDate)) {
    errors.general = 'Set an initial due date before submitting a delay revision.';
  }

  const trimmedDate = (input.revisedDueDate || '').trim();
  if (!trimmedDate) {
    errors.revisedDueDate = 'Revised delivery date is required.';
  } else if (!isValidIsoDate(trimmedDate)) {
    errors.revisedDueDate = 'Enter a valid calendar date.';
  } else {
    if (isValidIsoDate(input.originalDueDate) && trimmedDate <= input.originalDueDate!.trim()) {
      errors.revisedDueDate = `Revised date must be after the original deadline (${input.originalDueDate}).`;
    } else if (isValidIsoDate(input.currentDueDate) && trimmedDate <= input.currentDueDate!.trim()) {
      errors.revisedDueDate = `Revised date must be after the current deadline (${input.currentDueDate}).`;
    } else if (trimmedDate < todayUtc) {
      errors.revisedDueDate = `Revised date cannot be in the past (${todayUtc} UTC).`;
    }
  }

  const trimmedReason = (input.reason || '').trim();
  if (!trimmedReason) {
    errors.reason = 'Delay explanation reason is required.';
  } else if (trimmedReason.length < 5) {
    errors.reason = 'Delay explanation must be at least 5 characters.';
  }

  return { valid: Object.keys(errors).length === 0, errors };
}

/** Validate admin excuse or score reversal reason (minimum 3 characters). */
export function validateAdminReason(reason: string, label = 'Reason'): string | null {
  const trimmed = (reason || '').trim();
  if (!trimmed) return `${label} is required.`;
  if (trimmed.length < 3) return `${label} must be at least 3 characters.`;
  return null;
}

/** Validate admin score adjustment inputs. */
export function validateScoreAdjustmentInput(input: {
  memberId: string;
  pointDelta: number;
  reason: string;
}): { valid: boolean; errors: { memberId?: string; pointDelta?: string; reason?: string } } {
  const errors: { memberId?: string; pointDelta?: string; reason?: string } = {};
  if (!(input.memberId || '').trim()) {
    errors.memberId = 'Select a team member.';
  }
  if (!Number.isInteger(input.pointDelta) || input.pointDelta === 0) {
    errors.pointDelta = 'Point delta must be a non-zero whole number.';
  }
  const reasonErr = validateAdminReason(input.reason, 'Adjustment reason');
  if (reasonErr) errors.reason = reasonErr;
  return { valid: Object.keys(errors).length === 0, errors };
}

/** Map raw Supabase / PostgREST / G1a RPC errors into plain-language messages. Never exposes raw SQL. */
export function mapAccountabilityError(err: unknown): MappedAccountabilityError {
  const rec = (err && typeof err === 'object' ? err : {}) as {
    code?: unknown;
    status?: unknown;
    message?: unknown;
    details?: unknown;
  };
  const code = typeof rec.code === 'string' ? rec.code : '';
  const status = typeof rec.status === 'number' ? rec.status : 0;
  const rawMsg =
    typeof err === 'string'
      ? err
      : `${typeof rec.message === 'string' ? rec.message : ''} ${typeof rec.details === 'string' ? rec.details : ''}`;
  const lower = rawMsg.toLowerCase();

  if (
    code === 'PGRST205' ||
    code === 'PGRST202' ||
    code === '42P01' ||
    code === '42703' ||
    code === '42883' ||
    lower.includes('schema cache') ||
    lower.includes('does not exist') ||
    lower.includes('could not find the function')
  ) {
    return {
      kind: 'schema_missing',
      message: 'Accountability database schema (G1a) is not yet applied on this environment.',
    };
  }

  if (
    code === '42501' ||
    code === 'PGRST301' ||
    status === 401 ||
    status === 403 ||
    lower.includes('only workspace administrators') ||
    lower.includes('unauthorized') ||
    lower.includes('permission denied') ||
    lower.includes('row-level security') ||
    lower.includes('jwt')
  ) {
    return {
      kind: 'permission_denied',
      message: 'You do not have permission to perform this accountability action.',
    };
  }

  if (lower.includes('assigned team member') || lower.includes('only the assigned')) {
    return {
      kind: 'permission_denied',
      message: 'Only the assigned team member or an administrator can submit a delay explanation.',
    };
  }

  if (lower.includes('completed or cancelled')) {
    return {
      kind: 'validation',
      message: 'Completed or cancelled items are locked and cannot receive delay revisions.',
    };
  }

  if (lower.includes('later than current due date')) {
    return {
      kind: 'validation',
      message: 'The revised date must be strictly after the current due date.',
    };
  }

  if (lower.includes('later than original deadline')) {
    return {
      kind: 'validation',
      message: 'The revised date must be strictly after the original deadline.',
    };
  }

  if (lower.includes('cannot be in the past')) {
    return {
      kind: 'validation',
      message: 'The revised date cannot be in the past.',
    };
  }

  if (lower.includes('already been excused')) {
    return {
      kind: 'conflict',
      message: 'This delay event has already been excused.',
    };
  }

  if (lower.includes('already been reversed')) {
    return {
      kind: 'conflict',
      message: 'This score entry has already been reversed.',
    };
  }

  if (lower.includes('cannot reverse a reversal')) {
    return {
      kind: 'validation',
      message: 'A reversal entry cannot be reversed again.',
    };
  }

  if (lower.includes('idempotency key')) {
    return {
      kind: 'conflict',
      message: 'This adjustment request was already submitted with a different payload.',
    };
  }

  if (
    lower.includes('network') ||
    lower.includes('failed to fetch') ||
    lower.includes('timeout') ||
    lower.includes('fetch')
  ) {
    return {
      kind: 'network',
      message: 'Network error while contacting the server. Please check your connection and try again.',
    };
  }

  return {
    kind: 'unknown',
    message: 'Unable to complete this accountability action. Please try again.',
  };
}

/**
 * Strictly parse notification deep-link targets into safe internal app routes.
 * Never navigates to arbitrary or foreign URLs.
 */
export function parseNotificationRoute(
  actionUrl?: string | null,
  entityType?: string | null,
  entityId?: string | null
): string | null {
  if (actionUrl) {
    const match = ITEM_HASH_URL_REGEX.exec(actionUrl.trim());
    if (match) {
      return `/items/${match[1]}`;
    }
  }
  if (entityType === 'item' && entityId && UUID_REGEX.test(entityId.trim())) {
    return `/items/${entityId.trim()}`;
  }
  return null;
}

/** Build the ONLY allowed update payload for `public.notifications` (enforced by trg_protect_notification_fields). */
export function buildNotificationReadPatch(nowIso: string = new Date().toISOString()): {
  read: true;
  read_at: string;
} {
  return { read: true, read_at: nowIso };
}

/** Format visible demo-mode write feedback. */
export function formatDemoWriteNotice(actionSummary: string): string {
  return `DEMO — not saved: ${actionSummary}`;
}

export type ItemDelayBadge = 'OVERDUE' | 'DELAYED' | 'EXCUSED';

/** Determine delayed-task indicator badge for Calendar/Board/Drawer cards without altering on-track items. */
export function getItemDelayBadge(
  item: {
    status: string;
    dueDate?: string | null;
    isOverdue?: boolean;
    isExcused?: boolean;
    delayEventCount?: number;
  },
  todayUtc: string = getTodayUtcDate()
): ItemDelayBadge | null {
  if (item.isExcused) return 'EXCUSED';
  const isLocked = LOCKED_ITEM_STATUSES.has(item.status);
  const overdue =
    !isLocked &&
    (item.isOverdue === true || Boolean(item.dueDate && isValidIsoDate(item.dueDate) && todayUtc > item.dueDate));
  if (overdue) return 'OVERDUE';
  if ((item.delayEventCount ?? 0) > 0) return 'DELAYED';
  return null;
}

export type DelayHistoryTimelineItem =
  | { kind: 'event'; timestamp: string | null; sortMs: number; record: DelayEventRecord }
  | { kind: 'revision'; timestamp: string | null; sortMs: number; record: DelayRevisionRecord }
  | { kind: 'excuse'; timestamp: string | null; sortMs: number; record: DelayExcuseRecord };

const HISTORY_KIND_RANK: Record<DelayHistoryTimelineItem['kind'], number> = {
  excuse: 0,
  revision: 1,
  event: 2,
};

function parseTimestampMs(ts?: string | null): number {
  if (!ts) return -1;
  const ms = Date.parse(ts);
  return Number.isNaN(ms) ? -1 : ms;
}

/**
 * Merge delay events, revisions, and excuses into one deterministic chronological list (newest first).
 * Missing/invalid timestamps sort safely to the end without inventing dates.
 */
export function mergeChronologicalDelayHistory(
  events: DelayEventRecord[],
  revisions: DelayRevisionRecord[],
  excuses: DelayExcuseRecord[]
): DelayHistoryTimelineItem[] {
  const combined: DelayHistoryTimelineItem[] = [
    ...events.map((record) => ({
      kind: 'event' as const,
      timestamp: record.detected_at || null,
      sortMs: parseTimestampMs(record.detected_at),
      record,
    })),
    ...revisions.map((record) => ({
      kind: 'revision' as const,
      timestamp: record.created_at || null,
      sortMs: parseTimestampMs(record.created_at),
      record,
    })),
    ...excuses.map((record) => ({
      kind: 'excuse' as const,
      timestamp: record.created_at || null,
      sortMs: parseTimestampMs(record.created_at),
      record,
    })),
  ];

  return combined.sort((a, b) => {
    if (b.sortMs !== a.sortMs) return b.sortMs - a.sortMs;
    const rankDiff = HISTORY_KIND_RANK[a.kind] - HISTORY_KIND_RANK[b.kind];
    if (rankDiff !== 0) return rankDiff;
    return a.record.id.localeCompare(b.record.id);
  });
}
