import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import {
  buildMetricSnapshotInput,
  formatMetricValue,
  parseOptionalNonNegativeMetric,
} from '@/lib/publishing';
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

function makePostedItem(overrides: Partial<Item> = {}): Item {
  return {
    id: 'item-phase4-1',
    title: 'Published Proof Reel',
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
    publishedUrl: 'https://www.instagram.com/reel/Proof99/',
    metricSnapshots: [],
    ...overrides,
  };
}

describe('Phase 4: NULL-preserving metric parsing and formatting', () => {
  it('preserves NULL for blank inputs and explicit 0 for zero inputs', () => {
    expect(parseOptionalNonNegativeMetric('')).toEqual({ ok: true, value: null });
    expect(parseOptionalNonNegativeMetric('   ')).toEqual({ ok: true, value: null });
    expect(parseOptionalNonNegativeMetric('0')).toEqual({ ok: true, value: 0 });
    expect(parseOptionalNonNegativeMetric('-1').ok).toBe(false);
    expect(parseOptionalNonNegativeMetric('12.5', { integer: true }).ok).toBe(false);
    expect(parseOptionalNonNegativeMetric('12.5', { integer: false })).toEqual({
      ok: true,
      value: 12.5,
    });
  });

  it('rejects all-blank snapshots and preserves null vs 0 in buildMetricSnapshotInput', () => {
    expect(buildMetricSnapshotInput({}).ok).toBe(false);

    const res = buildMetricSnapshotInput({
      views: '1500',
      likes: '0',
      reach: '',
      avgWatchTimeSec: '14.25',
    });
    expect(res).toEqual({
      ok: true,
      data: {
        views: 1500,
        reach: null,
        likes: 0,
        commentsCount: null,
        shares: null,
        saves: null,
        profileVisits: null,
        follows: null,
        linkClicks: null,
        avgWatchTimeSec: 14.25,
        notes: null,
      },
    });
  });

  it('formats NULL as em-dash and never coerces NULL to 0', () => {
    expect(formatMetricValue(null)).toBe('—');
    expect(formatMetricValue(undefined)).toBe('—');
    expect(formatMetricValue(0)).toBe('0');
    expect(formatMetricValue(1200)).toBe('1,200');
  });
});

describe('Phase 4: DetailDrawer Manual Analytics Snapshot UI', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders NULL metrics as — and submits NULL-preserving manual snapshots', async () => {
    const onAddMetricSnapshot = vi.fn().mockResolvedValue(undefined);

    render(
      React.createElement(DetailDrawer, {
        item: makePostedItem({
          metricSnapshots: [
            {
              id: 'snap-1',
              itemId: 'item-phase4-1',
              source: 'manual',
              capturedAt: '2026-12-21T10:00:00.000Z',
              views: 900,
              reach: null,
              likes: 45,
              commentsCount: null,
              shares: null,
              saves: null,
              profileVisits: null,
              follows: null,
              linkClicks: null,
              avgWatchTimeSec: null,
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
        onAddMetricSnapshot,
      })
    );

    expect(screen.getByText('900')).toBeTruthy();
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(1);

    // Open manual fallback form
    fireEvent.click(screen.getByRole('button', { name: 'MANUAL FALLBACK' }));

    // Submitting blank form shows validation error and does not call callback
    fireEvent.click(screen.getByRole('button', { name: 'SAVE METRIC SNAPSHOT' }));
    expect(screen.getByText(/Enter at least one metric value/i)).toBeTruthy();
    expect(onAddMetricSnapshot).not.toHaveBeenCalled();

    // Entering Views = 1200 and Likes = 0 leaves others null
    fireEvent.change(screen.getByLabelText('Metric Views'), { target: { value: '1200' } });
    fireEvent.change(screen.getByLabelText('Metric Likes'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'SAVE METRIC SNAPSHOT' }));

    await waitFor(() => {
      expect(onAddMetricSnapshot).toHaveBeenCalledWith({
        views: 1200,
        reach: null,
        likes: 0,
        commentsCount: null,
        shares: null,
        saves: null,
        profileVisits: null,
        follows: null,
        linkClicks: null,
        avgWatchTimeSec: null,
        notes: null,
      });
    });
  });
});
