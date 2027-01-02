export const state = {
  user: null,
  mode: 'demo',
  baseMode: 'demo',
  isDemoOverride: false,
  ampConfigured: false,
  ampStatus: 'unconfigured',
  activeTab: 'instances', // 'instances' | 'files' | 'analytics' | 'accounts'
  instances: [],
  instanceFilter: { query: '', status: 'all', view: 'grid' },
  drawerInstanceId: null,
  consoleEntries: [],
  files: {
    instanceId: null,
    dir: '',
    entries: [],
    selectedPath: null,
    content: '',
    originalContent: '',
    wrap: true,
    loading: false,
  },
  plugins: {
    instanceId: null,
    source: 'auto', // 'auto' | 'modrinth' | 'workshop'
    subTab: 'browse', // 'browse' | 'installed'
    kind: 'plugin', // 'plugin' | 'mod'
    query: '',
    loader: '',
    version: '',
    sort: 'downloads',
    results: [],
    totalHits: 0,
    installed: [],
    loading: false,
    loadedOnce: false,
    workshop: {
      appId: '',
      supported: false,
      query: '',
      sort: 'trend',
      page: 1,
      totalPages: 1,
      totalHits: 0,
      results: [],
      addedIds: [],
      items: [],
      downloadedIds: [],
      pakFiles: [],
      loading: false,
      loadedAppId: '',
    },
    curseforge: {
      gameId: '83374',
      configured: false,
      supported: false,
      query: '',
      sort: 'popularity',
      page: 1,
      totalPages: 1,
      totalHits: 0,
      results: [],
      modsIds: [],
      passiveIds: [],
      items: [],
      loading: false,
      loadedOnce: false,
      notice: '',
    },
  },
  settings: {
    instanceId: null,
    source: 'demo',
    scope: 'game-only',
    items: [],
    categories: [],
    selectedCategory: 'all',
    query: '',
    dirty: {},
    loading: false,
    saving: false,
  },
  analytics: {
    range: '1h',
    overview: null,
    selectedInstanceId: null,
    detail: null,
    autoRefresh: true,
    sortBy: 'cpuPercent',
    sortDir: 'desc',
  },
  accounts: {
    users: [],
    audit: [],
    subTab: 'users',
  },
  requests: {
    items: [],
    pendingCount: 0,
  },
  sidebarOpen: false,
};

export const PERMISSION_LABELS = {
  'instances:view': 'View Instances',
  'instances:power': 'Start / Stop / Restart',
  'instances:console': 'Send Console Commands',
  'files:read': 'Browse & Read Files',
  'files:write': 'Create, Edit & Rename Files',
  'files:delete': 'Delete Files & Folders',
  'analytics:view': 'View Analytics & Usage',
};

export function hasPerm(perm) {
  if (!state.user) return false;
  if (state.user.role === 'admin') return true;
  return Array.isArray(state.user.permissions) && state.user.permissions.includes(perm);
}

export function isAdmin() {
  return state.user?.role === 'admin';
}

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatUptime(sec, status = null) {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  if (s === 0) {
    if (status === 'sleeping') return 'Sleeping';
    if (status === 'running' || status === 'starting' || status === 'updating') return 'Online';
    return 'Offline';
  }
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}

export function formatDiskValue(gb) {
  const n = Number(gb || 0);
  if (n <= 0) return '0 MB';
  if (n < 1) return `${Math.round(n * 1024)} MB`;
  return `${n < 10 ? n.toFixed(1) : Math.round(n * 10) / 10} GB`;
}

export function formatDiskSummary(usedGb, totalGb) {
  const used = formatDiskValue(usedGb);
  if (Number(totalGb || 0) > 0) return `${used} / ${totalGb} GB`;
  return `${used} used`;
}

export function formatTime(isoOrMs) {
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function formatRelative(iso) {
  if (!iso) return 'Never';
  const diff = Date.now() - new Date(iso).getTime();
  if (diff < 60000) return 'Just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  return `${Math.floor(diff / 86400000)}d ago`;
}

export function statusBadge(status) {
  const map = {
    running: { cls: 'badge-running', label: 'Running', pulse: true },
    starting: { cls: 'badge-starting', label: 'Starting', pulse: true },
    sleeping: { cls: 'badge-sleeping', label: 'Sleeping', pulse: false },
    updating: { cls: 'badge-updating', label: 'Updating', pulse: true },
    stopping: { cls: 'badge-stopping', label: 'Stopping', pulse: false },
    stopped: { cls: 'badge-stopped', label: 'Stopped', pulse: false },
  };
  const info = map[status] || map.stopped;
  return `<span class="badge ${info.cls}"><span class="badge-dot ${info.pulse ? 'pulse-dot' : ''}"></span>${esc(info.label)}</span>`;
}

export function meterClass(pct) {
  if (pct >= 85) return 'danger';
  if (pct >= 70) return 'warn';
  return 'ok';
}

export function toast(message, type = 'info') {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  region.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, 3400);
}
