export type WorkState =
  | 'pending'
  | 'completed_ontime'
  | 'completed_late'
  | 'overdue'
  | 'cancelled';

export type PerformancePeriod = 'all' | 'this_month' | 'last_30_days';

export type FetchErrorKind = 'schema_missing' | 'permission_denied' | 'network';

export type FetchClassification =
  | FetchErrorKind
  | 'empty'
  | 'partial'
  | 'ok';

export interface PerformanceViewerAuth {
  isDemoMode: boolean;
  isAdmin: boolean;
  isEditor: boolean;
  isReviewer: boolean;
  userId?: string | null;
}

export interface SummaryLikeRow {
  item_id: string;
  title: string;
  status: string;
  assignee_id: string | null;
  due_date?: string | null;
  original_due_date?: string | null;
  completed_at?: string | null;
  cancelled_at?: string | null;
  is_completed?: boolean;
  is_cancelled?: boolean;
  is_overdue?: boolean;
  delay_event_count?: number;
  revision_count?: number;
  is_excused?: boolean;
  needs_delay_explanation?: boolean;
  latest_detected_at?: string | null;
  latest_delay_reason?: string | null;
  latest_revised_due_date?: string | null;
  post_date?: string | null;
  created_at?: string | null;
}

export interface MemberLikeRow {
  id: string;
  full_name: string;
  role: string;
  avatar_initials: string;
  avatar_url?: string | null;
  is_active?: boolean | null;
}

export interface ScoreTotalLikeRow {
  member_id: string;
  total_score: number;
  ledger_entry_count: number;
  last_scored_at: string | null;
}

export interface LeadActivityLike {
  author?: string;
  action?: string;
  type?: string;
}

export interface LeadScoreLikeRow {
  id: string;
  owner_id: string | null;
  status: string;
  follow_up?: string | null;
  lead_date?: string | null;
  created_at?: string | null;
  activity_log?: LeadActivityLike[] | null;
}

export interface CalendarItemLikeRow {
  id: string;
  created_by: string;
  assignee_id?: string | null;
  status: string;
  post_date?: string | null;
  created_at?: string | null;
}

export interface LedgerEntryLikeRow {
  id: string;
  event_id: string;
  member_id: string;
  item_id: string | null;
  delay_event_id: string | null;
  entry_type: 'penalty' | 'reversal' | 'adjustment' | 'reward' | string;
  point_delta: number;
  reason: string;
  source_event_type: string;
  reversal_of_id?: string | null;
  created_at: string;
}

/** Collect IDs of ledger entries that already have a compensating reversal entry. */
export function getReversedLedgerIds(entries: LedgerEntryLikeRow[]): Set<string> {
  const reversedIds = new Set<string>();
  for (const entry of entries) {
    if (entry.entry_type === 'reversal' && entry.reversal_of_id) {
      reversedIds.add(entry.reversal_of_id);
    }
  }
  return reversedIds;
}

/** Check whether a ledger entry is eligible for admin reversal in the UI (DB RPC remains authoritative). */
export function isLedgerEntryReversible(
  entry: LedgerEntryLikeRow,
  reversedIds: Set<string>
): boolean {
  return entry.entry_type !== 'reversal' && !reversedIds.has(entry.id);
}

export interface MemberScorecard {
  memberId: string;
  fullName: string;
  role: string;
  avatarInitials: string;
  avatarUrl: string | null;
  isActive: boolean;
  pendingCount: number;
  completedCount: number;
  onTimeCount: number;
  lateCount: number;
  overdueCount: number | null;
  cancelledCount: number;
  onTimeRatePct: number | null;
  deliveryScore: number | null;
  leadScore: number | null;
  leadsAddedCount: number;
  leadsManagedCount: number;
  leadsOverdueCount: number;
  strategistScore: number | null;
  calendarItemsCreated: number;
  calendarItemsReady: number;
  totalScore: number | null;
  scoreVisibility: 'visible' | 'private' | 'hidden';
  lastScoredAt: string | null;
}

export interface TeamPerformanceOverview {
  totalTrackedItems: number;
  pendingCount: number;
  completedCount: number;
  onTimeCount: number;
  lateCount: number;
  overdueCount: number | null;
  cancelledCount: number;
  teamOnTimeRatePct: number | null;
  teamScoreTotal: number | null;
  teamScoreVisibility: 'visible' | 'hidden';
}

export interface HistoricalPeriodBucket {
  periodKey: string;
  label: string;
  onTimeCount: number;
  lateOrOverdueCount: number;
  netPointDelta: number | null;
  entryCount: number;
}

const COMPLETED_STATUSES = new Set(['Approved', 'Scheduled', 'Posted']);
const KOLKATA_TZ = 'Asia/Kolkata';

const kolkataDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: KOLKATA_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const kolkataMonthLabelFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: KOLKATA_TZ,
  month: 'short',
  year: 'numeric',
});

/** Format a Date into YYYY-MM-DD in Asia/Kolkata timezone. */
export function getKolkataDateString(now: Date = new Date()): string {
  return kolkataDateFormatter.format(now);
}

/** Shift a YYYY-MM-DD calendar date by deltaDays without local-DST drift. */
function shiftCalendarDate(yyyyMmDd: string, deltaDays: number): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

/** Compute inclusive [startDate, endDate] YYYY-MM-DD bounds in Asia/Kolkata. */
export function getPeriodBoundsKolkata(
  period: PerformancePeriod,
  now: Date = new Date()
): { startDate: string | null; endDate: string } {
  const today = getKolkataDateString(now);
  if (period === 'this_month') {
    return { startDate: `${today.slice(0, 7)}-01`, endDate: today };
  }
  if (period === 'last_30_days') {
    return { startDate: shiftCalendarDate(today, -29), endDate: today };
  }
  return { startDate: null, endDate: today };
}

/** Convert an ISO timestamp or YYYY-MM-DD date string to YYYY-MM-DD in Asia/Kolkata. */
export function toKolkataDate(dateOrIso: string | null | undefined): string | null {
  if (!dateOrIso) return null;
  const trimmed = dateOrIso.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return kolkataDateFormatter.format(parsed);
}

/** Check whether a date or timestamp falls within the selected Asia/Kolkata period. */
export function isDateInPeriod(
  dateOrIso: string | null | undefined,
  period: PerformancePeriod,
  now: Date = new Date()
): boolean {
  if (period === 'all') return true;
  const day = toKolkataDate(dateOrIso);
  if (!day) return false;
  const { startDate, endDate } = getPeriodBoundsKolkata(period, now);
  if (startDate && day < startDate) return false;
  return day <= endDate;
}

/**
 * Filter a summary row for the selected Asia/Kolkata period.
 * Undated open items (active pending items with no deadline/post/completed/detected date)
 * are always included so they never silently disappear from pending counts without inventing a date.
 */
export function isSummaryInPeriod(
  row: SummaryLikeRow,
  period: PerformancePeriod,
  now: Date = new Date()
): boolean {
  if (period === 'all') return true;
  const refDate =
    row.completed_at ||
    row.latest_detected_at ||
    row.original_due_date ||
    row.due_date ||
    row.post_date;
  if (!refDate) {
    const isCancelled = row.is_cancelled === true || row.status === 'Cancelled';
    const isCompleted = row.is_completed === true || COMPLETED_STATUSES.has(row.status);
    return !isCancelled && !isCompleted;
  }
  return isDateInPeriod(refDate, period, now);
}

/**
 * Mutually exclusive item work-state classifier.
 * Evaluates completion strictly against `original_due_date` (UTC date) and `delay_event_count`,
 * so submitting a revised deadline never erases original-deadline accountability.
 */
export function classifyItemWorkState(
  row: SummaryLikeRow,
  todayUtc: string = new Date().toISOString().slice(0, 10)
): WorkState {
  const isCancelled = row.is_cancelled === true || row.status === 'Cancelled';
  if (isCancelled) return 'cancelled';

  const isCompleted = row.is_completed === true || COMPLETED_STATUSES.has(row.status);
  if (isCompleted) {
    const orig = row.original_due_date || null;
    if (!orig) {
      // No-deadline completed items still count as completed work, never late,
      // and are excluded from the on-time delivery rate denominator.
      return 'completed_ontime';
    }
    const completedUtc = row.completed_at ? row.completed_at.slice(0, 10) : null;
    const delayCount = row.delay_event_count ?? 0;
    if (delayCount > 0 || (completedUtc !== null && completedUtc > orig)) {
      return 'completed_late';
    }
    return 'completed_ontime';
  }

  const isOverdue =
    row.is_overdue === true ||
    Boolean(row.due_date && todayUtc > row.due_date);
  if (isOverdue) return 'overdue';

  return 'pending';
}

/**
 * On-time delivery rate: completed_ontime / (completed_ontime + completed_late + overdue).
 * Returns null (displayed as "—") when denominator is 0.
 */
export function computeOnTimeRatePct(
  onTimeCount: number,
  lateCount: number,
  overdueCount: number
): number | null {
  const denom = onTimeCount + lateCount + overdueCount;
  if (denom <= 0) return null;
  return Math.round((onTimeCount / denom) * 100);
}

/** Classify a Supabase/PostgREST error into schema_missing, permission_denied, or network. */
export function classifyFetchError(err: unknown): FetchErrorKind {
  if (!err || typeof err !== 'object') {
    const msg = typeof err === 'string' ? err.toLowerCase() : '';
    if (msg.includes('permission') || msg.includes('rls') || msg.includes('jwt')) {
      return 'permission_denied';
    }
    if (msg.includes('does not exist') || msg.includes('schema cache')) {
      return 'schema_missing';
    }
    return 'network';
  }

  const rec = err as { code?: unknown; status?: unknown; message?: unknown; details?: unknown };
  const code = typeof rec.code === 'string' ? rec.code : '';
  const status = typeof rec.status === 'number' ? rec.status : 0;
  const text = `${typeof rec.message === 'string' ? rec.message : ''} ${typeof rec.details === 'string' ? rec.details : ''}`.toLowerCase();

  if (
    code === 'PGRST205' ||
    code === '42P01' ||
    code === '42703' ||
    text.includes('schema cache') ||
    text.includes('does not exist')
  ) {
    return 'schema_missing';
  }

  if (
    code === '42501' ||
    code === 'PGRST301' ||
    status === 401 ||
    status === 403 ||
    text.includes('permission denied') ||
    text.includes('row-level security') ||
    text.includes('jwt')
  ) {
    return 'permission_denied';
  }

  return 'network';
}

/** Classify aggregate fetch outcome across accountability, score, and fallback item queries. */
export function classifyFetchState(input: {
  error?: unknown;
  isPartial?: boolean;
  itemCount: number;
}): FetchClassification {
  if (input.error) return classifyFetchError(input.error);
  if (input.isPartial) return 'partial';
  if (input.itemCount === 0) return 'empty';
  return 'ok';
}

/** Request sequencer preventing stale out-of-order async responses from overwriting state. */
export function createRequestSequencer() {
  let currentId = 0;
  return {
    next(): number {
      currentId += 1;
      return currentId;
    },
    isLatest(seqId: number): boolean {
      return seqId === currentId;
    },
    invalidate(): void {
      currentId += 1;
    },
  };
}

const TERMINAL_INACTIVE_LEAD_STATUSES = new Set(['Cancelled', 'Lost', 'Wrong data']);

function doesAuthorMatchMember(
  author: string | undefined,
  member: { id: string; full_name?: string }
): boolean {
  const raw = (author || '').trim().toLowerCase();
  if (!raw) return false;
  if (raw === member.id.toLowerCase()) return true;
  const full = (member.full_name || '').trim().toLowerCase();
  if (!full) return false;
  if (raw === full) return true;
  const authorFirst = raw.split(/\s+/)[0];
  const memberFirst = full.split(/\s+/)[0];
  return Boolean(authorFirst && memberFirst && authorFirst === memberFirst);
}

/**
 * Compute Lead Management score for a member based on who entered, assigned, or updated leads
 * (via `activity_log` author) rather than passively awarding points to the assigned owner.
 */
export function computeLeadManagementScore(
  memberOrId: string | { id: string; full_name?: string },
  leads: LeadScoreLikeRow[],
  todayKolkata: string = getKolkataDateString()
): {
  leadScore: number;
  leadsAddedCount: number;
  leadsManagedCount: number;
  leadsOverdueCount: number;
} {
  const member = typeof memberOrId === 'string' ? { id: memberOrId, full_name: '' } : memberOrId;
  let leadsAddedCount = 0;
  let leadsManagedCount = 0;
  let leadsClosedCount = 0;
  let leadsOverdueCount = 0;

  for (const lead of leads) {
    const log = Array.isArray(lead.activity_log) ? lead.activity_log : [];
    const createdEntry = log.find(
      (e) => typeof e.action === 'string' && e.action.startsWith('Lead created')
    );

    const isCreator = createdEntry
      ? doesAuthorMatchMember(createdEntry.author, member)
      : lead.owner_id === member.id;

    if (isCreator) {
      leadsAddedCount += 1;
    }

    const assignedAtCreationByMember = Boolean(
      createdEntry &&
        typeof createdEntry.action === 'string' &&
        createdEntry.action.includes('assigned to') &&
        doesAuthorMatchMember(createdEntry.author, member)
    );

    const hasUpdateByMember = log.some((e) => {
      if (typeof e.action === 'string' && e.action.startsWith('Lead created')) return false;
      return doesAuthorMatchMember(e.author, member);
    });

    const isLegacyManagedByOwner =
      log.length === 0 &&
      lead.owner_id === member.id &&
      (Boolean(lead.follow_up?.trim()) ||
        lead.status === 'Qualified' ||
        lead.status === 'Call booked' ||
        lead.status === 'Closed');

    const didManageOrAssign = assignedAtCreationByMember || hasUpdateByMember || isLegacyManagedByOwner;
    if (didManageOrAssign) {
      leadsManagedCount += 1;
    }

    if (lead.status === 'Closed') {
      const closedEntry = log.find(
        (e) => typeof e.action === 'string' && e.action.includes('to Closed')
      );
      const isCloser = closedEntry
        ? doesAuthorMatchMember(closedEntry.author, member)
        : lead.owner_id === member.id;
      if (isCloser) {
        leadsClosedCount += 1;
      }
      continue;
    }

    if (TERMINAL_INACTIVE_LEAD_STATUSES.has(lead.status)) {
      continue;
    }

    const followUp = lead.follow_up ? lead.follow_up.trim() : '';
    const responsibleForOverdue = lead.owner_id ? lead.owner_id === member.id : isCreator;
    if (responsibleForOverdue && followUp && followUp < todayKolkata) {
      leadsOverdueCount += 1;
    }
  }

  const leadScore =
    leadsAddedCount * 5 +
    leadsManagedCount * 5 +
    leadsClosedCount * 15 -
    leadsOverdueCount * 5;

  return {
    leadScore,
    leadsAddedCount,
    leadsManagedCount,
    leadsOverdueCount,
  };
}

/** Compute Strategist Content Calendar score (applies only to admin/Strategist role). */
export function computeStrategistCalendarScore(
  memberId: string,
  role: string,
  calendarItems: CalendarItemLikeRow[]
): {
  strategistScore: number | null;
  calendarItemsCreated: number;
  calendarItemsReady: number;
} {
  if (role !== 'admin') {
    return {
      strategistScore: null,
      calendarItemsCreated: 0,
      calendarItemsReady: 0,
    };
  }

  let calendarItemsCreated = 0;
  let calendarItemsReady = 0;
  for (const item of calendarItems) {
    if (item.created_by !== memberId) continue;
    calendarItemsCreated += 1;
    if (COMPLETED_STATUSES.has(item.status)) {
      calendarItemsReady += 1;
    }
  }

  return {
    strategistScore: calendarItemsCreated * 5 + calendarItemsReady * 3,
    calendarItemsCreated,
    calendarItemsReady,
  };
}

/**
 * Compute per-member scorecards in stable alphabetical order (never ranked/sorted by score).
 * Enforces role-based score privacy ("Private" = null for teammates when viewer is editor,
 * hidden for reviewers, and unavailable = null when G1a objects are missing).
 */
export function computeMemberScorecards(
  members: MemberLikeRow[],
  summaries: SummaryLikeRow[],
  scoreTotals: ScoreTotalLikeRow[],
  viewerAuth: PerformanceViewerAuth,
  options: {
    accountabilityAvailable?: boolean;
    todayUtc?: string;
    todayKolkata?: string;
    leads?: LeadScoreLikeRow[];
    calendarItems?: CalendarItemLikeRow[];
  } = {}
): MemberScorecard[] {
  const {
    accountabilityAvailable = true,
    todayUtc,
    todayKolkata = getKolkataDateString(),
    leads = [],
    calendarItems = [],
  } = options;
  const scoreMap = new Map(scoreTotals.map((s) => [s.member_id, s]));

  const sortedMembers = [...members].sort((a, b) =>
    a.full_name.localeCompare(b.full_name, 'en', { sensitivity: 'base' })
  );

  return sortedMembers.map((m) => {
    const memberItems = summaries.filter((s) => s.assignee_id === m.id);
    let pendingCount = 0;
    let completedCount = 0;
    let deadlineOnTimeCount = 0;
    let lateCount = 0;
    let overdueCount = 0;
    let cancelledCount = 0;

    for (const row of memberItems) {
      const state = classifyItemWorkState(row, todayUtc);
      if (state === 'cancelled') {
        cancelledCount += 1;
      } else if (state === 'completed_ontime') {
        completedCount += 1;
        if (row.original_due_date) deadlineOnTimeCount += 1;
      } else if (state === 'completed_late') {
        completedCount += 1;
        lateCount += 1;
      } else if (state === 'overdue') {
        overdueCount += 1;
      } else {
        pendingCount += 1;
      }
    }

    const canSeeAllScores = viewerAuth.isDemoMode || viewerAuth.isAdmin;
    const isOwnCard = Boolean(viewerAuth.userId && m.id === viewerAuth.userId);
    const canSeeThisScore = canSeeAllScores || (viewerAuth.isEditor && isOwnCard);

    let scoreVisibility: MemberScorecard['scoreVisibility'] = 'hidden';
    if (viewerAuth.isReviewer || (!canSeeAllScores && !viewerAuth.isEditor)) {
      scoreVisibility = 'hidden';
    } else if (canSeeThisScore) {
      scoreVisibility = 'visible';
    } else {
      scoreVisibility = 'private';
    }

    const totalRow = scoreMap.get(m.id);
    const leadStats = computeLeadManagementScore(m, leads, todayKolkata);
    const strategistStats = computeStrategistCalendarScore(m.id, m.role, calendarItems);

    const canRevealScore = accountabilityAvailable && scoreVisibility === 'visible';
    const deliveryScore = canRevealScore ? (totalRow?.total_score ?? 0) : null;
    const leadScore = canRevealScore ? leadStats.leadScore : null;
    const strategistScore = canRevealScore ? strategistStats.strategistScore : null;
    const totalScore = canRevealScore
      ? (deliveryScore ?? 0) + (leadScore ?? 0) + (strategistScore ?? 0)
      : null;

    return {
      memberId: m.id,
      fullName: m.full_name,
      role: m.role,
      avatarInitials: m.avatar_initials || m.full_name.slice(0, 2).toUpperCase(),
      avatarUrl: m.avatar_url ?? null,
      isActive: m.is_active !== false,
      pendingCount,
      completedCount,
      onTimeCount: deadlineOnTimeCount,
      lateCount,
      overdueCount: accountabilityAvailable ? overdueCount : null,
      cancelledCount,
      onTimeRatePct: accountabilityAvailable
        ? computeOnTimeRatePct(deadlineOnTimeCount, lateCount, overdueCount)
        : null,
      deliveryScore,
      leadScore,
      leadsAddedCount: canRevealScore ? leadStats.leadsAddedCount : 0,
      leadsManagedCount: canRevealScore ? leadStats.leadsManagedCount : 0,
      leadsOverdueCount: canRevealScore ? leadStats.leadsOverdueCount : 0,
      strategistScore,
      calendarItemsCreated: canRevealScore ? strategistStats.calendarItemsCreated : 0,
      calendarItemsReady: canRevealScore ? strategistStats.calendarItemsReady : 0,
      totalScore,
      scoreVisibility,
      lastScoredAt: canRevealScore ? (totalRow?.last_scored_at ?? null) : null,
    };
  });
}

/** Aggregate studio-wide team overview metrics across all summaries and scorecards. */
export function computeTeamOverview(
  scorecards: MemberScorecard[],
  summaries: SummaryLikeRow[],
  viewerAuth: PerformanceViewerAuth,
  options: { accountabilityAvailable?: boolean; todayUtc?: string } = {}
): TeamPerformanceOverview {
  const { accountabilityAvailable = true, todayUtc } = options;

  let pendingCount = 0;
  let completedCount = 0;
  let deadlineOnTimeCount = 0;
  let lateCount = 0;
  let overdueCount = 0;
  let cancelledCount = 0;

  for (const row of summaries) {
    const state = classifyItemWorkState(row, todayUtc);
    if (state === 'cancelled') {
      cancelledCount += 1;
    } else if (state === 'completed_ontime') {
      completedCount += 1;
      if (row.original_due_date) deadlineOnTimeCount += 1;
    } else if (state === 'completed_late') {
      completedCount += 1;
      lateCount += 1;
    } else if (state === 'overdue') {
      overdueCount += 1;
    } else {
      pendingCount += 1;
    }
  }

  const canSeeTeamScore = viewerAuth.isDemoMode || viewerAuth.isAdmin;
  const teamScoreTotal =
    accountabilityAvailable && canSeeTeamScore
      ? scorecards.reduce((sum, sc) => sum + (sc.totalScore ?? 0), 0)
      : null;

  return {
    totalTrackedItems: pendingCount + completedCount + overdueCount,
    pendingCount,
    completedCount,
    onTimeCount: deadlineOnTimeCount,
    lateCount,
    overdueCount: accountabilityAvailable ? overdueCount : null,
    cancelledCount,
    teamOnTimeRatePct: accountabilityAvailable
      ? computeOnTimeRatePct(deadlineOnTimeCount, lateCount, overdueCount)
      : null,
    teamScoreTotal,
    teamScoreVisibility: canSeeTeamScore ? 'visible' : 'hidden',
  };
}

/** Build monthly historical performance buckets (Asia/Kolkata) for delivery & score trends. */
export function buildHistoricalPerformance(
  ledgerEntries: LedgerEntryLikeRow[],
  summaries: SummaryLikeRow[],
  viewerAuth: PerformanceViewerAuth,
  todayUtc?: string
): HistoricalPeriodBucket[] {
  const canSeeScores = !viewerAuth.isReviewer && (viewerAuth.isDemoMode || viewerAuth.isAdmin || viewerAuth.isEditor);
  const buckets = new Map<string, HistoricalPeriodBucket>();

  const ensureBucket = (periodKey: string): HistoricalPeriodBucket => {
    const existing = buckets.get(periodKey);
    if (existing) return existing;
    const [y, m] = periodKey.split('-').map(Number);
    const label = kolkataMonthLabelFormatter.format(new Date(Date.UTC(y, m - 1, 15)));
    const created: HistoricalPeriodBucket = {
      periodKey,
      label,
      onTimeCount: 0,
      lateOrOverdueCount: 0,
      netPointDelta: canSeeScores ? 0 : null,
      entryCount: 0,
    };
    buckets.set(periodKey, created);
    return created;
  };

  for (const row of summaries) {
    const state = classifyItemWorkState(row, todayUtc);
    if (state === 'cancelled' || state === 'pending') continue;
    const refDate =
      row.completed_at ||
      row.latest_detected_at ||
      row.original_due_date ||
      row.due_date ||
      row.post_date;
    const kolkataDay = toKolkataDate(refDate);
    if (!kolkataDay) continue;
    const bucket = ensureBucket(kolkataDay.slice(0, 7));
    if (state === 'completed_ontime' && row.original_due_date) {
      bucket.onTimeCount += 1;
    } else if (state === 'completed_late' || state === 'overdue') {
      bucket.lateOrOverdueCount += 1;
    }
  }

  if (canSeeScores) {
    for (const entry of ledgerEntries) {
      const kolkataDay = toKolkataDate(entry.created_at);
      if (!kolkataDay) continue;
      const bucket = ensureBucket(kolkataDay.slice(0, 7));
      bucket.netPointDelta = (bucket.netPointDelta ?? 0) + entry.point_delta;
      bucket.entryCount += 1;
    }
  }

  return Array.from(buckets.values()).sort((a, b) => a.periodKey.localeCompare(b.periodKey));
}
