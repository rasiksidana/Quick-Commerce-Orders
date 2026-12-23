// Compares three ways to sell from one row of stock, at the database only.
//   1. read, then write  - looks right and oversells
//   2. SELECT FOR UPDATE - correct: lock, read, then write
//   3. one UPDATE        - correct with one trip fewer; this project uses it
import { pool, withTransaction } from '../src/lib/db.js';

const BUYERS = 2000;
const TABLE = 'load_strategy_stock';

const strategies = {
  'read, then write': async (tx) => {
    const { rows } = await tx.query(`SELECT available FROM ${TABLE}`);
    if (rows[0].available < 1) return false;
    await tx.query(`UPDATE ${TABLE} SET available = $1`, [rows[0].available - 1]);
    return true;
  },
  'SELECT FOR UPDATE': async (tx) => {
    const { rows } = await tx.query(`SELECT available FROM ${TABLE} FOR UPDATE`);
    if (rows[0].available < 1) return false;
    await tx.query(`UPDATE ${TABLE} SET available = $1`, [rows[0].available - 1]);
    return true;
  },
  'one UPDATE': async (tx) => {
    const result = await tx.query(`UPDATE ${TABLE} SET available = available - 1 WHERE available >= 1`);
    return result.rowCount === 1;
  },
};

async function run(sell, stock) {
  await pool.query(`TRUNCATE ${TABLE}`);
  await pool.query(`INSERT INTO ${TABLE} VALUES ($1)`, [stock]);
  const started = performance.now();
  const results = await Promise.all(Array.from({ length: BUYERS }, () => withTransaction(sell)));
  return { sold: results.filter(Boolean).length, seconds: (performance.now() - started) / 1000 };
}

await pool.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (available INTEGER NOT NULL)`);
const table = [];
for (const [name, sell] of Object.entries(strategies)) {
  const scarce = await run(sell, 100);
  const speeds = [];
  for (let i = 0; i < 5; i += 1) speeds.push(BUYERS / (await run(sell, BUYERS)).seconds);
  table.push({
    strategy: name,
    'stock': 100,
    'sold': scarce.sold,
    'oversold': Math.max(0, scarce.sold - 100),
    'sales/s when all succeed (median of 5)': Math.round(speeds.sort((a, b) => a - b)[2]),
  });
}
await pool.query(`DROP TABLE ${TABLE}`);
console.log(`${BUYERS} buyers, ${pool.options.max} database connections, one product`);
console.table(table);
await pool.end();
