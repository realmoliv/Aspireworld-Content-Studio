import { getSupabaseAdmin } from './_syncHelper.js';

const DEFAULT_LEAD_INTENT_KEYWORDS = [
  'price',
  'rate',
  'collab',
  'models',
  'book',
  'dm',
  'interested',
  'info',
];

function findMatchedKeyword(text: string, keywords: string[]): string | null {
  const lower = text.toLowerCase();
  for (const kw of keywords) {
    const clean = kw.trim().toLowerCase();
    if (!clean) continue;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escaped}\\b`, 'i');
    if (regex.test(lower)) {
      return clean;
    }
  }
  return null;
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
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

  const authHeader = String(req.headers?.authorization || '');
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    return res.status(401).json({ ok: false, error: 'Authentication required.' });
  }

  const { data: userRes, error: authErr } = await supabaseAdmin.auth.getUser(token);
  if (authErr || !userRes?.user) {
    return res.status(401).json({ ok: false, error: 'Invalid or expired session.' });
  }

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('id, role, is_active')
    .eq('id', userRes.user.id)
    .single();

  if (!profile || profile.is_active !== true || !['admin', 'editor'].includes(profile.role)) {
    return res.status(403).json({
      ok: false,
      error: 'Only active admins or editors can scan Instagram comments for leads.',
    });
  }

  if (process.env.META_IG_COMMENTS_ENABLED !== 'true') {
    return res.status(200).json({
      ok: false,
      status: 'not_configured',
      error: 'instagram_manage_comments scope is not enabled yet (META_IG_COMMENTS_ENABLED !== "true").',
    });
  }

  const accessToken = process.env.META_IG_ACCESS_TOKEN;
  if (!accessToken) {
    return res.status(200).json({
      ok: false,
      status: 'not_configured',
      error: 'META_IG_ACCESS_TOKEN is not configured on the server.',
    });
  }

  const customKeywords = Array.isArray(req.body?.keywords)
    ? req.body.keywords.map((k: unknown) => String(k || '').trim()).filter(Boolean)
    : [];
  const keywords = customKeywords.length > 0 ? customKeywords : DEFAULT_LEAD_INTENT_KEYWORDS;
  const targetItemId = req.body?.itemId ? String(req.body.itemId).trim() : null;

  let itemsQuery = supabaseAdmin
    .from('items')
    .select('id, ig_media_id, published_url')
    .eq('status', 'Posted')
    .not('ig_media_id', 'is', null)
    .order('actual_published_at', { ascending: false })
    .limit(25);

  if (targetItemId) {
    itemsQuery = itemsQuery.eq('id', targetItemId);
  }

  const { data: postedItems, error: itemsErr } = await itemsQuery;
  if (itemsErr) {
    return res.status(500).json({ ok: false, error: itemsErr.message });
  }

  let scannedItems = 0;
  let insertedCount = 0;
  const suggestionsToUpsert: Array<{
    source_item_id: string;
    ig_comment_id: string;
    ig_username: string;
    comment_text: string;
    post_url: string | null;
    matched_keyword: string;
    status: 'pending';
  }> = [];

  for (const item of postedItems || []) {
    if (!item.ig_media_id) continue;
    scannedItems += 1;

    const commentsRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(item.ig_media_id)}/comments?fields=id,text,username,timestamp&limit=50&access_token=${encodeURIComponent(accessToken)}`
    );

    if (!commentsRes.ok) {
      const errJson = (await commentsRes.json().catch(() => null)) as any;
      const errCode = errJson?.error?.code;
      const errMsg = String(errJson?.error?.message || `Meta comments fetch failed (${commentsRes.status}).`);
      if (commentsRes.status === 403 || errCode === 10 || errCode === 200) {
        return res.status(200).json({
          ok: false,
          status: 'not_configured',
          error: `Missing instagram_manage_comments permission: ${errMsg}`,
        });
      }
      continue;
    }

    const payload = (await commentsRes.json()) as {
      data?: Array<{ id?: string; text?: string; username?: string; timestamp?: string }>;
    };

    for (const comment of payload.data || []) {
      const commentId = String(comment?.id || '').trim();
      const text = String(comment?.text || '').trim();
      const username = String(comment?.username || '').trim();
      if (!commentId || !text || !username) continue;

      const matchedKeyword = findMatchedKeyword(text, keywords);
      if (!matchedKeyword) continue;

      suggestionsToUpsert.push({
        source_item_id: item.id,
        ig_comment_id: commentId,
        ig_username: username,
        comment_text: text,
        post_url: item.published_url || null,
        matched_keyword: matchedKeyword,
        status: 'pending',
      });
    }
  }

  if (suggestionsToUpsert.length > 0) {
    const { data: upserted, error: upsertErr } = await supabaseAdmin
      .from('instagram_lead_suggestions')
      .upsert(suggestionsToUpsert, {
        onConflict: 'ig_comment_id',
        ignoreDuplicates: true,
      })
      .select('id');

    if (upsertErr) {
      return res.status(500).json({ ok: false, error: upsertErr.message });
    }
    insertedCount = (upserted || []).length;
  }

  return res.status(200).json({
    ok: true,
    scannedItems,
    matchedCount: suggestionsToUpsert.length,
    insertedCount,
  });
}
