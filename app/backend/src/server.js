import express from 'express';
import cors from 'cors';
import client from 'prom-client';
import { config } from './config.js';
import { initDb, query } from './db.js';

const app = express();
app.use(cors());
app.use(express.json());

// ── Prometheus Default Metrics & Custom Collectors ───────────

client.collectDefaultMetrics();

// ── HTTP Request Duration Histogram (for p95 / p99 Latency) ───
const httpRequestDurationMicroseconds = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route', 'code'],
  buckets: [0.1, 0.3, 0.5, 0.7, 1, 3, 5, 10],
});

app.use((req, res, next) => {
  const startTimer = httpRequestDurationMicroseconds.startTimer();
  res.on('finish', () => {
    startTimer({
      method: req.method,
      route: req.route ? req.route.path : req.path,
      code: res.statusCode,
    });
  });
  next();
});

// ── Error counter metric ────────────────────────────────────
const errorCounter = new client.Counter({
  name: 'app_errors_total',
  help: 'total app errors',
});

// ── Error simulation middleware ──────────────────────────────
// ~72% of API requests fail (ERROR_RATE): ~60% of those are 500 server errors,
// ~40% are 404 "endpoint not found". Only ~28% reach the real handlers.
// /api/metrics and /api/health are exempt so Prometheus scraping keeps working.
app.use((req, res, next) => {
  if (req.path === '/api/metrics' || req.path === '/api/health') return next();
  if (Math.random() < config.errorRate) {
    errorCounter.inc();
    if (Math.random() < 0.6) {
      return res.status(500).json({
        error: 'Internal Server Error',
        message: 'Simulated random failure',
      });
    }
    return res.status(404).json({
      error: 'Not Found',
      message: `Simulated: endpoint ${req.method} ${req.path} not found`,
    });
  }
  next();
});

// ── Routes ──────────────────────────────────────────────────

app.get('/api/health', async (req, res) => {
  try {
    await query('SELECT 1');
    res.json({ status: 'ok', db: 'connected' });
  } catch (err) {
    errorCounter.inc();
    console.error('[GET /api/health]', err.message);
    res.status(500).json({ status: 'error', db: 'disconnected' });
  }
});

app.get('/api/stats', async (req, res) => {
  try {
    const [orderStats] = await query(
      `SELECT
         COUNT(*) AS total_orders,
         COALESCE(SUM(price * quantity), 0) AS total_revenue
       FROM orders`
    );
    const [userStats] = await query('SELECT COUNT(*) AS total_users FROM users');
    res.json({
      totalOrders: Number(orderStats.total_orders),
      totalRevenue: Number(orderStats.total_revenue),
      totalUsers: Number(userStats.total_users),
    });
  } catch (err) {
    errorCounter.inc();
    console.error('[GET /api/stats]', err.message);
    res.status(500).json({ error: 'Failed to load stats' });
  }
});

app.get('/api/orders', async (req, res) => {
  try {
    const rows = await query('SELECT * FROM orders ORDER BY created_at DESC');
    res.json(rows);
  } catch (err) {
    errorCounter.inc();
    console.error('[GET /api/orders]', err.message);
    res.status(500).json({ error: 'Failed to fetch orders' });
  }
});

app.post('/api/orders', async (req, res) => {
  const { user_id = null, bike_name, quantity = 1, price, message = '' } = req.body || {};

  if (!bike_name || price === undefined || Number(price) <= 0 || Number(quantity) < 1) {
    return res.status(400).json({
      error: 'Invalid order payload',
      message: 'bike_name, positive price, and quantity >= 1 are required',
    });
  }

  try {
    const result = await query(
      `INSERT INTO orders (user_id, bike_name, quantity, price, status, message)
       VALUES (?, ?, ?, ?, 'completed', ?)`,
      [user_id, bike_name, Number(quantity), Number(price), message]
    );
    res.status(201).json({
      id: result.insertId,
      user_id,
      bike_name,
      quantity: Number(quantity),
      price: Number(price),
      status: 'completed',
      message,
    });
  } catch (err) {
    errorCounter.inc();
    console.error('[POST /api/orders]', err.message);
    res.status(500).json({ error: 'Failed to create order' });
  }
});

// Simulated random outcome endpoint for generating test traffic, 400s, and 500s
app.post('/api/orders/random', async (req, res) => {
  const roll = Math.random();
  const { user_id = null, bike_name = 'ObserveX Trail Pro', quantity = 1, price = 1299 } =
    req.body || {};

  if (roll < 0.42) {
    errorCounter.inc();
    return res.status(500).json({
      error: 'Simulated order gateway failure',
      roll,
    });
  }

  if (roll < 0.72) {
    errorCounter.inc();
    return res.status(404).json({
      error: 'Simulated endpoint not found',
      roll,
    });
  }

  try {
    const result = await query(
      `INSERT INTO orders (user_id, bike_name, quantity, price, status, message)
       VALUES (?, ?, ?, ?, 'completed', ?)`,
      [user_id, bike_name, Number(quantity), Number(price), `Simulated order (roll=${roll.toFixed(2)})`]
    );
    return res.status(201).json({
      id: result.insertId,
      bike_name,
      quantity: Number(quantity),
      price: Number(price),
      status: 'completed',
      roll,
    });
  } catch (err) {
    errorCounter.inc();
    console.error('[POST /api/orders/random]', err.message);
    return res.status(500).json({ error: 'Failed to create simulated order' });
  }
});

// Expose Prometheus metrics endpoint
app.get('/api/metrics', async (req, res) => {
  res.set('Content-Type', client.register.contentType);
  res.end(await client.register.metrics());
});

const PORT = config.port;

try {
  await initDb();
  app.listen(PORT, () => {
    console.log(`[Server] ObserveX API running on port ${PORT}`);
    console.log(`[Server] Error simulation rate: ${config.errorRate * 100}%`);
  });
} catch (err) {
  console.error('[Fatal] Failed to start server:', err.message);
  process.exit(1);
}