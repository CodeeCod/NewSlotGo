import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidPhone, normalizePhone } from '../shared/phone';
test('normalizes Russian numbers to E.164 and preserves international numbers', () => {
  assert.equal(normalizePhone('89998882211'), '+79998882211');
  assert.equal(normalizePhone('79998882211'), '+79998882211');
  assert.equal(normalizePhone('+79998882211'), '+79998882211');
  assert.equal(normalizePhone('9998882211'), '+79998882211');
  assert.equal(normalizePhone('8 (999) 888-22-11'), '+79998882211');
  assert.equal(normalizePhone('+442071838750'), '+442071838750');
});
test('rejects malformed or incomplete numbers', () => {
  for (const value of ['', '123', '8999888221', '899988822111', 'abc89998882211', '+0123456789', '+123']) {
    assert.equal(normalizePhone(value), null, value);
    assert.equal(isValidPhone(value), false, value);
  }
});
