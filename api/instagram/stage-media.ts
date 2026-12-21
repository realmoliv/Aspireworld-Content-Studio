import { getSupabaseAdmin } from './_syncHelper.js';

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
};

function extractDriveFileId(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'drive.google.com' && host !== 'docs.google.com') {
      return null;
    }
    const pathMatch = /\/file\/d\/([A-Za-z0-9_-]+)/.exec(parsed.pathname);
    if (pathMatch?.[1]) return pathMatch[1];
    const idParam = parsed.searchParams.get('id');
    if (idParam && /^[A-Za-z0-9_-]+$/.test(idParam)) return idParam;
    return null;
  } catch {
    return null;
  }
}

function inferExtension(contentType: string, fallbackName?: string): string {
  const baseType = contentType.split(';')[0].trim().toLowerCase();
  if (MIME_TO_EXT[baseType]) return MIME_TO_EXT[baseType];
  if (fallbackName) {
    const ext = fallbackName.split('.').pop()?.toLowerCase();
    if (ext && ['jpg', 'jpeg', 'png', 'webp', 'mp4', 'mov'].includes(ext)) {
      return ext === 'jpeg' ? 'jpg' : ext;
    }
  }
  return 'bin';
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
    return res.status(403).json({ ok: false, error: 'Only active admins or editors can stage media.' });
  }

  const itemId = String(req.body?.itemId || '').trim();
  const driveUrl = req.body?.driveUrl ? String(req.body.driveUrl).trim() : '';
  const storagePath = req.body?.storagePath ? String(req.body.storagePath).trim() : '';
  const sourceBucket = req.body?.sourceBucket ? String(req.body.sourceBucket).trim() : 'content-assets';

  if (!itemId) {
    return res.status(400).json({ ok: false, error: 'itemId is required.' });
  }
  if (!driveUrl && !storagePath) {
    return res.status(400).json({ ok: false, error: 'Provide either driveUrl or storagePath to stage media.' });
  }

  const { data: itemRow, error: itemErr } = await supabaseAdmin
    .from('items')
    .select('id')
    .eq('id', itemId)
    .single();

  if (itemErr || !itemRow) {
    return res.status(404).json({ ok: false, error: 'Item not found.' });
  }

  try {
    let stagedPath: string;

    if (storagePath && sourceBucket === 'publish-staging') {
      stagedPath = storagePath;
    } else if (storagePath) {
      const { data: downloaded, error: dlErr } = await supabaseAdmin.storage
        .from(sourceBucket)
        .download(storagePath);

      if (dlErr || !downloaded) {
        return res.status(400).json({
          ok: false,
          error: dlErr?.message || `Failed to download asset from ${sourceBucket}.`,
        });
      }

      const contentType = downloaded.type || 'application/octet-stream';
      const ext = inferExtension(contentType, storagePath);
      if (ext === 'bin') {
        return res.status(400).json({
          ok: false,
          error: 'Unsupported media type for Instagram staging. Use JPG, PNG, WEBP, MP4, or MOV.',
        });
      }

      const buffer = Buffer.from(await downloaded.arrayBuffer());
      stagedPath = `${itemId}/${Date.now()}-staged.${ext}`;
      const { error: uploadErr } = await supabaseAdmin.storage
        .from('publish-staging')
        .upload(stagedPath, buffer, { contentType, upsert: true });

      if (uploadErr) {
        return res.status(500).json({ ok: false, error: uploadErr.message });
      }
    } else {
      const fileId = extractDriveFileId(driveUrl);
      if (!fileId) {
        return res.status(400).json({
          ok: false,
          error: 'Invalid Google Drive URL. Expected a drive.google.com file link.',
        });
      }

      const downloadUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
      const driveRes = await fetch(downloadUrl, { redirect: 'follow' });
      const contentType = String(driveRes.headers.get('content-type') || '').toLowerCase();

      if (!driveRes.ok || contentType.includes('text/html')) {
        return res.status(422).json({
          ok: false,
          error:
            'Google Drive file is not publicly downloadable (received HTML/login page). Set Drive sharing to "Anyone with the link" or upload the file directly in the ASSETS tab.',
        });
      }

      const ext = inferExtension(contentType);
      if (ext === 'bin') {
        return res.status(400).json({
          ok: false,
          error: `Unsupported Drive media type "${contentType || 'unknown'}". Instagram requires JPG, PNG, WEBP, MP4, or MOV.`,
        });
      }

      const buffer = Buffer.from(await driveRes.arrayBuffer());
      if (buffer.byteLength === 0) {
        return res.status(422).json({ ok: false, error: 'Downloaded Google Drive file is empty.' });
      }

      stagedPath = `${itemId}/${Date.now()}-${fileId}.${ext}`;
      const { error: uploadErr } = await supabaseAdmin.storage
        .from('publish-staging')
        .upload(stagedPath, buffer, { contentType: contentType.split(';')[0].trim(), upsert: true });

      if (uploadErr) {
        return res.status(500).json({ ok: false, error: uploadErr.message });
      }
    }

    const { data: pubData } = supabaseAdmin.storage.from('publish-staging').getPublicUrl(stagedPath);
    const stagedUrl = pubData?.publicUrl;
    if (!stagedUrl) {
      return res.status(500).json({ ok: false, error: 'Could not resolve public URL for staged media.' });
    }

    const { error: updateErr } = await supabaseAdmin
      .from('items')
      .update({
        staged_media_url: stagedUrl,
        staged_media_path: stagedPath,
      })
      .eq('id', itemId);

    if (updateErr) {
      return res.status(500).json({ ok: false, error: updateErr.message });
    }

    return res.status(200).json({
      ok: true,
      stagedMediaUrl: stagedUrl,
      stagedMediaPath: stagedPath,
    });
  } catch (err: any) {
    return res.status(500).json({
      ok: false,
      error: err?.message || 'Failed to stage media for publishing.',
    });
  }
}
