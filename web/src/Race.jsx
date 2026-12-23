import { useState } from 'react';
import { api } from './api.js';

export function Race() {
  const [buyers, setBuyers] = useState(300);
  const [stock, setStock] = useState(5);
  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');

  async function start(event) {
    event.preventDefault();
    setRunning(true);
    setError('');
    setResult(null);
    try {
      setResult(await api('/demo/race', { method: 'POST', body: { buyers, stock } }));
    } catch (e) {
      setError(e.message);
    }
    setRunning(false);
  }

  return (
    <section className="race">
      <h1>Last item race</h1>
      <p className="intro">
        Every square is a customer ordering one unit of the same product at the same moment.
        They use the same code as the shop&rsquo;s checkout.
      </p>
      <form onSubmit={start}>
        <label>Customers
          <input type="number" min="1" max="500" required value={buyers} onChange={(e) => setBuyers(e.target.valueAsNumber || '')} />
        </label>
        <label>Units in stock
          <input type="number" min="1" max="100" required value={stock} onChange={(e) => setStock(e.target.valueAsNumber || '')} />
        </label>
        <button type="submit" className="main-button" disabled={running}>{running ? 'Racing…' : 'Start the race'}</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      <p className="race-result" aria-live="polite">
        {result && `${result.sold} sold, ${result.results.length - result.sold} told it was sold out, ${result.left} left on the shelf. Took ${result.milliseconds} ms.`}
      </p>
      <div className="crowd" aria-hidden="true">
        {(result?.results ?? Array(Math.min(500, Number(buyers) || 0)).fill(null)).map((won, i) => (
          <i key={i} className={won === null ? '' : won ? 'won' : 'lost'} />
        ))}
      </div>
    </section>
  );
}
