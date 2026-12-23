// Proves that no unit was sold twice or lost. For every product in every store:
//   units on the shelf at the start = units still available + units held by orders
import { pathToFileURL } from 'node:url';
import { pool } from '../src/lib/db.js';

export async function findStockErrors(db = pool) {
  const { rows } = await db.query(`
    SELECT i.store_id, i.product_id, i.stocked, i.available,
           COALESCE(held.quantity, 0)::int AS held
    FROM inventory i
    LEFT JOIN (
      SELECT o.store_id, oi.product_id, sum(oi.quantity) AS quantity
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE o.status NOT IN ('CANCELLED', 'EXPIRED')
      GROUP BY o.store_id, oi.product_id
    ) held USING (store_id, product_id)
    WHERE i.stocked <> i.available + COALESCE(held.quantity, 0)
  `);
  return rows;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const errors = await findStockErrors();
  if (errors.length) {
    console.error('Stock does not add up:');
    console.table(errors);
    process.exitCode = 1;
  } else {
    console.log('Stock adds up for every product in every store.');
  }
  await pool.end();
}
