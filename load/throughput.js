// How many orders per second can be placed, with 1 to 3 products in each order?
import { findStockErrors } from '../db/audit.js';
import { pool } from '../src/lib/db.js';
import { addProducts, countSales, sendOrders } from './common.js';

const SECONDS = Number(process.env.SECONDS ?? 15);
const CONNECTIONS = Number(process.env.CONNECTIONS ?? 50);
const PRODUCTS = Number(process.env.PRODUCTS ?? 500);

const ids = await addProducts(PRODUCTS, 1_000_000);
const pickItems = () => {
  const picked = new Set();
  const size = 1 + Math.floor(Math.random() * 3);
  while (picked.size < size) picked.add(ids[Math.floor(Math.random() * ids.length)]);
  return [...picked].map((productId) => ({ productId, quantity: 1 }));
};

await sendOrders({ duration: 3, connections: CONNECTIONS }, pickItems); // warm-up, not counted
const before = await countSales(ids);
const result = await sendOrders({ duration: SECONDS, connections: CONNECTIONS }, pickItems);
const sales = await countSales(ids);
const orders = sales.orders - before.orders;
const stockErrors = await findStockErrors();

console.table({
  seconds: result.duration,
  'at the same time': CONNECTIONS,
  'orders saved': orders,
  'orders per second': Math.round(orders / result.duration),
  'median ms': result.latency.p50,
  'p99 ms': result.latency.p99,
  'failed responses': result.non2xx,
  'errors and timeouts': result.errors,
  'products whose stock does not add up': stockErrors.length,
});
if (result.non2xx || result.errors || stockErrors.length) process.exitCode = 1;
await pool.end();
