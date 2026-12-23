// A stand-in for a payment gateway such as Razorpay or Stripe. No real money
// moves. It answers "accepted" at once and sends the result later as a signed
// webhook, including the awkward cases: failed, late and duplicate.
// It keeps everything in memory, so restarting it forgets its payments.
import { pathToFileURL } from 'node:url';
import express from 'express';
import { config } from '../lib/config.js';
import { sign } from '../lib/signing.js';

const RETRY_DELAYS_MS = [0, 500, 2000, 5000, 15000];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function sendWebhook(url, paymentId, type) {
  for (const delay of RETRY_DELAYS_MS) {
    await wait(delay);
    const body = JSON.stringify({ paymentId, type, sentAt: Date.now() });
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Signature': sign(body, config.webhookSecret) },
        body,
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok) return;
    } catch { /* the shop didn't answer, so try again */ }
  }
  console.error(`Gave up on the webhook for payment ${paymentId}`);
}

export async function startGateway(port = config.gatewayPort, { lateMs = config.reservationSeconds * 1000 + 5000 } = {}) {
  const charges = new Map(); // payment id -> { refunded }
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => res.json({ ok: true }));

  app.post('/charges', (req, res) => {
    const { paymentId, scenario, webhookUrl } = req.body;
    if (!charges.has(paymentId)) {
      charges.set(paymentId, { refunded: false });
      const type = scenario === 'failure' ? 'payment.failed' : 'payment.captured';
      const send = () => sendWebhook(webhookUrl, paymentId, type);
      setTimeout(send, scenario === 'late' ? lateMs : 800).unref();
      if (scenario === 'duplicate') setTimeout(send, 850).unref();
    }
    res.status(202).json({ accepted: true });
  });

  app.post('/refunds', (req, res) => {
    const charge = charges.get(req.body.paymentId);
    if (charge) charge.refunded = true;
    res.json({ refunded: true });
  });

  const server = app.listen(port);
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
  return {
    port: server.address().port,
    charges,
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { port } = await startGateway();
  console.log(`Payment gateway (simulated) is listening on port ${port}`);
}
