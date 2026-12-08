export interface NewItemDraftInput {
  title: string;
  type: string;
  size?: string | null;
  pillar: string;
  goal: string;
  postDate: string;
  time: string;
  dueDate: string;
  noDeadlineException: boolean;
  noDeadlineReason: string;
  assigneeId: string;
  status: string;
  priority: string;
  brief: string;
}

export interface NewItemValidationErrors {
  title?: string;
  size?: string;
  postDate?: string;
  dueDate?: string;
  noDeadlineReason?: string;
  assigneeId?: string;
  status?: string;
}

export interface NewItemValidationResult {
  valid: boolean;
  errors: NewItemValidationErrors;
  warnings: {
    pastDueDate?: string;
    pastPostDate?: string;
    afterPostDate?: string;
  };
  missingLabels: string[];
}

const COMPLETED_STATUSES = new Set(['Approved', 'Scheduled', 'Posted']);

const DISPLAY_DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

export function getTodayUtc(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function getDefaultPostDate(
  defaultMonth: string,
  presetDate?: string,
  todayUtc: string = getTodayUtc()
): string {
  if (presetDate && isValidCalendarIsoDate(presetDate)) {
    return presetDate >= todayUtc ? presetDate : todayUtc;
  }
  const monthStart = `${defaultMonth}-01`;
  if (isValidCalendarIsoDate(monthStart) && monthStart >= todayUtc) {
    return monthStart;
  }
  return todayUtc;
}

export function isValidCalendarIsoDate(dateStr?: string | null): boolean {
  if (!dateStr) return false;
  const trimmed = dateStr.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

export function shiftUtcCalendarDate(yyyyMmDd: string, deltaDays: number): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

export function formatReadableDate(dateStr?: string | null): string {
  if (!dateStr || !isValidCalendarIsoDate(dateStr)) return 'Not set';
  const [y, m, d] = dateStr.trim().split('-').map(Number);
  return DISPLAY_DATE_FORMATTER.format(new Date(Date.UTC(y, m - 1, d)));
}

/** Non-auto-committing quick deadline suggestions. */
export function getAddItemDateSuggestions(todayUtc: string = getTodayUtc()): Array<{ label: string; date: string }> {
  return [
    { label: 'Tomorrow', date: shiftUtcCalendarDate(todayUtc, 1) },
    { label: 'In 3 days', date: shiftUtcCalendarDate(todayUtc, 3) },
    { label: 'Next week', date: shiftUtcCalendarDate(todayUtc, 7) },
  ];
}

/** Validate Add Item form inputs using Poka-Yoke rules before any DB insert. */
export function validateNewItemInput(
  input: NewItemDraftInput,
  validMemberIds: string[],
  todayUtc: string = getTodayUtc()
): NewItemValidationResult {
  const errors: NewItemValidationErrors = {};
  const warnings: NewItemValidationResult['warnings'] = {};
  const missingLabels: string[] = [];

  if (!input.title.trim()) {
    errors.title = 'Enter a clear title for this item.';
    missingLabels.push('Title');
  }

  const trimmedSize = (input.size || '').trim();
  if (!['small', 'medium', 'large'].includes(trimmedSize)) {
    errors.size = 'Select an item size (Small, Medium, or Large).';
    missingLabels.push('Size');
  }

  if (!input.postDate.trim() || !isValidCalendarIsoDate(input.postDate)) {
    errors.postDate = 'Select a valid post date.';
    missingLabels.push('Post date');
  }

  const trimmedDue = input.dueDate.trim();
  if (!input.noDeadlineException) {
    if (!trimmedDue) {
      errors.dueDate = 'Every item needs a deadline. When should this be completed?';
      missingLabels.push('Deadline');
    } else if (!isValidCalendarIsoDate(trimmedDue)) {
      errors.dueDate = 'Enter a valid deadline date.';
      missingLabels.push('Deadline');
    }
  } else {
    if (input.noDeadlineReason.trim().length < 5) {
      errors.noDeadlineReason = 'Explain why this item has no deadline (min 5 characters).';
      missingLabels.push('No-deadline reason');
    }
  }

  if (input.assigneeId.trim() && !validMemberIds.includes(input.assigneeId.trim())) {
    errors.assigneeId = 'Selected assignee is not an active team member.';
    missingLabels.push('Valid assignee');
  }

  if (COMPLETED_STATUSES.has(input.status)) {
    errors.status = 'New items cannot be created directly as Approved, Scheduled, or Posted.';
  }

  if (input.postDate && isValidCalendarIsoDate(input.postDate) && input.postDate.trim() < todayUtc) {
    warnings.pastPostDate = `Selected post date (${input.postDate.trim()}) is already in the past.`;
  }

  if (trimmedDue && isValidCalendarIsoDate(trimmedDue)) {
    if (trimmedDue < todayUtc) {
      warnings.pastDueDate = `Selected deadline (${trimmedDue}) is already in the past.`;
    }
    if (input.postDate && isValidCalendarIsoDate(input.postDate) && trimmedDue > input.postDate.trim()) {
      warnings.afterPostDate = `Deadline (${trimmedDue}) is after the scheduled post date (${input.postDate.trim()}).`;
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    warnings,
    missingLabels,
  };
}

const MONTH_YEAR_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'long',
  year: 'numeric',
});

export function getMonthLabel(yearMonth: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(yearMonth.trim());
  if (!match) return yearMonth;
  const y = Number(match[1]);
  const m = Number(match[2]);
  if (m < 1 || m > 12) return yearMonth;
  return MONTH_YEAR_FORMATTER.format(new Date(Date.UTC(y, m - 1, 1)));
}

export function shiftYearMonth(yearMonth: string, deltaMonths: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(yearMonth.trim());
  if (!match) return getTodayUtc().slice(0, 7);
  const y = Number(match[1]);
  const m = Number(match[2]);
  const shifted = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Build Sunday-first 7-column calendar cells (YYYY-MM-DD or null) for a YYYY-MM month. */
export function buildCalendarMonthCells(yearMonth: string): Array<string | null> {
  const match = /^(\d{4})-(\d{2})$/.exec(yearMonth.trim());
  if (!match) return [];
  const y = Number(match[1]);
  const m = Number(match[2]);
  if (m < 1 || m > 12) return [];

  const firstDayOfWeek = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: Array<string | null> = [];

  for (let i = 0; i < firstDayOfWeek; i += 1) {
    cells.push(null);
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push(`${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
  }
  return cells;
}

export function clampIsoDate(dateStr: string, minDate?: string, maxDate?: string): string {
  let result = dateStr;
  if (minDate && isValidCalendarIsoDate(minDate) && result < minDate) {
    result = minDate;
  }
  if (maxDate && isValidCalendarIsoDate(maxDate) && result > maxDate) {
    result = maxDate;
  }
  return result;
}
