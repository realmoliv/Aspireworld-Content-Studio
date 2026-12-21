import type { MetricSnapshotInput } from '@/lib/publishing';

export type InstagramShortcodeMatch = {
  shortcode: string;
  kind: 'reel' | 'p' | 'tv';
};

/**
 * Extract the Instagram media shortcode from a reel, post, or TV URL.
 */
export function extractInstagramShortcode(rawUrl?: string | null): InstagramShortcodeMatch | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== 'instagram.com' && host !== 'www.instagram.com') {
    return null;
  }
  const match = /^\/(reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i.exec(parsed.pathname);
  if (!match) return null;
  const rawKind = match[1].toLowerCase();
  const kind: 'reel' | 'p' | 'tv' = rawKind === 'reels' || rawKind === 'reel' ? 'reel' : (rawKind as 'p' | 'tv');
  return { shortcode: match[2], kind };
}

export type MetaInsightMetricRow = {
  name?: string;
  values?: Array<{ value?: number | null }>;
  total_value?: { value?: number | null };
};

export type MetaMediaNode = {
  id?: string;
  permalink?: string;
  shortcode?: string;
  media_type?: string;
  like_count?: number | null;
  comments_count?: number | null;
};

/**
 * Parse Meta Graph API v21.0 media + insights response into a NULL-preserving
 * MetricSnapshotInput. Missing/unsupported metrics stay null (never coerced to 0).
 */
export function parseInstagramInsightsPayload(
  media: MetaMediaNode | null | undefined,
  insightsRows: MetaInsightMetricRow[] = []
): MetricSnapshotInput {
  const byName = new Map<string, number>();

  for (const row of insightsRows) {
    if (!row?.name) continue;
    const val =
      row.total_value && typeof row.total_value.value === 'number'
        ? row.total_value.value
        : Array.isArray(row.values) && row.values.length > 0 && typeof row.values[0]?.value === 'number'
          ? row.values[0].value
          : null;
    if (val !== null && Number.isFinite(val) && val >= 0) {
      byName.set(row.name, Math.trunc(val));
    }
  }

  const pickInt = (key: string, fallback?: number | null): number | null => {
    if (byName.has(key)) return byName.get(key)!;
    if (typeof fallback === 'number' && Number.isFinite(fallback) && fallback >= 0) {
      return Math.trunc(fallback);
    }
    return null;
  };

  return {
    views: pickInt('views', byName.has('plays') ? byName.get('plays') : null),
    reach: pickInt('reach'),
    likes: pickInt('likes', media?.like_count ?? null),
    commentsCount: pickInt('comments', media?.comments_count ?? null),
    shares: pickInt('shares'),
    saves: pickInt('saved'),
    profileVisits: pickInt('profile_visits'),
    follows: pickInt('follows'),
    linkClicks: null,
    avgWatchTimeSec: null,
    notes: 'Auto-synced via Meta Graph API v21.0',
  };
}
