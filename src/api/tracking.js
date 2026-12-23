// Live order tracking with Server-Sent Events (SSE): one long HTTP response
// that the server keeps adding to.
//
// A customer may be connected to one API process while the order changes in
// another. The worker publishes the order id on Redis, every process hears it,
// and the one holding the connection reads the new events from PostgreSQL.
import { pool } from '../lib/db.js';

export const ORDER_CHANGED = 'order-changed';
const CATCH_UP_MS = 10_000;

export class Tracking {
  #viewers = new Map(); // order id -> Set of viewers

  constructor(subscriber) {
    subscriber.on('message', (_channel, orderId) => {
      for (const viewer of this.#viewers.get(orderId) ?? []) this.#sendNew(viewer);
    });
    const subscribe = () => subscriber.subscribe(ORDER_CHANGED).catch(() => {});
    if (subscriber.status === 'ready') subscribe();
    subscriber.on('ready', subscribe);
    // Redis pub/sub can miss messages. Checking now and then means a missed one
    // only makes an update late. It also keeps idle connections open.
    this.timer = setInterval(() => {
      for (const viewers of this.#viewers.values()) {
        for (const viewer of viewers) {
          viewer.res.write(': still here\n\n');
          this.#sendNew(viewer);
        }
      }
    }, CATCH_UP_MS);
  }

  open(req, res, orderId) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    // After a dropped connection the browser sends the last id it saw, so the
    // customer gets exactly the events they missed.
    const lastId = /^\d{1,18}$/.test(req.headers['last-event-id'] ?? '') ? req.headers['last-event-id'] : '0';
    const viewer = { res, orderId, lastId, reading: false, again: false };

    if (!this.#viewers.has(orderId)) this.#viewers.set(orderId, new Set());
    this.#viewers.get(orderId).add(viewer);
    res.on('close', () => {
      const viewers = this.#viewers.get(orderId);
      viewers?.delete(viewer);
      if (viewers?.size === 0) this.#viewers.delete(orderId);
    });
    this.#sendNew(viewer);
  }

  async #sendNew(viewer) {
    // One read at a time per viewer, so an event is never sent twice.
    if (viewer.reading) { viewer.again = true; return; }
    viewer.reading = true;
    try {
      do {
        viewer.again = false;
        const { rows } = await pool.query(
          `SELECT id, type, message, created_at AS "createdAt" FROM order_events
           WHERE order_id = $1 AND id > $2 ORDER BY id`,
          [viewer.orderId, viewer.lastId],
        );
        for (const { id, ...event } of rows) {
          viewer.res.write(`id: ${id}\ndata: ${JSON.stringify(event)}\n\n`);
          viewer.lastId = id;
        }
      } while (viewer.again);
    } catch (error) {
      console.error('Tracking read failed:', error.message); // the timer tries again
    } finally {
      viewer.reading = false;
    }
  }

  close() {
    clearInterval(this.timer);
    for (const viewers of this.#viewers.values()) for (const { res } of viewers) res.end();
  }
}
