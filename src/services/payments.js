import { config } from '../lib/config.js';
import { pool, withTransaction } from '../lib/db.js';
import { ApiError } from '../lib/errors.js';
import { addEvent, lockOrder, moveOrder } from './order-status.js';
import { orderNotFound } from './orders.js';

/**
 * Starts a payment. The result arrives later as a webhook, as it does with a
 * real gateway.
 *
 * The payment is saved before the gateway is called. If this process crashes or
 * the call times out, trying again sends the same payment id, and the gateway
 * recognises it and doesn't charge twice.
 */
export async function startPayment({ userId, orderId, scenario }) {
  const payment = await withTransaction(async (tx) => {
    const order = await lockOrder(tx, orderId);
    if (!order || order.user_id !== userId) throw orderNotFound();
    if (order.status !== 'PENDING_PAYMENT' || order.expires_at <= new Date()) {
      throw new ApiError(409, 'NOT_PAYABLE', 'This order is no longer waiting for payment.');
    }

    const open = await tx.query(
      "SELECT * FROM payments WHERE order_id = $1 AND status = 'PENDING'",
      [orderId],
    );
    if (open.rows[0]) return open.rows[0];

    const { rows } = await tx.query(
      `INSERT INTO payments (order_id, amount_paise, status, scenario)
       VALUES ($1, $2, 'PENDING', $3) RETURNING *`,
      [orderId, order.total_paise, scenario],
    );
    return rows[0];
  });

  await callGateway('/charges', {
    paymentId: payment.id,
    amountPaise: payment.amount_paise,
    scenario: payment.scenario,
    webhookUrl: `${config.publicApiUrl}/api/webhooks/payments`,
  });
  return { paymentId: payment.id, status: payment.status };
}

/**
 * Applies a payment result. Gateways can send the same webhook twice, or send
 * it very late, so this must be safe to run at any time and any number of times.
 */
export async function applyPaymentResult({ paymentId, type }) {
  await withTransaction(async (tx) => {
    const found = await tx.query('SELECT order_id FROM payments WHERE id = $1', [paymentId]);
    if (!found.rows[0]) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');

    // Paying, cancelling and expiring all lock the order first, so only one of
    // them can win.
    const order = await lockOrder(tx, found.rows[0].order_id);
    const { rows } = await tx.query('SELECT status FROM payments WHERE id = $1', [paymentId]);
    if (rows[0].status !== 'PENDING') return; // already handled

    if (type === 'payment.failed') {
      await setPaymentStatus(tx, paymentId, 'FAILED');
      await addEvent(tx, order.id, 'PAYMENT_FAILED', 'The payment failed. You can try again.');
    } else if (order.status === 'PENDING_PAYMENT') {
      await setPaymentStatus(tx, paymentId, 'CAPTURED');
      await moveOrder(tx, order, 'CONFIRMED');
    } else {
      // The money arrived after the order expired or was cancelled. The stock
      // may already belong to someone else, so give the money back.
      await setPaymentStatus(tx, paymentId, 'REFUND_DUE');
      await addEvent(tx, order.id, 'REFUND_DUE', 'The payment arrived too late, so it will be refunded.');
    }
  });
}

/** Sends refunds that are due. Repeating one is safe: the gateway refunds each payment once. */
export async function sendDueRefunds() {
  const { rows } = await pool.query(
    "SELECT id, order_id FROM payments WHERE status = 'REFUND_DUE' ORDER BY updated_at LIMIT 20",
  );
  for (const payment of rows) {
    try {
      await callGateway('/refunds', { paymentId: payment.id });
    } catch (error) {
      console.error(`Refund ${payment.id} will be tried again:`, error.message);
      continue;
    }
    await withTransaction(async (tx) => {
      const updated = await tx.query(
        `UPDATE payments SET status = 'REFUNDED', updated_at = now()
         WHERE id = $1 AND status = 'REFUND_DUE'`,
        [payment.id],
      );
      if (updated.rowCount) await addEvent(tx, payment.order_id, 'REFUNDED', 'Your money has been refunded.');
    });
  }
  return rows.length;
}

async function setPaymentStatus(tx, paymentId, status) {
  await tx.query('UPDATE payments SET status = $2, updated_at = now() WHERE id = $1', [paymentId, status]);
}

async function callGateway(path, body) {
  const failure = new ApiError(502, 'GATEWAY_UNAVAILABLE', "Couldn't reach the payment service. Try again.");
  let response;
  try {
    response = await fetch(config.gatewayUrl + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    throw failure;
  }
  if (!response.ok) throw failure;
}
