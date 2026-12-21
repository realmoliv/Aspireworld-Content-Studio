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
