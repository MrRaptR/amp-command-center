import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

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

function postJson(endpointUrl, payload, { timeoutMs = 10000, allowInsecureTls = false } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(endpointUrl);
    const body = JSON.stringify(payload || {});
    const isHttps = target.protocol === 'https:';
    const transport = isHttps ? https : http;

    const req = transport.request(
      {
        hostname: target.hostname,
        port: target.port || (isHttps ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'User-Agent': 'AMP-Command-Center/1.0',
          ...(payload?.SESSIONID ? { Authorization: `Bearer ${payload.SESSIONID}` } : {}),
        },
        timeout: timeoutMs,
        rejectUnauthorized: isHttps ? !allowInsecureTls : undefined,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode >= 400) {
            return reject(new Error(`AMP API HTTP ${res.statusCode}: ${raw.slice(0, 180)}`));
          }
          try {
            const data = raw ? JSON.parse(raw) : {};
            if (data && data.Error) {
              return reject(new Error(data.Error.Message || data.Title || 'AMP API returned an error.'));
            }
            if (data && data.Title && data.Message && data.StackTrace !== undefined) {
              return reject(new Error(`${data.Title}: ${data.Message}`));
            }
            resolve(data);
          } catch (err) {
            reject(new Error(`Invalid JSON from AMP API: ${err.message}`));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('AMP server request timed out.'));
    });
    req.on('error', (err) => reject(err));
    req.write(body);
    req.end();
  });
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

function shortHostnameForInstance(label) {
  const raw = String(label || '').trim();
  for (const [re, short] of SHORT_DOMAIN_MAP) {
    if (re.test(raw)) return `${short}.domain.com`;
  }
  const cleaned = raw
    .toLowerCase()
    .replace(/\b(dedicated|server|edition|enhanced|mod|official|linux|windows|hosted|survival)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  let slug = 'play';
  if (words.length === 1) slug = words[0].slice(0, 10);
  else if (words.length > 1) {
    slug = words[0].length >= 3 && words[0].length <= 8
      ? words[0]
      : words.map((w) => w[0]).join('').slice(0, 6);
  }
  slug = slug.replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '') || 'play';
  if (['amp', 'portal', 'hub', 'www', 'mail', 'api'].includes(slug)) slug = `${slug}-srv`;
  return `${slug}.domain.com`;
}

function resolvePublicJoin(inst, cfg) {
  const host = shortHostnameForInstance(`${inst.ModuleDisplayName || ''} ${inst.FriendlyName || ''}`);
  const eps = Array.isArray(inst.ApplicationEndpoints) ? inst.ApplicationEndpoints : [];
  let gamePort = 0;
  for (const ep of eps) {
    if (/sftp/i.test(ep.DisplayName || '')) continue;
    const m = String(ep.Endpoint || ep.Uri || '').match(/:(\d+)\b/);
    if (m && Number(m[1]) > 0 && Number(m[1]) !== Number(inst.Port)) {
      gamePort = Number(m[1]);
      break;
    }
  }
  if (!gamePort && /minecraft/i.test(inst.ModuleDisplayName || '')) gamePort = 25565;
  const joinAddress = gamePort === 25565 && host === 'mc.domain.com'
    ? 'mc.domain.com'
    : gamePort > 0
      ? `${host}:${gamePort}`
      : host;
  return { joinAddress, gamePort };
}

function safeBytes(val) {
  const num = Number(val);
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

function parseAmpUptime(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.floor(raw));
  const str = String(raw || '').trim();
  if (!str) return 0;
  // Formats: "d:hh:mm:ss", "d.hh:mm:ss", "hh:mm:ss", "mm:ss"
  const norm = str.replace(/\./g, ':');
  const parts = norm.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 4) return parts[0] * 86400 + parts[1] * 3600 + parts[2] * 60 + parts[3];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}

/**
 * Lightweight, dependency-free CubeCoders AMP API Client.
 * Supports ADS login, instance discovery, power controls, console messaging,
 * per-instance proxied calls (via ManageInstance), and FileManagerPlugin operations.
 */
export class AmpClient {
  constructor() {
    this.adsSession = null;
    this.adsConfigKey = '';
    this.instanceSessions = new Map(); // instanceId -> { url, sessionId, expiresAt }
    this.history = new Map(); // instanceId -> telemetry snapshots[]
  }

  invalidate() {
    this.adsSession = null;
    this.adsConfigKey = '';
    this.instanceSessions.clear();
  }

  getConfigKey(cfg) {
    return `${cfg.baseUrl}|${cfg.username}|${Boolean(cfg.allowInsecureTls)}`;
  }

  async login(baseUrl, username, password, { token = '', rememberMe = true, allowInsecureTls = false } = {}) {
    const cleanUrl = normalizeBaseUrl(baseUrl);
    const res = await postJson(
      `${cleanUrl}/API/Core/Login`,
      { username, password, token, rememberMe },
      { allowInsecureTls, timeoutMs: 10000 }
    );
    if (!res?.success || !res?.sessionID) {
      throw new Error(res?.resultReason || 'AMP login failed. Check username, password, or 2FA token.');
    }
    return res;
  }

  async testConnection(cfg, twoFactorToken = '') {
    const cleanUrl = normalizeBaseUrl(cfg.baseUrl);
    const loginRes = await this.login(cleanUrl, cfg.username, cfg.password, {
      token: twoFactorToken,
      rememberMe: true,
      allowInsecureTls: cfg.allowInsecureTls,
    });
    const instRes = await postJson(
      `${cleanUrl}/API/ADSModule/GetInstances`,
      { SESSIONID: loginRes.sessionID },
      { allowInsecureTls: cfg.allowInsecureTls, timeoutMs: 10000 }
    );
    const targets = Array.isArray(instRes) ? instRes : [];
    const totalInstances = targets.reduce(
      (sum, t) => sum + (Array.isArray(t.AvailableInstances) ? t.AvailableInstances.length : 0),
      0
    );
    this.adsConfigKey = this.getConfigKey(cfg);
    this.adsSession = {
      baseUrl: cleanUrl,
      sessionId: loginRes.sessionID,
      expiresAt: Date.now() + 20 * 60 * 1000,
    };
    return {
      ok: true,
      version: loginRes.userInfo?.Version || 'AMP ADS',
      targets: targets.length,
      instances: totalInstances,
    };
  }

  async ensureAdsSession(cfg) {
    const key = this.getConfigKey(cfg);
    if (this.adsSession && this.adsConfigKey === key && this.adsSession.expiresAt > Date.now()) {
      return this.adsSession;
    }
    const cleanUrl = normalizeBaseUrl(cfg.baseUrl);
    const loginRes = await this.login(cleanUrl, cfg.username, cfg.password, {
      rememberMe: cfg.rememberMe,
      allowInsecureTls: cfg.allowInsecureTls,
    });
    this.adsConfigKey = key;
    this.adsSession = {
      baseUrl: cleanUrl,
      sessionId: loginRes.sessionID,
      expiresAt: Date.now() + 20 * 60 * 1000,
    };
    return this.adsSession;
  }

  async callAds(cfg, endpoint, body = {}) {
    const session = await this.ensureAdsSession(cfg);
    try {
      return await postJson(
        `${session.baseUrl}/API/${endpoint}`,
        { ...body, SESSIONID: session.sessionId },
        { allowInsecureTls: cfg.allowInsecureTls }
      );
    } catch (err) {
      // Retry once if session expired
      if (/401|403|Session|Unauthorized/i.test(err.message)) {
        this.adsSession = null;
        const fresh = await this.ensureAdsSession(cfg);
        return postJson(
          `${fresh.baseUrl}/API/${endpoint}`,
          { ...body, SESSIONID: fresh.sessionId },
          { allowInsecureTls: cfg.allowInsecureTls }
        );
      }
      throw err;
    }
  }

  async callInstance(cfg, instanceId, endpoint, body = {}) {
    const cached = this.instanceSessions.get(instanceId);
    if (cached && cached.expiresAt > Date.now()) {
      try {
        return await postJson(
          `${cached.url}/API/${endpoint}`,
          { ...body, SESSIONID: cached.sessionId },
          { allowInsecureTls: cfg.allowInsecureTls }
        );
      } catch {
        this.instanceSessions.delete(instanceId);
      }
    }

    const ads = await this.ensureAdsSession(cfg);
    const instanceUrl = `${ads.baseUrl}/API/ADSModule/Servers/${encodeURIComponent(instanceId)}`;
    const loginRes = await postJson(
      `${instanceUrl}/API/Core/Login`,
      { username: cfg.username, password: cfg.password, token: '', rememberMe: true },
      { allowInsecureTls: cfg.allowInsecureTls }
    );
    if (!loginRes?.success || !loginRes?.sessionID) {
      throw new Error('Could not authenticate to target AMP instance.');
    }
    this.instanceSessions.set(instanceId, {
      url: instanceUrl,
      sessionId: loginRes.sessionID,
      expiresAt: Date.now() + 15 * 60 * 1000,
    });
    return postJson(
      `${instanceUrl}/API/${endpoint}`,
      { ...body, SESSIONID: loginRes.sessionId },
      { allowInsecureTls: cfg.allowInsecureTls }
    );
  }

  async getInstances(cfg) {
    const rawTargets = await this.callAds(cfg, 'ADSModule/GetInstances', {});
    const targets = Array.isArray(rawTargets)
      ? rawTargets
      : Array.isArray(rawTargets?.result)
        ? rawTargets.result
        : Array.isArray(rawTargets?.AvailableInstances)
          ? [{ FriendlyName: 'Local Instances', AvailableInstances: rawTargets.AvailableInstances }]
          : Array.isArray(rawTargets?.result?.AvailableInstances)
            ? [{ FriendlyName: 'Local Instances', AvailableInstances: rawTargets.result.AvailableInstances }]
            : [];
    const list = [];
    const now = Date.now();
    for (const target of targets) {
      const targetName = target.FriendlyName || target.TargetName || 'ADS Target';
      const childInstances = (Array.isArray(target.AvailableInstances) ? target.AvailableInstances : []).filter(
        (inst) => inst.Module !== 'ADS'
      );
      const statusMap = new Map();
      await Promise.all(
        childInstances.map(async (inst) => {
          if (!inst.Running) return;
          try {
            const st = await this.callInstance(cfg, inst.InstanceID, 'Core/GetStatus', {});
            if (st) statusMap.set(inst.InstanceID, st);
          } catch {
            /* graceful fallback if instance controller is busy */
          }
        })
      );
      for (const inst of childInstances) {
        const id = inst.InstanceID || inst.InstanceName;
        const liveStatus = statusMap.get(id);
        const metrics = liveStatus?.Metrics || inst.Metrics || {};
        const cpu = Number(metrics['CPU Usage']?.Percent ?? 0);
        const memRaw = Number(metrics['Memory Usage']?.RawValue ?? 0);
        const memMax = Number(metrics['Memory Usage']?.MaxValue ?? 0) || 4096;
        const usersRaw = Number(metrics['Active Users']?.RawValue ?? 0);
        const usersMax = Number(metrics['Active Users']?.MaxValue ?? 0);
        const state = mapAppState(liveStatus?.State ?? inst.AppState, inst.Running);
        const diskMb = safeBytes(inst.DiskUsageMB ?? metrics['Disk Usage']?.RawValue ?? 0);
        const diskMaxMb = safeBytes(metrics['Disk Usage']?.MaxValue ?? 0);
        const diskUsedGb = diskMb > 0 ? +(diskMb / 1024).toFixed(diskMb < 1024 ? 2 : 1) : 0;
        const diskTotalGb = diskMaxMb > 0 ? Math.max(1, +(diskMaxMb / 1024).toFixed(1)) : 0;
        const uptimeSeconds = inst.Running
          ? parseAmpUptime(liveStatus?.Uptime ?? inst.Uptime ?? inst.UptimeSeconds)
          : 0;

        const { joinAddress, gamePort } = resolvePublicJoin(inst, cfg);

        const normalized = {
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
          cpuPercent: Math.round(cpu * 10) / 10,
          memoryUsedMb: Math.round(memRaw),
          memoryTotalMb: Math.round(memMax),
          memoryPercent: memMax > 0 ? Math.min(100, Math.round((memRaw / memMax) * 1000) / 10) : 0,
          diskUsedGb,
          diskTotalGb,
          playersOnline: usersRaw,
          playersMax: usersMax,
          tps: Number(metrics['TPS']?.RawValue ?? (state === 'running' ? 20 : 0)),
          netInKbps: Number(metrics['Network In']?.RawValue ?? 0),
          netOutKbps: Number(metrics['Network Out']?.RawValue ?? 0),
          uptimeSeconds,
          version: typeof inst.ReleaseStream === 'string' ? inst.ReleaseStream : (inst.AMPVersion?.DisplayString || 'Live'),
          lastRestart: inst.LastRestart || null,
        };

        this.recordMetric(normalized);
        list.push(normalized);
      }
    }
    return list;
  }

  recordMetric(inst) {
    const arr = this.history.get(inst.id) || [];
    const point = {
      ts: Date.now(),
      cpu: inst.cpuPercent,
      memGb: Math.round((inst.memoryUsedMb / 1024) * 100) / 100,
      players: inst.playersOnline,
      netIn: inst.netInKbps,
      netOut: inst.netOutKbps,
      status: inst.status,
    };
    arr.push(point);
    if (arr.length > 240) arr.shift();
    this.history.set(inst.id, arr);
  }

  getInstanceHistory(id) {
    return this.history.get(id) || [];
  }

  async powerAction(cfg, instanceName, action) {
    const map = {
      start: 'ADSModule/StartInstance',
      stop: 'ADSModule/StopInstance',
      restart: 'ADSModule/RestartInstance',
    };
    const ep = map[action];
    if (!ep) throw new Error(`Unsupported power action: ${action}`);
    return this.callAds(cfg, ep, { InstanceName: instanceName });
  }

  async getConsole(cfg, instanceId) {
    const res = await this.callInstance(cfg, instanceId, 'Core/GetUpdates', {});
    const entries = Array.isArray(res?.ConsoleEntries) ? res.ConsoleEntries : [];
    return entries.map((e) => ({
      ts: e.Timestamp || new Date().toISOString(),
      source: e.Source || 'Server',
      level: String(e.Type || 'info').toLowerCase(),
      message: e.Contents || '',
    }));
  }

  async sendConsole(cfg, instanceId, message) {
    await this.callInstance(cfg, instanceId, 'Core/SendConsoleMessage', { message });
    return { ok: true };
  }

  async listDirectory(cfg, instanceId, dir = '') {
    const cleanDir = sanitizeRelPath(dir);
    const items = await this.callInstance(cfg, instanceId, 'FileManagerPlugin/GetDirectoryListing', { Dir: cleanDir });
    return (Array.isArray(items) ? items : []).map((f) => ({
      name: f.Filename,
      path: cleanDir ? `${cleanDir}/${f.Filename}` : f.Filename,
      isDirectory: Boolean(f.IsDirectory),
      size: safeBytes(f.SizeBytes),
      modifiedAt: f.Modified || new Date().toISOString(),
    }));
  }

  async readFile(cfg, instanceId, filePath) {
    const clean = sanitizeRelPath(filePath);
    if (!clean) throw new Error('File path is required.');
    const res = await this.callInstance(cfg, instanceId, 'FileManagerPlugin/GetFileChunk', {
      Filename: clean,
      Position: 0,
      Length: 512 * 1024,
    });
    const base64 = res?.Base64Data || '';
    const content = Buffer.from(base64, 'base64').toString('utf8');
    return { path: clean, content, size: Buffer.byteLength(content, 'utf8') };
  }

  async writeFile(cfg, instanceId, filePath, content) {
    const clean = sanitizeRelPath(filePath);
    if (!clean) throw new Error('File path is required.');
    const buf = Buffer.from(String(content ?? ''), 'utf8');
    await this.callInstance(cfg, instanceId, 'FileManagerPlugin/WriteFileChunk', {
      Filename: clean,
      Data: buf.toString('base64'),
      Offset: 0,
      FinalChunk: true,
    });
    return { ok: true, path: clean, size: buf.length };
  }

  async createDirectory(cfg, instanceId, dirPath) {
    const clean = sanitizeRelPath(dirPath);
    if (!clean) throw new Error('Directory path is required.');
    await this.callInstance(cfg, instanceId, 'FileManagerPlugin/CreateDirectory', { NewPath: clean });
    return { ok: true, path: clean };
  }

  async deleteEntry(cfg, instanceId, targetPath) {
    const clean = sanitizeRelPath(targetPath);
    if (!clean) throw new Error('Target path is required.');
    await this.callInstance(cfg, instanceId, 'FileManagerPlugin/TrashFile', { Filename: clean });
    return { ok: true };
  }

  async renameEntry(cfg, instanceId, oldPath, newName) {
    const cleanOld = sanitizeRelPath(oldPath);
    const cleanNew = sanitizeFilename(newName);
    if (!cleanOld || !cleanNew) throw new Error('Valid source path and new name are required.');
    await this.callInstance(cfg, instanceId, 'FileManagerPlugin/RenameFile', {
      Filename: cleanOld,
      NewFilename: cleanNew,
    });
    return { ok: true };
  }
}

export function sanitizeRelPath(raw) {
  const s = String(raw || '').replace(/\\/g, '/').replace(/\0/g, '').trim();
  const parts = s.split('/').filter(Boolean);
  for (const part of parts) {
    if (part === '..' || part === '.') {
      throw new Error('Invalid relative path.');
    }
  }
  return parts.join('/');
}

export function sanitizeFilename(raw) {
  const s = String(raw || '').replace(/\\/g, '/').replace(/\0/g, '').trim();
  if (!s || s.includes('/') || s === '..' || s === '.') {
    throw new Error('Invalid file or folder name.');
  }
  return s;
}

export const ampClient = new AmpClient();
