// The only moves an order is allowed to make.
const NEXT = {
  PENDING_PAYMENT: ['CONFIRMED', 'CANCELLED', 'EXPIRED'],
  CONFIRMED: ['PACKING', 'CANCELLED'],
  PACKING: ['OUT_FOR_DELIVERY'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
  EXPIRED: [],
};

const MESSAGE = {
  CONFIRMED: 'Payment received. Your order is confirmed.',
  PACKING: 'The store is packing your order.',
  OUT_FOR_DELIVERY: 'Your rider is on the way.',
  DELIVERED: 'Delivered.',
  CANCELLED: 'Order cancelled.',
  EXPIRED: 'Payment did not arrive in time, so the items went back on the shelf.',
};

export function canMove(from, to) {
  return NEXT[from].includes(to);
}

/** Changes the status and records it. The caller must hold the lock on the order. */
export async function moveOrder(tx, order, to) {
  if (!canMove(order.status, to)) {
    throw new Error(`Order ${order.id} can't go from ${order.status} to ${to}`);
  }
  await tx.query('UPDATE orders SET status = $2, updated_at = now() WHERE id = $1', [order.id, to]);
  order.status = to;
  await addEvent(tx, order.id, to, MESSAGE[to]);
}

export async function addEvent(tx, orderId, type, message) {
  await tx.query(
    'INSERT INTO order_events (order_id, type, message) VALUES ($1, $2, $3)',
    [orderId, type, message],
  );
}

/** Reads an order and locks it, so no other transaction can change it meanwhile. */
export async function lockOrder(tx, orderId) {
  const { rows } = await tx.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
  return rows[0];
}
