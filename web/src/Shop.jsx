import { useEffect, useMemo, useRef, useState } from 'react';
import { api, rupees } from './api.js';

const MAX_PER_ITEM = 10;

export function Shop() {
  const [stores, setStores] = useState([]);
  const [storeId, setStoreId] = useState(1);
  const [products, setProducts] = useState(null);
  const [cart, setCart] = useState({}); // product id -> quantity
  const [placing, setPlacing] = useState(false);
  const [error, setError] = useState('');

  // One key per cart. If placing the order fails halfway and the customer tries
  // again, the server sees the same key and doesn't create a second order.
  const orderKey = useRef(crypto.randomUUID());
  const cartJson = JSON.stringify([storeId, cart]);
  useEffect(() => { orderKey.current = crypto.randomUUID(); }, [cartJson]);

  useEffect(() => { api('/stores').then(setStores).catch(() => {}); }, []);

  useEffect(() => {
    let current = true;
    setProducts(null);
    const load = () => api(`/stores/${storeId}/products`)
      .then((list) => { if (current) setProducts(list); })
      .catch((e) => { if (current) setError(e.message); });
    load();
    const timer = setInterval(load, 5000); // keeps the stock counts fresh
    return () => { current = false; clearInterval(timer); };
  }, [storeId]);

  const shelves = useMemo(() => Object.entries(Object.groupBy(products ?? [], (p) => p.category)), [products]);
  const lines = (products ?? []).filter((p) => cart[p.id]).map((p) => ({ ...p, quantity: cart[p.id] }));
  const total = lines.reduce((sum, line) => sum + line.pricePaise * line.quantity, 0);

  function setQuantity(id, quantity) {
    setError('');
    setCart(({ [id]: _old, ...rest }) => (quantity > 0 ? { ...rest, [id]: quantity } : rest));
  }

  async function placeOrder() {
    setPlacing(true);
    setError('');
    try {
      const order = await api('/orders', {
        method: 'POST',
        headers: { 'Idempotency-Key': orderKey.current },
        body: { storeId, items: lines.map((l) => ({ productId: l.id, quantity: l.quantity })) },
      });
      window.location.hash = `#/orders/${order.id}`;
    } catch (e) {
      const item = lines.find((l) => l.id === e.details?.productId);
      setError(e.code === 'OUT_OF_STOCK' && item
        ? `Someone else just got the last of the ${item.name.toLowerCase()}. Lower the quantity or remove it.`
        : e.message);
      setPlacing(false);
    }
  }

  return (
    <div className="shop">
      <section>
        <div className="shop-head">
          <h1>What do you need?</h1>
          <div className="stores" role="group" aria-label="Store">
            {stores.map((store) => (
              <button
                key={store.id} type="button" aria-pressed={store.id === storeId}
                onClick={() => { setStoreId(store.id); setCart({}); setError(''); }}
              >
                {store.name}
              </button>
            ))}
          </div>
        </div>
        {!products && <p className="quiet">{error || 'Loading the shelves…'}</p>}
        {shelves.map(([category, items]) => (
          <section className="shelf" key={category}>
            <h2>{category}</h2>
            <ul>
              {items.map((p) => (
                <Product key={p.id} product={p} quantity={cart[p.id] ?? 0} onChange={(q) => setQuantity(p.id, q)} />
              ))}
            </ul>
          </section>
        ))}
      </section>

      <aside className={lines.length ? 'cart' : 'cart is-empty'} aria-label="Your basket">
        <h2>Your basket</h2>
        {lines.length === 0 ? <p className="quiet">Add something from the shelves.</p> : (
          <>
            <ul>
              {lines.map((line) => (
                <li key={line.id}>
                  <span>{line.name} <small>× {line.quantity}</small></span>
                  <span>{rupees(line.pricePaise * line.quantity)}</span>
                </li>
              ))}
            </ul>
            <p className="total"><span>Total</span><strong>{rupees(total)}</strong></p>
          </>
        )}
        {error && products && <p className="error" role="alert">{error}</p>}
        {lines.length > 0 && (
          <button type="button" className="main-button" disabled={placing} onClick={placeOrder}>
            {placing ? 'Holding your items…' : 'Place order'}
          </button>
        )}
      </aside>
    </div>
  );
}

function Product({ product, quantity, onChange }) {
  const { name, unit, pricePaise, available } = product;
  const limit = Math.min(available, MAX_PER_ITEM);
  return (
    <li className={available ? 'product' : 'product sold-out'}>
      <h3>{name}</h3>
      <p className="unit">{unit}</p>
      <p className="price">{rupees(pricePaise)}</p>
      <div className="product-foot">
        <span className={available > 0 && available <= 5 ? 'stock low' : 'stock'}>
          {available === 0 ? 'Sold out' : available <= 5 ? `Only ${available} left` : 'In stock'}
        </span>
        {quantity > 0 ? (
          <span className="stepper">
            <button type="button" aria-label={`Remove one ${name}`} onClick={() => onChange(quantity - 1)}>−</button>
            <span aria-live="polite">{quantity}</span>
            <button type="button" aria-label={`Add one ${name}`} disabled={quantity >= limit} onClick={() => onChange(quantity + 1)}>+</button>
          </span>
        ) : (
          <button type="button" className="add" disabled={!available} aria-label={`Add ${name}`} onClick={() => onChange(1)}>Add</button>
        )}
      </div>
    </li>
  );
}
