import { getSupabaseAdmin } from './_syncHelper.js';

type TokenHealthStatus = 'ok' | 'expiring_soon' | 'expired' | 'missing';

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    return res.status(200).json({
      ok: false,
      status: 'missing' as TokenHealthStatus,
      expiresAt: null,
      daysRemaining: null,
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

  if (!profile || profile.is_active !== true || profile.role !== 'admin') {
    return res.status(403).json({ ok: false, error: 'Only active admins can inspect Instagram token health.' });
  }

  const accessToken = process.env.META_IG_ACCESS_TOKEN;
  const igUserId = process.env.META_IG_USER_ID;

  if (!accessToken) {
    return res.status(200).json({
      ok: true,
      status: 'missing' as TokenHealthStatus,
      expiresAt: null,
      daysRemaining: null,
    });
  }

  const appId = process.env.META_APP_ID;
  const appSecret = process.env.META_APP_SECRET;

  try {
    if (appId && appSecret) {
      const appAccessToken = `${appId}|${appSecret}`;
      const debugRes = await fetch(
        `https://graph.facebook.com/v21.0/debug_token?input_token=${encodeURIComponent(accessToken)}&access_token=${encodeURIComponent(appAccessToken)}`
      );
      const debugJson = (await debugRes.json()) as any;
      const data = debugJson?.data;

      if (!debugRes.ok || !data || data.is_valid === false || data.error) {
        return res.status(200).json({
          ok: true,
          status: 'expired' as TokenHealthStatus,
          expiresAt: data?.expires_at ? new Date(data.expires_at * 1000).toISOString() : null,
          daysRemaining: 0,
          message: data?.error?.message || debugJson?.error?.message || 'Meta access token is invalid or expired.',
        });
      }

      const rawExpiresAt = typeof data.expires_at === 'number' && data.expires_at > 0 ? data.expires_at : null;
      const expiresAt = rawExpiresAt ? new Date(rawExpiresAt * 1000).toISOString() : null;
      const daysRemaining = rawExpiresAt
        ? Math.floor((rawExpiresAt * 1000 - Date.now()) / (24 * 60 * 60 * 1000))
        : null;

      let status: TokenHealthStatus = 'ok';
      if (daysRemaining !== null && daysRemaining <= 0) {
        status = 'expired';
      } else if (daysRemaining !== null && daysRemaining <= 10) {
        status = 'expiring_soon';
      }

      return res.status(200).json({
        ok: true,
        status,
        expiresAt,
        daysRemaining,
      });
    }

    const targetNode = igUserId ? encodeURIComponent(igUserId) : 'me';
    const checkRes = await fetch(
      `https://graph.facebook.com/v21.0/${targetNode}?fields=id&access_token=${encodeURIComponent(accessToken)}`
    );

    if (checkRes.ok) {
      return res.status(200).json({
        ok: true,
        status: 'ok' as TokenHealthStatus,
        expiresAt: null,
        daysRemaining: null,
      });
    }

    const errJson = (await checkRes.json().catch(() => null)) as any;
    const isExpired = checkRes.status === 401 || errJson?.error?.code === 190;

    return res.status(200).json({
      ok: true,
      status: (isExpired ? 'expired' : 'expired') as TokenHealthStatus,
      expiresAt: null,
      daysRemaining: isExpired ? 0 : null,
      message: errJson?.error?.message || `Meta Graph API returned HTTP ${checkRes.status}.`,
    });
  } catch (err: any) {
    return res.status(200).json({
      ok: false,
      status: 'expired' as TokenHealthStatus,
      expiresAt: null,
      daysRemaining: null,
      error: err?.message || 'Failed to verify Meta access token.',
    });
  }
}
