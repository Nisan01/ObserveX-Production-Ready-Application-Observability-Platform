# External-Facing Security Assessment — 182.93.78.65 (mail360.elitestockhouse.com.np)

**Date:** 2026-10-27
**Scope:** Single external HTTPS host (5553 verified open ports, 65530 scanned)
**Tester's tooling:** nmap 7.80, nuclei v3.11.1 (templates v10.5.1), curl
**Status of testing:** Passive recon only (no exploitation, no brute-force)

---

## 1. Summary of Discovery

```
PORT      STATE  SERVICE       VERSION
80/tcp    open   http          Varnish http accelerator / nginx front
443/tcp   open   ssl/https     nginx
8080/tcp  open   http          nginx
47381/tcp open   ssh           OpenSSH 8.7 (protocol 2.0)     ← non-standard port
```

- PTR record: `mail360.elitestockhouse.com.np`
- TLS certificate: **CloudFlare Origin Certificate** (SAN: `*.hamrokhelkud.com`, `hamrokhelkud.com`)
- Backend response headers: `Varnish 6.6` (via), `X-Powered-By: PHP/8.2.35`
- Detected tech: Laravel (Livewire, laravel-echo, Pusher.js) + custom CMS ("Bhitta CMS")
- Subdomain in bundle data: `2083.hamrokhelkud.com`

## 2. Key Findings

| # | Finding | Severity | Confidence | Evidence |
|---|---------|----------|------------|----------|
| 1 | Cross-tenant / repurposed infrastructure — CloudFlare Origin cert for `hamrokhelkud.com` served on host with `elitestockhouse.com.np` PTR | Info / Low | High | `openssl` / `nmap --script ssl-cert` output |
| 2 | Backend PHP version disclosure via `X-Powered-By: PHP/8.2.35` | Info / Low | High | HTTP response headers |
| 3 | Dev-artifact files publicly accessible: `/.DS_Store`, `/web.config`, `/.htaccess` | Low | High | HTTP `200` responses during manual probe |
| 4 | Open redirect on raw-IP vhost: `https://182.93.78.65//<host>/` → `Location: //<host>/` (protocol-relative redirect) | Medium (context-dependent) | Medium | `curl` header diff: raw IP redirects cross-host; canonical domain does not |
| 5 | CKFinder connector exposed at `/ckfinder/core/connector/php/connector.php` (returns `400`), `/ckfinder/config.php` returns `200` with empty body | Low | Medium | HTTP responses |
| 6 | HTTP server fingerprinting: Varnish 6.6 + nginx disclosed | Info | High | `Vary`, `Via`, `X-Varnish`, `Server: nginx` headers |

## 3. Test Matrix Executed

| Test | Payload | Result |
|------|---------|--------|
| phpinfo exposure | fuzzed common paths | ❌ Clean |
| File upload endpoints (pre-auth) | `/cms/upload`, `/admin/upload`, `/media/upload`, `/uploads/`, `/ckfinder/...` | Globally blocked (404 / 403) |
| LFI on `/preview/?page=` | `php://filter/convert.base64-encode/resource=/etc/passwd`, `../` traversal | No readable content — parameter appears filtered or non-file-based |
| Interactsh callback | — | Only scanner noise, not a real vulnerability |

## 4. Risk Assessment

- **HTTP / app layer:** well-maintained. Current PHP build, no signature-based findings, upload surface not exposed.
- **Infrastructure:** notable leakage of internal hosting details through the TLS certificate (`*.hamrokhelkud.com`), suggesting shared/multi-tenant origin.
- **Hygiene:** nginx-style canonicalization works correctly on the real hostname; residual dev artifacts should be removed.
- **Hardening indicators:** non-default SSH port suggests deliberate hardening.

## 5. Recommended Next Steps

1. Remove/protect `/.DS_Store`, `/web.config`, `/.htaccess` from being publicly served.
2. Re-run a focused scan for `2083.hamrokhelkud.com` (CMS host) — the CMS login was detected there and it may expose additional web surface not visible on the IPs tested so far.
3. Verify open-redirect on canonical domain before reporting; if confirming, report as "open redirect via leading double-slash" (a known nginx rewrite misconfiguration class).
4. Confirm engagement scope with the site owner, since PTR vs cert CN show two different organizations.
