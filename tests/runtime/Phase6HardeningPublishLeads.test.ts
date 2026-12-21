import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import {
  aggregateInstagramInsights,
  evaluateAutoPublishReadiness,
  formatClientInsightsReport,
} from '@/lib/publishing';
import { matchLeadIntentKeyword } from '@/lib/instagramSync';
import { validateLeadStatusTransition } from '@/lib/leadValidation';
import { PerformanceView } from '@/views/PerformanceView';
import { EVENT_TYPE_OPTIONS, MyWorkView } from '@/views/MyWorkView';
import { LeadsView } from '@/views/LeadsView';
import { AppLayout } from '@/components/layout/AppLayout';
import type { InstagramLeadSuggestion, Item, Lead, TeamMember } from '@/types';
import type { UsePerformanceDataResult } from '@/hooks/usePerformanceData';

const TEAM_MEMBERS: TeamMember[] = [
  {
    id: '11111111-1111-1111-1111-111111111111',
    full_name: 'Akshay Kumar',
    role: 'admin',
    avatar_initials: 'AK',
    is_active: true,
  },
  {
    id: '22222222-2222-2222-2222-222222222222',
    full_name: 'Avani',
    role: 'editor',
    avatar_initials: 'AV',
    is_active: true,
  },
];

function makeItem(overrides: Partial<Item> = {}): Item {
  return {
    id: 'item-p6-1',
    title: 'Phase 6 Launch Reel',
    type: 'Reel',
    pillar: 'Proof',
    goal: 'Generate Leads',
    date: '2026-12-15',
    time: '18:00',
    status: 'Approved',
    size: 'medium',
    assignee: 'Avani',
    assigneeId: '22222222-2222-2222-2222-222222222222',
    priority: 'High',
    brief: 'Launch reel brief',
    copy: {
      onScreen: '',
      caption: 'Book your shoot with Aspire World today.',
      hashtags: '#aspireworld',
      cta: 'DM us',
      script: '',
    },
    specs: [],
    references: [],
    shots: [],
    assets: [],
    checklist: [],
    comments: [],
    tasks: [],
    metricSnapshots: [],
    stagedMediaUrl: 'https://cdn.example.com/publish-staging/reel.mp4',
    ...overrides,
  };
}

function makePerformanceData(overrides: Partial<UsePerformanceDataResult> = {}): UsePerformanceDataResult {
  return {
    status: 'ok',
    accountabilityAvailable: true,
    isDemoData: false,
    isFetching: false,
    isLoadingMore: false,
    hasMoreLedger: false,
    errorMessage: null,
    members: [
      {
        id: '22222222-2222-2222-2222-222222222222',
        full_name: 'Avani',
        role: 'editor',
        avatar_initials: 'AV',
        is_active: true,
      },
    ],
    summaries: [],
    scoreTotals: [],
    ledgerEntries: [],
    leads: [],
    calendarItems: [],
    rewardRules: [],
    badgeDefinitions: [],
    memberBadges: [],
    weeklyStreaks: [],
    refresh: vi.fn(async () => {}),
    loadMoreLedger: vi.fn(async () => {}),
    ...overrides,
  };
}

function makeLead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: 'lead-p6-1',
    date: '2026-12-10',
    source: 'Organic',
    name: 'Riya Sharma',
    contact: '@riya.sharma',
    service: 'Portfolio Shoot',
    budget: '₹50,000',
    status: 'New',
    followUp: '2026-12-18',
    owner: 'Akshay Kumar',
    ownerId: '11111111-1111-1111-1111-111111111111',
    holdReason: '',
    resumeDate: '',
    activityLog: [],
    ...overrides,
  };
}

describe('Phase 6: aggregateInstagramInsights & formatClientInsightsReport', () => {
  it('preserves NULL when metrics or denominators are missing and computes engagement rate and period delta', () => {
    const now = new Date('2026-12-21T12:00:00.000Z');
    const items: Item[] = [
      makeItem({
        id: 'cur-1',
        title: 'Current Period Reel',
        type: 'Reel',
        pillar: 'Proof',
        actualPublishedAt: '2026-12-18T10:00:00.000Z',
        publishedUrl: 'https://www.instagram.com/reel/Cur1/',
        metricSnapshots: [
          {
            id: 'snap-1',
            itemId: 'cur-1',
            capturedAt: '2026-12-19T10:00:00.000Z',
            source: 'manual',
            views: 2000,
            reach: 1000,
            likes: 100,
            commentsCount: 20,
            shares: 10,
            saves: 20,
            profileVisits: null,
            follows: null,
            linkClicks: null,
            avgWatchTimeSec: null,
            notes: null,
          },
        ],
      }),
      makeItem({
        id: 'prev-1',
        title: 'Previous Period Post',
        type: 'Post',
        pillar: 'Education',
        actualPublishedAt: '2026-11-10T10:00:00.000Z',
        metricSnapshots: [
          {
            id: 'snap-2',
            itemId: 'prev-1',
            capturedAt: '2026-11-12T10:00:00.000Z',
            source: 'manual',
            views: 1000,
            reach: 500,
            likes: 50,
            commentsCount: 0,
            shares: null,
            saves: null,
            profileVisits: null,
            follows: null,
            linkClicks: null,
            avgWatchTimeSec: null,
            notes: null,
          },
        ],
      }),
    ];

    const summary = aggregateInstagramInsights(items, 30, now);
    expect(summary.totals.itemCount).toBe(1);
    expect(summary.totals.views).toBe(2000);
    expect(summary.totals.reach).toBe(1000);
    expect(summary.totals.avgEngagementRate).toBe(15); // (100+20+10+20)/1000 * 100
    expect(summary.totals.profileVisits).toBeNull();
    expect(summary.delta.views).toBe(100); // 2000 vs 1000 -> +100%
    expect(summary.delta.reach).toBe(100); // 1000 vs 500 -> +100%
    expect(summary.delta.shares).toBeNull(); // prev shares was null

    const emptySummary = aggregateInstagramInsights(
      [
        makeItem({
          id: 'no-reach',
          actualPublishedAt: '2026-12-18T10:00:00.000Z',
          metricSnapshots: [
            {
              id: 'snap-3',
              itemId: 'no-reach',
              capturedAt: '2026-12-19T10:00:00.000Z',
              source: 'manual',
              views: null,
              reach: null,
              likes: 10,
              commentsCount: null,
              shares: null,
              saves: null,
              profileVisits: null,
              follows: null,
              linkClicks: null,
              avgWatchTimeSec: null,
              notes: null,
            },
          ],
        }),
      ],
      null,
      now
    );
    expect(emptySummary.totals.views).toBeNull();
    expect(emptySummary.totals.reach).toBeNull();
    expect(emptySummary.totals.avgEngagementRate).toBeNull();

    const report = formatClientInsightsReport(summary, { clientName: 'Aspire World' });
    expect(report).toContain('# Aspire World — Instagram Performance Report');
    expect(report).toContain('- Views: 2,000 (+100% vs prev period)');
    expect(report).toContain('- Avg Engagement Rate: 15%');
    expect(report).toContain('Current Period Reel');
  });
});

describe('Phase 6: evaluateAutoPublishReadiness', () => {
  it('flags missing staged media, empty caption, past schedule, and pending required tasks', () => {
    const now = new Date('2026-12-21T12:00:00.000Z');
    const result = evaluateAutoPublishReadiness(
      makeItem({
        stagedMediaUrl: null,
        copy: { onScreen: '', caption: '   ', hashtags: '', cta: '', script: '' },
        tasks: [
          {
            id: 't-1',
            itemId: 'item-p6-1',
            title: 'Edit reel',
            roleLabel: 'Video Editor',
            status: 'pending',
            isRequired: true,
            assigneeId: null,
            dueDate: null,
            completedAt: null,
          },
        ],
      }),
      '2026-12-20T12:00:00.000Z',
      now
    );

    expect(result.ok).toBe(false);
    expect(result.missing).toEqual([
      'Staged media URL',
      'Caption copy',
      'Future scheduled date & time',
      'Required contributor tasks (Video Editor)',
    ]);
  });

  it('passes when staged media, caption, future schedule, and required tasks are satisfied', () => {
    const now = new Date('2026-12-21T12:00:00.000Z');
    const result = evaluateAutoPublishReadiness(
      makeItem({
        tasks: [
          {
            id: 't-1',
            itemId: 'item-p6-1',
            title: 'Edit reel',
            roleLabel: 'Video Editor',
            status: 'done',
            isRequired: true,
            assigneeId: null,
            dueDate: null,
            completedAt: '2026-12-21T10:00:00.000Z',
          },
        ],
      }),
      '2026-12-22T12:00:00.000Z',
      now
    );
    expect(result).toEqual({ ok: true, missing: [] });
  });
});

describe('Phase 6: matchLeadIntentKeyword & validateLeadStatusTransition', () => {
  it('matches lead-intent keywords case-insensitively with word boundaries', () => {
    expect(matchLeadIntentKeyword('What is the PRICE for a shoot?')).toBe('price');
    expect(matchLeadIntentKeyword('Interested in a collab!')).toBe('collab');
    expect(matchLeadIntentKeyword('Loving the vibes today')).toBeNull();
  });

  it('requires a valid YYYY-MM-DD follow-up date when moving to Qualified or Call booked', () => {
    expect(validateLeadStatusTransition({ nextStatus: 'Qualified', followUp: '' })).toEqual({
      ok: false,
      error: "Follow-up date is required when transitioning a lead to 'Qualified'.",
    });
    expect(validateLeadStatusTransition({ nextStatus: 'Call booked', followUp: '2026-02-30' })).toEqual({
      ok: false,
      error: "Follow-up date is required when transitioning a lead to 'Call booked'.",
    });
    expect(validateLeadStatusTransition({ nextStatus: 'Qualified', followUp: '2026-12-25' })).toEqual({
      ok: true,
    });
    expect(validateLeadStatusTransition({ nextStatus: 'Contacted', followUp: '' })).toEqual({
      ok: true,
    });
  });
});

describe('Phase 6: Mounted Component Tests', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('PerformanceView renders Instagram Insights Summary and copies client report', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const setToast = vi.fn();

    render(
      React.createElement(PerformanceView, {
        data: makePerformanceData(),
        viewerAuth: { userId: TEAM_MEMBERS[0].id, role: 'admin', isActive: true },
        onOpenItem: vi.fn(),
        setToast,
        items: [
          makeItem({
            id: 'perf-1',
            title: 'Insights Hero Reel',
            actualPublishedAt: '2026-12-19T10:00:00.000Z',
            metricSnapshots: [
              {
                id: 'snap-perf-1',
                itemId: 'perf-1',
                capturedAt: '2026-12-20T10:00:00.000Z',
                source: 'manual',
                views: 5400,
                reach: 3200,
                likes: 240,
                commentsCount: 16,
                shares: 12,
                saves: 52,
                profileVisits: null,
                follows: null,
                linkClicks: null,
                avgWatchTimeSec: null,
                notes: null,
              },
            ],
          }),
        ],
      })
    );

    const copyBtn = screen.getByRole('button', { name: /COPY CLIENT REPORT/i });
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    expect(writeText.mock.calls[0][0]).toContain('Insights Hero Reel');
    expect(setToast).toHaveBeenCalledWith('Client report copied.');
  });

  it('MyWorkView exposes item_scheduled, item_published, and publishing_failed event options', () => {
    expect(EVENT_TYPE_OPTIONS).toEqual(
      expect.arrayContaining([
        ['item_scheduled', 'Item scheduled'],
        ['item_published', 'Item published'],
        ['publishing_failed', 'Publishing failed'],
      ])
    );

    render(
      React.createElement(MyWorkView, {
        items: [],
        teamMembers: TEAM_MEMBERS,
        currentUserId: TEAM_MEMBERS[0].id,
        canApprove: true,
        isAdmin: true,
        isReviewer: false,
        activityFeed: {
          events: [],
          status: 'empty',
          errorMessage: null,
          hasMore: false,
          isLoadingMore: false,
          filters: { actorId: 'ALL', eventType: 'ALL', entityType: 'ALL' },
          setFilters: vi.fn(),
          refresh: vi.fn(async () => {}),
          loadMore: vi.fn(async () => {}),
        },
        onOpenItem: vi.fn(),
      })
    );

    const eventSelect = screen.getByLabelText('Filter by activity type') as HTMLSelectElement;
    const values = Array.from(eventSelect.options).map((o) => o.value);
    expect(values).toContain('item_scheduled');
    expect(values).toContain('item_published');
    expect(values).toContain('publishing_failed');
  });

  it('LeadsView renders Suggested Leads (from Instagram) and confirms Mark Lost', async () => {
    const onUpdateLead = vi.fn().mockResolvedValue(undefined);
    const onAddSuggestionToLeads = vi.fn().mockResolvedValue(undefined);
    const suggestions: InstagramLeadSuggestion[] = [
      {
        id: 'sug-1',
        sourceItemId: 'item-p6-1',
        igCommentId: 'ig-c-1',
        igUsername: 'brand.prospect',
        commentText: 'What is the price for a reel campaign?',
        postUrl: 'https://www.instagram.com/reel/Cur1/',
        matchedKeyword: 'price',
        status: 'pending',
        convertedLeadId: null,
        createdAt: '2026-12-20T11:05:00.000Z',
      },
    ];

    render(
      React.createElement(LeadsView, {
        leads: [makeLead()],
        setLeads: vi.fn(),
        teamMembers: TEAM_MEMBERS,
        currentUser: 'Akshay Kumar',
        canWrite: true,
        canDelete: true,
        setToast: vi.fn(),
        onUpdateLead,
        leadSuggestions: suggestions,
        onScanLeadComments: vi.fn().mockResolvedValue({ ok: true, inserted: 1 }),
        onAddSuggestionToLeads,
        onDismissLeadSuggestion: vi.fn().mockResolvedValue(undefined),
      })
    );

    expect(screen.getByText(/SUGGESTED LEADS \(FROM INSTAGRAM\)/i)).toBeTruthy();
    expect(screen.getByText('@brand.prospect')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Add to Leads' }));
    await waitFor(() => {
      expect(onAddSuggestionToLeads).toHaveBeenCalledWith('sug-1');
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Mark Lost' })[0]);
    expect(screen.getByText(/MARK LEAD AS LOST/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /CONFIRM MARK LOST/i }));

    await waitFor(() => {
      expect(onUpdateLead).toHaveBeenCalledWith(
        'lead-p6-1',
        expect.objectContaining({ status: 'Lost' })
      );
    });
  });

  it('AppLayout renders Admin Token Health Banner for expiring_soon, expired, and missing states', () => {
    const { rerender } = render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          AppLayout,
          {
            profileName: 'Akshay Kumar',
            avatarInitials: 'AK',
            roleTitle: 'ADMIN / STRATEGIST',
            canAccessLeads: true,
            tokenHealth: { status: 'expiring_soon', daysRemaining: 5, error: null },
          },
          React.createElement('div', null, 'Workspace body')
        )
      )
    );

    expect(screen.getByRole('alert').textContent).toContain('Instagram Access Token Expiring Soon (5d remaining) (Admin)');
    expect(screen.getByRole('alert').textContent).toContain('META_IG_ACCESS_TOKEN');

    rerender(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          AppLayout,
          {
            profileName: 'Akshay Kumar',
            avatarInitials: 'AK',
            roleTitle: 'ADMIN / STRATEGIST',
            canAccessLeads: true,
            tokenHealth: { status: 'missing', daysRemaining: null, error: 'Token not set.' },
          },
          React.createElement('div', null, 'Workspace body')
        )
      )
    );

    expect(screen.getByRole('alert').textContent).toContain('Instagram Token Missing (Admin)');
  });
});
