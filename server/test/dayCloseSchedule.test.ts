import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getDayCloseSchedule } from '../services/dayCloseSchedule.js';

test('Day Close opens exactly at 18:30 IST, stays open until midnight and rejects a different day', () => {
  const key = '2026-12-31';
  const before = getDayCloseSchedule(key, null, new Date('2026-12-31T12:59:59.999Z'));
  assert.equal(before.canSubmit, false);
  assert.equal(before.opensAtMs, Date.parse('2026-12-31T13:00:00Z'));
  assert.equal(before.closesAtMs, Date.parse('2026-12-31T18:30:00Z'));
  assert.equal(getDayCloseSchedule(key, null, new Date(before.opensAtMs)).canSubmit, true);
  assert.equal(getDayCloseSchedule(key, null, new Date(before.closesAtMs - 1)).canSubmit, true);
  assert.equal(getDayCloseSchedule(key, null, new Date(before.closesAtMs)).canSubmit, false);
  assert.equal(getDayCloseSchedule('2027-01-01', null, new Date(before.opensAtMs)).canSubmit, false);
});

test('Only a genuinely reopened historical snapshot can be corrected outside the current closing window', () => {
  const now = new Date('2027-01-01T05:00:00Z');
  const reopened = { status: 'reopened', stockSnapshotVersion: 1 };
  assert.equal(getDayCloseSchedule('2026-12-31', reopened, now).canSubmit, true);
  assert.equal(getDayCloseSchedule('2026-12-31', { status: 'reopened' }, now).canSubmit, false);
  assert.equal(getDayCloseSchedule('2026-12-31', { status: 'approved', stockSnapshotVersion: 1 }, now).canSubmit, false);
  assert.equal(getDayCloseSchedule('2027-01-01', reopened, now).canSubmit, false);
  assert.equal(getDayCloseSchedule('2027-01-02', reopened, now).canSubmit, false);
});
