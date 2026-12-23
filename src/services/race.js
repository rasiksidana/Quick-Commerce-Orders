// Powers the "Last item race" page: many made-up customers run the real
// placeOrder() at the same moment for a product with very little stock.
import { randomUUID } from 'node:crypto';
import { pool, withTransaction } from '../lib/db.js';
import { placeOrder } from './orders.js';

export async function runRace({ buyers, stock }) {
  const productId = await withTransaction(async (tx) => {
    const { rows } = await tx.query(
      `INSERT INTO products (name, unit, category, price_paise, is_demo)
       VALUES ('Race item', '1 unit', 'Demo', 100, true) RETURNING id`,
    );
    await tx.query(
      'INSERT INTO inventory (store_id, product_id, stocked, available) VALUES (1, $1, $2, $2)',
      [rows[0].id, stock],
    );
    return rows[0].id;
  });

  try {
    const started = performance.now();
    const results = await Promise.all(Array.from({ length: buyers }, async () => {
      try {
        await placeOrder({
          userId: randomUUID(), storeId: 1, idempotencyKey: randomUUID(),
          items: [{ productId, quantity: 1 }],
        });
        return true;
      } catch (error) {
        if (error.code === 'OUT_OF_STOCK') return false;
        throw error;
      }
    }));
    const milliseconds = Math.round(performance.now() - started);
    const { rows } = await pool.query(
      `SELECT available, (SELECT count(*)::int FROM order_items WHERE product_id = $1) AS sold
       FROM inventory WHERE product_id = $1`,
      [productId],
    );
    return { results, milliseconds, sold: rows[0].sold, left: rows[0].available };
  } finally {
    await withTransaction(async (tx) => {
      await tx.query(
        'DELETE FROM orders WHERE id IN (SELECT order_id FROM order_items WHERE product_id = $1)',
        [productId],
      );
      await tx.query('DELETE FROM inventory WHERE product_id = $1', [productId]);
      await tx.query('DELETE FROM products WHERE id = $1', [productId]);
    });
  }
}
