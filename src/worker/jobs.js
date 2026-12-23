// Background jobs. FOR UPDATE SKIP LOCKED lets several workers run together:
// each takes rows that no other worker holds, instead of waiting in line.
import { ORDER_CHANGED } from '../api/tracking.js';
import { withTransaction } from '../lib/db.js';
import { moveOrder } from '../services/order-status.js';
import { releaseStock } from '../services/stock.js';

/** Puts stock back when a customer didn't pay in time. One order per transaction. */
export async function expireOneOrder() {
  return withTransaction(async (tx) => {
    const { rows } = await tx.query(
      `SELECT * FROM orders WHERE status = 'PENDING_PAYMENT' AND expires_at <= now()
       ORDER BY expires_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
    );
    if (!rows[0]) return 0;
    await moveOrder(tx, rows[0], 'EXPIRED');
    await releaseStock(tx, rows[0]);
    return 1;
  });
}

/**
 * Announces new order events. If the worker stops after publishing and before
 * saving, the same event is announced again. That is harmless, because the
 * message only means "look at this order".
 */
export async function publishEvents(redis) {
  return withTransaction(async (tx) => {
    const { rows } = await tx.query(
      `SELECT id, order_id FROM order_events WHERE published_at IS NULL
       ORDER BY id LIMIT 200 FOR UPDATE SKIP LOCKED`,
    );
    if (!rows.length) return 0;
    const orderIds = [...new Set(rows.map((row) => row.order_id))];
    await Promise.all(orderIds.map((id) => redis.publish(ORDER_CHANGED, id)));
    await tx.query('UPDATE order_events SET published_at = now() WHERE id = ANY($1)', [rows.map((r) => r.id)]);
    return rows.length;
  });
}

const NEXT_STAGE = { CONFIRMED: 'PACKING', PACKING: 'OUT_FOR_DELIVERY', OUT_FOR_DELIVERY: 'DELIVERED' };

/** Stands in for the store and the rider, moving each order along after a few seconds. */
export async function moveOneDelivery(stepSeconds) {
  return withTransaction(async (tx) => {
    const { rows } = await tx.query(
      `SELECT * FROM orders WHERE status IN ('CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY')
         AND updated_at <= now() - make_interval(secs => $1)
       ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
      [stepSeconds],
    );
    if (!rows[0]) return 0;
    await moveOrder(tx, rows[0], NEXT_STAGE[rows[0].status]);
    return 1;
  });
}
