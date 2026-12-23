import './env.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, beforeEach, test } from 'node:test';
import { findStockErrors } from '../db/audit.js';
import { pool } from '../src/lib/db.js';
import { cancelOrder, placeOrder } from '../src/services/orders.js';
import { expireOneOrder } from '../src/worker/jobs.js';
import { BREAD, MILK, resetDatabase, statusOf, stockOf } from './helpers.js';

const order = (items, extra = {}) => placeOrder({
  userId: randomUUID(), storeId: 1, idempotencyKey: randomUUID(), items, ...extra,
});
const one = (productId) => ({ productId, quantity: 1 });
const succeeded = (results) => results.filter((r) => r.status === 'fulfilled');

beforeEach(() => resetDatabase());
after(() => pool.end());

test('500 buyers for the last item: exactly one gets it', async () => {
  await resetDatabase({ milk: 1 });
  const results = await Promise.allSettled(Array.from({ length: 500 }, () => order([one(MILK)])));
  assert.equal(succeeded(results).length, 1);
  for (const r of results) if (r.status === 'rejected') assert.equal(r.reason.code, 'OUT_OF_STOCK');
  assert.equal(await stockOf(MILK), 0);
  assert.deepEqual(await findStockErrors(), []);
});

test('mixed quantities never take more than the stock', async () => {
  await resetDatabase({ milk: 50 });
  await Promise.allSettled(Array.from({ length: 200 }, (_, i) => order([{ productId: MILK, quantity: 1 + (i % 4) }])));
  const { rows } = await pool.query('SELECT sum(quantity)::int AS sold FROM order_items');
  assert.equal(rows[0].sold + await stockOf(MILK), 50);
  assert.deepEqual(await findStockErrors(), []);
});

test('if one item is sold out, the rest of the order takes no stock', async () => {
  await resetDatabase({ milk: 5, bread: 0 });
  await assert.rejects(order([one(MILK), one(BREAD)]), { code: 'OUT_OF_STOCK', details: { productId: BREAD } });
  assert.equal(await stockOf(MILK), 5);
});

test('orders listing the same items in opposite order do not deadlock', async () => {
  await resetDatabase({ milk: 1000, bread: 1000 });
  const results = await Promise.allSettled(Array.from({ length: 200 }, (_, i) => order(
    i % 2 ? [one(MILK), one(BREAD)] : [one(BREAD), one(MILK)],
  )));
  assert.equal(succeeded(results).length, 200);
});

test('the same request sent 20 times at once makes one order', async () => {
  const same = { userId: randomUUID(), idempotencyKey: 'double-tap' };
  const results = await Promise.all(Array.from({ length: 20 }, () => order([one(MILK)], same)));
  assert.equal(new Set(results.map((r) => r.orderId)).size, 1);
  assert.equal(results.filter((r) => r.created).length, 1);
  assert.equal(await stockOf(MILK), 9);
});

test('a repeated request still returns its order after the item sells out', async () => {
  await resetDatabase({ milk: 1 });
  const same = { userId: randomUUID(), idempotencyKey: 'lost-response' };
  const first = await order([one(MILK)], same);
  assert.deepEqual(await order([one(MILK)], same), { orderId: first.orderId, created: false });
});

test('reusing a key for a different order is refused', async () => {
  const same = { userId: randomUUID(), idempotencyKey: 'reused-key' };
  await order([one(MILK)], same);
  await assert.rejects(order([one(BREAD)], same), { code: 'KEY_REUSED' });
});

test('an unpaid order expires once and its stock comes back', async () => {
  const { orderId } = await order([{ productId: MILK, quantity: 4 }]);
  assert.equal(await expireOneOrder(), 0); // still has time to pay
  await pool.query("UPDATE orders SET expires_at = now() - interval '1 second'");
  const runs = await Promise.all(Array.from({ length: 5 }, () => expireOneOrder()));
  assert.equal(runs.reduce((a, b) => a + b), 1);
  assert.equal(await statusOf(orderId), 'EXPIRED');
  assert.equal(await stockOf(MILK), 10);
});

test('cancelling many times at once returns the stock once', async () => {
  const userId = randomUUID();
  const { orderId } = await order([{ productId: MILK, quantity: 3 }], { userId });
  await Promise.all(Array.from({ length: 10 }, () => cancelOrder(userId, orderId)));
  assert.equal(await stockOf(MILK), 10);
  assert.deepEqual(await findStockErrors(), []);
});
