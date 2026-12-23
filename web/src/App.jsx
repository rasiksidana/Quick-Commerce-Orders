import { useEffect, useState } from 'react';
import { Orders } from './Orders.jsx';
import { Race } from './Race.jsx';
import { Shop } from './Shop.jsx';
import { Tracking } from './Tracking.jsx';

function useHash() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const update = () => { setHash(window.location.hash); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  return hash.replace(/^#\/?/, '').split('/');
}

const LINKS = [['', 'Shop'], ['orders', 'Your orders'], ['race', 'Last item race']];

export function App() {
  const [page, id] = useHash();
  return (
    <>
      <header className="top">
        <a className="brand" href="#/">Nukkad</a>
        <nav>
          {LINKS.map(([path, label]) => (
            <a key={path} href={`#/${path}`} aria-current={page === path ? 'page' : undefined}>{label}</a>
          ))}
        </nav>
      </header>
      <main>
        {page === 'orders' && (id ? <Tracking key={id} orderId={id} /> : <Orders />)}
        {page === 'race' && <Race />}
        {page !== 'orders' && page !== 'race' && <Shop />}
      </main>
      <footer>Portfolio demo. The stores, products and payments are made up.</footer>
    </>
  );
}
