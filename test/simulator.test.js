import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusAt } from '../src/services/orders.js';
import { config } from '../src/config.js';

test('the simulator moves an order through every status in order', () => {
  config.simTimeScale = 1;
  const placed = Date.parse('2026-12-26T12:00:00Z');
  const order = { placed_at: new Date(placed).toISOString(), prep_minutes: 15, eta_minutes: 30 };
  const at = (m) => statusAt(order, placed + m * 60_000).status;
  assert.equal(at(0), 'PLACED');
  assert.equal(at(1), 'ACCEPTED');
  assert.equal(at(2), 'PREPARING');
  assert.equal(at(17), 'OUT_FOR_DELIVERY');
  assert.equal(at(32), 'DELIVERED');
  assert.equal(statusAt({ ...order, cancelled_at: new Date().toISOString() }).status, 'CANCELLED');
});
