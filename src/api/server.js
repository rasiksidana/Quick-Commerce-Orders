import cluster from 'node:cluster';
import { pathToFileURL } from 'node:url';
import { setup } from '../../db/setup.js';
import { config } from '../lib/config.js';
import { pool } from '../lib/db.js';
import { connectRedis } from '../lib/redis.js';
import { createApp } from './app.js';
import { Tracking } from './tracking.js';

export async function startApi(port = config.port) {
  const redis = connectRedis();
  const subscriber = connectRedis({ autoResubscribe: false });
  const tracking = new Tracking(subscriber);
  const server = createApp({ redis, tracking }).listen(port);
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
  return {
    port: server.address().port,
    async close() {
      const closed = new Promise((resolve) => server.close(resolve));
      tracking.close();
      server.closeIdleConnections();
      await closed;
      redis.disconnect();
      subscriber.disconnect();
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (cluster.isPrimary && config.apiProcesses > 1) {
    // Node runs JavaScript on one thread, so use one process per CPU core.
    for (let i = 0; i < config.apiProcesses; i += 1) cluster.fork();
    cluster.on('exit', (_worker, code) => { if (code) cluster.fork(); });
  } else {
    await setup();
    const api = await startApi();
    console.log(`API is listening on port ${api.port}`);
    // Finish the requests already in progress before stopping.
    const stop = async () => { await api.close(); await pool.end(); process.exit(0); };
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  }
}
