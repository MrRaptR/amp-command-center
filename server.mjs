import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  store,
  verifyPassword,
  hasPermission,
  canAccessInstance,
  ALL_PERMISSIONS,
} from './src/store.mjs';
import { ampClient, sanitizeRelPath } from './src/ampClient.mjs';
import { demoProvider } from './src/demoProvider.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 4170);
const HOST = process.env.HOST || '127.0.0.1';
const COOKIE_NAME = 'amp_cc_session';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; connect-src 'self'"
  );
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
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

function setSessionCookie(res, token, maxAgeSec = 86400) {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}`
  );
}

function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`
  );
}

async function readJsonBody(req, maxBytes = 3 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request payload too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON request body.'));
      }
    });
    req.on('error', reject);
  });
}

function isLiveMode() {
  const cfg = store.getAmpConfigInternal();
  return cfg.mode === 'live' && Boolean(cfg.baseUrl) && Boolean(cfg.username);
}

async function listAllInstances() {
  if (isLiveMode()) {
    return ampClient.getInstances(store.getAmpConfigInternal());
  }
  return demoProvider.getInstances();
}

function filterSeriesByRange(series, range) {
  const counts = {
    '1h': 60,
    '6h': 90,
    '24h': 140,
    '7d': 180,
  };
  const limit = counts[range] || 60;
  const slice = series.slice(-limit);
  // Label scaling for longer synthetic views when series has fixed minute ticks
  if (range === '1h' || slice.length <= 2) return slice;
  const spanMsMap = {
    '6h': 6 * 3600 * 1000,
    '24h': 24 * 3600 * 1000,
    '7d': 7 * 24 * 3600 * 1000,
  };
  const totalSpan = spanMsMap[range] || 3600 * 1000;
  const now = Date.now();
  return slice.map((pt, idx) => ({
    ...pt,
    ts: Math.round(now - totalSpan * ((slice.length - 1 - idx) / (slice.length - 1))),
  }));
}

function requireAuth(req, res) {
  const cookies = parseCookies(req);
  const user = store.getSessionUser(cookies[COOKIE_NAME]);
  if (!user) {
    sendError(res, 401, 'Authentication required.');
    return null;
  }
  return user;
}

function requireAdmin(req, res) {
  const user = requireAuth(req, res);
  if (!user) return null;
  if (user.role !== 'admin') {
    sendError(res, 403, 'Administrator access required.');
    return null;
  }
  return user;
}

function requireInstanceAccess(res, user, instanceId, permission) {
  if (!canAccessInstance(user, instanceId)) {
    sendError(res, 403, 'You do not have access to this instance.');
    return false;
  }
  if (permission && !hasPermission(user, permission)) {
    sendError(res, 403, `Missing required permission: ${permission}`);
    return false;
  }
  return true;
}

async function handleApi(req, res, urlObj) {
  const method = req.method || 'GET';
  const pathname = urlObj.pathname;

  // --- Auth ---
  if (pathname === '/api/auth/me' && method === 'GET') {
    const cookies = parseCookies(req);
    const user = store.getSessionUser(cookies[COOKIE_NAME]);
    const cfg = store.getAmpConfigPublic();
    return sendJson(res, 200, {
      user,
      mode: isLiveMode() ? 'live' : 'demo',
      ampStatus: cfg.lastStatus,
      allPermissions: ALL_PERMISSIONS,
    });
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    const body = await readJsonBody(req);
    const userRecord = store.findUserByUsername(body.username);
    if (!userRecord || !userRecord.active || !verifyPassword(body.password || '', userRecord.passwordHash)) {
      return sendError(res, 401, 'Invalid username or password.');
    }
    const { token } = store.createSession(userRecord.id);
    setSessionCookie(res, token);
    store.addAudit({
      actor: userRecord.username,
      action: 'login',
      target: 'Session',
      detail: `Signed in (${userRecord.role}).`,
    });
    return sendJson(res, 200, {
      user: store.sanitizeUser(userRecord),
      mode: isLiveMode() ? 'live' : 'demo',
    });
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    const cookies = parseCookies(req);
    const user = store.getSessionUser(cookies[COOKIE_NAME]);
    store.revokeSession(cookies[COOKIE_NAME]);
    clearSessionCookie(res);
    if (user) {
      store.addAudit({
        actor: user.username,
        action: 'logout',
        target: 'Session',
        detail: 'Signed out.',
      });
    }
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/auth/password' && method === 'POST') {
    const user = requireAuth(req, res);
    if (!user) return;
    const body = await readJsonBody(req);
    const record = store.findUserById(user.id);
    if (!verifyPassword(body.currentPassword || '', record.passwordHash)) {
      return sendError(res, 400, 'Current password is incorrect.');
    }
    if (!body.newPassword || String(body.newPassword).length < 6) {
      return sendError(res, 400, 'New password must be at least 6 characters.');
    }
    const updated = store.updateUser(user.id, { password: body.newPassword });
    store.addAudit({
      actor: user.username,
      action: 'password_change',
      target: user.username,
      detail: 'Changed account password.',
    });
    return sendJson(res, 200, { ok: true, user: updated });
  }

  // --- AMP Webserver Connection Settings ---
  if (pathname === '/api/amp/config' && method === 'GET') {
    const user = requireAuth(req, res);
    if (!user) return;
    const cfg = store.getAmpConfigPublic();
    if (user.role === 'admin') {
      return sendJson(res, 200, cfg);
    }
    return sendJson(res, 200, {
      mode: isLiveMode() ? 'live' : 'demo',
      lastStatus: cfg.lastStatus,
      lastTestedAt: cfg.lastTestedAt,
    });
  }

  if (pathname === '/api/amp/config' && method === 'PUT') {
    const user = requireAdmin(req, res);
    if (!user) return;
    const body = await readJsonBody(req);
    const next = store.updateAmpConfig({
      mode: body.mode,
      baseUrl: body.baseUrl,
      username: body.username,
      password: body.password,
      clearPassword: body.clearPassword,
      rememberMe: body.rememberMe,
      allowInsecureTls: body.allowInsecureTls,
    });
    ampClient.invalidate();
    store.addAudit({
      actor: user.username,
      action: 'amp_config',
      target: next.baseUrl || 'Demo Sandbox',
      detail: `Updated AMP mode to ${next.mode.toUpperCase()}.`,
    });
    return sendJson(res, 200, next);
  }

  if (pathname === '/api/amp/test' && method === 'POST') {
    const user = requireAdmin(req, res);
    if (!user) return;
    const body = await readJsonBody(req);
    const existing = store.getAmpConfigInternal();
    const testCfg = {
      baseUrl: body.baseUrl ?? existing.baseUrl,
      username: body.username ?? existing.username,
      password: body.password ? body.password : existing.password,
      allowInsecureTls: body.allowInsecureTls ?? existing.allowInsecureTls,
    };
    try {
      const result = await ampClient.testConnection(testCfg, body.twoFactorToken || '');
      store.updateAmpConfig({
        lastTestedAt: new Date().toISOString(),
        lastStatus: 'connected',
      });
      return sendJson(res, 200, result);
    } catch (err) {
      store.updateAmpConfig({
        lastTestedAt: new Date().toISOString(),
        lastStatus: 'error',
      });
      return sendError(res, 502, err.message || 'Failed to reach AMP webserver.');
    }
  }

  // --- Instances ---
  if (pathname === '/api/instances' && method === 'GET') {
    const user = requireAuth(req, res);
    if (!user) return;
    const all = await listAllInstances();
    const visible = all.filter((inst) => canAccessInstance(user, inst.id));
    return sendJson(res, 200, {
      mode: isLiveMode() ? 'live' : 'demo',
      instances: visible,
    });
  }

  const powerMatch = pathname.match(/^\/api\/instances\/([^/]+)\/power$/);
  if (powerMatch && method === 'POST') {
    const user = requireAuth(req, res);
    if (!user) return;
    const instId = decodeURIComponent(powerMatch[1]);
    if (!requireInstanceAccess(res, user, instId, 'instances:power')) return;
    const body = await readJsonBody(req);
    const action = String(body.action || '').toLowerCase();
    if (!['start', 'stop', 'restart'].includes(action)) {
      return sendError(res, 400, 'Invalid power action.');
    }
    if (isLiveMode()) {
      const all = await listAllInstances();
      const target = all.find((i) => i.id === instId);
      if (!target) return sendError(res, 404, 'Instance not found.');
      await ampClient.powerAction(store.getAmpConfigInternal(), target.instanceName, action);
    } else {
      demoProvider.powerAction(instId, action, user.username);
    }
    store.addAudit({
      actor: user.username,
      action: `instance_${action}`,
      target: instId,
      detail: `Executed ${action} power command.`,
    });
    return sendJson(res, 200, { ok: true, action });
  }

  const consoleMatch = pathname.match(/^\/api\/instances\/([^/]+)\/console$/);
  if (consoleMatch && method === 'GET') {
    const user = requireAuth(req, res);
    if (!user) return;
    const instId = decodeURIComponent(consoleMatch[1]);
    if (!requireInstanceAccess(res, user, instId, 'instances:view')) return;
    const entries = isLiveMode()
      ? await ampClient.getConsole(store.getAmpConfigInternal(), instId)
      : demoProvider.getConsole(instId);
    return sendJson(res, 200, { entries });
  }

  if (consoleMatch && method === 'POST') {
    const user = requireAuth(req, res);
    if (!user) return;
    const instId = decodeURIComponent(consoleMatch[1]);
    if (!requireInstanceAccess(res, user, instId, 'instances:console')) return;
    const body = await readJsonBody(req);
    const message = String(body.message || '').trim();
    if (!message) return sendError(res, 400, 'Console command is required.');
    if (isLiveMode()) {
      await ampClient.sendConsole(store.getAmpConfigInternal(), instId, message);
    } else {
      demoProvider.sendConsole(instId, message, user.username);
    }
    store.addAudit({
      actor: user.username,
      action: 'console_cmd',
      target: instId,
      detail: message.slice(0, 120),
    });
    return sendJson(res, 200, { ok: true });
  }

  // --- File Manager ---
  const fileListMatch = pathname.match(/^\/api\/files\/([^/]+)\/list$/);
  if (fileListMatch && method === 'GET') {
    const user = requireAuth(req, res);
    if (!user) return;
    const instId = decodeURIComponent(fileListMatch[1]);
    if (!requireInstanceAccess(res, user, instId, 'files:read')) return;
    const dir = sanitizeRelPath(urlObj.searchParams.get('dir') || '');
    const entries = isLiveMode()
      ? await ampClient.listDirectory(store.getAmpConfigInternal(), instId, dir)
      : demoProvider.listDirectory(instId, dir);
    return sendJson(res, 200, { dir, entries });
  }

  const fileReadMatch = pathname.match(/^\/api\/files\/([^/]+)\/read$/);
  if (fileReadMatch && method === 'GET') {
    const user = requireAuth(req, res);
    if (!user) return;
    const instId = decodeURIComponent(fileReadMatch[1]);
    if (!requireInstanceAccess(res, user, instId, 'files:read')) return;
    const filePath = sanitizeRelPath(urlObj.searchParams.get('path') || '');
    const data = isLiveMode()
      ? await ampClient.readFile(store.getAmpConfigInternal(), instId, filePath)
      : demoProvider.readFile(instId, filePath);
    return sendJson(res, 200, data);
  }

  const fileWriteMatch = pathname.match(/^\/api\/files\/([^/]+)\/write$/);
  if (fileWriteMatch && method === 'POST') {
    const user = requireAuth(req, res);
    if (!user) return;
    const instId = decodeURIComponent(fileWriteMatch[1]);
    if (!requireInstanceAccess(res, user, instId, 'files:write')) return;
    const body = await readJsonBody(req);
    const filePath = sanitizeRelPath(body.path || '');
    const result = isLiveMode()
      ? await ampClient.writeFile(store.getAmpConfigInternal(), instId, filePath, body.content)
      : demoProvider.writeFile(instId, filePath, body.content, user.username);
    store.addAudit({
      actor: user.username,
      action: 'file_save',
      target: `${instId}:${filePath}`,
      detail: `Saved file (${result.size} bytes).`,
    });
    return sendJson(res, 200, result);
  }

  const fileMkdirMatch = pathname.match(/^\/api\/files\/([^/]+)\/mkdir$/);
  if (fileMkdirMatch && method === 'POST') {
    const user = requireAuth(req, res);
    if (!user) return;
    const instId = decodeURIComponent(fileMkdirMatch[1]);
    if (!requireInstanceAccess(res, user, instId, 'files:write')) return;
    const body = await readJsonBody(req);
    const dirPath = sanitizeRelPath(body.path || '');
    const result = isLiveMode()
      ? await ampClient.createDirectory(store.getAmpConfigInternal(), instId, dirPath)
      : demoProvider.createDirectory(instId, dirPath);
    store.addAudit({
      actor: user.username,
      action: 'file_mkdir',
      target: `${instId}:${dirPath}`,
      detail: 'Created directory.',
    });
    return sendJson(res, 200, result);
  }

  const fileRenameMatch = pathname.match(/^\/api\/files\/([^/]+)\/rename$/);
  if (fileRenameMatch && method === 'POST') {
    const user = requireAuth(req, res);
    if (!user) return;
    const instId = decodeURIComponent(fileRenameMatch[1]);
    if (!requireInstanceAccess(res, user, instId, 'files:write')) return;
    const body = await readJsonBody(req);
    const result = isLiveMode()
      ? await ampClient.renameEntry(store.getAmpConfigInternal(), instId, body.oldPath, body.newName)
      : demoProvider.renameEntry(instId, body.oldPath, body.newName);
    store.addAudit({
      actor: user.username,
      action: 'file_rename',
      target: `${instId}:${body.oldPath}`,
      detail: `Renamed to ${body.newName}.`,
    });
    return sendJson(res, 200, result);
  }

  const fileDeleteMatch = pathname.match(/^\/api\/files\/([^/]+)\/delete$/);
  if (fileDeleteMatch && method === 'POST') {
    const user = requireAuth(req, res);
    if (!user) return;
    const instId = decodeURIComponent(fileDeleteMatch[1]);
    if (!requireInstanceAccess(res, user, instId, 'files:delete')) return;
    const body = await readJsonBody(req);
    const targetPath = sanitizeRelPath(body.path || '');
    const result = isLiveMode()
      ? await ampClient.deleteEntry(store.getAmpConfigInternal(), instId, targetPath)
      : demoProvider.deleteEntry(instId, targetPath);
    store.addAudit({
      actor: user.username,
      action: 'file_delete',
      target: `${instId}:${targetPath}`,
      detail: 'Deleted file or folder.',
    });
    return sendJson(res, 200, result);
  }

  // --- Analytics ---
  if (pathname === '/api/analytics/overview' && method === 'GET') {
    const user = requireAuth(req, res);
    if (!user) return;
    if (!hasPermission(user, 'analytics:view')) {
      return sendError(res, 403, 'Missing required permission: analytics:view');
    }
    const range = urlObj.searchParams.get('range') || '1h';
    const all = await listAllInstances();
    const visible = all.filter((inst) => canAccessInstance(user, inst.id));

    const statusCounts = { running: 0, starting: 0, stopping: 0, stopped: 0, updating: 0 };
    let totalPlayers = 0;
    let totalPlayersMax = 0;
    let totalMemUsedMb = 0;
    let totalMemMaxMb = 0;
    let totalDiskUsedGb = 0;
    let totalDiskMaxGb = 0;
    let cpuSum = 0;
    let runningCount = 0;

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
        runningCount += 1;
      }
      const rawHistory = isLiveMode()
        ? ampClient.getInstanceHistory(inst.id)
        : demoProvider.getHistory(inst.id);
      const spark = rawHistory.slice(-24).map((p) => p.cpu);
      const memSpark = rawHistory.slice(-24).map((p) => p.memGb);
      return {
        ...inst,
        cpuSparkline: spark,
        memSparkline: memSpark,
      };
    });

    const avgCpu = runningCount > 0 ? +(cpuSum / runningCount).toFixed(1) : 0;
    const fleetHealth = instances.length
      ? Math.round((runningCount / instances.length) * 100)
      : 100;

    return sendJson(res, 200, {
      mode: isLiveMode() ? 'live' : 'demo',
      range,
      generatedAt: new Date().toISOString(),
      summary: {
        totalInstances: instances.length,
        activeInstances: runningCount,
        statusCounts,
        totalPlayers,
        totalPlayersMax,
        avgCpu,
        totalMemUsedGb: +(totalMemUsedMb / 1024).toFixed(1),
        totalMemMaxGb: +(totalMemMaxMb / 1024).toFixed(1),
        totalDiskUsedGb: +totalDiskUsedGb.toFixed(1),
        totalDiskMaxGb: +totalDiskMaxGb.toFixed(1),
        fleetHealth,
      },
      instances,
    });
  }

  const analyticsInstMatch = pathname.match(/^\/api\/analytics\/instance\/([^/]+)$/);
  if (analyticsInstMatch && method === 'GET') {
    const user = requireAuth(req, res);
    if (!user) return;
    const instId = decodeURIComponent(analyticsInstMatch[1]);
    if (!requireInstanceAccess(res, user, instId, 'analytics:view')) return;
    const range = urlObj.searchParams.get('range') || '1h';
    const all = await listAllInstances();
    const inst = all.find((i) => i.id === instId);
    if (!inst) return sendError(res, 404, 'Instance not found.');
    const rawHistory = isLiveMode()
      ? ampClient.getInstanceHistory(instId)
      : demoProvider.getHistory(instId);
    const series = filterSeriesByRange(rawHistory, range);
    return sendJson(res, 200, {
      mode: isLiveMode() ? 'live' : 'demo',
      range,
      instance: inst,
      series,
    });
  }

  // --- Accounts & Audit (Admin Only) ---
  if (pathname === '/api/users' && method === 'GET') {
    const user = requireAdmin(req, res);
    if (!user) return;
    return sendJson(res, 200, {
      users: store.getUsers(),
      allPermissions: ALL_PERMISSIONS,
    });
  }

  if (pathname === '/api/users' && method === 'POST') {
    const user = requireAdmin(req, res);
    if (!user) return;
    const body = await readJsonBody(req);
    const created = store.createUser(body);
    store.addAudit({
      actor: user.username,
      action: 'user_create',
      target: created.username,
      detail: `Created ${created.role} account (${created.allowedInstances.length} scope entries).`,
    });
    return sendJson(res, 201, { user: created });
  }

  const userMatch = pathname.match(/^\/api\/users\/([^/]+)$/);
  if (userMatch && method === 'PUT') {
    const user = requireAdmin(req, res);
    if (!user) return;
    const targetId = decodeURIComponent(userMatch[1]);
    const body = await readJsonBody(req);
    const updated = store.updateUser(targetId, body);
    store.addAudit({
      actor: user.username,
      action: 'user_update',
      target: updated.username,
      detail: `Updated ${updated.role} permissions/status.`,
    });
    return sendJson(res, 200, { user: updated });
  }

  if (userMatch && method === 'DELETE') {
    const user = requireAdmin(req, res);
    if (!user) return;
    const targetId = decodeURIComponent(userMatch[1]);
    const target = store.findUserById(targetId);
    store.deleteUser(targetId, user.id);
    store.addAudit({
      actor: user.username,
      action: 'user_delete',
      target: target?.username || targetId,
      detail: 'Deleted account.',
    });
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/audit' && method === 'GET') {
    const user = requireAdmin(req, res);
    if (!user) return;
    const limit = Number(urlObj.searchParams.get('limit') || 80);
    return sendJson(res, 200, { entries: store.getAuditLog(limit) });
  }

  return sendError(res, 404, 'API endpoint not found.');
}

function serveStatic(res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  try {
    rel = decodeURIComponent(rel);
  } catch {
    res.writeHead(400);
    return res.end('Bad Request');
  }
  const safePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!safePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  let target = safePath;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    // SPA fallback for client routes
    if (!path.extname(rel)) {
      target = path.join(PUBLIC_DIR, 'index.html');
    } else {
      res.writeHead(404);
      return res.end('Not Found');
    }
  }
  const ext = path.extname(target).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=300',
  });
  fs.createReadStream(target).pipe(res);
}

const server = http.createServer(async (req, res) => {
  setSecurityHeaders(res);
  const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (urlObj.pathname.startsWith('/api/')) {
    try {
      await handleApi(req, res, urlObj);
    } catch (err) {
      const msg = err?.message || 'Internal server error.';
      const status = /not found/i.test(msg)
        ? 404
        : /already exists|invalid|required|cannot|must be|exceeds/i.test(msg)
          ? 400
          : 500;
      sendError(res, status, msg);
    }
    return;
  }

  serveStatic(res, urlObj.pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`AMP Command Center running at http://${HOST}:${PORT}`);
});
