import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  buildCalendarMonthCells,
  clampIsoDate,
  formatReadableDate,
  getMonthLabel,
  getTodayUtc,
  isValidCalendarIsoDate,
  shiftUtcCalendarDate,
  shiftYearMonth,
} from '@/lib/itemValidation';

const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;

export interface CalendarDatePickerProps {
  id?: string;
  value: string;
  onChange: (nextDate: string) => void;
  disabled?: boolean;
  minDate?: string;
  maxDate?: string;
  todayUtc?: string;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  getDateIssue?: (isoDate: string) => string | null;
}

export const CalendarDatePicker = React.forwardRef<HTMLButtonElement, CalendarDatePickerProps>(
  function CalendarDatePicker(
    {
      id,
      value,
      onChange,
      disabled = false,
      minDate,
      maxDate,
      todayUtc = getTodayUtc(),
      placeholder = 'Select date...',
      ariaLabel = 'Choose date',
      className = '',
      getDateIssue,
    },
    forwardedRef
  ) {
    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const popoverRef = useRef<HTMLDivElement | null>(null);
    const dayButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});

    const [open, setOpen] = useState(false);
    const [isMobile, setIsMobile] = useState(() =>
      typeof window !== 'undefined' ? window.innerWidth <= 640 : false
    );
    const [coords, setCoords] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

    const initialTargetDate = useMemo(() => {
      if (isValidCalendarIsoDate(value)) return value.trim();
      return clampIsoDate(todayUtc, minDate, maxDate);
    }, [value, todayUtc, minDate, maxDate]);

    const [viewMonth, setViewMonth] = useState(() => initialTargetDate.slice(0, 7));
    const [activeDate, setActiveDate] = useState(() => initialTargetDate);
    const [hoveredIssue, setHoveredIssue] = useState<string | null>(null);

    const setMergedRef = useCallback(
      (node: HTMLButtonElement | null) => {
        triggerRef.current = node;
        if (typeof forwardedRef === 'function') {
          forwardedRef(node);
        } else if (forwardedRef) {
          forwardedRef.current = node;
        }
      },
      [forwardedRef]
    );

    const updatePosition = useCallback(() => {
      if (typeof window === 'undefined') return;
      const mobile = window.innerWidth <= 640;
      setIsMobile(mobile);
      if (mobile || !triggerRef.current) return;

      const rect = triggerRef.current.getBoundingClientRect();
      const popoverWidth = Math.min(320, window.innerWidth - 24);
      const estimatedHeight = 365;
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;

      let top = rect.bottom + 6;
      if (spaceBelow < estimatedHeight && spaceAbove > spaceBelow) {
        top = Math.max(12, rect.top - estimatedHeight - 6);
      } else {
        top = Math.min(top, Math.max(12, window.innerHeight - estimatedHeight - 12));
      }

      const left = Math.min(
        Math.max(12, rect.left),
        Math.max(12, window.innerWidth - popoverWidth - 12)
      );
      setCoords({ top, left });
    }, []);

    const openPicker = useCallback(() => {
      if (disabled) return;
      const target = isValidCalendarIsoDate(value)
        ? value.trim()
        : clampIsoDate(todayUtc, minDate, maxDate);
      setViewMonth(target.slice(0, 7));
      setActiveDate(target);
      setHoveredIssue(null);
      updatePosition();
      setOpen(true);
    }, [disabled, value, todayUtc, minDate, maxDate, updatePosition]);

    const closePicker = useCallback((restoreFocus = true) => {
      setOpen(false);
      setHoveredIssue(null);
      if (restoreFocus) {
        requestAnimationFrame(() => triggerRef.current?.focus());
      }
    }, []);

    const selectDate = useCallback(
      (isoDate: string) => {
        if (minDate && isoDate < minDate) return;
        if (maxDate && isoDate > maxDate) return;
        onChange(isoDate);
        closePicker(true);
      },
      [minDate, maxDate, onChange, closePicker]
    );

    useEffect(() => {
      if (!open) return;
      const onResizeOrScroll = () => updatePosition();
      window.addEventListener('resize', onResizeOrScroll);
      window.addEventListener('scroll', onResizeOrScroll, true);
      return () => {
        window.removeEventListener('resize', onResizeOrScroll);
        window.removeEventListener('scroll', onResizeOrScroll, true);
      };
    }, [open, updatePosition]);

    useEffect(() => {
      if (!open) return;
      const onPointerDown = (e: MouseEvent) => {
        const target = e.target as Node;
        if (
          popoverRef.current &&
          !popoverRef.current.contains(target) &&
          triggerRef.current &&
          !triggerRef.current.contains(target)
        ) {
          closePicker(false);
        }
      };
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closePicker(true);
        }
      };
      document.addEventListener('mousedown', onPointerDown);
      document.addEventListener('keydown', onKeyDown, true);
      return () => {
        document.removeEventListener('mousedown', onPointerDown);
        document.removeEventListener('keydown', onKeyDown, true);
      };
    }, [open, closePicker]);

    useEffect(() => {
      if (!open) return;
      const raf = requestAnimationFrame(() => {
        const targetBtn = dayButtonRefs.current[activeDate];
        if (targetBtn && !targetBtn.disabled) {
          targetBtn.focus();
        } else {
          const firstEnabled = Object.values(dayButtonRefs.current).find((b) => b && !b.disabled);
          firstEnabled?.focus();
        }
      });
      return () => cancelAnimationFrame(raf);
    }, [open, activeDate, viewMonth]);

    const cells = useMemo(() => buildCalendarMonthCells(viewMonth), [viewMonth]);

    const isTodaySelectable =
      (!minDate || todayUtc >= minDate) && (!maxDate || todayUtc <= maxDate);

    const moveActiveDate = useCallback(
      (nextRaw: string) => {
        const next = clampIsoDate(nextRaw, minDate, maxDate);
        setActiveDate(next);
        setViewMonth(next.slice(0, 7));
      },
      [minDate, maxDate]
    );

    const handleGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      let delta: number | null = null;
      if (e.key === 'ArrowLeft') delta = -1;
      else if (e.key === 'ArrowRight') delta = 1;
      else if (e.key === 'ArrowUp') delta = -7;
      else if (e.key === 'ArrowDown') delta = 7;

      if (delta !== null) {
        e.preventDefault();
        moveActiveDate(shiftUtcCalendarDate(activeDate, delta));
        return;
      }

      if (e.key === 'PageUp') {
        e.preventDefault();
        const nextMonth = shiftYearMonth(viewMonth, -1);
        setViewMonth(nextMonth);
        moveActiveDate(`${nextMonth}-01`);
      } else if (e.key === 'PageDown') {
        e.preventDefault();
        const nextMonth = shiftYearMonth(viewMonth, 1);
        setViewMonth(nextMonth);
        moveActiveDate(`${nextMonth}-01`);
      } else if (e.key === 'Home') {
        e.preventDefault();
        const dow = new Date(`${activeDate}T00:00:00Z`).getUTCDay();
        moveActiveDate(shiftUtcCalendarDate(activeDate, -dow));
      } else if (e.key === 'End') {
        e.preventDefault();
        const dow = new Date(`${activeDate}T00:00:00Z`).getUTCDay();
        moveActiveDate(shiftUtcCalendarDate(activeDate, 6 - dow));
      }
    };

    const activeIssue = hoveredIssue ?? (getDateIssue ? getDateIssue(activeDate) : null);

    const calendarDialog = open ? (
      <div
        className={isMobile ? 'aw-datepicker-backdrop' : 'aw-datepicker-layer'}
        onMouseDown={(e) => {
          if (isMobile && e.target === e.currentTarget) {
            closePicker(true);
          }
        }}
      >
        <div
          ref={popoverRef}
          role="dialog"
          aria-modal={isMobile ? 'true' : undefined}
          aria-label={ariaLabel}
          className={`aw-datepicker-popover ${isMobile ? 'is-mobile' : ''}`}
          style={isMobile ? undefined : { top: `${coords.top}px`, left: `${coords.left}px` }}
        >
          <div className="aw-datepicker-head">
            <button
              type="button"
              className="aw-datepicker-nav"
              aria-label="Previous month"
              onClick={() => setViewMonth((m) => shiftYearMonth(m, -1))}
            >
              ‹
            </button>
            <strong className="aw-datepicker-month">{getMonthLabel(viewMonth)}</strong>
            <button
              type="button"
              className="aw-datepicker-nav"
              aria-label="Next month"
              onClick={() => setViewMonth((m) => shiftYearMonth(m, 1))}
            >
              ›
            </button>
          </div>

          <div className="aw-datepicker-weekdays" aria-hidden="true">
            {WEEKDAYS.map((wd) => (
              <span key={wd}>{wd}</span>
            ))}
          </div>

          <div
            className="aw-datepicker-grid"
            role="grid"
            aria-label={getMonthLabel(viewMonth)}
            onKeyDown={handleGridKeyDown}
          >
            {cells.map((cell, idx) => {
              if (!cell) {
                return <span key={`empty-${idx}`} className="aw-datepicker-empty" aria-hidden="true" />;
              }
              const dayNum = Number(cell.slice(8, 10));
              const isSelected = value === cell;
              const isToday = cell === todayUtc;
              const isDisabled = Boolean((minDate && cell < minDate) || (maxDate && cell > maxDate));
              const issue = !isDisabled && getDateIssue ? getDateIssue(cell) : null;
              const isTabTarget = cell === activeDate;

              return (
                <button
                  key={cell}
                  ref={(el) => {
                    dayButtonRefs.current[cell] = el;
                  }}
                  type="button"
                  role="gridcell"
                  aria-selected={isSelected}
                  aria-label={`${formatReadableDate(cell)}${issue ? ` — ${issue}` : ''}`}
                  title={issue || formatReadableDate(cell)}
                  disabled={isDisabled}
                  tabIndex={isTabTarget ? 0 : -1}
                  onMouseEnter={() => setHoveredIssue(issue)}
                  onMouseLeave={() => setHoveredIssue(null)}
                  onFocus={() => {
                    setActiveDate(cell);
                    setHoveredIssue(issue);
                  }}
                  onClick={() => selectDate(cell)}
                  className={[
                    'aw-datepicker-day',
                    isSelected ? 'is-selected' : '',
                    isToday ? 'is-today' : '',
                    isDisabled ? 'is-disabled' : '',
                    issue ? 'has-issue' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <span>{dayNum}</span>
                  {issue && <i className="aw-datepicker-issue-dot" aria-hidden="true" />}
                </button>
              );
            })}
          </div>

          {activeIssue && (
            <div className="aw-datepicker-issue-note" role="status">
              {activeIssue}
            </div>
          )}

          <div className="aw-datepicker-foot">
            <button
              type="button"
              className="aw-datepicker-foot-btn"
              disabled={!isTodaySelectable}
              onClick={() => selectDate(todayUtc)}
            >
              TODAY
            </button>
            <button
              type="button"
              className="aw-datepicker-foot-btn"
              onClick={() => closePicker(true)}
            >
              CANCEL
            </button>
          </div>
        </div>
      </div>
    ) : null;

    return (
      <>
        <button
          ref={setMergedRef}
          id={id}
          type="button"
          disabled={disabled}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={ariaLabel}
          onClick={() => (open ? closePicker(true) : openPicker())}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && !open && !disabled) {
              e.preventDefault();
              openPicker();
            }
          }}
          className={`input aw-datepicker-trigger ${!value ? 'is-placeholder' : ''} ${className}`}
        >
          <span>{value ? formatReadableDate(value) : placeholder}</span>
          <svg
            className="aw-datepicker-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            aria-hidden="true"
          >
            <rect x="3" y="4" width="18" height="17" rx="1" />
            <path d="M16 2v4M8 2v4M3 10h18" />
          </svg>
        </button>
        {typeof document !== 'undefined' && calendarDialog
          ? createPortal(calendarDialog, document.body)
          : null}
      </>
    );
  }
);
