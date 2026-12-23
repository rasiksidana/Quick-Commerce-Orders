import { randomUUID } from 'node:crypto';
import { setup } from '../db/setup.js';
import { createSessionCookie } from '../src/api/session.js';
import { config } from '../src/lib/config.js';
import { pool } from '../src/lib/db.js';
import { sign } from '../src/lib/signing.js';

export const API = 'http://localhost:4099';

/** Starts each test with empty orders, one store and two products. */
export async function resetDatabase({ milk = 10, bread = 10 } = {}) {
  await setup();
  await pool.query('TRUNCATE stores, products, inventory, orders, order_items, payments, order_events RESTART IDENTITY');
  await pool.query("INSERT INTO stores VALUES (1, 'Test store')");
  await pool.query(`INSERT INTO products (name, unit, category, price_paise)
                    VALUES ('Milk', '500 ml', 'Dairy', 3000), ('Bread', '400 g', 'Dairy', 5000)`);
  await pool.query('INSERT INTO inventory VALUES (1, 1, $1, $1), (1, 2, $2, $2)', [milk, bread]);
}

export const MILK = 1;
export const BREAD = 2;

export async function stockOf(productId) {
  const { rows } = await pool.query('SELECT available FROM inventory WHERE product_id = $1', [productId]);
  return rows[0].available;
}

export async function statusOf(orderId) {
  const { rows } = await pool.query('SELECT status FROM orders WHERE id = $1', [orderId]);
  return rows[0].status;
}

export async function paymentStatuses(orderId) {
  const { rows } = await pool.query('SELECT status FROM payments WHERE order_id = $1 ORDER BY created_at', [orderId]);
  return rows.map((row) => row.status);
}

/** A customer who talks to the API over HTTP. */
export function customer() {
  const cookie = createSessionCookie();
  async function call(method, path, body, headers = {}) {
    const response = await fetch(API + path, {
      method,
      headers: { cookie, 'Content-Type': 'application/json', ...headers },
      body: body && JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }
  return {
    cookie,
    get: (path) => call('GET', path),
    post: call.bind(null, 'POST'),
    order: (items, key = randomUUID()) => call(
      'POST', '/api/orders', { storeId: 1, items }, { 'Idempotency-Key': key },
    ),
  };
}

export function sendWebhook(event, { signature, sentAt = Date.now() } = {}) {
  const body = JSON.stringify({ sentAt, ...event });
  return fetch(`${API}/api/webhooks/payments`, {
    method: 'POST',
    headers: { 'X-Signature': signature ?? sign(body, config.webhookSecret) },
    body,
  });
}

export async function waitFor(check, what, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${what}`);
}
