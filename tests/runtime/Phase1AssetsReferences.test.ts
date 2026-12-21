import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { validateGoogleDriveUrl } from '@/lib/storage';
import { AssetUploadManager } from '@/components/AssetUploadManager';
import { AddItemDrawer } from '@/components/AddItemDrawer';
import type { ReferenceItem, TeamMember } from '@/types';

const TEAM_MEMBERS: TeamMember[] = [
  {
    id: '22222222-2222-2222-2222-222222222222',
    name: 'Editor User',
    role: 'editor',
    isActive: true,
  },
];

const LIBRARY_REFS: ReferenceItem[] = [
  {
    id: 'lib-ref-1',
    label: 'Brand Lighting Guide',
    url: 'https://drive.google.com/file/d/lighting123/view',
    type: 'Inspiration',
    instruction: 'Match key light setup',
    pillar: 'Proof',
  },
  {
    id: 'lib-ref-2',
    label: 'Hook Formula Deck',
    url: 'https://docs.google.com/presentation/d/hooks456/edit',
    type: 'Competitor',
  },
];

describe('Phase 1: validateGoogleDriveUrl', () => {
  it('accepts valid HTTPS drive.google.com and docs.google.com URLs', () => {
    const driveRes = validateGoogleDriveUrl('  https://drive.google.com/file/d/1AbCDef/view?usp=sharing  ');
    expect(driveRes).toEqual({
      ok: true,
      url: 'https://drive.google.com/file/d/1AbCDef/view?usp=sharing',
    });

    const docsRes = validateGoogleDriveUrl('https://docs.google.com/document/d/1XyZ/edit');
    expect(docsRes).toEqual({
      ok: true,
      url: 'https://docs.google.com/document/d/1XyZ/edit',
    });
  });

  it('rejects non-HTTPS, javascript:, non-Drive hosts, and root Drive URLs', () => {
    expect(validateGoogleDriveUrl('').ok).toBe(false);
    expect(validateGoogleDriveUrl('http://drive.google.com/file/d/123/view').ok).toBe(false);
    expect(validateGoogleDriveUrl('javascript:alert(1)').ok).toBe(false);
    expect(validateGoogleDriveUrl('https://example.com/file/d/123/view').ok).toBe(false);
    expect(validateGoogleDriveUrl('https://drive.google.com/').ok).toBe(false);
  });
});

describe('Phase 1: AssetUploadManager Google Drive link mode', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('validates Drive URLs, displays permissions notice, submits external link, and opens external Drive URLs', async () => {
    const onAddExternalLink = vi.fn().mockResolvedValue({
      id: 'asset-drive-1',
      name: 'Raw 4K Cut',
      version: 'v1',
      storage_path: null,
      file_size: 0,
      mime_type: 'video/external-link',
      asset_type: 'external_link',
      external_url: 'https://drive.google.com/file/d/rawcut999/view',
      provider: 'google_drive',
    });
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

    const { rerender } = render(
      React.createElement(AssetUploadManager, {
        assets: [],
        canWrite: true,
        canDelete: true,
        onUpload: vi.fn(),
        onAddExternalLink,
        onDelete: vi.fn(),
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'GOOGLE DRIVE LINK' }));

    expect(
      screen.getByText(/Link-only reference: videos are not copied into Studio storage/i)
    ).toBeTruthy();

    const urlInput = screen.getByPlaceholderText('https://drive.google.com/file/d/...');
    const labelInput = screen.getByPlaceholderText('e.g. Raw 4K Edit — Final Cut');

    // Invalid URL shows validation error and does not call onAddExternalLink
    fireEvent.change(urlInput, { target: { value: 'https://example.com/not-drive' } });
    fireEvent.click(screen.getByRole('button', { name: /ATTACH DRIVE LINK AS V1/i }));
    expect(screen.getByText(/drive\.google\.com or docs\.google\.com/i)).toBeTruthy();
    expect(onAddExternalLink).not.toHaveBeenCalled();

    // Valid URL + label submits cleanly
    fireEvent.change(urlInput, { target: { value: 'https://drive.google.com/file/d/rawcut999/view' } });
    fireEvent.change(labelInput, { target: { value: 'Raw 4K Cut' } });
    fireEvent.click(screen.getByRole('button', { name: /ATTACH DRIVE LINK AS V1/i }));

    await waitFor(() => {
      expect(onAddExternalLink).toHaveBeenCalledTimes(1);
    });
    expect(onAddExternalLink).toHaveBeenCalledWith({
      url: 'https://drive.google.com/file/d/rawcut999/view',
      label: 'Raw 4K Cut',
      version: 'v1',
    });

    // Re-render with saved external link asset and verify badge + OPEN DRIVE action
    rerender(
      React.createElement(AssetUploadManager, {
        assets: [
          {
            id: 'asset-drive-1',
            name: 'Raw 4K Cut',
            version: 'v1',
            storage_path: null,
            file_size: 0,
            mime_type: 'video/external-link',
            asset_type: 'external_link',
            external_url: 'https://drive.google.com/file/d/rawcut999/view',
            provider: 'google_drive',
          },
        ],
        canWrite: true,
        canDelete: true,
        onUpload: vi.fn(),
        onAddExternalLink,
        onDelete: vi.fn(),
      })
    );

    expect(screen.getByText(/Google Drive Link\s*·\s*Attached/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /OPEN DRIVE/i }));
    expect(openSpy).toHaveBeenCalledWith(
      'https://drive.google.com/file/d/rawcut999/view',
      '_blank',
      'noopener,noreferrer'
    );
  });
});

describe('Phase 1: AddItemDrawer Reference Library picker', () => {
  afterEach(() => {
    cleanup();
  });

  it('selects references from Reference Library, deduplicates repeats, and passes references to onCreate', async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);

    render(
      React.createElement(AddItemDrawer, {
        open: true,
        defaultMonth: '2026-12',
        teamMembers: TEAM_MEMBERS,
        referenceLibrary: LIBRARY_REFS,
        onClose: vi.fn(),
        onCreate,
      })
    );

    fireEvent.change(screen.getByPlaceholderText(/Client Transformation Reel/i), {
      target: { value: 'Lighting Breakdown Reel' },
    });
    fireEvent.change(screen.getByDisplayValue('Select size...'), {
      target: { value: 'medium' },
    });

    const picker = screen.getByLabelText('Pick from Reference Library') as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: 'lib-ref-1' } });
    fireEvent.change(picker, { target: { value: 'lib-ref-1' } }); // duplicate ignored

    expect(screen.getAllByText('Brand Lighting Guide')).toHaveLength(1); // deduplicated selected chip

    // Bypass deadline with explicit exception reason so form submits cleanly
    fireEvent.click(screen.getByText('No deadline — explain why'));
    fireEvent.change(screen.getByPlaceholderText(/Reason why no deadline can be set/i), {
      target: { value: 'Waiting on client shoot schedule' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'CREATE ITEM' }));

    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledTimes(1);
    });

    const payload = onCreate.mock.calls[0][0];
    expect(payload.references).toHaveLength(1);
    expect(payload.references[0]).toMatchObject({
      libraryRefId: 'lib-ref-1',
      label: 'Brand Lighting Guide',
      url: 'https://drive.google.com/file/d/lighting123/view',
    });
  });
});
