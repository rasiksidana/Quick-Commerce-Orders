import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { z } from 'zod';
import { config } from '../lib/config.js';
import { pool } from '../lib/db.js';
import { ApiError } from '../lib/errors.js';
import { isValidSignature } from '../lib/signing.js';
import { getCatalogue, getStores } from '../services/catalogue.js';
import { cancelOrder, getOrder, listOrders, placeOrder } from '../services/orders.js';
import { applyPaymentResult, startPayment } from '../services/payments.js';
import { runRace } from '../services/race.js';
import { session } from './session.js';

const WEBHOOK_MAX_AGE_MS = 5 * 60 * 1000;
const WEB_DIR = fileURLToPath(new URL('../../web/dist', import.meta.url));

const Id = z.uuid();
const StoreId = z.coerce.number().int().min(1).max(32767);
const IdempotencyKey = z.string().min(8).max(100);
const NewOrder = z.object({
  storeId: z.number().int().min(1).max(32767),
  items: z.array(z.object({
    productId: z.number().int().min(1).max(2147483647),
    quantity: z.number().int().min(1).max(10),
  })).min(1).max(30),
}).refine(
  (order) => new Set(order.items.map((i) => i.productId)).size === order.items.length,
  'List each product once.',
);
const NewPayment = z.object({
  scenario: z.enum(['success', 'failure', 'late', 'duplicate']).default('success'),
});
const Webhook = z.object({
  paymentId: z.uuid(),
  type: z.enum(['payment.captured', 'payment.failed']),
  sentAt: z.number(),
});
const Race = z.object({
  buyers: z.number().int().min(1).max(500),
  stock: z.number().int().min(1).max(100),
});

export function createApp({ redis, tracking }) {
  const app = express();
  app.disable('x-powered-by');

  app.get('/health', async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ database: 'ok', redis: redis.status === 'ready' ? 'ok' : 'down' });
  });

  // The signature covers the exact bytes sent, so read the raw body here,
  // before the JSON parser below.
  app.post('/api/webhooks/payments', express.text({ type: '*/*', limit: '10kb' }), async (req, res) => {
    if (!isValidSignature(req.body ?? '', req.get('X-Signature'), config.webhookSecret)) {
      throw new ApiError(401, 'BAD_SIGNATURE', 'The webhook signature is not valid.');
    }
    const event = Webhook.parse(JSON.parse(req.body));
    if (Math.abs(Date.now() - event.sentAt) > WEBHOOK_MAX_AGE_MS) {
      throw new ApiError(401, 'TOO_OLD', 'The webhook is too old.');
    }
    await applyPaymentResult(event);
    res.status(204).end();
  });

  app.use('/api', express.json({ limit: '20kb' }), session);

  app.get('/api/stores', async (_req, res) => {
    res.json(await getStores());
  });

  app.get('/api/stores/:storeId/products', async (req, res) => {
    res.json(await getCatalogue(redis, StoreId.parse(req.params.storeId)));
  });

  app.post('/api/orders', async (req, res) => {
    const key = IdempotencyKey.safeParse(req.get('Idempotency-Key'));
    if (!key.success) {
      throw new ApiError(400, 'KEY_REQUIRED', 'Send an Idempotency-Key header of 8 to 100 characters.');
    }
    const body = NewOrder.parse(req.body);
    const { orderId, created } = await placeOrder({ ...body, userId: req.userId, idempotencyKey: key.data });
    res.status(created ? 201 : 200).json(await getOrder(req.userId, orderId));
  });

  app.get('/api/orders', async (req, res) => {
    res.json(await listOrders(req.userId));
  });

  app.get('/api/orders/:id', async (req, res) => {
    res.json(await getOrder(req.userId, Id.parse(req.params.id)));
  });

  app.post('/api/orders/:id/payments', async (req, res) => {
    const { scenario } = NewPayment.parse(req.body ?? {});
    res.status(202).json(await startPayment({ userId: req.userId, orderId: Id.parse(req.params.id), scenario }));
  });

  app.post('/api/orders/:id/cancel', async (req, res) => {
    const id = Id.parse(req.params.id);
    await cancelOrder(req.userId, id);
    res.json(await getOrder(req.userId, id));
  });

  app.get('/api/orders/:id/events', async (req, res) => {
    const id = Id.parse(req.params.id);
    await getOrder(req.userId, id); // checks that it is this customer's order
    tracking.open(req, res, id);
  });

  if (config.demoMode) {
    app.post('/api/demo/race', async (req, res) => {
      res.json(await runRace(Race.parse(req.body)));
    });
  }

  app.use('/api', () => {
    throw new ApiError(404, 'NOT_FOUND', 'Not found.');
  });

  if (existsSync(WEB_DIR)) app.use(express.static(WEB_DIR));

  // Express passes every error thrown above to this function.
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        error: { code: 'INVALID_REQUEST', message: error.issues[0].message, details: error.issues },
      });
    }
    if (error instanceof ApiError) {
      const { code, message, details } = error;
      return res.status(error.status).json({ error: { code, message, details } });
    }
    if (error.type?.startsWith('entity.') || error instanceof SyntaxError) {
      return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'The request body is not valid.' } });
    }
    console.error(error);
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong.' } });
  });

  return app;
}
