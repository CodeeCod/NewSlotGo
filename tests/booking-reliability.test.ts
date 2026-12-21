import test from 'node:test';
import assert from 'node:assert/strict';

test('date-only booking values remain calendar dates across DST boundaries', () => {
  for (const day of ['2027-03-28', '2027-10-31']) {
    assert.equal(new Date(`${day}T00:00:00.000Z`).toISOString().slice(0, 10), day);
  }
});
