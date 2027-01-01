/**
 * AMP Command Center — Cloudflare Workers + D1 Backend
 * Supports Live CubeCoders AMP ADS API proxying + persistent D1 Demo Sandbox,
 * PBKDF2-SHA-256 auth, HttpOnly/Secure sessions, strict server-side RBAC, and Audit Log.
 */

const COOKIE_NAME = 'amp_cc_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_AUDIT_ENTRIES = 300;
const PBKDF2_ITERATIONS = 100000;

const ALL_PERMISSIONS = [
  'instances:view',
  'instances:power',
  'instances:console',
  'files:read',
  'files:write',
  'files:delete',
  'analytics:view',
];

const ROLE_DEFAULTS = {
  admin: [...ALL_PERMISSIONS],
  editor: [
    'instances:view',
    'instances:power',
    'instances:console',
    'files:read',
    'files:write',
    'analytics:view',
  ],
  viewer: ['instances:view', 'files:read', 'analytics:view'],
};

// ---------------- Security & Encoding Helpers ----------------

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function timingSafeEqualBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function randomHex(byteLen = 16) {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return bytesToHex(new Uint8Array(digest));
}

async function hashPassword(password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(password)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    key,
    256
  );
  return `pbkdf2:${PBKDF2_ITERATIONS}:${bytesToHex(salt)}:${bytesToHex(new Uint8Array(bits))}`;
}

async function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.startsWith('pbkdf2:')) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 4) return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 1000) return false;
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(password)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    key,
    expected.length * 8
  );
  return timingSafeEqualBytes(new Uint8Array(bits), expected);
}

function base64ToUtf8(b64) {
  const bin = atob(b64 || '');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function securityHeaders(extra = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Content-Security-Policy':
      "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; connect-src 'self'",
    ...extra,
  };
}

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: securityHeaders({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    }),
  });
}

function errorResponse(status, message) {
  return jsonResponse({ error: message }, status);
}

function parseCookies(req) {
  const header = req.headers.get('cookie') || '';
  const map = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      map[key] = decodeURIComponent(val);
    } catch {
      map[key] = val;
    }
  }
  return map;
}

function buildSessionCookie(token, isHttps, maxAge = 86400) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAge}`,
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

function sanitizeRelPath(raw) {
  const s = String(raw || '').replace(/\\/g, '/').replace(/\0/g, '').trim();
  const parts = s.split('/').filter(Boolean);
  for (const part of parts) {
    if (part === '..' || part === '.') {
      throw new Error('Invalid relative path.');
    }
  }
  return parts.join('/');
}

function sanitizeFilename(raw) {
  const s = String(raw || '').replace(/\\/g, '/').replace(/\0/g, '').trim();
  if (!s || s.includes('/') || s === '..' || s === '.') {
    throw new Error('Invalid file or folder name.');
  }
  return s;
}

function normalizeBaseUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('AMP server URL is required.');
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid AMP server URL. Use http:// or https://');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('AMP server URL must start with http:// or https://');
  }
  return parsed.toString().replace(/\/+$/, '');
}

async function readJsonBody(req) {
  const contentLen = Number(req.headers.get('content-length') || 0);
  if (contentLen > 3 * 1024 * 1024) {
    throw new Error('Request payload too large.');
  }
  const text = await req.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON request body.');
  }
}

// ---------------- RBAC Helpers ----------------

function mapUserRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    email: row.email || '',
    role: row.role,
    active: Boolean(row.active),
    allowedInstances: JSON.parse(row.allowed_instances || '[]'),
    permissions: JSON.parse(row.permissions || '[]'),
    mustChangePassword: Boolean(row.must_change_password),
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at || null,
  };
}

function hasPermission(user, perm) {
  if (!user || !user.active) return false;
  if (user.role === 'admin') return true;
  return Array.isArray(user.permissions) && user.permissions.includes(perm);
}

function canAccessInstance(user, instanceId) {
  if (!user || !user.active) return false;
  if (user.role === 'admin') return true;
  return (
    Array.isArray(user.allowedInstances) &&
    (user.allowedInstances.includes('*') || user.allowedInstances.includes(instanceId))
  );
}

// ---------------- Seed Data ----------------

function buildSeedInstances() {
  const now = Date.now();
  return [
    {
      id: 'inst-mc-paper',
      name: 'Survival Realm — Paper 1.21',
      instanceName: 'MinecraftPaper01',
      module: 'Minecraft',
      target: 'node-alpha.local',
      endpoint: 'play.domain.com:25565',
      port: 25565,
      status: 'running',
      running: true,
      cpuPercent: 42.6,
      memoryUsedMb: 9420,
      memoryTotalMb: 16384,
      memoryPercent: 57.5,
      diskUsedGb: 38.4,
      diskTotalGb: 100,
      playersOnline: 18,
      playersMax: 40,
      tps: 19.8,
      netInKbps: 384,
      netOutKbps: 692,
      uptimeSeconds: 412830,
      version: '1.21.4-paper-182',
      lastRestart: new Date(now - 412830000).toISOString(),
      restarts24h: 0,
      events: [
        { ts: new Date(now - 7200000).toISOString(), type: 'backup', message: 'Scheduled world backup completed (1.42 GB)' },
        { ts: new Date(now - 32400000).toISOString(), type: 'config', message: 'alex.editor updated server.properties' },
        { ts: new Date(now - 410400000).toISOString(), type: 'start', message: 'Instance booted cleanly in 14.2s' },
      ],
      console: [
        { ts: new Date(now - 62000).toISOString(), source: 'Server', level: 'info', message: '[INFO]: Preparing spawn area: 100%' },
        { ts: new Date(now - 48000).toISOString(), source: 'Server', level: 'info', message: '[INFO]: Done (14.219s)! For help, type "help"' },
        { ts: new Date(now - 31000).toISOString(), source: 'Netty', level: 'info', message: '[INFO]: UUID of player NovaCraft is 89fa-33c1' },
        { ts: new Date(now - 24000).toISOString(), source: 'Server', level: 'info', message: '[INFO]: NovaCraft joined the game (18/40)' },
        { ts: new Date(now - 11000).toISOString(), source: 'Spark', level: 'warn', message: '[WARN]: Tick duration spiked to 56ms during chunk generation' },
      ],
    },
    {
      id: 'inst-valheim',
      name: 'Valheim Nordic Dedicated',
      instanceName: 'Valheim01',
      module: 'Valheim',
      target: 'node-alpha.local',
      endpoint: 'valheim.domain.com:2456',
      port: 2456,
      status: 'running',
      running: true,
      cpuPercent: 28.4,
      memoryUsedMb: 5120,
      memoryTotalMb: 12288,
      memoryPercent: 41.7,
      diskUsedGb: 18.2,
      diskTotalGb: 60,
      playersOnline: 7,
      playersMax: 10,
      tps: 20.0,
      netInKbps: 165,
      netOutKbps: 290,
      uptimeSeconds: 189400,
      version: '0.219.16-bepinex',
      lastRestart: new Date(now - 189400000).toISOString(),
      restarts24h: 1,
      events: [
        { ts: new Date(now - 64800000).toISOString(), type: 'restart', message: 'Automated daily maintenance restart' },
        { ts: new Date(now - 14400000).toISOString(), type: 'backup', message: 'World snapshot Midgard_01 saved (680 MB)' },
      ],
      console: [
        { ts: new Date(now - 45000).toISOString(), source: 'Unity', level: 'info', message: 'Game server connected' },
        { ts: new Date(now - 22000).toISOString(), source: 'ZNet', level: 'info', message: 'Connections 7 ZDOs:184920 sent:42 recv:18' },
        { ts: new Date(now - 9000).toISOString(), source: 'World', level: 'info', message: 'World saved (384.21 ms)' },
      ],
    },
    {
      id: 'inst-palworld',
      name: 'Palworld Co-Op Frontier',
      instanceName: 'Palworld01',
      module: 'Palworld',
      target: 'node-beta.local',
      endpoint: 'pal.domain.com:8211',
      port: 8211,
      status: 'running',
      running: true,
      cpuPercent: 68.2,
      memoryUsedMb: 19456,
      memoryTotalMb: 24576,
      memoryPercent: 79.2,
      diskUsedGb: 26.8,
      diskTotalGb: 80,
      playersOnline: 14,
      playersMax: 32,
      tps: 18.4,
      netInKbps: 512,
      netOutKbps: 940,
      uptimeSeconds: 74200,
      version: '0.4.12-steam',
      lastRestart: new Date(now - 74200000).toISOString(),
      restarts24h: 2,
      events: [
        { ts: new Date(now - 3600000).toISOString(), type: 'warn', message: 'Memory usage crossed 75% threshold' },
        { ts: new Date(now - 72000000).toISOString(), type: 'restart', message: 'Restart triggered after config tuning' },
      ],
      console: [
        { ts: new Date(now - 55000).toISOString(), source: 'PalServer', level: 'info', message: 'Server FPS: 58.2 | Active Players: 14/32' },
        { ts: new Date(now - 18000).toISOString(), source: 'Memory', level: 'warn', message: 'RSS reached 19.0 GB / 24.0 GB limit' },
      ],
    },
    {
      id: 'inst-cs2',
      name: 'CS2 Competitive Arena',
      instanceName: 'CS2Arena01',
      module: 'Counter-Strike 2',
      target: 'node-beta.local',
      endpoint: 'cs2.domain.com:27015',
      port: 27015,
      status: 'running',
      running: true,
      cpuPercent: 34.1,
      memoryUsedMb: 4096,
      memoryTotalMb: 8192,
      memoryPercent: 50.0,
      diskUsedGb: 52.6,
      diskTotalGb: 90,
      playersOnline: 10,
      playersMax: 12,
      tps: 64.0,
      netInKbps: 295,
      netOutKbps: 610,
      uptimeSeconds: 298000,
      version: '1.40.6-src2',
      lastRestart: new Date(now - 298000000).toISOString(),
      restarts24h: 0,
      events: [
        { ts: new Date(now - 21600000).toISOString(), type: 'update', message: 'SteamCMD checked — already up to date' },
      ],
      console: [
        { ts: new Date(now - 40000).toISOString(), source: 'SRCDS', level: 'info', message: 'Map loaded: de_mirage | 10/12 players connected' },
        { ts: new Date(now - 12000).toISOString(), source: 'Match', level: 'info', message: 'Round 14 started — CT 7 : 6 T' },
      ],
    },
    {
      id: 'inst-terraria',
      name: 'Terraria Calamity Mod',
      instanceName: 'Terraria01',
      module: 'tModLoader',
      target: 'node-alpha.local',
      endpoint: 'terraria.domain.com:7777',
      port: 7777,
      status: 'stopped',
      running: false,
      cpuPercent: 0.2,
      memoryUsedMb: 128,
      memoryTotalMb: 6144,
      memoryPercent: 2.1,
      diskUsedGb: 8.9,
      diskTotalGb: 40,
      playersOnline: 0,
      playersMax: 16,
      tps: 0,
      netInKbps: 0,
      netOutKbps: 0,
      uptimeSeconds: 0,
      version: '2025.01-tmod',
      lastRestart: new Date(now - 115200000).toISOString(),
      restarts24h: 0,
      events: [
        { ts: new Date(now - 39600000).toISOString(), type: 'stop', message: 'Instance stopped cleanly by admin' },
      ],
      console: [
        { ts: new Date(now - 39600000).toISOString(), source: 'tMod', level: 'info', message: 'Saving world data... Done.' },
        { ts: new Date(now - 39598000).toISOString(), source: 'tMod', level: 'info', message: 'Server stopped gracefully.' },
      ],
    },
    {
      id: 'inst-factorio',
      name: 'Factorio Space Age',
      instanceName: 'Factorio01',
      module: 'Factorio',
      target: 'node-gamma.local',
      endpoint: 'factory.domain.com:34197',
      port: 34197,
      status: 'starting',
      running: true,
      cpuPercent: 54.0,
      memoryUsedMb: 3840,
      memoryTotalMb: 8192,
      memoryPercent: 46.9,
      diskUsedGb: 14.3,
      diskTotalGb: 50,
      playersOnline: 2,
      playersMax: 24,
      tps: 59.6,
      netInKbps: 92,
      netOutKbps: 148,
      uptimeSeconds: 185,
      version: '2.0.32-space',
      lastRestart: new Date(now - 185000).toISOString(),
      restarts24h: 3,
      events: [
        { ts: new Date(now - 185000).toISOString(), type: 'start', message: 'Warming up megabase save file (118 MB)' },
        { ts: new Date(now - 18000000).toISOString(), type: 'update', message: 'Updated Factorio from 2.0.30 to 2.0.32' },
      ],
      console: [
        { ts: new Date(now - 28000).toISOString(), source: 'Factorio', level: 'info', message: 'Loading map /amp/saves/vulcanus-main.zip: 118 MB' },
        { ts: new Date(now - 10000).toISOString(), source: 'Factorio', level: 'info', message: 'Hosting game at IP ADDR:({0.0.0.0:34197})' },
      ],
    },
  ];
}

function buildSeedFiles() {
  const now = new Date().toISOString();
  return [
    ['inst-mc-paper', 'server.properties', 0, '# Minecraft server properties (managed by AMP)\nmotd=\\u00a7bExample Survival Realm \\u00a77| Paper 1.21\nserver-port=25565\nmax-players=40\ndifficulty=normal\ngamemode=survival\nview-distance=10\nsimulation-distance=8\nallow-flight=false\nwhite-list=false\nonline-mode=true\npvp=true\nspawn-protection=16\nlevel-name=world\nenable-rcon=false\nenforce-secure-profile=true\n', now],
    ['inst-mc-paper', 'bukkit.yml', 0, 'settings:\n  allow-end: true\n  warn-on-overload: true\n  permissions-file: permissions.yml\n  update-folder: update\nspawn-limits:\n  monsters: 70\n  animals: 10\n  water-animals: 5\nticks-per:\n  animal-spawns: 400\n  monster-spawns: 1\n  autosave: 6000\n', now],
    ['inst-mc-paper', 'ops.json', 0, JSON.stringify([{ uuid: '89fa-33c1-0001', name: 'ServerAdmin', level: 4, bypassesPlayerLimit: true }, { uuid: '14bd-88e2-0002', name: 'AlexRivera', level: 3, bypassesPlayerLimit: false }], null, 2), now],
    ['inst-mc-paper', 'plugins', 1, '', now],
    ['inst-mc-paper', 'plugins/EssentialsX', 1, '', now],
    ['inst-mc-paper', 'plugins/EssentialsX/config.yml', 0, '# EssentialsX main configuration\nops-name-color: "4"\nnickname-prefix: "~"\nteleport-cooldown: 5\nstarting-balance: 250\n', now],
    ['inst-mc-paper', 'plugins/spark-config.json', 0, JSON.stringify({ backgroundProfiler: true, viewerUrl: 'https://spark.lucko.me/', tickMonitor: true }, null, 2), now],
    ['inst-mc-paper', 'logs', 1, '', now],
    ['inst-mc-paper', 'logs/latest.log', 0, '[02:10:01 INFO]: Starting minecraft server version 1.21.4\n[02:10:04 INFO]: Loading properties\n[02:10:15 INFO]: Done (14.219s)! For help, type "help"\n', now],
    ['inst-valheim', 'start_server.sh', 0, '#!/bin/bash\nexport templdpath=$LD_LIBRARY_PATH\n./valheim_server.x86_64 -name "Nordic Haven" -port 2456 -world "Midgard" -public 1 -saveinterval 1800\n', now],
    ['inst-valheim', 'adminlist.txt', 0, '// List admin player IDs one per line\n76561198012345678\n', now],
    ['inst-valheim', 'BepInEx', 1, '', now],
    ['inst-valheim', 'BepInEx/BepInEx.cfg', 0, '[Logging.Console]\nEnabled = true\nLogLevels = Fatal, Error, Warning, Info\n', now],
    ['inst-palworld', 'PalWorldSettings.ini', 0, '[/Script/Pal.PalGameWorldSettings]\nOptionSettings=(Difficulty=None,DayTimeSpeedRate=1.0,ExpRate=1.5,ServerPlayerMaxNum=32,ServerName="Example Frontier",ServerPort=8211,RCONEnabled=True,RCONPort=25575)\n', now],
    ['inst-palworld', 'Saved', 1, '', now],
    ['inst-palworld', 'Saved/BackupManifest.json', 0, JSON.stringify({ lastBackup: now, retentionDays: 14 }, null, 2), now],
    ['inst-cs2', 'server.cfg', 0, 'hostname "Example Competitive Arena"\nsv_lan 0\nmp_maxrounds 24\nmp_overtime_enable 1\nmp_autoteambalance 0\n', now],
    ['inst-cs2', 'mapcycle.txt', 0, 'de_mirage\nde_inferno\nde_ancient\nde_anubis\nde_nuke\n', now],
    ['inst-cs2', 'cfg', 1, '', now],
    ['inst-cs2', 'cfg/gamemode_competitive.cfg', 0, 'mp_roundtime_defuse 1.92\nmp_freezetime 15\nmp_startmoney 800\n', now],
    ['inst-terraria', 'serverconfig.txt', 0, 'world=/amp/worlds/CalamityPrime.wld\nautocreate=3\nworldname=CalamityPrime\ndifficulty=2\nmaxplayers=16\nport=7777\n', now],
    ['inst-terraria', 'Mods', 1, '', now],
    ['inst-terraria', 'Mods/enabled.json', 0, JSON.stringify(['CalamityMod', 'RecipeBrowser', 'BossChecklist'], null, 2), now],
    ['inst-factorio', 'server-settings.json', 0, JSON.stringify({ name: 'Example Space Age', max_players: 24, autosave_interval: 10, non_blocking_saving: true }, null, 2), now],
    ['inst-factorio', 'saves', 1, '', now],
    ['inst-factorio', 'saves/manifest.txt', 0, 'vulcanus-main.zip (118 MB)\nauros-backup.zip (114 MB)\n', now],
  ];
}

async function ensureSeeded(db) {
  const existing = await db.prepare('SELECT COUNT(*) AS cnt FROM users').first();
  if (existing && existing.cnt > 0) return;

  const now = new Date().toISOString();
  const [adminHash, editorHash, viewerHash] = await Promise.all([
    hashPassword('CHANGE_ME_ADMIN_PASSWORD'),
    hashPassword('CHANGE_ME_EDITOR_PASSWORD'),
    hashPassword('CHANGE_ME_VIEWER_PASSWORD'),
  ]);

  const stmts = [
    db.prepare(`INSERT OR IGNORE INTO amp_config (id, mode, base_url, username, password, remember_me, allow_insecure_tls, last_status) VALUES (1, 'demo', '', '', '', 1, 0, 'unconfigured')`),
    db.prepare(`INSERT OR IGNORE INTO users (id, username, display_name, email, role, password_hash, active, allowed_instances, permissions, must_change_password, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`).bind(
      'usr_admin', 'admin', 'Server Admin', 'admin@domain.com', 'admin', adminHash,
      JSON.stringify(['*']), JSON.stringify(ROLE_DEFAULTS.admin), 1, now
    ),
    db.prepare(`INSERT OR IGNORE INTO users (id, username, display_name, email, role, password_hash, active, allowed_instances, permissions, must_change_password, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`).bind(
      'usr_editor_mc', 'alex.editor', 'Alex Rivera', 'alex@domain.com', 'editor', editorHash,
      JSON.stringify(['inst-mc-paper', 'inst-palworld', 'inst-terraria']), JSON.stringify(ROLE_DEFAULTS.editor), 0, now
    ),
    db.prepare(`INSERT OR IGNORE INTO users (id, username, display_name, email, role, password_hash, active, allowed_instances, permissions, must_change_password, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`).bind(
      'usr_viewer_ops', 'sam.viewer', 'Sam Patel', 'sam@domain.com', 'viewer', viewerHash,
      JSON.stringify(['inst-mc-paper', 'inst-valheim', 'inst-cs2', 'inst-factorio']), JSON.stringify(ROLE_DEFAULTS.viewer), 0, now
    ),
    db.prepare(`INSERT OR IGNORE INTO audit_log (id, timestamp, actor, action, target, detail, mode) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(
      `aud_${randomHex(6)}`, now, 'system', 'bootstrap', 'portal.domain.com',
      'Initialized Cloudflare Workers + D1 portal with default accounts and Demo Sandbox.', 'demo'
    ),
  ];

  for (const inst of buildSeedInstances()) {
    stmts.push(
      db.prepare('INSERT OR IGNORE INTO demo_instances (id, data) VALUES (?, ?)').bind(inst.id, JSON.stringify(inst))
    );
  }
  for (const f of buildSeedFiles()) {
    stmts.push(
      db.prepare('INSERT OR IGNORE INTO demo_files (instance_id, path, is_dir, content, modified_at) VALUES (?, ?, ?, ?, ?)').bind(...f)
    );
  }
  await db.batch(stmts);
}

// ---------------- Deterministic Live-Feeling Demo Telemetry ----------------

function synthesizeSeries(inst, range) {
  const counts = { '1h': 60, '6h': 90, '24h': 140, '7d': 180 };
  const spanMap = { '1h': 3600000, '6h': 21600000, '24h': 86400000, '7d': 604800000 };
  const points = counts[range] || 60;
  const totalSpan = spanMap[range] || 3600000;
  const now = Date.now();
  const seedPhase = inst.id.split('').reduce((a, c) => a + c.charCodeAt(0), 0) * 0.3;
  const bucket = Math.floor(now / 5000);
  const running = inst.status === 'running' || inst.status === 'starting';
  const maxMemGb = Math.max(1, inst.memoryTotalMb / 1024);
  const baseMemGb = inst.memoryUsedMb / 1024;
  const netBase = Math.max(40, inst.netInKbps || 120);

  const out = [];
  for (let i = points - 1; i >= 0; i -= 1) {
    const t = i + (bucket % 12) * 0.25 + seedPhase;
    const wave = Math.sin(t * 0.14) * 0.5 + Math.cos(t * 0.05) * 0.5;
    const jitter = (((i * 37 + bucket) % 11) - 5) * 0.35;
    const cpu = running ? Math.max(2, Math.min(96, +(inst.cpuPercent + wave * 11 + jitter).toFixed(1))) : 0.3;
    const memGb = running ? Math.max(0.4, Math.min(maxMemGb, +(baseMemGb + wave * 0.55 + jitter * 0.04).toFixed(2))) : 0.15;
    const players = running ? Math.max(0, Math.min(inst.playersMax, Math.round(inst.playersOnline + wave * (inst.playersMax * 0.14)))) : 0;
    const netIn = running ? Math.max(12, Math.round(netBase * (0.7 + (wave + 1) * 0.32))) : 0;
    const netOut = running ? Math.max(18, Math.round(netBase * 1.45 * (0.7 + (wave + 1) * 0.32))) : 0;
    out.push({
      ts: Math.round(now - totalSpan * (i / Math.max(1, points - 1))),
      cpu,
      memGb,
      players,
      netIn,
      netOut,
      status: running ? 'running' : inst.status,
    });
  }
  return out;
}

function jitterDemoInstance(inst) {
  if (inst.status !== 'running' && inst.status !== 'starting') return inst;
  const phase = Math.floor(Date.now() / 5000) + inst.id.length * 7;
  const wave = Math.sin(phase * 0.45);
  return {
    ...inst,
    cpuPercent: +Math.max(3, Math.min(96, inst.cpuPercent + wave * 2.4)).toFixed(1),
    netInKbps: Math.max(15, Math.round(inst.netInKbps + wave * 22)),
    netOutKbps: Math.max(25, Math.round(inst.netOutKbps + wave * 38)),
  };
}

// ---------------- Live AMP API Client (Fetch-based) ----------------

async function ampPost(url, payload) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'User-Agent': 'AMP-Command-Center-CF/1.0',
    },
    body: JSON.stringify(payload || {}),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`AMP API HTTP ${res.status}: ${text.slice(0, 180)}`);
  }
  const data = text ? JSON.parse(text) : {};
  if (data?.Error) {
    throw new Error(data.Error.Message || data.Title || 'AMP API returned an error.');
  }
  return data;
}

async function ampLogin(cfg, twoFactorToken = '') {
  const cleanUrl = normalizeBaseUrl(cfg.base_url || cfg.baseUrl);
  const res = await ampPost(`${cleanUrl}/API/Core/Login`, {
    username: cfg.username,
    password: cfg.password,
    token: twoFactorToken,
    rememberMe: true,
  });
  if (!res?.success || !res?.sessionID) {
    throw new Error(res?.resultReason || 'AMP login failed. Check username, password, or 2FA token.');
  }
  return { cleanUrl, sessionId: res.sessionID, userInfo: res.userInfo };
}

function mapAppState(code, running) {
  if (code === 20 || code === '20') return 'running';
  if (code === 10 || code === '10') return 'starting';
  if (code === 30 || code === '30' || code === 40 || code === '40') return 'stopping';
  if (code === 0 || code === '0') return running ? 'running' : 'stopped';
  if (code === 50 || code === '50' || code === 100 || code === '100') return 'updating';
  return running ? 'running' : 'stopped';
}

async function ampCallInstance(cfg, instanceId, endpoint, body = {}) {
  const ads = await ampLogin(cfg);
  const instUrl = `${ads.cleanUrl}/API/ADSModule/Servers/${encodeURIComponent(instanceId)}`;
  const loginRes = await ampPost(`${instUrl}/API/Core/Login`, {
    username: cfg.username,
    password: cfg.password,
    token: '',
    rememberMe: true,
  });
  if (!loginRes?.success || !loginRes?.sessionID) {
    throw new Error('Could not authenticate to target AMP instance.');
  }
  return ampPost(`${instUrl}/API/${endpoint}`, { ...body, SESSIONID: loginRes.sessionID });
}

async function fetchLiveInstances(cfg) {
  const ads = await ampLogin(cfg);
  const targets = await ampPost(`${ads.cleanUrl}/API/ADSModule/GetInstances`, { SESSIONID: ads.sessionId });
  const list = [];
  for (const target of Array.isArray(targets) ? targets : []) {
    const targetName = target.FriendlyName || target.TargetName || 'ADS Target';
    for (const inst of Array.isArray(target.AvailableInstances) ? target.AvailableInstances : []) {
      if (inst.Module === 'ADS') continue;
      const metrics = inst.Metrics || {};
      const memRaw = Number(metrics['Memory Usage']?.RawValue ?? 0);
      const memMax = Number(metrics['Memory Usage']?.MaxValue ?? 0) || 4096;
      const state = mapAppState(inst.AppState, inst.Running);
      list.push({
        id: inst.InstanceID || inst.InstanceName,
        name: inst.FriendlyName || inst.InstanceName,
        instanceName: inst.InstanceName,
        module: inst.ModuleDisplayName || inst.Module || 'Generic',
        target: targetName,
        endpoint: `${inst.IP || '127.0.0.1'}:${inst.Port || 0}`,
        port: Number(inst.Port || 0),
        status: state,
        running: Boolean(inst.Running),
        cpuPercent: Math.round(Number(metrics['CPU Usage']?.Percent ?? 0) * 10) / 10,
        memoryUsedMb: Math.round(memRaw),
        memoryTotalMb: Math.round(memMax),
        memoryPercent: memMax > 0 ? Math.min(100, Math.round((memRaw / memMax) * 1000) / 10) : 0,
        diskUsedGb: Math.round((Number(metrics['Disk Usage']?.RawValue ?? 0) / 1024) * 10) / 10,
        diskTotalGb: Math.max(10, Math.round((Number(metrics['Disk Usage']?.MaxValue ?? 0) / 1024) * 10) / 10 || 50),
        playersOnline: Number(metrics['Active Users']?.RawValue ?? 0),
        playersMax: Number(metrics['Active Users']?.MaxValue ?? 0),
        tps: Number(metrics['TPS']?.RawValue ?? (state === 'running' ? 20 : 0)),
        netInKbps: Number(metrics['Network In']?.RawValue ?? 0),
        netOutKbps: Number(metrics['Network Out']?.RawValue ?? 0),
        uptimeSeconds: Number(inst.UptimeSeconds ?? 0),
        version: inst.ReleaseStream || 'Live',
        restarts24h: 0,
        events: [],
      });
    }
  }
  return list;
}

// ---------------- Data Access Helpers ----------------

async function getAmpConfig(db) {
  return (await db.prepare('SELECT * FROM amp_config WHERE id = 1').first()) || {
    mode: 'demo',
    base_url: '',
    username: '',
    password: '',
    remember_me: 1,
    allow_insecure_tls: 0,
    last_tested_at: null,
    last_status: 'unconfigured',
  };
}

function publicAmpConfig(cfg) {
  return {
    mode: cfg.mode || 'demo',
    baseUrl: cfg.base_url || '',
    username: cfg.username || '',
    hasPassword: Boolean(cfg.password),
    rememberMe: Boolean(cfg.remember_me),
    allowInsecureTls: Boolean(cfg.allow_insecure_tls),
    lastTestedAt: cfg.last_tested_at || null,
    lastStatus: cfg.last_status || 'unconfigured',
  };
}

function isLive(cfg) {
  return cfg.mode === 'live' && Boolean(cfg.base_url) && Boolean(cfg.username);
}

async function addAudit(db, { actor, action, target, detail, mode }) {
  await db
    .prepare('INSERT INTO audit_log (id, timestamp, actor, action, target, detail, mode) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(`aud_${randomHex(6)}`, new Date().toISOString(), String(actor), String(action), String(target || ''), String(detail || '').slice(0, 240), mode || 'demo')
    .run();
  await db
    .prepare('DELETE FROM audit_log WHERE id NOT IN (SELECT id FROM audit_log ORDER BY timestamp DESC LIMIT ?)')
    .bind(MAX_AUDIT_ENTRIES)
    .run();
}

async function getSessionUser(db, req) {
  const cookies = parseCookies(req);
  const token = cookies[COOKIE_NAME];
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const row = await db
    .prepare(`SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`)
    .bind(tokenHash)
    .first();
  if (!row || row.expires_at <= now || !row.active) {
    if (row) {
      await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    }
    return null;
  }
  return mapUserRow(row);
}

async function getDemoInstances(db) {
  const rows = await db.prepare('SELECT data FROM demo_instances ORDER BY id ASC').all();
  return (rows.results || []).map((r) => jitterDemoInstance(JSON.parse(r.data)));
}

async function getDemoInstanceRaw(db, id) {
  const row = await db.prepare('SELECT data FROM demo_instances WHERE id = ?').bind(id).first();
  return row ? JSON.parse(row.data) : null;
}

async function saveDemoInstance(db, inst) {
  await db.prepare('UPDATE demo_instances SET data = ? WHERE id = ?').bind(JSON.stringify(inst), inst.id).run();
}

// ---------------- API Router ----------------

async function handleApi(req, env, urlObj) {
  const db = env.DB;
  await ensureSeeded(db);

  const method = req.method;
  const pathname = urlObj.pathname;
  const isHttps = urlObj.protocol === 'https:';
  const cfg = await getAmpConfig(db);
  const live = isLive(cfg);

  // --- Auth ---
  if (pathname === '/api/auth/me' && method === 'GET') {
    const user = await getSessionUser(db, req);
    return jsonResponse({
      user,
      mode: live ? 'live' : 'demo',
      ampStatus: cfg.last_status || 'unconfigured',
      allPermissions: ALL_PERMISSIONS,
    });
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    const body = await readJsonBody(req);
    const uname = String(body.username || '').trim().toLowerCase();
    const row = await db.prepare('SELECT * FROM users WHERE lower(username) = ?').bind(uname).first();
    if (!row || !row.active || !(await verifyPassword(body.password || '', row.password_hash))) {
      return errorResponse(401, 'Invalid username or password.');
    }
    const token = randomHex(32);
    const tokenHash = await sha256Hex(token);
    const now = Date.now();
    await db.batch([
      db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').bind(tokenHash, row.id, now, now + SESSION_TTL_MS),
      db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(new Date(now).toISOString(), row.id),
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    ]);
    await addAudit(db, { actor: row.username, action: 'login', target: 'Session', detail: `Signed in (${row.role}).`, mode: live ? 'live' : 'demo' });
    return jsonResponse(
      { user: mapUserRow({ ...row, last_login_at: new Date(now).toISOString() }), mode: live ? 'live' : 'demo' },
      200,
      { 'Set-Cookie': buildSessionCookie(token, isHttps) }
    );
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    const user = await getSessionUser(db, req);
    const token = parseCookies(req)[COOKIE_NAME];
    if (token) {
      await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
    }
    if (user) {
      await addAudit(db, { actor: user.username, action: 'logout', target: 'Session', detail: 'Signed out.', mode: live ? 'live' : 'demo' });
    }
    return jsonResponse({ ok: true }, 200, { 'Set-Cookie': buildSessionCookie('', isHttps, 0) });
  }

  if (pathname === '/api/auth/password' && method === 'POST') {
    const user = await getSessionUser(db, req);
    if (!user) return errorResponse(401, 'Authentication required.');
    const body = await readJsonBody(req);
    const row = await db.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first();
    if (!(await verifyPassword(body.currentPassword || '', row?.password_hash))) {
      return errorResponse(400, 'Current password is incorrect.');
    }
    if (!body.newPassword || String(body.newPassword).length < 6) {
      return errorResponse(400, 'New password must be at least 6 characters.');
    }
    const nextHash = await hashPassword(body.newPassword);
    await db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').bind(nextHash, user.id).run();
    await addAudit(db, { actor: user.username, action: 'password_change', target: user.username, detail: 'Changed account password.', mode: live ? 'live' : 'demo' });
    return jsonResponse({ ok: true });
  }

  // Require auth for all remaining routes
  const user = await getSessionUser(db, req);
  if (!user) return errorResponse(401, 'Authentication required.');

  // --- AMP Config ---
  if (pathname === '/api/amp/config' && method === 'GET') {
    if (user.role === 'admin') return jsonResponse(publicAmpConfig(cfg));
    return jsonResponse({ mode: live ? 'live' : 'demo', lastStatus: cfg.last_status, lastTestedAt: cfg.last_tested_at });
  }

  if (pathname === '/api/amp/config' && method === 'PUT') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    const body = await readJsonBody(req);
    const nextMode = ['demo', 'live'].includes(body.mode) ? body.mode : cfg.mode;
    const nextUrl = body.baseUrl !== undefined ? String(body.baseUrl).trim().replace(/\/+$/, '') : cfg.base_url;
    const nextUser = body.username !== undefined ? String(body.username).trim() : cfg.username;
    const nextPass = body.clearPassword ? '' : body.password ? String(body.password) : cfg.password;
    const nextTls = body.allowInsecureTls !== undefined ? (body.allowInsecureTls ? 1 : 0) : cfg.allow_insecure_tls;
    await db
      .prepare('UPDATE amp_config SET mode = ?, base_url = ?, username = ?, password = ?, allow_insecure_tls = ? WHERE id = 1')
      .bind(nextMode, nextUrl, nextUser, nextPass, nextTls)
      .run();
    await addAudit(db, { actor: user.username, action: 'amp_config', target: nextUrl || 'Demo Sandbox', detail: `Updated AMP mode to ${nextMode.toUpperCase()}.`, mode: nextMode });
    return jsonResponse(publicAmpConfig(await getAmpConfig(db)));
  }

  if (pathname === '/api/amp/test' && method === 'POST') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    const body = await readJsonBody(req);
    const testCfg = {
      base_url: body.baseUrl ?? cfg.base_url,
      username: body.username ?? cfg.username,
      password: body.password ? body.password : cfg.password,
    };
    try {
      const ads = await ampLogin(testCfg, body.twoFactorToken || '');
      const targets = await ampPost(`${ads.cleanUrl}/API/ADSModule/GetInstances`, { SESSIONID: ads.sessionId });
      const list = Array.isArray(targets) ? targets : [];
      const totalInstances = list.reduce((s, t) => s + (Array.isArray(t.AvailableInstances) ? t.AvailableInstances.length : 0), 0);
      await db.prepare(`UPDATE amp_config SET last_tested_at = ?, last_status = 'connected' WHERE id = 1`).bind(new Date().toISOString()).run();
      return jsonResponse({ ok: true, targets: list.length, instances: totalInstances });
    } catch (err) {
      await db.prepare(`UPDATE amp_config SET last_tested_at = ?, last_status = 'error' WHERE id = 1`).bind(new Date().toISOString()).run();
      return errorResponse(502, err.message || 'Failed to reach AMP webserver.');
    }
  }

  // Helper to list instances scoped to user
  const listVisibleInstances = async () => {
    const all = live ? await fetchLiveInstances(cfg) : await getDemoInstances(db);
    return all.filter((i) => canAccessInstance(user, i.id));
  };

  // --- Instances ---
  if (pathname === '/api/instances' && method === 'GET') {
    const instances = (await listVisibleInstances()).map(({ console: _c, ...rest }) => ({
      ...rest,
      events: Array.isArray(rest.events) ? rest.events.slice(0, 8) : [],
    }));
    return jsonResponse({ mode: live ? 'live' : 'demo', instances });
  }

  const powerMatch = pathname.match(/^\/api\/instances\/([^/]+)\/power$/);
  if (powerMatch && method === 'POST') {
    const instId = decodeURIComponent(powerMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'instances:power')) return errorResponse(403, 'Missing required permission: instances:power');
    const body = await readJsonBody(req);
    const action = String(body.action || '').toLowerCase();
    if (!['start', 'stop', 'restart'].includes(action)) return errorResponse(400, 'Invalid power action.');

    if (live) {
      const all = await fetchLiveInstances(cfg);
      const target = all.find((i) => i.id === instId);
      if (!target) return errorResponse(404, 'Instance not found.');
      const ads = await ampLogin(cfg);
      const epMap = { start: 'ADSModule/StartInstance', stop: 'ADSModule/StopInstance', restart: 'ADSModule/RestartInstance' };
      await ampPost(`${ads.cleanUrl}/API/${epMap[action]}`, { SESSIONID: ads.sessionId, InstanceName: target.instanceName });
    } else {
      const inst = await getDemoInstanceRaw(db, instId);
      if (!inst) return errorResponse(404, 'Instance not found.');
      const now = new Date().toISOString();
      if (action === 'start') {
        inst.status = 'running';
        inst.running = true;
        inst.uptimeSeconds = 12;
        inst.cpuPercent = 24.5;
        inst.memoryUsedMb = Math.max(1024, Math.round(inst.memoryTotalMb * 0.28));
        inst.memoryPercent = +((inst.memoryUsedMb / inst.memoryTotalMb) * 100).toFixed(1);
        inst.tps = inst.module === 'Counter-Strike 2' ? 64 : 20;
        inst.lastRestart = now;
        inst.console.push({ ts: now, source: 'AMP', level: 'info', message: `Start requested by ${user.username}. Instance online.` });
        inst.events.unshift({ ts: now, type: 'start', message: `${user.username} started the instance` });
      } else if (action === 'stop') {
        inst.status = 'stopped';
        inst.running = false;
        inst.uptimeSeconds = 0;
        inst.cpuPercent = 0.2;
        inst.memoryUsedMb = 128;
        inst.memoryPercent = +((inst.memoryUsedMb / inst.memoryTotalMb) * 100).toFixed(1);
        inst.playersOnline = 0;
        inst.tps = 0;
        inst.netInKbps = 0;
        inst.netOutKbps = 0;
        inst.console.push({ ts: now, source: 'AMP', level: 'warn', message: `Stop requested by ${user.username}. Instance stopped gracefully.` });
        inst.events.unshift({ ts: now, type: 'stop', message: `${user.username} stopped the instance` });
      } else {
        inst.status = 'running';
        inst.running = true;
        inst.uptimeSeconds = 4;
        inst.restarts24h = (inst.restarts24h || 0) + 1;
        inst.lastRestart = now;
        inst.console.push({ ts: now, source: 'AMP', level: 'warn', message: `Restart requested by ${user.username}. Process recycled.` });
        inst.events.unshift({ ts: now, type: 'restart', message: `${user.username} restarted the instance` });
      }
      inst.events = inst.events.slice(0, 20);
      inst.console = inst.console.slice(-80);
      await saveDemoInstance(db, inst);
    }

    await addAudit(db, { actor: user.username, action: `instance_${action}`, target: instId, detail: `Executed ${action} power command.`, mode: live ? 'live' : 'demo' });
    return jsonResponse({ ok: true, action });
  }

  const consoleMatch = pathname.match(/^\/api\/instances\/([^/]+)\/console$/);
  if (consoleMatch && method === 'GET') {
    const instId = decodeURIComponent(consoleMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (live) {
      const res = await ampCallInstance(cfg, instId, 'Core/GetUpdates', {});
      const entries = (Array.isArray(res?.ConsoleEntries) ? res.ConsoleEntries : []).map((e) => ({
        ts: e.Timestamp || new Date().toISOString(),
        source: e.Source || 'Server',
        level: String(e.Type || 'info').toLowerCase(),
        message: e.Contents || '',
      }));
      return jsonResponse({ entries });
    }
    const inst = await getDemoInstanceRaw(db, instId);
    if (!inst) return errorResponse(404, 'Instance not found.');
    return jsonResponse({ entries: (inst.console || []).slice(-80) });
  }

  if (consoleMatch && method === 'POST') {
    const instId = decodeURIComponent(consoleMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'instances:console')) return errorResponse(403, 'Missing required permission: instances:console');
    const body = await readJsonBody(req);
    const msg = String(body.message || '').trim().slice(0, 400);
    if (!msg) return errorResponse(400, 'Console command is required.');
    if (live) {
      await ampCallInstance(cfg, instId, 'Core/SendConsoleMessage', { message: msg });
    } else {
      const inst = await getDemoInstanceRaw(db, instId);
      if (!inst) return errorResponse(404, 'Instance not found.');
      const now = new Date().toISOString();
      inst.console.push({ ts: now, source: user.username, level: 'cmd', message: `> ${msg}` });
      if (/^status|tps|list|players/i.test(msg)) {
        inst.console.push({ ts: now, source: inst.module, level: 'info', message: `Online: ${inst.playersOnline}/${inst.playersMax} | CPU: ${inst.cpuPercent}% | RAM: ${inst.memoryUsedMb} MB | TPS: ${inst.tps}` });
      } else {
        inst.console.push({ ts: now, source: inst.module, level: 'info', message: `Executed command: "${msg}"` });
      }
      inst.console = inst.console.slice(-80);
      await saveDemoInstance(db, inst);
    }
    await addAudit(db, { actor: user.username, action: 'console_cmd', target: instId, detail: msg.slice(0, 120), mode: live ? 'live' : 'demo' });
    return jsonResponse({ ok: true });
  }

  // --- File Manager ---
  const fileListMatch = pathname.match(/^\/api\/files\/([^/]+)\/list$/);
  if (fileListMatch && method === 'GET') {
    const instId = decodeURIComponent(fileListMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:read')) return errorResponse(403, 'Missing required permission: files:read');
    const dir = sanitizeRelPath(urlObj.searchParams.get('dir') || '');
    if (live) {
      const items = await ampCallInstance(cfg, instId, 'FileManagerPlugin/GetDirectoryListing', { Dir: dir });
      const entries = (Array.isArray(items) ? items : []).map((f) => ({
        name: f.Filename,
        path: dir ? `${dir}/${f.Filename}` : f.Filename,
        isDirectory: Boolean(f.IsDirectory),
        size: Number(f.SizeBytes || 0),
        modifiedAt: f.Modified || new Date().toISOString(),
      }));
      return jsonResponse({ dir, entries });
    }
    const rows = await db.prepare('SELECT path, is_dir, content, modified_at FROM demo_files WHERE instance_id = ?').bind(instId).all();
    const prefix = dir ? `${dir}/` : '';
    const entries = [];
    for (const r of rows.results || []) {
      if (dir && !r.path.startsWith(prefix)) continue;
      const rest = dir ? r.path.slice(prefix.length) : r.path;
      if (!rest || rest.includes('/')) continue;
      entries.push({
        name: rest,
        path: r.path,
        isDirectory: Boolean(r.is_dir),
        size: r.is_dir ? (rows.results || []).filter((x) => x.path.startsWith(`${r.path}/`) && !x.path.slice(r.path.length + 1).includes('/')).length : new TextEncoder().encode(r.content || '').length,
        modifiedAt: r.modified_at,
      });
    }
    entries.sort((a, b) => (a.isDirectory !== b.isDirectory ? (a.isDirectory ? -1 : 1) : a.name.localeCompare(b.name)));
    return jsonResponse({ dir, entries });
  }

  const fileReadMatch = pathname.match(/^\/api\/files\/([^/]+)\/read$/);
  if (fileReadMatch && method === 'GET') {
    const instId = decodeURIComponent(fileReadMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:read')) return errorResponse(403, 'Missing required permission: files:read');
    const filePath = sanitizeRelPath(urlObj.searchParams.get('path') || '');
    if (!filePath) return errorResponse(400, 'File path is required.');
    if (live) {
      const res = await ampCallInstance(cfg, instId, 'FileManagerPlugin/GetFileChunk', { Filename: filePath, Position: 0, Length: 512 * 1024 });
      const content = base64ToUtf8(res?.Base64Data || '');
      return jsonResponse({ path: filePath, content, size: new TextEncoder().encode(content).length });
    }
    const row = await db.prepare('SELECT content, modified_at, is_dir FROM demo_files WHERE instance_id = ? AND path = ?').bind(instId, filePath).first();
    if (!row || row.is_dir) return errorResponse(404, `File not found: ${filePath}`);
    return jsonResponse({ path: filePath, content: row.content, size: new TextEncoder().encode(row.content).length, modifiedAt: row.modified_at });
  }

  const fileWriteMatch = pathname.match(/^\/api\/files\/([^/]+)\/write$/);
  if (fileWriteMatch && method === 'POST') {
    const instId = decodeURIComponent(fileWriteMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:write')) return errorResponse(403, 'Missing required permission: files:write');
    const body = await readJsonBody(req);
    const filePath = sanitizeRelPath(body.path || '');
    if (!filePath) return errorResponse(400, 'File path is required.');
    const content = String(body.content ?? '');
    const size = new TextEncoder().encode(content).length;
    if (size > 2 * 1024 * 1024) return errorResponse(400, 'File exceeds 2 MB editing limit.');
    if (live) {
      await ampCallInstance(cfg, instId, 'FileManagerPlugin/WriteFileChunk', {
        Filename: filePath,
        Data: utf8ToBase64(content),
        Offset: 0,
        FinalChunk: true,
      });
    } else {
      const now = new Date().toISOString();
      await db
        .prepare('INSERT INTO demo_files (instance_id, path, is_dir, content, modified_at) VALUES (?, ?, 0, ?, ?) ON CONFLICT(instance_id, path) DO UPDATE SET content = excluded.content, modified_at = excluded.modified_at')
        .bind(instId, filePath, content, now)
        .run();
      const inst = await getDemoInstanceRaw(db, instId);
      if (inst) {
        inst.events.unshift({ ts: now, type: 'config', message: `${user.username} saved ${filePath}` });
        inst.events = inst.events.slice(0, 20);
        await saveDemoInstance(db, inst);
      }
    }
    await addAudit(db, { actor: user.username, action: 'file_save', target: `${instId}:${filePath}`, detail: `Saved file (${size} bytes).`, mode: live ? 'live' : 'demo' });
    return jsonResponse({ ok: true, path: filePath, size });
  }

  const fileMkdirMatch = pathname.match(/^\/api\/files\/([^/]+)\/mkdir$/);
  if (fileMkdirMatch && method === 'POST') {
    const instId = decodeURIComponent(fileMkdirMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:write')) return errorResponse(403, 'Missing required permission: files:write');
    const body = await readJsonBody(req);
    const dirPath = sanitizeRelPath(body.path || '');
    if (!dirPath) return errorResponse(400, 'Directory path is required.');
    if (live) {
      await ampCallInstance(cfg, instId, 'FileManagerPlugin/CreateDirectory', { NewPath: dirPath });
    } else {
      await db
        .prepare('INSERT OR IGNORE INTO demo_files (instance_id, path, is_dir, content, modified_at) VALUES (?, ?, 1, ?, ?)')
        .bind(instId, dirPath, '', new Date().toISOString())
        .run();
    }
    await addAudit(db, { actor: user.username, action: 'file_mkdir', target: `${instId}:${dirPath}`, detail: 'Created directory.', mode: live ? 'live' : 'demo' });
    return jsonResponse({ ok: true, path: dirPath });
  }

  const fileRenameMatch = pathname.match(/^\/api\/files\/([^/]+)\/rename$/);
  if (fileRenameMatch && method === 'POST') {
    const instId = decodeURIComponent(fileRenameMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:write')) return errorResponse(403, 'Missing required permission: files:write');
    const body = await readJsonBody(req);
    const cleanOld = sanitizeRelPath(body.oldPath || '');
    const cleanNew = sanitizeFilename(body.newName || '');
    if (live) {
      await ampCallInstance(cfg, instId, 'FileManagerPlugin/RenameFile', { Filename: cleanOld, NewFilename: cleanNew });
    } else {
      const parts = cleanOld.split('/');
      parts.pop();
      const targetPath = parts.length ? `${parts.join('/')}/${cleanNew}` : cleanNew;
      const now = new Date().toISOString();
      const row = await db.prepare('SELECT is_dir FROM demo_files WHERE instance_id = ? AND path = ?').bind(instId, cleanOld).first();
      if (!row) return errorResponse(404, 'File or folder not found.');
      await db.prepare('UPDATE demo_files SET path = ?, modified_at = ? WHERE instance_id = ? AND path = ?').bind(targetPath, now, instId, cleanOld).run();
      if (row.is_dir) {
        const children = await db.prepare('SELECT path FROM demo_files WHERE instance_id = ? AND path LIKE ?').bind(instId, `${cleanOld}/%`).all();
        const stmts = (children.results || []).map((c) => {
          const updated = `${targetPath}/${c.path.slice(cleanOld.length + 1)}`;
          return db.prepare('UPDATE demo_files SET path = ? WHERE instance_id = ? AND path = ?').bind(updated, instId, c.path);
        });
        if (stmts.length) await db.batch(stmts);
      }
    }
    await addAudit(db, { actor: user.username, action: 'file_rename', target: `${instId}:${cleanOld}`, detail: `Renamed to ${cleanNew}.`, mode: live ? 'live' : 'demo' });
    return jsonResponse({ ok: true });
  }

  const fileDeleteMatch = pathname.match(/^\/api\/files\/([^/]+)\/delete$/);
  if (fileDeleteMatch && method === 'POST') {
    const instId = decodeURIComponent(fileDeleteMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:delete')) return errorResponse(403, 'Missing required permission: files:delete');
    const body = await readJsonBody(req);
    const targetPath = sanitizeRelPath(body.path || '');
    if (!targetPath) return errorResponse(400, 'Target path is required.');
    if (live) {
      await ampCallInstance(cfg, instId, 'FileManagerPlugin/TrashFile', { Filename: targetPath });
    } else {
      await db
        .prepare('DELETE FROM demo_files WHERE instance_id = ? AND (path = ? OR path LIKE ?)')
        .bind(instId, targetPath, `${targetPath}/%`)
        .run();
    }
    await addAudit(db, { actor: user.username, action: 'file_delete', target: `${instId}:${targetPath}`, detail: 'Deleted file or folder.', mode: live ? 'live' : 'demo' });
    return jsonResponse({ ok: true });
  }

  // --- Analytics ---
  if (pathname === '/api/analytics/overview' && method === 'GET') {
    if (!hasPermission(user, 'analytics:view')) return errorResponse(403, 'Missing required permission: analytics:view');
    const range = urlObj.searchParams.get('range') || '1h';
    const visible = await listVisibleInstances();
    const statusCounts = { running: 0, starting: 0, stopping: 0, stopped: 0, updating: 0 };
    let totalPlayers = 0;
    let totalPlayersMax = 0;
    let totalMemUsedMb = 0;
    let totalMemMaxMb = 0;
    let totalDiskUsedGb = 0;
    let totalDiskMaxGb = 0;
    let cpuSum = 0;
    let activeCount = 0;

    const instances = visible.map((inst) => {
      statusCounts[inst.status] = (statusCounts[inst.status] || 0) + 1;
      totalPlayers += inst.playersOnline;
      totalPlayersMax += inst.playersMax;
      totalMemUsedMb += inst.memoryUsedMb;
      totalMemMaxMb += inst.memoryTotalMb;
      totalDiskUsedGb += inst.diskUsedGb;
      totalDiskMaxGb += inst.diskTotalGb;
      if (inst.status === 'running' || inst.status === 'starting') {
        cpuSum += inst.cpuPercent;
        activeCount += 1;
      }
      const series = synthesizeSeries(inst, range);
      const { console: _c, ...safeInst } = inst;
      return {
        ...safeInst,
        cpuSparkline: series.slice(-24).map((p) => p.cpu),
        memSparkline: series.slice(-24).map((p) => p.memGb),
      };
    });

    return jsonResponse({
      mode: live ? 'live' : 'demo',
      range,
      generatedAt: new Date().toISOString(),
      summary: {
        totalInstances: instances.length,
        activeInstances: activeCount,
        statusCounts,
        totalPlayers,
        totalPlayersMax,
        avgCpu: activeCount > 0 ? +(cpuSum / activeCount).toFixed(1) : 0,
        totalMemUsedGb: +(totalMemUsedMb / 1024).toFixed(1),
        totalMemMaxGb: +(totalMemMaxMb / 1024).toFixed(1),
        totalDiskUsedGb: +totalDiskUsedGb.toFixed(1),
        totalDiskMaxGb: +totalDiskMaxGb.toFixed(1),
        fleetHealth: instances.length ? Math.round((activeCount / instances.length) * 100) : 100,
      },
      instances,
    });
  }

  const analyticsInstMatch = pathname.match(/^\/api\/analytics\/instance\/([^/]+)$/);
  if (analyticsInstMatch && method === 'GET') {
    const instId = decodeURIComponent(analyticsInstMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'analytics:view')) return errorResponse(403, 'Missing required permission: analytics:view');
    const range = urlObj.searchParams.get('range') || '1h';
    const visible = await listVisibleInstances();
    const inst = visible.find((i) => i.id === instId);
    if (!inst) return errorResponse(404, 'Instance not found.');
    const { console: _c, ...safeInst } = inst;
    return jsonResponse({
      mode: live ? 'live' : 'demo',
      range,
      instance: safeInst,
      series: synthesizeSeries(inst, range),
    });
  }

  // --- Accounts & Audit (Admin Only) ---
  if (pathname === '/api/users' && method === 'GET') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    const rows = await db.prepare('SELECT * FROM users ORDER BY created_at ASC').all();
    return jsonResponse({ users: (rows.results || []).map(mapUserRow), allPermissions: ALL_PERMISSIONS });
  }

  if (pathname === '/api/users' && method === 'POST') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    const body = await readJsonBody(req);
    const uname = String(body.username || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(uname)) return errorResponse(400, 'Username must be 3-32 characters (letters, numbers, ., _, -).');
    if (!body.password || String(body.password).length < 6) return errorResponse(400, 'Password must be at least 6 characters.');
    const dup = await db.prepare('SELECT id FROM users WHERE lower(username) = ?').bind(uname).first();
    if (dup) return errorResponse(400, 'Username already exists.');

    const role = ['admin', 'editor', 'viewer'].includes(body.role) ? body.role : 'editor';
    const perms = role === 'admin'
      ? ALL_PERMISSIONS
      : Array.isArray(body.permissions)
        ? body.permissions.filter((p) => ALL_PERMISSIONS.includes(p))
        : ROLE_DEFAULTS[role];
    const allowed = role === 'admin'
      ? ['*']
      : Array.isArray(body.allowedInstances)
        ? [...new Set(body.allowedInstances.map((s) => String(s).trim()).filter(Boolean))]
        : [];
    const id = `usr_${randomHex(6)}`;
    const now = new Date().toISOString();
    const displayName = String(body.displayName || uname).trim().slice(0, 64);
    const email = String(body.email || '').trim().slice(0, 120);
    const active = body.active !== false ? 1 : 0;
    const pwHash = await hashPassword(body.password);

    await db
      .prepare('INSERT INTO users (id, username, display_name, email, role, password_hash, active, allowed_instances, permissions, must_change_password, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)')
      .bind(id, uname, displayName, email, role, pwHash, active, JSON.stringify(allowed), JSON.stringify(perms), now)
      .run();
    await addAudit(db, { actor: user.username, action: 'user_create', target: uname, detail: `Created ${role} account (${allowed.length} scope entries).`, mode: live ? 'live' : 'demo' });
    const created = await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    return jsonResponse({ user: mapUserRow(created) }, 201);
  }

  const userMatch = pathname.match(/^\/api\/users\/([^/]+)$/);
  if (userMatch && method === 'PUT') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    const targetId = decodeURIComponent(userMatch[1]);
    const target = await db.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first();
    if (!target) return errorResponse(404, 'Account not found.');
    const body = await readJsonBody(req);
    const nextRole = ['admin', 'editor', 'viewer'].includes(body.role) ? body.role : target.role;
    const nextActive = body.active !== undefined ? (body.active ? 1 : 0) : target.active;
    if (target.role === 'admin' && (nextRole !== 'admin' || !nextActive)) {
      const admCount = await db.prepare(`SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND active = 1`).first();
      if ((admCount?.cnt || 0) <= 1) return errorResponse(400, 'Cannot demote or disable the last active admin account.');
    }
    const nextDisplay = body.displayName !== undefined ? String(body.displayName).trim().slice(0, 64) || target.username : target.display_name;
    const nextEmail = body.email !== undefined ? String(body.email).trim().slice(0, 120) : target.email;
    const nextAllowed = nextRole === 'admin' ? ['*'] : (Array.isArray(body.allowedInstances) ? body.allowedInstances : JSON.parse(target.allowed_instances));
    const nextPerms = nextRole === 'admin' ? ALL_PERMISSIONS : (Array.isArray(body.permissions) ? body.permissions.filter((p) => ALL_PERMISSIONS.includes(p)) : JSON.parse(target.permissions));
    let nextHash = target.password_hash;
    if (body.password) {
      if (String(body.password).length < 6) return errorResponse(400, 'Password must be at least 6 characters.');
      nextHash = await hashPassword(body.password);
    }
    await db
      .prepare('UPDATE users SET display_name = ?, email = ?, role = ?, active = ?, allowed_instances = ?, permissions = ?, password_hash = ? WHERE id = ?')
      .bind(nextDisplay, nextEmail, nextRole, nextActive, JSON.stringify(nextAllowed), JSON.stringify(nextPerms), nextHash, targetId)
      .run();
    if (!nextActive) {
      await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId).run();
    }
    await addAudit(db, { actor: user.username, action: 'user_update', target: target.username, detail: `Updated ${nextRole} permissions/status.`, mode: live ? 'live' : 'demo' });
    const updated = await db.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first();
    return jsonResponse({ user: mapUserRow(updated) });
  }

  if (userMatch && method === 'DELETE') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    const targetId = decodeURIComponent(userMatch[1]);
    if (targetId === user.id) return errorResponse(400, 'You cannot delete your own active account.');
    const target = await db.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first();
    if (!target) return errorResponse(404, 'Account not found.');
    if (target.role === 'admin') {
      const admCount = await db.prepare(`SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND active = 1`).first();
      if ((admCount?.cnt || 0) <= 1) return errorResponse(400, 'Cannot delete the last active admin account.');
    }
    await db.batch([
      db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId),
      db.prepare('DELETE FROM users WHERE id = ?').bind(targetId),
    ]);
    await addAudit(db, { actor: user.username, action: 'user_delete', target: target.username, detail: 'Deleted account.', mode: live ? 'live' : 'demo' });
    return jsonResponse({ ok: true });
  }

  if (pathname === '/api/audit' && method === 'GET') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    const limit = Math.min(Math.max(1, Number(urlObj.searchParams.get('limit') || 80)), MAX_AUDIT_ENTRIES);
    const rows = await db.prepare('SELECT * FROM audit_log ORDER BY timestamp DESC LIMIT ?').bind(limit).all();
    return jsonResponse({ entries: rows.results || [] });
  }

  return errorResponse(404, 'API endpoint not found.');
}

// ---------------- Worker Entrypoint ----------------

export default {
  async fetch(request, env, ctx) {
    const urlObj = new URL(request.url);
    if (urlObj.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, urlObj);
      } catch (err) {
        const msg = err?.message || 'Internal server error.';
        console.error(JSON.stringify({ level: 'error', path: urlObj.pathname, method: request.method, error: msg }));
        const status = /not found/i.test(msg)
          ? 404
          : /already exists|invalid|required|cannot|must be|exceeds/i.test(msg)
            ? 400
            : 500;
        return errorResponse(status, msg);
      }
    }

    const assetRes = await env.ASSETS.fetch(request);
    const headers = new Headers(assetRes.headers);
    const sec = securityHeaders();
    for (const [k, v] of Object.entries(sec)) headers.set(k, v);
    return new Response(assetRes.body, { status: assetRes.status, headers });
  },
};
