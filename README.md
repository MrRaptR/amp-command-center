# AMP Command Center

A zero-dependency web portal for managing a **CubeCoders AMP** webserver with **role-based editorial accounts**, **request workflows**, a **built-in Modrinth & Steam Workshop mod browser**, a **file manager & config editor**, **instance analytics**, and a **mobile-friendly responsive UI**.

Production deployment runs on **Cloudflare Workers + Static Assets + D1** at **`https://portal.domain.com`**.

## Recent Major Features

<!-- AUTO_FEATURES_START -->
- **2027-01-01** — Quarantine Room sanitizer pipeline & automated GitHub Actions leak gate
- **2027-01-01** — Admin Delete Instance with type-to-confirm safety lock and protected DNS cleanup
- **2027-01-01** — Mobile-friendly responsive layout (100dvh, safe areas, backdrop drawer, 16px inputs)
- **2027-01-01** — Viewer-to-Editor upgrade requests & Editor-to-Admin instance creation queue
- **2027-01-01** — Self-service viewer-only account registration (starter account buttons removed)
- **2027-01-01** — Steam Workshop browser & quick Mod ID manager for Conan Exiles and Workshop games
- **2027-01-01** — Modrinth browser & chunked `.jar` installer for Minecraft plugins and mods
<!-- AUTO_FEATURES_END -->

> Commits starting with `feat:`, `feature:`, `major:`, `security:`, or `perf:` (or `--feature "..."` with `publish-to-git.mjs`) are added to this list automatically.

## Core Features

### AMP Webserver Proxy (`Live` & `Demo Sandbox` modes)
- Connects to your live CubeCoders AMP ADS webserver (`Core/Login` with Bearer `sessionID`, `ADSModule/GetInstances`, `GetSupportedAppSummaries`, `CreateInstanceFromSpec`, `DeleteInstance`, `Core/Start`, `Core/Stop`, `Core/GetStatus`, `Core/SendConsoleMessage`, `Core/GetConfig`, `Core/SetConfig`, `Core/UpdateApplication`, `FileManagerPlugin/*`).
- Proxies all requests server-side so there are **no CORS issues** and AMP admin credentials are never exposed to Editor or Viewer accounts.
- Includes a D1 `live_cache` fallback and retry logic for resilient telemetry reads.

### Create & Delete Instances (with Short `*.domain.com` Domains)
- **Create Instance** (Admin): searchable dropdown powered by AMP's live **403-game** catalog (`ADSModule/GetSupportedAppSummaries`) with editable shortened subdomains (e.g., `mc.domain.com`, `bedrock.domain.com`, `exiles.domain.com`, `val.domain.com`, `pal.domain.com`, `satis.domain.com`).
- **Delete Instance** (Admin):
  - Safely stops the game server and AMP instance before calling `ADSModule/DeleteInstance` (hard-blocks deleting `ADS01`).
  - Requires typing the exact instance name to confirm permanent removal.
  - Cleans up D1 `instance_domains`, `disk_cache`, `workshop_mods`, `live_cache`, and stale non-admin instance assignments.
  - Supports protected **Cloudflare DNS cleanup** when the optional `CF_DNS_TOKEN` secret (Zone DNS Edit for `domain.com`) is bound on the Worker — strictly preserves critical/shared records (`domain.com`, `*.domain.com`, `amp`, `portal`, `hub`, `play`, etc.) and any hostname still used by another active instance.

### Plugins & Mods Tab (Modrinth + Steam Workshop)
Accessible from the **Plugins & Mods** sidebar tab or the puzzle quick-jump button on supported instance cards. The catalog source automatically selects **Modrinth** for Minecraft instances and **Steam Workshop** for Workshop-based games (with a manual switcher at the top).

- **Modrinth Browser (Minecraft)**
  - Search and install **Plugins** (Paper, Spigot, Purpur, Bukkit, Velocity, BungeeCord) and **Mods** (Fabric, Forge, NeoForge, Quilt).
  - Filter by loader, Minecraft version, and sort order (`Most Downloaded`, `Relevance`, `Recently Updated`, `Newest`).
  - Version-picker modal installs compatible `.jar` files directly into `/plugins` or `/mods` via chunked `FileManagerPlugin/WriteFileChunk` uploads (strict `*.modrinth.com` HTTPS allowlist, 15 MB web-install cap).
  - **Installed** subtab lists `.jar` and `.jar.disabled` packages with **Enable/Disable** toggle (`.disabled` rename) and **Remove** actions.
  - *Note*: Vanilla Minecraft servers require Paper/Spigot/Purpur to load plugins or Fabric/Forge/NeoForge to load mods.
- **Steam Workshop Browser (Workshop-Based Games)**
  - Supports **Conan Exiles (`440900`)**, ARK, Project Zomboid, Garry's Mod, DayZ, Arma 3, Rust, Space Engineers, Unturned, tModLoader, Don't Starve Together, Barotrauma, Valheim, and 7 Days to Die (plus automatic AppID detection from AMP metadata where available).
  - Search by **name**, **numeric Workshop ID**, or **full Steam Workshop URL**, sort by `Trending`, `Top Rated`, `Most Recent`, or `Recently Updated`, and paginate through Steam's results.
  - One-click **`+ Add ID` / `✓ Added`** toggles, copyable Workshop ID badges, Steam external links, and thumbnails.
  - **Added Mod IDs** tab supports quick batch pasting of IDs or URLs directly into AMP's native **`steamcmdplugin.SteamWorkshop.WorkshopItemIDs`** setting, displays rich metadata (`Downloaded` vs `Pending Update`), and provides a one-click **`Update & Download Mods`** button (`Core/UpdateApplication`).
  - For **Conan Exiles**, scans `ConanSandbox/Mods/` for downloaded `.pak` files and offers a **Copy .pak Paths** button for load order in AMP's *Mods List* (`<id>/<file>.pak`).

### Accounts, Self-Signup & Request Workflows
- **No starter account buttons**: the login screen has no hardcoded credentials or quick-fill buttons.
- **Create Account (Viewer Only)**: self-registration (`POST /api/auth/register`) creates accounts locked server-side to **`viewer`** role with `instances:view` and `analytics:view` permissions.
- **Viewer → Editor Upgrade Requests**: viewers can submit a request (`Request Editor Access` / `Request Editor`) explaining why they need editorial access (prevents duplicate pending requests).
- **Editor → Admin Instance Requests**: editors see **`Request Instance`**, which opens the same searchable **403-game catalog** and shortened `*.domain.com` domain preview plus a **Reason / Notes for Admin** field to queue a new server request.
- **My Requests**: viewers and editors can check status (`Pending`, `Approved`, `Denied`) and any admin notes anytime from the sidebar.
- **Admin Review Queue (`Accounts → Requests`)**:
  - Live pending count badge on the **Accounts** sidebar item and a **Pending Requests** KPI card.
  - **Editor Upgrade**: approve and customize assigned instances & permissions, or deny with an optional note.
  - **Create Instance**: confirm game, name, and proposed subdomain to immediately deploy in AMP (`CreateInstanceFromSpec`) and register its domain, or deny with an optional note.
- **Granular RBAC & Audit Log**:
  - Per-instance scopes and permissions (`instances:view`, `instances:power`, `instances:console`, `files:read`, `files:write`, `files:delete`, `analytics:view`) enforced server-side.
  - Built-in **Audit Log** tracks sign-ins, registrations, role/instance requests, approvals, account changes, power actions, console commands, file edits, and plugin/mod/workshop actions.

### Integrated File Manager & Code Editor
- Browse directories, upload local files, download files, create files/folders, rename, and delete with confirmation dialogs.
- Monospaced editor with line numbers, wrap toggle, unsaved badge, revert, and `Ctrl+S` save.

### Analytics & Usage Tab
- Fleet KPIs (Health, Avg CPU, Total Memory, Disk Footprint, Players Online).
- Real **Disk Usage** (bounded directory scan cached in D1 `disk_cache`), real **Uptime** (parsed from `Core/GetStatus`), and accurate `Sleeping` (`AppState 50`) status mapping.
- Status distribution donut chart, per-instance comparison bars, and clickable individual usage cards with interactive SVG charts (`1H`, `6H`, `24H`, `7D`).
- Sortable comparative table, CSV export, and live auto-refresh toggle.

### Mobile-Friendly Responsive UI
- `viewport-fit=cover`, safe-area insets (`env(safe-area-inset-*)`), `100dvh` heights, swipeable filter bars, 2-column mobile KPI grids, and zero horizontal overflow down to 360px phones.
- Slide-out navigation drawer with tap-to-close backdrop scrim, close button, `Escape` handling, and scroll lock.
- `16px` mobile form inputs (prevents iOS Safari auto-zoom), comfortable touch targets, mobile keyboard hints (`inputmode`, `enterkeyhint`, `autocapitalize="none"`), always-visible file action buttons on touch, stacked console log lines, and auto-scrolling file editor on narrow screens.

## Local Development

Requires Node.js 20+.

```bash
cd amp-command-center
npm start
```

Open `http://127.0.0.1:4170`.

## Cloudflare Worker Configuration Notes

- **Optional `CF_DNS_TOKEN` Secret**: Create a scoped Cloudflare API token with only **`Zone → DNS → Edit`** permission on `domain.com` and add it as a secret named `CF_DNS_TOKEN` under **Workers & Pages → `amp-command-center` → Settings → Variables and Secrets** to enable automatic explicit DNS creation/cleanup when instances are created or deleted.
- **Connecting to Your Live AMP Server**: Sign in as an `admin`, click **Connect AMP** / **Connection Settings**, enter your AMP ADS URL, username, and password (plus 2FA code if enabled), test the connection, switch to **Live AMP Webserver**, and save.
- **Local vs. Deployed Worker**: `worker/index.js` is the local reference copy; recent backend routes (Modrinth, Steam Workshop, registration, requests, and safe delete) are live on the deployed Cloudflare Worker `amp-command-center`.

## Testing & Quarantine Room Git Workflow

> **Privacy & Security Guarantee:** Every change passes through the **Quarantine Room** scrubber to strip sensitive information (personal domains → `domain.com`, private IDs, IPs, emails, tokens, and passwords) on **both the `testing` and `main` branches** before it is sent to GitHub — and both branches enforce the **Quarantine Gate** + **Testing CI** via branch protection.

All new work happens on the active **`testing`** branch and passes through both the **Quarantine Room** sanitizer and **automated tests** before it can be promoted into **`main`**:

```text
local edits (testing branch)
  -> Quarantine sanitizer (strips personal domains/IDs/secrets -> domain.com)
  -> Automated tests (scripts/run-tests.mjs)
  -> GitHub `testing` branch (CI + Quarantine Gate must pass green)
  -> Pull Request -> `main` (production-clean branch)
```

1. **Local private rules (never committed)**: copy `.quarantine-rules.example.json` to `.quarantine-rules.local.json` (gitignored) and list your real domain/IDs to scrub to `domain.com` and placeholders.
2. **Test & dry-run locally**:
   ```bash
   npm test
   npm run quarantine:dry-run
   ```
3. **Push sanitized work to the `testing` branch (default — direct pushes to `main` are blocked)**:
   ```bash
   node scripts/publish-to-git.mjs --message "feat: Describe your change"
   ```
   Pass `--promote` only when you're ready to open a Pull Request from **`testing` → `main`**.
4. **Automated GitHub Actions Checks**:
   - **Quarantine Gate** (`.github/workflows/quarantine-gate.yml`): blocks leaks on `testing`, `quarantine`, `main`, and PRs to `main` (supports encrypted secret `QUARANTINE_DENY_PATTERNS`).
   - **Testing CI** (`.github/workflows/testing-ci.yml`): runs `node scripts/run-tests.mjs` (syntax checks every JS/MJS file, validates JSON configs, checks required constants & duplicate exports, verifies starter credentials stay removed).
5. **Automatic Major Features Changelog (`.github/workflows/auto-readme-features.yml`)**:
   - Any commit prefixed with `feat:`, `feature:`, `major:`, `security:`, or `perf:` (or passed via `--feature "..."` to `publish-to-git.mjs`) is automatically prepended to **Recent Major Features** in this README (deduplicated, capped at the 15 latest items).

## Repository

Private GitHub repository: https://github.com/MrRaptR/amp-command-center
