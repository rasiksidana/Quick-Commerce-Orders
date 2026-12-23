import { randomUUID } from 'node:crypto';
import autocannon from 'autocannon';
import { createSessionCookie } from '../src/api/session.js';
import { config } from '../src/lib/config.js';
import { pool, withTransaction } from '../src/lib/db.js';

/** Adds hidden products, so a load test never touches the shop's own stock. */
export async function addProducts(count, stock) {
  return withTransaction(async (tx) => {
    const { rows } = await tx.query(
      `INSERT INTO products (name, unit, category, price_paise, is_demo)
       SELECT 'Load test ' || n, '1 unit', 'Demo', 1000 + n, true FROM generate_series(1, $1) n
       RETURNING id`,
      [count],
    );
    const ids = rows.map((row) => row.id);
    await tx.query(
      'INSERT INTO inventory (store_id, product_id, stocked, available) SELECT 1, unnest($1::int[]), $2, $2',
      [ids, stock],
    );
    return ids;
  });
}

/** Sends POST /api/orders, each from a new customer with a new idempotency key. */
export function sendOrders(options, pickItems) {
  return autocannon({
    url: config.publicApiUrl,
    timeout: 30,
    ...options,
    requests: [{
      method: 'POST',
      path: '/api/orders',
      setupRequest: (request) => ({
        ...request,
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': randomUUID(),
          cookie: createSessionCookie(),
        },
        body: JSON.stringify({ storeId: 1, items: pickItems() }),
      }),
    }],
  });
}

/** Counts from the database, not from the responses. */
export async function countSales(productIds) {
  const { rows } = await pool.query(
    `SELECT count(DISTINCT order_id)::int AS orders, COALESCE(sum(quantity), 0)::int AS units
     FROM order_items WHERE product_id = ANY($1)`,
    [productIds],
  );
  return rows[0];
}
