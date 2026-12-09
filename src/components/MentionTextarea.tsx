import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Avatar } from '@/components/ui';
import {
  detectMentionQuery,
  filterMentionCandidatesByQuery,
  insertMentionIntoText,
  reconcileSelectedMentions,
  type MentionCandidate,
  type SelectedMention,
} from '@/lib/comments';

interface MentionTextareaProps {
  value: string;
  onChange: (nextValue: string) => void;
  candidates: MentionCandidate[];
  candidatesError?: string | null;
  selectedMentions: SelectedMention[];
  onSelectedMentionsChange: (next: SelectedMention[]) => void;
  disabled?: boolean;
  rows?: number;
  maxLength?: number;
  placeholder?: string;
  ariaLabel?: string;
}

export function MentionTextarea({
  value,
  onChange,
  candidates,
  candidatesError = null,
  selectedMentions,
  onSelectedMentionsChange,
  disabled = false,
  rows = 3,
  maxLength,
  placeholder,
  ariaLabel,
}: MentionTextareaProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const listboxId = useId();
  const [cursorPos, setCursorPos] = useState(0);
  const [dismissedQueryKey, setDismissedQueryKey] = useState<string | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const activeQuery = !disabled ? detectMentionQuery(value.slice(0, cursorPos)) : null;
  const queryKey = activeQuery !== null ? `${cursorPos - activeQuery.length - 1}:${activeQuery}` : null;
  const isOpen = activeQuery !== null && queryKey !== dismissedQueryKey;
  const filteredCandidates =
    isOpen && !candidatesError ? filterMentionCandidatesByQuery(candidates, activeQuery) : [];

  useEffect(() => {
    setHighlightedIndex(0);
  }, [activeQuery, isOpen]);

  const syncCursor = (target: HTMLTextAreaElement) => {
    setCursorPos(target.selectionStart ?? target.value.length);
  };

  const handleSelectCandidate = (candidate: MentionCandidate) => {
    const { nextText, nextCursorPos } = insertMentionIntoText(value, cursorPos, candidate);
    const nextMentions = reconcileSelectedMentions(nextText, [
      ...selectedMentions,
      { id: candidate.id, fullName: candidate.fullName },
    ]);

    onChange(nextText);
    onSelectedMentionsChange(nextMentions);
    setDismissedQueryKey(null);
    setCursorPos(nextCursorPos);

    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursorPos, nextCursorPos);
      }
    });
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!isOpen) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setDismissedQueryKey(queryKey);
      return;
    }

    if (filteredCandidates.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev + 1) % filteredCandidates.length);
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev - 1 + filteredCandidates.length) % filteredCandidates.length);
      return;
    }

    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      const chosen = filteredCandidates[highlightedIndex] || filteredCandidates[0];
      if (chosen) handleSelectCandidate(chosen);
    }
  };

  const activeOptionId =
    isOpen && filteredCandidates[highlightedIndex]
      ? `${listboxId}-opt-${filteredCandidates[highlightedIndex].id}`
      : undefined;

  return (
    <div className="mention-textarea-wrap">
      <textarea
        ref={textareaRef}
        className="input textarea"
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listboxId : undefined}
        aria-activedescendant={activeOptionId}
        rows={rows}
        maxLength={maxLength}
        placeholder={placeholder}
        disabled={disabled}
        value={value}
        onChange={(e) => {
          const nextValue = e.target.value;
          const nextCursor = e.target.selectionStart ?? nextValue.length;
          setCursorPos(nextCursor);
          setDismissedQueryKey(null);
          onChange(nextValue);
          onSelectedMentionsChange(reconcileSelectedMentions(nextValue, selectedMentions));
        }}
        onClick={(e) => syncCursor(e.currentTarget)}
        onKeyUp={(e) => syncCursor(e.currentTarget)}
        onSelect={(e) => syncCursor(e.currentTarget)}
        onKeyDown={handleKeyDown}
      />

      {isOpen && (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Mention team member"
          className="mention-popover"
        >
          {candidatesError ? (
            <div className="mention-popover-empty" role="status">
              Mention selection is temporarily unavailable. Remove @ to post a plain comment.
            </div>
          ) : filteredCandidates.length === 0 ? (
            <div className="mention-popover-empty" role="status">
              No active team members match &ldquo;{activeQuery}&rdquo;.
            </div>
          ) : (
            filteredCandidates.map((candidate, idx) => {
              const active = idx === highlightedIndex;
              return (
                <button
                  key={candidate.id}
                  id={`${listboxId}-opt-${candidate.id}`}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={active ? 'mention-option mention-option-active' : 'mention-option'}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelectCandidate(candidate);
                  }}
                >
                  <Avatar
                    src={candidate.avatarUrl ?? undefined}
                    initials={candidate.avatarInitials}
                    name={candidate.fullName}
                  />
                  <span className="mention-option-name">{candidate.fullName}</span>
                  <span className="mention-option-role">{candidate.role.toUpperCase()}</span>
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
