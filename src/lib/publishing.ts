import type { Item, ItemTask, SchedulingMethod } from '@/types';

export const COMMON_TIMEZONES = [
  'Asia/Kolkata',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Asia/Dubai',
  'UTC',
] as const;

export const SCHEDULING_METHODS: { value: SchedulingMethod; label: string }[] = [
  { value: 'meta_business_suite', label: 'Meta Business Suite' },
  { value: 'external_scheduler', label: 'External Scheduler' },
  { value: 'manual', label: 'Manual Publish' },
  { value: 'studio_api', label: 'Studio API (Future)' },
];

/**
 * Format a UTC ISO timestamp in the given IANA timezone using Intl.DateTimeFormat
 * so DST offsets are always exact.
 */
export function formatScheduledDateTime(
  isoUtc?: string | null,
  timeZone: string = 'Asia/Kolkata'
): string {
  if (!isoUtc) return 'Not scheduled';
  const parsed = new Date(isoUtc);
  if (Number.isNaN(parsed.getTime())) return 'Invalid date';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZoneName: 'short',
    }).format(parsed);
  } catch {
    return parsed.toISOString();
  }
}

/**
 * Extract YYYY-MM-DD and HH:MM in the target IANA timezone from a UTC ISO timestamp.
 */
export function utcIsoToLocalDateTimeInZone(
  isoUtc?: string | null,
  timeZone: string = 'Asia/Kolkata'
): { date: string; time: string } {
  if (!isoUtc) return { date: '', time: '' };
  const parsed = new Date(isoUtc);
  if (Number.isNaN(parsed.getTime())) return { date: '', time: '' };

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(parsed);

  const map = new Map(parts.map((p) => [p.type, p.value]));
  const y = map.get('year') || '2026';
  const m = map.get('month') || '01';
  const d = map.get('day') || '01';
  const h = map.get('hour') || '00';
  const min = map.get('minute') || '00';
  return { date: `${y}-${m}-${d}`, time: `${h}:${min}` };
}

/**
 * Convert a wall-clock YYYY-MM-DD + HH:MM in an IANA timezone into a UTC ISO string.
 * Uses two-pass Intl offset convergence so DST transitions resolve accurately.
 */
export function localDateTimeInZoneToUtcIso(
  dateStr: string,
  timeStr: string,
  timeZone: string = 'Asia/Kolkata'
): string | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeStr.trim());
  if (!dateMatch || !timeMatch) return null;

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);

  const targetAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);

  const getZoneOffsetMs = (utcMs: number): number => {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(utcMs));
    const map = new Map(parts.map((p) => [p.type, p.value]));
    const zonedAsUtcMs = Date.UTC(
      Number(map.get('year')),
      Number(map.get('month')) - 1,
      Number(map.get('day')),
      Number(map.get('hour')),
      Number(map.get('minute')),
      Number(map.get('second')),
      0
    );
    return zonedAsUtcMs - utcMs;
  };

  try {
    const firstGuess = targetAsUtcMs - getZoneOffsetMs(targetAsUtcMs);
    const refined = targetAsUtcMs - getZoneOffsetMs(firstGuess);
    return new Date(refined).toISOString();
  } catch {
    return null;
  }
}

/**
 * Computed UI/filter state: an item is "Awaiting publication confirmation"
 * when its status is 'Scheduled' and its scheduled_at UTC instant is in the past.
 * Never auto-mutates status or awards rewards.
 */
export function isAwaitingPublicationConfirmation(
  item: Pick<Item, 'status' | 'scheduledAt'>,
  now: Date = new Date()
): boolean {
  if (item.status !== 'Scheduled' || !item.scheduledAt) return false;
  const scheduledMs = Date.parse(item.scheduledAt);
  if (Number.isNaN(scheduledMs)) return false;
  return now.getTime() > scheduledMs;
}

export function getUnfinishedRequiredTasks(tasks: ItemTask[] = []): ItemTask[] {
  return tasks.filter(
    (task) => task.isRequired && task.status !== 'done' && task.status !== 'skipped'
  );
}

export function canTransitionItemToReviewOrApproved(
  tasks: ItemTask[] = [],
  options: { isAdminOverride?: boolean; overrideReason?: string } = {}
): { ok: true } | { ok: false; unfinished: ItemTask[]; reason: string } {
  const unfinished = getUnfinishedRequiredTasks(tasks);
  if (unfinished.length === 0) {
    return { ok: true };
  }
  if (options.isAdminOverride && (options.overrideReason || '').trim().length >= 5) {
    return { ok: true };
  }
  return {
    ok: false,
    unfinished,
    reason: `${unfinished.length} required contributor task${unfinished.length > 1 ? 's' : ''} still pending.`,
  };
}

/**
 * Stories expire after 24h and do not require a permanent public post URL.
 * Externally published formats (Reel, Post, Carousel, Feed Video, UGC Video, Festival Creative) require a URL.
 */
export function doesContentTypeRequirePublishedUrl(contentType?: string | null): boolean {
  const normalized = (contentType || '').trim().toLowerCase();
  if (normalized === 'story' || normalized === 'story series') {
    return false;
  }
  return true;
}

export function validatePublishedUrl(
  rawUrl: string,
  options: { required?: boolean } = {}
): { ok: true; url: string | null } | { ok: false; error: string } {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    if (options.required) {
      return { ok: false, error: 'Published URL is required for this content type.' };
    }
    return { ok: true, url: null };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid HTTPS published URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Published URL must use HTTPS.' };
  }

  const host = parsed.hostname.toLowerCase();
  const isInstagram = host === 'instagram.com' || host === 'www.instagram.com';
  if (isInstagram) {
    const validIgPath = /^\/(reel|reels|p|tv)\/[^/]+/i.test(parsed.pathname);
    if (!validIgPath) {
      return {
        ok: false,
        error: 'Instagram URL must link to a specific post, reel, or TV URL (e.g. /reel/... or /p/...).',
      };
    }
  } else if (!parsed.pathname || parsed.pathname === '/') {
    return { ok: false, error: 'Published URL must link to a specific published post.' };
  }

  return { ok: true, url: parsed.toString() };
}

export function parseOptionalNonNegativeMetric(
  raw: string,
  options: { integer?: boolean; label?: string } = {}
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  const num = Number(trimmed);
  const label = options.label || 'Metric';
  if (!Number.isFinite(num) || num < 0) {
    return { ok: false, error: `${label} must be a non-negative number.` };
  }
  if (options.integer !== false && !Number.isInteger(num)) {
    return { ok: false, error: `${label} must be a whole number.` };
  }
  return { ok: true, value: options.integer === false ? Math.round(num * 100) / 100 : num };
}

export type MetricSnapshotInput = {
  views: number | null;
  reach: number | null;
  likes: number | null;
  commentsCount: number | null;
  shares: number | null;
  saves: number | null;
  profileVisits: number | null;
  follows: number | null;
  linkClicks: number | null;
  avgWatchTimeSec: number | null;
  notes?: string | null;
};

export function buildMetricSnapshotInput(rawFields: {
  views?: string;
  reach?: string;
  likes?: string;
  commentsCount?: string;
  shares?: string;
  saves?: string;
  profileVisits?: string;
  follows?: string;
  linkClicks?: string;
  avgWatchTimeSec?: string;
  notes?: string;
}): { ok: true; data: MetricSnapshotInput } | { ok: false; error: string } {
  const checks = {
    views: parseOptionalNonNegativeMetric(rawFields.views || '', { integer: true, label: 'Views' }),
    reach: parseOptionalNonNegativeMetric(rawFields.reach || '', { integer: true, label: 'Reach' }),
    likes: parseOptionalNonNegativeMetric(rawFields.likes || '', { integer: true, label: 'Likes' }),
    commentsCount: parseOptionalNonNegativeMetric(rawFields.commentsCount || '', { integer: true, label: 'Comments' }),
    shares: parseOptionalNonNegativeMetric(rawFields.shares || '', { integer: true, label: 'Shares' }),
    saves: parseOptionalNonNegativeMetric(rawFields.saves || '', { integer: true, label: 'Saves' }),
    profileVisits: parseOptionalNonNegativeMetric(rawFields.profileVisits || '', { integer: true, label: 'Profile Visits' }),
    follows: parseOptionalNonNegativeMetric(rawFields.follows || '', { integer: true, label: 'Follows' }),
    linkClicks: parseOptionalNonNegativeMetric(rawFields.linkClicks || '', { integer: true, label: 'Link Clicks' }),
    avgWatchTimeSec: parseOptionalNonNegativeMetric(rawFields.avgWatchTimeSec || '', { integer: false, label: 'Avg Watch Time (s)' }),
  };

  for (const res of Object.values(checks)) {
    if (!res.ok) return res;
  }

  const data: MetricSnapshotInput = {
    views: checks.views.ok ? checks.views.value : null,
    reach: checks.reach.ok ? checks.reach.value : null,
    likes: checks.likes.ok ? checks.likes.value : null,
    commentsCount: checks.commentsCount.ok ? checks.commentsCount.value : null,
    shares: checks.shares.ok ? checks.shares.value : null,
    saves: checks.saves.ok ? checks.saves.value : null,
    profileVisits: checks.profileVisits.ok ? checks.profileVisits.value : null,
    follows: checks.follows.ok ? checks.follows.value : null,
    linkClicks: checks.linkClicks.ok ? checks.linkClicks.value : null,
    avgWatchTimeSec: checks.avgWatchTimeSec.ok ? checks.avgWatchTimeSec.value : null,
    notes: rawFields.notes?.trim() || null,
  };

  const hasAny =
    data.views !== null ||
    data.reach !== null ||
    data.likes !== null ||
    data.commentsCount !== null ||
    data.shares !== null ||
    data.saves !== null ||
    data.profileVisits !== null ||
    data.follows !== null ||
    data.linkClicks !== null ||
    data.avgWatchTimeSec !== null;

  if (!hasAny) {
    return { ok: false, error: 'Enter at least one metric value before saving a snapshot.' };
  }

  return { ok: true, data };
}

export function formatMetricValue(value: number | null | undefined, suffix = ''): string {
  if (value === null || value === undefined) return '—';
  return `${value.toLocaleString('en-US')}${suffix}`;
}

export type AutoPublishReadinessResult = {
  ok: boolean;
  missing: string[];
};

/**
 * Evaluate whether an item meets all Pre-Publish Checklist Gate requirements
 * before enabling scheduled auto-publishing.
 */
export function evaluateAutoPublishReadiness(
  item: Pick<Item, 'stagedMediaUrl' | 'copy' | 'tasks'>,
  scheduledAtUtc?: string | null,
  now: Date = new Date()
): AutoPublishReadinessResult {
  const missing: string[] = [];

  if (!item.stagedMediaUrl || !item.stagedMediaUrl.trim()) {
    missing.push('Staged media URL');
  }

  if (!item.copy?.caption || !item.copy.caption.trim()) {
    missing.push('Caption copy');
  }

  const parsedScheduleMs = scheduledAtUtc ? Date.parse(scheduledAtUtc) : Number.NaN;
  if (!scheduledAtUtc || Number.isNaN(parsedScheduleMs) || parsedScheduleMs <= now.getTime()) {
    missing.push('Future scheduled date & time');
  }

  const unfinished = getUnfinishedRequiredTasks(item.tasks || []);
  if (unfinished.length > 0) {
    missing.push(
      `Required contributor tasks (${unfinished.map((t) => t.roleLabel).join(', ')})`
    );
  }

  return {
    ok: missing.length === 0,
    missing,
  };
}

export type InsightsTotals = {
  itemCount: number;
  views: number | null;
  reach: number | null;
  likes: number | null;
  commentsCount: number | null;
  shares: number | null;
  saves: number | null;
  profileVisits: number | null;
  follows: number | null;
  linkClicks: number | null;
  avgEngagementRate: number | null;
};

export type InsightsBreakdownRow = {
  key: string;
  itemCount: number;
  views: number | null;
  reach: number | null;
  likes: number | null;
  commentsCount: number | null;
  shares: number | null;
  saves: number | null;
  engagementRate: number | null;
};

export type TopPerformingInsightItem = {
  id: string;
  title: string;
  type: string;
  pillar: string;
  publishedUrl: string | null;
  views: number | null;
  reach: number | null;
  likes: number | null;
  commentsCount: number | null;
  shares: number | null;
  saves: number | null;
  engagementRate: number | null;
};

export type InsightsPeriodDelta = {
  views: number | null;
  reach: number | null;
  likes: number | null;
  commentsCount: number | null;
  shares: number | null;
  saves: number | null;
  avgEngagementRate: number | null;
};

export type InstagramInsightsSummary = {
  periodDays: number | null;
  totals: InsightsTotals;
  previousTotals: InsightsTotals | null;
  delta: InsightsPeriodDelta;
  byType: InsightsBreakdownRow[];
  byPillar: InsightsBreakdownRow[];
  topPerformingItems: TopPerformingInsightItem[];
};

function getLatestSnapshotForItem(item: Item) {
  const snapshots = item.metricSnapshots || [];
  if (snapshots.length === 0) return null;
  return [...snapshots].sort(
    (a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt)
  )[0];
}

function getEffectiveItemTimestampMs(item: Item, fallbackIso?: string): number | null {
  const candidate =
    item.actualPublishedAt ||
    (item.date ? `${item.date}T00:00:00.000Z` : null) ||
    fallbackIso ||
    null;
  if (!candidate) return null;
  const ms = Date.parse(candidate);
  return Number.isNaN(ms) ? null : ms;
}

function sumNullableMetric(values: Array<number | null | undefined>): number | null {
  let hasValue = false;
  let total = 0;
  for (const val of values) {
    if (typeof val === 'number' && Number.isFinite(val)) {
      hasValue = true;
      total += val;
    }
  }
  return hasValue ? total : null;
}

function computeEngagementRatePercent(params: {
  reach: number | null;
  likes: number | null;
  commentsCount: number | null;
  shares: number | null;
  saves: number | null;
}): number | null {
  if (params.reach === null || params.reach <= 0) return null;
  const interactions = sumNullableMetric([
    params.likes,
    params.commentsCount,
    params.shares,
    params.saves,
  ]);
  if (interactions === null) return null;
  return Math.round((interactions / params.reach) * 10000) / 100;
}

function computePercentageDelta(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous === 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

function summarizeSnapshots(
  entries: Array<{ item: Item; snapshot: NonNullable<ReturnType<typeof getLatestSnapshotForItem>> }>
): InsightsTotals {
  const views = sumNullableMetric(entries.map((e) => e.snapshot.views));
  const reach = sumNullableMetric(entries.map((e) => e.snapshot.reach));
  const likes = sumNullableMetric(entries.map((e) => e.snapshot.likes));
  const commentsCount = sumNullableMetric(entries.map((e) => e.snapshot.commentsCount));
  const shares = sumNullableMetric(entries.map((e) => e.snapshot.shares));
  const saves = sumNullableMetric(entries.map((e) => e.snapshot.saves));
  const profileVisits = sumNullableMetric(entries.map((e) => e.snapshot.profileVisits));
  const follows = sumNullableMetric(entries.map((e) => e.snapshot.follows));
  const linkClicks = sumNullableMetric(entries.map((e) => e.snapshot.linkClicks));
  const avgEngagementRate = computeEngagementRatePercent({
    reach,
    likes,
    commentsCount,
    shares,
    saves,
  });

  return {
    itemCount: entries.length,
    views,
    reach,
    likes,
    commentsCount,
    shares,
    saves,
    profileVisits,
    follows,
    linkClicks,
    avgEngagementRate,
  };
}

function buildBreakdownRows(
  entries: Array<{ item: Item; snapshot: NonNullable<ReturnType<typeof getLatestSnapshotForItem>> }>,
  getKey: (item: Item) => string
): InsightsBreakdownRow[] {
  const grouped = new Map<
    string,
    Array<{ item: Item; snapshot: NonNullable<ReturnType<typeof getLatestSnapshotForItem>> }>
  >();

  for (const entry of entries) {
    const key = getKey(entry.item) || 'Other';
    const list = grouped.get(key) || [];
    list.push(entry);
    grouped.set(key, list);
  }

  return Array.from(grouped.entries())
    .map(([key, group]) => {
      const totals = summarizeSnapshots(group);
      return {
        key,
        itemCount: totals.itemCount,
        views: totals.views,
        reach: totals.reach,
        likes: totals.likes,
        commentsCount: totals.commentsCount,
        shares: totals.shares,
        saves: totals.saves,
        engagementRate: totals.avgEngagementRate,
      };
    })
    .sort((a, b) => (b.reach ?? -1) - (a.reach ?? -1) || (b.views ?? -1) - (a.views ?? -1));
}

/**
 * Aggregate Instagram Insights across items using each item's latest metric snapshot.
 * Preserves NULL as null when denominators or snapshots are absent (never coerces missing to 0).
 */
export function aggregateInstagramInsights(
  items: Item[],
  periodDays?: number | null,
  now: Date = new Date()
): InstagramInsightsSummary {
  const withSnapshots = items
    .map((item) => {
      const snapshot = getLatestSnapshotForItem(item);
      if (!snapshot) return null;
      return {
        item,
        snapshot,
        timestampMs: getEffectiveItemTimestampMs(item, snapshot.capturedAt),
      };
    })
    .filter(
      (
        entry
      ): entry is {
        item: Item;
        snapshot: NonNullable<ReturnType<typeof getLatestSnapshotForItem>>;
        timestampMs: number | null;
      } => entry !== null
    );

  const validPeriodDays =
    typeof periodDays === 'number' && Number.isFinite(periodDays) && periodDays > 0
      ? periodDays
      : null;

  let currentEntries = withSnapshots;
  let previousEntries: typeof withSnapshots = [];

  if (validPeriodDays !== null) {
    const nowMs = now.getTime();
    const periodMs = validPeriodDays * 24 * 60 * 60 * 1000;
    const currentStartMs = nowMs - periodMs;
    const previousStartMs = nowMs - 2 * periodMs;

    currentEntries = withSnapshots.filter(
      (e) => e.timestampMs !== null && e.timestampMs >= currentStartMs && e.timestampMs <= nowMs
    );
    previousEntries = withSnapshots.filter(
      (e) =>
        e.timestampMs !== null &&
        e.timestampMs >= previousStartMs &&
        e.timestampMs < currentStartMs
    );
  }

  const totals = summarizeSnapshots(currentEntries);
  const previousTotals =
    validPeriodDays !== null && previousEntries.length > 0
      ? summarizeSnapshots(previousEntries)
      : null;

  const delta: InsightsPeriodDelta = {
    views: computePercentageDelta(totals.views, previousTotals?.views ?? null),
    reach: computePercentageDelta(totals.reach, previousTotals?.reach ?? null),
    likes: computePercentageDelta(totals.likes, previousTotals?.likes ?? null),
    commentsCount: computePercentageDelta(
      totals.commentsCount,
      previousTotals?.commentsCount ?? null
    ),
    shares: computePercentageDelta(totals.shares, previousTotals?.shares ?? null),
    saves: computePercentageDelta(totals.saves, previousTotals?.saves ?? null),
    avgEngagementRate: computePercentageDelta(
      totals.avgEngagementRate,
      previousTotals?.avgEngagementRate ?? null
    ),
  };

  const topPerformingItems: TopPerformingInsightItem[] = currentEntries
    .map(({ item, snapshot }) => ({
      id: item.id,
      title: item.title,
      type: item.type,
      pillar: item.pillar,
      publishedUrl: item.publishedUrl ?? null,
      views: snapshot.views,
      reach: snapshot.reach,
      likes: snapshot.likes,
      commentsCount: snapshot.commentsCount,
      shares: snapshot.shares,
      saves: snapshot.saves,
      engagementRate: computeEngagementRatePercent({
        reach: snapshot.reach,
        likes: snapshot.likes,
        commentsCount: snapshot.commentsCount,
        shares: snapshot.shares,
        saves: snapshot.saves,
      }),
    }))
    .sort(
      (a, b) =>
        (b.reach ?? -1) - (a.reach ?? -1) ||
        (b.views ?? -1) - (a.views ?? -1) ||
        (b.likes ?? -1) - (a.likes ?? -1)
    )
    .slice(0, 5);

  return {
    periodDays: validPeriodDays,
    totals,
    previousTotals,
    delta,
    byType: buildBreakdownRows(currentEntries, (item) => item.type),
    byPillar: buildBreakdownRows(currentEntries, (item) => item.pillar),
    topPerformingItems,
  };
}

function formatDeltaSuffix(delta: number | null): string {
  if (delta === null) return '';
  const sign = delta > 0 ? '+' : '';
  return ` (${sign}${delta}% vs prev period)`;
}

/**
 * Format an aggregated Instagram Insights summary into a clean Markdown/plain-text report
 * for "Copy Client Report".
 */
export function formatClientInsightsReport(
  summary: InstagramInsightsSummary,
  options: { clientName?: string; periodLabel?: string } = {}
): string {
  const headerTitle = options.clientName
    ? `${options.clientName} — Instagram Performance Report`
    : 'Instagram Performance Report';
  const periodLabel =
    options.periodLabel ||
    (summary.periodDays ? `Last ${summary.periodDays} Days` : 'All Time');

  const { totals, delta } = summary;
  const lines: string[] = [
    `# ${headerTitle}`,
    `Period: ${periodLabel} | Posts Tracked: ${totals.itemCount}`,
    '',
    '## Key Metrics',
    `- Views: ${formatMetricValue(totals.views)}${formatDeltaSuffix(delta.views)}`,
    `- Reach: ${formatMetricValue(totals.reach)}${formatDeltaSuffix(delta.reach)}`,
    `- Likes: ${formatMetricValue(totals.likes)}${formatDeltaSuffix(delta.likes)}`,
    `- Comments: ${formatMetricValue(totals.commentsCount)}${formatDeltaSuffix(delta.commentsCount)}`,
    `- Shares: ${formatMetricValue(totals.shares)}${formatDeltaSuffix(delta.shares)}`,
    `- Saves: ${formatMetricValue(totals.saves)}${formatDeltaSuffix(delta.saves)}`,
    `- Avg Engagement Rate: ${formatMetricValue(totals.avgEngagementRate, '%')}${formatDeltaSuffix(delta.avgEngagementRate)}`,
  ];

  if (summary.byType.length > 0) {
    lines.push('', '## By Content Format');
    for (const row of summary.byType) {
      lines.push(
        `- ${row.key} (${row.itemCount}): Reach ${formatMetricValue(row.reach)} | Views ${formatMetricValue(row.views)} | ER ${formatMetricValue(row.engagementRate, '%')}`
      );
    }
  }

  if (summary.byPillar.length > 0) {
    lines.push('', '## By Content Pillar');
    for (const row of summary.byPillar) {
      lines.push(
        `- ${row.key} (${row.itemCount}): Reach ${formatMetricValue(row.reach)} | Views ${formatMetricValue(row.views)} | ER ${formatMetricValue(row.engagementRate, '%')}`
      );
    }
  }

  if (summary.topPerformingItems.length > 0) {
    lines.push('', '## Top Performing Content');
    summary.topPerformingItems.forEach((item, index) => {
      const linkSuffix = item.publishedUrl ? ` (${item.publishedUrl})` : '';
      lines.push(
        `${index + 1}. ${item.title} [${item.type} · ${item.pillar}] — Reach: ${formatMetricValue(item.reach)}, Views: ${formatMetricValue(item.views)}, Likes: ${formatMetricValue(item.likes)}, Saves: ${formatMetricValue(item.saves)}${linkSuffix}`
      );
    });
  }

  return lines.join('\n');
}
