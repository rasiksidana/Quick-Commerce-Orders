import './env.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { findStockErrors } from '../db/audit.js';
import { startApi } from '../src/api/server.js';
import { startGateway } from '../src/gateway/server.js';
import { pool } from '../src/lib/db.js';
import { connectRedis } from '../src/lib/redis.js';
import { sendDueRefunds } from '../src/services/payments.js';
import { expireOneOrder, moveOneDelivery, publishEvents } from '../src/worker/jobs.js';
import {
  API, MILK, customer, paymentStatuses, resetDatabase, sendWebhook, statusOf, stockOf, waitFor,
} from './helpers.js';

const TWO_MILK = [{ productId: MILK, quantity: 2 }];
let api;
let gateway;
let redis;

before(async () => {
  gateway = await startGateway(4199, { lateMs: 300 });
  await resetDatabase();
  api = await startApi(4099);
  redis = connectRedis();
  await waitFor(() => redis.status === 'ready', 'Redis');
});
beforeEach(() => resetDatabase());
after(async () => {
  await api.close();
  await gateway.close();
  redis.disconnect();
  await pool.end();
});

/** Places an order and saves a payment without using the gateway. */
async function orderWithPayment(buyer) {
  const { body: order } = await buyer.order(TWO_MILK);
  const { rows } = await pool.query(
    `INSERT INTO payments (order_id, amount_paise, status, scenario)
     VALUES ($1, $2, 'PENDING', 'success') RETURNING id`,
    [order.id, order.totalPaise],
  );
  return { orderId: order.id, paymentId: rows[0].id };
}

test('order, pay, deliver', async () => {
  const buyer = customer();
  const placed = await buyer.order(TWO_MILK);
  assert.equal(placed.status, 201);
  assert.equal(placed.body.totalPaise, 6000);

  const paid = await buyer.post(`/api/orders/${placed.body.id}/payments`, { scenario: 'success' });
  assert.equal(paid.status, 202);
  await waitFor(async () => await statusOf(placed.body.id) === 'CONFIRMED', 'the payment');

  for (const status of ['PACKING', 'OUT_FOR_DELIVERY', 'DELIVERED']) {
    assert.equal(await moveOneDelivery(0), 1);
    assert.equal(await statusOf(placed.body.id), status);
  }
  assert.equal(await moveOneDelivery(0), 0);
  assert.equal(await stockOf(MILK), 8);
});

test('a failed payment can be tried again without losing the items', async () => {
  const buyer = customer();
  const { body: order } = await buyer.order(TWO_MILK);
  await buyer.post(`/api/orders/${order.id}/payments`, { scenario: 'failure' });
  await waitFor(async () => (await paymentStatuses(order.id))[0] === 'FAILED', 'the failure');
  assert.equal(await statusOf(order.id), 'PENDING_PAYMENT');
  assert.equal(await stockOf(MILK), 8);

  await buyer.post(`/api/orders/${order.id}/payments`, { scenario: 'success' });
  await waitFor(async () => await statusOf(order.id) === 'CONFIRMED', 'the second payment');
  assert.deepEqual(await paymentStatuses(order.id), ['FAILED', 'CAPTURED']);
});

test('tapping Pay many times charges once', async () => {
  const buyer = customer();
  const { body: order } = await buyer.order(TWO_MILK);
  const before = gateway.charges.size;
  const taps = await Promise.all(Array.from({ length: 10 }, () => buyer.post(`/api/orders/${order.id}/payments`, {})));
  assert.equal(new Set(taps.map((t) => t.body.paymentId)).size, 1);
  assert.equal(gateway.charges.size, before + 1);
  await waitFor(async () => await statusOf(order.id) === 'CONFIRMED', 'the payment');
});

test('the same webhook sent 10 times at once confirms the order once', async () => {
  const { orderId, paymentId } = await orderWithPayment(customer());
  const responses = await Promise.all(
    Array.from({ length: 10 }, () => sendWebhook({ paymentId, type: 'payment.captured' })),
  );
  assert.ok(responses.every((r) => r.status === 204));
  const { rows } = await pool.query(
    "SELECT count(*)::int AS n FROM order_events WHERE order_id = $1 AND type = 'CONFIRMED'", [orderId],
  );
  assert.equal(rows[0].n, 1);
});

test('money that arrives after the order expired is refunded', async () => {
  const buyer = customer();
  const { body: order } = await buyer.order(TWO_MILK);
  await buyer.post(`/api/orders/${order.id}/payments`, { scenario: 'late' });
  await pool.query("UPDATE orders SET expires_at = now() - interval '1 second'");
  assert.equal(await expireOneOrder(), 1);
  await waitFor(async () => (await paymentStatuses(order.id))[0] === 'REFUND_DUE', 'the late payment');
  await Promise.all([sendDueRefunds(), sendDueRefunds()]);

  assert.deepEqual(await paymentStatuses(order.id), ['REFUNDED']);
  assert.equal(await statusOf(order.id), 'EXPIRED');
  assert.equal(await stockOf(MILK), 10);
  const { body } = await buyer.get(`/api/orders/${order.id}`);
  assert.equal(body.paymentStatus, 'REFUNDED');
});

test('paying and expiring at the same moment never does both', async () => {
  for (let i = 0; i < 25; i += 1) {
    const { orderId, paymentId } = await orderWithPayment(customer());
    await pool.query("UPDATE orders SET expires_at = now() - interval '1 second' WHERE id = $1", [orderId]);
    await Promise.all([sendWebhook({ paymentId, type: 'payment.captured' }), expireOneOrder()]);
    const result = [await statusOf(orderId), ...await paymentStatuses(orderId)].join(' ');
    assert.ok(['CONFIRMED CAPTURED', 'EXPIRED REFUND_DUE'].includes(result), result);
    assert.deepEqual(await findStockErrors(), []);
    await resetDatabase();
  }
});

test('cancelling a paid order returns the stock and the money', async () => {
  const buyer = customer();
  const { orderId, paymentId } = await orderWithPayment(buyer);
  await sendWebhook({ paymentId, type: 'payment.captured' });
  assert.equal((await buyer.post(`/api/orders/${orderId}/cancel`)).body.status, 'CANCELLED');
  assert.equal(await stockOf(MILK), 10);
  assert.deepEqual(await paymentStatuses(orderId), ['REFUND_DUE']);
});

test('an order being packed cannot be cancelled', async () => {
  const buyer = customer();
  const { orderId, paymentId } = await orderWithPayment(buyer);
  await sendWebhook({ paymentId, type: 'payment.captured' });
  await moveOneDelivery(0);
  assert.equal((await buyer.post(`/api/orders/${orderId}/cancel`)).status, 409);
});

test('forged and old webhooks are refused', async () => {
  const { orderId, paymentId } = await orderWithPayment(customer());
  const event = { paymentId, type: 'payment.captured' };
  assert.equal((await sendWebhook(event, { signature: 'f'.repeat(64) })).status, 401);
  assert.equal((await sendWebhook(event, { sentAt: Date.now() - 600_000 })).status, 401);
  assert.equal(await statusOf(orderId), 'PENDING_PAYMENT');
});

test("customers cannot see, pay for or cancel each other's orders", async () => {
  const { body: order } = await customer().order(TWO_MILK);
  const stranger = customer();
  assert.equal((await stranger.get(`/api/orders/${order.id}`)).status, 404);
  assert.equal((await stranger.get(`/api/orders/${order.id}/events`)).status, 404);
  assert.equal((await stranger.post(`/api/orders/${order.id}/payments`, {})).status, 404);
  assert.equal((await stranger.post(`/api/orders/${order.id}/cancel`)).status, 404);
});

test('bad requests get a clear 400', async () => {
  const buyer = customer();
  assert.equal((await buyer.order([{ productId: MILK, quantity: 0 }])).status, 400);
  assert.equal((await buyer.order([...TWO_MILK, ...TWO_MILK])).status, 400);
  assert.equal((await buyer.order([])).status, 400);
  assert.equal((await buyer.post('/api/orders', { storeId: 1, items: TWO_MILK })).body.error.code, 'KEY_REQUIRED');
  assert.equal((await buyer.get('/api/orders/not-an-id')).status, 400);
  assert.equal((await buyer.order([{ productId: 999, quantity: 1 }])).status, 404);
});

test('tracking sends live events, and only the missed ones after a reconnect', async () => {
  const buyer = customer();
  const { orderId, paymentId } = await orderWithPayment(buyer);
  const url = `${API}/api/orders/${orderId}/events`;

  const first = await listen(url, { cookie: buyer.cookie });
  await waitFor(() => first.events.length === 1, 'the first event');
  await sendWebhook({ paymentId, type: 'payment.captured' });
  await publishEvents(redis);
  await waitFor(() => first.events.length === 2, 'the live event', 2000);
  assert.deepEqual(first.events.map((e) => e.type), ['PENDING_PAYMENT', 'CONFIRMED']);
  first.stop();

  await moveOneDelivery(0); // happens while the customer is offline
  const second = await listen(url, { cookie: buyer.cookie, 'Last-Event-ID': first.events[1].id });
  await waitFor(() => second.events.length > 0, 'the missed event');
  assert.deepEqual(second.events.map((e) => e.type), ['PACKING']);
  second.stop();
});

test('the race page reports exactly as many winners as there was stock', async () => {
  const { body } = await customer().post('/api/demo/race', { buyers: 200, stock: 5 });
  assert.equal(body.results.filter(Boolean).length, 5);
  assert.equal(body.sold, 5);
  assert.equal(body.left, 0);
});

async function listen(url, headers) {
  const controller = new AbortController();
  const response = await fetch(url, { headers, signal: controller.signal });
  const events = [];
  (async () => {
    let text = '';
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      text += chunk;
      const blocks = text.split('\n\n');
      text = blocks.pop();
      for (const block of blocks) {
        const match = block.match(/^id: (\d+)\ndata: (.*)$/);
        if (match) events.push({ id: match[1], ...JSON.parse(match[2]) });
      }
    }
  })().catch(() => {}); // stop() ends the stream on purpose
  return { events, stop: () => controller.abort() };
}
