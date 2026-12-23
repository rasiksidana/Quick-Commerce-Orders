import { createHash } from 'node:crypto';
import { config } from '../lib/config.js';
import { pool, withTransaction } from '../lib/db.js';
import { ApiError } from '../lib/errors.js';
import { addEvent, canMove, lockOrder, moveOrder } from './order-status.js';
import { outOfStock, releaseStock, reserveStock } from './stock.js';

/**
 * Creates an order and holds its stock until `expires_at`.
 *
 * The idempotency key is chosen by the client. If the same request arrives
 * twice (a double tap, or a retry after a lost response), the second one gets
 * the first order back and no extra stock is taken.
 */
export async function placeOrder({ userId, storeId, items, idempotencyKey }) {
  const requestHash = hashRequest(storeId, items);

  const earlier = await findByKey(userId, idempotencyKey, requestHash);
  if (earlier) return { orderId: earlier, created: false };

  // Turns most customers away cheaply once an item has sold out. This read can
  // be out of date, so reserveStock() below still makes the real decision.
  const prices = await loadPrices(storeId, items);

  const orderId = await withTransaction(async (tx) => {
    const total = items.reduce((sum, i) => sum + prices.get(i.productId) * i.quantity, 0);
    const inserted = await tx.query(
      `INSERT INTO orders (user_id, store_id, status, total_paise,
                           idempotency_key, request_hash, expires_at)
       VALUES ($1, $2, 'PENDING_PAYMENT', $3, $4, $5, now() + make_interval(secs => $6))
       ON CONFLICT (user_id, idempotency_key) DO NOTHING
       RETURNING id`,
      [userId, storeId, total, idempotencyKey, requestHash, config.reservationSeconds],
    );
    // The same request is running twice and the other copy got here first.
    if (inserted.rowCount === 0) return null;

    const { id } = inserted.rows[0];
    await tx.query(
      `INSERT INTO order_items (order_id, product_id, quantity, price_paise)
       SELECT $1, * FROM unnest($2::int[], $3::int[], $4::int[])`,
      [
        id,
        items.map((i) => i.productId),
        items.map((i) => i.quantity),
        items.map((i) => prices.get(i.productId)),
      ],
    );
    await addEvent(tx, id, 'PENDING_PAYMENT', 'Items held for you. Waiting for payment.');

    // Last on purpose: a popular product's row stays locked until the commit,
    // so the less we do after this, the shorter the queue behind it.
    await reserveStock(tx, storeId, items);
    return id;
  });

  if (orderId) return { orderId, created: true };
  return { orderId: await findByKey(userId, idempotencyKey, requestHash), created: false };
}

function hashRequest(storeId, items) {
  const sorted = items.map((i) => [i.productId, i.quantity]).sort((a, b) => a[0] - b[0]);
  return createHash('sha256').update(JSON.stringify([storeId, sorted])).digest('hex');
}

async function findByKey(userId, idempotencyKey, requestHash) {
  const { rows } = await pool.query(
    'SELECT id, request_hash FROM orders WHERE user_id = $1 AND idempotency_key = $2',
    [userId, idempotencyKey],
  );
  if (!rows[0]) return null;
  if (rows[0].request_hash !== requestHash) {
    throw new ApiError(422, 'KEY_REUSED', 'This Idempotency-Key was used for a different order.');
  }
  return rows[0].id;
}

async function loadPrices(storeId, items) {
  const { rows } = await pool.query(
    `SELECT p.id, p.price_paise, i.available
     FROM inventory i JOIN products p ON p.id = i.product_id
     WHERE i.store_id = $1 AND i.product_id = ANY($2)`,
    [storeId, items.map((i) => i.productId)],
  );
  const found = new Map(rows.map((row) => [row.id, row]));
  for (const { productId, quantity } of items) {
    const product = found.get(productId);
    if (!product) {
      throw new ApiError(404, 'PRODUCT_NOT_FOUND', "This store doesn't sell that item.", { productId });
    }
    if (product.available < quantity) throw outOfStock(productId);
  }
  return new Map(rows.map((row) => [row.id, row.price_paise]));
}

/** Another customer's order looks the same as one that doesn't exist. */
export async function getOrder(userId, orderId) {
  const { rows } = await pool.query(
    `SELECT o.id, o.status, o.total_paise AS "totalPaise", o.store_id AS "storeId",
            s.name AS "storeName", o.expires_at AS "expiresAt", o.created_at AS "createdAt",
            (SELECT json_agg(json_build_object(
                      'productId', p.id, 'name', p.name, 'unit', p.unit,
                      'quantity', oi.quantity, 'pricePaise', oi.price_paise) ORDER BY p.id)
             FROM order_items oi JOIN products p ON p.id = oi.product_id
             WHERE oi.order_id = o.id) AS items,
            (SELECT status FROM payments WHERE order_id = o.id
             ORDER BY created_at DESC LIMIT 1) AS "paymentStatus"
     FROM orders o JOIN stores s ON s.id = o.store_id
     WHERE o.id = $1 AND o.user_id = $2`,
    [orderId, userId],
  );
  if (!rows[0]) throw orderNotFound();
  return rows[0];
}

export async function listOrders(userId) {
  const { rows } = await pool.query(
    `SELECT o.id, o.status, o.total_paise AS "totalPaise", o.created_at AS "createdAt",
            (SELECT sum(quantity)::int FROM order_items WHERE order_id = o.id) AS "itemCount"
     FROM orders o WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
    [userId],
  );
  return rows;
}

export async function cancelOrder(userId, orderId) {
  await withTransaction(async (tx) => {
    const order = await lockOrder(tx, orderId);
    if (!order || order.user_id !== userId) throw orderNotFound();
    if (order.status === 'CANCELLED') return; // a repeated tap
    if (!canMove(order.status, 'CANCELLED')) {
      throw new ApiError(409, 'CANNOT_CANCEL', 'This order can no longer be cancelled.');
    }
    await moveOrder(tx, order, 'CANCELLED');
    await releaseStock(tx, order);
    await tx.query(
      `UPDATE payments SET status = 'REFUND_DUE', updated_at = now()
       WHERE order_id = $1 AND status = 'CAPTURED'`,
      [orderId],
    );
  });
}

export function orderNotFound() {
  return new ApiError(404, 'ORDER_NOT_FOUND', 'Order not found.');
}
