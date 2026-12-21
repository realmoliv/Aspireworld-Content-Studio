import { getSupabaseAdmin, syncItemInstagramMetrics } from './_syncHelper.js';

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const cronSecret = process.env.CRON_SECRET;
  const authHeader = String(req.headers?.authorization || '');
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return res.status(401).json({ ok: false, error: 'Unauthorized cron request.' });
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    return res.status(200).json({ ok: false, status: 'not_configured', synced: 0, skipped: 0, failed: 0 });
  }

  const sixtyDaysAgo = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
  const { data: postedItems, error } = await supabaseAdmin
    .from('items')
    .select('id, published_url, ig_media_id, actual_published_at')
    .eq('status', 'Posted')
    .not('published_url', 'is', null)
    .gte('actual_published_at', sixtyDaysAgo)
    .order('actual_published_at', { ascending: false })
    .limit(50);

  if (error) {
    return res.status(500).json({ ok: false, error: error.message });
  }

  let synced = 0;
  let skipped = 0;
  let failed = 0;

  for (const item of postedItems || []) {
    const result = await syncItemInstagramMetrics(supabaseAdmin, item, null);
    if (result.status === 'synced') synced += 1;
    else if (result.status === 'skipped' || result.status === 'not_configured') skipped += 1;
    else failed += 1;
  }

  return res.status(200).json({ ok: true, total: (postedItems || []).length, synced, skipped, failed });
}
