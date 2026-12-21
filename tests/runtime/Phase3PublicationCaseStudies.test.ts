import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { doesContentTypeRequirePublishedUrl, validatePublishedUrl } from '@/lib/publishing';
import { DetailDrawer } from '@/views/DetailDrawer';
import type { Item, TeamMember } from '@/types';

const TEAM_MEMBERS: TeamMember[] = [
  {
    id: '22222222-2222-2222-2222-222222222222',
    full_name: 'Editor User',
    role: 'editor',
    avatar_initials: 'EU',
    is_active: true,
  },
];

function makeItem(overrides: Partial<Item> = {}): Item {
  return {
    id: 'item-phase3-1',
    title: 'Case Study Proof Reel',
    type: 'Reel',
    pillar: 'Proof',
    goal: 'Build Trust',
    date: '2026-12-20',
    time: '18:30',
    status: 'Scheduled',
    size: 'medium',
    assignee: 'Editor User',
    assigneeId: '22222222-2222-2222-2222-222222222222',
    priority: 'High',
    brief: 'Brief text',
    copy: { onScreen: '', caption: '', hashtags: '', cta: '', script: '' },
    specs: [],
    references: [],
    shots: [],
    assets: [],
    checklist: [],
    comments: [],
    scheduledAt: '2026-12-20T13:00:00.000Z',
    scheduledTimezone: 'Asia/Kolkata',
    schedulingMethod: 'meta_business_suite',
    tasks: [],
    scheduleHistory: [],
    urlHistory: [],
    caseStudy: null,
    ...overrides,
  };
}

describe('Phase 3: Published URL validation', () => {
  it('requires published URL for external formats and makes it optional for Story / Story series', () => {
    expect(doesContentTypeRequirePublishedUrl('Reel')).toBe(true);
    expect(doesContentTypeRequirePublishedUrl('Post')).toBe(true);
    expect(doesContentTypeRequirePublishedUrl('Story')).toBe(false);
    expect(doesContentTypeRequirePublishedUrl('Story series')).toBe(false);
  });

  it('validates Instagram and HTTPS URLs and rejects insecure/root links', () => {
    expect(validatePublishedUrl('https://www.instagram.com/reel/C8x123Abc/', { required: true })).toEqual({
      ok: true,
      url: 'https://www.instagram.com/reel/C8x123Abc/',
    });
    expect(validatePublishedUrl('https://instagram.com/p/XYZ999/', { required: true }).ok).toBe(true);
    expect(validatePublishedUrl('', { required: false })).toEqual({ ok: true, url: null });
    expect(validatePublishedUrl('', { required: true }).ok).toBe(false);
    expect(validatePublishedUrl('http://www.instagram.com/reel/C8x123Abc/', { required: true }).ok).toBe(false);
    expect(validatePublishedUrl('https://instagram.com/', { required: true }).ok).toBe(false);
    expect(validatePublishedUrl('javascript:alert(1)', { required: true }).ok).toBe(false);
  });
});

describe('Phase 3: DetailDrawer Publication Confirmation & Case Study UI', () => {
  afterEach(() => {
    cleanup();
  });

  it('enforces published URL on Reel confirmation and allows optional URL for Story', async () => {
    const onConfirmPublication = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      React.createElement(DetailDrawer, {
        item: makeItem({ type: 'Reel', status: 'Scheduled' }),
        teamMembers: TEAM_MEMBERS,
        onClose: vi.fn(),
        onUpdate: vi.fn(),
        onCopy: vi.fn(),
        onDuplicate: vi.fn(),
        onDuplicateNext: vi.fn(),
        setToast: vi.fn(),
        canWrite: true,
        onConfirmPublication,
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM PUBLICATION' }));
    fireEvent.click(screen.getByRole('button', { name: 'MARK AS POSTED' }));

    expect(screen.getByText(/Published URL is required for this content type/i)).toBeTruthy();
    expect(onConfirmPublication).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText('https://www.instagram.com/reel/...'), {
      target: { value: 'https://www.instagram.com/reel/LaunchReel99/' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'MARK AS POSTED' }));

    await waitFor(() => {
      expect(onConfirmPublication).toHaveBeenCalledWith({
        actualPublishedAt: '2026-12-20T13:00:00.000Z',
        publishedUrl: 'https://www.instagram.com/reel/LaunchReel99/',
      });
    });

    // Story item allows empty URL
    const storyConfirm = vi.fn().mockResolvedValue(undefined);
    rerender(
      React.createElement(DetailDrawer, {
        item: makeItem({ id: 'item-story-1', type: 'Story', status: 'Scheduled' }),
        teamMembers: TEAM_MEMBERS,
        onClose: vi.fn(),
        onUpdate: vi.fn(),
        onCopy: vi.fn(),
        onDuplicate: vi.fn(),
        onDuplicateNext: vi.fn(),
        setToast: vi.fn(),
        canWrite: true,
        onConfirmPublication: storyConfirm,
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM PUBLICATION' }));
    fireEvent.click(screen.getByRole('button', { name: 'MARK AS POSTED' }));

    await waitFor(() => {
      expect(storyConfirm).toHaveBeenCalledWith({
        actualPublishedAt: '2026-12-20T13:00:00.000Z',
        publishedUrl: undefined,
      });
    });
  });

  it('supports post-publish URL correction and case study saving on Posted items', async () => {
    const onUpdatePublishedUrl = vi.fn().mockResolvedValue(undefined);
    const onUpsertCaseStudy = vi.fn().mockResolvedValue(undefined);

    render(
      React.createElement(DetailDrawer, {
        item: makeItem({
          status: 'Posted',
          actualPublishedAt: '2026-12-20T13:05:00.000Z',
          publishedUrl: 'https://www.instagram.com/reel/OldSlug/',
          urlHistory: [
            {
              id: 'uh-1',
              itemId: 'item-phase3-1',
              publishedUrl: 'https://www.instagram.com/reel/OldSlug/',
              reason: 'Initial publication confirmation',
              createdAt: '2026-12-20T13:05:00.000Z',
            },
          ],
        }),
        teamMembers: TEAM_MEMBERS,
        onClose: vi.fn(),
        onUpdate: vi.fn(),
        onCopy: vi.fn(),
        onDuplicate: vi.fn(),
        onDuplicateNext: vi.fn(),
        setToast: vi.fn(),
        canWrite: true,
        onUpdatePublishedUrl,
        onUpsertCaseStudy,
      })
    );

    // Correct URL
    fireEvent.click(screen.getByRole('button', { name: 'CORRECT URL' }));
    fireEvent.change(screen.getByPlaceholderText('https://www.instagram.com/reel/...'), {
      target: { value: 'https://www.instagram.com/reel/FixedSlug/' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Reason for URL correction/i), {
      target: { value: 'Updated to canonical permalink' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'SAVE URL CORRECTION' }));

    await waitFor(() => {
      expect(onUpdatePublishedUrl).toHaveBeenCalledWith({
        publishedUrl: 'https://www.instagram.com/reel/FixedSlug/',
        reason: 'Updated to canonical permalink',
      });
    });

    // Save Case Study
    fireEvent.change(screen.getByPlaceholderText(/What problem or campaign goal/i), {
      target: { value: 'Needed high-trust client proof' },
    });
    fireEvent.change(screen.getByPlaceholderText(/How was the creative executed/i), {
      target: { value: 'Shot 72h transformation reel' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Key results, audience response/i), {
      target: { value: 'Generated 18 qualified DMs' },
    });
    fireEvent.change(screen.getByLabelText('Case study status'), {
      target: { value: 'published' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'SAVE CASE STUDY' }));

    await waitFor(() => {
      expect(onUpsertCaseStudy).toHaveBeenCalledWith({
        challenge: 'Needed high-trust client proof',
        execution: 'Shot 72h transformation reel',
        outcomeSummary: 'Generated 18 qualified DMs',
        status: 'published',
      });
    });
  });
});
