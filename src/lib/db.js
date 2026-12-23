import pg from 'pg';
import { config } from './config.js';

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: config.databasePoolSize,
});

// An idle connection can drop, for example when PostgreSQL restarts. The pool
// replaces it, so log it and keep the process running.
pool.on('error', (error) => console.error('Idle database connection lost:', error.message));

/** Runs fn inside one transaction: everything in it is saved, or nothing is. */
export async function withTransaction(fn) {
  const client = await pool.connect();
  let broken;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch((rollbackError) => { broken = rollbackError; });
    throw error;
  } finally {
    client.release(broken);
  }
}
