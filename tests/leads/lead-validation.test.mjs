import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  formatLeadCalendarDate,
  formatLeadCreationDate,
  getCalendarDaysDifference,
  getKolkataDateFromIso,
  parseCalendarDate,
  validateDateChangeForm,
  validateNewLeadForm,
} from '../../src/lib/leadValidation.ts';

test('calendar date helpers prevent 1-day timezone shifts and reject invalid dates', () => {
  assert.deepEqual(parseCalendarDate('2026-12-01'), { year: 2026, month: 12, day: 1 });
  assert.equal(parseCalendarDate('2026-02-30'), null);
  assert.equal(formatLeadCalendarDate('2026-12-01'), '01 Dec 2026');

  const diff = getCalendarDaysDifference('2026-12-05', new Date('2026-12-01T23:30:00Z'));
  // 2026-12-01T23:30:00Z is 2026-12-02 05:00 IST -> 3 days until 2026-12-05
  assert.equal(diff.diff, 3);
  assert.equal(diff.isToday, false);
  assert.equal(diff.isOverdue, false);
});

test('validateDateChangeForm blocks unchanged, missing, or invalid dates', () => {
  const unchanged = validateDateChangeForm({
    oldDate: '2026-12-05',
    newDate: '2026-12-05',
    selectedReason: 'Client rescheduled',
    customNote: '',
  });
  assert.equal(unchanged.valid, false);
  assert.ok(unchanged.errors.newDate);

  const missingDate = validateDateChangeForm({
    oldDate: '2026-12-05',
    newDate: '',
    selectedReason: 'Client rescheduled',
    customNote: '',
  });
  assert.equal(missingDate.valid, false);
  assert.ok(missingDate.errors.newDate);

  const invalidDate = validateDateChangeForm({
    oldDate: '2026-12-05',
    newDate: '2026-02-30',
    selectedReason: 'Client rescheduled',
    customNote: '',
  });
  assert.equal(invalidDate.valid, false);
  assert.ok(invalidDate.errors.newDate);
});

test('validateDateChangeForm requires reason and requires note when Custom reason is selected', () => {
  const missingReason = validateDateChangeForm({
    oldDate: '2026-12-05',
    newDate: '2026-12-08',
    selectedReason: '',
    customNote: '',
  });
  assert.equal(missingReason.valid, false);
  assert.ok(missingReason.errors.reason);

  const customWithoutNote = validateDateChangeForm({
    oldDate: '2026-12-05',
    newDate: '2026-12-08',
    selectedReason: 'Custom reason',
    customNote: '   ',
  });
  assert.equal(customWithoutNote.valid, false);
  assert.ok(customWithoutNote.errors.customNote);

  const customWithNote = validateDateChangeForm({
    oldDate: '2026-12-05',
    newDate: '2026-12-08',
    selectedReason: 'Custom reason',
    customNote: 'Client traveling until next week',
  });
  assert.equal(customWithNote.valid, true);
  assert.equal(customWithNote.effectiveReason, 'Client traveling until next week');
});

test('validateNewLeadForm rejects empty/whitespace fields and invalid phone numbers', () => {
  const empty = validateNewLeadForm({ name: '   ', contact: '  ', source: '' });
  assert.equal(empty.valid, false);
  assert.ok(empty.errors.name);
  assert.ok(empty.errors.contact);
  assert.ok(empty.errors.source);

  const badPhone = validateNewLeadForm({ name: 'Riya', contact: '12345', source: 'Ad' });
  assert.equal(badPhone.valid, false);
  assert.ok(badPhone.errors.contact);

  const alphaPhone = validateNewLeadForm({ name: 'Riya', contact: 'call me', source: 'Ad' });
  assert.equal(alphaPhone.valid, false);
  assert.ok(alphaPhone.errors.contact);

  const badSource = validateNewLeadForm({ name: 'Riya', contact: '+91 98765 43210', source: 'Unknown' });
  assert.equal(badSource.valid, false);
  assert.ok(badSource.errors.source);
});

test('validateNewLeadForm accepts valid lead and keeps optional fields optional', () => {
  const res = validateNewLeadForm({
    name: '  Riya Sharma  ',
    contact: ' +91 98765 43210 ',
    source: 'Referral',
    service: '',
    budget: '',
    owner: '',
    notes: '',
  });
  assert.equal(res.valid, true);
  assert.equal(res.sanitized?.name, 'Riya Sharma');
  assert.equal(res.sanitized?.contact, '+91 98765 43210');
  assert.equal(res.sanitized?.source, 'Referral');
});

test('LeadsView and useContentStudio enforce Poka-Yoke date picker, validation before insert, and double-submit lock', () => {
  const viewSrc = fs.readFileSync(new URL('../../src/views/LeadsView.tsx', import.meta.url), 'utf8');
  const studioSrc = fs.readFileSync(new URL('../../src/hooks/useContentStudio.ts', import.meta.url), 'utf8');

  // Track Date Change has editable date input and disabled Save guard
  assert.match(viewSrc, /id="track-date-change-input"/);
  assert.match(viewSrc, /type="date"/);
  assert.match(viewSrc, /disabled=\{!dateChangeValidation\.valid \|\| isSavingDateChange\}/);

  // New Lead modal has double-submit ref guard and disabled submit guard
  assert.match(viewSrc, /isAddingLeadRef\.current/);
  assert.match(viewSrc, /disabled=\{!newLeadValidation\.valid \|\| isAddingLead\}/);

  // useContentStudio validates before Supabase insert and sets status: 'New'
  assert.match(studioSrc, /validateNewLeadForm\(input\)/);
  assert.match(studioSrc, /status: 'New'/);
});

test('lead creation timestamp/date uses Asia/Kolkata, selects created_at, and stays independent of follow_up edits', () => {
  // 2026-11-30T19:00:00Z is 2026-12-01 00:30 IST
  assert.equal(getKolkataDateFromIso('2026-11-30T19:00:00Z'), '2026-12-01');
  assert.equal(formatLeadCreationDate('2026-11-30T19:00:00Z', '2026-11-30'), '01 Dec 2026');
  assert.equal(formatLeadCreationDate(undefined, '2026-12-01'), '01 Dec 2026');

  const studioSrc = fs.readFileSync(new URL('../../src/hooks/useContentStudio.ts', import.meta.url), 'utf8');
  assert.match(studioSrc, /\.select\('id, created_at, lead_date'\)/);
  assert.match(studioSrc, /createdAt:\s*l\.created_at \|\| undefined/);
  assert.doesNotMatch(studioSrc, /dbPatch\.created_at\s*=/);
});
