import { ApiError } from '../lib/errors.js';

// Everyone takes stock in the same order. Without this, one order holding milk
// and waiting for bread could meet another holding bread and waiting for milk,
// and both would be stuck (a deadlock).
const byProduct = (a, b) => a.productId - b.productId;

/**
 * Takes stock for an order. The check and the change are a single UPDATE, so
 * two customers can't both see "1 left" and both take it: PostgreSQL makes the
 * second one wait for the first, then checks `available` again.
 */
export async function reserveStock(tx, storeId, items) {
  for (const { productId, quantity } of [...items].sort(byProduct)) {
    const result = await tx.query(
      `UPDATE inventory SET available = available - $3
       WHERE store_id = $1 AND product_id = $2 AND available >= $3`,
      [storeId, productId, quantity],
    );
    if (result.rowCount === 0) throw outOfStock(productId);
  }
}

/** Puts an order's stock back. The caller must hold the lock on the order. */
export async function releaseStock(tx, order) {
  const { rows } = await tx.query(
    `SELECT product_id AS "productId", quantity FROM order_items
     WHERE order_id = $1 ORDER BY product_id`,
    [order.id],
  );
  for (const { productId, quantity } of rows) {
    await tx.query(
      `UPDATE inventory SET available = available + $3
       WHERE store_id = $1 AND product_id = $2`,
      [order.store_id, productId, quantity],
    );
  }
}

export function outOfStock(productId) {
  return new ApiError(409, 'OUT_OF_STOCK', 'Not enough stock left for this item.', { productId });
}
