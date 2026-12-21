import { getSupabaseAdmin } from './_syncHelper.js';

const VIDEO_CONTENT_TYPES = new Set(['Reel', 'Feed Video', 'UGC Video']);
const MAX_POLL_ATTEMPTS = 10;
const POLL_DELAY_MS = 2000;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isVideoMedia(stagedUrl: string, contentType?: string | null): boolean {
  const cleanPath = stagedUrl.split('?')[0].toLowerCase();
  if (cleanPath.endsWith('.mp4') || cleanPath.endsWith('.mov') || cleanPath.endsWith('.webm')) {
    return true;
  }
  return Boolean(contentType && VIDEO_CONTENT_TYPES.has(contentType));
}

async function authorizeRequest(req: any, supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>) {
  const authHeader = String(req.headers?.authorization || '');
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    return { authorized: false as const, status: 401, error: 'Authentication required.' };
  }

  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && token === cronSecret) {
    return { authorized: true as const };
  }

  const { data: userRes, error: authErr } = await supabaseAdmin.auth.getUser(token);
  if (authErr || !userRes?.user) {
    return { authorized: false as const, status: 401, error: 'Invalid or expired session.' };
  }

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('id, role, is_active')
    .eq('id', userRes.user.id)
    .single();

  if (!profile || profile.is_active !== true || !['admin', 'editor'].includes(profile.role)) {
    return {
      authorized: false as const,
      status: 403,
      error: 'Only active admins or editors can trigger scheduled publishing.',
    };
  }

  return { authorized: true as const };
}

async function publishSingleItem(
  igUserId: string,
  accessToken: string,
  item: {
    id: string;
    content_type?: string | null;
    copy?: { caption?: string | null } | null;
    staged_media_url: string;
  }
): Promise<{ igMediaId: string; permalink: string | null }> {
  const caption = typeof item.copy?.caption === 'string' ? item.copy.caption.trim() : '';
  const isVideo = isVideoMedia(item.staged_media_url, item.content_type);

  const createParams = new URLSearchParams({
    caption,
    access_token: accessToken,
  });
  if (isVideo) {
    createParams.set('media_type', 'REELS');
    createParams.set('video_url', item.staged_media_url);
  } else {
    createParams.set('image_url', item.staged_media_url);
  }

  const createRes = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: createParams.toString(),
    }
  );
  const createJson = (await createRes.json()) as any;
  if (!createRes.ok || !createJson?.id) {
    throw new Error(createJson?.error?.message || `Failed to create IG media container (${createRes.status}).`);
  }

  const containerId = String(createJson.id);
  let ready = false;

  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt += 1) {
    const statusRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(containerId)}?fields=status_code,status&access_token=${encodeURIComponent(accessToken)}`
    );
    const statusJson = (await statusRes.json()) as any;
    if (!statusRes.ok) {
      throw new Error(statusJson?.error?.message || `Container status check failed (${statusRes.status}).`);
    }

    const code = String(statusJson?.status_code || '').toUpperCase();
    if (code === 'FINISHED' || code === 'PUBLISHED') {
      ready = true;
      break;
    }
    if (code === 'ERROR' || code === 'EXPIRED') {
      throw new Error(`Instagram media container failed with status_code=${code}.`);
    }
    if (attempt < MAX_POLL_ATTEMPTS - 1) {
      await sleep(POLL_DELAY_MS);
    }
  }

  if (!ready) {
    throw new Error('Timed out waiting for Instagram media container processing to finish.');
  }

  const publishParams = new URLSearchParams({
    creation_id: containerId,
    access_token: accessToken,
  });
  const publishRes = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media_publish`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: publishParams.toString(),
    }
  );
  const publishJson = (await publishRes.json()) as any;
  if (!publishRes.ok || !publishJson?.id) {
    throw new Error(publishJson?.error?.message || `Failed to publish IG media (${publishRes.status}).`);
  }

  const igMediaId = String(publishJson.id);
  let permalink: string | null = null;

  try {
    const mediaRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(igMediaId)}?fields=id,permalink&access_token=${encodeURIComponent(accessToken)}`
    );
    if (mediaRes.ok) {
      const mediaJson = (await mediaRes.json()) as any;
      if (typeof mediaJson?.permalink === 'string') {
        permalink = mediaJson.permalink;
      }
    }
  } catch {
    // Non-fatal: item is already published; permalink can be synced later.
  }

  return { igMediaId, permalink };
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    return res.status(200).json({
      ok: false,
      status: 'not_configured',
      error: 'Server Supabase service credentials are not configured.',
    });
  }

  const auth = await authorizeRequest(req, supabaseAdmin);
  if (!auth.authorized) {
    return res.status(auth.status).json({ ok: false, error: auth.error });
  }

  if (process.env.META_IG_PUBLISH_ENABLED !== 'true') {
    return res.status(200).json({
      ok: false,
      status: 'not_configured',
      error: 'instagram_content_publish scope is not enabled yet (META_IG_PUBLISH_ENABLED !== "true").',
    });
  }

  const igUserId = process.env.META_IG_USER_ID;
  const accessToken = process.env.META_IG_ACCESS_TOKEN;
  if (!igUserId || !accessToken) {
    return res.status(200).json({
      ok: false,
      status: 'not_configured',
      error: 'Meta Graph API credentials (META_IG_USER_ID / META_IG_ACCESS_TOKEN) are not configured.',
    });
  }

  const nowIso = new Date().toISOString();
  const { data: dueItems, error: queryErr } = await supabaseAdmin
    .from('items')
    .select('id, title, content_type, copy, staged_media_url, scheduled_at, publish_idempotency_key, ig_media_id')
    .eq('status', 'Scheduled')
    .eq('auto_publish_enabled', true)
    .not('staged_media_url', 'is', null)
    .lte('scheduled_at', nowIso)
    .order('scheduled_at', { ascending: true })
    .limit(10);

  if (queryErr) {
    return res.status(500).json({ ok: false, error: queryErr.message });
  }

  let published = 0;
  let failed = 0;
  let skipped = 0;
  const results: Array<{ itemId: string; status: string; igMediaId?: string; error?: string }> = [];

  for (const item of dueItems || []) {
    const idempotencyKey = `publish:${item.id}:${item.scheduled_at || 'immediate'}`;
    if (item.publish_idempotency_key === idempotencyKey && item.ig_media_id) {
      skipped += 1;
      results.push({ itemId: item.id, status: 'skipped_idempotent', igMediaId: item.ig_media_id });
      continue;
    }

    await supabaseAdmin
      .from('items')
      .update({ publish_idempotency_key: idempotencyKey })
      .eq('id', item.id);

    try {
      const { igMediaId, permalink } = await publishSingleItem(igUserId, accessToken, item as any);
      await supabaseAdmin
        .from('items')
        .update({
          status: 'Posted',
          actual_published_at: new Date().toISOString(),
          ig_media_id: igMediaId,
          published_url: permalink,
          publishing_failure_reason: null,
          auto_publish_enabled: false,
          publish_idempotency_key: idempotencyKey,
        })
        .eq('id', item.id);

      published += 1;
      results.push({ itemId: item.id, status: 'published', igMediaId });
    } catch (err: any) {
      const reason = String(err?.message || 'Instagram scheduled publish failed.').slice(0, 500);
      await supabaseAdmin
        .from('items')
        .update({
          status: 'Publishing Failed',
          publishing_failure_reason: reason,
          auto_publish_enabled: false,
        })
        .eq('id', item.id);

      failed += 1;
      results.push({ itemId: item.id, status: 'failed', error: reason });
    }
  }

  return res.status(200).json({
    ok: true,
    processed: (dueItems || []).length,
    published,
    failed,
    skipped,
    results,
  });
}
