// Redis does two jobs: a short-lived catalogue cache, and telling API processes
// that an order changed. Both have a fallback, so Redis being down never stops
// someone from ordering.
import { Redis } from 'ioredis';
import { config } from './config.js';

export function connectRedis(options = {}) {
  const client = new Redis(config.redisUrl, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false, // fail straight away instead of making customers wait
    retryStrategy: (attempt) => Math.min(attempt * 200, 2000),
    ...options,
  });
  let down = false;
  client.on('error', (error) => {
    if (!down) console.error('Redis is unavailable:', error.message || error.code);
    down = true;
  });
  client.on('ready', () => { down = false; });
  return client;
}
