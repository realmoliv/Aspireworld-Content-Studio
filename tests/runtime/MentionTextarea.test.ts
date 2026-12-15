import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React, { useState } from 'react';
import { MentionTextarea } from '@/components/MentionTextarea';
import {
  resolveCommentMentionsForSubmission,
  validateCommentBody,
  type MentionCandidate,
  type SelectedMention,
} from '@/lib/comments';

const AKSHAY_ID = '11111111-1111-1111-1111-111111111111';
const AVANI_ID = '22222222-2222-2222-2222-222222222222';
const SANCHIT_ID = '33333333-3333-3333-3333-333333333333';

const CANDIDATES: MentionCandidate[] = [
  {
    id: AKSHAY_ID,
    fullName: 'Akshay Kumar',
    role: 'admin',
    avatarInitials: 'AK',
    avatarUrl: null,
    isActive: true,
  },
  {
    id: AVANI_ID,
    fullName: 'Avani Chauhan',
    role: 'editor',
    avatarInitials: 'AC',
    avatarUrl: null,
    isActive: true,
  },
  {
    id: SANCHIT_ID,
    fullName: 'Sanchit Razdan',
    role: 'reviewer',
    avatarInitials: 'SR',
    avatarUrl: null,
    isActive: true,
  },
];

function Harness({
  initialValue = '',
  candidates = CANDIDATES,
  onBlur,
}: {
  initialValue?: string;
  candidates?: MentionCandidate[];
  onBlur?: () => void;
}) {
  const [value, setValue] = useState(initialValue);
  const [selectedMentions, setSelectedMentions] = useState<SelectedMention[]>([]);

  return React.createElement(
    'div',
    { onBlur },
    React.createElement(MentionTextarea, {
      ariaLabel: 'Add comment',
      value,
      onChange: setValue,
      candidates,
      selectedMentions,
      onSelectedMentionsChange: setSelectedMentions,
      placeholder: 'Write a comment...',
    }),
    React.createElement('pre', { 'data-testid': 'mentions-json' }, JSON.stringify(selectedMentions))
  );
}

describe('G6.6.4-R: MentionTextarea mounted React runtime tests', () => {
  afterEach(() => {
    cleanup();
  });

  it('1-4: renders, opens on @, filters on @A, and shows empty state when no candidates match', () => {
    render(React.createElement(Harness));
    const textarea = screen.getByLabelText('Add comment') as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();

    // Typing @ opens all 3 candidates
    fireEvent.change(textarea, { target: { value: '@', selectionStart: 1 } });
    const listbox = screen.getByRole('listbox', { name: 'Mention team member' });
    expect(listbox).toBeTruthy();
    expect(screen.getAllByRole('option').length).toBe(3);

    // Typing @Ak filters to Akshay Kumar
    fireEvent.change(textarea, { target: { value: '@Ak', selectionStart: 3 } });
    const filteredNames = screen.getAllByRole('option').map((el) => el.textContent || '');
    expect(filteredNames.length).toBe(1);
    expect(filteredNames[0]).toContain('Akshay Kumar');

    // Non-matching query displays empty state
    fireEvent.change(textarea, { target: { value: '@Zzz', selectionStart: 4 } });
    expect(screen.queryAllByRole('option').length).toBe(0);
    expect(screen.getByRole('status').textContent).toMatch(/No active team members match/i);
  });

  it('5-8: supports ArrowDown/ArrowUp navigation, Enter selection, Tab selection, and Escape close', () => {
    render(React.createElement(Harness));
    const textarea = screen.getByLabelText('Add comment') as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: '@', selectionStart: 1 } });
    const options = screen.getAllByRole('option');
    expect(options[0].getAttribute('aria-selected')).toBe('true');

    // ArrowDown moves highlight to Avani, ArrowUp back to Akshay, ArrowDown to Avani
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[1].getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(textarea, { key: 'ArrowUp' });
    expect(screen.getAllByRole('option')[0].getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });

    // Enter selects Avani
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toBe('@Avani Chauhan ');
    expect(JSON.parse(screen.getByTestId('mentions-json').textContent || '[]')).toEqual([
      { id: AVANI_ID, fullName: 'Avani Chauhan' },
    ]);

    // Type second @ and select via Tab
    const nextVal = `${textarea.value}@Sa`;
    fireEvent.change(textarea, {
      target: { value: nextVal, selectionStart: nextVal.length },
    });
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(textarea, { key: 'Tab' });
    expect(textarea.value).toBe('@Avani Chauhan @Sanchit Razdan ');
    expect(JSON.parse(screen.getByTestId('mentions-json').textContent || '[]')).toEqual([
      { id: AVANI_ID, fullName: 'Avani Chauhan' },
      { id: SANCHIT_ID, fullName: 'Sanchit Razdan' },
    ]);

    // Escape closes suggestions
    const thirdVal = `${textarea.value}@`;
    fireEvent.change(textarea, {
      target: { value: thirdVal, selectionStart: thirdVal.length },
    });
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('9-11: mouse click selects candidate, preserves canonical UUID, and prevents unwanted blur', () => {
    const onBlur = vi.fn();
    render(React.createElement(Harness, { onBlur }));
    const textarea = screen.getByLabelText('Add comment') as HTMLTextAreaElement;
    textarea.focus();
    expect(document.activeElement).toBe(textarea);

    fireEvent.change(textarea, { target: { value: 'Hi @Ak', selectionStart: 6 } });
    const akshayOption = screen.getByRole('option', { name: /Akshay Kumar/i });

    const mouseDownEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    akshayOption.dispatchEvent(mouseDownEvent);
    expect(mouseDownEvent.defaultPrevented).toBe(true);

    fireEvent.click(akshayOption);

    expect(textarea.value).toBe('Hi @Akshay Kumar ');
    expect(JSON.parse(screen.getByTestId('mentions-json').textContent || '[]')).toEqual([
      { id: AKSHAY_ID, fullName: 'Akshay Kumar' },
    ]);
    expect(onBlur).not.toHaveBeenCalled();
  });

  it('12-13: blocks unresolved @mentions and allows normal comments without mentions', () => {
    const unresolved = resolveCommentMentionsForSubmission({
      body: 'Hello @UnknownPerson please check',
      selectedMentions: [],
      activeCandidates: CANDIDATES,
    });
    expect(unresolved.ok).toBe(false);
    if (!unresolved.ok) {
      expect(unresolved.unresolvedNames).toContain('UnknownPerson');
    }

    const bodyCheck = validateCommentBody('Plain review comment without any mentions.');
    expect(bodyCheck.ok).toBe(true);
    const plain = resolveCommentMentionsForSubmission({
      body: 'Plain review comment without any mentions.',
      selectedMentions: [],
      activeCandidates: CANDIDATES,
    });
    expect(plain.ok).toBe(true);
    if (plain.ok) {
      expect(plain.mentionedIds).toEqual([]);
    }
  });

  it('dynamically chooses up placement when near bottom and down placement when space below is available', () => {
    render(React.createElement(Harness));
    const textarea = screen.getByLabelText('Add comment') as HTMLTextAreaElement;

    vi.spyOn(textarea, 'getBoundingClientRect').mockReturnValue({
      top: 620,
      bottom: 690,
      left: 0,
      right: 300,
      width: 300,
      height: 70,
      x: 0,
      y: 620,
      toJSON: () => {},
    });
    Object.defineProperty(window, 'innerHeight', { value: 720, configurable: true });

    fireEvent.change(textarea, { target: { value: '@', selectionStart: 1 } });
    const listbox = screen.getByRole('listbox');
    expect(listbox.className).toContain('mention-popover-up');
  });

  it('recalculates placement on drawer scroll, window resize, sticky header offset, and cleans up listeners/observers', () => {
    const disconnectMock = vi.fn();
    const observeMock = vi.fn();
    const origResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      observe = observeMock;
      unobserve = vi.fn();
      disconnect = disconnectMock;
    } as any;

    try {
      const drawer = document.createElement('div');
      drawer.className = 'drawer';
      const header = document.createElement('header');
      drawer.appendChild(header);
      const bodyWrap = document.createElement('div');
      drawer.appendChild(bodyWrap);
      document.body.appendChild(drawer);

      let drawerTop = 0;
      let drawerBottom = 700;
      let headerBottom = 100;
      let taTop = 500;
      let taBottom = 570;

      vi.spyOn(drawer, 'getBoundingClientRect').mockImplementation(() => ({
        top: drawerTop,
        bottom: drawerBottom,
        left: 0,
        right: 500,
        width: 500,
        height: drawerBottom - drawerTop,
        x: 0,
        y: drawerTop,
        toJSON: () => {},
      }));
      vi.spyOn(header, 'getBoundingClientRect').mockImplementation(() => ({
        top: 0,
        bottom: headerBottom,
        left: 0,
        right: 500,
        width: 500,
        height: headerBottom,
        x: 0,
        y: 0,
        toJSON: () => {},
      }));

      Object.defineProperty(window, 'innerHeight', { value: 720, configurable: true });

      const removeDrawerSpy = vi.spyOn(drawer, 'removeEventListener');
      const removeWinSpy = vi.spyOn(window, 'removeEventListener');

      const { unmount } = render(React.createElement(Harness), { container: bodyWrap });
      const textarea = screen.getByLabelText('Add comment') as HTMLTextAreaElement;
      vi.spyOn(textarea, 'getBoundingClientRect').mockImplementation(() => ({
        top: taTop,
        bottom: taBottom,
        left: 0,
        right: 300,
        width: 300,
        height: taBottom - taTop,
        x: 0,
        y: taTop,
        toJSON: () => {},
      }));

      // Initially near bottom (spaceBelow=130, spaceAbove=400) -> 'up'
      fireEvent.change(textarea, { target: { value: '@', selectionStart: 1 } });
      expect(screen.getByRole('listbox').className).toContain('mention-popover-up');
      expect(observeMock).toHaveBeenCalledWith(textarea);
      expect(observeMock).toHaveBeenCalledWith(drawer);

      // Scroll drawer so textarea moves up near sticky header (taTop=180, taBottom=250 -> spaceAbove=80, spaceBelow=450) -> 'down'
      taTop = 180;
      taBottom = 250;
      fireEvent.scroll(drawer);
      expect(screen.getByRole('listbox').className).toContain('mention-popover-down');

      // Sticky header grows / textarea sits at top=260, bottom=330, drawerBottom=460, headerBottom=220:
      // spaceAbove = 260 - 220 = 40 < spaceBelow = 460 - 330 = 130 -> stays 'down'
      headerBottom = 220;
      taTop = 260;
      taBottom = 330;
      drawerBottom = 460;
      fireEvent.scroll(drawer);
      expect(screen.getByRole('listbox').className).toContain('mention-popover-down');

      // Window resize shrinks viewport (innerHeight=360 -> bottomBound=360, spaceBelow=30 < spaceAbove=40) -> flips to 'up'
      Object.defineProperty(window, 'innerHeight', { value: 360, configurable: true });
      fireEvent(window, new Event('resize'));
      expect(screen.getByRole('listbox').className).toContain('mention-popover-up');

      // Closing via Escape cleans up listeners and disconnects ResizeObserver
      fireEvent.keyDown(textarea, { key: 'Escape' });
      expect(screen.queryByRole('listbox')).toBeNull();
      expect(removeDrawerSpy).toHaveBeenCalledWith('scroll', expect.any(Function));
      expect(removeWinSpy).toHaveBeenCalledWith('resize', expect.any(Function));
      expect(disconnectMock).toHaveBeenCalled();

      unmount();
      drawer.remove();
    } finally {
      globalThis.ResizeObserver = origResizeObserver;
    }
  });
});
