import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildNotificationReadPatch,
  canSubmitDelayRevisionForItem,
  formatDemoWriteNotice,
  getMinRevisedDueDateUtc,
  mapAccountabilityError,
  parseNotificationRoute,
  validateAdminReason,
  validateDelayRevisionInput,
  validateScoreAdjustmentInput,
} from '../../src/lib/accountability.ts';

test('getMinRevisedDueDateUtc enforces UTC strictly after max(original, current) and >= today', () => {
  assert.equal(getMinRevisedDueDateUtc('2026-12-01', '2026-12-05', '2026-12-02'), '2026-12-06');
  assert.equal(getMinRevisedDueDateUtc('2026-11-20', '2026-11-25', '2026-12-02'), '2026-12-02');
  assert.equal(getMinRevisedDueDateUtc('2026-12-02', '2026-12-02', '2026-12-02'), '2026-12-03');
});

test('validateDelayRevisionInput checks UTC boundaries, 5-char reason, and repeated revisions', () => {
  // Same as current due date -> invalid
  const sameDate = validateDelayRevisionInput({
    originalDueDate: '2026-11-25',
    currentDueDate: '2026-12-01',
    revisedDueDate: '2026-12-01',
    reason: 'Client requested change',
    status: 'In Design/Edit',
    todayUtc: '2026-12-02',
  });
  assert.equal(sameDate.valid, false);
  assert.ok(sameDate.errors.revisedDueDate);

  // Reason under 5 chars -> invalid
  const shortReason = validateDelayRevisionInput({
    originalDueDate: '2026-11-25',
    currentDueDate: '2026-12-01',
    revisedDueDate: '2026-12-05',
    reason: 'late',
    status: 'In Design/Edit',
    todayUtc: '2026-12-02',
  });
  assert.equal(shortReason.valid, false);
  assert.ok(shortReason.errors.reason);

  // Repeated revision strictly after revised currentDueDate -> valid
  const repeatedValid = validateDelayRevisionInput({
    originalDueDate: '2026-11-25',
    currentDueDate: '2026-12-05',
    revisedDueDate: '2026-12-08',
    reason: 'Waiting for final VO cut',
    status: 'In Review',
    todayUtc: '2026-12-02',
  });
  assert.equal(repeatedValid.valid, true);

  // Completed/Cancelled -> locked
  const locked = validateDelayRevisionInput({
    originalDueDate: '2026-11-25',
    currentDueDate: '2026-12-01',
    revisedDueDate: '2026-12-08',
    reason: 'Valid reason here',
    status: 'Approved',
    todayUtc: '2026-12-02',
  });
  assert.equal(locked.valid, false);
  assert.ok(locked.errors.general);
});

test('canSubmitDelayRevisionForItem gates to admin or assigned editor only', () => {
  assert.equal(
    canSubmitDelayRevisionForItem(
      { isDemoMode: false, isAdmin: true, isEditor: false, userId: 'u-admin' },
      { assigneeId: 'u-other', status: 'Briefed' }
    ),
    true
  );
  assert.equal(
    canSubmitDelayRevisionForItem(
      { isDemoMode: false, isAdmin: false, isEditor: true, userId: 'u-avani' },
      { assigneeId: 'u-avani', status: 'In Design/Edit' }
    ),
    true
  );
  assert.equal(
    canSubmitDelayRevisionForItem(
      { isDemoMode: false, isAdmin: false, isEditor: true, userId: 'u-avani' },
      { assigneeId: 'u-sanchit', status: 'In Design/Edit' }
    ),
    false
  );
  assert.equal(
    canSubmitDelayRevisionForItem(
      { isDemoMode: false, isAdmin: false, isEditor: false, userId: 'u-rev' },
      { assigneeId: 'u-rev', status: 'In Design/Edit' }
    ),
    false
  );
});

test('validateAdminReason and validateScoreAdjustmentInput enforce mandatory fields', () => {
  assert.ok(validateAdminReason('ab'));
  assert.equal(validateAdminReason('Client approved late'), null);

  const badAdj = validateScoreAdjustmentInput({ memberId: '', pointDelta: 0, reason: 'no' });
  assert.equal(badAdj.valid, false);
  assert.ok(badAdj.errors.memberId);
  assert.ok(badAdj.errors.pointDelta);
  assert.ok(badAdj.errors.reason);

  const okAdj = validateScoreAdjustmentInput({ memberId: 'u-avani', pointDelta: 10, reason: 'Fast turnaround' });
  assert.equal(okAdj.valid, true);
});

test('mapAccountabilityError translates RPC, schema_missing, permission, and network errors without raw SQL', () => {
  assert.equal(mapAccountabilityError({ code: 'PGRST205', message: 'schema cache' }).kind, 'schema_missing');
  assert.equal(mapAccountabilityError({ code: '42501', message: 'permission denied' }).kind, 'permission_denied');
  assert.equal(mapAccountabilityError({ message: 'Failed to fetch' }).kind, 'network');
  assert.equal(
    mapAccountabilityError({ message: 'Delay event abc has already been excused.' }).kind,
    'conflict'
  );
  assert.equal(
    mapAccountabilityError({ message: 'Score entry xyz has already been reversed.' }).kind,
    'conflict'
  );
  assert.equal(
    mapAccountabilityError({ message: 'Revised delivery date must be later than current due date.' }).kind,
    'validation'
  );
});

test('parseNotificationRoute strictly parses /#item-<uuid> and entity_type fallback, rejecting foreign URLs', () => {
  const uuid = 'c16fedd3-3c09-48cc-ae63-26659cdfa34d';
  assert.equal(parseNotificationRoute(`/#item-${uuid}`, 'item', uuid), `/items/${uuid}`);
  assert.equal(parseNotificationRoute(null, 'item', uuid), `/items/${uuid}`);
  assert.equal(parseNotificationRoute('https://evil.example.com/phish', 'system', 'bad-id'), null);
  assert.equal(parseNotificationRoute('/#item-not-a-uuid', 'system', 'not-a-uuid'), null);
});

test('buildNotificationReadPatch only updates read/read_at and demo notice prefixes DEMO — not saved', () => {
  const patch = buildNotificationReadPatch('2026-12-02T01:00:00Z');
  assert.deepEqual(Object.keys(patch).sort(), ['read', 'read_at']);
  assert.equal(patch.read, true);
  assert.match(formatDemoWriteNotice('Saved'), /^DEMO — not saved:/);
});

test('useAccountability and useNotifications preserve idempotency key support and read-only notification updates', () => {
  const accSrc = fs.readFileSync(new URL('../../src/hooks/useAccountability.ts', import.meta.url), 'utf8');
  const notifSrc = fs.readFileSync(new URL('../../src/hooks/useNotifications.ts', import.meta.url), 'utf8');
  assert.match(accSrc, /p_idempotency_key:\s*input\.idempotencyKey/);
  assert.match(notifSrc, /buildNotificationReadPatch\(\)/);
  assert.match(notifSrc, /removeChannel\(channel\)/);
});
