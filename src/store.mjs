import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

export const ALL_PERMISSIONS = [
  'instances:view',
  'instances:power',
  'instances:console',
  'files:read',
  'files:write',
  'files:delete',
  'analytics:view',
];

export const ROLE_DEFAULTS = {
  admin: [...ALL_PERMISSIONS],
  editor: [
    'instances:view',
    'instances:power',
    'instances:console',
    'files:read',
    'files:write',
    'analytics:view',
  ],
  viewer: [
    'instances:view',
    'files:read',
    'analytics:view',
  ],
};

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_AUDIT_ENTRIES = 300;

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function createInitialStore() {
  const now = new Date().toISOString();
  const adminId = 'usr_admin';
  const editorId = 'usr_editor_mc';
  const viewerId = 'usr_viewer_ops';

  return {
    version: 1,
    ampConfig: {
      mode: 'demo', // 'demo' | 'live'
      baseUrl: '',
      username: '',
      password: '',
      rememberMe: true,
      allowInsecureTls: false,
      lastTestedAt: null,
      lastStatus: 'unconfigured',
    },
    users: [
      {
        id: adminId,
        username: 'admin',
        displayName: 'Server Admin',
        email: 'admin@amp.local',
        role: 'admin',
        passwordHash: hashPassword('CHANGE_ME_ADMIN_PASSWORD'),
        active: true,
        allowedInstances: ['*'],
        permissions: [...ROLE_DEFAULTS.admin],
        mustChangePassword: true,
        createdAt: now,
        lastLoginAt: null,
      },
      {
        id: editorId,
        username: 'alex.editor',
        displayName: 'Alex Rivera',
        email: 'alex@amp.local',
        role: 'editor',
        passwordHash: hashPassword('CHANGE_ME_EDITOR_PASSWORD'),
        active: true,
        allowedInstances: ['inst-mc-paper', 'inst-palworld', 'inst-terraria'],
        permissions: [...ROLE_DEFAULTS.editor],
        mustChangePassword: false,
        createdAt: now,
        lastLoginAt: null,
      },
      {
        id: viewerId,
        username: 'sam.viewer',
        displayName: 'Sam Patel',
        email: 'sam@amp.local',
        role: 'viewer',
        passwordHash: hashPassword('CHANGE_ME_VIEWER_PASSWORD'),
        active: true,
        allowedInstances: ['inst-mc-paper', 'inst-valheim', 'inst-cs2', 'inst-factorio'],
        permissions: [...ROLE_DEFAULTS.viewer],
        mustChangePassword: false,
        createdAt: now,
        lastLoginAt: null,
      },
    ],
    sessions: [],
    auditLog: [
      {
        id: `aud_${crypto.randomBytes(6).toString('hex')}`,
        timestamp: now,
        actor: 'system',
        action: 'bootstrap',
        target: 'AMP Command Center',
        detail: 'Initialized default accounts and Demo Sandbox mode.',
        mode: 'demo',
      },
    ],
  };
}

class Store {
  constructor() {
    this.data = null;
    this.load();
  }

  load() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(STORE_PATH)) {
      this.data = createInitialStore();
      this.save();
      return;
    }
    try {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      this.data = JSON.parse(raw);
      // Clean expired sessions on startup
      this.pruneSessions();
    } catch {
      const backup = `${STORE_PATH}.corrupt-${Date.now()}`;
      try { fs.copyFileSync(STORE_PATH, backup); } catch { /* ignore */ }
      this.data = createInitialStore();
      this.save();
    }
  }

  save() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpPath = `${STORE_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmpPath, STORE_PATH);
  }

  pruneSessions() {
    const now = Date.now();
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => s.expiresAt > now);
    if (this.data.sessions.length !== before) this.save();
  }

  sanitizeUser(user) {
    if (!user) return null;
    const { passwordHash, ...safe } = user;
    return safe;
  }

  getUsers() {
    return this.data.users.map((u) => this.sanitizeUser(u));
  }

  findUserById(id) {
    return this.data.users.find((u) => u.id === id) || null;
  }

  findUserByUsername(username) {
    const norm = String(username || '').trim().toLowerCase();
    return this.data.users.find((u) => u.username.toLowerCase() === norm) || null;
  }

  createUser({ username, displayName, email, password, role, allowedInstances, permissions, active = true }) {
    const cleanUsername = String(username || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(cleanUsername)) {
      throw new Error('Username must be 3-32 characters (letters, numbers, ., _, -).');
    }
    if (this.findUserByUsername(cleanUsername)) {
      throw new Error('Username already exists.');
    }
    if (!password || String(password).length < 6) {
      throw new Error('Password must be at least 6 characters.');
    }
    const validRole = ['admin', 'editor', 'viewer'].includes(role) ? role : 'editor';
    const perms = validRole === 'admin'
      ? [...ALL_PERMISSIONS]
      : Array.isArray(permissions)
        ? permissions.filter((p) => ALL_PERMISSIONS.includes(p))
        : [...ROLE_DEFAULTS[validRole]];
    const instances = validRole === 'admin'
      ? ['*']
      : Array.isArray(allowedInstances)
        ? [...new Set(allowedInstances.map((s) => String(s).trim()).filter(Boolean))]
        : [];

    const user = {
      id: `usr_${crypto.randomBytes(6).toString('hex')}`,
      username: cleanUsername,
      displayName: String(displayName || cleanUsername).trim().slice(0, 64),
      email: String(email || '').trim().slice(0, 120),
      role: validRole,
      passwordHash: hashPassword(password),
      active: Boolean(active),
      allowedInstances: instances,
      permissions: perms,
      mustChangePassword: false,
      createdAt: new Date().toISOString(),
      lastLoginAt: null,
    };

    this.data.users.push(user);
    this.save();
    return this.sanitizeUser(user);
  }

  updateUser(id, patch) {
    const user = this.findUserById(id);
    if (!user) throw new Error('Account not found.');

    if (patch.displayName !== undefined) {
      user.displayName = String(patch.displayName).trim().slice(0, 64) || user.username;
    }
    if (patch.email !== undefined) {
      user.email = String(patch.email).trim().slice(0, 120);
    }
    if (patch.role !== undefined && ['admin', 'editor', 'viewer'].includes(patch.role)) {
      if (user.role === 'admin' && patch.role !== 'admin') {
        const activeAdmins = this.data.users.filter((u) => u.role === 'admin' && u.active).length;
        if (activeAdmins <= 1) {
          throw new Error('Cannot demote the last active admin account.');
        }
      }
      user.role = patch.role;
    }
    if (patch.active !== undefined) {
      const nextActive = Boolean(patch.active);
      if (user.role === 'admin' && !nextActive) {
        const activeAdmins = this.data.users.filter((u) => u.role === 'admin' && u.active).length;
        if (activeAdmins <= 1) {
          throw new Error('Cannot disable the last active admin account.');
        }
      }
      user.active = nextActive;
      if (!nextActive) {
        this.revokeUserSessions(user.id);
      }
    }
    if (user.role === 'admin') {
      user.allowedInstances = ['*'];
      user.permissions = [...ALL_PERMISSIONS];
    } else {
      if (Array.isArray(patch.allowedInstances)) {
        user.allowedInstances = [...new Set(patch.allowedInstances.map((s) => String(s).trim()).filter(Boolean))];
      }
      if (Array.isArray(patch.permissions)) {
        user.permissions = patch.permissions.filter((p) => ALL_PERMISSIONS.includes(p));
      }
    }
    if (patch.password) {
      if (String(patch.password).length < 6) {
        throw new Error('Password must be at least 6 characters.');
      }
      user.passwordHash = hashPassword(patch.password);
      user.mustChangePassword = false;
    }

    this.save();
    return this.sanitizeUser(user);
  }

  deleteUser(id, actorId) {
    const idx = this.data.users.findIndex((u) => u.id === id);
    if (idx === -1) throw new Error('Account not found.');
    const target = this.data.users[idx];
    if (target.id === actorId) {
      throw new Error('You cannot delete your own active account.');
    }
    if (target.role === 'admin') {
      const adminCount = this.data.users.filter((u) => u.role === 'admin' && u.active).length;
      if (adminCount <= 1) {
        throw new Error('Cannot delete the last active admin account.');
      }
    }
    this.data.users.splice(idx, 1);
    this.revokeUserSessions(id);
    this.save();
  }

  createSession(userId) {
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(token);
    const now = Date.now();
    this.data.sessions.push({
      tokenHash,
      userId,
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS,
    });
    const user = this.findUserById(userId);
    if (user) {
      user.lastLoginAt = new Date(now).toISOString();
    }
    this.pruneSessions();
    this.save();
    return { token, expiresAt: now + SESSION_TTL_MS };
  }

  getSessionUser(token) {
    if (!token) return null;
    const tokenHash = hashToken(token);
    const session = this.data.sessions.find((s) => s.tokenHash === tokenHash);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      this.revokeSession(token);
      return null;
    }
    const user = this.findUserById(session.userId);
    if (!user || !user.active) return null;
    return this.sanitizeUser(user);
  }

  revokeSession(token) {
    if (!token) return;
    const tokenHash = hashToken(token);
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => s.tokenHash !== tokenHash);
    if (this.data.sessions.length !== before) this.save();
  }

  revokeUserSessions(userId) {
    this.data.sessions = this.data.sessions.filter((s) => s.userId !== userId);
  }

  getAmpConfigPublic() {
    const cfg = this.data.ampConfig;
    return {
      mode: cfg.mode || 'demo',
      baseUrl: cfg.baseUrl || '',
      username: cfg.username || '',
      hasPassword: Boolean(cfg.password),
      rememberMe: Boolean(cfg.rememberMe),
      allowInsecureTls: Boolean(cfg.allowInsecureTls),
      lastTestedAt: cfg.lastTestedAt || null,
      lastStatus: cfg.lastStatus || 'unconfigured',
    };
  }

  getAmpConfigInternal() {
    return { ...this.data.ampConfig };
  }

  updateAmpConfig(patch) {
    const cfg = this.data.ampConfig;
    if (patch.mode && ['demo', 'live'].includes(patch.mode)) {
      cfg.mode = patch.mode;
    }
    if (patch.baseUrl !== undefined) {
      cfg.baseUrl = String(patch.baseUrl || '').trim().replace(/\/+$/, '');
    }
    if (patch.username !== undefined) {
      cfg.username = String(patch.username || '').trim();
    }
    if (patch.password !== undefined && patch.password !== '') {
      cfg.password = String(patch.password);
    }
    if (patch.clearPassword) {
      cfg.password = '';
    }
    if (patch.rememberMe !== undefined) {
      cfg.rememberMe = Boolean(patch.rememberMe);
    }
    if (patch.allowInsecureTls !== undefined) {
      cfg.allowInsecureTls = Boolean(patch.allowInsecureTls);
    }
    if (patch.lastTestedAt !== undefined) {
      cfg.lastTestedAt = patch.lastTestedAt;
    }
    if (patch.lastStatus !== undefined) {
      cfg.lastStatus = patch.lastStatus;
    }
    this.save();
    return this.getAmpConfigPublic();
  }

  addAudit({ actor, action, target, detail, mode }) {
    this.data.auditLog.unshift({
      id: `aud_${crypto.randomBytes(6).toString('hex')}`,
      timestamp: new Date().toISOString(),
      actor: String(actor || 'system'),
      action: String(action || 'info'),
      target: String(target || ''),
      detail: String(detail || '').slice(0, 240),
      mode: mode || this.data.ampConfig.mode || 'demo',
    });
    if (this.data.auditLog.length > MAX_AUDIT_ENTRIES) {
      this.data.auditLog.length = MAX_AUDIT_ENTRIES;
    }
    this.save();
  }

  getAuditLog(limit = 100) {
    return this.data.auditLog.slice(0, Math.min(Math.max(1, limit), MAX_AUDIT_ENTRIES));
  }
}

export const store = new Store();

export function hasPermission(user, perm) {
  if (!user || !user.active) return false;
  if (user.role === 'admin') return true;
  return Array.isArray(user.permissions) && user.permissions.includes(perm);
}

export function canAccessInstance(user, instanceId) {
  if (!user || !user.active) return false;
  if (user.role === 'admin') return true;
  if (!Array.isArray(user.allowedInstances)) return false;
  return user.allowedInstances.includes('*') || user.allowedInstances.includes(instanceId);
}
