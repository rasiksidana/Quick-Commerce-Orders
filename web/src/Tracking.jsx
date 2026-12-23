import { useCallback, useEffect, useState } from 'react';
import { api, rupees, STATUS_LABEL } from './api.js';

const STAGES = ['CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const SCENARIOS = [
  ['success', 'Payment goes through'],
  ['failure', 'Payment fails', 'You can pay again while your items are held.'],
  ['duplicate', 'Gateway confirms twice', 'The order is still confirmed only once.'],
  ['late', 'Payment arrives too late', 'The hold runs out first, then the money is refunded.'],
];

export function Tracking({ orderId }) {
  const [order, setOrder] = useState(null);
  const [events, setEvents] = useState([]);
  const [error, setError] = useState('');

  const refresh = useCallback(
    () => api(`/orders/${orderId}`).then(setOrder).catch((e) => setError(e.message)),
    [orderId],
  );

  useEffect(() => {
    refresh();
    const source = new EventSource(`/api/orders/${orderId}/events`);
    source.onmessage = ({ data, lastEventId }) => {
      setEvents((old) => (old.some((e) => e.id === lastEventId) ? old : [...old, { id: lastEventId, ...JSON.parse(data) }]));
      refresh();
    };
    return () => source.close();
  }, [orderId, refresh]);

  async function act(path, body) {
    setError('');
    try {
      await api(`/orders/${orderId}${path}`, { method: 'POST', body: body ?? {} });
    } catch (e) {
      setError(e.message);
    }
    await refresh();
  }

  if (!order) return <p className="quiet">{error || 'Loading your order…'}</p>;
  const stage = STAGES.indexOf(order.status);

  return (
    <div className="tracking">
      <section>
        <p className="quiet">Order {order.id.slice(0, 8)} from {order.storeName}</p>
        <h1 aria-live="polite">{STATUS_LABEL[order.status]}</h1>

        {stage >= 0 && (
          <ol className="route" aria-label="Progress">
            {STAGES.map((name, i) => (
              <li key={name} className={i <= stage ? 'done' : ''} aria-current={i === stage ? 'step' : undefined}>
                {STATUS_LABEL[name]}
              </li>
            ))}
          </ol>
        )}

        {order.status === 'PENDING_PAYMENT' && (
          <Payment order={order} onPay={(scenario) => act('/payments', { scenario })} />
        )}
        {error && <p className="error" role="alert">{error}</p>}
        {['PENDING_PAYMENT', 'CONFIRMED'].includes(order.status) && (
          <button type="button" className="plain-button" onClick={() => act('/cancel')}>Cancel order</button>
        )}

        <h2>Updates</h2>
        <ol className="events">
          {[...events].reverse().map((event) => (
            <li key={event.id}>
              <time dateTime={event.createdAt}>
                {new Date(event.createdAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
              </time>
              <span>{event.message}</span>
            </li>
          ))}
        </ol>
      </section>

      <aside className="receipt" aria-label="Items">
        <h2>Items</h2>
        <ul>
          {order.items.map((item) => (
            <li key={item.productId}>
              <span>{item.name} <small>× {item.quantity}</small></span>
              <span>{rupees(item.pricePaise * item.quantity)}</span>
            </li>
          ))}
        </ul>
        <p className="total"><span>Total</span><strong>{rupees(order.totalPaise)}</strong></p>
      </aside>
    </div>
  );
}

function Payment({ order, onPay }) {
  const [scenario, setScenario] = useState('success');
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);

  const left = Math.max(0, Math.ceil((new Date(order.expiresAt) - now) / 1000));
  const waiting = order.paymentStatus === 'PENDING';
  return (
    <form className="payment" onSubmit={(e) => { e.preventDefault(); onPay(scenario); }}>
      <p className="hold">
        Your items are held for <strong>{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</strong>
      </p>
      <fieldset disabled={waiting}>
        <legend>No real money moves here. Choose what the payment gateway should do:</legend>
        {SCENARIOS.map(([value, label, hint]) => (
          <label key={value}>
            <input type="radio" name="scenario" value={value} checked={scenario === value} onChange={() => setScenario(value)} />
            <span>{label}{hint && <small>{hint}</small>}</span>
          </label>
        ))}
      </fieldset>
      <button type="submit" className="main-button" disabled={waiting || left === 0}>
        {waiting ? 'Waiting for the gateway…' : `Pay ${rupees(order.totalPaise)}`}
      </button>
    </form>
  );
}
