// Creates the tables and adds made-up stores and products. Safe to run twice.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { pool, withTransaction } from '../src/lib/db.js';

const STORES = [[1, 'Model Town'], [2, 'Leela Bhawan']];

// name, unit, category, price in paise, stock per store
const PRODUCTS = [
  ['Bananas', '6 pieces', 'Fruit and veg', 4500, 80],
  ['Tomatoes', '500 g', 'Fruit and veg', 2800, 90],
  ['Coriander', '100 g', 'Fruit and veg', 1500, 60],
  ['Lemons', '4 pieces', 'Fruit and veg', 2400, 3],
  ['Toned milk', '500 ml', 'Dairy and bread', 2900, 120],
  ['Paneer', '200 g', 'Dairy and bread', 9500, 40],
  ['Curd', '400 g', 'Dairy and bread', 3800, 0],
  ['Brown bread', '400 g', 'Dairy and bread', 5500, 35],
  ['Salted chips', '52 g', 'Snacks and drinks', 2000, 150],
  ['Masala peanuts', '150 g', 'Snacks and drinks', 6000, 70],
  ['Cola', '750 ml', 'Snacks and drinks', 4500, 100],
  ['Tender coconut water', '200 ml', 'Snacks and drinks', 5000, 2],
  ['Instant noodles', '4 pack', 'Pantry', 6000, 110],
  ['Basmati rice', '1 kg', 'Pantry', 14500, 45],
  ['Toor dal', '500 g', 'Pantry', 9000, 50],
  ['Filter coffee', '200 g', 'Pantry', 17500, 25],
];

export async function setup() {
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await withTransaction(async (tx) => {
    // Stops two processes that start together from both creating the tables.
    await tx.query('SELECT pg_advisory_xact_lock(724001)');
    await tx.query(schema);
    const { rows } = await tx.query('SELECT count(*)::int AS n FROM products WHERE NOT is_demo');
    if (rows[0].n > 0) return;

    for (const store of STORES) {
      await tx.query('INSERT INTO stores (id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING', store);
    }
    for (const [name, unit, category, price, stock] of PRODUCTS) {
      const product = await tx.query(
        `INSERT INTO products (name, unit, category, price_paise)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [name, unit, category, price],
      );
      await tx.query(
        `INSERT INTO inventory (store_id, product_id, stocked, available)
         SELECT id, $1, $2, $2 FROM stores`,
        [product.rows[0].id, stock],
      );
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await setup();
  console.log('Database is ready.');
  await pool.end();
}
