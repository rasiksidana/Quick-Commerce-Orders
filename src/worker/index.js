import { config } from '../lib/config.js';
import { pool } from '../lib/db.js';
import { connectRedis } from '../lib/redis.js';
import { sendDueRefunds } from '../services/payments.js';
import { expireOneOrder, moveOneDelivery, publishEvents } from './jobs.js';

const redis = connectRedis();
const stopping = new AbortController();

/** Repeats a job, and rests only when there is nothing left to do. */
async function run(name, job, restMs) {
  while (!stopping.signal.aborted) {
    let done = 0;
    let rest = restMs;
    try {
      done = await job();
    } catch (error) {
      console.error(`${name} failed and will be tried again:`, error.message);
      rest = Math.max(restMs, 1000);
    }
    if (!done) await new Promise((resolve) => setTimeout(resolve, rest));
  }
}

for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => stopping.abort());
console.log('Worker is running.');

await Promise.all([
  run('Expiring orders', expireOneOrder, 1000),
  run('Publishing events', () => publishEvents(redis), 200),
  run('Refunds', async () => { await sendDueRefunds(); return 0; }, 1000),
  run('Deliveries', () => moveOneDelivery(config.deliveryStepSeconds), 1000),
]);
redis.disconnect();
await pool.end();
