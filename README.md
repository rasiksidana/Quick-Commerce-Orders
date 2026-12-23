# Quick-commerce order system

A grocery order system in the style of a 10-minute delivery app. When hundreds of people try to buy the last item at the same moment, it never sells more than the store has. It also handles payments that fail, arrive twice or arrive too late, and shows each order's progress live.

This is a portfolio project. The stores, products and payments are made up, and no real customers have used it.

**Built with:** Node.js, Express, PostgreSQL, Redis, React and Docker.

![300 customers racing for 5 units: 5 sold and 295 told it was sold out](docs/race.png)

## Results

| Test | Result |
| --- | --- |
| 5,000 buyers for 100 units, 500 at a time | Exactly 100 sold in each of 3 runs, 0 oversold |
| Placing orders with 1 to 3 products, 50 at a time | 2,032 orders per second, 40 ms p99 (median of 3 runs of 15 seconds) |
| Stock check after every run | Every unit accounted for |

These ran on one 4-core cloud machine with 15 GB of memory. Two API processes, PostgreSQL 16, Redis and the load generator all shared it, so treat the numbers as a guide for that setup and not as a limit. PostgreSQL kept its default durability settings (`fsync` on).

## Run it

You need Docker.

```sh
docker compose up --build
```

Open http://localhost:4000. On the payment screen you can choose what the payment gateway does: succeed, fail, confirm twice or answer too late. The **Last item race** page lets you run the oversell test yourself.

## How it works

```mermaid
flowchart LR
  web[React shop] -->|orders, payments| api[API]
  api -->|live updates| web
  api <--> pg[(PostgreSQL)]
  api -->|start payment| gw[Payment gateway, simulated]
  gw -->|signed webhook| api
  worker[Worker] <--> pg
  worker -->|refunds| gw
  worker -->|order changed| redis[(Redis)]
  redis --> api
```

PostgreSQL holds everything that matters. Redis only caches the product list and announces changes, so if it goes down people can still order.

### Never overselling

Checking the stock and then reducing it takes two steps, and another customer can get in between them. Here the check and the change are one statement ([`stock.js`](src/services/stock.js)):

```sql
UPDATE inventory SET available = available - $3
WHERE store_id = $1 AND product_id = $2 AND available >= $3
```

PostgreSQL locks the row, so a second buyer waits and then checks the new number. If no row changes, the item is sold out and the whole order is undone.

`npm run load:strategies` compares the options, with 2,000 buyers for 100 units over 20 database connections:

| Approach | Sold | Oversold | Sales per second when stock is plentiful |
| --- | --- | --- | --- |
| Read, then write | 1,950 | 1,850 | 5,235 |
| `SELECT ... FOR UPDATE`, then write | 100 | 0 | 3,643 |
| One `UPDATE` (used here) | 100 | 0 | 5,975 |

This is the median of 3 runs. It measures only the stock change, so it is faster than placing a full order.

### An order's life

```mermaid
stateDiagram-v2
  [*] --> PENDING_PAYMENT: items held
  PENDING_PAYMENT --> CONFIRMED: paid
  PENDING_PAYMENT --> EXPIRED: not paid in time
  PENDING_PAYMENT --> CANCELLED
  CONFIRMED --> PACKING
  CONFIRMED --> CANCELLED: refunded
  PACKING --> OUT_FOR_DELIVERY
  OUT_FOR_DELIVERY --> DELIVERED
```

### When things go wrong

| Problem | What happens |
| --- | --- |
| The customer taps "Place order" twice | Both requests carry the same `Idempotency-Key`, so there is one order |
| The payment fails | The items stay held, and the customer can pay again until the timer ends |
| The customer never pays | The worker expires the order and returns the stock |
| The gateway sends a result twice | The second one changes nothing |
| The money arrives after the order expired | It is refunded, because the stock may already be sold |
| A payment and the timer arrive together | Both lock the order first, so only one wins |
| Someone fakes a payment result | The HMAC signature doesn't match, so it is refused |
| Two orders want the same items in a different order | Stock is always locked in product order, so they can't deadlock |
| A customer loses connection while tracking | The browser reconnects and gets only the events it missed |
| Redis goes down | Ordering still works, and tracking updates arrive up to 10 seconds late |

## Test it

You need Node.js 22, PostgreSQL and Redis running locally.

```sh
npm ci
createdb -h localhost -U postgres quickcommerce_test
npm test
```

The 22 tests use a real database. They cover 500 buyers for one item, duplicate webhooks, a payment racing the expiry timer, and customers trying to open each other's orders.

To repeat the load tests, use a separate database, because they add hidden test products:

```sh
createdb -h localhost -U postgres quickcommerce_load
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/quickcommerce_load
API_PROCESSES=2 npm run api   # leave this running, and use a second terminal with the same DATABASE_URL

npm run load:strategies
npm run load:flash
npm run load:orders
npm run db:audit              # checks that every unit is accounted for
```

To work on the code without Docker, start `npm run api`, `npm run worker` and `npm run gateway`, then run `npm --prefix web ci` and `npm --prefix web run dev`. The settings and their example values are in [`.env.example`](.env.example).

## Where things are

| Folder | What it holds |
| --- | --- |
| `src/services` | The rules for stock, orders and payments |
| `src/api` | HTTP routes, guest sessions and live tracking |
| `src/worker` | Expiry, refunds, announcements and simulated delivery |
| `src/gateway` | The simulated payment gateway |
| `db` | Tables, sample data and the stock audit |
| `load` | Load tests |
| `web` | The React shop |

## What a real shop would still need

- **Login:** guests get a signed cookie, and there are no accounts.
- **A real payment gateway:** the simulated one forgets its payments when it restarts. A real integration should also ask the gateway about payments that never got an answer.
- **Rate limits:** nothing stops one person from holding a lot of stock without paying.
- **Very popular items:** buyers of one product queue for one database row. Splitting its stock across several rows would raise that limit.
