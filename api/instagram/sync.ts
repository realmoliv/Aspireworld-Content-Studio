import { getSupabaseAdmin, syncItemInstagramMetrics } from './_syncHelper.js';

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
    return res.status(403).json({ ok: false, error: 'Only active admins or editors can trigger metrics sync.' });
  }

  const itemId = String(req.body?.itemId || '').trim();
  const overrideUrl = req.body?.publishedUrl ? String(req.body.publishedUrl).trim() : undefined;
  if (!itemId) {
    return res.status(400).json({ ok: false, error: 'itemId is required.' });
  }

  const { data: itemRow, error: itemErr } = await supabaseAdmin
    .from('items')
    .select('id, published_url, ig_media_id')
    .eq('id', itemId)
    .single();

  if (itemErr || !itemRow) {
    return res.status(404).json({ ok: false, error: 'Item not found.' });
  }

  const result = await syncItemInstagramMetrics(
    supabaseAdmin,
    {
      id: itemRow.id,
      published_url: overrideUrl || itemRow.published_url,
      ig_media_id: itemRow.ig_media_id,
    },
    userRes.user.id
  );

  return res.status(200).json(result);
}
