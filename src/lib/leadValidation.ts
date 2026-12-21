export const VALID_LEAD_SOURCES = ['Ad', 'Organic', 'Outreach', 'Referral'] as const;

export const FOLLOW_UP_REQUIRED_LEAD_STATUSES = ['Qualified', 'Call booked'] as const;

export function doesLeadStatusRequireFollowUp(status?: string | null): boolean {
  const normalized = (status || '').trim();
  return (FOLLOW_UP_REQUIRED_LEAD_STATUSES as readonly string[]).includes(normalized);
}

/**
 * Enforce that a valid YYYY-MM-DD follow-up date is present when transitioning
 * a lead to 'Qualified' or 'Call booked'.
 */
export function validateLeadStatusTransition(input: {
  nextStatus: string;
  followUp?: string | null;
}): { ok: true } | { ok: false; error: string } {
  const nextStatus = (input.nextStatus || '').trim();
  if (!doesLeadStatusRequireFollowUp(nextStatus)) {
    return { ok: true };
  }
  const followUp = (input.followUp || '').trim();
  if (!followUp || !parseCalendarDate(followUp)) {
    return {
      ok: false,
      error: `Follow-up date is required when transitioning a lead to '${nextStatus}'.`,
    };
  }
  return { ok: true };
}

export const VALID_DATE_CHANGE_REASONS = [
  'Client rescheduled',
  'We rescheduled',
  'No response',
  'Client requested more time',
  'Custom reason',
] as const;

export interface NewLeadInput {
  name: string;
  contact: string;
  source: string;
  service?: string;
  budget?: string;
  owner?: string;
  ownerId?: string | null;
  notes?: string;
  createdBy?: string;
}

export interface NewLeadValidationErrors {
  name?: string;
  contact?: string;
  source?: string;
}

export interface DateChangeValidationErrors {
  newDate?: string;
  reason?: string;
  customNote?: string;
}

const KOLKATA_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const DISPLAY_DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

/** Parse a strict YYYY-MM-DD calendar date and verify it does not overflow (e.g. 2026-02-30). */
export function parseCalendarDate(dateStr?: string | null): { year: number; month: number; day: number } | null {
  if (!dateStr) return null;
  const trimmed = dateStr.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

/** Format a YYYY-MM-DD date string without timezone-induced 1-day shifts. */
export function formatLeadCalendarDate(dateStr?: string | null): string {
  if (!dateStr) return '—';
  const parsed = parseCalendarDate(dateStr);
  if (!parsed) return dateStr;
  return DISPLAY_DATE_FORMATTER.format(new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day)));
}

/** Convert an ISO timestamp or YYYY-MM-DD date string to YYYY-MM-DD in Asia/Kolkata. */
export function getKolkataDateFromIso(isoOrDate?: string | null): string | null {
  if (!isoOrDate) return null;
  const trimmed = isoOrDate.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return KOLKATA_DATE_FORMATTER.format(parsed);
}

/** Format a lead's creation date in Asia/Kolkata from `createdAt` (TIMESTAMPTZ) or `lead_date` fallback. */
export function formatLeadCreationDate(
  createdAt?: string | null,
  fallbackDate?: string | null
): string {
  const kolkataDay = getKolkataDateFromIso(createdAt) || getKolkataDateFromIso(fallbackDate);
  if (!kolkataDay) return '—';
  return formatLeadCalendarDate(kolkataDay);
}

/** Get today's YYYY-MM-DD date in Asia/Kolkata (avoids UTC midnight drift). */
export function getLocalTodayDate(now: Date = new Date()): string {
  return KOLKATA_DATE_FORMATTER.format(now);
}

/** Shift a calendar date by `days` from today (Asia/Kolkata) using pure UTC calendar arithmetic. */
export function getLocalOffsetDate(days: number, now: Date = new Date()): string {
  const today = parseCalendarDate(getLocalTodayDate(now));
  if (!today) return getLocalTodayDate(now);
  return new Date(Date.UTC(today.year, today.month - 1, today.day + days)).toISOString().slice(0, 10);
}

/** Compute whole-day difference between a YYYY-MM-DD date and today without timezone shifts. */
export function getCalendarDaysDifference(
  dateStr?: string | null,
  now: Date = new Date()
): {
  diff: number | null;
  isToday: boolean;
  isOverdue: boolean;
  formatted: string;
} {
  const target = parseCalendarDate(dateStr);
  const today = parseCalendarDate(getLocalTodayDate(now));
  if (!target || !today) {
    return { diff: null, isToday: false, isOverdue: false, formatted: 'No follow-up set' };
  }

  const targetMs = Date.UTC(target.year, target.month - 1, target.day);
  const todayMs = Date.UTC(today.year, today.month - 1, today.day);
  const diffDays = Math.round((targetMs - todayMs) / (1000 * 60 * 60 * 24));

  return {
    diff: diffDays,
    isToday: diffDays === 0,
    isOverdue: diffDays < 0,
    formatted: dateStr!.trim(),
  };
}

/** Validate Track Date Change modal inputs before allowing submission. */
export function validateDateChangeForm(input: {
  oldDate: string;
  newDate: string;
  selectedReason: string;
  customNote: string;
}): {
  valid: boolean;
  errors: DateChangeValidationErrors;
  effectiveReason: string;
} {
  const errors: DateChangeValidationErrors = {};
  const trimmedNew = input.newDate.trim();
  const trimmedOld = input.oldDate.trim();
  const trimmedReason = input.selectedReason.trim();
  const trimmedNote = input.customNote.trim();

  if (!trimmedNew) {
    errors.newDate = 'New follow-up date is required.';
  } else if (!parseCalendarDate(trimmedNew)) {
    errors.newDate = 'Enter a valid follow-up date.';
  } else if (trimmedOld && trimmedNew === trimmedOld) {
    errors.newDate = 'Select a different follow-up date before saving.';
  }

  const validReasons = VALID_DATE_CHANGE_REASONS as readonly string[];
  if (!trimmedReason || !validReasons.includes(trimmedReason)) {
    errors.reason = 'Select a reason for changing the date.';
  } else if (trimmedReason === 'Custom reason' && !trimmedNote) {
    errors.customNote = 'Please enter a custom reason note.';
  }

  const effectiveReason =
    trimmedReason === 'Custom reason'
      ? trimmedNote
      : trimmedNote
      ? `${trimmedReason} — ${trimmedNote}`
      : trimmedReason;

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    effectiveReason,
  };
}

/** Validate a phone number: only phone characters (+, digits, spaces, hyphens, parens) and 7-15 digits. */
export function isValidLeadPhone(rawPhone: string): boolean {
  const trimmed = rawPhone.trim();
  if (!trimmed) return false;
  if (!/^[+\d\s().-]+$/.test(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

/** Validate New Lead creation form inputs and return sanitized payload when valid. */
export function validateNewLeadForm(input: NewLeadInput): {
  valid: boolean;
  errors: NewLeadValidationErrors;
  sanitized: NewLeadInput | null;
} {
  const errors: NewLeadValidationErrors = {};
  const trimmedName = (input.name || '').trim();
  const trimmedPhone = (input.contact || '').trim();
  const trimmedSource = (input.source || '').trim();

  if (!trimmedName) {
    errors.name = 'Lead name is required.';
  }

  if (!trimmedPhone) {
    errors.contact = 'Phone number is required.';
  } else if (!isValidLeadPhone(trimmedPhone)) {
    errors.contact = 'Enter a valid phone number (7–15 digits).';
  }

  const validSources = VALID_LEAD_SOURCES as readonly string[];
  if (!trimmedSource || !validSources.includes(trimmedSource)) {
    errors.source = 'Select a valid lead source.';
  }

  const valid = Object.keys(errors).length === 0;
  return {
    valid,
    errors,
    sanitized: valid
      ? {
          name: trimmedName,
          contact: trimmedPhone,
          source: trimmedSource,
          service: (input.service || '').trim(),
          budget: (input.budget || '').trim(),
          owner: (input.owner || '').trim(),
          ownerId: input.ownerId ?? null,
          notes: (input.notes || '').trim(),
          createdBy: (input.createdBy || '').trim() || undefined,
        }
      : null,
  };
}
