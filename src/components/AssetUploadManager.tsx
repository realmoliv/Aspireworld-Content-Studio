import { useState, useRef } from 'react';
import { formatFileSize, getSignedAssetUrl, validateGoogleDriveUrl } from '@/lib/storage';

interface Asset {
  id?: string;
  name: string;
  version: string;
  asset_type?: 'upload' | 'external_link';
  external_url?: string | null;
  provider?: string | null;
  storage_path?: string | null;
  file_size?: number | null;
  mime_type?: string | null;
  uploaded_at?: string;
}

interface AssetUploadManagerProps {
  itemId: string;
  assets: Asset[];
  onUpload: (file: File, version: string) => Promise<any>;
  onAddExternalLink?: (input: { url: string; label?: string; version: string }) => Promise<any>;
  onDelete: (assetId: string, storagePath?: string | null) => Promise<void>;
  canWrite?: boolean;
  isAdmin?: boolean;
  canDelete?: boolean;
}

export function AssetUploadManager({
  itemId,
  assets,
  onUpload,
  onAddExternalLink,
  onDelete,
  canWrite = false,
  isAdmin = false,
  canDelete,
}: AssetUploadManagerProps) {
  const effectiveCanDelete = canDelete ?? isAdmin;
  const [sourceMode, setSourceMode] = useState<'upload' | 'drive'>('upload');
  const [driveUrl, setDriveUrl] = useState('');
  const [driveLabel, setDriveLabel] = useState('');
  const [version, setVersion] = useState<'v1' | 'v2' | 'final'>(() => {
    if (!assets || assets.length === 0) return 'v1';
    if (assets.length === 1) return 'v2';
    return 'final';
  });
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFile = async (file: File) => {
    if (!canWrite || !file) return;
    setError(null);

    // 50MB check
    if (file.size > 50 * 1024 * 1024) {
      setError(`File "${file.name}" exceeds the 50 MB limit (${formatFileSize(file.size)}).`);
      return;
    }

    setUploading(true);
    setUploadProgress(`Uploading ${file.name} (${formatFileSize(file.size)})...`);

    try {
      await onUpload(file, version);
      setUploadProgress(null);
      // Auto-advance version suggestion for next upload
      if (version === 'v1') setVersion('v2');
      else if (version === 'v2') setVersion('final');
    } catch (err: any) {
      setError(err.message || 'Upload failed. Please try again.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (!canWrite) return;
    const file = e.dataTransfer.files?.[0];
    if (file) handleFile(file);
  };

  const handleAddDriveLink = async () => {
    if (!canWrite || !onAddExternalLink) return;
    setError(null);
    const check = validateGoogleDriveUrl(driveUrl);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setUploading(true);
    setUploadProgress('Saving Google Drive link...');
    try {
      await onAddExternalLink({
        url: check.url,
        label: driveLabel.trim() || undefined,
        version,
      });
      setDriveUrl('');
      setDriveLabel('');
      setUploadProgress(null);
      if (version === 'v1') setVersion('v2');
      else if (version === 'v2') setVersion('final');
    } catch (err: any) {
      setError(err?.message || 'Failed to save Google Drive link.');
    } finally {
      setUploading(false);
    }
  };

  const handleDownload = async (asset: Asset) => {
    if (asset.asset_type === 'external_link' && asset.external_url) {
      window.open(asset.external_url, '_blank', 'noopener,noreferrer');
      return;
    }
    if (asset.storage_path) {
      const url = await getSignedAssetUrl(asset.storage_path);
      if (url) {
        window.open(url, '_blank', 'noopener,noreferrer');
      } else {
        alert('Could not generate download link for this asset.');
      }
    } else {
      alert(`Asset "${asset.name}" is a local mock reference without cloud storage.`);
    }
  };

  const handleDelete = async (asset: Asset) => {
    if (!effectiveCanDelete) return;
    if (!window.confirm(`Are you sure you want to delete ${asset.name}?`)) return;
    try {
      await onDelete(asset.id || '', asset.storage_path);
    } catch (err: any) {
      alert(`Failed to delete asset: ${err.message}`);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      {/* Version Selector */}
      {canWrite && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 'var(--space-1)' }}>
          <span style={{ font: '600 0.75rem "Barlow Condensed"', letterSpacing: '0.15em', color: 'var(--grey)' }}>
            CHOOSE VERSION TAG
          </span>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            {(['v1', 'v2', 'final'] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setVersion(v)}
                className={`btn ${version === v ? 'btn-primary' : 'btn-secondary'}`}
                style={{
                  fontSize: '0.75rem',
                  padding: '0.25rem 0.75rem',
                  textTransform: 'uppercase',
                  fontWeight: 600,
                  borderColor: version === v ? 'var(--red)' : undefined,
                }}
              >
                {v === 'final' ? '★ FINAL' : v}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Upload Drop Zone or External Google Drive Link */}
      {canWrite && onAddExternalLink && (
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button
            type="button"
            onClick={() => {
              setSourceMode('upload');
              setError(null);
            }}
            className={`btn ${sourceMode === 'upload' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ fontSize: '0.75rem', padding: '0.3rem 0.75rem' }}
          >
            UPLOAD FILE
          </button>
          <button
            type="button"
            onClick={() => {
              setSourceMode('drive');
              setError(null);
            }}
            className={`btn ${sourceMode === 'drive' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ fontSize: '0.75rem', padding: '0.3rem 0.75rem' }}
          >
            GOOGLE DRIVE LINK
          </button>
        </div>
      )}

      {canWrite && sourceMode === 'drive' && onAddExternalLink ? (
        <div
          style={{
            border: '1px solid var(--line)',
            background: 'var(--surface-2)',
            padding: 'var(--space-3)',
            borderRadius: '4px',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.6rem',
          }}
        >
          <label className="field">
            <span>GOOGLE DRIVE URL <b>REQUIRED</b></span>
            <input
              type="url"
              className="input"
              placeholder="https://drive.google.com/file/d/..."
              value={driveUrl}
              onChange={(e) => setDriveUrl(e.target.value)}
              disabled={uploading}
            />
          </label>
          <label className="field">
            <span>ASSET LABEL (OPTIONAL)</span>
            <input
              type="text"
              className="input"
              placeholder="e.g. Raw 4K Edit — Final Cut"
              value={driveLabel}
              onChange={(e) => setDriveLabel(e.target.value)}
              disabled={uploading}
            />
          </label>
          <p className="muted" style={{ margin: 0, fontSize: '0.76rem', lineHeight: 1.4 }}>
            Link-only reference: videos are not copied into Studio storage. Ensure Drive permissions grant access to the intended team members.
          </p>
          <div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={uploading || !driveUrl.trim()}
              onClick={() => void handleAddDriveLink()}
              style={{ fontSize: '0.78rem', padding: '0.45rem 0.9rem' }}
            >
              {uploading ? 'SAVING LINK...' : `ATTACH DRIVE LINK AS ${version.toUpperCase()}`}
            </button>
          </div>
        </div>
      ) : canWrite ? (
        <div
          className={`upload ${isDragging ? 'dragging' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          style={{
            cursor: uploading ? 'wait' : 'pointer',
            border: isDragging ? '2px dashed var(--red)' : '1px dashed var(--line)',
            background: isDragging ? 'rgba(252, 13, 18, 0.08)' : 'var(--surface-2)',
            padding: 'var(--space-4)',
            textAlign: 'center',
            borderRadius: '4px',
            transition: 'all 0.15s ease',
          }}
        >
          <span style={{ font: '600 0.7rem "Barlow Condensed"', letterSpacing: '0.15em', color: 'var(--grey)' }}>
            {uploading ? 'UPLOADING TO SUPABASE STORAGE...' : `UPLOAD ASSET AS ${version.toUpperCase()}`}
          </span>
          <strong style={{ display: 'block', fontSize: '1.1rem', margin: '0.35rem 0', fontFamily: 'Bebas Neue', letterSpacing: '0.05em' }}>
            {uploading ? 'PROCESSING FILE...' : 'DROP FILES HERE OR CLICK TO BROWSE'}
          </strong>
          <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--grey)' }}>
            Videos (MP4, MOV), Images (PNG, JPG, WebP), PDFs, Audio up to 50MB.
          </p>

          <input
            ref={fileInputRef}
            type="file"
            style={{ display: 'none' }}
            disabled={uploading}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleFile(file);
            }}
          />
        </div>
      ) : null}

      {/* Upload Feedback */}
      {uploadProgress && (
        <div style={{ padding: '0.5rem', background: 'rgba(255,255,255,0.05)', borderRadius: '4px', fontSize: '0.8rem', color: 'var(--white)' }}>
          ⏳ {uploadProgress}
        </div>
      )}

      {error && (
        <div style={{ padding: '0.5rem', background: 'rgba(252, 13, 18, 0.15)', borderLeft: '3px solid var(--red)', borderRadius: '4px', fontSize: '0.8rem', color: '#ff8888' }}>
          ⚠️ {error}
        </div>
      )}

      {/* Asset List */}
      <div className="asset-list" style={{ marginTop: 'var(--space-2)' }}>
        {assets.length === 0 ? (
          <div style={{ padding: 'var(--space-4)', textAlign: 'center', color: 'var(--grey)', fontSize: '0.85rem' }}>
            No assets uploaded yet. Upload a draft or final edit above.
          </div>
        ) : (
          assets.map((a, idx) => (
            <div
              key={a.id || idx}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: 'var(--space-2) var(--space-3)',
                background: 'var(--surface-2)',
                border: '1px solid var(--line)',
                borderRadius: '4px',
                marginBottom: '0.5rem',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', minWidth: 0 }}>
                <span
                  className="pill"
                  style={{
                    background: a.version.toLowerCase() === 'final' ? 'var(--red)' : 'var(--dark-grey)',
                    color: '#fff',
                    fontWeight: 700,
                    fontSize: '0.7rem',
                    padding: '0.2rem 0.5rem',
                  }}
                >
                  {a.version.toUpperCase()}
                </span>
                <div style={{ overflow: 'hidden' }}>
                  <strong style={{ display: 'block', fontSize: '0.9rem', whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }}>
                    {a.name}
                  </strong>
                  <small style={{ color: 'var(--grey)', fontSize: '0.75rem' }}>
                    {a.asset_type === 'external_link' ? 'Google Drive Link' : formatFileSize(a.file_size)}{' '}
                    {a.uploaded_at ? `· ${new Date(a.uploaded_at).toLocaleDateString()}` : '· Attached'}
                  </small>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={() => handleDownload(a)}
                  className="btn btn-secondary"
                  style={{ fontSize: '0.75rem', padding: '0.25rem 0.6rem' }}
                  title={a.asset_type === 'external_link' ? 'Open Google Drive link' : 'Open / Download asset'}
                >
                  {a.asset_type === 'external_link' ? 'OPEN DRIVE ↗' : 'VIEW ↗'}
                </button>
                {effectiveCanDelete && (
                  <button
                    type="button"
                    onClick={() => handleDelete(a)}
                    className="btn btn-secondary"
                    style={{ fontSize: '0.75rem', padding: '0.25rem 0.5rem', color: 'var(--red)' }}
                    title="Delete asset"
                  >
                    ✕
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
