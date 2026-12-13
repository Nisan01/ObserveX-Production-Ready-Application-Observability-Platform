# ObserveX

Production-ready application observability platform for a bike-store application.

## 1. What ObserveX Does

ObserveX runs a frontend and backend application and observes it through:

- Metrics: Prometheus
- Dashboards: Grafana
- Logs: Grafana Alloy and Loki
- Database: MySQL
- Host metrics: Node Exporter
- MySQL metrics: MySQLd Exporter
- Nginx metrics: Nginx Prometheus Exporter
- Load generation: a dedicated load-test container

## 2. High-Level Architecture

```text
Browser
   |
   v
Frontend container (React/Vite build served by Nginx)
   |
   | /api/*
   v
Backend container (Node.js + Express)
   |
   v
MySQL

Backend /api/metrics  ---> Prometheus ---> Grafana
Node Exporter         ---> Prometheus
MySQLd Exporter       ---> Prometheus
Nginx Exporter        ---> Prometheus

Docker container logs ---> Grafana Alloy ---> Loki ---> Grafana
```

## 3. Repository Layout

| Path | Purpose |
|---|---|
| `docker-compose.yml` | Defines and connects all services |
| `app/frontend/` | React/Vite user interface |
| `app/backend/` | Node.js API and database logic |
| `prometheus/prometheus.yml` | Prometheus scrape configuration |
| `grafana/provisioning/datasources/ds.yaml` | Prometheus and Loki data sources |
| `grafana/provisioning/dashboards/provision.yaml` | Dashboard provisioning |
| `grafana/dashboards/` | Grafana dashboard definitions |
| `loki/loki-config.yml` | Loki storage and schema configuration |
| `alloy/config.alloy` | Docker log discovery and forwarding |
| `assessment-report.md` | Separate external security assessment |

The repository does not reliably record which files were originally copied or
pulled. This guide documents the files and configuration currently present.

## 4. Services and Startup Order

Docker Compose starts the services in dependency order:

1. MySQL starts first.
2. MySQL health checks confirm that the database is ready.
3. Backend starts after MySQL becomes healthy.
4. Frontend starts and proxies `/api/*` requests to the backend.
5. Exporters expose metrics for Prometheus.
6. Prometheus scrapes configured targets.
7. Loki receives logs from Alloy.
8. Grafana connects to Prometheus and Loki.
9. The optional load-test service generates API traffic.

The main request flow is:

```text
User opens the frontend
  -> Nginx serves the React application
  -> Frontend calls /api/orders or /api/stats
  -> Nginx forwards /api/* to backend:3001
  -> Backend reads or writes MySQL
  -> Backend exposes metrics at /api/metrics
  -> Prometheus scrapes metrics
  -> Grafana visualizes metrics
```

## 5. Running the Application

From the repository root:

```bash
docker compose up -d --build
docker compose ps
```

View logs:

```bash
docker compose logs -f backend
docker compose logs -f frontend
docker compose logs -f prometheus
docker compose logs -f grafana
docker compose logs -f alloy
docker compose logs -f loki
```

Stop the stack:

```bash
docker compose down
```

Stop the stack and delete persistent data:

```bash
docker compose down -v
```

Use the last command carefully: it deletes MySQL, Loki, and Grafana volumes.

## 6. Important URLs

| Service | URL |
|---|---|
| Frontend | `http://localhost:5173` |
| Backend | `http://localhost:3001` |
| Prometheus | `http://localhost:9090` |
| Grafana | `http://localhost:3000` |
| Loki | `http://localhost:3100` |
| Node Exporter | `http://localhost:9100/metrics` |
| MySQLd Exporter | `http://localhost:9104/metrics` |
| Nginx Exporter | `http://localhost:9113/metrics` |
| Alloy | `http://localhost:5166` |

Default Grafana credentials:

```text
Username: admin
Password: admin
```

Change these credentials before using the system outside a local environment.

## 7. Frontend

The frontend is located in `app/frontend`.

Important files:

- `src/App.jsx`: application state, navigation, cart, filtering, and pages
- `src/api.js`: backend API calls
- `src/data/bikes.js`: product data
- `src/components/`: reusable UI components
- `src/pages/`: application pages
- `nginx.conf`: production web server and API reverse proxy
- `Dockerfile`: multi-stage frontend build

The frontend uses React, Vite, Tailwind CSS, Framer Motion, Lucide React, and
Nginx.

For local development:

```bash
cd app/frontend
npm install
npm run dev
```

For a production build:

```bash
npm run build
```

## 8. Backend

The backend is located in `app/backend`.

Important files:

- `src/server.js`: Express server and Prometheus metrics
- `src/config.js`: environment-based configuration
- `src/db.js`: MySQL pool and table initialization
- `src/loadtest.js`: API load generator
- `Dockerfile`: Node.js container image

Backend configuration:

| Variable | Default | Purpose |
|---|---:|---|
| `PORT` | `3001` | API listening port |
| `DB_HOST` | `localhost` | MySQL hostname |
| `DB_PORT` | `3306` | MySQL port |
| `DB_USER` | `root` | Database user |
| `DB_PASSWORD` | `observex_password` | Database password |
| `DB_NAME` | `observex` | Database name |
| `ERROR_RATE` | `0.2` | Simulated error probability |

The backend creates `users` and `orders` tables automatically. Prometheus
metrics are exposed at `GET /api/metrics`.

Current custom metrics include:

```text
http_request_duration_seconds
app_errors_total
```

The request-duration metric has the labels `method`, `route`, and `code`.

## 9. Prometheus

Prometheus configuration is in `prometheus/prometheus.yml`.

```yaml
global:
  scrape_interval: 15s

scrape_configs:
  - job_name: 'service-name'
    metrics_path: '/metrics'
    static_configs:
      - targets:
          - 'container-name:port'
```

Configured jobs are `prometheus`, `node`, `nginx`, `backend`, and `mysql`.
The backend uses `metrics_path: "/api/metrics"` and target
`observex-backend:3001`.

Remember:

- Container-to-container communication uses service names, not `localhost`.
- The target port must be the container port.
- `localhost` inside Prometheus means the Prometheus container itself.
- The metrics path must match the application endpoint.
- YAML indentation is significant.

## 10. Grafana

Grafana is configured through:

- `grafana/provisioning/datasources/ds.yaml`
- `grafana/provisioning/dashboards/provision.yaml`
- `grafana/dashboards/multi-service-dashboard.json`

Configured data sources:

```text
Prometheus: http://prometheus:9090
Loki: http://loki:3100
```

Useful PromQL:

```promql
up
up{job="backend"}
increase(app_errors_total[5m])
rate(http_request_duration_seconds_count[5m])
```

95th percentile latency:

```promql
histogram_quantile(
  0.95,
  sum by (le) (
    rate(http_request_duration_seconds_bucket[5m])
  )
)
```

Review dashboard queries whenever metric names or service names change. Queries
must use metrics that actually exist in the current application.

## 11. Logs with Alloy and Loki

Alloy discovers Docker containers through:

```text
unix:///var/run/docker.sock
```

It adds a `container` label and forwards logs to:

```text
http://loki:3100/loki/api/v1/push
```

Example LogQL:

```logql
{job="docker"}
{job="docker", container="observex-backend"}
{job="docker"} |= "ERROR"
```

Prometheus is for numeric time-series metrics. Loki is for text and structured
logs. Keep Loki labels low-cardinality; do not use user IDs, request IDs, or
timestamps as labels.

## 12. Exporters

### Node Exporter

Exposes host CPU, memory, filesystem, and disk metrics.

### MySQLd Exporter

Exposes MySQL metrics. The current Compose file references an `exporter` user,
so that user must exist in MySQL with appropriate permissions before exporter
metrics can work.

### Nginx Exporter

Reads the Nginx status endpoint:

```text
/nginx_status
```

The endpoint is restricted by IP address in `app/frontend/nginx.conf`.

## 13. Load Testing

Run the optional load-test service with:

```bash
docker compose --profile loadtest up --build
```

It sends 100 sequential requests to `http://backend:3001/api/orders` and helps
demonstrate request volume, errors, latency, logs, and dashboard changes.

## 14. Configuration Rules to Remember

### Docker Compose

- Use service names for internal networking.
- Use health checks when a service must be ready, not merely started.
- Use named volumes for persistent data.
- Keep secrets out of committed files.
- Pin image versions in production instead of using `latest`.

### YAML

- Use spaces, never tabs.
- Quote values that look like numbers, passwords, or special strings.
- Validate indentation after editing.

### Prometheus

- Job names become metric labels.
- A reachable target can still return invalid metrics.
- Check the Prometheus Targets page after every configuration change.

### Grafana

- Data source names must match dashboard references.
- Test queries in Explore before putting them in a dashboard.
- Verify mounted provisioning paths.

### Loki and Alloy

- Alloy must access the Docker socket.
- Loki must be running before Alloy can push logs.
- Check Alloy and Loki logs when logs are missing.

## 15. Troubleshooting Checklist

### Frontend unavailable

```bash
docker compose logs frontend
docker compose ps
```

Check that the container is running, port `5173` is free, and the image built
successfully.

### API returns 404

Check that Nginx forwards `/api/*` to `backend:3001` and that the backend
actually implements the requested route.

### Backend cannot connect to MySQL

```bash
docker compose logs mysql
docker compose logs backend
```

Verify `DB_HOST=mysql`, the MySQL health check, credentials, and database name.

### Prometheus target is down

Open `http://localhost:9090/targets` and verify the service name, port, metrics
path, and network reachability.

### Grafana shows no data

Check target status, the Prometheus query result, Grafana data source
connectivity, metric names, labels, and the dashboard time range.

### Logs are missing

```bash
docker compose logs alloy
docker compose logs loki
```

Verify the Docker socket mount, Loki push URL, Loki availability, and LogQL
labels.

## 16. Known Gaps to Fix

Before calling this platform production-ready:

1. Implement or remove frontend calls to `/api/orders` and `/api/stats`.
2. Add `/api/health`.
3. Create the MySQL exporter user securely.
4. Replace hard-coded passwords with environment variables or secrets.
5. Change default Grafana credentials.
6. Pin all container image versions.
7. Update the Grafana dashboard to use current backend metric names.
8. Remove PostgreSQL-specific dashboard queries.
9. Make the simulated error rate development-only.
10. Add backend tests and health checks.
11. Add resource limits and log-retention policies.
12. Review the Nginx exporter status endpoint restriction.
13. Keep the external security assessment separate from application docs.

## 17. Recommended Observability Review Order

When debugging an incident:

1. Is the container running?
2. Is the service healthy?
3. Is the network connection working?
4. Are logs being generated?
5. Are metrics being scraped?
6. Is the target `UP` in Prometheus?
7. Does the Grafana query return data?
8. Is the application or dashboard configuration stale?
9. Is the database healthy?
10. Can the issue be reproduced with the load-test profile?

## 18. Observability Reminder

Metrics tell you **that** something is wrong.

Logs help explain **what** happened.

Traces, when added later, explain **where** time was spent across services.