import { useEffect, useState } from 'react';
import { api, rupees, STATUS_LABEL } from './api.js';

export function Orders() {
  const [orders, setOrders] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api('/orders').then(setOrders).catch((e) => setError(e.message)); }, []);

  return (
    <section className="orders">
      <h1>Your orders</h1>
      {error && <p className="error" role="alert">{error}</p>}
      {!orders && !error && <p className="quiet">Loading…</p>}
      {orders?.length === 0 && <p className="quiet">No orders yet. <a href="#/">Go to the shop</a></p>}
      <ul>
        {orders?.map((order) => (
          <li key={order.id}>
            <a href={`#/orders/${order.id}`}>
              <strong>{STATUS_LABEL[order.status]}</strong>
              <span>{order.itemCount} {order.itemCount === 1 ? 'item' : 'items'}</span>
              <span>{new Date(order.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</span>
              <span>{rupees(order.totalPaise)}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
