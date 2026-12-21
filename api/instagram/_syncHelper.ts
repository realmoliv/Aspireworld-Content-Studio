import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export type SyncResult = {
  ok: boolean;
  status: 'synced' | 'not_configured' | 'error' | 'skipped';
  igMediaId?: string | null;
  error?: string;
};

export function extractInstagramShortcode(rawUrl?: string | null): string | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'instagram.com' && host !== 'www.instagram.com') return null;
    const match = /^\/(reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i.exec(parsed.pathname);
    return match ? match[2] : null;
  } catch {
    return null;
  }
}

export function getSupabaseAdmin(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function verifyStudioBearerUser(
  supabaseAdmin: SupabaseClient,
  rawAuthHeader: unknown,
  allowedRoles: readonly string[],
  forbiddenError: string
): Promise<{ ok: boolean; userId: string; role: string; status: number; error: string }> {
  const authHeader = String(rawAuthHeader || '');
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    return { ok: false, userId: '', role: '', status: 401, error: 'Authentication required.' };
  }

  const { data: userRes, error: authErr } = await (supabaseAdmin.auth as any).getUser(token);
  if (authErr || !userRes?.user?.id) {
    return { ok: false, userId: '', role: '', status: 401, error: 'Invalid or expired session.' };
  }

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('id, role, is_active')
    .eq('id', userRes.user.id)
    .single();

  if (!profile || profile.is_active !== true || !allowedRoles.includes(profile.role)) {
    return { ok: false, userId: '', role: '', status: 403, error: forbiddenError };
  }

  return { ok: true, userId: String(userRes.user.id), role: String(profile.role), status: 200, error: '' };
}

async function resolveInstagramMedia(
  igUserId: string,
  accessToken: string,
  shortcode: string,
  cachedMediaId?: string | null
): Promise<{
  id: string;
  like_count?: number | null;
  comments_count?: number | null;
} | null> {
  if (cachedMediaId) {
    const res = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(cachedMediaId)}?fields=id,permalink,shortcode,like_count,comments_count&access_token=${encodeURIComponent(accessToken)}`
    );
    if (res.ok) {
      const node = (await res.json()) as any;
      if (node?.id) return node;
    }
  }

  let nextUrl: string | null =
    `https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media?fields=id,permalink,shortcode,media_type,like_count,comments_count&limit=50&access_token=${encodeURIComponent(accessToken)}`;

  for (let page = 0; page < 4 && nextUrl; page += 1) {
    const res = await fetch(nextUrl);
    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`Meta media lookup failed (${res.status}): ${errBody.slice(0, 200)}`);
    }
    const payload = (await res.json()) as { data?: any[]; paging?: { next?: string } };
    const found = (payload.data || []).find(
      (m) => m.shortcode === shortcode || (typeof m.permalink === 'string' && m.permalink.includes(`/${shortcode}`))
    );
    if (found?.id) return found;
    nextUrl = payload.paging?.next || null;
  }

  return null;
}

export async function syncItemInstagramMetrics(
  supabaseAdmin: SupabaseClient,
  item: { id: string; published_url?: string | null; ig_media_id?: string | null },
  actorId?: string | null
): Promise<SyncResult> {
  const shortcode = extractInstagramShortcode(item.published_url);
  if (!shortcode) {
    return { ok: false, status: 'skipped', error: 'Item does not have a valid Instagram post/reel URL.' };
  }

  const igUserId = process.env.META_IG_USER_ID;
  const accessToken = process.env.META_IG_ACCESS_TOKEN;

  if (!igUserId || !accessToken) {
    await supabaseAdmin
      .from('items')
      .update({
        metrics_sync_status: 'not_configured',
        metrics_sync_error: 'Meta Graph API credentials (META_IG_USER_ID / META_IG_ACCESS_TOKEN) are not configured on the server.',
      })
      .eq('id', item.id);
    return {
      ok: false,
      status: 'not_configured',
      error: 'Meta Graph API credentials are not configured on the server.',
    };
  }

  await supabaseAdmin
    .from('items')
    .update({ metrics_sync_status: 'syncing', metrics_sync_error: null })
    .eq('id', item.id);

  try {
    const media = await resolveInstagramMedia(igUserId, accessToken, shortcode, item.ig_media_id);
    if (!media?.id) {
      const msg = `No matching Instagram media found for shortcode "${shortcode}" on connected Professional account.`;
      await supabaseAdmin
        .from('items')
        .update({ metrics_sync_status: 'error', metrics_sync_error: msg })
        .eq('id', item.id);
      return { ok: false, status: 'error', error: msg };
    }

    const insightsRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(media.id)}/insights?metric=views,reach,likes,comments,shares,saved&access_token=${encodeURIComponent(accessToken)}`
    );

    let insightRows: any[] = [];
    if (insightsRes.ok) {
      const insightsJson = (await insightsRes.json()) as { data?: any[] };
      insightRows = insightsJson.data || [];
    }

    const byName = new Map<string, number>();
    for (const row of insightRows) {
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

    const pick = (key: string, fallback?: number | null) => {
      if (byName.has(key)) return byName.get(key)!;
      if (typeof fallback === 'number' && Number.isFinite(fallback) && fallback >= 0) {
        return Math.trunc(fallback);
      }
      return null;
    };

    const snapshotPayload = {
      item_id: item.id,
      source: 'meta_graph_api' as const,
      captured_by: actorId ?? null,
      notes: 'Auto-synced via Meta Graph API v21.0',
      views: pick('views', byName.has('plays') ? byName.get('plays') : null),
      reach: pick('reach'),
      likes: pick('likes', media.like_count ?? null),
      comments_count: pick('comments', media.comments_count ?? null),
      shares: pick('shares'),
      saves: pick('saved'),
      profile_visits: pick('profile_visits'),
      follows: pick('follows'),
      link_clicks: null,
      avg_watch_time_sec: null,
    };

    const hasMetric =
      snapshotPayload.views !== null ||
      snapshotPayload.reach !== null ||
      snapshotPayload.likes !== null ||
      snapshotPayload.comments_count !== null ||
      snapshotPayload.shares !== null ||
      snapshotPayload.saves !== null;

    if (hasMetric) {
      const { error: snapErr } = await supabaseAdmin.from('item_metric_snapshots').insert(snapshotPayload);
      if (snapErr) throw snapErr;
    }

    await supabaseAdmin
      .from('items')
      .update({
        ig_media_id: media.id,
        metrics_sync_status: 'synced',
        metrics_last_synced_at: new Date().toISOString(),
        metrics_sync_error: null,
      })
      .eq('id', item.id);

    return { ok: true, status: 'synced', igMediaId: media.id };
  } catch (err: any) {
    const msg = err?.message || 'Instagram metrics sync failed.';
    await supabaseAdmin
      .from('items')
      .update({ metrics_sync_status: 'error', metrics_sync_error: msg })
      .eq('id', item.id);
    return { ok: false, status: 'error', error: msg };
  }
}
