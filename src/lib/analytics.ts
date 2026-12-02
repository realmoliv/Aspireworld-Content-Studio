import {
  classifyItemWorkState,
  getKolkataDateString,
  toKolkataDate,
  type MemberLikeRow,
  type SummaryLikeRow,
} from './performance.ts';

export type AnalyticsRangePreset =
  | 'this_iso_week'
  | 'last_4_iso_weeks'
  | 'this_month'
  | 'last_3_months'
  | 'all_time'
  | 'custom';

export type TrendGranularity = 'iso_week' | 'month';

export type MetricStatus =
  | 'ok'
  | 'na_zero_denominator'
  | 'partial_data'
  | 'unavailable_historical'
  | 'missing_source';

export interface MetricResult<T> {
  status: MetricStatus;
  value: T | null;
  reason?: string;
  denominator?: number;
  excludedCount?: number;
}

export interface DateRangeBounds {
  startDate: string | null;
  endDate: string;
}

export interface OriginalDeadlineDeliveryMetrics {
  onTimeCount: number;
  lateCompletedCount: number;
  eligibleCompletedCount: number;
  onTimeRatePct: MetricResult<number>;
  lateCompletionRatePct: MetricResult<number>;
  averageDelayDays: MetricResult<number>;
  missingOriginalDeadlineCount: number;
  missingCompletionTimestampCount: number;
}

export interface RevisedDeadlineDeliveryMetrics {
  revisedItemCount: number;
  eligibleRevisedCompletedCount: number;
  completedOnRevisedCount: number;
  completedAfterRevisedCount: number;
  onTimeVsRevisedRatePct: MetricResult<number>;
  lateVsRevisedRatePct: MetricResult<number>;
  preOverdueLimitationDisclosed: true;
}

export interface ActiveOverdueMetrics {
  overdueCount: MetricResult<number>;
  eligibleActiveWithDeadlineCount: number;
  overdueRatePct: MetricResult<number>;
}

export interface ExcusedDelayMetrics {
  excusedItemCount: number;
  excusedCompletedCount: number;
  excusedActiveOverdueCount: number;
}

export interface DeliveryMetrics {
  totalNonCancelled: number;
  completedCount: number;
  pendingActiveCount: number;
  cancelledCount: number;
  originalDeadline: OriginalDeadlineDeliveryMetrics;
  revisedDeadline: RevisedDeadlineDeliveryMetrics;
  activeOverdue: ActiveOverdueMetrics;
  excused: ExcusedDelayMetrics;
}

export interface AnalyticsTrendBucket {
  bucketKey: string;
  label: string;
  createdCount: number;
  completedCount: number;
  onTimeCount: number;
  lateCompletedCount: number;
  completionRatioPct: MetricResult<number>;
  originalOnTimeRatePct: MetricResult<number>;
}

export interface AnalyticsTrendsResult {
  granularity: TrendGranularity;
  buckets: AnalyticsTrendBucket[];
  missingCreatedAtCount: number;
  missingCompletedAtCount: number;
  historicalBacklog: MetricResult<null>;
  historicalOverdue: MetricResult<null>;
}

export interface WorkloadMemberRow {
  memberId: string;
  fullName: string;
  role: string;
  avatarInitials: string;
  avatarUrl: string | null;
  assignedTotal: number;
  completedCount: number;
  pendingCount: number;
  overdueCount: MetricResult<number>;
  overdueRatePct: MetricResult<number>;
  activeCount: number;
  activeSharePct: MetricResult<number>;
  onTimeRatePct: MetricResult<number>;
}

export interface StatusBottleneckRow {
  status: string;
  activeCount: number;
  overdueCount: MetricResult<number>;
  sharePct: MetricResult<number>;
}

export interface WorkloadAnalyticsResult {
  snapshotNote: 'current_snapshot_only';
  memberRows: WorkloadMemberRow[];
  bottlenecksByStatus: StatusBottleneckRow[];
  teamActiveTotal: number;
  teamPendingTotal: number;
  teamOverdueTotal: MetricResult<number>;
  historicalWorkload: MetricResult<null>;
}

export interface PeriodMetricComparison<T> {
  supported: boolean;
  current: MetricResult<T>;
  previous: MetricResult<T>;
  delta: MetricResult<T>;
}

export interface PeriodComparisonSummary {
  currentBounds: DateRangeBounds;
  previousBounds: DateRangeBounds | null;
  created: PeriodMetricComparison<number>;
  completed: PeriodMetricComparison<number>;
  originalOnTimeRatePct: PeriodMetricComparison<number>;
  historicalBacklog: MetricResult<null>;
  historicalOverdue: MetricResult<null>;
  historicalWorkload: MetricResult<null>;
}

const COMPLETED_STATUSES = new Set(['Approved', 'Scheduled', 'Posted']);
const SHORT_DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: '2-digit',
  month: 'short',
});
const MONTH_LABEL_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  year: 'numeric',
});

function metricOk<T>(value: T, denominator?: number, excludedCount?: number): MetricResult<T> {
  return {
    status: 'ok',
    value,
    ...(denominator !== undefined ? { denominator } : {}),
    ...(excludedCount !== undefined ? { excludedCount } : {}),
  };
}

function metricUnavailable<T>(
  status: Exclude<MetricStatus, 'ok'>,
  reason: string,
  excludedCount?: number
): MetricResult<T> {
  return {
    status,
    value: null,
    reason,
    ...(excludedCount !== undefined ? { excludedCount } : {}),
  };
}

/** Strict YYYY-MM-DD calendar validation (rejects impossible dates like 2026-02-30 or 2027-02-29). */
export function isStrictCalendarIso(dateStr?: string | null): boolean {
  if (!dateStr || typeof dateStr !== 'string') return false;
  const trimmed = dateStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Convert a TIMESTAMPTZ string (UTC or offset) or strict YYYY-MM-DD DATE string
 * into a UTC calendar date (`YYYY-MM-DD`), returning null for invalid or impossible inputs.
 * Never passes YYYY-MM-DD strings through local-timezone Date parsing.
 */
export function toUtcCalendarDate(input?: string | null): string | null {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return isStrictCalendarIso(trimmed) ? trimmed : null;
  }

  // Require an explicit time component for timestamps so malformed date strings are rejected
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(trimmed)) {
    return null;
  }
  const datePart = trimmed.slice(0, 10);
  if (!isStrictCalendarIso(datePart)) {
    return null;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

export function shiftCalendarIso(yyyyMmDd: string, deltaDays: number): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

export function diffCalendarDays(laterIso: string, earlierIso: string): number {
  const [y1, m1, d1] = laterIso.split('-').map(Number);
  const [y2, m2, d2] = earlierIso.split('-').map(Number);
  return Math.round((Date.UTC(y1, m1 - 1, d1) - Date.UTC(y2, m2 - 1, d2)) / 86_400_000);
}

/** Return Monday (YYYY-MM-DD) of the ISO week containing `yyyyMmDd` without local-TZ drift. */
export function getWeekStartMonday(yyyyMmDd: string): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const offsetToMonday = dow === 0 ? -6 : 1 - dow;
  return shiftCalendarIso(yyyyMmDd, offsetToMonday);
}

/** Compute ISO-8601 week key (`YYYY-Www`) handling year-boundary weeks accurately. */
export function getIsoWeekKey(yyyyMmDd: string): string {
  const monday = getWeekStartMonday(yyyyMmDd);
  const thursday = shiftCalendarIso(monday, 3);
  const isoYear = Number(thursday.slice(0, 4));
  const jan4 = `${isoYear}-01-04`;
  const week1Monday = getWeekStartMonday(jan4);
  const weekNum = Math.floor(diffCalendarDays(monday, week1Monday) / 7) + 1;
  return `${isoYear}-W${String(weekNum).padStart(2, '0')}`;
}

export function getIsoWeekBounds(isoWeekKey: string): DateRangeBounds {
  const match = /^(\d{4})-W(\d{2})$/.exec(isoWeekKey);
  if (!match) {
    const today = getKolkataDateString();
    const mon = getWeekStartMonday(today);
    return { startDate: mon, endDate: shiftCalendarIso(mon, 6) };
  }
  const isoYear = Number(match[1]);
  const weekNum = Number(match[2]);
  const week1Monday = getWeekStartMonday(`${isoYear}-01-04`);
  const start = shiftCalendarIso(week1Monday, (weekNum - 1) * 7);
  return { startDate: start, endDate: shiftCalendarIso(start, 6) };
}

export function formatShortBucketDate(yyyyMmDd: string): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  return SHORT_DATE_FORMATTER.format(new Date(Date.UTC(y, m - 1, d)));
}

export function formatMonthBucketLabel(yearMonth: string): string {
  const [y, m] = yearMonth.split('-').map(Number);
  return MONTH_LABEL_FORMATTER.format(new Date(Date.UTC(y, m - 1, 1)));
}

export function getAnalyticsRangeBounds(
  preset: AnalyticsRangePreset,
  customStart?: string,
  customEnd?: string,
  now: Date = new Date()
): DateRangeBounds {
  const todayIst = getKolkataDateString(now);

  if (preset === 'this_iso_week') {
    return { startDate: getWeekStartMonday(todayIst), endDate: todayIst };
  }
  if (preset === 'last_4_iso_weeks') {
    const thisMonday = getWeekStartMonday(todayIst);
    return { startDate: shiftCalendarIso(thisMonday, -21), endDate: todayIst };
  }
  if (preset === 'this_month') {
    return { startDate: `${todayIst.slice(0, 7)}-01`, endDate: todayIst };
  }
  if (preset === 'last_3_months') {
    const [y, m] = todayIst.slice(0, 7).split('-').map(Number);
    const startMonth = new Date(Date.UTC(y, m - 3, 1)).toISOString().slice(0, 10);
    return { startDate: startMonth, endDate: todayIst };
  }
  if (preset === 'custom') {
    const s = isStrictCalendarIso(customStart) ? customStart!.trim() : todayIst;
    const e = isStrictCalendarIso(customEnd) ? customEnd!.trim() : todayIst;
    return s <= e ? { startDate: s, endDate: e } : { startDate: e, endDate: s };
  }
  return { startDate: null, endDate: todayIst };
}

export function getPreviousRangeBounds(bounds: DateRangeBounds): DateRangeBounds | null {
  if (!bounds.startDate) return null;
  const spanDays = Math.max(0, diffCalendarDays(bounds.endDate, bounds.startDate));
  const prevEnd = shiftCalendarIso(bounds.startDate, -1);
  const prevStart = shiftCalendarIso(prevEnd, -spanDays);
  return { startDate: prevStart, endDate: prevEnd };
}

export function isKolkataDateInBounds(
  dateOrIso: string | null | undefined,
  bounds: DateRangeBounds
): boolean {
  const day = toKolkataDate(dateOrIso);
  if (!day) return false;
  if (bounds.startDate && day < bounds.startDate) return false;
  return day <= bounds.endDate;
}

export function filterSummariesForAnalyticsRange(
  summaries: SummaryLikeRow[],
  bounds: DateRangeBounds
): SummaryLikeRow[] {
  if (!bounds.startDate) return summaries;
  return summaries.filter((row) => {
    const ref =
      row.completed_at ||
      row.cancelled_at ||
      row.latest_detected_at ||
      row.original_due_date ||
      row.due_date ||
      row.created_at ||
      row.post_date;
    if (!ref) {
      const isCancelled = row.is_cancelled === true || row.status === 'Cancelled';
      const isCompleted = row.is_completed === true || COMPLETED_STATUSES.has(row.status);
      return !isCancelled && !isCompleted;
    }
    return isKolkataDateInBounds(ref, bounds);
  });
}

export function computeDeliveryMetrics(
  summaries: SummaryLikeRow[],
  options: { accountabilityAvailable?: boolean; todayUtc?: string } = {}
): DeliveryMetrics {
  const accountabilityAvailable = options.accountabilityAvailable ?? true;
  const todayUtc = options.todayUtc ?? new Date().toISOString().slice(0, 10);

  let completedCount = 0;
  let pendingActiveCount = 0;
  let cancelledCount = 0;

  let origOnTime = 0;
  let origLateCompleted = 0;
  let missingOrigDeadline = 0;
  let missingCompletedAt = 0;
  let delayDaysSum = 0;
  let delayMeasuredCount = 0;

  let revisedItemCount = 0;
  let revCompletedOnTime = 0;
  let revCompletedLate = 0;

  let overdueActiveCount = 0;
  let eligibleActiveWithDeadlineCount = 0;

  let excusedItemCount = 0;
  let excusedCompletedCount = 0;
  let excusedActiveOverdueCount = 0;

  for (const row of summaries) {
    // Reuse authoritative G3/G1a work-state classification verbatim
    const state = classifyItemWorkState(row, todayUtc);
    if (state === 'cancelled') {
      cancelledCount += 1;
      continue;
    }

    const hasRevisedDeadline =
      (row.revision_count ?? 0) > 0 ||
      Boolean(
        isStrictCalendarIso(row.original_due_date) &&
          isStrictCalendarIso(row.due_date) &&
          row.due_date!.trim() !== row.original_due_date!.trim()
      );
    if (hasRevisedDeadline) revisedItemCount += 1;
    if (row.is_excused) excusedItemCount += 1;

    if (state === 'completed_ontime' || state === 'completed_late') {
      completedCount += 1;
      if (row.is_excused) excusedCompletedCount += 1;

      const completedUtc = toUtcCalendarDate(row.completed_at);
      if (!completedUtc) {
        missingCompletedAt += 1;
        continue;
      }

      if (!isStrictCalendarIso(row.original_due_date)) {
        missingOrigDeadline += 1;
      } else {
        // Original-deadline classification strictly compares completion UTC calendar date <= original_due_date
        const origDue = row.original_due_date!.trim();
        if (completedUtc <= origDue) {
          origOnTime += 1;
        } else {
          origLateCompleted += 1;
          delayDaysSum += diffCalendarDays(completedUtc, origDue);
          delayMeasuredCount += 1;
        }
      }

      if (hasRevisedDeadline && isStrictCalendarIso(row.due_date)) {
        if (completedUtc <= row.due_date!.trim()) revCompletedOnTime += 1;
        else revCompletedLate += 1;
      }
      continue;
    }

    // Active (incomplete, non-cancelled) work: never classify as late completions
    if (isStrictCalendarIso(row.due_date)) {
      eligibleActiveWithDeadlineCount += 1;
    }

    if (accountabilityAvailable && state === 'overdue') {
      overdueActiveCount += 1;
      if (row.is_excused) excusedActiveOverdueCount += 1;
    } else {
      pendingActiveCount += 1;
    }
  }

  const eligibleCompletedCount = origOnTime + origLateCompleted;
  const eligibleRevisedCompletedCount = revCompletedOnTime + revCompletedLate;

  const onTimeRatePct: MetricResult<number> = !accountabilityAvailable
    ? metricUnavailable('partial_data', 'Accountability schema unavailable for deadline evaluation.')
    : eligibleCompletedCount === 0
      ? metricUnavailable(
          'na_zero_denominator',
          'No completed items with valid original deadline and completion timestamp.',
          missingOrigDeadline + missingCompletedAt
        )
      : metricOk(
          Math.round((origOnTime / eligibleCompletedCount) * 100),
          eligibleCompletedCount,
          missingOrigDeadline + missingCompletedAt
        );

  const lateCompletionRatePct: MetricResult<number> = !accountabilityAvailable
    ? metricUnavailable('partial_data', 'Accountability schema unavailable for late completion rate.')
    : eligibleCompletedCount === 0
      ? metricUnavailable(
          'na_zero_denominator',
          'No completed items with valid original deadline and completion timestamp.',
          missingOrigDeadline + missingCompletedAt
        )
      : metricOk(
          Math.round((origLateCompleted / eligibleCompletedCount) * 100),
          eligibleCompletedCount,
          missingOrigDeadline + missingCompletedAt
        );

  const averageDelayDays: MetricResult<number> = !accountabilityAvailable
    ? metricUnavailable('partial_data', 'Accountability schema unavailable for delay calculation.')
    : delayMeasuredCount === 0
      ? metricUnavailable('na_zero_denominator', 'No late completed items with measurable delay.')
      : metricOk(Math.round((delayDaysSum / delayMeasuredCount) * 10) / 10, delayMeasuredCount);

  const onTimeVsRevisedRatePct: MetricResult<number> = !accountabilityAvailable
    ? metricUnavailable('partial_data', 'Accountability schema unavailable for revised deadlines.')
    : eligibleRevisedCompletedCount === 0
      ? metricUnavailable('na_zero_denominator', 'No completed items with revised deadlines.')
      : metricOk(
          Math.round((revCompletedOnTime / eligibleRevisedCompletedCount) * 100),
          eligibleRevisedCompletedCount
        );

  const lateVsRevisedRatePct: MetricResult<number> = !accountabilityAvailable
    ? metricUnavailable('partial_data', 'Accountability schema unavailable for revised deadlines.')
    : eligibleRevisedCompletedCount === 0
      ? metricUnavailable('na_zero_denominator', 'No completed items with revised deadlines.')
      : metricOk(
          Math.round((revCompletedLate / eligibleRevisedCompletedCount) * 100),
          eligibleRevisedCompletedCount
        );

  const overdueCountResult: MetricResult<number> = !accountabilityAvailable
    ? metricUnavailable('partial_data', 'Accountability schema unavailable for overdue detection.')
    : metricOk(overdueActiveCount);

  const overdueRatePct: MetricResult<number> = !accountabilityAvailable
    ? metricUnavailable('partial_data', 'Accountability schema unavailable for overdue rate.')
    : eligibleActiveWithDeadlineCount === 0
      ? metricUnavailable('na_zero_denominator', 'No active items with valid deadlines.')
      : metricOk(
          Math.round((overdueActiveCount / eligibleActiveWithDeadlineCount) * 100),
          eligibleActiveWithDeadlineCount
        );

  return {
    totalNonCancelled: completedCount + overdueActiveCount + pendingActiveCount,
    completedCount,
    pendingActiveCount,
    cancelledCount,
    originalDeadline: {
      onTimeCount: origOnTime,
      lateCompletedCount: origLateCompleted,
      eligibleCompletedCount,
      onTimeRatePct,
      lateCompletionRatePct,
      averageDelayDays,
      missingOriginalDeadlineCount: missingOrigDeadline,
      missingCompletionTimestampCount: missingCompletedAt,
    },
    revisedDeadline: {
      revisedItemCount,
      eligibleRevisedCompletedCount,
      completedOnRevisedCount: revCompletedOnTime,
      completedAfterRevisedCount: revCompletedLate,
      onTimeVsRevisedRatePct,
      lateVsRevisedRatePct,
      preOverdueLimitationDisclosed: true,
    },
    activeOverdue: {
      overdueCount: overdueCountResult,
      eligibleActiveWithDeadlineCount,
      overdueRatePct,
    },
    excused: {
      excusedItemCount,
      excusedCompletedCount,
      excusedActiveOverdueCount,
    },
  };
}

export function buildAnalyticsTrendBuckets(
  summaries: SummaryLikeRow[],
  granularity: TrendGranularity,
  bounds: DateRangeBounds,
  options: { accountabilityAvailable?: boolean } = {}
): AnalyticsTrendsResult {
  const accountabilityAvailable = options.accountabilityAvailable ?? true;
  const bucketMap = new Map<
    string,
    {
      bucketKey: string;
      label: string;
      createdCount: number;
      completedCount: number;
      onTimeCount: number;
      lateCompletedCount: number;
    }
  >();

  let missingCreatedAtCount = 0;
  let missingCompletedAtCount = 0;

  const ensureBucket = (key: string) => {
    const existing = bucketMap.get(key);
    if (existing) return existing;
    const label =
      granularity === 'iso_week'
        ? `${key} (${formatShortBucketDate(getIsoWeekBounds(key).startDate!)})`
        : formatMonthBucketLabel(key);
    const created = {
      bucketKey: key,
      label,
      createdCount: 0,
      completedCount: 0,
      onTimeCount: 0,
      lateCompletedCount: 0,
    };
    bucketMap.set(key, created);
    return created;
  };

  const toBucketKey = (istDate: string): string =>
    granularity === 'iso_week' ? getIsoWeekKey(istDate) : istDate.slice(0, 7);

  for (const row of summaries) {
    if (row.is_cancelled === true || row.status === 'Cancelled') continue;

    if (!row.created_at) {
      missingCreatedAtCount += 1;
    } else if (isKolkataDateInBounds(row.created_at, bounds)) {
      const createdIst = toKolkataDate(row.created_at);
      if (createdIst) {
        ensureBucket(toBucketKey(createdIst)).createdCount += 1;
      }
    }

    const isCompleted = row.is_completed === true || COMPLETED_STATUSES.has(row.status);
    if (isCompleted) {
      const completedUtc = toUtcCalendarDate(row.completed_at);
      if (!completedUtc) {
        missingCompletedAtCount += 1;
      } else if (isKolkataDateInBounds(row.completed_at, bounds)) {
        const completedIst = toKolkataDate(row.completed_at);
        if (completedIst) {
          const bucket = ensureBucket(toBucketKey(completedIst));
          bucket.completedCount += 1;

          if (accountabilityAvailable && isStrictCalendarIso(row.original_due_date)) {
            if (completedUtc <= row.original_due_date!.trim()) bucket.onTimeCount += 1;
            else bucket.lateCompletedCount += 1;
          }
        }
      }
    }
  }

  const buckets: AnalyticsTrendBucket[] = Array.from(bucketMap.values())
    .sort((a, b) => a.bucketKey.localeCompare(b.bucketKey))
    .map((b) => {
      const completionRatioPct: MetricResult<number> =
        b.createdCount > 0
          ? metricOk(Math.round((b.completedCount / b.createdCount) * 100), b.createdCount)
          : metricUnavailable('na_zero_denominator', 'No items created in this bucket.');

      const evalDenom = b.onTimeCount + b.lateCompletedCount;
      const originalOnTimeRatePct: MetricResult<number> = !accountabilityAvailable
        ? metricUnavailable('partial_data', 'Accountability schema unavailable.')
        : evalDenom > 0
          ? metricOk(Math.round((b.onTimeCount / evalDenom) * 100), evalDenom)
          : metricUnavailable('na_zero_denominator', 'No deadline-tracked completions in bucket.');

      return {
        ...b,
        completionRatioPct,
        originalOnTimeRatePct,
      };
    });

  return {
    granularity,
    buckets,
    missingCreatedAtCount,
    missingCompletedAtCount,
    historicalBacklog: metricUnavailable(
      'unavailable_historical',
      'Historical end-of-period backlog cannot be reconstructed without status-snapshot history.'
    ),
    historicalOverdue: metricUnavailable(
      'unavailable_historical',
      'Historical overdue trends cannot be reconstructed from current deadlines and statuses.'
    ),
  };
}

export function computeCurrentBacklogCount(
  summaries: SummaryLikeRow[],
  bounds: DateRangeBounds,
  options: { accountabilityAvailable?: boolean; todayUtc?: string; todayIst?: string } = {}
): MetricResult<number> {
  const todayIst = options.todayIst ?? getKolkataDateString();
  if (bounds.endDate < todayIst) {
    return metricUnavailable(
      'unavailable_historical',
      'Historical carried-forward backlog for past periods cannot be reconstructed from current status.'
    );
  }
  if (!bounds.startDate) {
    return metricUnavailable('na_zero_denominator', 'Select a bounded period to measure carried-forward backlog.');
  }

  const todayUtc = options.todayUtc ?? new Date().toISOString().slice(0, 10);
  let count = 0;
  let missingCreatedAt = 0;

  for (const row of summaries) {
    const state = classifyItemWorkState(row, todayUtc);
    if (state !== 'pending' && state !== 'overdue') continue;
    const createdIst = toKolkataDate(row.created_at);
    if (!createdIst) {
      missingCreatedAt += 1;
      continue;
    }
    if (createdIst < bounds.startDate) count += 1;
  }

  if (missingCreatedAt > 0 && count === 0) {
    return metricUnavailable('missing_source', 'Active items are missing created_at timestamps.', missingCreatedAt);
  }
  return metricOk(count, undefined, missingCreatedAt);
}

export function computeWorkloadAnalytics(
  members: MemberLikeRow[],
  summaries: SummaryLikeRow[],
  options: { accountabilityAvailable?: boolean; todayUtc?: string } = {}
): WorkloadAnalyticsResult {
  const accountabilityAvailable = options.accountabilityAvailable ?? true;
  const todayUtc = options.todayUtc ?? new Date().toISOString().slice(0, 10);

  const activeMembers = [...members]
    .filter((m) => m.is_active !== false)
    .sort((a, b) => a.full_name.localeCompare(b.full_name));

  const perMember = new Map<
    string,
    {
      assignedTotal: number;
      completedCount: number;
      pendingCount: number;
      overdueCount: number;
      activeWithDeadlineCount: number;
      onTimeCount: number;
      lateCount: number;
    }
  >();

  for (const m of activeMembers) {
    perMember.set(m.id, {
      assignedTotal: 0,
      completedCount: 0,
      pendingCount: 0,
      overdueCount: 0,
      activeWithDeadlineCount: 0,
      onTimeCount: 0,
      lateCount: 0,
    });
  }

  const unassigned = {
    assignedTotal: 0,
    completedCount: 0,
    pendingCount: 0,
    overdueCount: 0,
    activeWithDeadlineCount: 0,
    onTimeCount: 0,
    lateCount: 0,
  };

  const statusMap = new Map<string, { activeCount: number; overdueCount: number }>();
  let teamActiveTotal = 0;
  let teamPendingTotal = 0;
  let teamOverdueTotal = 0;

  for (const row of summaries) {
    const state = classifyItemWorkState(row, todayUtc);
    if (state === 'cancelled') continue;

    const bucket = row.assignee_id ? perMember.get(row.assignee_id) ?? unassigned : unassigned;
    bucket.assignedTotal += 1;

    if (state === 'completed_ontime' || state === 'completed_late') {
      bucket.completedCount += 1;
      const completedUtc = toUtcCalendarDate(row.completed_at);
      if (accountabilityAvailable && completedUtc && isStrictCalendarIso(row.original_due_date)) {
        if (completedUtc <= row.original_due_date!.trim()) bucket.onTimeCount += 1;
        else bucket.lateCount += 1;
      }
      continue;
    }

    teamActiveTotal += 1;
    if (isStrictCalendarIso(row.due_date)) {
      bucket.activeWithDeadlineCount += 1;
    }

    const isOverdue = accountabilityAvailable && state === 'overdue';
    if (isOverdue) {
      bucket.overdueCount += 1;
      teamOverdueTotal += 1;
    } else {
      bucket.pendingCount += 1;
      teamPendingTotal += 1;
    }

    const sEntry = statusMap.get(row.status) ?? { activeCount: 0, overdueCount: 0 };
    sEntry.activeCount += 1;
    if (isOverdue) sEntry.overdueCount += 1;
    statusMap.set(row.status, sEntry);
  }

  const buildRow = (
    memberId: string,
    fullName: string,
    role: string,
    avatarInitials: string,
    avatarUrl: string | null,
    stats: typeof unassigned
  ): WorkloadMemberRow => {
    const activeCount = stats.pendingCount + stats.overdueCount;
    const overdueMetric: MetricResult<number> = accountabilityAvailable
      ? metricOk(stats.overdueCount)
      : metricUnavailable('partial_data', 'Overdue count unavailable without G1a schema.');
    const overdueRateMetric: MetricResult<number> = !accountabilityAvailable
      ? metricUnavailable('partial_data', 'Overdue rate unavailable without G1a schema.')
      : stats.activeWithDeadlineCount > 0
        ? metricOk(Math.round((stats.overdueCount / stats.activeWithDeadlineCount) * 100), stats.activeWithDeadlineCount)
        : metricUnavailable('na_zero_denominator', 'No active items with valid deadlines.');
    const shareMetric: MetricResult<number> =
      teamActiveTotal > 0
        ? metricOk(Math.round((activeCount / teamActiveTotal) * 100), teamActiveTotal)
        : metricUnavailable('na_zero_denominator', 'No active team items.');
    const completedDenom = stats.onTimeCount + stats.lateCount;
    const rateMetric: MetricResult<number> = !accountabilityAvailable
      ? metricUnavailable('partial_data', 'On-time rate unavailable without G1a schema.')
      : completedDenom > 0
        ? metricOk(Math.round((stats.onTimeCount / completedDenom) * 100), completedDenom)
        : metricUnavailable('na_zero_denominator', 'No completed deadline-tracked items for member.');

    return {
      memberId,
      fullName,
      role,
      avatarInitials,
      avatarUrl,
      assignedTotal: stats.assignedTotal,
      completedCount: stats.completedCount,
      pendingCount: stats.pendingCount,
      overdueCount: overdueMetric,
      overdueRatePct: overdueRateMetric,
      activeCount,
      activeSharePct: shareMetric,
      onTimeRatePct: rateMetric,
    };
  };

  const memberRows: WorkloadMemberRow[] = activeMembers.map((m) =>
    buildRow(m.id, m.full_name, m.role, m.avatar_initials, m.avatar_url ?? null, perMember.get(m.id)!)
  );

  if (unassigned.assignedTotal > 0) {
    memberRows.push(buildRow('__unassigned__', 'Unassigned', 'unassigned', '??', null, unassigned));
  }

  const bottlenecksByStatus: StatusBottleneckRow[] = Array.from(statusMap.entries())
    .map(([status, stats]) => ({
      status,
      activeCount: stats.activeCount,
      overdueCount: accountabilityAvailable
        ? metricOk(stats.overdueCount)
        : metricUnavailable<number>('partial_data', 'Overdue count unavailable without G1a schema.'),
      sharePct:
        teamActiveTotal > 0
          ? metricOk(Math.round((stats.activeCount / teamActiveTotal) * 100), teamActiveTotal)
          : metricUnavailable<number>('na_zero_denominator', 'No active items.'),
    }))
    .sort((a, b) => b.activeCount - a.activeCount || a.status.localeCompare(b.status));

  return {
    snapshotNote: 'current_snapshot_only',
    memberRows,
    bottlenecksByStatus,
    teamActiveTotal,
    teamPendingTotal,
    teamOverdueTotal: accountabilityAvailable
      ? metricOk(teamOverdueTotal)
      : metricUnavailable('partial_data', 'Overdue count unavailable without G1a schema.'),
    historicalWorkload: metricUnavailable(
      'unavailable_historical',
      'Historical individual and team workload cannot be reconstructed without assignee/status history.'
    ),
  };
}

export function computePeriodComparison(
  summaries: SummaryLikeRow[],
  bounds: DateRangeBounds,
  options: { accountabilityAvailable?: boolean } = {}
): PeriodComparisonSummary {
  const accountabilityAvailable = options.accountabilityAvailable ?? true;
  const prevBounds = getPreviousRangeBounds(bounds);

  const countWindow = (win: DateRangeBounds) => {
    let created = 0;
    let completed = 0;
    let onTime = 0;
    let late = 0;

    for (const row of summaries) {
      if (row.is_cancelled === true || row.status === 'Cancelled') continue;

      if (row.created_at && isKolkataDateInBounds(row.created_at, win)) {
        created += 1;
      }

      const isCompleted = row.is_completed === true || COMPLETED_STATUSES.has(row.status);
      const completedUtc = toUtcCalendarDate(row.completed_at);
      if (isCompleted && completedUtc && isKolkataDateInBounds(row.completed_at, win)) {
        completed += 1;
        if (accountabilityAvailable && isStrictCalendarIso(row.original_due_date)) {
          if (completedUtc <= row.original_due_date!.trim()) onTime += 1;
          else late += 1;
        }
      }
    }

    const rateDenom = onTime + late;
    const rateMetric: MetricResult<number> = !accountabilityAvailable
      ? metricUnavailable('partial_data', 'Accountability schema unavailable.')
      : rateDenom > 0
        ? metricOk(Math.round((onTime / rateDenom) * 100), rateDenom)
        : metricUnavailable('na_zero_denominator', 'No deadline-tracked completions in window.');

    return {
      created: metricOk(created),
      completed: metricOk(completed),
      rate: rateMetric,
    };
  };

  const curr = countWindow(bounds);
  const prev = prevBounds ? countWindow(prevBounds) : null;

  const makeCountComparison = (
    currRes: MetricResult<number>,
    prevRes: MetricResult<number> | null
  ): PeriodMetricComparison<number> => {
    if (!prevRes) {
      return {
        supported: false,
        current: currRes,
        previous: metricUnavailable('unavailable_historical', 'All-time range has no previous equivalent period.'),
        delta: metricUnavailable('unavailable_historical', 'All-time range has no previous equivalent period.'),
      };
    }
    return {
      supported: true,
      current: currRes,
      previous: prevRes,
      delta:
        currRes.status === 'ok' && prevRes.status === 'ok'
          ? metricOk(currRes.value! - prevRes.value!)
          : metricUnavailable(
              currRes.status !== 'ok'
                ? currRes.status
                : prevRes.status !== 'ok'
                  ? prevRes.status
                  : 'missing_source',
              'Insufficient data for period delta.'
            ),
    };
  };

  return {
    currentBounds: bounds,
    previousBounds: prevBounds,
    created: makeCountComparison(curr.created, prev ? prev.created : null),
    completed: makeCountComparison(curr.completed, prev ? prev.completed : null),
    originalOnTimeRatePct: makeCountComparison(curr.rate, prev ? prev.rate : null),
    historicalBacklog: metricUnavailable(
      'unavailable_historical',
      'Historical backlog comparison is unavailable without status-snapshot history.'
    ),
    historicalOverdue: metricUnavailable(
      'unavailable_historical',
      'Historical overdue comparison is unavailable without deadline/status snapshots.'
    ),
    historicalWorkload: metricUnavailable(
      'unavailable_historical',
      'Historical workload comparison is unavailable without assignment history.'
    ),
  };
}
