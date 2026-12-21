import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assigned,
  end,
  initialCatalog,
  offered,
  profiles,
  serviceOrder,
  shift,
  time,
  type Service,
} from '../shared/model';
import { initialPricing } from '../shared/plans';

test('initial catalog mirrors the selected business profile', () => {
  for (let biz = 0; biz < profiles.length; biz++) {
    const catalog = initialCatalog(biz);
    assert.equal(catalog.length, profiles[biz].items.length);
    assert.deepEqual(catalog.map(item => item.name), profiles[biz].items.map(item => item[0]));
    assert.ok(catalog.every((item, index) => item.id === index && item.active));
  }
});

test('initial catalog keeps non-negative prices and positive durations', () => {
  for (let biz = 0; biz < profiles.length; biz++) {
    for (const service of initialCatalog(biz)) {
      assert.ok(service.price >= 0);
      assert.ok(service.minutes > 0);
    }
  }
});

test('offered allows services without branch restrictions', () => {
  const service: Service = { id: 0, name: 'Услуга', price: 100, minutes: 30, active: true };
  assert.equal(offered(service, 0), true);
  assert.equal(offered(service, 42), true);
});

test('offered checks explicit branch restrictions', () => {
  const service: Service = { id: 0, name: 'Услуга', price: 100, minutes: 30, active: true, branchIds: [2, 3] };
  assert.equal(offered(service, 2), true);
  assert.equal(offered(service, 1), false);
});

test('assigned applies both branch and employee restrictions', () => {
  const service: Service = { id: 0, name: 'Услуга', price: 100, minutes: 30, active: true, branchIds: [2], staffIds: [7, 8] };
  assert.equal(assigned(service, 7, 2), true);
  assert.equal(assigned(service, 9, 2), false);
  assert.equal(assigned(service, 7, 3), false);
});

test('serviceOrder sorts by family and falls back to service id', () => {
  const a: Service = { id: 5, name: 'A', price: 0, minutes: 30, active: true, family: 2 };
  const b: Service = { id: 1, name: 'B', price: 0, minutes: 30, active: true, family: 4 };
  const c: Service = { id: 3, name: 'C', price: 0, minutes: 30, active: true };
  assert.ok(serviceOrder(a, b) < 0);
  assert.ok(serviceOrder(b, c) > 0);
});

test('end calculates appointment end from the selected business service', () => {
  assert.equal(end({ biz: 0, service: 0, start: 600 }), 660);
});

test('shift moves calendar dates across month and year boundaries', () => {
  assert.equal(shift('2026-12-31', 1), '2027-01-01');
  assert.equal(shift('2027-01-01', -1), '2026-12-31');
});

test('time formats minute offsets as zero-padded HH:mm', () => {
  assert.equal(time(0), '00:00');
  assert.equal(time(540), '09:00');
  assert.equal(time(1170), '19:30');
});

test('default pricing has an active free plan and valid option references', () => {
  assert.ok(initialPricing.plans.some(plan => plan.status === 'active' && plan.price === 0));
  const optionIds = new Set(initialPricing.options.map(option => option.id));
  for (const plan of initialPricing.plans) {
    for (const option of plan.options) assert.ok(optionIds.has(option));
  }
});
