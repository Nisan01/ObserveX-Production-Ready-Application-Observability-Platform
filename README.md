<div align="center">

# 🔭 ObserveX

### A full-stack observability platform for a real web application

**Metrics · Logs · Dashboards · Alerts, one `docker compose up` away**

![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![Prometheus](https://img.shields.io/badge/Prometheus-metrics-E6522C?logo=prometheus&logoColor=white)
![Grafana](https://img.shields.io/badge/Grafana-dashboards-F46800?logo=grafana&logoColor=white)
![Loki](https://img.shields.io/badge/Loki-logs-F5A800?logo=grafana&logoColor=white)
![Alertmanager](https://img.shields.io/badge/Alertmanager-Slack-4A154B?logo=slack&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=nodedotjs&logoColor=white)
![MySQL](https://img.shields.io/badge/MySQL-8.0-4479A1?logo=mysql&logoColor=white)

</div>

---

## 📖 What is this project?

ObserveX is a small **bike-store web application** (React frontend, Node.js API, MySQL database) wrapped in a complete **monitoring and observability stack**. It exists to show (and let you practise) what a DevOps / SRE engineer does when a website misbehaves at 2 a.m.:

| Question you must answer fast | Tool in this repo |
|---|---|
| *Is anything down?* | Service Status row, Prometheus `up` |
| *How bad is it? Who is affected?* | Error-rate and latency panels |
| *Which endpoint is failing?* | 5xx / 4xx by route |
| *Why?* | Logs in Loki (backend, MySQL, nginx) |
| *Who needs to know?* | Alertmanager → Slack (warning vs critical) |
| *Can I reproduce it?* | `chaos.js` incident simulator |

> [!IMPORTANT]
> **Is it "production-ready"?** It uses production-style *patterns* (health checks, restart policies, persistent volumes, provisioned dashboards-as-code, alert rules with severities, secrets kept out of Git), but it is a **single-host reference and learning platform**, not a hardened production deployment. Read [Production hardening checklist](#-production-hardening-checklist) before putting real users on it.

---

## 📑 Table of contents

1. [Architecture](#-architecture)
2. [Repository layout](#-repository-layout)
3. [Services & startup order](#-services--startup-order)
4. [Quick start](#-quick-start)
5. [URLs & default credentials](#-urls--default-credentials)
6. [The application (frontend & backend)](#-the-application)
7. [Prometheus & custom metrics](#-prometheus--custom-metrics)
8. [Exporters](#-exporters)
9. [Logs: Alloy + Loki](#-logs-alloy--loki)
10. [Grafana: provisioning & dashboards](#-grafana-provisioning--dashboards-as-code)
11. [Reading the dashboard](#-reading-the-dashboard)
12. [Alerting](#-alerting)
13. [Load & chaos testing](#-load--chaos-testing)
14. [Issues we hit and how we fixed them](#-issues-we-hit-and-how-we-fixed-them)
15. [Recommended observability review order](#-recommended-observability-review-order)
16. [The 2 a.m. playbook](#-the-2-am-playbook)
17. [Production hardening checklist](#-production-hardening-checklist)
18. [Using this in your own project](#-using-this-in-your-own-project)
19. [Troubleshooting](#-troubleshooting)

---

## 🏗 Architecture

```mermaid
flowchart TB
    user(["👤 Browser"])

    subgraph APP["Application"]
        fe["Frontend<br/>React + Nginx<br/>:5173"]
        be["Backend<br/>Node.js + Express<br/>:3001"]
        db[("MySQL 8.0<br/>:3306")]
    end

    subgraph METRICS["Metrics"]
        prom["Prometheus<br/>:9090"]
        ne["Node Exporter<br/>:9100"]
        me["MySQLd Exporter<br/>:9104"]
        nx["Nginx Exporter<br/>:9113"]
    end

    subgraph LOGS["Logs"]
        alloy["Grafana Alloy<br/>(Docker socket)"]
        loki["Loki<br/>:3100"]
    end

    subgraph ALERTS["Alerting"]
        am["Alertmanager<br/>:9093"]
        slack(["💬 Slack channels"])
    end

    graf["Grafana<br/>:3000"]

    user --> fe
    fe -- "/api/*" --> be
    be --> db

    be -- "/api/metrics" --> prom
    ne --> prom
    me -. "reads status" .-> db
    me --> prom
    nx -. "reads /nginx_status" .-> fe
    nx --> prom

    fe -. "container logs" .-> alloy
    be -. "container logs" .-> alloy
    db -. "container logs" .-> alloy
    alloy --> loki

    prom -- "alert rules fire" --> am
    am --> slack

    prom --> graf
    loki --> graf
```

**Two data paths feed Grafana**

| Path | What flows | Question it answers |
|---|---|---|
| **Metrics** (Prometheus) | Numbers over time, scraped every 15 s | *How many? How fast? How full?* |
| **Logs** (Alloy → Loki) | Text lines from every container | *What exactly happened?* |

**Request flow**

```text
User → Nginx (serves React) → /api/* proxied to backend:3001 → MySQL
                                   │
                                   └─ /api/metrics ← scraped by Prometheus every 15 s
```

---

## 📂 Repository layout

```text
.
├── docker-compose.yml              # Defines and wires every service
├── .env.example                    # Template for the secrets you must create (.env)
├── app/
│   ├── frontend/                   # React + Vite UI, served by Nginx
│   │   ├── nginx.conf              #   reverse proxy /api/*, /nginx_status
│   │   └── src/                    #   components, pages, api.js
│   └── backend/                    # Node.js + Express API
│       └── src/
│           ├── server.js           #   routes, metrics, error simulation
│           ├── config.js           #   env-based configuration
│           ├── db.js               #   MySQL pool + table/user setup
│           ├── loadtest.js         #   simple sequential load generator
│           └── chaos.js            #   incident simulator (spike, db-pressure, ...)
├── prometheus/
│   ├── prometheus.yml              # scrape jobs + Alertmanager wiring
│   └── alert_rules.yml             # alert definitions
├── alertmanager/
│   └── alertmanager.yml            # routing, grouping, Slack receivers
├── alloy/config.alloy              # log discovery + label extraction
├── loki/loki-config.yml            # log storage
└── grafana/
    ├── provisioning/
    │   ├── datasources/ds.yaml     # Prometheus + Loki data sources
    │   └── dashboards/provision.yaml  # tells Grafana to load dashboard files
    └── dashboards/
        └── multi-service-dashboard.json   # the dashboard (source of truth)
```

| Path | What it does |
|---|---|
| `docker-compose.yml` | Starts all containers, networks, volumes and secrets |
| `app/frontend/` | The bike-store UI; Nginx serves it and proxies the API |
| `app/backend/src/server.js` | API routes, Prometheus metrics, **simulated failures** |
| `app/backend/src/chaos.js` | Generates realistic bad days to practise on |
| `prometheus/prometheus.yml` | *What* to scrape and *where* to send alerts |
| `prometheus/alert_rules.yml` | *When* something counts as wrong |
| `alertmanager/alertmanager.yml` | *Who* hears about it, bundled and rate-limited |
| `alloy/config.alloy` | Collects every container's logs and adds useful labels |
| `loki/loki-config.yml` | Where and how logs are stored |
| `grafana/dashboards/*.json` | The dashboard, version-controlled |

---

## 🚦 Services & startup order

| Service | Container | Port | Purpose |
|---|---|---|---|
| Frontend | `observex-frontend` | 5173 | React UI + Nginx reverse proxy |
| Backend | `observex-backend` | 3001 | Express API, metrics |
| MySQL | `observex-mysql` | 3306 | Database (health-checked) |
| MySQLd Exporter | `mysqld-exporter` | 9104 | MySQL metrics |
| Node Exporter | `node_exporter` | 9100 | Host CPU / memory / disk |
| Nginx Exporter | `nginx_prometheus_exporter` | 9113 | Nginx connection metrics |
| Prometheus | `prometheus` | 9090 | Metrics storage + alert rules |
| Alertmanager | `alertmanager` | 9093 | Alert routing to Slack |
| Loki | `loki` | 3100 | Log storage |
| Alloy | `alloy` | n/a | Log collector (reads Docker socket) |
| Grafana | `grafana` | 3000 | Dashboards |
| Load test | `observex-loadtest` | n/a | Optional, profile `loadtest` |

```mermaid
flowchart LR
    mysql["1 · MySQL<br/>starts, health check passes"] --> backend["2 · Backend<br/>creates tables + exporter user"]
    backend --> frontend["3 · Frontend<br/>proxies /api to backend"]
    mysql --> mexp["MySQLd Exporter"]
    nexp["Node Exporter"] --> prom["4 · Prometheus"]
    loki["Loki"] --> alloy["Alloy"]
    prom --> grafana["5 · Grafana"]
    loki --> grafana
```

Compose enforces the important ones with `depends_on`: **backend waits for a healthy MySQL**, and Grafana waits for Prometheus and Loki. All long-running services use `restart: unless-stopped`, so a crashed container comes back by itself (a container you stopped by hand stays stopped).

> [!NOTE]
> The backend creates the `exporter` MySQL user on startup. Until the backend has started once, the MySQL exporter may report `mysql_up 0`.

---

## ⚡ Quick start

**Requirements:** Docker with Compose v2 (recent), ~4 GB free RAM, and these ports free: `3000 3001 3100 3306 5173 9090 9093 9100 9104 9113`.

```bash
# 1. Clone
git clone <your-repo-url> observex && cd observex

# 2. Create your secrets file from the template (see "Alerting" for Slack webhooks)
cp .env.example .env
#    edit .env and paste your three Slack webhook URLs
#    (no Slack? leave the placeholders; everything starts, only Slack delivery fails)

# 3. Build and start everything
docker compose up -d --build

# 4. Check it
docker compose ps
```

Open **http://localhost:5173** (the app) and **http://localhost:3000** (Grafana, `admin` / `admin`).

**Everyday commands**

```bash
docker compose ps                         # what is running / healthy
docker compose logs -f backend            # follow one service's logs
docker compose logs --since 15m backend   # last 15 minutes
docker compose restart grafana            # restart one service
docker compose down                       # stop the stack, KEEP data
docker compose down -v                    # stop and DELETE all volumes (MySQL, Loki, Grafana, Prometheus)
```

> [!WARNING]
> `docker compose down -v` deletes the database, all metric history and all logs.

**Reload Prometheus config without a restart or losing data**

```bash
docker kill -s HUP prometheus
```

---

## 🔗 URLs & default credentials

| What | URL |
|---|---|
| 🛍 Frontend (the app) | http://localhost:5173 |
| 🔌 Backend API | http://localhost:3001 |
| 📈 Prometheus | http://localhost:9090 |
| 🚨 Prometheus alerts | http://localhost:9090/alerts |
| 🎯 Prometheus targets | http://localhost:9090/targets |
| 🔔 Alertmanager | http://localhost:9093 |
| 📊 Grafana | http://localhost:3000 |
| 🪵 Loki (API) | http://localhost:3100/ready |
| 🖥 Node Exporter | http://localhost:9100/metrics |
| 🗄 MySQL Exporter | http://localhost:9104/metrics |
| 🌐 Nginx Exporter | http://localhost:9113/metrics |

| Service | Credentials (demo only) |
|---|---|
| Grafana | `admin` / `admin` |
| MySQL | `root` / `observex_password`, database `observex` |

> [!CAUTION]
> These are **local demo credentials** hard-coded in `docker-compose.yml`. Change every one of them before exposing the stack to a network.

---

## 🛍 The application

### Frontend (`app/frontend`)

A bike-store UI built with **React, Vite, Tailwind CSS, Framer Motion and Lucide icons**. It lists bikes, has a cart drawer and places orders. **Nginx** serves the compiled files and:

- proxies `/api/*` → `backend:3001`
- exposes `/nginx_status` (restricted to the Docker network) for the Nginx exporter

```bash
cd app/frontend && npm install && npm run dev     # local development
npm run build                                      # production build
```

### Backend (`app/backend`)

An **Express** API with a **mysql2** connection pool (limit **10** connections) and **prom-client** metrics.

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/health` | GET | Checks the database (`SELECT 1`) |
| `/api/stats` | GET | Total orders, revenue, users |
| `/api/orders` | GET | Lists **all** orders (no pagination, see hardening) |
| `/api/orders` | POST | Places an order (validates the payload → `400` if invalid) |
| `/api/orders/random` | POST | Random outcome generator for test traffic |
| `/api/metrics` | GET | Prometheus metrics |

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3001` | Listening port |
| `DB_HOST` / `DB_PORT` | `localhost` / `3306` | MySQL address (`mysql` in Compose) |
| `DB_USER` / `DB_PASSWORD` | `root` / `observex_password` | Credentials |
| `DB_NAME` | `observex` | Database |
| `ERROR_RATE` | `0.72` | **Probability that a request is failed on purpose** |

### 🎲 Simulated failures (important)

To give the dashboard something to show, a middleware fails a share of API requests before they reach any handler: about **60 % become `500 Internal Server Error`** and **40 % become `404 Not Found`**. `/api/metrics` and `/api/health` are exempt so monitoring itself keeps working.

With the default `ERROR_RATE=0.72`, roughly **72 % of requests fail** (≈ 43 % are 5xx). That is great for demos but useless as a realistic baseline. For practice drills set:

```yaml
# docker-compose.yml → backend → environment
ERROR_RATE: "0.02"
```

```bash
docker compose up -d backend
```

---

## 📈 Prometheus & custom metrics

Config: `prometheus/prometheus.yml`. Scrape interval **15 s**, 15-day retention, history stored in the `prometheus_data` volume (it survives container re-creation).

| Job | Target | What it provides |
|---|---|---|
| `prometheus` | `prometheus:9090` | Prometheus' own health |
| `node` | `node-exporter:9100` | Host CPU, memory, disk, network |
| `nginx_exporter` | `nginx_prometheus_exporter:9113` | Nginx connections and request counts |
| `backend` | `observex-backend:3001` (path **`/api/metrics`**) | Application metrics |
| `mysql` | `mysqld-exporter:9104` | MySQL status and variables |
| `loki` | `loki:3100` | Loki's own metrics |
| `grafana` | `grafana:3000` | Grafana's own metrics |

It also loads `alert_rules.yml` and sends fired alerts to `alertmanager:9093`.

### Custom backend metrics

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `http_request_duration_seconds` | Histogram | `method`, `route`, `code` | Request latency + request count by status code. Buckets: `0.1 0.3 0.5 0.7 1 3 5 10` s |
| `app_errors_total` | Counter | n/a | Failures counted by the app (simulated errors and real DB errors) |
| `nodejs_*`, `process_*` | various | n/a | Default Node.js runtime metrics (event-loop lag, heap, GC, CPU) |

### Useful PromQL

```promql
# Is the target up? (1 = yes)
up

# Real traffic in requests/second (excludes Prometheus scraping itself)
sum(rate(http_request_duration_seconds_count{job="backend",route!="/api/metrics"}[5m]))

# 5xx error rate in percent
100 * sum(rate(http_request_duration_seconds_count{job="backend",code=~"5.."}[5m]))
    / sum(rate(http_request_duration_seconds_count{job="backend"}[5m]))

# 95th percentile latency
histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{job="backend"}[5m])))
```

> [!TIP]
> Inside Docker, targets are reached by **service/container name** (`observex-backend:3001`), never `localhost`. After any config change, open **/targets** and confirm every target is `UP`.

---

## 🧰 Exporters

An *exporter* translates something that has no `/metrics` endpoint into Prometheus format.

| Exporter | Watches | Key metrics |
|---|---|---|
| **Node Exporter** | The host machine | `node_cpu_seconds_total`, `node_memory_MemAvailable_bytes`, `node_filesystem_*` |
| **MySQLd Exporter** | MySQL | `mysql_up`, `mysql_global_status_threads_connected`, `mysql_global_status_slow_queries`, `mysql_global_variables_max_connections` |
| **Nginx Exporter** | Nginx `/nginx_status` | `nginx_up`, `nginx_connections_active`, `nginx_http_requests_total` |

The MySQL exporter logs in as a dedicated low-privilege `exporter` user (created automatically by the backend). The Nginx exporter reads `http://frontend/nginx_status`, which Nginx only allows from the Docker network.

---

## 🪵 Logs: Alloy + Loki

```mermaid
flowchart LR
    c["Every container's<br/>stdout / stderr"] --> a["Alloy<br/>discovers via Docker socket"]
    a --> p["loki.process<br/>extract levels"]
    p --> l["Loki"]
    l --> g["Grafana Explore / Logs panels"]
```

Alloy reads the Docker socket, so **any new container's logs are collected automatically**. It adds:

| Label | Value | Source |
|---|---|---|
| `job` | `docker` | fixed |
| `container` | e.g. `observex-mysql` | container name |
| `mysql_level` | `System` / `Note` / `Warning` / `ERROR` | parsed from MySQL's error log |
| `level` | `info` (2xx), `warn` (4xx), `error` (5xx) | derived from the nginx access-log status code |

Keep Loki labels **low-cardinality** (a few possible values). Never use user IDs, request IDs or timestamps as labels.

**MySQL logging.** MySQL's error log (startup, shutdown, warnings, errors, InnoDB, connection problems) is what ships to Loki; `--log-error-verbosity=3` includes warnings and notes. It does **not** log every SQL statement. The general query log is extremely noisy and is not used here.

### LogQL cheat sheet

```logql
{container="observex-mysql"}                                  # all MySQL events
{container="observex-mysql", mysql_level=~"ERROR|Warning"}    # problems only
{container="observex-frontend"}                               # nginx access log
{container="observex-frontend", level="error"}                # 5xx responses
{container="observex-frontend"} != "/nginx_status"            # hide exporter noise
{container="observex-backend"} |~ "(?i)error|ECONN"           # backend failures
sum by (mysql_level) (count_over_time({container="observex-mysql", mysql_level=~".+"}[5m]))   # metric query → Time series panel
```

> [!NOTE]
> Grafana 13 draws the `info` level **blue** and offers no green level; the Logs panel cannot be recoloured. For colour-coded status codes use a **Table** panel with value mappings.

---

## 📊 Grafana: provisioning & dashboards-as-code

Grafana is configured entirely from files (`grafana/provisioning/`):

- **Data sources**: `ds.yaml` → Prometheus `http://prometheus:9090`, Loki `http://loki:3100`
- **Dashboards**: `provision.yaml` → load every JSON file in `grafana/dashboards/`

The dashboard is **`ObserveX – Full-Stack Observability`** (uid `adhmvwsq`).

### How to change the dashboard (the rule: *the file is the source of truth*)

A provisioned dashboard is owned by its JSON file. Edits in the UI are *not* saved to the file, can't be saved over it, and **will be replaced by the file** at the next reload.

```mermaid
flowchart LR
    e["Edit in the Grafana UI<br/>(do NOT click Save)"] --> x["Dashboard → Export<br/>→ Export as code (JSON)"]
    x --> r["Overwrite grafana/dashboards/<br/>multi-service-dashboard.json"]
    r --> g["git commit"]
    g --> rs["docker compose restart grafana"]
```

Rules that avoid trouble:

1. **Always overwrite the same file name**: Git then keeps a clean history for it.
2. **Keep only one JSON file per dashboard.** Two files with the same `uid` conflict.
3. **Keep the `uid` in the file unchanged** (`metadata.name` = `adhmvwsq`). A different `uid` creates a second dashboard.
4. **Don't use "Save as"/"Save" in the UI** for this dashboard: that creates a separate, unprovisioned copy that blocks the file (`A dashboard with the same uid already exists`).
5. Exports contain noisy fields (`resourceVersion`, `generation`, timestamps); ignore them in diffs.

---

## 🧭 Reading the dashboard

Layout (top to bottom):

| Row | Panels | Use it to |
|---|---|---|
| **Service Status** | UP / DOWN per service | See at a glance if something is dead |
| **System Health** | CPU, Memory, Disk gauges | Spot host saturation |
| **Application Performance** | Total Errors, **Error Rate**, Request Rate | Judge impact |
| **Request Latency** | p95 and p99 | See how slow users' requests are |
| **NGINX / Web Traffic** | Request rate, connections | Front-door load |
| **Logs & Events** | Access Logs, Error Logs, Container logs, MySQL logs | Find the *why* |
| **Database Performance** | Active connections, Saturation, Slow queries | Check MySQL health |

### Errors: total, per second, or percent?

| Number | Meaning | Good for |
|---|---|---|
| **Total errors** | Count over the selected time range | A summary |
| **Errors per second** | Raw speed of failure | Almost nothing alone |
| **Error rate (%)** | Failed requests ÷ all requests | **The number to alert on** |

*100 errors/s out of 100 000 req/s is 0.1 %: fine. 100 errors/s out of 139 req/s is 72 %: an outage.* Always read errors **as a percentage**.

| 5xx error rate | Meaning |
|---|---|
| < 1 % | Normal |
| 1 to 5 % | Investigate (warning) |
| > 5 % for 5 min | Incident (critical) |

**5xx** = the server failed (our fault). **4xx** = the request was refused or not found (mostly the client: bots, bad input; the exception is a 404 on a route that should exist, which is our bug). A failed request is one that did **not** return what the user wanted; 5xx is the failure *we* are accountable for.

> [!NOTE]
> A 5xx means one request failed while the app kept running. A *crash* means the service stops answering at all: you will see **DOWN** in the Service Status row and `502` from Nginx.

### Request rate: what is "normal"?

There is no universal number; it depends on your site (5 req/min for an internal tool, thousands per second for a big shop). **Normal is whatever *your* system does on an ordinary day**, so build a baseline over a few days and watch for *change* (compare with the same time yesterday). A sudden **drop to zero** is often worse than a spike.

**Why you may see "4 requests per minute" with nobody using the app:** that is **Prometheus scraping `/api/metrics` every 15 s** (60 ÷ 15 = 4). The backend counts those scrapes as traffic. Filter them out with `route!="/api/metrics"`.

### Latency, p95 and p99

Latency is how long the **server takes to answer**. It is the same idea as *ping* in a game: high is bad. The metric is in **seconds** (`0.1` = 100 ms).

Line 100 requests up from fastest to slowest:

- **p95** = time that **95 %** of requests beat. The other **5 %** (the slowest 1 in 20) are slower.
- **p99** = time that **99 %** of requests beat. Only the slowest **1 %** are slower.

> Say it as: **"95 % of requests finish in *X* or less; 99 % finish in *Y* or less."**

Why not the average? One 10-second request barely moves the average, but that user is angry. Percentiles expose them.

| Reading | Meaning |
|---|---|
| p95 and p99 both rise | **Everyone** is slow → overload or slow database |
| Only p99 rises | A **few** requests are slow → one route or query |
| Both low and flat | Healthy |

Rough guide for an API: **< 300 ms good · 300 ms to 1 s watch · > 1 s users notice.**

**Why p95/p99 can look flat (e.g. exactly 0.095 and 0.099):** the histogram's smallest bucket is "0 to 0.1 s". If every request is faster than that, Prometheus can't tell 5 ms from 90 ms and just interpolates inside the bucket (0.95 × 0.1 and 0.99 × 0.1). Read it as "everything is under 100 ms". For finer detail add smaller buckets (`0.005, 0.01, 0.025, 0.05`) in `server.js`.

### Database panels

- **Active connections** flat at ~12 = the backend's **pool of 10** + exporter and system connections. It is capped by the pool, not by MySQL.
- **Connection saturation** = connections ÷ `max_connections` (151). 12/151 ≈ 8 % is healthy; worry above ~70 to 80 %.
- **Slow queries** stays 0 because MySQL's `long_query_time` is **10 s** by default; lower it (`--long-query-time=0.5`) to see more.
- **Blank gaps** in any graph mean *monitoring* was down (PC asleep, Prometheus stopped), not that the thing was idle.

---

## 🚨 Alerting

```mermaid
flowchart LR
    r["alert_rules.yml<br/>condition + for: duration"] --> p["Prometheus<br/>evaluates every 15 s"]
    p -- "fires after 'for'" --> am["Alertmanager<br/>group · deduplicate · route"]
    am -- "severity=warning" --> d["Slack: dev webhook"]
    am -- "severity=critical" --> o["Slack: on-call webhook"]
    am -- "no match" --> df["Slack: default webhook"]
```

**Prometheus decides *if* something is wrong. Alertmanager decides *who is told, how bundled, and how often*.**

### Alert rules (`prometheus/alert_rules.yml`)

| Alert | Fires when | For | Severity |
|---|---|---|---|
| `ServiceDown` | a scrape target is down (`up == 0`) | 1 m | critical |
| `MySQLDown` | `mysql_up == 0` | 1 m | critical |
| `High5xxErrorRate` | 5xx rate **> 5 %** | 5 m | critical |
| `Elevated5xxErrorRate` | 5xx rate **> 1 %** | 5 m | warning |
| `SlowResponses` | p95 latency **> 1 s** | 5 m | warning |
| `HighCPU` | CPU **> 85 %** | 10 m | warning |
| `HighMemory` | memory **> 90 %** | 10 m | warning |
| `MySQLConnectionsHigh` | connections **> 80 %** of max | 5 m | warning |

- `for:` means the condition must hold continuously for that long: short blips never page anyone. **A test that is shorter than `for:` will not fire anything.**
- Warning and critical are **separate rules**. At 10 % both are true, so **both fire** and both channels get a message. (To silence the warning while the critical is active, add an Alertmanager `inhibit_rules` entry with a shared label.)

### Alertmanager (`alertmanager/alertmanager.yml`)

| Setting | Meaning |
|---|---|
| `group_by: [alertname, severity]` | Alerts with the same name **and** severity are **bundled into one message** |
| `group_wait: 10s` | Wait 10 s before the **first** message of a new group (to bundle related alerts) |
| `group_interval: 1m` | After that, wait 1 min before an **update** when new alerts join the group |
| `repeat_interval: 30m` | Remind every 30 min if nothing changed and it's still firing |
| `resolve_timeout: 5m` | Fallback: auto-resolve alerts from senders that never send an end time (Prometheus does, so this rarely matters) |
| `routes` + `continue: false` | Alerts are matched **top to bottom**; after the first matching route, stop checking further routes **for that alert** |
| `send_resolved: true` | Also post a message when the problem is fixed |

Receivers can be anything Alertmanager supports: Slack, email, PagerDuty, Opsgenie, Teams, Telegram, Discord, AWS SNS, or a generic **webhook** (the way to reach services with no built-in support, e.g. Viber/WhatsApp, via a small bridge).

### 🔐 Slack secrets (never commit them)

Alertmanager **cannot read environment variables from its config file**. Instead the webhook URLs live in `.env` (git-ignored), Compose turns them into **Docker secrets**, and the config reads them with `api_url_file`:

```text
.env (ignored by Git)  →  docker-compose.yml `secrets:`  →  /run/secrets/<name> in the container  →  api_url_file in alertmanager.yml
```

Create the three webhooks in Slack (*Apps → Incoming Webhooks*), then in `.env`:

```env
SLACK_NOTIFICATION_API=https://hooks.slack.com/services/XXX/YYY/ZZZ
SLACK_DEV_NOTIFICATION_API=https://hooks.slack.com/services/XXX/YYY/ZZZ
SLACK_ONCALL_NOTIFICATION_API=https://hooks.slack.com/services/XXX/YYY/ZZZ
```

> [!IMPORTANT]
> - A Slack webhook is **bound to one channel**, chosen when it is created. The `channel:` lines in `alertmanager.yml` are ignored: whichever channel the webhook was made for is where the message appears. Make sure you are a member of each channel.
> - If a webhook ever leaks (commit, screenshot, chat), **revoke it in Slack and create a new one**. Deleting it from the file does not remove it from Git history.

### Test the alerts

```bash
# Validate files
docker compose exec prometheus promtool check rules /etc/prometheus/alert_rules.yml
docker compose exec alertmanager amtool check-config /etc/alertmanager/alertmanager.yml

# Real end-to-end test: >5 minutes of traffic so `for: 5m` is satisfied
node app/backend/src/chaos.js soak --duration 480
```

Watch **http://localhost:9090/alerts** (`Pending` → `Firing`) and **http://localhost:9093**. Stop the traffic and you will get **RESOLVED** messages.

---

## 🧪 Load & chaos testing

Two scripts live in `app/backend/src/`:

| Script | What it does |
|---|---|
| `loadtest.js` | 100 sequential order requests (Compose profile: `docker compose --profile loadtest up --build`) |
| **`chaos.js`** | **Incident simulator**: practise reading the dashboard under realistic problems |

```bash
node app/backend/src/chaos.js <scenario> [--url http://localhost:5173] [--duration 120] [--concurrency 30]
```

(Needs Node 18+ on your machine. The default target is the frontend on `:5173`, so Nginx metrics and access logs light up too.)

| Scenario | What it does | What you should see |
|---|---|---|
| `spike` | Ramp to 60 users, hold, drop | Request rate ↑, p95 ↑, Nginx connections ↑ |
| `db-pressure` | Seeds ~3 000 orders, then hammers `GET /api/orders` | DB connections cap at the pool size (10), latency ↑; the **app pool** is the bottleneck, not MySQL |
| `flood-404` | Bots probing non-existent paths | Wall of 404s in the access logs |
| `bad-payloads` | Invalid orders | Burst of `400`s |
| `soak` | Steady load for a long time (default 5 min) | Slow leaks: heap, event-loop lag; **long enough to fire alerts** |
| `drill` | Light steady load while *you* break something | Outage practice |
| `gameday` | Runs spike → flood → bad payloads → db-pressure | Several incidents on one dashboard |

**Outage drills** (run `drill` in one terminal, break things in another):

```bash
docker stop observex-mysql      # watch MySQL go DOWN, 500s climb, ECONNREFUSED in backend logs
docker start observex-mysql     # how long to recover?

docker stop observex-backend    # watch nginx return 502s, backend DOWN
docker start observex-backend
```

> [!TIP]
> Note the start time the script prints and set Grafana to that range. For realistic readings first set `ERROR_RATE: "0.02"`. `db-pressure` permanently adds ~3 000 rows (use `--rows 500` for less).

---

## 🛠 Issues we hit and how we fixed them

Real problems from building this. Worth reading before you hit them yourself.

| # | Symptom | Cause | Fix |
|---|---|---|---|
| 1 | MySQL logs in Grafana show only startup lines | MySQL's error log is quiet; query activity isn't logged by default | Query `{container="observex-mysql"}` with a wide time range; set `--log-error-verbosity=3` and extract `mysql_level` in Alloy |
| 2 | Alloy crash-loops: `unrecognized block name "stage.regexp"` | Wrong stage name | It is `stage.regex` in Alloy |
| 3 | Loki: `failed to flush … mkdir /fake: permission denied` (thousands of times) | The dev-build image `grafana/loki:main-ee18fc2` ignores `chunks_directory` and tries to write to `/`; data lived only in memory/WAL | Set `storage_config.object_store.filesystem.dir: /loki/chunks`. **Pin Loki to a stable release** |
| 4 | Nginx / API-error / latency panels show *No data* | Queries used `job="nginx"`, `job="api"`, and a metric that doesn't exist | Use the real job `nginx_exporter`, job `backend` and `http_request_duration_seconds` |
| 5 | Nginx 200 lines show blue `UNK`; green impossible | Grafana's log-level colours are fixed (info = blue); access logs had no level | Derive `level` from the status code in Alloy; use a Table panel for green |
| 6 | Deleted dashboard row keeps coming back | Dashboard is **provisioned**: the JSON file wins on reload | Change the file (export → overwrite → restart), not the UI |
| 7 | Two dashboards with the same title; can't delete one | Two provisioned dashboards from the same file under different `uid`s; Grafana refuses to delete provisioned dashboards | Park the file, restart, then restore it with the original `uid` |
| 8 | New file ignored: `A dashboard with the same uid already exists` | A UI-saved copy owns that `uid` | Delete the UI copy, keep the file's `uid`, restart Grafana |
| 9 | Metric history vanished after recreating containers | Prometheus had no volume | Added `prometheus_data:/prometheus` + 15-day retention |
| 10 | A crashed Prometheus/Grafana stayed down | No restart policy | `restart: unless-stopped` on every long-running service |
| 11 | Alertmanager can't use `.env` values | Alertmanager config doesn't expand env vars | Docker **secrets** from env + `api_url_file` |
| 12 | Test run produced no Slack alert | Test shorter than the rule's `for: 5m` | Run traffic longer than `for:` (`chaos.js soak --duration 480`) |
| 13 | Only the warning appeared in Slack | The critical message went to the on-call webhook's channel | Check that channel; webhooks are bound to one channel |
| 14 | "4 requests/min" with no users | Prometheus scraping `/api/metrics` | Filter `route!="/api/metrics"` |
| 15 | Error graphs show ~43 % / 72 % | The deliberate `ERROR_RATE=0.72` simulation | Lower `ERROR_RATE` for realistic drills |
| 16 | p95 and p99 flat at 0.095 / 0.099 | All requests fall in the first latency bucket | Add finer buckets (optional) |
| 17 | DB connections flat at 12 under load | Backend pool is capped at 10 | Expected: the pool queues requests; latency, not connections, rises |
| 18 | Grafana log timestamps look hours off | Grafana shows browser time, containers log UTC | Compare using the same timezone |

---

## 🧭 Recommended observability review order

When you open the dashboard, for a routine check or an incident, go **top to bottom, broad to narrow**:

1. **Service Status**: anything DOWN? (If Prometheus itself is down you'll see nothing: check `docker compose ps`.)
2. **Error rate (%)**: is the 5xx rate above 1 % / 5 %? Compare 5xx vs 4xx.
3. **Request rate**: spike, drop, or normal vs. yesterday?
4. **p95 / p99 latency**: everyone slow, or only a few?
5. **System Health**: CPU, memory, disk saturated?
6. **Database Performance**: connections, saturation, slow queries; is MySQL up?
7. **Logs**: Error Logs, backend errors, MySQL warnings: find the actual cause.
8. **What changed?**: recent deploy, restart, config change, traffic source.

---

## 🌙 The 2 a.m. playbook

### First 5 minutes

```mermaid
flowchart TD
    a(["🔔 Alert fires"]) --> b{"Service Status:<br/>anything DOWN?"}
    b -- yes --> c["docker compose ps · docker compose logs --since 15m SERVICE<br/>OOMKilled? disk full? restart it AFTER saving logs"]
    b -- no --> d{"5xx error rate high?"}
    d -- yes --> e["Which route? (5xx by route)<br/>→ backend + MySQL logs"]
    d -- no --> f{"Latency high?"}
    f -- yes --> g["DB saturation, slow queries,<br/>CPU / memory, traffic spike?"]
    f -- no --> h["Check for no-traffic, 4xx spike,<br/>or a monitoring gap"]
    e --> i["Recent change? roll back"]
    g --> i
    c --> i
```

Handy commands:

```bash
docker compose ps                                   # state and health
docker stats --no-stream                            # CPU / memory per container
docker compose logs --since 15m backend             # recent logs
docker inspect -f '{{.State.OOMKilled}} {{.State.ExitCode}}' observex-backend
docker events --since 30m --filter type=container   # starts / stops / ooms
df -h                                               # disk space on the host
```

### How to be a smart DevOps engineer

- **Capture before you fix.** Save logs and a dashboard screenshot *before* restarting: a restart erases the evidence.
- **Look at percentages, not counts.** Rates and ratios beat raw numbers.
- **Check what changed first.** Most incidents follow a deploy, config change or traffic shift.
- **Triage by impact:** are users affected? how many? is it getting worse? Fix the biggest impact first; roll back if unsure.
- **Alert on symptoms, not causes.** Page for "users see errors", not "CPU is 71 %". Every alert must have an action; delete alerts that make you say "so what?".
- **Use `for:` and severities.** Warnings go to a channel; only critical wakes a human.
- **Put the runbook in the alert.** Add `runbook` and dashboard links to alert annotations so the person at 2 a.m. doesn't have to remember.
- **Know your baseline.** "Normal" is your own history; compare to the same hour yesterday.
- **Practise.** Run `chaos.js gameday` and the outage drills when it isn't 2 a.m.
- **Test your monitoring.** Blank graph gaps and a dead Alertmanager are incidents too: alert on `up`.
- **Keep everything in Git** (dashboards, rules, configs) so changes are reviewable and reversible.
- **Write it down.** After each incident, record timeline, cause, fix and the alert/dashboard you wish you'd had.
- **Communicate early.** A short "investigating, impact X" message beats silence.

---

## 🔒 Production hardening checklist

ObserveX is a reference stack. Before real production use:

- [ ] Replace **all** default passwords (Grafana `admin/admin`, MySQL root) and move them to secrets
- [ ] **Do not publish** database, exporter, Prometheus, Loki and Alertmanager ports to the host
- [ ] Put Grafana and the app behind **TLS** and authentication (reverse proxy)
- [ ] **Pin every image tag**, especially Loki (currently a dev build), instead of `latest`
- [ ] Use a dedicated, least-privilege DB user for the backend (not `root`)
- [ ] Remove the **simulated failures** (`ERROR_RATE`) from real traffic
- [ ] Paginate `GET /api/orders` and add database indexes
- [ ] Run Prometheus/Loki with durable, backed-up storage (or a managed/remote-write backend), and test restores
- [ ] Run more than one instance of critical services; this stack is single-host
- [ ] Add an `inhibit_rules` entry and `runbook` annotations to alerts
- [ ] Add a "watchdog" alert so you notice when alerting itself breaks
- [ ] Set resource limits on containers; monitor disk usage and retention
- [ ] Restrict Alloy's Docker-socket access (it is mounted read-only, but still powerful)

---

## 🔁 Using this in your own project

1. **Expose metrics** from your app (for Node: `prom-client`; other languages have equivalents) at an HTTP path such as `/metrics`.
2. **Add a scrape job** in `prometheus/prometheus.yml` with your container name, port and `metrics_path`.
3. **Logs are automatic**: Alloy collects every container's stdout/stderr. Log to stdout and filter with `{container="your-container"}`.
4. **Add an exporter** for infrastructure you can't instrument (database, proxy, queue) and a scrape job for it.
5. **Update the alert rules** (`alert_rules.yml`): change job labels and metric names, keep the `severity` label (`warning` / `critical`) so routing works, and add a `description` annotation.
6. **Create your Slack webhooks**, fill `.env`, and change receiver names/channels in `alertmanager.yml`.
7. **Build or import dashboards** in Grafana, then export them into `grafana/dashboards/` (see the workflow above).
8. **Adapt the chaos script**: edit the endpoints in `chaos.js` to match your API, and practise.

Checklist for a clean start in a new environment: copy `.env.example` → `.env` · free the ports · `docker compose up -d --build` · open `/targets` and confirm everything is **UP** · open Grafana · run `chaos.js spike`.

---

## 🩺 Troubleshooting

| Problem | Check |
|---|---|
| `docker compose up` fails about secrets | Is `.env` present with all three `SLACK_*` variables? |
| Frontend unavailable | `docker compose logs frontend`; is port 5173 free? |
| API returns 404 for a real route | Nginx forwards `/api/*` to `backend:3001`; is the route in `server.js`? (Remember `ERROR_RATE` fakes 404s on purpose) |
| Backend can't reach MySQL | `docker compose logs mysql backend`; `DB_HOST=mysql`; wait for the health check |
| Prometheus target DOWN | `/targets`: service name, port, `metrics_path`; use container names, not `localhost` |
| Grafana "No data" | Test the query in **Explore**; check the data-source name and the `job` label; widen the time range |
| No logs in Loki | `docker compose logs alloy loki`; Alloy needs the Docker socket; Loki must be running |
| Loki "failed to flush" errors | See issue #3 above |
| No alert in Slack | `/alerts` state (Pending/Firing?), is the test longer than `for:`, `amtool check-config`, are you in the right Slack channel? |
| Dashboard edit "reverted" | The JSON file is the source of truth; see the workflow above |

**YAML rules:** use spaces (never tabs), quote strings that look like numbers, and re-check indentation after every edit. **Compose rules:** use service names for networking, health checks for readiness, named volumes for data, and keep secrets out of committed files.

---

<div align="center">

**Built to be broken, watched, and fixed.** 🔧📈🚨

</div>
