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
  buckets: [0.1, 0.3, 0.5, 0.7, 1, 3, 5, 10] 
});


app.use((req, res, next) => {
  const startTimer = httpRequestDurationMicroseconds.startTimer();
  res.on('finish', () => {
    startTimer({
      method: req.method,
      route: req.route ? req.route.path : req.path,
      code: res.statusCode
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
app.use((req, res, next) => {
  if (Math.random() < config.errorRate) {
    errorCounter.inc();
    return res.status(500).json({
      error: 'Internal Server Error',
      message: 'Simulated random failure',
    });
  }
  next();
});

// ── Routes (Keep your existing /api/health, /api/orders, /api/stats as they are) ──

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