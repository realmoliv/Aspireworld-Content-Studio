import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { DetailDrawer } from '@/views/DetailDrawer';
import type { Item } from '@/types';

const ADMIN_ID = '11111111-1111-1111-1111-111111111111';
const EDITOR_ID = '22222222-2222-2222-2222-222222222222';

function makeItem(overrides: Partial<Item> = {}): Item {
  return {
    id: 'item-1',
    title: 'Launch Reel',
    type: 'Reel',
    pillar: 'Proof',
    goal: 'Build Trust',
    date: '2026-12-20',
    time: '18:30',
    status: 'In Review',
    size: 'medium',
    priority: 'High',
    assignee: 'Editor User',
    assigneeId: EDITOR_ID,
    brief: 'Brief text',
    copy: { onScreen: '', caption: '', hashtags: '', cta: '', script: '' },
    specs: [],
    references: [],
    shots: [],
    assets: [],
    checklist: [],
    comments: [],
    verifyDate: false,
    ...overrides,
  };
}

describe('Phase 0: DetailDrawer approval workflow & confirmation', () => {
  afterEach(() => {
    cleanup();
  });

  it('opens confirmation dialog with title & status in REVIEW & COMMENTS, calls onApprove once, and hides after Approved', async () => {
    let resolveApprove!: (val: { ok: boolean; error?: string }) => void;
    const onApprove = vi.fn(
      () =>
        new Promise<{ ok: boolean; error?: string }>((resolve) => {
          resolveApprove = resolve;
        })
    );
    const onUpdate = vi.fn();
    const setToast = vi.fn();

    const { rerender } = render(
      React.createElement(DetailDrawer, {
        item: makeItem({ status: 'In Review' }),
        onClose: vi.fn(),
        onUpdate,
        onApprove,
        onCopy: vi.fn(),
        onDuplicate: vi.fn(),
        onDuplicateNext: vi.fn(),
        setToast,
        canWrite: true,
        canComment: true,
        isAdmin: true,
        viewerRole: {
          isDemoMode: false,
          isAdmin: true,
          isEditor: false,
          isReviewer: false,
          userId: ADMIN_ID,
        },
      })
    );

    // Switch to REVIEW & COMMENTS tab
    fireEvent.click(screen.getByRole('button', { name: /REVIEW & COMMENTS/i }));

    const approveBtn = screen.getByRole('button', { name: /^Approve Item$/i });
    fireEvent.click(approveBtn);

    // Confirmation dialog shows title and status; onApprove not called yet
    const dialog = screen.getByRole('dialog', { name: /Confirm item approval/i });
    expect(dialog.textContent).toContain('Launch Reel');
    expect(dialog.textContent).toContain('In Review');
    expect(onApprove).not.toHaveBeenCalled();

    // Confirm triggers onApprove once; duplicate click while in flight is ignored
    const confirmBtn = screen.getByRole('button', { name: /CONFIRM APPROVAL/i });
    fireEvent.click(confirmBtn);
    fireEvent.click(confirmBtn);
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onUpdate).not.toHaveBeenCalledWith({ status: 'Approved' });

    await act(async () => {
      resolveApprove({ ok: true });
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /Confirm item approval/i })).toBeNull()
    );
    expect(setToast).toHaveBeenCalledWith('Item approved.');

    // Once status is Approved, Approve Item must not appear
    rerender(
      React.createElement(DetailDrawer, {
        item: makeItem({ status: 'Approved' }),
        onClose: vi.fn(),
        onUpdate,
        onApprove,
        onCopy: vi.fn(),
        onDuplicate: vi.fn(),
        onDuplicateNext: vi.fn(),
        setToast,
        canWrite: true,
        canComment: true,
        isAdmin: true,
        viewerRole: {
          isDemoMode: false,
          isAdmin: true,
          isEditor: false,
          isReviewer: false,
          userId: ADMIN_ID,
        },
      })
    );
    expect(screen.queryByRole('button', { name: /Approve Item/i })).toBeNull();
  });

  it('surfaces actionable errors from onApprove, blocks self-approval, and guides Idea items to In Review', async () => {
    const onApprove = vi.fn().mockResolvedValue({ ok: false, error: 'RPC approval failed' });
    const setToast = vi.fn();

    const { rerender } = render(
      React.createElement(DetailDrawer, {
        item: makeItem({ status: 'In Review' }),
        onClose: vi.fn(),
        onUpdate: vi.fn(),
        onApprove,
        onCopy: vi.fn(),
        onDuplicate: vi.fn(),
        onDuplicateNext: vi.fn(),
        setToast,
        canWrite: false,
        canComment: true,
        isAdmin: false,
        viewerRole: {
          isDemoMode: false,
          isAdmin: false,
          isEditor: false,
          isReviewer: true,
          userId: ADMIN_ID,
        },
      })
    );

    fireEvent.click(screen.getByRole('button', { name: /REVIEW & COMMENTS/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Approve Item$/i }));
    fireEvent.click(screen.getByRole('button', { name: /CONFIRM APPROVAL/i }));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('RPC approval failed'));
    expect(setToast).toHaveBeenCalledWith('RPC approval failed');

    // Close dialog & test self-approval disabled
    fireEvent.click(screen.getByRole('button', { name: /CANCEL/i }));
    rerender(
      React.createElement(DetailDrawer, {
        item: makeItem({ status: 'In Review', assigneeId: ADMIN_ID }),
        onClose: vi.fn(),
        onUpdate: vi.fn(),
        onApprove,
        onCopy: vi.fn(),
        onDuplicate: vi.fn(),
        onDuplicateNext: vi.fn(),
        setToast,
        canWrite: true,
        canComment: true,
        isAdmin: true,
        viewerRole: {
          isDemoMode: false,
          isAdmin: true,
          isEditor: false,
          isReviewer: false,
          userId: ADMIN_ID,
        },
      })
    );
    expect(screen.getByRole('button', { name: /Self-Approval Prohibited/i }).hasAttribute('disabled')).toBe(true);

    // Test Idea (Created) item shows MOVE TO IN REVIEW rather than Approve Item
    rerender(
      React.createElement(DetailDrawer, {
        item: makeItem({ status: 'Idea', size: 'medium', assigneeId: EDITOR_ID }),
        onClose: vi.fn(),
        onUpdate: vi.fn(),
        onApprove,
        onCopy: vi.fn(),
        onDuplicate: vi.fn(),
        onDuplicateNext: vi.fn(),
        setToast,
        canWrite: true,
        canComment: true,
        isAdmin: true,
        viewerRole: {
          isDemoMode: false,
          isAdmin: true,
          isEditor: false,
          isReviewer: false,
          userId: ADMIN_ID,
        },
      })
    );
    expect(screen.queryByRole('button', { name: /Approve Item/i })).toBeNull();
    expect(screen.getByRole('button', { name: /MOVE TO IN REVIEW/i })).toBeTruthy();
  });
});
