// 5,000 customers try to buy one product that has 100 units.
import { findStockErrors } from '../db/audit.js';
import { pool } from '../src/lib/db.js';
import { addProducts, countSales, sendOrders } from './common.js';

const BUYERS = Number(process.env.BUYERS ?? 5000);
const STOCK = Number(process.env.STOCK ?? 100);
const CONNECTIONS = Number(process.env.CONNECTIONS ?? 500);

const ids = await addProducts(1, STOCK);
const result = await sendOrders(
  { amount: BUYERS, connections: CONNECTIONS },
  () => [{ productId: ids[0], quantity: 1 }],
);
const sales = await countSales(ids);
const stockErrors = await findStockErrors();

console.table({
  buyers: BUYERS,
  'at the same time': CONNECTIONS,
  stock: STOCK,
  'units sold': sales.units,
  oversold: Math.max(0, sales.units - STOCK),
  'created (201)': result.statusCodeStats['201']?.count ?? 0,
  'sold out (409)': result.statusCodeStats['409']?.count ?? 0,
  'other responses': BUYERS - (result.statusCodeStats['201']?.count ?? 0) - (result.statusCodeStats['409']?.count ?? 0),
  'errors and timeouts': result.errors,
  'seconds': result.duration,
  'median ms': result.latency.p50,
  'p99 ms': result.latency.p99,
  'products whose stock does not add up': stockErrors.length,
});
if (sales.units !== STOCK || stockErrors.length || result.errors) process.exitCode = 1;
await pool.end();
