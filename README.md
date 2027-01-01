# AMP Command Center

A zero-dependency web portal for managing a **CubeCoders AMP** webserver with **role-based editorial accounts**, **request workflows**, a **Modrinth & Steam Workshop mod browser**, a **file manager & config editor**, **instance analytics**, and a **mobile-friendly responsive UI**.

- **Public Repository:** https://github.com/MrRaptR/amp-command-center
- **Production Stack:** Cloudflare Workers + Static Assets + D1 (or standalone local Node.js 20+)

---

## Core Features

- **AMP Webserver Proxy (`Live` & `Demo Sandbox` modes):** Proxies all CubeCoders AMP requests server-side so there are no CORS issues and AMP admin credentials never reach Editor or Viewer accounts. Starts in an interactive Demo Sandbox until you connect a live AMP ADS instance.
- **Create & Delete Instances (with Short `*.domain.com` Domains):**
  - Searchable dropdown powered by AMP's live **403-game** catalog with editable shortened subdomains (e.g., `mc.domain.com`, `bedrock.domain.com`, `exiles.domain.com`, `val.domain.com`, `pal.domain.com`, `satis.domain.com`).
  - Admin-only **Delete Instance** stops the server first (blocks `ADS01`), requires typing the instance name to confirm, cleans up caches/assignments, and optionally removes that instance's explicit Cloudflare DNS record while protecting shared/reserved records (`domain.com`, `*.domain.com`, `amp`, `portal`, `hub`, `play`, etc.).
- **Plugins & Mods Tab (Modrinth + Steam Workshop):**
  - **Modrinth (Minecraft):** Browse and install **Plugins** (Paper, Spigot, Purpur, Bukkit, Velocity, BungeeCord) and **Mods** (Fabric, Forge, NeoForge, Quilt) directly into `/plugins` or `/mods` via chunked `.jar` uploads (15 MB web-install cap, strict `*.modrinth.com` HTTPS allowlist), with Enable/Disable (`.disabled`) and Remove actions.
  - **Steam Workshop (Workshop-Based Games):** Supports Conan Exiles (`440900`), ARK, Project Zomboid, Garry's Mod, DayZ, Arma 3, Rust, Space Engineers, Unturned, tModLoader, Don't Starve Together, Barotrauma, Valheim, and 7 Days to Die. Search by name, numeric ID, or Workshop URL; batch-paste IDs directly into AMP's `steamcmdplugin.SteamWorkshop.WorkshopItemIDs`; trigger one-click **Update & Download Mods**; and copy Conan Exiles `.pak` paths for load order.
- **Accounts, Self-Signup & Request Workflows:**
  - Clean sign-in screen with no hardcoded starter account buttons; self-registration (`POST /api/auth/register`) creates **viewer-only** accounts (`instances:view`, `analytics:view`).
  - **Viewer → Editor** upgrade requests (duplicate-protected) and **Editor → Admin** new instance requests (full 403-game catalog + proposed short domain + notes).
  - **My Requests** modal for viewers/editors and an **Admin `Accounts → Requests` queue** with live pending badges, customizable permissions, and one-click deploy/deny.
  - Granular server-side RBAC and built-in **Audit Log**.
- **Integrated File Manager & Code Editor:** Browse, upload, download, create, rename, delete, and edit configs with line numbers, wrap toggle, unsaved badge, revert, and `Ctrl+S` save.
- **Analytics & Usage Tab:** Fleet KPIs, real disk usage & uptime, accurate `Sleeping` status mapping, status distribution donut, comparison bars, interactive SVG charts (`1H`, `6H`, `24H`, `7D`), CSV export, and live auto-refresh.
- **Mobile-Friendly UI:** Safe-area aware layout with zero horizontal overflow down to 360px phones, slide-out navigation drawer with backdrop & scroll lock, `16px` mobile inputs (prevents iOS auto-zoom), larger touch targets, always-visible file actions on touch, stacked console logs, and an auto-scrolling editor.

---

## How to Build & Self-Host This Project

This project has **zero runtime npm dependencies** and **no build/bundler step** — `public/` is plain HTML, CSS, and ES modules. You can run it locally with Node.js in under two minutes or deploy it to **Cloudflare Workers + D1**.

### Prerequisites
- **Node.js `>= 20.0.0`** (required for local hosting, tests, and sanitizer scripts).
- **CubeCoders AMP** ADS instance (optional — Demo Sandbox works without AMP).
- **Cloudflare account + Wrangler CLI** (optional — only for Cloudflare Workers + D1 hosting).
- **GitHub CLI (`gh`)** (optional — only if using `scripts/publish-to-git.mjs` to push sanitized snapshots).

### 1. Clone & Customize Placeholders
```bash
git clone https://github.com/MrRaptR/amp-command-center.git
cd amp-command-center
```
There is no `npm install` required.

If you plan to use your own domain for short game join links (e.g., `mc.domain.com`, `val.domain.com`), replace `domain.com` in `public/js/modals.js` (`SHORT_DOMAIN_MAP` / `RESERVED_SUBDOMAINS`), `src/ampClient.mjs`, and `worker/index.js`.

**Before starting or deploying for the first time**, replace the `CHANGE_ME_*_PASSWORD` bootstrap placeholders in `src/store.mjs` (local Node) and `worker/index.js` (Cloudflare D1) with your own strong passwords. Once the first run seeds `data/store.json` or D1 `users`, editing those files will not overwrite existing accounts.

### 2. Option A — Run Locally with Node.js
```bash
npm start
# Or auto-reload while developing:
npm run dev
```
Open **`http://127.0.0.1:4170`**.

Optional environment variables:
- `PORT` — listening port (default `4170`)
- `HOST` — bind address (default `127.0.0.1`)

Local state is saved in `data/store.json` (gitignored).

### 3. Option B — Deploy to Cloudflare Workers + D1

1. **Sign in to Cloudflare & create the D1 database:**
   ```bash
   npx wrangler login
   npx wrangler d1 create amp-portal-db
   ```
   Copy the returned `database_id`.

2. **Update `wrangler.jsonc`:**
   Open `wrangler.jsonc` and replace `YOUR_D1_DATABASE_ID` with your new `database_id` (and adjust `name` / `database_name` if desired). Keep `YOUR_D1_DATABASE_ID` masked if committing to a public repository.

3. **Create the D1 table schema:**
   `worker/index.js` seeds initial rows on the first request but does not auto-create tables. Save the SQL below to `schema.sql` and apply it with `npx wrangler d1 execute amp-portal-db --remote --file=schema.sql`:
   ```sql
   -- Core tables required by worker/index.js
   CREATE TABLE IF NOT EXISTS amp_config (
     id INTEGER PRIMARY KEY,
     mode TEXT NOT NULL DEFAULT 'demo',
     base_url TEXT DEFAULT '',
     username TEXT DEFAULT '',
     password TEXT DEFAULT '',
     remember_me INTEGER NOT NULL DEFAULT 1,
     allow_insecure_tls INTEGER NOT NULL DEFAULT 0,
     last_status TEXT DEFAULT 'unconfigured',
     last_tested_at TEXT
   );
   CREATE TABLE IF NOT EXISTS users (
     id TEXT PRIMARY KEY,
     username TEXT UNIQUE NOT NULL,
     display_name TEXT NOT NULL,
     email TEXT DEFAULT '',
     role TEXT NOT NULL DEFAULT 'viewer',
     password_hash TEXT NOT NULL,
     active INTEGER NOT NULL DEFAULT 1,
     allowed_instances TEXT NOT NULL DEFAULT '[]',
     permissions TEXT NOT NULL DEFAULT '[]',
     must_change_password INTEGER NOT NULL DEFAULT 0,
     last_login_at TEXT,
     created_at TEXT NOT NULL
   );
   CREATE TABLE IF NOT EXISTS sessions (
     token_hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL
   );
   CREATE TABLE IF NOT EXISTS audit_log (
     id TEXT PRIMARY KEY,
     timestamp TEXT NOT NULL,
     actor TEXT NOT NULL,
     action TEXT NOT NULL,
     target TEXT NOT NULL,
     detail TEXT DEFAULT '',
     mode TEXT NOT NULL DEFAULT 'demo'
   );
   CREATE TABLE IF NOT EXISTS demo_instances (
     id TEXT PRIMARY KEY,
     data TEXT NOT NULL
   );
   CREATE TABLE IF NOT EXISTS demo_files (
     instance_id TEXT NOT NULL,
     path TEXT NOT NULL,
     is_dir INTEGER NOT NULL DEFAULT 0,
     content TEXT DEFAULT '',
     modified_at TEXT NOT NULL,
     PRIMARY KEY (instance_id, path)
   );

   -- Optional tables for extended Worker deployments (caching, domains, requests, Steam Workshop)
   CREATE TABLE IF NOT EXISTS disk_cache (
     instance_id TEXT PRIMARY KEY,
     used_bytes INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE TABLE IF NOT EXISTS live_cache (
     id INTEGER PRIMARY KEY,
     instances_json TEXT NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE TABLE IF NOT EXISTS instance_domains (
     instance_id TEXT PRIMARY KEY,
     hostname TEXT NOT NULL,
     game_port INTEGER DEFAULT 0,
     created_at TEXT NOT NULL
   );
   CREATE TABLE IF NOT EXISTS portal_requests (
     id TEXT PRIMARY KEY,
     type TEXT NOT NULL,
     requester_id TEXT NOT NULL,
     requester_username TEXT NOT NULL,
     requester_name TEXT NOT NULL,
     status TEXT NOT NULL,
     payload TEXT NOT NULL,
     admin_note TEXT DEFAULT '',
     reviewed_by TEXT DEFAULT '',
     created_at TEXT NOT NULL,
     reviewed_at TEXT DEFAULT ''
   );
   CREATE TABLE IF NOT EXISTS workshop_mods (
     instance_id TEXT PRIMARY KEY,
     mod_ids TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   ```

4. **Set optional Cloudflare DNS secret (`CF_DNS_TOKEN`):**
   To let the portal auto-create and auto-delete explicit DNS records when you add/remove instances, create a **scoped Cloudflare API Token** with only **`Zone → DNS → Edit`** on `domain.com` and bind it:
   ```bash
   npx wrangler secret put CF_DNS_TOKEN
   ```

5. **Deploy & attach a custom domain:**
   ```bash
   npx wrangler deploy
   ```
   Then attach `portal.domain.com` under **Workers & Pages → `<your-worker>` → Settings → Domains & Routes**.

   > **Worker parity note:** The sanitized `worker/index.js` in this repo is the baseline Worker covering auth, AMP config, instances/power/console, file manager, analytics, users, and audit logs. Extended features (Modrinth, Steam Workshop, self-registration, request queue, and Create/Delete Instance APIs) live on the extended Worker deployment — port or sync those routes into your `worker/index.js` if deploying from a fresh clone.

6. **Optional — Auto-Deploy a Staging Portal from `testing`:** See **Testing & Quarantine Room Git Workflow** below for CI secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `TESTING_D1_DATABASE_ID`, and optional variable `TESTING_WORKER_NAME`).

### 4. DNS Setup for Game Join Links (`*.domain.com`)
- Point `portal.domain.com` to your Cloudflare Worker (**Proxied / orange cloud**).
- Point your wildcard **`*.domain.com`** (and explicit game records like `mc.domain.com`, `exiles.domain.com`) to your game host's public IP (e.g., `198.51.100.10`) as **DNS Only (grey cloud)** — Cloudflare's proxy only handles HTTP/HTTPS, not raw TCP/UDP game traffic.
- Forward required game server ports on your router/firewall.

### 5. First-Time Sign-In & Connecting Live AMP
1. Open your portal (`http://127.0.0.1:4170` or `https://portal.domain.com`).
2. Sign in as `admin` using the password you set in **Step 1** (or literal `CHANGE_ME_ADMIN_PASSWORD` if left unchanged), then update it via the sidebar **Password** button.
3. Click **Connect AMP** / **Connection Settings**.
4. Enter your AMP ADS URL (e.g., `https://amp.domain.com`), AMP username, and password (plus a 2FA code if enabled).
5. Click **Test Connection**, switch **Operating Mode** to **Live AMP Webserver**, and click **Save Settings**.

### Useful `npm` Commands
| Command | What it does |
| --- | --- |
| `npm start` | Run local Node server on `http://127.0.0.1:4170` |
| `npm run dev` | Run local server with `--watch` auto-reload |
| `npm test` | Run syntax, JSON, export, HTML, and auth smoke tests (`scripts/run-tests.mjs`) |
| `npm run quarantine:check` | Scan repo for sensitive info, IDs, IPs, and tokens |
| `npm run quarantine:dry-run` | Scrub into `.quarantine/staging/`, run tests, and leak-check without pushing |
| `npm run testing:push` | Push sanitized snapshot to GitHub `testing` branch |
| `npm run quarantine:push` | Push sanitized snapshot to GitHub `quarantine` branch |
| `npm run readme:features` | Update `Recent Major Features` from recent Git commits |

---

## Troubleshooting

- **AMP `Session.Exists` / `401` / `403` errors:** Newer AMP builds require the `Authorization: Bearer <sessionID>` header alongside `SESSIONID` in the JSON body. Make sure any reverse proxy in front of `https://amp.domain.com` does not strip the `Authorization` header, and use a dedicated AMP account without interactive 2FA prompts for polling.
- **Game clients can't connect to `mc.domain.com` / `val.domain.com`:** Game traffic requires **DNS Only (grey cloud)** `A` records pointing to your host IP (never orange-cloud proxied), plus router port forwarding. Note `amp`, `portal`, `hub`, `www`, `mail`, `api`, `ns1`, and `ns2` are reserved and protected.
- **Modrinth `.jar` uploaded but doesn't load:** Vanilla Minecraft cannot load plugins or mods. Switch the AMP instance to **Paper/Purpur/Spigot** for `/plugins` or **Fabric/Forge/NeoForge/Quilt** for `/mods` (matching the version selected in the modal), then restart. Web installs are capped at **15 MB**; upload larger packs via SFTP.
- **Conan Exiles mods download but aren't active in-game:** Adding IDs to `steamcmdplugin.SteamWorkshop.WorkshopItemIDs` and clicking **Update & Download Mods** downloads `.pak` files to `ConanSandbox/Mods/`. Click **Copy .pak Paths** in the portal, paste them in required load order (`<workshop_id>/<file>.pak`) into AMP's *Mods List*, save, and restart.
- **`CF_DNS_TOKEN` fails with `403`:** Confirm you created a scoped **API Token** (not Global API Key) with `Zone → DNS → Edit` restricted to `domain.com`, bound as a Worker secret.
- **Quarantine Gate fails in local or CI checks:** Copy `.quarantine-rules.example.json` to gitignored `.quarantine-rules.local.json` and define replacements for your real domain, IPs, and IDs. On GitHub, add newline-separated regexes to the encrypted **`QUARANTINE_DENY_PATTERNS`** secret.

---

## Testing & Quarantine Room Git Workflow *(For Contributors & Fork Maintainers)*

> **Privacy & Security Guarantee:** Every change passes through the **Quarantine Room** scrubber to strip sensitive information (personal domains → `domain.com`, private IDs, IPs, emails, tokens, and passwords) on **both the `testing` and `main` branches** before it is sent to GitHub — and both branches enforce the **Quarantine Gate** + **Testing CI** via branch protection.

```text
local edits (testing branch)
  -> Quarantine sanitizer (strips personal domains/IDs/secrets -> domain.com)
  -> Auto-update README Recent Major Features
  -> Automated tests (scripts/run-tests.mjs)
  -> GitHub `testing` branch (Quarantine Gate + Testing CI must pass green)
  -> Pull Request -> `main` (protected — requires both checks green)
```

1. **Local private rules (never committed):** Copy `.quarantine-rules.example.json` to `.quarantine-rules.local.json` (gitignored) and list your real domain/IDs to scrub to `domain.com` and placeholders.
2. **Test & dry-run locally:** Run `npm test` and `npm run quarantine:dry-run`.
3. **Push sanitized work to `testing` (default — direct pushes to `main` are blocked):**
   ```bash
   node scripts/publish-to-git.mjs --message "feat: Describe your change"
   ```
   Set `GITHUB_REPO=your-user/your-repo` (and optional `GH_BIN`) if pushing to a fork. Pass `--promote` when ready to open a Pull Request from **`testing` → `main`**.
4. **Automated GitHub Actions:**
   - **Quarantine Gate** (`.github/workflows/quarantine-gate.yml`): blocks leaks on `testing`, `quarantine`, `main`, and PRs (supports `QUARANTINE_DENY_PATTERNS`).
   - **Testing CI** (`.github/workflows/testing-ci.yml`): runs `scripts/run-tests.mjs` on pushes and PRs.
   - **Auto-Update README Major Features** (`.github/workflows/auto-readme-features.yml`): any commit prefixed with `feat:`, `feature:`, `major:`, `security:`, or `perf:` (or passed via `--feature "..."` to `publish-to-git.mjs`) is automatically prepended to **Recent Major Features** below (deduplicated, capped at 15 entries). On protected `main`, if any entries are still missing after a merge, the workflow opens an automated Pull Request (`auto/readme-features`) instead of pushing directly to `main`.

---

## Recent Major Features

<!-- AUTO_FEATURES_START -->
- **2027-01-01** — Add Copy button to Delete Instance confirmation modal
- **2027-01-01** — Move Demo toggle to single-click topbar slider
- **2027-01-01** — Add admin per-session Demo Sandbox toggle
- **2027-01-01** — Enforce Quarantine Gate on testing PRs and testportal deploy
- **2027-01-01** — Add testportal staging environment badge and auto-deploy workflow
- **2027-01-01** — Add testing portal badge and auto-deploy workflow
- **2027-01-01** — Add testing branch workflow and automated CI suite
- **2027-01-01** — Auto-update README with major features
- **2027-01-01** — Quarantine Room sanitizer pipeline & automated GitHub Actions leak gate
- **2027-01-01** — Admin Delete Instance with type-to-confirm safety lock and protected DNS cleanup
- **2027-01-01** — Mobile-friendly responsive layout (100dvh, safe areas, backdrop drawer, 16px inputs)
- **2027-01-01** — Viewer-to-Editor upgrade requests & Editor-to-Admin instance creation queue
- **2027-01-01** — Self-service viewer-only account registration (starter account buttons removed)
- **2027-01-01** — Steam Workshop browser & quick Mod ID manager for Conan Exiles and Workshop games
- **2027-01-01** — Modrinth browser & chunked `.jar` installer for Minecraft plugins and mods
<!-- AUTO_FEATURES_END -->
