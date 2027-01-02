/**
 * AMP Command Center — Cloudflare Workers + D1 Backend
 */
const COOKIE_NAME = 'amp_cc_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_AUDIT_ENTRIES = 300;
const PBKDF2_ITERATIONS = 100000;
const ALL_PERMISSIONS = ['instances:view','instances:power','instances:console','files:read','files:write','files:delete','analytics:view'];
const ROLE_DEFAULTS = {
  admin: [...ALL_PERMISSIONS],
  editor: ['instances:view','instances:power','instances:console','files:read','files:write','analytics:view'],
  viewer: ['instances:view','files:read','analytics:view'],
};
function bytesToHex(bytes) { return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''); }
function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function timingSafeEqualBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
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
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' }, key, 256);
  return 'pbkdf2:' + PBKDF2_ITERATIONS + ':' + bytesToHex(salt) + ':' + bytesToHex(new Uint8Array(bits));
}
async function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.startsWith('pbkdf2:')) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 4) return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 1000) return false;
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, expected.length * 8);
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
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data: https://cdn.modrinth.com https://*.modrinth.com https://images.steamusercontent.com https://*.steamusercontent.com https://steamuserimages-a.akamaihd.net https://*.steamstatic.com; connect-src 'self'",
    ...extra,
  };
}
function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: securityHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders }),
  });
}
function errorResponse(status, message) { return jsonResponse({ error: message }, status); }
function parseCookies(req) {
  const header = req.headers.get('cookie') || '';
  const map = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try { map[key] = decodeURIComponent(val); } catch { map[key] = val; }
  }
  return map;
}
function buildSessionCookie(token, isHttps, maxAge = 86400) {
  const parts = [COOKIE_NAME + '=' + encodeURIComponent(token), 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=' + maxAge];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}
function sanitizeRelPath(raw) {
  const s = String(raw || '').replace(/\\/g, '/').replace(/\0/g, '').trim();
  const parts = s.split('/').filter(Boolean);
  for (const part of parts) { if (part === '..' || part === '.') throw new Error('Invalid relative path.'); }
  return parts.join('/');
}
function sanitizeFilename(raw) {
  const s = String(raw || '').replace(/\\/g, '/').replace(/\0/g, '').trim();
  if (!s || s.includes('/') || s === '..' || s === '.') throw new Error('Invalid file or folder name.');
  return s;
}
function normalizeBaseUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('AMP server URL is required.');
  let parsed;
  try { parsed = new URL(trimmed); } catch { throw new Error('Invalid AMP server URL. Use http:// or https://'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('AMP server URL must start with http:// or https://');
  return parsed.toString().replace(/\/+$/, '');
}
async function readJsonBody(req) {
  const contentLen = Number(req.headers.get('content-length') || 0);
  if (contentLen > 3 * 1024 * 1024) throw new Error('Request payload too large.');
  const text = await req.text();
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw new Error('Invalid JSON request body.'); }
}
function mapUserRow(row) {
  if (!row) return null;
  return {
    id: row.id, username: row.username, displayName: row.display_name, email: row.email || '',
    role: row.role, active: Boolean(row.active), allowedInstances: JSON.parse(row.allowed_instances || '[]'),
    permissions: JSON.parse(row.permissions || '[]'), mustChangePassword: Boolean(row.must_change_password),
    createdAt: row.created_at, lastLoginAt: row.last_login_at || null,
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
  return Array.isArray(user.allowedInstances) && (user.allowedInstances.includes('*') || user.allowedInstances.includes(instanceId));
}
function buildSeedInstances() {
  const now = Date.now();
  return [
    { id: 'inst-mc-paper', name: 'Survival Realm — Paper 1.21', instanceName: 'MinecraftPaper01', module: 'Minecraft', target: 'node-alpha.local', endpoint: 'play.domain.com:25565', port: 25565, status: 'running', running: true, cpuPercent: 42.6, memoryUsedMb: 9420, memoryTotalMb: 16384, memoryPercent: 57.5, diskUsedGb: 38.4, diskTotalGb: 100, playersOnline: 18, playersMax: 40, tps: 19.8, netInKbps: 384, netOutKbps: 692, uptimeSeconds: 412830, version: '1.21.4-paper-182', lastRestart: new Date(now - 412830000).toISOString(), restarts24h: 0, events: [{ ts: new Date(now - 7200000).toISOString(), type: 'backup', message: 'Scheduled world backup completed (1.42 GB)' }, { ts: new Date(now - 32400000).toISOString(), type: 'config', message: 'alex.editor updated server.properties' }], console: [{ ts: new Date(now - 48000).toISOString(), source: 'Server', level: 'info', message: '[INFO]: Done (14.219s)! For help, type "help"' }, { ts: new Date(now - 24000).toISOString(), source: 'Server', level: 'info', message: '[INFO]: NovaCraft joined the game (18/40)' }] },
    { id: 'inst-valheim', name: 'Valheim Nordic Dedicated', instanceName: 'Valheim01', module: 'Valheim', target: 'node-alpha.local', endpoint: 'valheim.domain.com:2456', port: 2456, status: 'running', running: true, cpuPercent: 28.4, memoryUsedMb: 5120, memoryTotalMb: 12288, memoryPercent: 41.7, diskUsedGb: 18.2, diskTotalGb: 60, playersOnline: 7, playersMax: 10, tps: 20.0, netInKbps: 165, netOutKbps: 290, uptimeSeconds: 189400, version: '0.219.16-bepinex', lastRestart: new Date(now - 189400000).toISOString(), restarts24h: 1, events: [{ ts: new Date(now - 64800000).toISOString(), type: 'restart', message: 'Automated daily maintenance restart' }], console: [{ ts: new Date(now - 22000).toISOString(), source: 'ZNet', level: 'info', message: 'Connections 7 ZDOs:184920 sent:42 recv:18' }] },
    { id: 'inst-palworld', name: 'Palworld Co-Op Frontier', instanceName: 'Palworld01', module: 'Palworld', target: 'node-beta.local', endpoint: 'pal.domain.com:8211', port: 8211, status: 'running', running: true, cpuPercent: 68.2, memoryUsedMb: 19456, memoryTotalMb: 24576, memoryPercent: 79.2, diskUsedGb: 26.8, diskTotalGb: 80, playersOnline: 14, playersMax: 32, tps: 18.4, netInKbps: 512, netOutKbps: 940, uptimeSeconds: 74200, version: '0.4.12-steam', lastRestart: new Date(now - 74200000).toISOString(), restarts24h: 2, events: [{ ts: new Date(now - 3600000).toISOString(), type: 'warn', message: 'Memory usage crossed 75% threshold' }], console: [{ ts: new Date(now - 55000).toISOString(), source: 'PalServer', level: 'info', message: 'Server FPS: 58.2 | Active Players: 14/32' }] },
    { id: 'inst-cs2', name: 'CS2 Competitive Arena', instanceName: 'CS2Arena01', module: 'Counter-Strike 2', target: 'node-beta.local', endpoint: 'cs2.domain.com:27015', port: 27015, status: 'running', running: true, cpuPercent: 34.1, memoryUsedMb: 4096, memoryTotalMb: 8192, memoryPercent: 50.0, diskUsedGb: 52.6, diskTotalGb: 90, playersOnline: 10, playersMax: 12, tps: 64.0, netInKbps: 295, netOutKbps: 610, uptimeSeconds: 298000, version: '1.40.6-src2', lastRestart: new Date(now - 298000000).toISOString(), restarts24h: 0, events: [{ ts: new Date(now - 21600000).toISOString(), type: 'update', message: 'SteamCMD checked — already up to date' }], console: [{ ts: new Date(now - 40000).toISOString(), source: 'SRCDS', level: 'info', message: 'Map loaded: de_mirage | 10/12 players connected' }] },
    { id: 'inst-terraria', name: 'Terraria Calamity Mod', instanceName: 'Terraria01', module: 'tModLoader', target: 'node-alpha.local', endpoint: 'terraria.domain.com:7777', port: 7777, status: 'stopped', running: false, cpuPercent: 0.2, memoryUsedMb: 128, memoryTotalMb: 6144, memoryPercent: 2.1, diskUsedGb: 8.9, diskTotalGb: 40, playersOnline: 0, playersMax: 16, tps: 0, netInKbps: 0, netOutKbps: 0, uptimeSeconds: 0, version: '2025.01-tmod', lastRestart: new Date(now - 115200000).toISOString(), restarts24h: 0, events: [{ ts: new Date(now - 39600000).toISOString(), type: 'stop', message: 'Instance stopped cleanly by admin' }], console: [{ ts: new Date(now - 39598000).toISOString(), source: 'tMod', level: 'info', message: 'Server stopped gracefully.' }] },
    { id: 'inst-factorio', name: 'Factorio Space Age', instanceName: 'Factorio01', module: 'Factorio', target: 'node-gamma.local', endpoint: 'factory.domain.com:34197', port: 34197, status: 'starting', running: true, cpuPercent: 54.0, memoryUsedMb: 3840, memoryTotalMb: 8192, memoryPercent: 46.9, diskUsedGb: 14.3, diskTotalGb: 50, playersOnline: 2, playersMax: 24, tps: 59.6, netInKbps: 92, netOutKbps: 148, uptimeSeconds: 185, version: '2.0.32-space', lastRestart: new Date(now - 185000).toISOString(), restarts24h: 3, events: [{ ts: new Date(now - 185000).toISOString(), type: 'start', message: 'Warming up megabase save file (118 MB)' }], console: [{ ts: new Date(now - 10000).toISOString(), source: 'Factorio', level: 'info', message: 'Hosting game at IP ADDR:({0.0.0.0:34197})' }] },
  ];
}
function buildSeedFiles() {
  const now = new Date().toISOString();
  return [
    ['inst-mc-paper', 'server.properties', 0, '# Minecraft server properties (managed by AMP)\nmotd=\\u00a7bExample Survival Realm \\u00a77| Paper 1.21\nserver-port=25565\nmax-players=40\ndifficulty=normal\ngamemode=survival\nview-distance=10\nsimulation-distance=8\nallow-flight=false\nwhite-list=false\nonline-mode=true\npvp=true\nspawn-protection=16\nlevel-name=world\n', now],
    ['inst-mc-paper', 'bukkit.yml', 0, 'settings:\n  allow-end: true\n  warn-on-overload: true\nspawn-limits:\n  monsters: 70\n  animals: 10\n', now],
    ['inst-mc-paper', 'ops.json', 0, JSON.stringify([{ uuid: '89fa-33c1-0001', name: 'ServerAdmin', level: 4, bypassesPlayerLimit: true }], null, 2), now],
    ['inst-mc-paper', 'plugins', 1, '', now],
    ['inst-mc-paper', 'plugins/EssentialsX', 1, '', now],
    ['inst-mc-paper', 'plugins/EssentialsX/config.yml', 0, '# EssentialsX config\nops-name-color: "4"\nteleport-cooldown: 5\nstarting-balance: 250\n', now],
    ['inst-mc-paper', 'logs', 1, '', now],
    ['inst-mc-paper', 'logs/latest.log', 0, '[INFO]: Starting minecraft server version 1.21.4\n[INFO]: Done (14.219s)!\n', now],
    ['inst-valheim', 'start_server.sh', 0, '#!/bin/bash\n./valheim_server.x86_64 -name "Nordic Haven" -port 2456 -world "Midgard" -public 1\n', now],
    ['inst-valheim', 'adminlist.txt', 0, '// Admin IDs\n76561198012345678\n', now],
    ['inst-palworld', 'PalWorldSettings.ini', 0, '[/Script/Pal.PalGameWorldSettings]\nOptionSettings=(ExpRate=1.5,ServerPlayerMaxNum=32,ServerName="Example Frontier",ServerPort=8211)\n', now],
    ['inst-cs2', 'server.cfg', 0, 'hostname "Example Competitive Arena"\nmp_maxrounds 24\nmp_overtime_enable 1\n', now],
    ['inst-terraria', 'serverconfig.txt', 0, 'worldname=CalamityPrime\nmaxplayers=16\nport=7777\n', now],
    ['inst-factorio', 'server-settings.json', 0, JSON.stringify({ name: 'Example Space Age', max_players: 24, autosave_interval: 10 }, null, 2), now],
  ];
}
async function ensureSeeded(db) {
  const existing = await db.prepare('SELECT COUNT(*) AS cnt FROM users').first();
  if (existing && existing.cnt > 0) return;
  const now = new Date().toISOString();
  const [adminHash, editorHash, viewerHash] = await Promise.all([hashPassword('CHANGE_ME_ADMIN_PASSWORD'), hashPassword('CHANGE_ME_EDITOR_PASSWORD'), hashPassword('CHANGE_ME_VIEWER_PASSWORD')]);
  const stmts = [
    db.prepare("INSERT OR IGNORE INTO amp_config (id, mode, base_url, username, password, remember_me, allow_insecure_tls, last_status) VALUES (1, 'demo', '', '', '', 1, 0, 'unconfigured')"),
    db.prepare('INSERT OR IGNORE INTO users (id, username, display_name, email, role, password_hash, active, allowed_instances, permissions, must_change_password, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)').bind('usr_admin', 'admin', 'Server Admin', 'admin@domain.com', 'admin', adminHash, JSON.stringify(['*']), JSON.stringify(ROLE_DEFAULTS.admin), 1, now),
    db.prepare('INSERT OR IGNORE INTO users (id, username, display_name, email, role, password_hash, active, allowed_instances, permissions, must_change_password, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)').bind('usr_editor_mc', 'alex.editor', 'Alex Rivera', 'alex@domain.com', 'editor', editorHash, JSON.stringify(['inst-mc-paper', 'inst-palworld', 'inst-terraria']), JSON.stringify(ROLE_DEFAULTS.editor), 0, now),
    db.prepare('INSERT OR IGNORE INTO users (id, username, display_name, email, role, password_hash, active, allowed_instances, permissions, must_change_password, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)').bind('usr_viewer_ops', 'sam.viewer', 'Sam Patel', 'sam@domain.com', 'viewer', viewerHash, JSON.stringify(['inst-mc-paper', 'inst-valheim', 'inst-cs2', 'inst-factorio']), JSON.stringify(ROLE_DEFAULTS.viewer), 0, now),
    db.prepare('INSERT OR IGNORE INTO audit_log (id, timestamp, actor, action, target, detail, mode) VALUES (?, ?, ?, ?, ?, ?, ?)').bind('aud_' + randomHex(6), now, 'system', 'bootstrap', 'portal.domain.com',
    'testportal.domain.com', 'Initialized Cloudflare Workers + D1 portal.', 'demo'),
  ];
  for (const inst of buildSeedInstances()) stmts.push(db.prepare('INSERT OR IGNORE INTO demo_instances (id, data) VALUES (?, ?)').bind(inst.id, JSON.stringify(inst)));
  for (const f of buildSeedFiles()) stmts.push(db.prepare('INSERT OR IGNORE INTO demo_files (instance_id, path, is_dir, content, modified_at) VALUES (?, ?, ?, ?, ?)').bind(...f));
  await db.batch(stmts);
}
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
    out.push({
      ts: Math.round(now - totalSpan * (i / Math.max(1, points - 1))),
      cpu: running ? Math.max(2, Math.min(96, +(inst.cpuPercent + wave * 11 + jitter).toFixed(1))) : 0.3,
      memGb: running ? Math.max(0.4, Math.min(maxMemGb, +(baseMemGb + wave * 0.55 + jitter * 0.04).toFixed(2))) : 0.15,
      players: running ? Math.max(0, Math.min(inst.playersMax, Math.round(inst.playersOnline + wave * (inst.playersMax * 0.14)))) : 0,
      netIn: running ? Math.max(12, Math.round(netBase * (0.7 + (wave + 1) * 0.32))) : 0,
      netOut: running ? Math.max(18, Math.round(netBase * 1.45 * (0.7 + (wave + 1) * 0.32))) : 0,
      status: running ? 'running' : inst.status,
    });
  }
  return out;
}
function jitterDemoInstance(inst) {
  if (inst.status !== 'running' && inst.status !== 'starting') return inst;
  const phase = Math.floor(Date.now() / 5000) + inst.id.length * 7;
  const wave = Math.sin(phase * 0.45);
  return { ...inst, cpuPercent: +Math.max(3, Math.min(96, inst.cpuPercent + wave * 2.4)).toFixed(1), netInKbps: Math.max(15, Math.round(inst.netInKbps + wave * 22)), netOutKbps: Math.max(25, Math.round(inst.netOutKbps + wave * 38)) };
}
async function ampPost(url, payload) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'AMP-Command-Center-CF/1.0', 'Cache-Control': 'no-cache' };
  const bodyObj = payload ? { ...payload } : {};
  if (bodyObj.SESSIONID) {
    headers.Authorization = 'Bearer ' + bodyObj.SESSIONID;
  }
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(bodyObj), cf: { cacheTtl: 0 } });
  const text = await res.text();
  if (!res.ok) throw new Error('AMP API HTTP ' + res.status + ': ' + text.slice(0, 180));
  const data = text ? JSON.parse(text) : {};
  if (data?.Error) throw new Error(data.Error.Message || data.Title || 'AMP API returned an error.');
  if (data?.Title && data?.Message && data?.StackTrace !== undefined) throw new Error(data.Title + ': ' + data.Message);
  return data;
}
async function ampLogin(cfg, twoFactorToken = '') {
  const cleanUrl = normalizeBaseUrl(cfg.base_url || cfg.baseUrl);
  const res = await ampPost(cleanUrl + '/API/Core/Login', { username: cfg.username, password: cfg.password, token: twoFactorToken, rememberMe: true });
  if (!res?.success || !res?.sessionID) throw new Error(res?.resultReason || 'AMP login failed.');
  return { cleanUrl, sessionId: res.sessionID };
}
function mapAppState(code, running) {
  const n = Number(code);
  if (n === 20) return 'running';
  if (n === 10 || n === 30) return 'starting';
  if (n === 40) return 'stopping';
  if (n === 50) return 'sleeping';
  if (n === 70 || n === 75 || n === 80) return 'updating';
  if (n === 0) return 'stopped';
  return running ? 'running' : 'stopped';
}
async function ampCallInstance(cfg, instanceId, endpoint, body = {}) {
  const ads = await ampLogin(cfg);
  const instUrl = ads.cleanUrl + '/API/ADSModule/Servers/' + encodeURIComponent(instanceId);
  const loginRes = await ampPost(instUrl + '/API/Core/Login', { username: cfg.username, password: cfg.password, token: '', rememberMe: true });
  if (!loginRes?.success || !loginRes?.sessionID) throw new Error('Could not authenticate to target AMP instance.');
  return ampPost(instUrl + '/API/' + endpoint, { ...body, SESSIONID: loginRes.sessionID });
}
function unwrapAmpTargets(raw) {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.result)) return raw.result;
  if (Array.isArray(raw?.AvailableInstances)) return [{ FriendlyName: 'ADS Primary', AvailableInstances: raw.AvailableInstances }];
  if (Array.isArray(raw?.result?.AvailableInstances)) return [{ FriendlyName: 'ADS Primary', AvailableInstances: raw.result.AvailableInstances }];
  return [];
}
function parseAmpUptime(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.floor(raw));
  const str = String(raw || '').trim();
  if (!str) return 0;
  const parts = str.replace(/\./g, ':').split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 4) return parts[0] * 86400 + parts[1] * 3600 + parts[2] * 60 + parts[3];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}
async function ampCallInstanceWithAds(adsUrl, cfg, instanceId, endpoint, body = {}) {
  const instUrl = adsUrl + '/API/ADSModule/Servers/' + encodeURIComponent(instanceId);
  let lastErr = null;
  for (let i = 0; i < 2; i += 1) {
    try {
      const loginRes = await ampPost(instUrl + '/API/Core/Login', { username: cfg.username, password: cfg.password, token: '', rememberMe: true });
      if (!loginRes?.success || !loginRes?.sessionID) throw new Error('Could not authenticate to target AMP instance.');
      return await ampPost(instUrl + '/API/' + endpoint, { ...body, SESSIONID: loginRes.sessionID });
    } catch (err) {
      lastErr = err;
      if (!/Session\.Exists|Unauthorized|session/i.test(err.message || '') || i === 1) throw err;
    }
  }
  throw lastErr;
}
async function scanInstanceDiskBytes(adsUrl, cfg, instanceId) {
  // Login once to the child instance to reuse session for directory walk
  const instUrl = adsUrl + '/API/ADSModule/Servers/' + encodeURIComponent(instanceId);
  const loginRes = await ampPost(instUrl + '/API/Core/Login', { username: cfg.username, password: cfg.password, token: '', rememberMe: true });
  if (!loginRes?.success || !loginRes?.sessionID) return { bytes: 0, partial: true };
  const sid = loginRes.sessionID;

  // Bounded BFS walk staying safely within Worker subrequest budgets
  const queue = [''];
  let totalBytes = 0;
  let visited = 0;
  const maxDirs = 18;
  let partial = false;
  while (queue.length > 0 && visited < maxDirs) {
    const batch = queue.splice(0, 6);
    visited += batch.length;
    const listings = await Promise.all(
      batch.map(async (dir) => {
        try {
          const res = await ampPost(instUrl + '/API/FileManagerPlugin/GetDirectoryListing', { SESSIONID: sid, Dir: dir });
          const arr = Array.isArray(res) ? res : (Array.isArray(res?.result) ? res.result : []);
          return { dir, arr };
        } catch {
          return { dir, arr: [] };
        }
      })
    );
    for (const { dir, arr } of listings) {
      for (const f of arr) {
        if (f.IsDirectory) {
          const name = String(f.Filename || '');
          if (name && !/^(AMP_Logs|LocalBackups)$/i.test(name)) {
            queue.push(dir ? dir + '/' + name : name);
          }
        } else {
          totalBytes += Math.max(0, Number(f.SizeBytes || 0));
        }
      }
    }
  }
  if (queue.length > 0) partial = true;
  return { bytes: totalBytes, partial };
}
async function fetchAdsInstancesWithRetry(cfg, attempts = 4) {
  let lastErr = null;
  const cleanUrl = normalizeBaseUrl(cfg.base_url || cfg.baseUrl);
  for (let i = 0; i < attempts; i += 1) {
    try {
      const loginRes = await ampPost(cleanUrl + '/API/Core/Login', {
        username: cfg.username,
        password: cfg.password,
        token: '',
        rememberMe: i % 2 === 1,
      });
      if (!loginRes?.success || !loginRes?.sessionID) throw new Error(loginRes?.resultReason || 'AMP login failed.');
      const ads = { cleanUrl, sessionId: loginRes.sessionID };
      const rawTargets = await ampPost(cleanUrl + '/API/ADSModule/GetInstances' + (i >= 1 ? '?SESSIONID=' + encodeURIComponent(loginRes.sessionID) : ''), { SESSIONID: loginRes.sessionID });
      return { ads, rawTargets };
    } catch (err) {
      lastErr = err;
      console.log(JSON.stringify({ level: 'warn', ampRetry: i + 1, err: err.message, attemptUrl: cleanUrl }));
      if (!/Session\.Exists|Unauthorized|session/i.test(err.message || '') || i === attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, 120 * (i + 1)));
    }
  }
  throw lastErr || new Error('Failed to reach AMP.');
}
const SHORT_DOMAIN_MAP = [
  [/minecraft.*bedrock/i, 'bedrock'],
  [/minecraft/i, 'mc'],
  [/conan|exiles/i, 'exiles'],
  [/valheim/i, 'val'],
  [/palworld/i, 'pal'],
  [/satisfactory/i, 'satis'],
  [/terraria|tmodloader/i, 'terraria'],
  [/factorio/i, 'fac'],
  [/counter.?strike.*2|\bcs2\b/i, 'cs2'],
  [/\brust\b/i, 'rust'],
  [/\bark\b/i, 'ark'],
  [/7\s*days/i, '7d2d'],
  [/zomboid/i, 'pz'],
  [/enshrouded/i, 'ensh'],
  [/core\s*keeper/i, 'ck'],
  [/v\s*rising/i, 'vrising'],
  [/space\s*engineers/i, 'se'],
  [/\bdayz\b/i, 'dayz'],
  [/don'?t\s*starve/i, 'dst'],
  [/garry'?s\s*mod|\bgmod\b/i, 'gmod'],
  [/team\s*fortress\s*2|\btf2\b/i, 'tf2'],
  [/left\s*4\s*dead\s*2|\bl4d2\b/i, 'l4d2'],
  [/subnautica/i, 'sub'],
  [/vintage\s*story/i, 'vs'],
  [/abiotic/i, 'abiotic'],
];
const RESERVED_SUBDOMAINS = new Set(['amp', 'portal', 'hub', 'www', 'mail', 'api', 'ns1', 'ns2']);
function slugifySubdomain(raw) {
  const s = String(raw || '').trim();
  for (const [re, short] of SHORT_DOMAIN_MAP) {
    if (re.test(s)) return short;
  }
  const cleaned = s.toLowerCase().replace(/\b(dedicated|server|edition|enhanced|mod|official|linux|windows|hosted|survival)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  let slug = 'play';
  if (words.length === 1) slug = words[0].slice(0, 10);
  else if (words.length > 1) slug = words[0].length >= 3 && words[0].length <= 8 ? words[0] : words.map((w) => w[0]).join('').slice(0, 6);
  slug = slug.replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '') || 'play';
  if (RESERVED_SUBDOMAINS.has(slug)) slug = slug + '-srv';
  return slug;
}
function slugifyHostname(name) {
  return slugifySubdomain(name) + '.domain.com';
}
function extractGamePort(inst) {
  const eps = Array.isArray(inst.ApplicationEndpoints) ? inst.ApplicationEndpoints : [];
  for (const ep of eps) {
    if (/sftp/i.test(ep.DisplayName || '')) continue;
    const m = String(ep.Endpoint || ep.Uri || '').match(/:(\d+)\b/);
    if (m && Number(m[1]) > 0 && Number(m[1]) !== Number(inst.Port)) return Number(m[1]);
  }
  if (/minecraft/i.test(inst.ModuleDisplayName || inst.FriendlyName || '')) return 25565;
  return Number(inst.Port || 0);
}
function buildJoinAddress(inst, domainMap) {
  const mapped = domainMap.get(inst.InstanceID);
  const hostname = mapped?.hostname || slugifyHostname(inst.FriendlyName || inst.ModuleDisplayName || inst.InstanceName);
  const gamePort = (mapped?.game_port > 0 ? mapped.game_port : extractGamePort(inst));
  if (hostname === 'mc.domain.com' && gamePort === 25565) {
    return { joinAddress: 'mc.domain.com', gamePort: 25565 };
  }
  return { joinAddress: gamePort > 0 ? hostname + ':' + gamePort : hostname, gamePort };
}
async function ensuredomainDomainRecord(db, env, instanceId, friendlyName, gamePort = 0, customSubdomain = '') {
  let cleanSub = String(customSubdomain || '').toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '').slice(0, 24);
  if (!cleanSub || RESERVED_SUBDOMAINS.has(cleanSub)) cleanSub = slugifySubdomain(friendlyName);
  const targetHost = cleanSub + '.domain.com';
  // Note: *.domain.com wildcard A -> 203.0.113.10 (DNS-only) resolves instantly!
  // If CF_DNS_TOKEN is configured, also register an explicit DNS record for dashboard visibility.
  if (env?.CF_DNS_TOKEN && !['mc.domain.com', 'exiles.domain.com', 'play.domain.com', 'amp.domain.com'].includes(targetHost)) {
    try {
      await fetch('https://api.cloudflare.com/client/v4/zones/YOUR_CF_ZONE_ID/dns_records', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.CF_DNS_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'A', name: targetHost, content: '203.0.113.10', proxied: false, ttl: 1, comment: 'Auto-created by AMP Portal for ' + friendlyName }),
      });
    } catch { /* wildcard still resolves instantly */ }
  }
  if (instanceId) {
    try {
      await db.prepare('INSERT OR REPLACE INTO instance_domains (instance_id, hostname, game_port, created_at) VALUES (?, ?, ?, ?)').bind(instanceId, targetHost, Number(gamePort || 0), new Date().toISOString()).run();
    } catch { /* ignore */ }
  }
  return targetHost;
}
async function fetchLiveInstances(cfg, db = null, ctx = null) {
  let ads, rawTargets;
  try {
    ({ ads, rawTargets } = await fetchAdsInstancesWithRetry(cfg, 4));
  } catch (err) {
    if (db) {
      try {
        const cached = await db.prepare('SELECT instances_json, updated_at FROM live_cache WHERE id = 1').first();
        if (cached?.instances_json) {
          const parsed = JSON.parse(cached.instances_json);
          const extraSec = Math.max(0, Math.floor((Date.now() - cached.updated_at) / 1000));
          return parsed.map((i) => ({ ...i, uptimeSeconds: i.running && i.uptimeSeconds > 0 ? i.uptimeSeconds + extraSec : i.uptimeSeconds }));
        }
      } catch { /* ignore cache miss */ }
    }
    throw err;
  }
  const targets = unwrapAmpTargets(rawTargets);
  const list = [];
  const cachedDisk = new Map();
  const domainMap = new Map();
  if (db) {
    try {
      const drows = await db.prepare('SELECT instance_id, hostname, game_port FROM instance_domains').all();
      for (const r of drows.results || []) domainMap.set(r.instance_id, r);
    } catch { /* ignore if table missing */ }
  }
  if (db) {
    try {
      const rows = await db.prepare('SELECT instance_id, bytes, partial, scanned_at FROM disk_cache').all();
      for (const r of rows.results || []) cachedDisk.set(r.instance_id, r);
    } catch { /* ignore if table missing */ }
  }
  const DISK_TTL_MS = 5 * 60 * 1000;
  const now = Date.now();
  for (const target of targets) {
    const targetName = target.FriendlyName || target.TargetName || 'ADS Target';
    const children = (Array.isArray(target.AvailableInstances) ? target.AvailableInstances : []).filter((inst) => inst.Module !== 'ADS');
    const statusMap = new Map();
    await Promise.all(
      children.map(async (inst) => {
        if (!inst.Running) return;
        try {
          const st = await ampCallInstanceWithAds(ads.cleanUrl, cfg, inst.InstanceID, 'Core/GetStatus', {});
          if (st) statusMap.set(inst.InstanceID, st);
        } catch { /* ignore per-instance status timeout */ }
      })
    );
    for (const inst of children) {
      const id = inst.InstanceID || inst.InstanceName;
      const liveStatus = statusMap.get(id);
      const metrics = liveStatus?.Metrics || inst.Metrics || {};
      const memRaw = Number(metrics['Memory Usage']?.RawValue ?? 0);
      const memMax = Number(metrics['Memory Usage']?.MaxValue ?? 0) || 4096;
      const state = mapAppState(liveStatus?.State ?? inst.AppState, inst.Running);
      const nativeDiskMb = Number(inst.DiskUsageMB ?? metrics['Disk Usage']?.RawValue ?? 0);
      let diskUsedGb = nativeDiskMb > 0 ? +(nativeDiskMb / 1024).toFixed(nativeDiskMb < 1024 ? 2 : 1) : 0;
      let diskPartial = false;

      if (diskUsedGb === 0 && db) {
        const cached = cachedDisk.get(id);
        if (cached && cached.bytes > 0) {
          const mb = cached.bytes / (1024 * 1024);
          diskUsedGb = +(mb / 1024).toFixed(mb < 1024 ? 2 : 1);
          diskPartial = Boolean(cached.partial);
        }
        const stale = !cached || (now - cached.scanned_at > DISK_TTL_MS);
        if (stale) {
          if (cached?.bytes > 0 && ctx?.waitUntil) {
            ctx.waitUntil((async () => {
              const res = await scanInstanceDiskBytes(ads.cleanUrl, cfg, id);
              if (res.bytes > 0) {
                await db.prepare('INSERT INTO disk_cache (instance_id, bytes, partial, scanned_at) VALUES (?, ?, ?, ?) ON CONFLICT(instance_id) DO UPDATE SET bytes = excluded.bytes, partial = excluded.partial, scanned_at = excluded.scanned_at').bind(id, res.bytes, res.partial ? 1 : 0, Date.now()).run();
              }
            })());
          } else {
            // First scan: compute synchronously so the user immediately sees real disk usage
            try {
              const res = await scanInstanceDiskBytes(ads.cleanUrl, cfg, id);
              if (res.bytes > 0) {
                const mb = res.bytes / (1024 * 1024);
                diskUsedGb = +(mb / 1024).toFixed(mb < 1024 ? 2 : 1);
                diskPartial = res.partial;
                await db.prepare('INSERT INTO disk_cache (instance_id, bytes, partial, scanned_at) VALUES (?, ?, ?, ?) ON CONFLICT(instance_id) DO UPDATE SET bytes = excluded.bytes, partial = excluded.partial, scanned_at = excluded.scanned_at').bind(id, res.bytes, res.partial ? 1 : 0, now).run();
              }
            } catch { /* ignore disk scan failure */ }
          }
        }
      }

      const diskMaxMb = Number(metrics['Disk Usage']?.MaxValue ?? 0);
      const diskTotalGb = Number.isFinite(diskMaxMb) && diskMaxMb > 0 ? Math.max(1, +(diskMaxMb / 1024).toFixed(1)) : 0;
      const uptimeSeconds = inst.Running ? parseAmpUptime(liveStatus?.Uptime ?? inst.Uptime ?? inst.UptimeSeconds) : 0;
      const { joinAddress, gamePort } = buildJoinAddress(inst, domainMap);
      list.push({
        id,
        name: inst.FriendlyName || inst.InstanceName || id,
        instanceName: inst.InstanceName || id,
        module: inst.ModuleDisplayName || inst.Module || 'Generic',
        target: targetName,
        endpoint: joinAddress,
        joinAddress,
        gamePort,
        port: Number(inst.Port || 0),
        status: state,
        running: Boolean(inst.Running),
        cpuPercent: Math.round(Number(metrics['CPU Usage']?.Percent ?? 0) * 10) / 10,
        memoryUsedMb: Math.round(memRaw),
        memoryTotalMb: Math.round(memMax),
        memoryPercent: memMax > 0 ? Math.min(100, Math.round((memRaw / memMax) * 1000) / 10) : 0,
        diskUsedGb,
        diskTotalGb,
        diskPartial,
        playersOnline: Number(metrics['Active Users']?.RawValue ?? 0),
        playersMax: Number(metrics['Active Users']?.MaxValue ?? 0),
        tps: Number(metrics['TPS']?.RawValue ?? (state === 'running' ? 20 : 0)),
        netInKbps: Number(metrics['Network In']?.RawValue ?? 0),
        netOutKbps: Number(metrics['Network Out']?.RawValue ?? 0),
        uptimeSeconds,
        version: typeof inst.ReleaseStream === 'string' ? inst.ReleaseStream : (inst.AMPVersion?.DisplayString || 'Live'),
        restarts24h: 0,
        events: [],
      });
    }
  }
  if (db && list.length > 0) {
    try {
      await db.prepare('INSERT INTO live_cache (id, instances_json, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET instances_json = excluded.instances_json, updated_at = excluded.updated_at').bind(JSON.stringify(list), Date.now()).run();
    } catch { /* ignore cache write error */ }
  }
  return list;
}
async function getAmpConfig(db) {
  return (await db.prepare('SELECT * FROM amp_config WHERE id = 1').first()) || { mode: 'demo', base_url: '', username: '', password: '', remember_me: 1, allow_insecure_tls: 0, last_tested_at: null, last_status: 'unconfigured' };
}
function publicAmpConfig(cfg) {
  return { mode: cfg.mode || 'demo', baseUrl: cfg.base_url || '', username: cfg.username || '', hasPassword: Boolean(cfg.password), rememberMe: Boolean(cfg.remember_me), allowInsecureTls: Boolean(cfg.allow_insecure_tls), lastTestedAt: cfg.last_tested_at || null, lastStatus: cfg.last_status || 'unconfigured' };
}
function isLive(cfg) { return cfg.mode === 'live' && Boolean(cfg.base_url) && Boolean(cfg.username); }
async function addAudit(db, { actor, action, target, detail, mode }) {
  await db.prepare('INSERT INTO audit_log (id, timestamp, actor, action, target, detail, mode) VALUES (?, ?, ?, ?, ?, ?, ?)').bind('aud_' + randomHex(6), new Date().toISOString(), String(actor), String(action), String(target || ''), String(detail || '').slice(0, 240), mode || 'demo').run();
  await db.prepare('DELETE FROM audit_log WHERE id NOT IN (SELECT id FROM audit_log ORDER BY timestamp DESC LIMIT ?)').bind(MAX_AUDIT_ENTRIES).run();
}
async function getSessionUser(db, req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await db.prepare('SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?').bind(tokenHash).first();
  if (!row || row.expires_at <= Date.now() || !row.active) {
    if (row) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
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
async function handleApi(req, env, urlObj, ctx) {
  const db = env.DB;
  await ensureSeeded(db);
  const method = req.method;
  const pathname = urlObj.pathname;
  const isHttps = urlObj.protocol === 'https:';
  const cfg = await getAmpConfig(db);
  const baseLive = isLive(cfg);
  let live = baseLive;
  let modeOverride = null;
  const reqSessionToken = parseCookies(req)[COOKIE_NAME] || '';
  if (reqSessionToken) {
    try {
      await db.prepare('CREATE TABLE IF NOT EXISTS session_mode_overrides (token_hash TEXT PRIMARY KEY, mode TEXT NOT NULL, updated_at TEXT NOT NULL)').run();
      const th = await sha256Hex(reqSessionToken);
      const ov = await db.prepare('SELECT mode FROM session_mode_overrides WHERE token_hash = ?').bind(th).first();
      if (ov && (ov.mode === 'demo' || ov.mode === 'live')) {
        const su = await getSessionUser(db, req);
        if (su && su.role === 'admin') {
          modeOverride = ov.mode;
          live = ov.mode === 'live' && Boolean(cfg.base_url && cfg.username && cfg.password);
        }
      }
    } catch { /* ignore */ }
  }

  if (pathname === '/api/auth/me' && method === 'GET') {
    return jsonResponse({
      user: await getSessionUser(db, req),
      mode: live ? 'live' : 'demo',
      baseMode: baseLive ? 'live' : 'demo',
      isDemoOverride: Boolean(modeOverride === 'demo' && baseLive),
      ampConfigured: Boolean(cfg.base_url && cfg.username && cfg.password),
      ampStatus: cfg.last_status || 'unconfigured',
      allPermissions: ALL_PERMISSIONS,
    });
  }
  if (pathname === '/api/auth/login' && method === 'POST') {
    const body = await readJsonBody(req);
    const uname = String(body.username || '').trim().toLowerCase();
    const row = await db.prepare('SELECT * FROM users WHERE lower(username) = ?').bind(uname).first();
    if (!row || !row.active || !(await verifyPassword(body.password || '', row.password_hash))) return errorResponse(401, 'Invalid username or password.');
    const token = randomHex(32);
    const tokenHash = await sha256Hex(token);
    const now = Date.now();
    await db.batch([
      db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').bind(tokenHash, row.id, now, now + SESSION_TTL_MS),
      db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(new Date(now).toISOString(), row.id),
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    ]);
    await addAudit(db, { actor: row.username, action: 'login', target: 'Session', detail: 'Signed in (' + row.role + ').', mode: live ? 'live' : 'demo' });
    return jsonResponse({ user: mapUserRow({ ...row, last_login_at: new Date(now).toISOString() }), mode: live ? 'live' : 'demo' }, 200, { 'Set-Cookie': buildSessionCookie(token, isHttps) });
  }
  if (pathname === '/api/auth/register' && method === 'POST') {
    const body = await readJsonBody(req);
    const uname = String(body.username || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(uname)) {
      return errorResponse(400, 'Username must be 3-32 characters (letters, numbers, dot, underscore, hyphen).');
    }
    const password = String(body.password || '');
    if (password.length < 8) return errorResponse(400, 'Password must be at least 8 characters.');
    if (password.length > 128) return errorResponse(400, 'Password is too long.');
    const displayName = String(body.displayName || uname).trim().slice(0, 64) || uname;
    const email = String(body.email || '').trim().slice(0, 120);
    if (await db.prepare('SELECT id FROM users WHERE lower(username) = ?').bind(uname).first()) {
      return errorResponse(409, 'That username is already taken.');
    }
    // Security: self-registered accounts are ALWAYS strictly viewer-only until an admin upgrades them.
    const role = 'viewer';
    const perms = ['instances:view', 'analytics:view'];
    const allowed = ['*'];
    const id = 'usr_' + randomHex(6);
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const passwordHash = await hashPassword(password);
    const token = randomHex(32);
    const tokenHash = await sha256Hex(token);
    await db.batch([
      db.prepare('INSERT INTO users (id, username, display_name, email, role, password_hash, active, allowed_instances, permissions, must_change_password, last_login_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?, ?)')
        .bind(id, uname, displayName, email, role, passwordHash, JSON.stringify(allowed), JSON.stringify(perms), nowIso, nowIso),
      db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .bind(tokenHash, id, now, now + SESSION_TTL_MS),
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    ]);
    await addAudit(db, {
      actor: uname,
      action: 'account_register',
      target: id,
      detail: 'Self-registered viewer-only account (' + uname + ').',
      mode: live ? 'live' : 'demo',
    });
    const createdRow = {
      id,
      username: uname,
      display_name: displayName,
      email,
      role,
      active: 1,
      allowed_instances: JSON.stringify(allowed),
      permissions: JSON.stringify(perms),
      must_change_password: 0,
      last_login_at: nowIso,
      created_at: nowIso,
    };
    return jsonResponse({ user: mapUserRow(createdRow), mode: live ? 'live' : 'demo' }, 201, { 'Set-Cookie': buildSessionCookie(token, isHttps) });
  }
  if (pathname === '/api/auth/logout' && method === 'POST') {
    const user = await getSessionUser(db, req);
    const token = parseCookies(req)[COOKIE_NAME];
    if (token) { const _lth = await sha256Hex(token); await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(_lth).run(); try { await db.prepare('DELETE FROM session_mode_overrides WHERE token_hash = ?').bind(_lth).run(); } catch { /* ignore */ } }
    if (user) await addAudit(db, { actor: user.username, action: 'logout', target: 'Session', detail: 'Signed out.', mode: live ? 'live' : 'demo' });
    return jsonResponse({ ok: true }, 200, { 'Set-Cookie': buildSessionCookie('', isHttps, 0) });
  }
  const user = await getSessionUser(db, req);
  if (!user) return errorResponse(401, 'Authentication required.');

  if (pathname === '/api/auth/password' && method === 'POST') {
    const body = await readJsonBody(req);
    const row = await db.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first();
    if (!(await verifyPassword(body.currentPassword || '', row?.password_hash))) return errorResponse(400, 'Current password is incorrect.');
    if (!body.newPassword || String(body.newPassword).length < 6) return errorResponse(400, 'New password must be at least 6 characters.');
    await db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').bind(await hashPassword(body.newPassword), user.id).run();
    await addAudit(db, { actor: user.username, action: 'password_change', target: user.username, detail: 'Changed account password.', mode: live ? 'live' : 'demo' });
    return jsonResponse({ ok: true });
  }
  if (pathname === '/api/amp/mode' && method === 'POST') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    const body = await readJsonBody(req);
    const requested = String(body.mode || '').toLowerCase();
    await db.prepare('CREATE TABLE IF NOT EXISTS session_mode_overrides (token_hash TEXT PRIMARY KEY, mode TEXT NOT NULL, updated_at TEXT NOT NULL)').run();
    const token = parseCookies(req)[COOKIE_NAME] || '';
    const th = token ? await sha256Hex(token) : '';
    if (!th) return errorResponse(401, 'Session missing.');
    if (requested === 'demo') {
      await db.prepare('INSERT INTO session_mode_overrides (token_hash, mode, updated_at) VALUES (?, ?, ?) ON CONFLICT(token_hash) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at')
        .bind(th, 'demo', new Date().toISOString()).run();
      await addAudit(db, { actor: user.username, action: 'amp_mode_switch', target: 'Session', detail: 'Admin switched own session to Demo Sandbox (other users unaffected).', mode: 'demo' });
      return jsonResponse({ ok: true, mode: 'demo', baseMode: baseLive ? 'live' : 'demo', isDemoOverride: baseLive });
    }
    if (requested === 'live') {
      if (!cfg.base_url || !cfg.username || !cfg.password) {
        return errorResponse(400, 'Configure AMP Connection Settings before switching to Live mode.');
      }
      if (baseLive) {
        await db.prepare('DELETE FROM session_mode_overrides WHERE token_hash = ?').bind(th).run();
      } else {
        await db.prepare('INSERT INTO session_mode_overrides (token_hash, mode, updated_at) VALUES (?, ?, ?) ON CONFLICT(token_hash) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at')
          .bind(th, 'live', new Date().toISOString()).run();
      }
      await addAudit(db, { actor: user.username, action: 'amp_mode_switch', target: 'Session', detail: 'Admin switched own session to Live AMP.', mode: 'live' });
      return jsonResponse({ ok: true, mode: 'live', baseMode: baseLive ? 'live' : 'demo', isDemoOverride: false });
    }
    if (requested === 'reset') {
      await db.prepare('DELETE FROM session_mode_overrides WHERE token_hash = ?').bind(th).run();
      return jsonResponse({ ok: true, mode: baseLive ? 'live' : 'demo', baseMode: baseLive ? 'live' : 'demo', isDemoOverride: false });
    }
    return errorResponse(400, 'mode must be demo, live, or reset.');
  }
  if (pathname === '/api/amp/config' && method === 'GET') {
    return jsonResponse(user.role === 'admin' ? publicAmpConfig(cfg) : { mode: live ? 'live' : 'demo', lastStatus: cfg.last_status, lastTestedAt: cfg.last_tested_at });
  }
  if (pathname === '/api/amp/config' && method === 'PUT') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    const body = await readJsonBody(req);
    const nextMode = ['demo', 'live'].includes(body.mode) ? body.mode : cfg.mode;
    const nextUrl = body.baseUrl !== undefined ? String(body.baseUrl).trim().replace(/\/+$/, '') : cfg.base_url;
    const nextUser = body.username !== undefined ? String(body.username).trim() : cfg.username;
    const nextPass = body.clearPassword ? '' : body.password ? String(body.password) : cfg.password;
    const nextTls = body.allowInsecureTls !== undefined ? (body.allowInsecureTls ? 1 : 0) : cfg.allow_insecure_tls;
    await db.prepare('UPDATE amp_config SET mode = ?, base_url = ?, username = ?, password = ?, allow_insecure_tls = ? WHERE id = 1').bind(nextMode, nextUrl, nextUser, nextPass, nextTls).run();
    await addAudit(db, { actor: user.username, action: 'amp_config', target: nextUrl || 'Demo Sandbox', detail: 'Updated AMP mode to ' + nextMode.toUpperCase() + '.', mode: nextMode });
    return jsonResponse(publicAmpConfig(await getAmpConfig(db)));
  }
  if (pathname === '/api/amp/test' && method === 'POST') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    const body = await readJsonBody(req);
    const testCfg = { base_url: body.baseUrl ?? cfg.base_url, username: body.username ?? cfg.username, password: body.password ? body.password : cfg.password };
    try {
      const ads = await ampLogin(testCfg, body.twoFactorToken || '');
      const targets = await ampPost(ads.cleanUrl + '/API/ADSModule/GetInstances', { SESSIONID: ads.sessionId });
      const list = Array.isArray(targets) ? targets : [];
      const totalInstances = list.reduce((s, t) => s + (Array.isArray(t.AvailableInstances) ? t.AvailableInstances.length : 0), 0);
      await db.prepare("UPDATE amp_config SET last_tested_at = ?, last_status = 'connected' WHERE id = 1").bind(new Date().toISOString()).run();
      return jsonResponse({ ok: true, targets: list.length, instances: totalInstances });
    } catch (err) {
      await db.prepare("UPDATE amp_config SET last_tested_at = ?, last_status = 'error' WHERE id = 1").bind(new Date().toISOString()).run();
      return errorResponse(502, err.message || 'Failed to reach AMP webserver.');
    }
  }
  if (pathname === '/api/amp/inspect' && method === 'GET') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    if (!live) return jsonResponse({ mode: 'demo', targets: [] });
    const ads = await ampLogin(cfg);
    const [rawTargets, specRes, apps] = await Promise.all([
      ampPost(ads.cleanUrl + '/API/ADSModule/GetInstances', { SESSIONID: ads.sessionId }),
      ampPost(ads.cleanUrl + '/API/Core/GetAPISpec', { SESSIONID: ads.sessionId }),
      ampPost(ads.cleanUrl + '/API/ADSModule/GetSupportedAppSummaries', { SESSIONID: ads.sessionId }),
    ]);
    const rawArr = Array.isArray(rawTargets) ? rawTargets : (Array.isArray(rawTargets?.result) ? rawTargets.result : []);
    const targetInfo = rawArr.map(t => ({
      id: t.Id || t.ID || t.InstanceID || (t.AvailableInstances || []).find(i => i.Module === 'ADS')?.InstanceID || null,
      friendlyName: t.FriendlyName || t.TargetName || 'Local Instances',
      keys: Object.keys(t),
      instances: (t.AvailableInstances || []).map(i => ({ id: i.InstanceID, name: i.InstanceName, friendlyName: i.FriendlyName, module: i.Module, moduleDisplay: i.ModuleDisplayName, running: i.Running, port: i.Port })),
    }));
    const appArr = Array.isArray(apps) ? apps : (Array.isArray(apps?.result) ? apps.result : []);
    return jsonResponse({
      targets: targetInfo,
      createFromSpec: specRes?.ADSModule?.CreateInstanceFromSpec || null,
      deleteInstanceSpec: specRes?.ADSModule?.DeleteInstance || null,
      apps: appArr.filter(a => /minecraft|bedrock|valheim|palworld|terraria|rust|cs2|factorio|conan/i.test(a.FriendlyName || '')).map(a => ({ id: a.Id, name: a.FriendlyName, description: a.Description, image: a.DisplayImageSource })),
    });
  }
  const PROTECTED_DNS_HOSTS = new Set([
    'domain.com',
    '*.domain.com',
    'amp.domain.com',
    'portal.domain.com',
    'testportal.domain.com',
    'hub.domain.com',
    'play.domain.com',
    'www.domain.com',
    'mail.domain.com',
    'api.domain.com',
    'ns1.domain.com',
    'ns2.domain.com',
  ]);
  const CF_ZONE_ID = 'YOUR_CF_ZONE_ID';

  function isProtectedDnsRecord(rec) {
    const name = String(rec?.name || '').toLowerCase().replace(/\.$/, '');
    return PROTECTED_DNS_HOSTS.has(name);
  }

  function recordBelongsToHost(rec, hostLower) {
    if (!hostLower || PROTECTED_DNS_HOSTS.has(hostLower)) return false;
    const name = String(rec?.name || '').toLowerCase().replace(/\.$/, '');
    const type = String(rec?.type || '').toUpperCase();
    const content = String(rec?.content || '').toLowerCase().replace(/\.$/, '');
    const target = String(rec?.data?.target || '').toLowerCase().replace(/\.$/, '');
    if (isProtectedDnsRecord(rec)) return false;
    if (['A', 'AAAA', 'CNAME'].includes(type) && name === hostLower) return true;
    if (type === 'SRV' && (name.endsWith('.' + hostLower) || target === hostLower || content.endsWith(' ' + hostLower))) return true;
    return false;
  }

  async function cleanupInstanceDnsRecords(db, env, instanceId, hostname) {
    const hostLower = String(hostname || '').toLowerCase().trim().replace(/\.$/, '');
    const result = { hostname: hostLower, configured: Boolean(env?.CF_DNS_TOKEN), deleted: [], kept: [], skippedReason: '' };
    if (!hostLower) {
      result.skippedReason = 'No dedicated hostname recorded for this instance.';
      return result;
    }
    if (PROTECTED_DNS_HOSTS.has(hostLower)) {
      result.kept.push(hostLower + ' (protected/critical)');
      result.skippedReason = 'Hostname is marked as critical/shared and was preserved.';
      return result;
    }
    // Check if any OTHER instance still references this hostname
    try {
      const shared = await db.prepare('SELECT instance_id FROM instance_domains WHERE lower(hostname) = ? AND instance_id != ?').bind(hostLower, instanceId || '').all();
      if ((shared.results || []).length > 0) {
        result.kept.push(hostLower + ' (still used by another instance)');
        result.skippedReason = 'Hostname is still used by another active instance and was preserved.';
        return result;
      }
    } catch { /* ignore */ }

    if (!env?.CF_DNS_TOKEN) {
      result.skippedReason = 'CF_DNS_TOKEN secret is not configured on the Worker yet. Shared wildcard *.domain.com stays intact.';
      return result;
    }

    try {
      const listRes = await fetch('https://api.cloudflare.com/client/v4/zones/' + CF_ZONE_ID + '/dns_records?per_page=100', {
        headers: { Authorization: 'Bearer ' + env.CF_DNS_TOKEN },
      });
      const listJson = await listRes.json();
      if (!listRes.ok || !listJson?.success) {
        result.skippedReason = 'Could not list Cloudflare DNS records (HTTP ' + listRes.status + ').';
        return result;
      }
      for (const rec of (listJson.result || [])) {
        if (recordBelongsToHost(rec, hostLower)) {
          const delRes = await fetch('https://api.cloudflare.com/client/v4/zones/' + CF_ZONE_ID + '/dns_records/' + encodeURIComponent(rec.id), {
            method: 'DELETE',
            headers: { Authorization: 'Bearer ' + env.CF_DNS_TOKEN },
          });
          if (delRes.ok) {
            result.deleted.push(rec.type + ' ' + rec.name);
          } else {
            result.kept.push(rec.type + ' ' + rec.name + ' (delete failed HTTP ' + delRes.status + ')');
          }
        }
      }
    } catch (err) {
      result.skippedReason = 'Cloudflare DNS cleanup error: ' + err.message;
    }
    return result;
  }

  if (pathname === '/api/amp/delete-preview' && method === 'GET') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    const instId = (urlObj.searchParams.get('id') || '').trim();
    if (!instId) return errorResponse(400, 'id is required.');
    let hostname = '';
    try {
      const domRow = await db.prepare('SELECT hostname FROM instance_domains WHERE instance_id = ?').bind(instId).first();
      hostname = domRow?.hostname || '';
    } catch { /* ignore */ }
    let sharedWithOther = false;
    if (hostname) {
      try {
        const shared = await db.prepare('SELECT instance_id FROM instance_domains WHERE lower(hostname) = ? AND instance_id != ?').bind(hostname.toLowerCase(), instId).all();
        sharedWithOther = (shared.results || []).length > 0;
      } catch { /* ignore */ }
    }
    const isProtected = hostname ? PROTECTED_DNS_HOSTS.has(hostname.toLowerCase()) : false;
    let candidateRecords = [];
    if (env?.CF_DNS_TOKEN && hostname && !isProtected && !sharedWithOther) {
      try {
        const listRes = await fetch('https://api.cloudflare.com/client/v4/zones/' + CF_ZONE_ID + '/dns_records?per_page=100', {
          headers: { Authorization: 'Bearer ' + env.CF_DNS_TOKEN },
        });
        const listJson = await listRes.json();
        if (listRes.ok && listJson?.success) {
          candidateRecords = (listJson.result || [])
            .filter((rec) => recordBelongsToHost(rec, hostname.toLowerCase()))
            .map((rec) => ({ type: rec.type, name: rec.name, content: rec.content }));
        }
      } catch { /* ignore */ }
    }
    return jsonResponse({
      instanceId: instId,
      hostname,
      isProtected,
      sharedWithOther,
      dnsAutoDeleteEnabled: Boolean(env?.CF_DNS_TOKEN),
      candidateRecords,
      protectedHosts: ['amp.domain.com', 'portal.domain.com', 'hub.domain.com', 'play.domain.com', '*.domain.com'],
    });
  }

  if (pathname === '/api/amp/delete-instance' && method === 'POST') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    const body = await readJsonBody(req);
    const requestedId = String(body.instanceId || '').trim();
    const requestedName = String(body.instanceName || '').trim();
    const removeDns = body.removeDns !== false;
    if (!requestedId && !requestedName) return errorResponse(400, 'instanceId or instanceName is required.');

    let hostname = '';
    try {
      const domRow = requestedId ? await db.prepare('SELECT hostname FROM instance_domains WHERE instance_id = ?').bind(requestedId).first() : null;
      hostname = domRow?.hostname || '';
    } catch { /* ignore */ }

    if (!live) {
      if (requestedId) {
        await db.prepare('DELETE FROM demo_instances WHERE id = ?').bind(requestedId).run();
        await db.prepare('DELETE FROM demo_files WHERE instance_id = ?').bind(requestedId).run();
        try { await db.prepare('DELETE FROM workshop_mods WHERE instance_id = ?').bind(requestedId).run(); } catch { /* ignore */ }
      }
      const dnsResult = removeDns ? await cleanupInstanceDnsRecords(db, env, requestedId, hostname) : { skippedReason: 'Skipped by admin.', deleted: [] };
      try { await db.prepare('DELETE FROM instance_domains WHERE instance_id = ?').bind(requestedId).run(); } catch { /* ignore */ }
      await addAudit(db, { actor: user.username, action: 'instance_delete', target: requestedName || requestedId, detail: 'Deleted demo instance.', mode: 'demo' });
      return jsonResponse({ ok: true, mode: 'demo', instanceId: requestedId, instanceName: requestedName, dns: dnsResult });
    }

    const { ads, rawTargets } = await fetchAdsInstancesWithRetry(cfg, 3);
    const allInst = unwrapAmpTargets(rawTargets).flatMap((t) => t.AvailableInstances || []);
    const targetInst = allInst.find((i) =>
      (requestedId && String(i.InstanceID) === requestedId) ||
      (requestedName && (String(i.InstanceName) === requestedName || String(i.FriendlyName) === requestedName))
    );
    if (!targetInst) {
      return errorResponse(404, 'Could not find that instance on AMP.');
    }
    if (String(targetInst.Module || '').toUpperCase() === 'ADS' || String(targetInst.InstanceName || '').toUpperCase() === 'ADS01') {
      return errorResponse(400, 'Refusing to delete the primary AMP ADS controller instance.');
    }
    const resolvedId = String(targetInst.InstanceID || requestedId);
    const ampInstanceName = String(targetInst.InstanceName || requestedName);
    const displayName = String(targetInst.FriendlyName || ampInstanceName);

    if (!hostname && resolvedId) {
      try {
        const domRow = await db.prepare('SELECT hostname FROM instance_domains WHERE instance_id = ?').bind(resolvedId).first();
        hostname = domRow?.hostname || '';
      } catch { /* ignore */ }
    }

    // Stop game server & AMP instance first (best effort) so DeleteInstance exits cleanly
    try { await ampCallInstance(cfg, resolvedId, 'Core/Stop', {}); } catch { /* may already be stopped */ }
    try { await ampPost(ads.cleanUrl + '/API/ADSModule/StopInstance', { SESSIONID: ads.sessionId, InstanceName: ampInstanceName }); } catch { /* may already be stopped */ }
    await new Promise((r) => setTimeout(r, 2500));

    const result = await ampPost(ads.cleanUrl + '/API/ADSModule/DeleteInstance', { SESSIONID: ads.sessionId, InstanceName: ampInstanceName });

    // Clean up Cloudflare DNS records ONLY for this instance (never critical/shared records)
    const dnsResult = removeDns
      ? await cleanupInstanceDnsRecords(db, env, resolvedId, hostname)
      : { hostname, configured: Boolean(env?.CF_DNS_TOKEN), deleted: [], kept: [], skippedReason: 'Skipped by admin.' };

    // Clean up D1 caches & stale instance scope references
    try { await db.prepare('DELETE FROM disk_cache WHERE instance_id = ?').bind(resolvedId).run(); } catch { /* ignore */ }
    try { await db.prepare('DELETE FROM instance_domains WHERE instance_id = ?').bind(resolvedId).run(); } catch { /* ignore */ }
    try { await db.prepare('DELETE FROM workshop_mods WHERE instance_id = ?').bind(resolvedId).run(); } catch { /* ignore */ }
    try { await db.prepare('DELETE FROM live_cache WHERE id = 1').run(); } catch { /* ignore */ }
    try {
      const uRows = await db.prepare("SELECT id, allowed_instances FROM users WHERE role != 'admin'").all();
      for (const u of (uRows.results || [])) {
        let allowed = [];
        try { allowed = JSON.parse(u.allowed_instances || '[]'); } catch { allowed = []; }
        if (Array.isArray(allowed) && allowed.includes(resolvedId)) {
          const next = allowed.filter((x) => x !== resolvedId);
          await db.prepare('UPDATE users SET allowed_instances = ? WHERE id = ?').bind(JSON.stringify(next), u.id).run();
        }
      }
    } catch { /* ignore */ }

    const dnsSummary = dnsResult.deleted.length
      ? ' Removed DNS: ' + dnsResult.deleted.join(', ') + '.'
      : (dnsResult.skippedReason ? ' DNS: ' + dnsResult.skippedReason : '');
    await addAudit(db, {
      actor: user.username,
      action: 'instance_delete',
      target: displayName + ' (' + ampInstanceName + ')',
      detail: 'Permanently deleted AMP instance.' + dnsSummary,
      mode: 'live',
    });
    return jsonResponse({ ok: true, result, instanceId: resolvedId, instanceName: ampInstanceName, friendlyName: displayName, dns: dnsResult });
  }
      if (pathname === '/api/amp/apps' && method === 'GET') {
    if (user.role !== 'admin' && user.role !== 'editor') return errorResponse(403, 'Editor or administrator access required.');
    if (!live) {
      return jsonResponse({
        mode: 'demo',
        targets: [{ id: 'demo-local', name: 'Demo Local Node' }],
        apps: [
          { id: '6d4005de-ee53-429c-8940-8d2e0f7ae62e', name: 'Minecraft Java Edition', description: 'Vanilla, Paper, Spigot, Forge, Fabric servers' },
          { id: 'f5e21acb-3c6d-4480-9c92-7395bd0c1cbd', name: 'Minecraft Bedrock', description: 'Minecraft Bedrock Dedicated Server' },
          { id: 'demo-valheim', name: 'Valheim', description: 'Valheim dedicated survival server' },
          { id: 'demo-palworld', name: 'Palworld', description: 'Palworld co-op dedicated server' },
          { id: 'demo-cs2', name: 'Counter-Strike 2', description: 'SRCDS CS2 competitive server' },
          { id: 'demo-terraria', name: 'Terraria', description: 'Terraria / tModLoader server' },
          { id: 'demo-factorio', name: 'Factorio', description: 'Factorio Space Age headless server' },
          { id: 'demo-conan', name: 'Conan Exiles Enhanced', description: 'Conan Exiles dedicated server' },
        ],
      });
    }
    const { ads, rawTargets } = await fetchAdsInstancesWithRetry(cfg, 3);
    const appsRaw = await ampPost(ads.cleanUrl + '/API/ADSModule/GetSupportedAppSummaries', { SESSIONID: ads.sessionId });
    const appArr = Array.isArray(appsRaw) ? appsRaw : (Array.isArray(appsRaw?.result) ? appsRaw.result : []);
    const apps = appArr
      .filter((a) => a && a.Id && a.FriendlyName)
      .map((a) => ({
        id: a.Id,
        name: a.FriendlyName,
        description: a.Description || '',
        author: a.Author || '',
        deprecated: Boolean(a.DeprecatedReason),
      }))
      .sort((a, b) => {
        if (a.deprecated !== b.deprecated) return a.deprecated ? 1 : -1;
        return a.name.localeCompare(b.name);
      });
    const targets = unwrapAmpTargets(rawTargets).map((t) => ({
      id: t.Id || t.ID || (t.AvailableInstances || []).find((i) => i.Module === 'ADS')?.InstanceID || '',
      name: t.FriendlyName || t.TargetName || 'Local Instances',
    }));
    return jsonResponse({ mode: 'live', apps, targets });
  }
    if (pathname === '/api/amp/create-instance' && method === 'POST') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    if (!live) {
      const b = await readJsonBody(req);
      const name = String(b.friendlyName || 'New Game Server').trim().slice(0, 64);
      const customSub = String(b.subdomain || '').toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '').slice(0, 24);
      return jsonResponse({ ok: true, mode: 'demo', friendlyName: name, joinDomain: (customSub || slugifySubdomain(name)) + '.domain.com' });
    }
    const body = await readJsonBody(req);
    const appId = String(body.appId || 'f5e21acb-3c6d-4480-9c92-7395bd0c1cbd').trim();
    const friendlyName = String(body.friendlyName || 'Minecraft Bedrock').trim().slice(0, 64);
    const instanceName = String(body.instanceName || friendlyName.replace(/[^A-Za-z0-9]/g, '') + '01').slice(0, 32);
    const { ads, rawTargets } = await fetchAdsInstancesWithRetry(cfg, 3);
    const rawArr = Array.isArray(rawTargets) ? rawTargets : (Array.isArray(rawTargets?.result) ? rawTargets.result : []);
    const primaryTarget = rawArr[0];
    const targetId = body.targetId || primaryTarget?.Id || primaryTarget?.ID || (primaryTarget?.AvailableInstances || []).find(i => i.Module === 'ADS')?.InstanceID;
    if (!targetId) return errorResponse(400, 'Could not find target ADS instance ID.');

    // Fetch exact app definition from catalog if calling CreateInstanceFromSpec
    const result = await ampPost(ads.cleanUrl + '/API/ADSModule/CreateInstanceFromSpec', {
      SESSIONID: ads.sessionId,
      SpecId: appId,
      TargetADSInstance: targetId,
      FriendlyName: friendlyName,
      PostCreate: Number(body.postCreate ?? 3),
      StartOnBoot: body.startOnBoot !== false,
      TargetDatastore: Number(body.targetDatastore ?? 0),
      Group: String(body.group || ''),
    });
    try { await db.prepare('DELETE FROM live_cache WHERE id = 1').run(); } catch { /* ignore */ }
    await addAudit(db, { actor: user.username, action: 'instance_create', target: friendlyName, detail: 'Deployed AMP app ' + appId + ' (' + instanceName + ').', mode: 'live' });
    const assignedDomain = await ensuredomainDomainRecord(db, env, result?.RemoteInstanceId || '', friendlyName, /minecraft/i.test(friendlyName) ? 25565 : 0, body.subdomain || '');
    return jsonResponse({ ok: true, result, targetId, instanceName, friendlyName, joinDomain: assignedDomain });
  }
    const listAllInstances = async () => (live ? await fetchLiveInstances(cfg, db, ctx) : await getDemoInstances(db));
  const listVisibleInstances = async () => (await listAllInstances()).filter((i) => canAccessInstance(user, i.id));
  if (pathname === '/api/instances' && method === 'GET') {
    const instances = (await listVisibleInstances()).map(({ console: _c, ...rest }) => ({ ...rest, events: Array.isArray(rest.events) ? rest.events.slice(0, 8) : [] }));
    return jsonResponse({ mode: live ? 'live' : 'demo', instances });
  }
  const powerMatch = pathname.match(/^\/api\/instances\/([^/]+)\/power$/);
  if (powerMatch && method === 'POST') {
    const instId = decodeURIComponent(powerMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'instances:power')) return errorResponse(403, 'Missing required permission: instances:power');
    const action = String((await readJsonBody(req)).action || '').toLowerCase();
    if (!['start', 'stop', 'restart'].includes(action)) return errorResponse(400, 'Invalid power action.');
    let effectiveAction = action;
    if (live) {
      const { ads, rawTargets } = await fetchAdsInstancesWithRetry(cfg, 3);
      const child = unwrapAmpTargets(rawTargets)
        .flatMap((t) => (Array.isArray(t.AvailableInstances) ? t.AvailableInstances : []))
        .find((i) => i.Module !== 'ADS' && (i.InstanceID === instId || i.InstanceName === instId));
      if (!child) return errorResponse(404, 'Instance not found.');
      const checkAction = (res, label) => {
        if (res && (res.Status === false || res.status === false)) {
          throw new Error(res.Reason || res.reason || ('AMP rejected ' + label + '.'));
        }
      };
      const coreMap = { start: 'Core/Start', stop: 'Core/Stop', restart: 'Core/Restart' };
      const epMap = { start: 'ADSModule/StartInstance', stop: 'ADSModule/StopInstance', restart: 'ADSModule/RestartInstance' };
      const appState = child.AppState !== undefined && child.AppState !== null ? Number(child.AppState) : null;
      if (action === 'restart' && (!child.Running || appState === 0)) {
        effectiveAction = 'start';
      }
      let coreHandled = false;
      if (child.Running) {
        try {
          if (action === 'restart' && appState === null) {
            try {
              const st = await ampCallInstanceWithAds(ads.cleanUrl, cfg, instId, 'Core/GetStatus', {});
              if (Number(st?.State) === 0) effectiveAction = 'start';
            } catch { /* fall through to action call */ }
          }
          const r = await ampCallInstanceWithAds(ads.cleanUrl, cfg, instId, coreMap[effectiveAction], {});
          checkAction(r, coreMap[effectiveAction]);
          coreHandled = true;
        } catch (coreErr) {
          console.warn(JSON.stringify({ level: 'warn', path: pathname, instance: instId, action: effectiveAction, coreError: String(coreErr?.message || coreErr) }));
        }
      }
      if (!coreHandled) {
        const r = await ampPost(ads.cleanUrl + '/API/' + epMap[effectiveAction], { SESSIONID: ads.sessionId, InstanceName: child.InstanceName });
        checkAction(r, epMap[effectiveAction]);
      }
      try { await db.prepare('DELETE FROM live_cache WHERE id = 1').run(); } catch { /* ignore */ }
    } else {
      const inst = await getDemoInstanceRaw(db, instId);
      if (!inst) return errorResponse(404, 'Instance not found.');
      const now = new Date().toISOString();
      if (action === 'restart' && !inst.running) effectiveAction = 'start';
      if (effectiveAction === 'start') { inst.status = 'running'; inst.running = true; inst.uptimeSeconds = 12; inst.cpuPercent = 24.5; inst.tps = inst.module === 'Counter-Strike 2' ? 64 : 20; inst.events.unshift({ ts: now, type: 'start', message: user.username + ' started the instance' }); }
      else if (effectiveAction === 'stop') { inst.status = 'stopped'; inst.running = false; inst.uptimeSeconds = 0; inst.cpuPercent = 0.2; inst.playersOnline = 0; inst.tps = 0; inst.events.unshift({ ts: now, type: 'stop', message: user.username + ' stopped the instance' }); }
      else { inst.status = 'running'; inst.running = true; inst.uptimeSeconds = 4; inst.restarts24h = (inst.restarts24h || 0) + 1; inst.events.unshift({ ts: now, type: 'restart', message: user.username + ' restarted the instance' }); }
      inst.console.push({ ts: now, source: 'AMP', level: effectiveAction === 'start' ? 'info' : 'warn', message: effectiveAction + ' requested by ' + user.username + '.' });
      inst.events = inst.events.slice(0, 20); inst.console = inst.console.slice(-80);
      await saveDemoInstance(db, inst);
    }
    await addAudit(db, { actor: user.username, action: 'instance_' + effectiveAction, target: instId, detail: 'Executed ' + effectiveAction + ' command' + (effectiveAction !== action ? ' (auto-promoted from ' + action + ' while stopped).' : '.'), mode: live ? 'live' : 'demo' });
    return jsonResponse({ ok: true, action: effectiveAction });
  }
  const consoleMatch = pathname.match(/^\/api\/instances\/([^/]+)\/console$/);
  if (consoleMatch && method === 'GET') {
    const instId = decodeURIComponent(consoleMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (live) {
      const res = await ampCallInstance(cfg, instId, 'Core/GetUpdates', {});
      return jsonResponse({ entries: (res?.ConsoleEntries || []).map((e) => ({ ts: e.Timestamp || new Date().toISOString(), source: e.Source || 'Server', level: String(e.Type || 'info').toLowerCase(), message: e.Contents || '' })) });
    }
    const inst = await getDemoInstanceRaw(db, instId);
    if (!inst) return errorResponse(404, 'Instance not found.');
    return jsonResponse({ entries: (inst.console || []).slice(-80) });
  }
  if (consoleMatch && method === 'POST') {
    const instId = decodeURIComponent(consoleMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'instances:console')) return errorResponse(403, 'Missing required permission: instances:console');
    const msg = String((await readJsonBody(req)).message || '').trim().slice(0, 400);
    if (!msg) return errorResponse(400, 'Console command is required.');
    if (live) await ampCallInstance(cfg, instId, 'Core/SendConsoleMessage', { message: msg });
    else {
      const inst = await getDemoInstanceRaw(db, instId);
      if (!inst) return errorResponse(404, 'Instance not found.');
      const now = new Date().toISOString();
      inst.console.push({ ts: now, source: user.username, level: 'cmd', message: '> ' + msg });
      inst.console.push({ ts: now, source: inst.module, level: 'info', message: 'Executed command: "' + msg + '"' });
      inst.console = inst.console.slice(-80);
      await saveDemoInstance(db, inst);
    }
    await addAudit(db, { actor: user.username, action: 'console_cmd', target: instId, detail: msg.slice(0, 120), mode: live ? 'live' : 'demo' });
    return jsonResponse({ ok: true });
  }
  const fileListMatch = pathname.match(/^\/api\/files\/([^/]+)\/list$/);
  if (fileListMatch && method === 'GET') {
    const instId = decodeURIComponent(fileListMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:read')) return errorResponse(403, 'Missing required permission: files:read');
    const dir = sanitizeRelPath(urlObj.searchParams.get('dir') || '');
    if (live) {
      const items = await ampCallInstance(cfg, instId, 'FileManagerPlugin/GetDirectoryListing', { Dir: dir });
      return jsonResponse({ dir, entries: (Array.isArray(items) ? items : []).map((f) => ({ name: f.Filename, path: dir ? dir + '/' + f.Filename : f.Filename, isDirectory: Boolean(f.IsDirectory), size: Number(f.SizeBytes || 0), modifiedAt: f.Modified || new Date().toISOString() })) });
    }
    const rows = await db.prepare('SELECT path, is_dir, content, modified_at FROM demo_files WHERE instance_id = ?').bind(instId).all();
    const prefix = dir ? dir + '/' : '';
    const entries = [];
    for (const r of rows.results || []) {
      if (dir && !r.path.startsWith(prefix)) continue;
      const rest = dir ? r.path.slice(prefix.length) : r.path;
      if (!rest || rest.includes('/')) continue;
      entries.push({ name: rest, path: r.path, isDirectory: Boolean(r.is_dir), size: r.is_dir ? (rows.results || []).filter((x) => x.path.startsWith(r.path + '/') && !x.path.slice(r.path.length + 1).includes('/')).length : new TextEncoder().encode(r.content || '').length, modifiedAt: r.modified_at });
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
    if (!row || row.is_dir) return errorResponse(404, 'File not found: ' + filePath);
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
    if (live) await ampCallInstance(cfg, instId, 'FileManagerPlugin/WriteFileChunk', { Filename: filePath, Data: utf8ToBase64(content), Offset: 0, FinalChunk: true });
    else {
      const now = new Date().toISOString();
      await db.prepare('INSERT INTO demo_files (instance_id, path, is_dir, content, modified_at) VALUES (?, ?, 0, ?, ?) ON CONFLICT(instance_id, path) DO UPDATE SET content = excluded.content, modified_at = excluded.modified_at').bind(instId, filePath, content, now).run();
    }
    await addAudit(db, { actor: user.username, action: 'file_save', target: instId + ':' + filePath, detail: 'Saved file (' + size + ' bytes).', mode: live ? 'live' : 'demo' });
    return jsonResponse({ ok: true, path: filePath, size });
  }
  const fileMkdirMatch = pathname.match(/^\/api\/files\/([^/]+)\/mkdir$/);
  if (fileMkdirMatch && method === 'POST') {
    const instId = decodeURIComponent(fileMkdirMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:write')) return errorResponse(403, 'Missing required permission: files:write');
    const dirPath = sanitizeRelPath((await readJsonBody(req)).path || '');
    if (!dirPath) return errorResponse(400, 'Directory path is required.');
    if (live) await ampCallInstance(cfg, instId, 'FileManagerPlugin/CreateDirectory', { NewPath: dirPath });
    else await db.prepare('INSERT OR IGNORE INTO demo_files (instance_id, path, is_dir, content, modified_at) VALUES (?, ?, 1, ?, ?)').bind(instId, dirPath, '', new Date().toISOString()).run();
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
    if (live) await ampCallInstance(cfg, instId, 'FileManagerPlugin/RenameFile', { Filename: cleanOld, NewFilename: cleanNew });
    else {
      const parts = cleanOld.split('/'); parts.pop();
      const targetPath = parts.length ? parts.join('/') + '/' + cleanNew : cleanNew;
      await db.prepare('UPDATE demo_files SET path = ?, modified_at = ? WHERE instance_id = ? AND path = ?').bind(targetPath, new Date().toISOString(), instId, cleanOld).run();
    }
    return jsonResponse({ ok: true });
  }
  const fileDeleteMatch = pathname.match(/^\/api\/files\/([^/]+)\/delete$/);
  if (fileDeleteMatch && method === 'POST') {
    const instId = decodeURIComponent(fileDeleteMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:delete')) return errorResponse(403, 'Missing required permission: files:delete');
    const targetPath = sanitizeRelPath((await readJsonBody(req)).path || '');
    if (!targetPath) return errorResponse(400, 'Target path is required.');
    if (live) await ampCallInstance(cfg, instId, 'FileManagerPlugin/TrashFile', { Filename: targetPath });
    else await db.prepare('DELETE FROM demo_files WHERE instance_id = ? AND (path = ? OR path LIKE ?)').bind(instId, targetPath, targetPath + '/%').run();
    return jsonResponse({ ok: true });
  }
  // --- Plugins & Mods (Modrinth Catalog + AMP FileManagerPlugin) ---
  if (pathname === '/api/plugins/search' && method === 'GET') {
    if (!hasPermission(user, 'files:read')) return errorResponse(403, 'Missing required permission: files:read');
    const q = (urlObj.searchParams.get('q') || '').trim();
    const kind = urlObj.searchParams.get('kind') === 'mod' ? 'mod' : 'plugin';
    const loader = (urlObj.searchParams.get('loader') || '').trim().toLowerCase();
    const version = (urlObj.searchParams.get('version') || '').trim();
    const sortMap = { downloads: 'downloads', relevance: 'relevance', updated: 'updated', newest: 'newest' };
    const sort = sortMap[urlObj.searchParams.get('sort') || 'downloads'] || 'downloads';
    const offset = Math.max(0, Number(urlObj.searchParams.get('offset') || 0));

    const facets = [[kind === 'plugin' ? 'project_type:plugin' : 'project_type:mod']];
    if (loader) {
      facets.push(['categories:' + loader]);
    } else if (kind === 'plugin') {
      facets.push(['categories:paper', 'categories:spigot', 'categories:bukkit', 'categories:purpur', 'categories:velocity', 'categories:bungeecord']);
    } else {
      facets.push(['categories:fabric', 'categories:forge', 'categories:neoforge', 'categories:quilt']);
    }
    if (version) facets.push(['versions:' + version]);

    const apiUrl = 'https://api.modrinth.com/v2/search?limit=18&offset=' + offset +
      '&index=' + encodeURIComponent(sort) +
      '&query=' + encodeURIComponent(q) +
      '&facets=' + encodeURIComponent(JSON.stringify(facets));
    const mrRes = await fetch(apiUrl, { headers: { 'User-Agent': 'AMP-Command-Center/1.0 (portal.domain.com)' } });
    if (!mrRes.ok) return errorResponse(502, 'Modrinth search failed (HTTP ' + mrRes.status + ').');
    const data = await mrRes.json();
    const hits = (data.hits || []).map((h) => ({
      projectId: h.project_id,
      slug: h.slug,
      title: h.title,
      author: h.author,
      description: h.description,
      iconUrl: h.icon_url || '',
      downloads: Number(h.downloads || 0),
      categories: h.display_categories || h.categories || [],
    }));
    return jsonResponse({ hits, totalHits: Number(data.total_hits || 0), kind });
  }

  if (pathname === '/api/plugins/versions' && method === 'GET') {
    if (!hasPermission(user, 'files:read')) return errorResponse(403, 'Missing required permission: files:read');
    const projectId = (urlObj.searchParams.get('projectId') || '').trim();
    if (!projectId) return errorResponse(400, 'projectId is required.');
    const kind = urlObj.searchParams.get('kind') === 'mod' ? 'mod' : 'plugin';
    const loader = (urlObj.searchParams.get('loader') || '').trim().toLowerCase();
    const version = (urlObj.searchParams.get('version') || '').trim();
    const loaderList = loader
      ? [loader]
      : kind === 'plugin'
        ? ['paper', 'spigot', 'bukkit', 'purpur', 'velocity', 'bungeecord']
        : ['fabric', 'forge', 'neoforge', 'quilt'];
    let vUrl = 'https://api.modrinth.com/v2/project/' + encodeURIComponent(projectId) + '/version?loaders=' + encodeURIComponent(JSON.stringify(loaderList));
    if (version) vUrl += '&game_versions=' + encodeURIComponent(JSON.stringify([version]));
    const mrRes = await fetch(vUrl, { headers: { 'User-Agent': 'AMP-Command-Center/1.0 (portal.domain.com)' } });
    if (!mrRes.ok) return errorResponse(502, 'Failed to load Modrinth versions.');
    const list = await mrRes.json();
    const versions = (Array.isArray(list) ? list : [])
      .map((v) => {
        const primaryFile = (v.files || []).find((f) => f.primary) || (v.files || [])[0];
        if (!primaryFile) return null;
        return {
          id: v.id,
          versionNumber: v.version_number,
          name: v.name,
          loaders: v.loaders || [],
          gameVersions: v.game_versions || [],
          filename: primaryFile.filename,
          url: primaryFile.url,
          size: Number(primaryFile.size || 0),
        };
      })
      .filter(Boolean)
      .slice(0, 25);
    return jsonResponse({ versions });
  }

  const plugInstalledMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/installed$/);
  if (plugInstalledMatch && method === 'GET') {
    const instId = decodeURIComponent(plugInstalledMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:read')) return errorResponse(403, 'Missing required permission: files:read');
    const items = [];
    for (const folder of ['plugins', 'mods']) {
      try {
        let entries = [];
        if (live) {
          const res = await ampCallInstance(cfg, instId, 'FileManagerPlugin/GetDirectoryListing', { Dir: folder });
          entries = (Array.isArray(res) ? res : (Array.isArray(res?.result) ? res.result : [])).map((f) => ({
            name: f.Filename, isDirectory: Boolean(f.IsDirectory), size: Number(f.SizeBytes || 0), modifiedAt: f.Modified || new Date().toISOString(),
          }));
        } else {
          const rows = await db.prepare('SELECT path, is_dir, content, modified_at FROM demo_files WHERE instance_id = ? AND path LIKE ?').bind(instId, folder + '/%').all();
          entries = (rows.results || [])
            .filter((r) => !r.path.slice(folder.length + 1).includes('/'))
            .map((r) => ({ name: r.path.slice(folder.length + 1), isDirectory: Boolean(r.is_dir), size: new TextEncoder().encode(r.content || '').length, modifiedAt: r.modified_at }));
        }
        for (const e of entries) {
          if (e.isDirectory) continue;
          if (!/\.jar(\.disabled)?$/i.test(e.name)) continue;
          items.push({
            name: e.name,
            folder,
            path: folder + '/' + e.name,
            enabled: !/\.disabled$/i.test(e.name),
            size: e.size,
            modifiedAt: e.modifiedAt,
          });
        }
      } catch { /* folder may not exist yet */ }
    }
    items.sort((a, b) => a.name.localeCompare(b.name));
    return jsonResponse({ items });
  }

  const plugInstallMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/install$/);
  if (plugInstallMatch && method === 'POST') {
    const instId = decodeURIComponent(plugInstallMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:write')) return errorResponse(403, 'Missing required permission: files:write');
    const body = await readJsonBody(req);
    const folder = body.kind === 'mod' ? 'mods' : 'plugins';
    const filename = sanitizeFilename(body.filename || '');
    if (!/\.jar$/i.test(filename)) return errorResponse(400, 'Only .jar plugin/mod files can be installed.');
    let dlUrl;
    try { dlUrl = new URL(String(body.downloadUrl || '')); } catch { return errorResponse(400, 'Invalid download URL.'); }
    if (dlUrl.protocol !== 'https:' || !/(^|\.)modrinth\.com$/i.test(dlUrl.hostname)) {
      return errorResponse(400, 'Downloads are restricted to official Modrinth CDN URLs.');
    }
    const targetPath = folder + '/' + filename;

    if (!live) {
      await db.prepare('INSERT INTO demo_files (instance_id, path, is_dir, content, modified_at) VALUES (?, ?, 0, ?, ?) ON CONFLICT(instance_id, path) DO UPDATE SET content = excluded.content, modified_at = excluded.modified_at')
        .bind(instId, targetPath, 'DEMO JAR PLACEHOLDER: ' + (body.title || filename), new Date().toISOString()).run();
      await addAudit(db, { actor: user.username, action: 'plugin_install', target: instId + ':' + targetPath, detail: 'Installed ' + (body.title || filename) + ' (demo).', mode: 'demo' });
      return jsonResponse({ ok: true, folder, filename, path: targetPath, size: 0 });
    }

    const jarRes = await fetch(dlUrl.toString(), { headers: { 'User-Agent': 'AMP-Command-Center/1.0' } });
    if (!jarRes.ok) return errorResponse(502, 'Failed to download JAR from Modrinth (HTTP ' + jarRes.status + ').');
    const ab = await jarRes.arrayBuffer();
    if (ab.byteLength > 15 * 1024 * 1024) return errorResponse(400, 'File exceeds 15 MB web-install limit — upload via SFTP for very large mods.');
    const bytes = new Uint8Array(ab);

    const { ads } = await fetchAdsInstancesWithRetry(cfg, 3);
    const instUrl = ads.cleanUrl + '/API/ADSModule/Servers/' + encodeURIComponent(instId);
    const loginRes = await ampPost(instUrl + '/API/Core/Login', { username: cfg.username, password: cfg.password, token: '', rememberMe: true });
    if (!loginRes?.success || !loginRes?.sessionID) return errorResponse(502, 'Could not authenticate to target instance.');
    const sid = loginRes.sessionID;

    // Ensure folder exists (ignore error if it already exists)
    try { await ampPost(instUrl + '/API/FileManagerPlugin/CreateDirectory', { SESSIONID: sid, NewPath: folder }); } catch { /* exists */ }

    // Upload in 512 KB chunks via WriteFileChunk
    const chunkSize = 512 * 1024;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const end = Math.min(offset + chunkSize, bytes.length);
      const slice = bytes.subarray(offset, end);
      let bin = '';
      for (let i = 0; i < slice.length; i += 8192) {
        bin += String.fromCharCode(...slice.subarray(i, Math.min(i + 8192, slice.length)));
      }
      await ampPost(instUrl + '/API/FileManagerPlugin/WriteFileChunk', {
        SESSIONID: sid,
        Filename: targetPath,
        Data: btoa(bin),
        Offset: offset,
        FinalChunk: end >= bytes.length,
      });
    }
    try { await db.prepare('DELETE FROM disk_cache WHERE instance_id = ?').bind(instId).run(); } catch { /* ignore */ }
    await addAudit(db, { actor: user.username, action: 'plugin_install', target: instId + ':' + targetPath, detail: 'Installed ' + (body.title || filename) + ' (' + bytes.length + ' bytes).', mode: 'live' });
    return jsonResponse({ ok: true, folder, filename, path: targetPath, size: bytes.length });
  }

  const plugToggleMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/toggle$/);
  if (plugToggleMatch && method === 'POST') {
    const instId = decodeURIComponent(plugToggleMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:write')) return errorResponse(403, 'Missing required permission: files:write');
    const body = await readJsonBody(req);
    const oldPath = sanitizeRelPath(body.path || '');
    const parts = oldPath.split('/');
    const oldName = parts.pop() || '';
    const dir = parts.join('/');
    const nextName = body.enabled ? oldName.replace(/\.disabled$/i, '') : (oldName.endsWith('.disabled') ? oldName : oldName + '.disabled');
    if (nextName === oldName) return jsonResponse({ ok: true, name: nextName });
    if (live) {
      await ampCallInstance(cfg, instId, 'FileManagerPlugin/RenameFile', { Filename: oldPath, NewFilename: nextName });
    } else {
      const nextPath = dir ? dir + '/' + nextName : nextName;
      await db.prepare('UPDATE demo_files SET path = ?, modified_at = ? WHERE instance_id = ? AND path = ?').bind(nextPath, new Date().toISOString(), instId, oldPath).run();
    }
    await addAudit(db, { actor: user.username, action: 'plugin_toggle', target: instId + ':' + oldPath, detail: (body.enabled ? 'Enabled ' : 'Disabled ') + nextName, mode: live ? 'live' : 'demo' });
    return jsonResponse({ ok: true, name: nextName });
  }


  // --- Steam Workshop Browser & Quick Mod ID Manager ---
  function extractSteamWorkshopJson(html) {
    const escapedMarker = '\\"eresult\\":1,\\"current_page\\":';
    const rawMarker = '"eresult":1,"current_page":';
    let isEscaped = true;
    let mIdx = html.indexOf(escapedMarker);
    if (mIdx < 0) { isEscaped = false; mIdx = html.indexOf(rawMarker); }
    if (mIdx < 0) return null;
    const start = html.lastIndexOf('{', mIdx);
    if (start < 0) return null;
    let depth = 0, end = -1, inStr = false;
    const limit = Math.min(html.length, start + 280000);
    for (let i = start; i < limit; i++) {
      const ch = html[i];
      if (ch === '"') {
        let bs = 0;
        for (let j = i - 1; j >= start && html[j] === '\\'; j--) bs++;
        if (isEscaped ? (bs === 1) : (bs % 2 === 0)) { inStr = !inStr; continue; } if (isEscaped && bs % 2 === 1 && bs > 1) continue;
      }
      if (inStr) continue;
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    if (end < 0) return null;
    try {
      const slice = html.slice(start, end);
      return isEscaped ? JSON.parse(JSON.parse('"' + slice + '"')) : JSON.parse(slice);
    } catch { return null; }
  }

  function parseWorkshopId(input) {
    const s = String(input || '').trim();
    if (/^\d{4,14}$/.test(s)) return s;
    const urlMatch = s.match(/[?&]id=(\d{4,14})/i);
    if (urlMatch) return urlMatch[1];
    return null;
  }

  function parseWorkshopIdArray(rawVal) {
    let arr = [];
    if (Array.isArray(rawVal)) {
      arr = rawVal;
    } else if (rawVal && typeof rawVal === 'object' && Array.isArray(rawVal.result)) {
      arr = rawVal.result;
    } else if (typeof rawVal === 'string') {
      const trimmed = rawVal.trim();
      if (trimmed.startsWith('[')) {
        try {
          const p = JSON.parse(trimmed);
          if (Array.isArray(p)) arr = p;
        } catch {
          arr = trimmed.split(/[\s,;]+/);
        }
      } else if (trimmed) {
        arr = trimmed.split(/[\s,;]+/);
      }
    }
    const seen = new Set();
    const out = [];
    for (const v of arr) {
      const id = parseWorkshopId(v);
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }

  function detectSteamAppIdFromText(text) {
    const t = String(text || '').toLowerCase();
    const known = [
      [/conan\s*exiles/, '440900'],
      [/ark.*survival\s*ascended/, '2399830'],
      [/ark/, '346110'],
      [/project\s*zomboid/, '108600'],
      [/garry'?s?\s*mod|gmod/, '4000'],
      [/dayz/, '221100'],
      [/arma\s*3/, '107410'],
      [/rust/, '252490'],
      [/7\s*days\s*to\s*die|7dtd/, '251570'],
      [/space\s*engineers/, '244850'],
      [/unturned/, '304930'],
      [/tmodloader/, '1281930'],
      [/terraria/, '105600'],
      [/don'?t\s*starve/, '322330'],
      [/barotrauma/, '602960'],
      [/squad/, '393380'],
      [/insurgency/, '581320'],
      [/rimworld/, '294100'],
      [/left\s*4\s*dead\s*2|l4d2/, '550'],
      [/team\s*fortress\s*2|tf2/, '440'],
      [/counter.?strike|cs2/, '730'],
      [/valheim/, '892970'],
      [/satisfactory/, '526870'],
      [/factorio/, '427520'],
    ];
    for (const [re, appId] of known) {
      if (re.test(t)) return appId;
    }
    return '';
  }

  async function fetchSteamPublishedDetails(ids) {
    if (!ids.length) return new Map();
    const map = new Map();
    for (let offset = 0; offset < ids.length; offset += 50) {
      const batch = ids.slice(offset, offset + 50);
      const form = new URLSearchParams();
      form.set('itemcount', String(batch.length));
      batch.forEach((id, i) => form.set('publishedfileids[' + i + ']', id));
      try {
        const res = await fetch('https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'AMP-Command-Center/1.0' },
          body: form.toString(),
        });
        if (!res.ok) continue;
        const json = await res.json();
        for (const d of (json?.response?.publishedfiledetails || [])) {
          if (d?.publishedfileid && Number(d.result) === 1) {
            map.set(String(d.publishedfileid), {
              id: String(d.publishedfileid),
              appId: String(d.consumer_app_id || d.creator_app_id || ''),
              title: d.title || ('Workshop Item ' + d.publishedfileid),
              description: String(d.description || '').replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 260),
              previewUrl: d.preview_url || '',
              subscriptions: Number(d.subscriptions || 0),
              favorites: Number(d.favorited || 0),
              fileSize: Number(d.file_size || 0),
              updatedAt: d.time_updated ? new Date(Number(d.time_updated) * 1000).toISOString() : null,
              tags: (d.tags || []).map((t) => t.tag).filter(Boolean).slice(0, 6),
              workshopUrl: 'https://steamcommunity.com/sharedfiles/filedetails/?id=' + encodeURIComponent(String(d.publishedfileid)),
            });
          }
        }
      } catch { /* ignore batch error */ }
    }
    return map;
  }

  async function openAmpInstanceSession(cfg, instId) {
    const cleanUrl = normalizeBaseUrl(cfg.base_url || cfg.baseUrl);
    const instUrl = cleanUrl + '/API/ADSModule/Servers/' + encodeURIComponent(instId);
    let sid = null;
    async function loginOnce() {
      const loginRes = await ampPost(instUrl + '/API/Core/Login', { username: cfg.username, password: cfg.password, token: '', rememberMe: true });
      if (!loginRes?.success || !loginRes?.sessionID) throw new Error('Could not authenticate to target AMP instance.');
      sid = loginRes.sessionID;
    }
    await loginOnce();
    return {
      call: async (endpoint, body = {}) => {
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            return await ampPost(instUrl + '/API/' + endpoint, { ...body, SESSIONID: sid });
          } catch (err) {
            if (/Session\.Exists/i.test(String(err?.message || '')) && attempt < 2) {
              await loginOnce();
              continue;
            }
            throw err;
          }
        }
      },
      cleanUrl,
    };
  }

  async function ensureWorkshopDemoTable(db) {
    await db.prepare('CREATE TABLE IF NOT EXISTS workshop_mods (instance_id TEXT PRIMARY KEY, mod_ids TEXT NOT NULL, updated_at TEXT NOT NULL)').run();
  }

  function parseCurseForgeId(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    if (/^\d{4,12}$/.test(s)) return s;
    const m = s.match(/curseforge\.com\/.*?\/(\d{4,12})(?:\b|\/|$)/i);
    return m ? m[1] : null;
  }

  function parseCurseForgeIdArray(raw) {
    if (Array.isArray(raw)) {
      const seen = new Set();
      const out = [];
      for (const v of raw) {
        const id = parseCurseForgeId(v);
        if (id && !seen.has(id)) { seen.add(id); out.push(id); }
      }
      return out;
    }
    const str = String(raw || '').trim();
    if (!str) return [];
    const seen = new Set();
    const out = [];
    for (const part of str.split(/[\s,;]+/)) {
      const id = parseCurseForgeId(part);
      if (id && !seen.has(id)) { seen.add(id); out.push(id); }
    }
    return out;
  }

  function mapCurseForgeMod(m) {
    if (!m || !m.id) return null;
    return {
      id: String(m.id),
      gameId: String(m.gameId || '83374'),
      title: String(m.name || ('CurseForge Mod ' + m.id)),
      summary: String(m.summary || '').replace(/\s+/g, ' ').trim().slice(0, 260),
      thumbnailUrl: m.logo?.thumbnailUrl || m.logo?.url || '',
      downloads: Number(m.downloadCount || 0),
      updatedAt: m.dateModified || m.dateReleased || null,
      author: Array.isArray(m.authors) && m.authors[0]?.name ? String(m.authors[0].name) : '',
      categories: Array.isArray(m.categories) ? m.categories.map((c) => c.name).filter(Boolean).slice(0, 3) : [],
      url: m.links?.websiteUrl || ('https://www.curseforge.com/ark-survival-ascended/mods/' + encodeURIComponent(m.slug || String(m.id))),
    };
  }

  async function ensureCurseForgeDemoTable(db) {
    await db.prepare('CREATE TABLE IF NOT EXISTS curseforge_mods (instance_id TEXT PRIMARY KEY, mods_ids TEXT NOT NULL, passive_ids TEXT NOT NULL, updated_at TEXT NOT NULL)').run();
  }

  async function fetchCurseForgeModsById(ids, apiKey) {
    const map = new Map();
    if (!apiKey || !ids.length) return map;
    try {
      const res = await fetch('https://api.curseforge.com/v1/mods', {
        method: 'POST',
        headers: { 'Accept': 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'AMP-Command-Center/1.0 (+https://github.com/MrRaptR/amp-command-center)', 'x-api-key': apiKey },
        body: JSON.stringify({ modIds: ids.map((x) => Number(x)).filter((n) => Number.isFinite(n)).slice(0, 50) }),
      });
      if (res.ok) {
        const json = await res.json();
        for (const item of (json?.data || [])) {
          const mapped = mapCurseForgeMod(item);
          if (mapped) map.set(mapped.id, mapped);
        }
      }
    } catch { /* non-fatal */ }
    return map;
  }

  const CF_APP_NODES = {
    modslist: 'Meta.GenericModule.modslist',
    mods: 'Meta.GenericModule.mods',
    passivemodslist: 'Meta.GenericModule.passivemodslist',
    passivemods: 'Meta.GenericModule.passivemods',
  };

  function extractAmpConfigValue(res) {
    if (res === null || res === undefined) return '';
    if (typeof res === 'string' || typeof res === 'number' || typeof res === 'boolean') return String(res);
    const inner = res.result && typeof res.result === 'object' ? res.result : res;
    const v = inner.CurrentValue ?? inner.currentValue ?? inner.Value ?? inner.value ?? res.CurrentValue ?? res.Value ?? res.value ?? res.result ?? '';
    return (v && typeof v === 'object') ? '' : String(v);
  }

  async function readAmpCurseForgeState(sess) {
    // 1. Official AMP GenericModule manifest nodes: Meta.GenericModule.<field>
    for (const [mode, prefix] of [
      ['meta', 'Meta.GenericModule.'],
      ['nodes', 'GenericModule.App.AppSettings.'],
      ['custom', 'GenericModule.Custom.'],
    ]) {
      try {
        const mRes = await sess.call('Core/GetConfig', { node: prefix + 'modslist' });
        let pVal = '';
        try {
          const pRes = await sess.call('Core/GetConfig', { node: prefix + 'passivemodslist' });
          pVal = extractAmpConfigValue(pRes);
        } catch { /* passivemodslist optional */ }
        return {
          mode,
          prefix,
          supported: true,
          modslist: extractAmpConfigValue(mRes),
          passivemodslist: pVal,
          settings: null,
        };
      } catch { /* try next prefix */ }
    }

    // 2. Fallback: GenericModule.App.AppSettings JSON blob
    try {
      const rawRes = await sess.call('Core/GetConfig', { node: 'GenericModule.App.AppSettings' });
      const rawVal = rawRes?.CurrentValue ?? rawRes?.Value ?? rawRes?.value ?? rawRes?.result ?? rawRes;
      const obj = typeof rawVal === 'string' ? (rawVal.trim() ? JSON.parse(rawVal) : {}) : (rawVal && typeof rawVal === 'object' ? { ...rawVal } : {});
      if ('modslist' in obj || 'passivemodslist' in obj) {
        return {
          mode: 'blob',
          prefix: '',
          supported: true,
          modslist: String(obj.modslist || ''),
          passivemodslist: String(obj.passivemodslist || ''),
          settings: obj,
        };
      }
    } catch { /* ignore */ }

    // 3. Not an ARK SA / CurseForge-configured GenericModule instance
    return { mode: 'none', prefix: '', supported: false, modslist: '', passivemodslist: '', settings: null };
  }

  async function writeAmpCurseForgeState(sess, ampState, nextActive, nextPassive) {
    const activeCsv = nextActive.join(',');
    const passiveCsv = nextPassive.join(',');
    const modsBool = nextActive.length > 0 ? 'true' : 'false';
    const passiveBool = nextPassive.length > 0 ? 'true' : 'false';
    const modsFlag = nextActive.length > 0 ? '-mods={{modslist}} ' : '';
    const passiveFlag = nextPassive.length > 0 ? '-passivemods={{passivemodslist}} ' : '';

    if (ampState.mode === 'meta' || ampState.mode === 'nodes' || ampState.mode === 'custom') {
      const prefix = ampState.prefix || (ampState.mode === 'meta' ? 'Meta.GenericModule.' : ampState.mode === 'custom' ? 'GenericModule.Custom.' : 'GenericModule.App.AppSettings.');
      const flagVal = ampState.mode === 'meta' ? modsBool : modsFlag;
      const pFlagVal = ampState.mode === 'meta' ? passiveBool : passiveFlag;
      await sess.call('Core/SetConfig', { node: prefix + 'modslist', value: activeCsv });
      await sess.call('Core/SetConfig', { node: prefix + 'mods', value: flagVal });
      try {
        await sess.call('Core/SetConfig', { node: prefix + 'passivemodslist', value: passiveCsv });
        await sess.call('Core/SetConfig', { node: prefix + 'passivemods', value: pFlagVal });
      } catch { /* passivemods optional */ }
      return;
    }
    if (ampState.mode === 'blob' && ampState.settings) {
      const nextSettings = {
        ...ampState.settings,
        modslist: activeCsv,
        mods: modsFlag,
        passivemodslist: passiveCsv,
        passivemods: passiveFlag,
      };
      await sess.call('Core/SetConfig', { node: 'GenericModule.App.AppSettings', value: JSON.stringify(nextSettings) });
      return;
    }
    throw new Error('This AMP instance does not expose ARK SA CurseForge mod settings (modslist / passivemodslist).');
  }

  const AMP_SYSTEM_CATEGORIES = new Set([
    'backups',
    'external services',
    'file manager',
    'meta config',
    'security and privacy',
    'system settings',
    'updates',
    'monitoring',
    'schedule',
    'scheduler',
    'alerts',
    'diagnostics',
    'amp',
    'core',
    'email',
    'discord',
    'analytics',
  ]);
  function isGameConfigSetting(s) {
    if (!s) return false;
    const cat = String(s.category || '').split(':')[0].trim().toLowerCase();
    if (!cat || AMP_SYSTEM_CATEGORIES.has(cat)) return false;
    if (isBlockedSettingNode(s.node) || SENSITIVE_SETTING_RE.test(s.node)) return false;
    return true;
  }

  const BLOCKED_SETTING_PREFIXES = [
    'Core.Webserver.',
    'Core.Security.',
    'Core.Login.',
    'Core.AMP.Licence',
    'Core.AMP.License',
    'Webserver.',
    'Security.',
    'Login.',
    'EmailSenderPlugin.',
    'DiscordPlugin.',
    'AnalyticsPlugin.',
  ];
  const SENSITIVE_SETTING_RE = /(password|secret|token|apikey|hmak|privatekey|licencekey|licensekey)/i;

  function isBlockedSettingNode(node) {
    const n = String(node || '');
    return BLOCKED_SETTING_PREFIXES.some((p) => n.startsWith(p));
  }

  const ARK_CONFIG_DIR_CANDIDATES = [
    'arksa/2430930/ShooterGame/Saved/Config/WindowsServer',
    '2430930/ShooterGame/Saved/Config/WindowsServer',
    'ShooterGame/Saved/Config/WindowsServer',
  ];

  const ARK_INI_FIELDS = [
    // GameUserSettings.ini -> [ServerSettings]
    { file: 'gus', section: 'ServerSettings', key: 'HarvestAmountMultiplier', category: 'Rates & Multipliers', displayName: 'Gather / Harvest Rate', description: 'Multiplier for resources gathered per swing/pickup (e.g. 2 = 2x harvest).', inputType: 'number', defaultValue: '1' },
    { file: 'gus', section: 'ServerSettings', key: 'XPMultiplier', category: 'Rates & Multipliers', displayName: 'XP Multiplier', description: 'Global XP gain multiplier for players and tamed dinos.', inputType: 'number', defaultValue: '1' },
    { file: 'gus', section: 'ServerSettings', key: 'TamingSpeedMultiplier', category: 'Rates & Multipliers', displayName: 'Taming Speed Multiplier', description: 'Multiplier for dino taming speed (higher = faster tame).', inputType: 'number', defaultValue: '1' },
    { file: 'gus', section: 'ServerSettings', key: 'PlayerCharacterStaminaDrainMultiplier', category: 'Rates & Multipliers', displayName: 'Player Stamina Drain Rate', description: 'Multiplier for player stamina drain (lower = slower drain, e.g. 0.5 = half).', inputType: 'number', defaultValue: '1' },
    { file: 'gus', section: 'ServerSettings', key: 'DinoCharacterStaminaDrainMultiplier', category: 'Rates & Multipliers', displayName: 'Dino Stamina Drain Rate', description: 'Multiplier for tamed dino stamina drain (lower = slower drain).', inputType: 'number', defaultValue: '1' },
    { file: 'gus', section: 'ServerSettings', key: 'PlayerCharacterFoodDrainMultiplier', category: 'Rates & Multipliers', displayName: 'Player Food Drain Rate', description: 'Multiplier for player hunger drain (lower = slower drain).', inputType: 'number', defaultValue: '1' },
    { file: 'gus', section: 'ServerSettings', key: 'PlayerCharacterWaterDrainMultiplier', category: 'Rates & Multipliers', displayName: 'Player Water Drain Rate', description: 'Multiplier for player thirst drain (lower = slower drain).', inputType: 'number', defaultValue: '1' },
    { file: 'gus', section: 'ServerSettings', key: 'PlayerCharacterHealthRecoveryMultiplier', category: 'Rates & Multipliers', displayName: 'Player Health Recovery', description: 'Multiplier for passive player health regeneration.', inputType: 'number', defaultValue: '1' },
    { file: 'gus', section: 'ServerSettings', key: 'DinoCharacterFoodDrainMultiplier', category: 'Rates & Multipliers', displayName: 'Dino Food Drain Rate', description: 'Multiplier for dino food drain (lower = slower drain).', inputType: 'number', defaultValue: '1' },
    { file: 'gus', section: 'ServerSettings', key: 'DinoCharacterHealthRecoveryMultiplier', category: 'Rates & Multipliers', displayName: 'Dino Health Recovery', description: 'Multiplier for passive dino health regeneration.', inputType: 'number', defaultValue: '1' },
    { file: 'gus', section: 'ServerSettings', key: 'DifficultyOffset', category: 'Rates & Multipliers', displayName: 'Difficulty Offset', description: 'Base difficulty scale (0.0 to 1.0; use 1.0 with Override 5 for max wild lvl 150).', inputType: 'number', defaultValue: '0.2' },
    { file: 'gus', section: 'ServerSettings', key: 'OverrideOfficialDifficulty', category: 'Rates & Multipliers', displayName: 'Official Difficulty Override', description: 'Controls max wild dino level (5 = 150, 6 = 180, 10 = 300).', inputType: 'number', defaultValue: '5' },
    { file: 'gus', section: 'ServerSettings', key: 'ItemStackSizeMultiplier', category: 'Rates & Multipliers', displayName: 'Item Stack Size Multiplier', description: 'Multiplier for stack sizes of stackable items.', inputType: 'number', defaultValue: '1' },
    { file: 'gus', section: 'ServerSettings', key: 'ResourcesRespawnPeriodMultiplier', category: 'Rates & Multipliers', displayName: 'Resource Respawn Period', description: 'Multiplier for resource node respawn timer (lower = faster respawn).', inputType: 'number', defaultValue: '1' },
    { file: 'gus', section: 'ServerSettings', key: 'DayCycleSpeedScale', category: 'Rates & Multipliers', displayName: 'Day Cycle Speed Scale', description: 'Overall length of a full day/night cycle (lower = longer cycle).', inputType: 'number', defaultValue: '1' },
    { file: 'gus', section: 'ServerSettings', key: 'DayTimeSpeedScale', category: 'Rates & Multipliers', displayName: 'Daytime Speed Scale', description: 'Speed of daylight hours (lower = longer days).', inputType: 'number', defaultValue: '1' },
    { file: 'gus', section: 'ServerSettings', key: 'NightTimeSpeedScale', category: 'Rates & Multipliers', displayName: 'Nighttime Speed Scale', description: 'Speed of night hours (higher = shorter nights).', inputType: 'number', defaultValue: '1' },
    { file: 'gus', section: 'ServerSettings', key: 'AutoSavePeriodMinutes', category: 'Rates & Multipliers', displayName: 'Auto-Save Interval (minutes)', description: 'Minutes between automatic world saves.', inputType: 'number', defaultValue: '15' },
    { file: 'gus', section: 'ServerSettings', key: 'KickIdlePlayersPeriod', category: 'Rates & Multipliers', displayName: 'Idle Player Kick (seconds)', description: 'Seconds before idle players are kicked when idle kick is enabled.', inputType: 'number', defaultValue: '3600' },
    { file: 'gus', section: 'ServerSettings', key: 'MaxTamedDinos', category: 'Rates & Multipliers', displayName: 'Max Tamed Dinos', description: 'Maximum total tamed creatures allowed on the server.', inputType: 'number', defaultValue: '5000' },
    { file: 'gus', section: 'ServerSettings', key: 'StructurePickupTimeAfterPlacement', category: 'Rates & Multipliers', displayName: 'Structure Pickup Window (sec)', description: 'Seconds after placing a structure before pickup expires (unless Always Allow Pickup is on).', inputType: 'number', defaultValue: '30' },
    { file: 'gus', section: 'ServerSettings', key: 'ServerPVE', category: 'Rates & Multipliers', displayName: 'PvE Mode', description: 'Disable player-vs-player damage (enable PvE rules).', inputType: 'checkbox', defaultValue: 'False' },
    { file: 'gus', section: 'ServerSettings', key: 'ShowFloatingDamageText', category: 'Rates & Multipliers', displayName: 'Floating Damage Text', description: 'Show RPG-style damage numbers on hit.', inputType: 'checkbox', defaultValue: 'False' },
    { file: 'gus', section: 'ServerSettings', key: 'AllowThirdPersonPlayer', category: 'Rates & Multipliers', displayName: 'Allow Third-Person View', description: 'Allow players to toggle third-person camera.', inputType: 'checkbox', defaultValue: 'True' },
    { file: 'gus', section: 'ServerSettings', key: 'ShowMapPlayerLocation', category: 'Rates & Multipliers', displayName: 'Show Player on Map', description: 'Show player location marker on the in-game map.', inputType: 'checkbox', defaultValue: 'True' },
    { file: 'gus', section: 'ServerSettings', key: 'ServerCrosshair', category: 'Rates & Multipliers', displayName: 'Server Crosshair', description: 'Enable aiming crosshair for players.', inputType: 'checkbox', defaultValue: 'True' },
    { file: 'gus', section: 'ServerSettings', key: 'AlwaysAllowStructurePickup', category: 'Rates & Multipliers', displayName: 'Always Allow Structure Pickup', description: 'Allow picking up placed structures anytime.', inputType: 'checkbox', defaultValue: 'True' },
    { file: 'gus', section: 'ServerSettings', key: 'AllowFlyerCarryPvE', category: 'Rates & Multipliers', displayName: 'Allow Flyer Carry in PvE', description: 'Allow flyers to pick up wild dinos/players in PvE.', inputType: 'checkbox', defaultValue: 'False' },
    { file: 'gus', section: 'ServerSettings', key: 'AllowHitMarkers', category: 'Rates & Multipliers', displayName: 'Hit Markers', description: 'Show hit confirmation markers.', inputType: 'checkbox', defaultValue: 'True' },

    // Game.ini -> [/Script/ShooterGame.ShooterGameMode]
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'MatingIntervalMultiplier', category: 'Breeding & Loot', displayName: 'Mating Interval Multiplier', description: 'Cooldown between dino mating cycles (lower = faster, e.g. 0.1).', inputType: 'number', defaultValue: '1' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'EggHatchSpeedMultiplier', category: 'Breeding & Loot', displayName: 'Egg Hatch Speed Multiplier', description: 'Speed of egg incubation (higher = faster hatching).', inputType: 'number', defaultValue: '1' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'BabyMatureSpeedMultiplier', category: 'Breeding & Loot', displayName: 'Baby Mature Speed Multiplier', description: 'Speed at which babies grow to adults (higher = faster).', inputType: 'number', defaultValue: '1' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'BabyCuddleIntervalMultiplier', category: 'Breeding & Loot', displayName: 'Baby Cuddle / Imprint Interval', description: 'Time between imprint care requests (lower = more frequent).', inputType: 'number', defaultValue: '1' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'BabyImprintingStatScaleMultiplier', category: 'Breeding & Loot', displayName: 'Imprint Stat Scale Multiplier', description: 'Bonus stat strength gained from imprinting.', inputType: 'number', defaultValue: '1' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'BabyFoodConsumptionSpeedMultiplier', category: 'Breeding & Loot', displayName: 'Baby Food Consumption Speed', description: 'How fast babies eat food (lower = easier raising).', inputType: 'number', defaultValue: '1' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'CropGrowthSpeedMultiplier', category: 'Breeding & Loot', displayName: 'Crop Growth Speed', description: 'Multiplier for crop plot growth rate.', inputType: 'number', defaultValue: '1' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'HarvestHealthMultiplier', category: 'Breeding & Loot', displayName: 'Resource Node Health Multiplier', description: 'Health of harvestable trees/rocks (higher = more hits before breaking).', inputType: 'number', defaultValue: '1' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'SupplyCrateLootQualityMultiplier', category: 'Breeding & Loot', displayName: 'Supply Crate Loot Quality', description: 'Quality scaling for drops and cave crates.', inputType: 'number', defaultValue: '1' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'FishingLootQualityMultiplier', category: 'Breeding & Loot', displayName: 'Fishing Loot Quality', description: 'Quality scaling for fishing loot.', inputType: 'number', defaultValue: '1' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'KillXPMultiplier', category: 'Breeding & Loot', displayName: 'Kill XP Multiplier', description: 'XP multiplier specifically from kills.', inputType: 'number', defaultValue: '1' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'HarvestXPMultiplier', category: 'Breeding & Loot', displayName: 'Harvest XP Multiplier', description: 'XP multiplier specifically from harvesting.', inputType: 'number', defaultValue: '1' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'CraftXPMultiplier', category: 'Breeding & Loot', displayName: 'Craft XP Multiplier', description: 'XP multiplier specifically from crafting.', inputType: 'number', defaultValue: '1' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'GenericXPMultiplier', category: 'Breeding & Loot', displayName: 'Generic XP Multiplier', description: 'Passive XP gained over time.', inputType: 'number', defaultValue: '1' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'SpecialXPMultiplier', category: 'Breeding & Loot', displayName: 'Special Event XP Multiplier', description: 'XP multiplier from special events/notes.', inputType: 'number', defaultValue: '1' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'bAllowSpeedLeveling', category: 'Breeding & Loot', displayName: 'Allow Speed Leveling', description: 'Allow investing stat points into movement speed for players and land dinos.', inputType: 'checkbox', defaultValue: 'False' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'bAllowFlyerSpeedLeveling', category: 'Breeding & Loot', displayName: 'Allow Flyer Speed Leveling', description: 'Allow investing stat points into flyer movement speed.', inputType: 'checkbox', defaultValue: 'False' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'bDisableStructurePlacementCollision', category: 'Breeding & Loot', displayName: 'Allow Structure Clipping', description: 'Disable collision checks when placing structures into terrain.', inputType: 'checkbox', defaultValue: 'False' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'bUseSingleplayerSettings', category: 'Breeding & Loot', displayName: 'Singleplayer Settings Preset', description: 'Apply ARK built-in singleplayer boost multipliers.', inputType: 'checkbox', defaultValue: 'False' },

    // Game.ini -> [/Script/ShooterGame.ShooterGameMode] (player per-level stats)
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'PerLevelStatsMultiplier_Player[9]', category: 'Player Stats', displayName: 'Player Movement Speed / Level (%)', description: 'Movement speed gained per level-up point (default 1.5%/level, up to 100%/level). Requires Allow Speed Leveling enabled. Saved as Game.ini multiplier (value ÷ 1.5).', inputType: 'range', defaultValue: '1', min: 1.5, max: 100, step: 0.5, scale: 1.5, unit: '%/level' },
    { file: 'game', section: '/Script/ShooterGame.ShooterGameMode', key: 'PerLevelStatsMultiplier_Player[7]', category: 'Player Stats', displayName: 'Player Weight / Level', description: 'Carry weight gained per level-up point (default 10/level, up to 100/level). Saved as Game.ini multiplier (value ÷ 10).', inputType: 'range', defaultValue: '1', min: 10, max: 100, step: 1, scale: 10, unit: '/level' },
  ];

  function formatCleanNumber(n, decimals = 4) {
    return Number(Number(n).toFixed(decimals)).toString();
  }

  const ARK_INI_MAP = new Map(ARK_INI_FIELDS.map((f) => ['ini:' + f.file + ':' + f.key, f]));

  function parseIniSection(text, sectionName) {
    const out = {};
    const target = '[' + sectionName.toLowerCase() + ']';
    let inSection = false;
    for (const raw of String(text || '').split(/\r?\n/)) {
      const trimmed = raw.trim();
      if (!trimmed || trimmed.startsWith(';') || trimmed.startsWith('#')) continue;
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        inSection = trimmed.toLowerCase() === target;
        continue;
      }
      if (!inSection) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
    }
    return out;
  }

  function updateIniSection(text, sectionName, updates) {
    const existing = String(text || '');
    const sep = existing.includes('\r\n') ? '\r\n' : (existing ? '\n' : '\r\n');
    const lines = existing ? existing.split(/\r?\n/) : [];
    const target = '[' + sectionName.toLowerCase() + ']';
    const remaining = new Map(Object.entries(updates));
    let inSection = false;
    let sawSection = false;
    const out = [];

    for (const raw of lines) {
      const trimmed = raw.trim();
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        if (inSection && remaining.size > 0) {
          for (const [k, v] of remaining.entries()) out.push(k + '=' + v);
          remaining.clear();
        }
        inSection = trimmed.toLowerCase() === target;
        if (inSection) sawSection = true;
        out.push(raw);
        continue;
      }
      if (inSection && trimmed && !trimmed.startsWith(';') && !trimmed.startsWith('#')) {
        const eq = trimmed.indexOf('=');
        if (eq > 0) {
          const k = trimmed.slice(0, eq).trim();
          const matchKey = [...remaining.keys()].find((rk) => rk.toLowerCase() === k.toLowerCase());
          if (matchKey !== undefined) {
            out.push(matchKey + '=' + remaining.get(matchKey));
            remaining.delete(matchKey);
            continue;
          }
        }
      }
      out.push(raw);
    }

    if (remaining.size > 0) {
      if (!sawSection) {
        if (out.length && out[out.length - 1].trim() !== '') out.push('');
        out.push('[' + sectionName + ']');
      }
      for (const [k, v] of remaining.entries()) out.push(k + '=' + v);
    }

    return out.join(sep) + sep;
  }

  async function detectArkConfigDir(sess) {
    for (const dir of ARK_CONFIG_DIR_CANDIDATES) {
      try {
        const listing = await sess.call('FileManagerPlugin/GetDirectoryListing', { Dir: dir });
        const entries = Array.isArray(listing) ? listing : (Array.isArray(listing?.result) ? listing.result : []);
        if (entries.some((e) => String(e?.Filename || '').toLowerCase() === 'gameusersettings.ini')) {
          return dir;
        }
      } catch { /* try next candidate */ }
    }
    return null;
  }

  async function readArkIniSettings(sess) {
    const dir = await detectArkConfigDir(sess);
    if (!dir) return { found: false, dir: null, items: [] };
    let gusText = '';
    let gameText = '';
    try {
      const r = await sess.call('FileManagerPlugin/GetFileChunk', { Filename: dir + '/GameUserSettings.ini', Position: 0, Length: 512 * 1024 });
      gusText = base64ToUtf8(r?.Base64Data || '');
    } catch { /* ignore */ }
    try {
      const r = await sess.call('FileManagerPlugin/GetFileChunk', { Filename: dir + '/Game.ini', Position: 0, Length: 512 * 1024 });
      gameText = base64ToUtf8(r?.Base64Data || '');
    } catch { /* Game.ini may not exist yet */ }
    const gusVals = parseIniSection(gusText, 'ServerSettings');
    const gameVals = parseIniSection(gameText, '/Script/ShooterGame.ShooterGameMode');

    const items = ARK_INI_FIELDS.map((f) => {
      const map = f.file === 'gus' ? gusVals : gameVals;
      const rawKey = Object.keys(map).find((k) => k.toLowerCase() === f.key.toLowerCase());
      const rawVal = rawKey ? map[rawKey] : f.defaultValue;
      const val = f.inputType === 'checkbox'
        ? (/^(true|1|yes|on)$/i.test(String(rawVal)) ? 'true' : 'false')
        : f.scale
          ? formatCleanNumber((Number.isFinite(Number(rawVal)) ? Number(rawVal) : Number(f.defaultValue)) * f.scale, 2)
          : String(rawVal);
      const displayDefault = f.scale ? formatCleanNumber(Number(f.defaultValue) * f.scale, 2) : f.defaultValue;
      const item = {
        node: 'ini:' + f.file + ':' + f.key,
        category: f.category,
        subcategory: f.file === 'gus' ? 'GameUserSettings.ini' : 'Game.ini',
        displayName: f.displayName,
        description: f.description,
        inputType: f.inputType,
        value: val,
        defaultValue: displayDefault,
        placeholder: displayDefault,
        enumValues: {},
        readOnly: false,
        isGameConfig: true,
        hasValue: Boolean(rawKey),
      };
      if (f.min !== undefined) item.min = f.min;
      if (f.max !== undefined) item.max = f.max;
      if (f.step !== undefined) item.step = f.step;
      if (f.unit) item.unit = f.unit;
      return item;
    });
    return { found: true, dir, items };
  }

  async function ensureDemoSettingsTable(db) {
    await db.prepare('CREATE TABLE IF NOT EXISTS demo_settings (instance_id TEXT NOT NULL, node TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (instance_id, node))').run();
  }

  const DEMO_SETTINGS_SCHEMA = [
    { node: 'Server.SessionName', category: 'Server', subcategory: 'Identity', displayName: 'Server Name', description: 'Display name shown in the in-game server browser.', inputType: 'text', defaultValue: 'Demo Game Server', placeholder: 'My AMP Server', enumValues: {} },
    { node: 'Server.MaxPlayers', category: 'Server', subcategory: 'Capacity', displayName: 'Max Players', description: 'Maximum number of simultaneous players allowed.', inputType: 'number', defaultValue: '20', placeholder: '20', enumValues: {} },
    { node: 'Server.Difficulty', category: 'Gameplay', subcategory: 'Rules', displayName: 'Difficulty', description: 'Server gameplay difficulty preset.', inputType: 'enum', defaultValue: 'normal', enumValues: { easy: 'Easy', normal: 'Normal', hard: 'Hard', hardcore: 'Hardcore' } },
    { node: 'Server.PvPEnabled', category: 'Gameplay', subcategory: 'Rules', displayName: 'Enable PvP', description: 'Allow player-vs-player combat on this server.', inputType: 'checkbox', defaultValue: 'true', enumValues: {} },
    { node: 'Rates.HarvestAmountMultiplier', category: 'Rates & Multipliers', subcategory: 'Gameplay', displayName: 'Gather / Harvest Rate', description: 'Multiplier for gathered resources (demo preview).', inputType: 'number', defaultValue: '1', placeholder: '1', enumValues: {} },
    { node: 'Rates.XPMultiplier', category: 'Rates & Multipliers', subcategory: 'Gameplay', displayName: 'XP Multiplier', description: 'Global XP gain multiplier (demo preview).', inputType: 'number', defaultValue: '1', placeholder: '1', enumValues: {} },
    { node: 'Rates.TamingSpeedMultiplier', category: 'Rates & Multipliers', subcategory: 'Gameplay', displayName: 'Taming Speed Multiplier', description: 'Multiplier for taming speed (demo preview).', inputType: 'number', defaultValue: '1', placeholder: '1', enumValues: {} },
    { node: 'Rates.PlayerStaminaDrain', category: 'Rates & Multipliers', subcategory: 'Gameplay', displayName: 'Player Stamina Drain Rate', description: 'Stamina drain multiplier (lower = slower drain).', inputType: 'number', defaultValue: '1', placeholder: '1', enumValues: {} },
    { node: 'Server.AutoSaveMinutes', category: 'Performance', subcategory: 'Saves', displayName: 'Auto-Save Interval (min)', description: 'How often the world saves automatically to disk.', inputType: 'number', defaultValue: '15', placeholder: '15', enumValues: {} },
    { node: 'Server.MOTD', category: 'Server', subcategory: 'Identity', displayName: 'Message of the Day', description: 'Welcome message displayed to players on join.', inputType: 'textarea', defaultValue: 'Welcome to the AMP Command Center Demo Sandbox!', placeholder: 'Welcome!', enumValues: {} },
  ];

  function normalizeEnumSource(src) {
    if (!src) return {};
    if (Array.isArray(src)) {
      const m = {};
      for (const x of src) {
        if (x && typeof x === 'object') {
          const k = x.Value ?? x.value ?? x.Key ?? x.key ?? x.Name ?? x.name;
          const lbl = x.Name ?? x.name ?? x.DisplayName ?? x.Label ?? String(k);
          if (k !== undefined) m[String(k)] = String(lbl);
        } else if (x !== undefined && x !== null) {
          m[String(x)] = String(x);
        }
      }
      return m;
    }
    if (typeof src === 'object') {
      const m = {};
      for (const [k, v] of Object.entries(src)) {
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') m[String(k)] = String(v);
        else if (v && typeof v === 'object' && (v.Name || v.DisplayName || v.Value !== undefined)) m[String(k)] = String(v.DisplayName || v.Name || v.Value);
      }
      return m;
    }
    return {};
  }

  function flattenSettingsSpec(spec) {
    const out = [];
    const seen = new Set();
    const looksLikeSetting = (v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
      return (
        'Node' in v ||
        'SettingNode' in v ||
        'InputType' in v ||
        'FieldName' in v ||
        'ValueType' in v ||
        'SelectionSource' in v ||
        'CurrentValue' in v ||
        ('Key' in v && ('Type' in v || 'Name' in v || 'Default' in v))
      );
    };
    const pushSetting = (k, v, fallbackCat, fallbackSub) => {
      const node = String(
        v.Node ||
        v.SettingNode ||
        v.Key ||
        (v.FieldName ? (fallbackCat && fallbackCat.includes('.') ? fallbackCat + '.' + v.FieldName : 'GenericModule.App.AppSettings.' + v.FieldName) : k)
      );
      if (!node || seen.has(node) || isBlockedSettingNode(node)) return;
      // Skip non-leaf wrapper objects whose key isn't dotted and has no description/type/inputType
      if (!node.includes('.') && !v.InputType && !v.ValueType && !v.Type && !v.Description) return;
      seen.add(node);
      const rawCat = String(v.Category || fallbackCat || node.split('.')[0] || 'General').split(':')[0].trim();
      const rawSub = String(v.Subcategory || fallbackSub || '').split(':')[0].trim();
      const inputRaw = String(v.InputType || v.ValueType || v.Type || 'text').toLowerCase();
      const enumValues = normalizeEnumSource(v.EnumValues || v.SelectionSource || v.ValidValues);
      let inputType = 'text';
      if (inputRaw.includes('bool') || inputRaw === 'checkbox' || inputRaw === 'toggle' || inputRaw === 'switch') inputType = 'checkbox';
      else if (inputRaw.includes('int') || inputRaw.includes('float') || inputRaw.includes('double') || inputRaw.includes('decimal') || inputRaw === 'number') inputType = 'number';
      else if (inputRaw === 'enum' || inputRaw === 'select' || (Object.keys(enumValues).length > 0 && inputRaw !== 'checkbox')) inputType = 'enum';
      else if (inputRaw === 'textarea' || inputRaw === 'multiline' || inputRaw === 'list') inputType = 'textarea';
      else if (inputRaw === 'password' || inputRaw === 'secret') inputType = 'password';
      const defaultVal = v.DefaultValue ?? v.Default ?? v.CurrentValue ?? v.Value ?? '';
      out.push({
        node,
        category: rawCat || 'General',
        subcategory: rawSub,
        displayName: String(v.DisplayName || v.Name || v.FieldName || node.split('.').pop() || k),
        description: String(v.Description || '').trim(),
        inputType,
        defaultValue: defaultVal !== null && defaultVal !== undefined ? (typeof defaultVal === 'object' ? JSON.stringify(defaultVal) : String(defaultVal)) : '',
        placeholder: String(v.Placeholder || ''),
        enumValues,
        readOnly: Boolean(v.ReadOnly || v.IsReadOnly),
      });
    };

    const visit = (obj, fallbackCat, fallbackSub, depth = 0) => {
      if (!obj || typeof obj !== 'object' || depth > 8) return;
      if (Array.isArray(obj)) {
        for (const item of obj) {
          if (looksLikeSetting(item)) pushSetting(String(item.Node || item.Key || item.FieldName || ''), item, fallbackCat, fallbackSub);
          else if (item && typeof item === 'object' && Array.isArray(item.Children || item.Settings)) {
            visit(item.Children || item.Settings, item.Name || fallbackCat, item.Subcategory || fallbackSub, depth + 1);
          } else {
            visit(item, fallbackCat, fallbackSub, depth + 1);
          }
        }
        return;
      }
      if (Array.isArray(obj.Groups)) {
        visit(obj.Groups, fallbackCat, fallbackSub, depth + 1);
        return;
      }
      for (const [k, v] of Object.entries(obj)) {
        if (!v || typeof v !== 'object') continue;
        if (looksLikeSetting(v)) {
          pushSetting(k, v, fallbackCat, fallbackSub);
        } else if (Array.isArray(v)) {
          visit(v, k, fallbackSub, depth + 1);
        } else {
          visit(v, fallbackCat === 'General' ? k : fallbackCat, fallbackCat === 'General' ? '' : k, depth + 1);
        }
      }
    };
    visit(spec, 'General', '', 0);
    return out;
  }

  const ampSettingsMatch = pathname.match(/^\/api\/amp\/settings\/([^/]+)$/);
  if (ampSettingsMatch && method === 'GET') {
    const instId = decodeURIComponent(ampSettingsMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:read')) return errorResponse(403, 'Missing required permission: files:read');

    if (!live) {
      await ensureDemoSettingsTable(db);
      const rows = (await db.prepare('SELECT node, value FROM demo_settings WHERE instance_id = ?').bind(instId).all())?.results || [];
      const valMap = new Map(rows.map((r) => [r.node, r.value]));
      const inst = (await db.prepare('SELECT data FROM demo_instances WHERE id = ?').bind(instId).first());
      let demoName = 'Demo Server';
      try { demoName = JSON.parse(inst?.data || '{}').name || demoName; } catch { /* ignore */ }
      const settings = DEMO_SETTINGS_SCHEMA.map((s) => ({
        ...s,
        value: valMap.has(s.node) ? valMap.get(s.node) : (s.node === 'Server.SessionName' ? demoName : s.defaultValue),
        readOnly: false,
      }));
      return jsonResponse({ source: 'demo', settings, categories: [...new Set(settings.map((s) => s.category))] });
    }

    try {
      const sess = await openAmpInstanceSession(cfg, instId);
      const specRes = await sess.call('Core/GetSettingsSpec', {});
      const specObj = specRes?.result ?? specRes ?? {};
      let settings = flattenSettingsSpec(specObj).map((s) => ({ ...s, isGameConfig: isGameConfigSetting(s) }));
      // Editorial (non-admin) accounts only see game configuration settings
      if (user.role !== 'admin') {
        settings = settings.filter((s) => s.isGameConfig && s.inputType !== 'password');
      }

      const nodes = settings.map((s) => s.node);
      const valueMap = new Map();
      // Batch via Core/GetConfigs in chunks of 40
      for (let i = 0; i < nodes.length; i += 40) {
        const chunk = nodes.slice(i, i + 40);
        try {
          const batchRes = await sess.call('Core/GetConfigs', { nodes: chunk });
          const payload = batchRes?.result ?? batchRes;
          if (Array.isArray(payload)) {
            for (const item of payload) {
              if (item && item.Node) valueMap.set(String(item.Node), item.CurrentValue ?? item.Value ?? '');
              else if (item && item.node) valueMap.set(String(item.node), item.value ?? '');
            }
          } else if (payload && typeof payload === 'object') {
            for (const [k, v] of Object.entries(payload)) {
              if (v && typeof v === 'object' && ('CurrentValue' in v || 'Value' in v)) valueMap.set(k, v.CurrentValue ?? v.Value ?? '');
              else valueMap.set(k, v);
            }
          }
        } catch {
          // Fallback: ignore batch failure for this chunk
        }
      }

      const merged = settings.map((s) => {
        const rawVal = valueMap.has(s.node) ? valueMap.get(s.node) : s.defaultValue;
        const isSecret = s.inputType === 'password' || SENSITIVE_SETTING_RE.test(s.node);
        return {
          ...s,
          inputType: isSecret ? 'password' : s.inputType,
          value: isSecret ? '' : (rawVal !== undefined && rawVal !== null ? String(rawVal) : ''),
          hasValue: Boolean(rawVal),
        };
      });

      let finalSettings = merged;
      try {
        const arkIni = await readArkIniSettings(sess);
        if (arkIni.found && arkIni.items.length) {
          finalSettings = [...arkIni.items, ...merged];
        }
      } catch { /* non-fatal */ }

      return jsonResponse({
        source: 'amp',
        scope: user.role === 'admin' ? 'all' : 'game-only',
        settings: finalSettings,
        categories: [...new Set(finalSettings.map((s) => s.category))],
      });
    } catch (e) {
      return errorResponse(502, 'Could not load AMP settings spec: ' + (e?.message || e));
    }
  }

  if (ampSettingsMatch && method === 'POST') {
    const instId = decodeURIComponent(ampSettingsMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:write')) return errorResponse(403, 'Missing required permission: files:write');
    const body = await readJsonBody(req);
    const changes = Array.isArray(body.changes) ? body.changes : [];
    if (!changes.length) return errorResponse(400, 'No setting changes provided.');

    const safeChanges = changes.filter((c) => {
      const node = String(c?.node || '').trim();
      if (!node || isBlockedSettingNode(node)) return false;
      if (user.role !== 'admin' && SENSITIVE_SETTING_RE.test(node)) return false;
      return true;
    });
    if (!safeChanges.length) return errorResponse(403, 'Requested settings are protected or invalid.');

    const applied = [];
    const failed = [];

    if (!live) {
      await ensureDemoSettingsTable(db);
      const now = new Date().toISOString();
      for (const c of safeChanges) {
        await db.prepare('INSERT INTO demo_settings (instance_id, node, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(instance_id, node) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
          .bind(instId, String(c.node), String(c.value ?? ''), now).run();
        applied.push(String(c.node));
      }
    } else {
      const sess = await openAmpInstanceSession(cfg, instId);
      let allowedGameNodes = null;
      if (user.role !== 'admin') {
        const specRes = await sess.call('Core/GetSettingsSpec', {});
        const specObj = specRes?.result ?? specRes ?? {};
        allowedGameNodes = new Set(
          flattenSettingsSpec(specObj)
            .filter((s) => isGameConfigSetting(s) && s.inputType !== 'password')
            .map((s) => s.node)
        );
      }
      const gusUpdates = {};
      const gameUpdates = {};
      const ampChanges = [];

      for (const c of safeChanges) {
        const node = String(c.node);
        const val = c.value === undefined || c.value === null ? '' : String(c.value);
        if (node.startsWith('ini:')) {
          const spec = ARK_INI_MAP.get(node);
          if (!spec) {
            failed.push({ node, error: 'Unknown or protected INI setting.' });
            continue;
          }
          let formatted;
          if (spec.inputType === 'checkbox') {
            formatted = /^(true|1|yes|on)$/i.test(val) ? 'True' : 'False';
          } else if (spec.scale) {
            const parsed = Number(val);
            if (!Number.isFinite(parsed)) {
              failed.push({ node, error: 'Value must be a valid number.' });
              continue;
            }
            const clamped = Math.min(spec.max ?? parsed, Math.max(spec.min ?? parsed, parsed));
            formatted = formatCleanNumber(clamped / spec.scale, 4);
          } else {
            formatted = val.replace(/[\r\n]+/g, '').trim();
          }
          if (spec.file === 'gus') gusUpdates[spec.key] = formatted;
          else gameUpdates[spec.key] = formatted;
        } else {
          ampChanges.push({ node, value: val });
        }
      }

      if (Object.keys(gusUpdates).length || Object.keys(gameUpdates).length) {
        const dir = await detectArkConfigDir(sess);
        if (!dir) {
          for (const k of Object.keys(gusUpdates)) failed.push({ node: 'ini:gus:' + k, error: 'Could not locate GameUserSettings.ini on instance.' });
          for (const k of Object.keys(gameUpdates)) failed.push({ node: 'ini:game:' + k, error: 'Could not locate Game.ini directory on instance.' });
        } else {
          if (Object.keys(gusUpdates).length) {
            try {
              const r = await sess.call('FileManagerPlugin/GetFileChunk', { Filename: dir + '/GameUserSettings.ini', Position: 0, Length: 512 * 1024 });
              const cur = base64ToUtf8(r?.Base64Data || '');
              const next = updateIniSection(cur, 'ServerSettings', gusUpdates);
              await sess.call('FileManagerPlugin/WriteFileChunk', { Filename: dir + '/GameUserSettings.ini', Data: utf8ToBase64(next), Offset: 0, FinalChunk: true });
              for (const k of Object.keys(gusUpdates)) applied.push('ini:gus:' + k);
            } catch (e) {
              for (const k of Object.keys(gusUpdates)) failed.push({ node: 'ini:gus:' + k, error: String(e?.message || e) });
            }
          }
          if (Object.keys(gameUpdates).length) {
            try {
              let cur = '';
              try {
                const r = await sess.call('FileManagerPlugin/GetFileChunk', { Filename: dir + '/Game.ini', Position: 0, Length: 512 * 1024 });
                cur = base64ToUtf8(r?.Base64Data || '');
              } catch { cur = ''; }
              const next = updateIniSection(cur, '/Script/ShooterGame.ShooterGameMode', gameUpdates);
              await sess.call('FileManagerPlugin/WriteFileChunk', { Filename: dir + '/Game.ini', Data: utf8ToBase64(next), Offset: 0, FinalChunk: true });
              for (const k of Object.keys(gameUpdates)) applied.push('ini:game:' + k);
            } catch (e) {
              for (const k of Object.keys(gameUpdates)) failed.push({ node: 'ini:game:' + k, error: String(e?.message || e) });
            }
          }
        }
      }

      for (const c of ampChanges) {
        if (allowedGameNodes && !allowedGameNodes.has(c.node)) {
          failed.push({ node: c.node, error: 'Editors can only modify game configuration settings.' });
          continue;
        }
        try {
          await sess.call('Core/SetConfig', { node: c.node, value: c.value });
          applied.push(c.node);
        } catch (e) {
          failed.push({ node: c.node, error: String(e?.message || e) });
        }
      }
    }

    await addAudit(db, {
      actor: user.username,
      action: 'server_settings_update',
      target: instId,
      detail: 'Updated ' + applied.length + ' setting(s)' + (failed.length ? ' (' + failed.length + ' failed)' : '') + '.',
      mode: live ? 'live' : 'demo',
    });

    return jsonResponse({ ok: failed.length === 0, applied, failed }, failed.length && !applied.length ? 502 : 200);
  }

  if (pathname === '/api/curseforge/search' && method === 'GET') {
    if (!hasPermission(user, 'files:read')) return errorResponse(403, 'Missing required permission: files:read');
    const gameId = (urlObj.searchParams.get('gameId') || '83374').trim();
    if (!/^\d{2,10}$/.test(gameId)) return errorResponse(400, 'A valid numeric CurseForge gameId is required.');
    const q = (urlObj.searchParams.get('q') || '').trim();
    const sortKey = urlObj.searchParams.get('sort') || 'popularity';
    const sortMap = { featured: 1, popularity: 2, lastupdated: 3, name: 4, downloads: 6 };
    const sortField = sortMap[sortKey] || 2;
    const page = Math.max(1, Math.min(50, Number(urlObj.searchParams.get('page') || 1) || 1));
    const pageSize = 18;
    const apiKey = String(env?.CF_API_KEY || '').trim();
    const cfHeaders = {
      'Accept': 'application/json',
      'User-Agent': 'AMP-Command-Center/1.0 (+https://github.com/MrRaptR/amp-command-center)',
      'x-api-key': apiKey,
    };

    if (!apiKey) {
      return jsonResponse({
        configured: false,
        gameId,
        hits: [],
        totalHits: 0,
        page: 1,
        totalPages: 1,
        notice: 'Live CurseForge browsing needs the optional CF_API_KEY Worker secret (free from console.curseforge.com). You can still paste numeric CurseForge Mod IDs below to save directly to AMP!',
      });
    }

    const directId = parseCurseForgeId(q);
    if (directId) {
      const mRes = await fetch('https://api.curseforge.com/v1/mods/' + encodeURIComponent(directId), { headers: cfHeaders });
      if (!mRes.ok) return errorResponse(mRes.status === 404 ? 404 : 502, 'CurseForge lookup failed (HTTP ' + mRes.status + ').');
      const mJson = await mRes.json();
      const mapped = mapCurseForgeMod(mJson?.data);
      return jsonResponse({ configured: true, gameId, hits: mapped ? [mapped] : [], totalHits: mapped ? 1 : 0, page: 1, totalPages: 1 });
    }

    // Try full /v1/mods/search first; fall back seamlessly to POST /v1/mods/featured if CurseForge returns 403
    const index = (page - 1) * pageSize;
    const cfUrl = 'https://api.curseforge.com/v1/mods/search?gameId=' + encodeURIComponent(gameId) +
      (q ? '&searchFilter=' + encodeURIComponent(q) : '') +
      '&sortField=' + sortField + '&sortOrder=desc&index=' + index + '&pageSize=' + pageSize;
    try {
      const sRes = await fetch(cfUrl, { headers: cfHeaders });
      if (sRes.ok) {
        const sJson = await sRes.json();
        const hits = (sJson?.data || []).map(mapCurseForgeMod).filter(Boolean);
        const totalHits = Number(sJson?.pagination?.totalCount || hits.length);
        return jsonResponse({ configured: true, gameId, hits, totalHits, page, totalPages: Math.max(1, Math.ceil(totalHits / pageSize)) });
      }
      if (sRes.status !== 403) {
        const errTxt = (await sRes.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 180);
        return errorResponse(502, 'CurseForge API search failed (HTTP ' + sRes.status + '): ' + errTxt);
      }
    } catch { /* fall through to featured */ }

    const fRes = await fetch('https://api.curseforge.com/v1/mods/featured', {
      method: 'POST',
      headers: { ...cfHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameId: Number(gameId), excludedModIds: [], gameVersionTypeId: null }),
    });
    if (!fRes.ok) return errorResponse(502, 'CurseForge API request failed (HTTP ' + fRes.status + '). Check CF_API_KEY secret.');
    const fJson = await fRes.json();
    const seen = new Set();
    let pool = [];
    const buckets = [
      ...(sortKey === 'lastupdated' ? (fJson?.data?.recentlyUpdated || []) : []),
      ...(sortKey === 'featured' ? (fJson?.data?.featured || []) : []),
      ...(fJson?.data?.popular || []),
      ...(fJson?.data?.featured || []),
      ...(fJson?.data?.recentlyUpdated || []),
    ];
    for (const rawItem of buckets) {
      const m = mapCurseForgeMod(rawItem);
      if (m && !seen.has(m.id)) { seen.add(m.id); pool.push(m); }
    }
    if (q) {
      const ql = q.toLowerCase();
      pool = pool.filter((m) =>
        m.title.toLowerCase().includes(ql) ||
        m.summary.toLowerCase().includes(ql) ||
        m.author.toLowerCase().includes(ql) ||
        m.id.includes(ql)
      );
    }
    if (sortKey === 'downloads') pool.sort((a, b) => b.downloads - a.downloads);
    else if (sortKey === 'name') pool.sort((a, b) => a.title.localeCompare(b.title));
    else if (sortKey === 'lastupdated') pool.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));

    const totalHits = pool.length;
    const totalPages = Math.max(1, Math.ceil(totalHits / pageSize));
    const slice = pool.slice(index, index + pageSize);
    return jsonResponse({
      configured: true,
      gameId,
      hits: slice,
      totalHits,
      page,
      totalPages,
      fallback: 'featured',
      notice: q
        ? 'Showing matching mods from CurseForge Featured / Popular / Recently Updated (paste an exact numeric Mod ID or URL to look up any mod directly).'
        : 'Showing CurseForge Featured, Popular & Recently Updated ARK: Survival Ascended mods (paste any numeric Mod ID or URL to look up any mod directly).',
    });
  }

  const cfModsMatch = pathname.match(/^\/api\/curseforge\/([^/]+)\/mods$/);
  if (cfModsMatch && method === 'GET') {
    const instId = decodeURIComponent(cfModsMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:read')) return errorResponse(403, 'Missing required permission: files:read');

    let modsIds = [];
    let passiveIds = [];
    let supported = false;
    let source = 'demo';
    const apiKey = env?.CF_API_KEY || '';

    if (live) {
      source = 'amp';
      try {
        const sess = await openAmpInstanceSession(cfg, instId);
        const ampState = await readAmpCurseForgeState(sess);
        supported = ampState.supported;
        modsIds = parseCurseForgeIdArray(ampState.modslist);
        passiveIds = parseCurseForgeIdArray(ampState.passivemodslist);
      } catch (e) {
        return errorResponse(502, 'Could not read AMP AppSettings: ' + (e?.message || e));
      }
    } else {
      await ensureCurseForgeDemoTable(db);
      const row = await db.prepare('SELECT mods_ids, passive_ids FROM curseforge_mods WHERE instance_id = ?').bind(instId).first();
      modsIds = parseCurseForgeIdArray(row?.mods_ids || '[]');
      passiveIds = parseCurseForgeIdArray(row?.passive_ids || '[]');
      supported = true;
    }

    const allIds = [...new Set([...modsIds, ...passiveIds])];
    const metaMap = await fetchCurseForgeModsById(allIds, apiKey);
    const items = allIds.map((id) => metaMap.get(id) || {
      id,
      gameId: '83374',
      title: 'CurseForge Mod ' + id,
      summary: '',
      thumbnailUrl: '',
      downloads: 0,
      updatedAt: null,
      author: '',
      categories: [],
      url: 'https://www.curseforge.com/ark-survival-ascended/mods',
    });

    return jsonResponse({ source, supported, configured: Boolean(apiKey), gameId: '83374', modsIds, passiveIds, items });
  }

  if (cfModsMatch && method === 'POST') {
    const instId = decodeURIComponent(cfModsMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:write')) return errorResponse(403, 'Missing required permission: files:write');
    const body = await readJsonBody(req);
    const action = String(body.action || 'set');

    let curActive = [];
    let curPassive = [];
    let sess = null;
    let ampState = null;

    if (live) {
      sess = await openAmpInstanceSession(cfg, instId);
      ampState = await readAmpCurseForgeState(sess);
      if (!ampState.supported) {
        return errorResponse(400, 'This AMP instance does not expose ARK SA CurseForge mod settings (modslist / passivemodslist).');
      }
      curActive = parseCurseForgeIdArray(ampState.modslist);
      curPassive = parseCurseForgeIdArray(ampState.passivemodslist);
    } else {
      await ensureCurseForgeDemoTable(db);
      const row = await db.prepare('SELECT mods_ids, passive_ids FROM curseforge_mods WHERE instance_id = ?').bind(instId).first();
      curActive = parseCurseForgeIdArray(row?.mods_ids || '[]');
      curPassive = parseCurseForgeIdArray(row?.passive_ids || '[]');
    }

    let nextActive = [...curActive];
    let nextPassive = [...curPassive];

    if (action === 'set') {
      if (body.modsIds !== undefined) nextActive = parseCurseForgeIdArray(body.modsIds);
      if (body.passiveIds !== undefined) nextPassive = parseCurseForgeIdArray(body.passiveIds);
    } else {
      const incoming = parseCurseForgeIdArray(body.modIds ?? body.modId ?? '');
      if (!incoming.length) return errorResponse(400, 'Provide a valid numeric CurseForge Mod ID or CurseForge URL.');
      if (action === 'add_active') {
        const seen = new Set(nextActive);
        for (const id of incoming) if (!seen.has(id)) { seen.add(id); nextActive.push(id); }
      } else if (action === 'remove_active') {
        const drop = new Set(incoming);
        nextActive = nextActive.filter((id) => !drop.has(id));
      } else if (action === 'add_passive') {
        const seen = new Set(nextPassive);
        for (const id of incoming) if (!seen.has(id)) { seen.add(id); nextPassive.push(id); }
      } else if (action === 'remove_passive') {
        const drop = new Set(incoming);
        nextPassive = nextPassive.filter((id) => !drop.has(id));
      } else {
        return errorResponse(400, 'Unsupported action.');
      }
    }

    if (live) {
      await writeAmpCurseForgeState(sess, ampState, nextActive, nextPassive);
    } else {
      await db.prepare('INSERT INTO curseforge_mods (instance_id, mods_ids, passive_ids, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(instance_id) DO UPDATE SET mods_ids = excluded.mods_ids, passive_ids = excluded.passive_ids, updated_at = excluded.updated_at')
        .bind(instId, JSON.stringify(nextActive), JSON.stringify(nextPassive), new Date().toISOString()).run();
    }

    await addAudit(db, {
      actor: user.username,
      action: 'curseforge_mods_update',
      target: instId,
      detail: 'Updated CurseForge lists (active: ' + nextActive.length + ', passive: ' + nextPassive.length + ').',
      mode: live ? 'live' : 'demo',
    });

    return jsonResponse({ ok: true, modsIds: nextActive, passiveIds: nextPassive });
  }

  if (pathname === '/api/workshop/search' && method === 'GET') {
    if (!hasPermission(user, 'files:read')) return errorResponse(403, 'Missing required permission: files:read');
    const appId = (urlObj.searchParams.get('appId') || '').trim();
    if (!/^\d{2,10}$/.test(appId)) return errorResponse(400, 'A valid numeric Steam AppID is required.');
    const q = (urlObj.searchParams.get('q') || '').trim();
    const sortMap = { trend: 'trend', toprated: 'toprated', mostrecent: 'mostrecent', lastupdated: 'lastupdated' };
    const sort = sortMap[urlObj.searchParams.get('sort') || 'trend'] || 'trend';
    const page = Math.max(1, Math.min(50, Number(urlObj.searchParams.get('page') || 1) || 1));

    // Direct Workshop ID / URL shortcut!
    const directId = parseWorkshopId(q);
    if (directId) {
      const details = await fetchSteamPublishedDetails([directId]);
      const item = details.get(directId);
      return jsonResponse({
        hits: item ? [item] : [],
        totalHits: item ? 1 : 0,
        page: 1,
        totalPages: 1,
        appId,
      });
    }

    const wsUrl = 'https://steamcommunity.com/workshop/browse/?appid=' + encodeURIComponent(appId) +
      '&searchtext=' + encodeURIComponent(q) +
      '&browsesort=' + sort +
      '&section=readytouseitems' +
      '&actualsort=' + sort +
      '&p=' + page +
      '&days=-1';

    const sRes = await fetch(wsUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    if (!sRes.ok) return errorResponse(502, 'Steam Workshop search failed (HTTP ' + sRes.status + ').');
    const html = await sRes.text();
    const parsed = extractSteamWorkshopJson(html);
    if (!parsed || !Array.isArray(parsed.results)) {
      return jsonResponse({ hits: [], totalHits: 0, page, totalPages: 1, appId, warning: 'Steam Workshop returned an unexpected format (len=' + html.length + ').' });
    }
    const hits = parsed.results.map((item) => ({
      id: String(item.publishedfileid),
      appId: String(item.consumer_appid || appId),
      title: item.title || ('Workshop Item ' + item.publishedfileid),
      description: String(item.short_description || '').replace(/\s+/g, ' ').trim().slice(0, 260),
      previewUrl: item.preview_url || '',
      subscriptions: Number(item.subscriptions || 0),
      favorites: Number(item.favorited || 0),
      fileSize: Number(item.file_size || 0),
      updatedAt: item.time_updated ? new Date(Number(item.time_updated) * 1000).toISOString() : null,
      tags: (item.tags || []).map((t) => t.display_name || t.tag).filter(Boolean).slice(0, 4),
      creator: String(item.creator || ''),
      workshopUrl: 'https://steamcommunity.com/sharedfiles/filedetails/?id=' + encodeURIComponent(String(item.publishedfileid)),
    }));
    return jsonResponse({
      hits,
      totalHits: Number(parsed.total_count || hits.length),
      page: Number(parsed.current_page || page),
      totalPages: Number(parsed.total_pages || 1),
      appId,
    });
  }

  if (pathname === '/api/workshop/lookup' && method === 'GET') {
    if (!hasPermission(user, 'files:read')) return errorResponse(403, 'Missing required permission: files:read');
    const id = parseWorkshopId(urlObj.searchParams.get('id') || '');
    if (!id) return errorResponse(400, 'Enter a valid Steam Workshop ID or URL.');
    const details = await fetchSteamPublishedDetails([id]);
    const item = details.get(id) || null;
    if (!item) return errorResponse(404, 'Workshop item ' + id + ' was not found on Steam.');
    return jsonResponse({ item });
  }

  const wsModsMatch = pathname.match(/^\/api\/workshop\/([^/]+)\/mods$/);
  if (wsModsMatch && method === 'GET') {
    const instId = decodeURIComponent(wsModsMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:read')) return errorResponse(403, 'Missing required permission: files:read');

    let appId = '';
    let supported = false;
    let workshopIds = [];
    let downloadedIds = [];
    let pakFiles = [];
    let source = 'demo';

    if (live) {
      source = 'amp';
      try {
        const sess = await openAmpInstanceSession(cfg, instId);
        // Check WorkshopItemIDs
        try {
          const idRes = await sess.call('Core/GetConfig', { node: 'steamcmdplugin.SteamWorkshop.WorkshopItemIDs' });
          workshopIds = parseWorkshopIdArray(idRes?.value ?? idRes?.result ?? idRes);
          supported = true;
        } catch { /* instance may not use steamcmdplugin */ }

        // Detect Steam AppID from AMP metadata
        for (const node of ['GenericModule.Meta.DisplayImageSource', 'AMP.DisplayImageSource', 'Core.AMP.DisplayImageSource']) {
          try {
            const cfgRes = await sess.call('Core/GetConfig', { node });
            const val = String(cfgRes?.value ?? cfgRes?.result ?? '');
            const m = val.match(/steam:(\d+)/i);
            if (m) { appId = m[1]; break; }
          } catch { /* ignore */ }
        }
        // Fallback: inspect D1 live_cache or ADS instance summary name/module
        if (!appId) {
          try {
            const cached = await db.prepare('SELECT payload FROM live_cache WHERE id = 1').first();
            const list = cached?.payload ? JSON.parse(cached.payload) : [];
            const found = Array.isArray(list) ? list.find((i) => i.id === instId) : null;
            if (found) appId = detectSteamAppIdFromText((found.name || '') + ' ' + (found.module || ''));
          } catch { /* ignore */ }
        }
        if (!appId) {
          try {
            const adsRes = await fetchAdsInstancesWithRetry(cfg, 1);
            const allInst = (adsRes?.targets || []).flatMap((t) => t.AvailableInstances || []);
            const found = allInst.find((i) => String(i.InstanceID) === instId);
            if (found) appId = detectSteamAppIdFromText((found.FriendlyName || found.InstanceName || '') + ' ' + (found.ModuleDisplayName || found.Module || ''));
          } catch { /* ignore */ }
        }
        if (appId) supported = true;

        // Check Conan Exiles downloaded mods directory & .pak files if present
        try {
          const modsDir = await sess.call('FileManagerPlugin/GetDirectoryListing', { Dir: 'ConanSandbox/Mods' });
          const entries = Array.isArray(modsDir) ? modsDir : (Array.isArray(modsDir?.result) ? modsDir.result : []);
          const subDirs = entries.filter((e) => e.IsDirectory && /^\d{4,14}$/.test(String(e.Filename || ''))).map((e) => String(e.Filename));
          downloadedIds = subDirs;
          for (const dId of subDirs.slice(0, 30)) {
            try {
              const inner = await sess.call('FileManagerPlugin/GetDirectoryListing', { Dir: 'ConanSandbox/Mods/' + dId });
              const innerEntries = Array.isArray(inner) ? inner : (Array.isArray(inner?.result) ? inner.result : []);
              for (const f of innerEntries) {
                if (!f.IsDirectory && /\.pak$/i.test(String(f.Filename || ''))) {
                  pakFiles.push({ modId: dId, filename: String(f.Filename), path: dId + '/' + String(f.Filename) });
                }
              }
            } catch { /* ignore */ }
          }
        } catch { /* not Conan Exiles or folder missing */ }
      } catch (err) {
        return errorResponse(502, 'Could not read Steam Workshop settings from AMP: ' + err.message);
      }
    } else {
      await ensureWorkshopDemoTable(db);
      const row = await db.prepare('SELECT mod_ids FROM workshop_mods WHERE instance_id = ?').bind(instId).first();
      workshopIds = parseWorkshopIdArray(row?.mod_ids || '[]');
      supported = true;
      appId = '440900';
    }

    const detailsMap = await fetchSteamPublishedDetails(workshopIds);
    const items = workshopIds.map((id) => {
      const d = detailsMap.get(id);
      const paks = pakFiles.filter((p) => p.modId === id).map((p) => p.path);
      return {
        id,
        title: d?.title || ('Workshop ID ' + id),
        description: d?.description || '',
        previewUrl: d?.previewUrl || '',
        subscriptions: d?.subscriptions || 0,
        favorites: d?.favorites || 0,
        fileSize: d?.fileSize || 0,
        updatedAt: d?.updatedAt || null,
        tags: d?.tags || [],
        workshopUrl: 'https://steamcommunity.com/sharedfiles/filedetails/?id=' + encodeURIComponent(id),
        downloaded: downloadedIds.includes(id),
        pakPaths: paks,
      };
    });

    return jsonResponse({
      appId,
      usesCurseForge: appId === '2399830',
      supported,
      workshopIds,
      items,
      downloadedIds,
      pakFiles,
      source,
    });
  }

  if (wsModsMatch && method === 'POST') {
    const instId = decodeURIComponent(wsModsMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'files:write')) return errorResponse(403, 'Missing required permission: files:write');
    const body = await readJsonBody(req);
    const action = body.action === 'remove' ? 'remove' : (body.action === 'set' ? 'set' : 'add');

    let incoming = [];
    if (Array.isArray(body.modIds)) {
      incoming = parseWorkshopIdArray(body.modIds);
    } else if (body.modId) {
      incoming = parseWorkshopIdArray(String(body.modId));
    }
    if (action !== 'set' && incoming.length === 0) {
      return errorResponse(400, 'Provide a valid numeric Steam Workshop ID or Workshop URL.');
    }

    let currentIds = [];
    let sess = null;
    if (live) {
      sess = await openAmpInstanceSession(cfg, instId);
      const idRes = await sess.call('Core/GetConfig', { node: 'steamcmdplugin.SteamWorkshop.WorkshopItemIDs' });
      currentIds = parseWorkshopIdArray(idRes?.value ?? idRes?.result ?? idRes);
    } else {
      await ensureWorkshopDemoTable(db);
      const row = await db.prepare('SELECT mod_ids FROM workshop_mods WHERE instance_id = ?').bind(instId).first();
      currentIds = parseWorkshopIdArray(row?.mod_ids || '[]');
    }

    let nextIds;
    if (action === 'set') {
      nextIds = incoming;
    } else if (action === 'remove') {
      const drop = new Set(incoming);
      nextIds = currentIds.filter((id) => !drop.has(id));
    } else {
      const seen = new Set(currentIds);
      nextIds = [...currentIds];
      for (const id of incoming) {
        if (!seen.has(id)) {
          seen.add(id);
          nextIds.push(id);
        }
      }
    }

    if (live) {
      await sess.call('Core/SetConfig', {
        node: 'steamcmdplugin.SteamWorkshop.WorkshopItemIDs',
        value: JSON.stringify(nextIds),
      });
    } else {
      await db.prepare('INSERT INTO workshop_mods (instance_id, mod_ids, updated_at) VALUES (?, ?, ?) ON CONFLICT(instance_id) DO UPDATE SET mod_ids = excluded.mod_ids, updated_at = excluded.updated_at')
        .bind(instId, JSON.stringify(nextIds), new Date().toISOString()).run();
    }

    await addAudit(db, {
      actor: user.username,
      action: 'workshop_mod_' + action,
      target: instId,
      detail: action.toUpperCase() + ' Steam Workshop IDs: ' + (incoming.join(', ') || '(cleared)'),
      mode: live ? 'live' : 'demo',
    });
    return jsonResponse({ ok: true, workshopIds: nextIds });
  }

  const wsUpdateMatch = pathname.match(/^\/api\/workshop\/([^/]+)\/update$/);
  if (wsUpdateMatch && method === 'POST') {
    const instId = decodeURIComponent(wsUpdateMatch[1]);
    if (!canAccessInstance(user, instId)) return errorResponse(403, 'You do not have access to this instance.');
    if (!hasPermission(user, 'instances:power')) return errorResponse(403, 'Missing required permission: instances:power');
    if (live) {
      await ampCallInstance(cfg, instId, 'Core/UpdateApplication', {});
    }
    await addAudit(db, {
      actor: user.username,
      action: 'workshop_update',
      target: instId,
      detail: 'Triggered AMP UpdateApplication to download Steam Workshop items.',
      mode: live ? 'live' : 'demo',
    });
    return jsonResponse({ ok: true });
  }


  // --- Role Upgrade & Instance Creation Request Queue ---
  async function ensureRequestsTable(db) {
    await db.prepare(`CREATE TABLE IF NOT EXISTS portal_requests (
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
    )`).run();
  }
  function mapRequestRow(r) {
    let payload = {};
    try { payload = JSON.parse(r.payload || '{}'); } catch { payload = {}; }
    return {
      id: r.id,
      type: r.type,
      requesterId: r.requester_id,
      requesterUsername: r.requester_username,
      requesterName: r.requester_name,
      status: r.status,
      payload,
      adminNote: r.admin_note || '',
      reviewedBy: r.reviewed_by || '',
      createdAt: r.created_at,
      reviewedAt: r.reviewed_at || '',
    };
  }

  if (pathname === '/api/requests' && method === 'GET') {
    await ensureRequestsTable(db);
    let rows;
    if (user.role === 'admin') {
      const res = await db.prepare("SELECT * FROM portal_requests ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC LIMIT 150").all();
      rows = res.results || [];
    } else {
      const res = await db.prepare('SELECT * FROM portal_requests WHERE requester_id = ? ORDER BY created_at DESC LIMIT 50').bind(user.id).all();
      rows = res.results || [];
    }
    const items = rows.map(mapRequestRow);
    const pendingCount = items.filter((i) => i.status === 'pending').length;
    return jsonResponse({ requests: items, pendingCount });
  }

  if (pathname === '/api/requests/editor-upgrade' && method === 'POST') {
    if (user.role !== 'viewer') {
      return errorResponse(400, 'Only viewer accounts can request an upgrade to editorial access.');
    }
    await ensureRequestsTable(db);
    const existing = await db.prepare("SELECT id FROM portal_requests WHERE requester_id = ? AND type = 'editor_upgrade' AND status = 'pending'").bind(user.id).first();
    if (existing) {
      return errorResponse(409, 'You already have a pending editor upgrade request awaiting admin review.');
    }
    const body = await readJsonBody(req);
    const reason = String(body.reason || '').trim().slice(0, 500);
    const requestedNote = reason || 'Requesting editorial access to help manage servers and config files.';
    const id = 'req_' + randomHex(6);
    const nowIso = new Date().toISOString();
    const payload = { reason: requestedNote };
    await db.prepare('INSERT INTO portal_requests (id, type, requester_id, requester_username, requester_name, status, payload, admin_note, reviewed_by, created_at, reviewed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, 'editor_upgrade', user.id, user.username, user.displayName || user.username, 'pending', JSON.stringify(payload), '', '', nowIso, '').run();
    await addAudit(db, {
      actor: user.username,
      action: 'request_editor_upgrade',
      target: id,
      detail: 'Viewer requested upgrade to Editor: ' + requestedNote.slice(0, 120),
      mode: live ? 'live' : 'demo',
    });
    return jsonResponse({ request: mapRequestRow({ id, type: 'editor_upgrade', requester_id: user.id, requester_username: user.username, requester_name: user.displayName || user.username, status: 'pending', payload: JSON.stringify(payload), admin_note: '', reviewed_by: '', created_at: nowIso, reviewed_at: '' }) }, 201);
  }

  if (pathname === '/api/requests/create-instance' && method === 'POST') {
    if (user.role !== 'editor') {
      return errorResponse(403, user.role === 'admin' ? 'Admins can create instances directly.' : 'Only editorial accounts can queue new instance requests.');
    }
    await ensureRequestsTable(db);
    const body = await readJsonBody(req);
    const appId = String(body.appId || '').trim().slice(0, 80);
    const gameName = String(body.gameName || '').trim().slice(0, 80);
    const friendlyName = String(body.friendlyName || '').trim().slice(0, 64);
    const targetId = String(body.targetId || '').trim().slice(0, 80);
    const subdomain = String(body.subdomain || '').toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '').slice(0, 24);
    const postCreate = Number(body.postCreate ?? 3);
    const startOnBoot = body.startOnBoot !== false;
    const reason = String(body.reason || '').trim().slice(0, 500);
    if (!appId || !friendlyName) {
      return errorResponse(400, 'Select a game and provide a friendly instance name.');
    }
    const id = 'req_' + randomHex(6);
    const nowIso = new Date().toISOString();
    const payload = { appId, gameName: gameName || friendlyName, friendlyName, targetId, subdomain, postCreate, startOnBoot, reason };
    await db.prepare('INSERT INTO portal_requests (id, type, requester_id, requester_username, requester_name, status, payload, admin_note, reviewed_by, created_at, reviewed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, 'create_instance', user.id, user.username, user.displayName || user.username, 'pending', JSON.stringify(payload), '', '', nowIso, '').run();
    await addAudit(db, {
      actor: user.username,
      action: 'request_create_instance',
      target: id,
      detail: 'Editor requested new instance: ' + friendlyName + ' (' + (gameName || appId) + (subdomain ? ', ' + subdomain + '.domain.com' : '') + ').',
      mode: live ? 'live' : 'demo',
    });
    return jsonResponse({ request: mapRequestRow({ id, type: 'create_instance', requester_id: user.id, requester_username: user.username, requester_name: user.displayName || user.username, status: 'pending', payload: JSON.stringify(payload), admin_note: '', reviewed_by: '', created_at: nowIso, reviewed_at: '' }) }, 201);
  }

  const reqReviewMatch = pathname.match(/^\/api\/requests\/([^/]+)\/review$/);
  if (reqReviewMatch && method === 'POST') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    await ensureRequestsTable(db);
    const reqId = decodeURIComponent(reqReviewMatch[1]);
    const row = await db.prepare('SELECT * FROM portal_requests WHERE id = ?').bind(reqId).first();
    if (!row) return errorResponse(404, 'Request not found.');
    if (row.status !== 'pending') return errorResponse(409, 'This request has already been reviewed (' + row.status + ').');

    const body = await readJsonBody(req);
    const decision = body.decision === 'approve' ? 'approved' : (body.decision === 'deny' ? 'denied' : '');
    if (!decision) return errorResponse(400, 'Decision must be approve or deny.');
    let adminNote = String(body.adminNote || '').trim().slice(0, 400);
    const nowIso = new Date().toISOString();
    let payload = {};
    try { payload = JSON.parse(row.payload || '{}'); } catch { payload = {}; }
    let createdDomain = '';

    if (decision === 'approved' && row.type === 'editor_upgrade') {
      const targetUser = await db.prepare('SELECT * FROM users WHERE id = ?').bind(row.requester_id).first();
      if (!targetUser) return errorResponse(404, 'Requester account no longer exists.');
      const nextPerms = Array.isArray(body.permissions)
        ? body.permissions.filter((p) => ALL_PERMISSIONS.includes(p))
        : ROLE_DEFAULTS.editor;
      const nextAllowed = Array.isArray(body.allowedInstances)
        ? [...new Set(body.allowedInstances.map((s) => String(s).trim()).filter(Boolean))]
        : ['*'];
      await db.prepare('UPDATE users SET role = ?, permissions = ?, allowed_instances = ? WHERE id = ?')
        .bind('editor', JSON.stringify(nextPerms), JSON.stringify(nextAllowed), targetUser.id).run();
      await addAudit(db, {
        actor: user.username,
        action: 'request_approve_editor',
        target: targetUser.username,
        detail: 'Approved editor upgrade request ' + reqId + '.',
        mode: live ? 'live' : 'demo',
      });
    } else if (decision === 'approved' && row.type === 'create_instance') {
      const friendlyName = String(payload.friendlyName || 'New Game Server').trim().slice(0, 64);
      const appId = String(payload.appId || '').trim();
      const subdomain = String(payload.subdomain || '').toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '').slice(0, 24);
      if (live) {
        const { ads, rawTargets } = await fetchAdsInstancesWithRetry(cfg, 3);
        const rawArr = Array.isArray(rawTargets) ? rawTargets : (Array.isArray(rawTargets?.result) ? rawTargets.result : []);
        const primaryTarget = rawArr[0];
        const targetId = payload.targetId || primaryTarget?.Id || primaryTarget?.ID || (primaryTarget?.AvailableInstances || []).find((i) => i.Module === 'ADS')?.InstanceID;
        if (!targetId) return errorResponse(400, 'Could not find target ADS instance ID.');
        const createRes = await ampPost(ads.cleanUrl + '/API/ADSModule/CreateInstanceFromSpec', {
          SESSIONID: ads.sessionId,
          SpecId: appId,
          TargetADSInstance: targetId,
          FriendlyName: friendlyName,
          PostCreate: Number(payload.postCreate ?? 3),
          StartOnBoot: payload.startOnBoot !== false,
          TargetDatastore: 0,
          Group: '',
        });
        try { await db.prepare('DELETE FROM live_cache WHERE id = 1').run(); } catch { /* ignore */ }
        const createdInstId = String(createRes?.RemoteInstanceId || createRes?.InstanceID || createRes?.Result?.InstanceID || '').trim();
        createdDomain = await ensuredomainDomainRecord(db, env, createdInstId, friendlyName, /minecraft/i.test(friendlyName) ? 25565 : 0, subdomain);
        if (createdInstId && row.requester_id) {
          try {
            const reqUser = await db.prepare('SELECT id, username, allowed_instances FROM users WHERE id = ?').bind(row.requester_id).first();
            if (reqUser) {
              let allowed = [];
              try { allowed = JSON.parse(reqUser.allowed_instances || '[]'); } catch { allowed = []; }
              if (!Array.isArray(allowed)) allowed = [];
              if (!allowed.includes('*') && !allowed.includes(createdInstId)) {
                allowed.push(createdInstId);
                await db.prepare('UPDATE users SET allowed_instances = ? WHERE id = ?').bind(JSON.stringify(allowed), reqUser.id).run();
                adminNote = (adminNote ? adminNote + ' — ' : '') + 'Assigned to ' + reqUser.username;
              }
            }
          } catch { /* non-fatal */ }
        }
        if (createdDomain) {
          adminNote = (adminNote ? adminNote + ' — ' : '') + 'Created: ' + createdDomain;
        }
      } else {
        createdDomain = (subdomain || slugifySubdomain(friendlyName)) + '.domain.com';
        adminNote = (adminNote ? adminNote + ' — ' : '') + 'Approved in demo mode (' + createdDomain + ')';
      }
      await addAudit(db, {
        actor: user.username,
        action: 'request_approve_instance',
        target: friendlyName,
        detail: 'Approved instance request ' + reqId + ' from ' + row.requester_username + (createdDomain ? ' (' + createdDomain + ')' : '') + '.',
        mode: live ? 'live' : 'demo',
      });
    } else {
      await addAudit(db, {
        actor: user.username,
        action: 'request_deny',
        target: reqId,
        detail: 'Denied ' + row.type + ' request from ' + row.requester_username + (adminNote ? ': ' + adminNote : '.'),
        mode: live ? 'live' : 'demo',
      });
    }

    await db.prepare('UPDATE portal_requests SET status = ?, admin_note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?')
      .bind(decision, adminNote, user.username, nowIso, reqId).run();
    return jsonResponse({
      ok: true,
      status: decision,
      joinDomain: createdDomain,
      request: mapRequestRow({ ...row, status: decision, admin_note: adminNote, reviewed_by: user.username, reviewed_at: nowIso }),
    });
  }

    if (pathname === '/api/analytics/overview' && method === 'GET') {
    if (!hasPermission(user, 'analytics:view')) return errorResponse(403, 'Missing required permission: analytics:view');
    const range = urlObj.searchParams.get('range') || '1h';
    const visible = await listAllInstances();
    const statusCounts = { running: 0, sleeping: 0, starting: 0, stopping: 0, stopped: 0, updating: 0 };
    let totalPlayers = 0, totalPlayersMax = 0, totalMemUsedMb = 0, totalMemMaxMb = 0, totalDiskUsedGb = 0, totalDiskMaxGb = 0, cpuSum = 0, activeCount = 0;
    const instances = visible.map((inst) => {
      statusCounts[inst.status] = (statusCounts[inst.status] || 0) + 1;
      totalPlayers += inst.playersOnline; totalPlayersMax += inst.playersMax;
      totalMemUsedMb += inst.memoryUsedMb; totalMemMaxMb += inst.memoryTotalMb;
      totalDiskUsedGb += inst.diskUsedGb; totalDiskMaxGb += inst.diskTotalGb;
      if (inst.status === 'running' || inst.status === 'starting') { cpuSum += inst.cpuPercent; activeCount += 1; }
      const series = synthesizeSeries(inst, range);
      const { console: _c, ...safeInst } = inst;
      return { ...safeInst, canEdit: canAccessInstance(user, inst.id), cpuSparkline: series.slice(-24).map((p) => p.cpu), memSparkline: series.slice(-24).map((p) => p.memGb) };
    });
    return jsonResponse({
      mode: live ? 'live' : 'demo', range, generatedAt: new Date().toISOString(),
      summary: { totalInstances: instances.length, activeInstances: activeCount, statusCounts, totalPlayers, totalPlayersMax, avgCpu: activeCount > 0 ? +(cpuSum / activeCount).toFixed(1) : 0, totalMemUsedGb: +(totalMemUsedMb / 1024).toFixed(1), totalMemMaxGb: +(totalMemMaxMb / 1024).toFixed(1), totalDiskUsedGb: +totalDiskUsedGb.toFixed(1), totalDiskMaxGb: +totalDiskMaxGb.toFixed(1), fleetHealth: instances.length ? Math.round((activeCount / instances.length) * 100) : 100 },
      instances,
    });
  }
  const analyticsInstMatch = pathname.match(/^\/api\/analytics\/instance\/([^/]+)$/);
  if (analyticsInstMatch && method === 'GET') {
    const instId = decodeURIComponent(analyticsInstMatch[1]);
    if (!hasPermission(user, 'analytics:view')) return errorResponse(403, 'Missing required permission: analytics:view');
    const range = urlObj.searchParams.get('range') || '1h';
    const inst = (await listAllInstances()).find((i) => i.id === instId);
    if (!inst) return errorResponse(404, 'Instance not found.');
    const { console: _c, ...safeInst } = inst;
    return jsonResponse({ mode: live ? 'live' : 'demo', range, canEdit: canAccessInstance(user, inst.id), instance: { ...safeInst, canEdit: canAccessInstance(user, inst.id) }, series: synthesizeSeries(inst, range) });
  }
  if (pathname === '/api/users' && method === 'GET') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    const rows = await db.prepare('SELECT * FROM users ORDER BY created_at ASC').all();
    return jsonResponse({ users: (rows.results || []).map(mapUserRow), allPermissions: ALL_PERMISSIONS });
  }
  if (pathname === '/api/users' && method === 'POST') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    const body = await readJsonBody(req);
    const uname = String(body.username || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(uname)) return errorResponse(400, 'Username must be 3-32 characters.');
    if (!body.password || String(body.password).length < 6) return errorResponse(400, 'Password must be at least 6 characters.');
    if (await db.prepare('SELECT id FROM users WHERE lower(username) = ?').bind(uname).first()) return errorResponse(400, 'Username already exists.');
    const role = ['admin', 'editor', 'viewer'].includes(body.role) ? body.role : 'editor';
    const perms = role === 'admin' ? ALL_PERMISSIONS : (Array.isArray(body.permissions) ? body.permissions.filter((p) => ALL_PERMISSIONS.includes(p)) : ROLE_DEFAULTS[role]);
    const allowed = role === 'admin' ? ['*'] : (Array.isArray(body.allowedInstances) ? [...new Set(body.allowedInstances.map((s) => String(s).trim()).filter(Boolean))] : []);
    const id = 'usr_' + randomHex(6);
    await db.prepare('INSERT INTO users (id, username, display_name, email, role, password_hash, active, allowed_instances, permissions, must_change_password, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)').bind(id, uname, String(body.displayName || uname).trim().slice(0, 64), String(body.email || '').trim().slice(0, 120), role, await hashPassword(body.password), body.active !== false ? 1 : 0, JSON.stringify(allowed), JSON.stringify(perms), new Date().toISOString()).run();
    await addAudit(db, { actor: user.username, action: 'user_create', target: uname, detail: 'Created ' + role + ' account.', mode: live ? 'live' : 'demo' });
    return jsonResponse({ user: mapUserRow(await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first()) }, 201);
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
      const admCount = await db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND active = 1").first();
      if ((admCount?.cnt || 0) <= 1) return errorResponse(400, 'Cannot demote or disable the last active admin account.');
    }
    const nextAllowed = nextRole === 'admin' ? ['*'] : (Array.isArray(body.allowedInstances) ? body.allowedInstances : JSON.parse(target.allowed_instances));
    const nextPerms = nextRole === 'admin' ? ALL_PERMISSIONS : (Array.isArray(body.permissions) ? body.permissions.filter((p) => ALL_PERMISSIONS.includes(p)) : JSON.parse(target.permissions));
    const nextHash = body.password ? await hashPassword(body.password) : target.password_hash;
    await db.prepare('UPDATE users SET display_name = ?, email = ?, role = ?, active = ?, allowed_instances = ?, permissions = ?, password_hash = ? WHERE id = ?').bind(body.displayName ?? target.display_name, body.email ?? target.email, nextRole, nextActive, JSON.stringify(nextAllowed), JSON.stringify(nextPerms), nextHash, targetId).run();
    if (!nextActive) await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId).run();
    return jsonResponse({ user: mapUserRow(await db.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first()) });
  }
  if (userMatch && method === 'DELETE') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    const targetId = decodeURIComponent(userMatch[1]);
    if (targetId === user.id) return errorResponse(400, 'You cannot delete your own active account.');
    const target = await db.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first();
    if (!target) return errorResponse(404, 'Account not found.');
    await db.batch([db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId), db.prepare('DELETE FROM users WHERE id = ?').bind(targetId)]);
    await addAudit(db, { actor: user.username, action: 'user_delete', target: target.username, detail: 'Deleted account.', mode: live ? 'live' : 'demo' });
    return jsonResponse({ ok: true });
  }
  if (pathname === '/api/audit' && method === 'GET') {
    if (user.role !== 'admin') return errorResponse(403, 'Administrator access required.');
    const limit = Math.min(Math.max(1, Number(urlObj.searchParams.get('limit') || 80)), MAX_AUDIT_ENTRIES);
    return jsonResponse({ entries: (await db.prepare('SELECT * FROM audit_log ORDER BY timestamp DESC LIMIT ?').bind(limit).all()).results || [] });
  }
  return errorResponse(404, 'API endpoint not found.');
}
export default {
  async fetch(request, env, ctx) {
    const urlObj = new URL(request.url);
    if (urlObj.pathname.startsWith('/api/')) {
      try { return await handleApi(request, env, urlObj, ctx); }
      catch (err) {
        const msg = err?.message || 'Internal server error.';
        console.error(JSON.stringify({ level: 'error', path: urlObj.pathname, method: request.method, error: msg }));
        const status = /not found/i.test(msg) ? 404 : /already exists|invalid|required|cannot|must be|exceeds/i.test(msg) ? 400 : 500;
        return errorResponse(status, msg);
      }
    }
    const assetRes = await env.ASSETS.fetch(request);
    const headers = new Headers(assetRes.headers);
    for (const [k, v] of Object.entries(securityHeaders())) headers.set(k, v);
    return new Response(assetRes.body, { status: assetRes.status, headers });
  },
};