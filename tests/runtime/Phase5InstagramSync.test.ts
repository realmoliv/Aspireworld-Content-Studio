import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import {
  extractInstagramShortcode,
  parseInstagramInsightsPayload,
} from '@/lib/instagramSync';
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

function makePostedIgItem(overrides: Partial<Item> = {}): Item {
  return {
    id: 'item-phase5-1',
    title: 'IG Auto Sync Reel',
    type: 'Reel',
    pillar: 'Proof',
    goal: 'Build Trust',
    date: '2026-12-20',
    time: '18:30',
    status: 'Posted',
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
    actualPublishedAt: '2026-12-20T13:05:00.000Z',
    publishedUrl: 'https://www.instagram.com/reel/C8xAbc123/',
    metricSnapshots: [],
    metricsSyncStatus: null,
    ...overrides,
  };
}

describe('Phase 5: Instagram Shortcode & Graph API Insights Parsing', () => {
  it('extracts shortcode from Instagram reel, p, and tv URLs and rejects others', () => {
    expect(extractInstagramShortcode('https://www.instagram.com/reel/C8xAbc123/?igsh=xyz')).toEqual({
      shortcode: 'C8xAbc123',
      kind: 'reel',
    });
    expect(extractInstagramShortcode('https://instagram.com/p/Post_99/')).toEqual({
      shortcode: 'Post_99',
      kind: 'p',
    });
    expect(extractInstagramShortcode('https://www.instagram.com/tv/TvItem1/')).toEqual({
      shortcode: 'TvItem1',
      kind: 'tv',
    });
    expect(extractInstagramShortcode('https://instagram.com/')).toBeNull();
    expect(extractInstagramShortcode('https://youtube.com/watch?v=123')).toBeNull();
  });

  it('parses Graph API v21.0 insights while preserving NULL for missing metrics and 0 for zero', () => {
    const parsed = parseInstagramInsightsPayload(
      { id: '1789001', like_count: 85, comments_count: 0 },
      [
        { name: 'views', values: [{ value: 4200 }] },
        { name: 'reach', total_value: { value: 3100 } },
        { name: 'saved', values: [{ value: 19 }] },
      ]
    );

    expect(parsed).toEqual({
      views: 4200,
      reach: 3100,
      likes: 85,
      commentsCount: 0,
      shares: null,
      saves: 19,
      profileVisits: null,
      follows: null,
      linkClicks: null,
      avgWatchTimeSec: null,
      notes: 'Auto-synced via Meta Graph API v21.0',
    });
  });
});

describe('Phase 5: DetailDrawer Auto-Sync Controls', () => {
  afterEach(() => {
    cleanup();
  });

  it('shows SYNC NOW button, triggers onSyncInstagramMetrics, and keeps manual entry collapsed by default', async () => {
    const onSyncInstagramMetrics = vi.fn().mockResolvedValue({ ok: true, status: 'synced' });
    const setToast = vi.fn();

    render(
      React.createElement(DetailDrawer, {
        item: makePostedIgItem({ metricsSyncStatus: 'synced' }),
        teamMembers: TEAM_MEMBERS,
        onClose: vi.fn(),
        onUpdate: vi.fn(),
        onCopy: vi.fn(),
        onDuplicate: vi.fn(),
        onDuplicateNext: vi.fn(),
        setToast,
        canWrite: true,
        onAddMetricSnapshot: vi.fn(),
        onSyncInstagramMetrics,
      })
    );

    expect(screen.getByText('AUTO-SYNCED')).toBeTruthy();
    expect(screen.queryByLabelText('Metric Views')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'SYNC NOW' }));
    await waitFor(() => {
      expect(onSyncInstagramMetrics).toHaveBeenCalledTimes(1);
    });
    expect(setToast).toHaveBeenCalledWith('Instagram metrics synced.');
  });
});
