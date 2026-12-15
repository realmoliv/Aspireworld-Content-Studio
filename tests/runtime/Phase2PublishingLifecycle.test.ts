import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import {
  canTransitionItemToReviewOrApproved,
  formatScheduledDateTime,
  isAwaitingPublicationConfirmation,
  localDateTimeInZoneToUtcIso,
  utcIsoToLocalDateTimeInZone,
} from '@/lib/publishing';
import { DetailDrawer } from '@/views/DetailDrawer';
import type { Item, ItemTask, TeamMember } from '@/types';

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
    full_name: 'Editor User',
    role: 'editor',
    avatar_initials: 'EU',
    is_active: true,
  },
];

function makeItem(overrides: Partial<Item> = {}): Item {
  return {
    id: 'item-phase2-1',
    title: 'Timezone Launch Reel',
    type: 'Reel',
    pillar: 'Proof',
    goal: 'Build Trust',
    date: '2026-12-20',
    time: '18:30',
    status: 'In Design/Edit',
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
    verifyDate: false,
    tasks: [],
    scheduleHistory: [],
    ...overrides,
  };
}

describe('Phase 2: Timezone, DST, Awaiting Confirmation, and Task Readiness', () => {
  it('converts local wall-clock times to UTC across EST/EDT DST transitions and Asia/Kolkata', () => {
    // Winter EST (UTC-5)
    const winterUtc = localDateTimeInZoneToUtcIso('2026-01-15', '10:00', 'America/New_York');
    expect(winterUtc).toBe('2026-01-15T15:00:00.000Z');
    expect(utcIsoToLocalDateTimeInZone(winterUtc, 'America/New_York')).toEqual({
      date: '2026-01-15',
      time: '10:00',
    });

    // Summer EDT (UTC-4)
    const summerUtc = localDateTimeInZoneToUtcIso('2026-07-15', '10:00', 'America/New_York');
    expect(summerUtc).toBe('2026-07-15T14:00:00.000Z');
    expect(utcIsoToLocalDateTimeInZone(summerUtc, 'America/New_York')).toEqual({
      date: '2026-07-15',
      time: '10:00',
    });

    // Asia/Kolkata (UTC+5:30)
    const istUtc = localDateTimeInZoneToUtcIso('2026-12-20', '18:30', 'Asia/Kolkata');
    expect(istUtc).toBe('2026-12-20T13:00:00.000Z');
    expect(formatScheduledDateTime(istUtc, 'Asia/Kolkata')).toContain('20 Dec 2026');
  });

  it('computes awaiting publication confirmation strictly for past Scheduled items', () => {
    const now = new Date('2026-12-20T14:00:00.000Z');
    expect(
      isAwaitingPublicationConfirmation(
        { status: 'Scheduled', scheduledAt: '2026-12-20T13:00:00.000Z' },
        now
      )
    ).toBe(true);
    expect(
      isAwaitingPublicationConfirmation(
        { status: 'Scheduled', scheduledAt: '2026-12-20T15:00:00.000Z' },
        now
      )
    ).toBe(false);
    expect(
      isAwaitingPublicationConfirmation(
        { status: 'Posted', scheduledAt: '2026-12-20T13:00:00.000Z' },
        now
      )
    ).toBe(false);
  });

  it('enforces contributor task readiness gate with optional admin override', () => {
    const tasks: ItemTask[] = [
      { id: 't1', itemId: 'i1', roleLabel: 'Video Edit', status: 'pending', isRequired: true },
      { id: 't2', itemId: 'i1', roleLabel: 'Thumbnail', status: 'pending', isRequired: false },
    ];
    expect(canTransitionItemToReviewOrApproved(tasks).ok).toBe(false);
    expect(
      canTransitionItemToReviewOrApproved(tasks, { isAdminOverride: true, overrideReason: 'ok' }).ok
    ).toBe(false);
    expect(
      canTransitionItemToReviewOrApproved(tasks, {
        isAdminOverride: true,
        overrideReason: 'Urgent launch slot',
      }).ok
    ).toBe(true);

    const doneTasks: ItemTask[] = [
      { id: 't1', itemId: 'i1', roleLabel: 'Video Edit', status: 'done', isRequired: true },
      { id: 't2', itemId: 'i1', roleLabel: 'Thumbnail', status: 'pending', isRequired: false },
    ];
    expect(canTransitionItemToReviewOrApproved(doneTasks).ok).toBe(true);
  });
});

describe('Phase 2: DetailDrawer Contributor Tasks & Publishing Schedule UI', () => {
  afterEach(() => {
    cleanup();
  });

  it('manages contributor tasks and blocks In Review transition when required tasks are pending', async () => {
    const onAddTask = vi.fn().mockResolvedValue(undefined);
    const onUpdate = vi.fn();
    const setToast = vi.fn();

    render(
      React.createElement(DetailDrawer, {
        item: makeItem({
          tasks: [
            {
              id: 'task-1',
              itemId: 'item-phase2-1',
              roleLabel: 'Captions',
              assigneeId: TEAM_MEMBERS[1].id,
              status: 'pending',
              isRequired: true,
            },
          ],
        }),
        teamMembers: TEAM_MEMBERS,
        onClose: vi.fn(),
        onUpdate,
        onCopy: vi.fn(),
        onDuplicate: vi.fn(),
        onDuplicateNext: vi.fn(),
        setToast,
        canWrite: true,
        onAddTask,
        onUpdateTask: vi.fn(),
        onDeleteTask: vi.fn(),
      })
    );

    expect(screen.getByText('TASKS PENDING')).toBeTruthy();

    // Attempting to move status to In Review is blocked by pending required task
    fireEvent.change(screen.getByDisplayValue('In Design/Edit'), {
      target: { value: 'In Review' },
    });
    expect(onUpdate).not.toHaveBeenCalled();
    expect(setToast).toHaveBeenCalledWith(expect.stringContaining('required contributor task'));

    // Adding a new contributor task calls onAddTask
    fireEvent.change(screen.getByPlaceholderText(/Contributor role/i), {
      target: { value: 'Color Grade' },
    });
    fireEvent.click(screen.getByRole('button', { name: '+ ADD TASK' }));
    await waitFor(() => {
      expect(onAddTask).toHaveBeenCalledWith({
        roleLabel: 'Color Grade',
        assigneeId: null,
        isRequired: true,
      });
    });
  });

  it('schedules an Approved item with timezone and reports failure on past-Scheduled item', async () => {
    const onScheduleItem = vi.fn().mockResolvedValue(undefined);
    const onReportPublishingFailure = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      React.createElement(DetailDrawer, {
        item: makeItem({ status: 'Approved', date: '2026-12-25', time: '18:30' }),
        teamMembers: TEAM_MEMBERS,
        onClose: vi.fn(),
        onUpdate: vi.fn(),
        onCopy: vi.fn(),
        onDuplicate: vi.fn(),
        onDuplicateNext: vi.fn(),
        setToast: vi.fn(),
        canWrite: true,
        onScheduleItem,
        onReportPublishingFailure,
      })
    );

    fireEvent.change(screen.getByLabelText('Schedule timezone'), {
      target: { value: 'Asia/Kolkata' },
    });
    fireEvent.change(screen.getByLabelText('Scheduling method'), {
      target: { value: 'meta_business_suite' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'SCHEDULE PUBLICATION' }));

    await waitFor(() => {
      expect(onScheduleItem).toHaveBeenCalledWith({
        scheduledAt: '2026-12-25T13:00:00.000Z',
        scheduledTimezone: 'Asia/Kolkata',
        schedulingMethod: 'meta_business_suite',
        publisherId: null,
        reason: undefined,
      });
    });

    // Re-render as past-Scheduled item and verify AWAITING CONFIRMATION + Report Failure
    rerender(
      React.createElement(DetailDrawer, {
        item: makeItem({
          status: 'Scheduled',
          scheduledAt: '2020-01-01T10:00:00.000Z',
          scheduledTimezone: 'Asia/Kolkata',
          schedulingMethod: 'meta_business_suite',
        }),
        teamMembers: TEAM_MEMBERS,
        onClose: vi.fn(),
        onUpdate: vi.fn(),
        onCopy: vi.fn(),
        onDuplicate: vi.fn(),
        onDuplicateNext: vi.fn(),
        setToast: vi.fn(),
        canWrite: true,
        onScheduleItem,
        onReportPublishingFailure,
      })
    );

    expect(screen.getByText('AWAITING CONFIRMATION')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText(/Report publishing failure reason/i), {
      target: { value: 'Meta Business Suite upload timed out' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'REPORT FAILURE' }));

    await waitFor(() => {
      expect(onReportPublishingFailure).toHaveBeenCalledWith('Meta Business Suite upload timed out');
    });
  });
});
