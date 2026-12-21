import { getSupabaseAdmin, syncItemInstagramMetrics, verifyStudioBearerUser } from './_syncHelper.js';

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

  const auth = await verifyStudioBearerUser(
    supabaseAdmin,
    req.headers?.authorization,
    ['admin', 'editor'],
    'Only active admins or editors can trigger metrics sync.'
  );
  if (!auth.ok) {
    return res.status(auth.status).json({ ok: false, error: auth.error });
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
    auth.userId
  );

  return res.status(200).json(result);
}
