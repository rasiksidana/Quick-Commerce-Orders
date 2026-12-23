import { pool } from '../lib/db.js';

const CACHE_SECONDS = 2;

/**
 * Products and stock for one store. The stock shown may be up to two seconds
 * old, which is fine for browsing because checkout always checks the database.
 */
export async function getCatalogue(redis, storeId) {
  const key = `catalogue:${storeId}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached);

  const { rows } = await pool.query(
    `SELECT p.id, p.name, p.unit, p.category, p.price_paise AS "pricePaise", i.available
     FROM inventory i JOIN products p ON p.id = i.product_id
     WHERE i.store_id = $1 AND NOT p.is_demo ORDER BY p.id`,
    [storeId],
  );
  await redis.set(key, JSON.stringify(rows), 'EX', CACHE_SECONDS).catch(() => {});
  return rows;
}

export async function getStores() {
  const { rows } = await pool.query('SELECT id, name FROM stores ORDER BY id');
  return rows;
}
