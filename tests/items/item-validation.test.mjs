import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildCalendarMonthCells,
  formatReadableDate,
  getAddItemDateSuggestions,
  getDefaultPostDate,
  getMonthLabel,
  shiftYearMonth,
  validateNewItemInput,
} from '../../src/lib/itemValidation.ts';

const validMembers = ['u-akshay', 'u-avani', 'u-sanchit'];
const today = '2026-12-02';

test('valid item with deadline passes validation and formats readable date', () => {
  const res = validateNewItemInput(
    {
      title: 'Client Transformation Reel',
      size: 'medium',
      type: 'Reel',
      pillar: 'Proof',
      goal: 'Get Clients',
      postDate: '2026-12-10',
      time: '18:30',
      dueDate: '2026-12-07',
      noDeadlineException: false,
      noDeadlineReason: '',
      assigneeId: 'u-avani',
      status: 'Briefed',
      priority: 'High',
      brief: '',
    },
    validMembers,
    today
  );
  assert.equal(res.valid, true);
  assert.deepEqual(res.warnings, {});
  assert.equal(formatReadableDate('2026-12-07'), '07 Dec 2026');
});

test('missing deadline blocks creation with exact poka-yoke message unless no-deadline exception is explained', () => {
  const missing = validateNewItemInput(
    {
      title: 'Client Reel',
      type: 'Reel',
      pillar: 'Proof',
      goal: 'Build Trust',
      postDate: '2026-12-10',
      time: '18:30',
      dueDate: '',
      noDeadlineException: false,
      noDeadlineReason: '',
      assigneeId: '',
      status: 'Idea',
      priority: 'Normal',
      brief: '',
    },
    validMembers,
    today
  );
  assert.equal(missing.valid, false);
  assert.equal(missing.errors.dueDate, 'Every item needs a deadline. When should this be completed?');

  const optOutNoReason = validateNewItemInput(
    {
      title: 'Evergreen Idea',
      size: 'small',
      type: 'Reel',
      pillar: 'Proof',
      goal: 'Build Trust',
      postDate: '2026-12-10',
      time: '18:30',
      dueDate: '',
      noDeadlineException: true,
      noDeadlineReason: 'ok',
      assigneeId: '',
      status: 'Idea',
      priority: 'Normal',
      brief: '',
    },
    validMembers,
    today
  );
  assert.equal(optOutNoReason.valid, false);
  assert.ok(optOutNoReason.errors.noDeadlineReason);

  const optOutValid = validateNewItemInput(
    {
      title: 'Evergreen Idea',
      size: 'small',
      type: 'Reel',
      pillar: 'Proof',
      goal: 'Build Trust',
      postDate: '2026-12-10',
      time: '18:30',
      dueDate: '',
      noDeadlineException: true,
      noDeadlineReason: 'Backlog concept awaiting client confirmation',
      assigneeId: '',
      status: 'Idea',
      priority: 'Normal',
      brief: '',
    },
    validMembers,
    today
  );
  assert.equal(optOutValid.valid, true);

  const missingSize = validateNewItemInput(
    {
      title: 'No Size Item',
      size: '',
      type: 'Reel',
      pillar: 'Proof',
      goal: 'Build Trust',
      postDate: '2026-12-10',
      time: '18:30',
      dueDate: '2026-12-08',
      noDeadlineException: false,
      noDeadlineReason: '',
      assigneeId: '',
      status: 'Idea',
      priority: 'Normal',
      brief: '',
    },
    validMembers,
    today
  );
  assert.equal(missingSize.valid, false);
  assert.ok(missingSize.errors.size);
});

test('warns on past deadline and deadline after post_date, and rejects whitespace title or invalid assignee', () => {
  const res = validateNewItemInput(
    {
      title: '   ',
      type: 'Reel',
      pillar: 'Proof',
      goal: 'Build Trust',
      postDate: '2026-11-25',
      time: '18:30',
      dueDate: '2026-11-28',
      noDeadlineException: false,
      noDeadlineReason: '',
      assigneeId: 'unknown-id',
      status: 'Approved',
      priority: 'Normal',
      brief: '',
    },
    validMembers,
    today
  );
  assert.equal(res.valid, false);
  assert.ok(res.errors.title);
  assert.ok(res.errors.assigneeId);
  assert.ok(res.warnings.pastDueDate);
  assert.ok(res.warnings.pastPostDate);
  assert.ok(res.warnings.afterPostDate);
});

test('getDefaultPostDate never defaults to a passed date', () => {
  assert.equal(getDefaultPostDate('2026-12', undefined, '2026-12-02'), '2026-12-02');
  assert.equal(getDefaultPostDate('2026-11', undefined, '2026-12-02'), '2026-12-02');
  assert.equal(getDefaultPostDate('2026-12', '2026-12-01', '2026-12-02'), '2026-12-02');
  assert.equal(getDefaultPostDate('2026-12', '2026-12-10', '2026-12-02'), '2026-12-10');
  assert.equal(getDefaultPostDate('2027-01', undefined, '2026-12-02'), '2027-01-01');
});

test('getAddItemDateSuggestions returns Tomorrow, In 3 days, and Next week relative to todayUtc', () => {
  const suggestions = getAddItemDateSuggestions('2026-12-02');
  assert.deepEqual(suggestions, [
    { label: 'Tomorrow', date: '2026-12-03' },
    { label: 'In 3 days', date: '2026-12-05' },
    { label: 'Next week', date: '2026-12-09' },
  ]);
});

test('AddItemDrawer and useContentStudio enforce double-submit lock, focus deadline, and persist due_date', () => {
  const drawerSrc = fs.readFileSync(new URL('../../src/components/AddItemDrawer.tsx', import.meta.url), 'utf8');
  const studioSrc = fs.readFileSync(new URL('../../src/hooks/useContentStudio.ts', import.meta.url), 'utf8');

  assert.match(drawerSrc, /submittingRef\.current/);
  assert.match(drawerSrc, /deadlineInputRef\.current\.focus\(\)/);
  assert.equal((drawerSrc.match(/<CalendarDatePicker/g) || []).length, 2);
  assert.doesNotMatch(drawerSrc, /type="date"/);
  assert.match(studioSrc, /due_date:\s*next\.dueDate \|\| null/);
  assert.match(studioSrc, /next\.originalDueDate\s*=\s*\(created as any\)\.original_due_date \?\? null/);
});

test('calendar grid helpers build Sunday-first month cells and shift months cleanly', () => {
  assert.equal(getMonthLabel('2026-12'), 'December 2026');
  assert.equal(shiftYearMonth('2026-12', 1), '2027-01');
  assert.equal(shiftYearMonth('2026-01', -1), '2025-12');

  const decCells = buildCalendarMonthCells('2026-12');
  // Dec 1, 2026 is Tuesday -> 2 leading null cells (SUN, MON) + 31 days = 33
  assert.equal(decCells.length, 33);
  assert.equal(decCells[0], null);
  assert.equal(decCells[1], null);
  assert.equal(decCells[2], '2026-12-01');
  assert.equal(decCells[32], '2026-12-31');
});
