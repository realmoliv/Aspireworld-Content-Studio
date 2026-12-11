import test from 'node:test';
import assert from 'node:assert/strict';

import {
  acknowledgeChangeEvent,
  canUserAcknowledgeChangeEvent,
  filterVisibleChangeEvents,
  formatChangeFieldLabel,
  formatChangeValue,
  isChangeEventUnacknowledgedForUser,
  mergeChangeAcknowledgements,
} from '../../src/lib/changeTracking.ts';

const AKSHAY_ID = '11111111-1111-1111-1111-111111111111';
const AVANI_ID = '22222222-2222-2222-2222-222222222222';
const SANCHIT_ID = '33333333-3333-3333-3333-333333333333';
const ITEM_ID = '44444444-4444-4444-4444-444444444444';
const EVENT_ID = '55555555-5555-5555-5555-555555555555';

test('formatChangeFieldLabel and formatChangeValue resolve field labels, assignee UUIDs, and empty values', () => {
  assert.equal(formatChangeFieldLabel('post_date'), 'Post date');
  assert.equal(formatChangeFieldLabel('brief'), 'Creative brief');
  assert.equal(
    formatChangeValue('assignee_id', AVANI_ID, [{ id: AVANI_ID, full_name: 'Avani Chauhan' }]),
    'Avani Chauhan'
  );
  assert.equal(formatChangeValue('status', null), 'None');
});

test('per-user acknowledgement state is independent and actor self-changes do not require self-ack', () => {
  const event = {
    id: EVENT_ID,
    entity_type: 'item',
    entity_id: ITEM_ID,
    change_type: 'item_date_changed',
    field_name: 'post_date',
    old_value: '2026-12-10',
    new_value: '2026-12-12',
    actor_id: AKSHAY_ID,
    actor_name: 'Akshay Kumar',
    affected_user_ids: [AKSHAY_ID, AVANI_ID],
    summary: 'Akshay changed post date',
    created_at: '2026-12-11T04:00:00Z',
  };

  // Avani is affected and did not make the change -> unacknowledged
  assert.equal(canUserAcknowledgeChangeEvent(event, AVANI_ID), true);
  assert.equal(isChangeEventUnacknowledgedForUser(event, [], AVANI_ID), true);

  // Akshay made the change -> does not need self-ack
  assert.equal(isChangeEventUnacknowledgedForUser(event, [], AKSHAY_ID), false);

  // Sanchit is not in affected_user_ids -> cannot acknowledge under RLS
  assert.equal(canUserAcknowledgeChangeEvent(event, SANCHIT_ID), false);
  assert.equal(isChangeEventUnacknowledgedForUser(event, [], SANCHIT_ID), false);

  // Empty affected_user_ids (e.g. unassigned item without created_by) -> nobody can acknowledge
  const emptyAffectedEvent = { ...event, affected_user_ids: [] };
  assert.equal(canUserAcknowledgeChangeEvent(emptyAffectedEvent, AVANI_ID), false);
  assert.equal(isChangeEventUnacknowledgedForUser(emptyAffectedEvent, [], AVANI_ID), false);

  // Avani acknowledging does NOT mark another affected user acknowledged
  const acks = mergeChangeAcknowledgements([], [
    { id: 'ack-1', change_event_id: EVENT_ID, user_id: AVANI_ID, acknowledged_at: '2026-12-11T04:05:00Z' },
  ]);
  assert.equal(isChangeEventUnacknowledgedForUser(event, acks, AVANI_ID), false);
});

test('filterVisibleChangeEvents blocks lead events for reviewers', () => {
  const events = [
    { id: '1', entity_type: 'item', entity_id: ITEM_ID, change_type: 'item_status_changed', field_name: 'status', old_value: 'Idea', new_value: 'Draft', actor_id: AKSHAY_ID, actor_name: 'Akshay', affected_user_ids: [AVANI_ID], summary: 'Status', created_at: '2026-12-11T04:00:00Z' },
    { id: '2', entity_type: 'lead', entity_id: ITEM_ID, change_type: 'lead_status_changed', field_name: 'status', old_value: 'New', new_value: 'Won', actor_id: AKSHAY_ID, actor_name: 'Akshay', affected_user_ids: [AVANI_ID], summary: 'Lead', created_at: '2026-12-11T04:01:00Z' },
  ];

  assert.deepEqual(filterVisibleChangeEvents(events, false).map((e) => e.id), ['1']);
  assert.deepEqual(filterVisibleChangeEvents(events, true).map((e) => e.id), ['1', '2']);
});

test('acknowledgeChangeEvent handles unique conflict 23505 idempotently', async () => {
  const mockClient = {
    from() {
      return {
        insert() { return this; },
        select() { return this; },
        async single() {
          return { data: null, error: { code: '23505', message: 'duplicate key value' } };
        },
      };
    },
  };

  const res = await acknowledgeChangeEvent(mockClient, EVENT_ID, AVANI_ID);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.data.change_event_id, EVENT_ID);
    assert.equal(res.data.user_id, AVANI_ID);
  }
});
