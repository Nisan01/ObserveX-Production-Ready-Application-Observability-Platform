// ObserveX incident simulator — generates realistic bad days so you can practise
// finding the cause on the Grafana dashboard.
//
// Usage (from the project root, Node 18+):
//   node app/backend/src/chaos.js <scenario> [--url http://localhost:5173] [--duration 120] [--concurrency 30]
//
// Scenarios:
//   spike        sudden traffic surge (ramp up, hold, drop)      -> latency, request rate, nginx connections
//   db-pressure  fill the orders table, then hammer heavy reads  -> MySQL connections, slow queries, p95
//   flood-404    scanner/bot hitting endpoints that don't exist  -> 404s in access logs, error rate
//   bad-payloads clients sending invalid orders                  -> 400s, validation errors
//   soak         steady moderate load for a long time            -> slow leaks: memory, heap, event loop lag
//   drill        steady light load; YOU break something          -> outage practice (stop mysql, kill backend...)
//   gameday      runs spike, flood-404, bad-payloads, db-pressure with gaps in between
//
// Tip: the backend fails ERROR_RATE of all requests on purpose (default 0.72).
// For drills where you want real problems to stand out, set ERROR_RATE to 0.02 in
// docker-compose.yml and run `docker compose up -d backend`.

const argv = process.argv.slice(2);
const scenarioName = argv[0];

function flag(name, fallback) {
  const i = argv.indexOf(`--${name}`);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : fallback;
}

const BASE_URL = flag('url', process.env.API_URL || 'http://localhost:5173').replace(/\/$/, '');
const DURATION = Number(flag('duration', 0)); // seconds; 0 = scenario default
const CONCURRENCY = Number(flag('concurrency', 0)); // 0 = scenario default

const bikes = ['AeroVolt R7', 'SummitClimb X2', 'RangeLine G4', 'MetroPulse E1', 'Courtyard C3', 'PeakForge M9'];
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── request types ───────────────────────────────────────────
const requests = {
  order: () => call('POST', '/api/orders', {
    bike_name: pick(bikes),
    quantity: Math.floor(Math.random() * 3) + 1,
    price: Math.floor(Math.random() * 3000) + 500,
    message: 'chaos test order',
  }),
  badOrder: () => call('POST', '/api/orders', { bike_name: '', price: -5, quantity: 0 }),
  list: () => call('GET', '/api/orders'),
  stats: () => call('GET', '/api/stats'),
  notFound: () => call('GET', `/api/${pick(['admin', 'wp-login', 'v2/users', 'secret', '.env', 'debug'])}-${Math.floor(Math.random() * 1e6)}`),
};

function weighted(mix) {
  const total = Object.values(mix).reduce((a, b) => a + b, 0);
  return () => {
    let r = Math.random() * total;
    for (const [name, w] of Object.entries(mix)) {
      if ((r -= w) <= 0) return requests[name];
    }
  };
}

async function call(method, path, body) {
  const start = performance.now();
  try {
    const res = await fetch(BASE_URL + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    await res.arrayBuffer(); // read the whole body so timing is realistic
    return { status: res.status, ms: performance.now() - start };
  } catch (err) {
    return { status: err.name === 'TimeoutError' ? 'timeout' : 'neterr', ms: performance.now() - start };
  }
}

// ── stats ───────────────────────────────────────────────────
function percentile(sorted, p) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function summarize(results) {
  const codes = {};
  for (const r of results) codes[r.status] = (codes[r.status] || 0) + 1;
  const ms = results.map((r) => r.ms).sort((a, b) => a - b);
  return { codes, p50: percentile(ms, 50), p95: percentile(ms, 95), p99: percentile(ms, 99) };
}

const fmtCodes = (codes) => Object.entries(codes).sort().map(([c, n]) => `${c}:${n}`).join(' ');

// ── phase runner ────────────────────────────────────────────
// concurrencyAt(t) returns how many parallel "users" should be active t seconds in.
async function phase({ label, seconds, concurrencyAt, next }) {
  console.log(`\n▶ ${label}  (${seconds}s)  target ${BASE_URL}`);
  const all = [];
  let window = [];
  const startedAt = Date.now();
  const endAt = startedAt + seconds * 1000;
  const maxWorkers = Math.max(...Array.from({ length: seconds + 1 }, (_, t) => concurrencyAt(t)));

  const worker = async (id) => {
    while (Date.now() < endAt) {
      const t = (Date.now() - startedAt) / 1000;
      if (id >= concurrencyAt(t)) { await sleep(200); continue; }
      const r = await next()();
      all.push(r);
      window.push(r);
    }
  };

  const reporter = setInterval(() => {
    const t = Math.round((Date.now() - startedAt) / 1000);
    const s = summarize(window);
    console.log(
      `  t=${String(t).padStart(3)}s  users=${String(concurrencyAt(t)).padStart(3)}  ` +
      `${String(Math.round(window.length / 5)).padStart(4)} req/s  ` +
      `p50=${s.p50.toFixed(0)}ms p95=${s.p95.toFixed(0)}ms  [${fmtCodes(s.codes)}]`
    );
    window = [];
  }, 5000);

  await Promise.all(Array.from({ length: maxWorkers }, (_, i) => worker(i)));
  clearInterval(reporter);

  const s = summarize(all);
  console.log(`  ✔ ${label}: ${all.length} requests, p50=${s.p50.toFixed(0)}ms p95=${s.p95.toFixed(0)}ms p99=${s.p99.toFixed(0)}ms  [${fmtCodes(s.codes)}]`);
}

// insert rows so that "list all orders" becomes expensive
async function seed(count, concurrency = 20) {
  console.log(`\n▶ seeding ~${count} orders so reads get heavy ...`);
  let done = 0;
  let attempts = 0;
  const worker = async () => {
    while (done < count && attempts < count * 20) {
      attempts++;
      const r = await requests.order();
      if (r.status === 201) done++;
      if (done % 500 === 0 && done) process.stdout.write(`  ${done}/${count}\r`);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  console.log(`  ✔ seeded ${done} orders (${attempts} attempts)`);
}

// ── scenarios ───────────────────────────────────────────────
const mixNormal = weighted({ order: 6, list: 2, stats: 2 });

const scenarios = {
  spike: async () => {
    const peak = CONCURRENCY || 60;
    await phase({ label: 'warm-up (normal traffic)', seconds: 20, concurrencyAt: () => 3, next: mixNormal });
    await phase({
      label: `SPIKE: ramp to ${peak} users`,
      seconds: DURATION || 60,
      concurrencyAt: (t) => (t < 20 ? Math.round(3 + (peak - 3) * (t / 20)) : peak),
      next: mixNormal,
    });
    await phase({ label: 'recovery (back to normal)', seconds: 30, concurrencyAt: () => 3, next: mixNormal });
  },

  'db-pressure': async () => {
    await seed(Number(flag('rows', 3000)));
    await phase({
      label: 'DB PRESSURE: heavy reads of the whole orders table',
      seconds: DURATION || 60,
      concurrencyAt: () => CONCURRENCY || 40,
      next: weighted({ list: 8, stats: 2 }),
    });
    await phase({ label: 'recovery', seconds: 30, concurrencyAt: () => 3, next: mixNormal });
  },

  'flood-404': async () => {
    await phase({ label: 'FLOOD: bots probing missing endpoints', seconds: DURATION || 45, concurrencyAt: () => CONCURRENCY || 30, next: () => requests.notFound });
  },

  'bad-payloads': async () => {
    await phase({ label: 'BAD PAYLOADS: invalid orders', seconds: DURATION || 45, concurrencyAt: () => CONCURRENCY || 20, next: () => requests.badOrder });
  },

  soak: async () => {
    await phase({ label: 'SOAK: steady load, watch for slow leaks', seconds: DURATION || 300, concurrencyAt: () => CONCURRENCY || 8, next: mixNormal });
  },

  drill: async () => {
    console.log('Steady light load is running. Now break something in another terminal, e.g.:');
    console.log('  docker stop observex-mysql      (then docker start observex-mysql)');
    console.log('  docker stop observex-backend    (then docker start observex-backend)');
    await phase({ label: 'DRILL: steady load, you inject the failure', seconds: DURATION || 600, concurrencyAt: () => CONCURRENCY || 6, next: mixNormal });
  },

  gameday: async () => {
    for (const name of ['spike', 'flood-404', 'bad-payloads', 'db-pressure']) {
      console.log(`\n══════ ${name} ══════`);
      await scenarios[name]();
      console.log('  …resting 30s so each incident is a separate bump on the graphs');
      await sleep(30000);
    }
  },
};

// ── main ────────────────────────────────────────────────────
if (!scenarios[scenarioName]) {
  console.log('Usage: node chaos.js <scenario> [--url URL] [--duration SECONDS] [--concurrency N] [--rows N]');
  console.log('Scenarios:', Object.keys(scenarios).join(', '));
  process.exit(1);
}

const t0 = new Date();
console.log(`ObserveX chaos — scenario "${scenarioName}" started at ${t0.toLocaleTimeString()} (note this time for your Grafana range)`);
await scenarios[scenarioName]();
console.log(`\nDone at ${new Date().toLocaleTimeString()}. Look at Grafana for ${t0.toLocaleTimeString()} → now.`);
