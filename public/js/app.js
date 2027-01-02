import { api } from './api.js';
import { icon } from './icons.js';
import { esc, state, hasPerm, isAdmin, toast } from './state.js';
import { renderAuth } from './views/auth.js';
import { renderInstances, renderConsoleDrawer } from './views/instances.js';
import { renderFiles, loadFileDirectory } from './views/files.js';
import { renderPlugins, initPluginsView } from './views/plugins.js';
import { renderSettings, loadSettings } from './views/settings.js';
import { renderAnalytics, loadAnalytics } from './views/analytics.js';
import { renderAccounts, loadAccountsData } from './views/accounts.js';
import { openAmpConfigModal, openPasswordModal, openEditorUpgradeModal, openMyRequestsModal } from './modals.js';

let theme = localStorage.getItem('amp_cc_theme') || 'dark';
let pollTimer = null;

function applyTheme(next) {
  theme = next;
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('amp_cc_theme', theme);
}

function toggleTheme() {
  applyTheme(theme === 'dark' ? 'light' : 'dark');
  render();
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(async () => {
    if (!state.user || document.hidden) return;
    if (state.activeTab === 'analytics' && state.analytics.autoRefresh) {
      await loadAnalytics();
      renderMainBody();
    } else if (state.drawerInstanceId) {
      try {
        const res = await api.getConsole(state.drawerInstanceId);
        state.consoleEntries = res.entries || [];
        renderDrawer();
      } catch {
        /* silent */
      }
    }
  }, 5000);
}

async function refreshRequests() {
  if (!state.user) return;
  try {
    const res = await api.getRequests();
    state.requests.items = res.requests || [];
    state.requests.pendingCount = Number(res.pendingCount || 0);
  } catch {
    /* silent */
  }
}

async function refreshInstances() {
  try {
    const res = await api.getInstances();
    state.mode = res.mode || state.mode;
    state.instances = res.instances || [];
    if (state.files.instanceId && !state.instances.some((i) => i.id === state.files.instanceId)) {
      state.files.instanceId = state.instances[0]?.id || null;
      state.files.dir = '';
      state.files.selectedPath = null;
    }
    await refreshRequests();
  } catch (err) {
    if (err.status === 401) {
      state.user = null;
      stopPolling();
    } else {
      toast(err.message, 'error');
    }
  }
}

async function switchTab(tab) {
  state.activeTab = tab;
  state.sidebarOpen = false;
  if (tab === 'files') {
    const targetId = state.files.instanceId || state.instances[0]?.id;
    if (targetId && (state.files.instanceId !== targetId || state.files.entries.length === 0)) {
      await loadFileDirectory(targetId, state.files.dir || '');
    }
  } else if (tab === 'plugins') {
    await initPluginsView();
  } else if (tab === 'settings') {
    await Promise.all([refreshInstances(), loadSettings()]);
  } else if (tab === 'analytics') {
    await loadAnalytics();
  } else if (tab === 'accounts') {
    await loadAccountsData();
  }
  render();
}

async function openFilesFor(instanceId) {
  state.files.selectedPath = null;
  state.files.content = '';
  state.files.originalContent = '';
  await loadFileDirectory(instanceId, '');
  state.activeTab = 'files';
  render();
}

async function openPluginsFor(instanceId) {
  await initPluginsView(instanceId);
  state.activeTab = 'plugins';
  render();
}

async function openAnalyticsFor(instanceId) {
  state.analytics.selectedInstanceId = instanceId;
  state.activeTab = 'analytics';
  await loadAnalytics();
  render();
}

async function openDrawerFor(instanceId) {
  state.drawerInstanceId = instanceId;
  try {
    const res = await api.getConsole(instanceId);
    state.consoleEntries = res.entries || [];
  } catch (err) {
    toast(err.message, 'error');
    state.consoleEntries = [];
  }
  renderDrawer();
}

function syncScrollLock() {
  document.body.classList.toggle('scroll-lock', Boolean(state.sidebarOpen || state.drawerInstanceId));
}

function renderDrawer() {
  const root = document.getElementById('drawer-root');
  if (!root) return;
  syncScrollLock();
  renderConsoleDrawer(root, {
    onClose: () => {
      state.drawerInstanceId = null;
      syncScrollLock();
      renderDrawer();
    },
    onRefreshInstances: async () => {
      await refreshInstances();
      renderMainBody();
    },
  });
}

function getTabMeta() {
  const map = {
    instances: { title: 'Instances & Console', sub: 'Monitor status, control power states, and inspect live server logs' },
    files: { title: 'File Manager', sub: 'Browse directories and edit server configuration files with role-scoped access' },
    plugins: { title: 'Plugins & Mods', sub: 'Browse Modrinth, Steam Workshop, or CurseForge (ARK: Survival Ascended)' },
    settings: { title: 'Server Settings', sub: 'Edit per-instance game and server configs directly through AMP\'s schema' },
    analytics: { title: 'Analytics & Usage', sub: 'Individual instance CPU, memory, disk, player count, and status history' },
    accounts: { title: 'Accounts & Editorial Access', sub: 'Create user accounts, assign instance scopes, and inspect the audit trail' },
  };
  return map[state.activeTab] || map.instances;
}

function renderMainBody() {
  const body = document.getElementById('main-content');
  if (!body) return;
  if (state.activeTab === 'instances') {
    renderInstances(body, {
      onRefresh: async () => {
        await refreshInstances();
        render();
      },
      onOpenFiles: openFilesFor,
      onOpenPlugins: openPluginsFor,
      onOpenAnalytics: openAnalyticsFor,
      onOpenDrawer: openDrawerFor,
    });
  } else if (state.activeTab === 'files') {
    renderFiles(body, { onRerender: renderMainBody });
  } else if (state.activeTab === 'plugins') {
    renderPlugins(body, { onRerender: renderMainBody });
  } else if (state.activeTab === 'settings') {
    renderSettings(body, {
      onRerender: renderMainBody,
      onRefreshInstances: async ({ skipRender = false } = {}) => {
        await refreshInstances();
        if (!skipRender) render();
      },
    });
  } else if (state.activeTab === 'analytics') {
    renderAnalytics(body, { onRerender: renderMainBody });
  } else if (state.activeTab === 'accounts') {
    renderAccounts(body, { onRerender: renderMainBody });
  }
}

async function switchOperatingMode(nextMode) {
  if (!isAdmin() || state.mode === nextMode) return true;
  try {
    const res = await api.switchAmpMode(nextMode);
    state.mode = res.mode;
    state.baseMode = res.baseMode || state.baseMode;
    state.isDemoOverride = Boolean(res.isDemoOverride);
    if (typeof res.ampConfigured === 'boolean') state.ampConfigured = res.ampConfigured;
    state.drawerInstanceId = null;
    state.files.instanceId = null;
    state.files.dir = '';
    state.files.selectedPath = null;
    state.files.entries = [];
    state.plugins.instanceId = null;
    state.plugins.installed = [];
    state.plugins.workshop.items = [];
    state.plugins.workshop.addedIds = [];
    state.settings.instanceId = null;
    state.settings.items = [];
    state.settings.dirty = {};
    state.analytics.selectedInstanceId = null;
    state.analytics.overview = null;
    state.analytics.detail = null;
    await refreshInstances();
    if (state.activeTab === 'files' && state.instances[0]) {
      await loadFileDirectory(state.instances[0].id, '');
    } else if (state.activeTab === 'plugins') {
      await initPluginsView();
    } else if (state.activeTab === 'settings') {
      await loadSettings();
    } else if (state.activeTab === 'analytics') {
      await loadAnalytics();
    } else if (state.activeTab === 'accounts') {
      await loadAccountsData();
    }
    toast(
      nextMode === 'demo'
        ? 'Demo Sandbox enabled for your session — live AMP servers & other users are unaffected.'
        : 'Switched back to Live AMP Webserver.',
      'ok'
    );
    render();
    return true;
  } catch (err) {
    toast(err.message, 'error');
    return false;
  }
}

function render() {
  const app = document.getElementById('app');
  if (!app) return;

  if (!state.user) {
    renderAuth(app, {
      theme,
      onToggleTheme: toggleTheme,
      onLogin: async (res) => {
        state.user = res.user;
        state.mode = res.mode || state.mode;
        state.baseMode = res.baseMode || state.mode;
        state.isDemoOverride = Boolean(res.isDemoOverride);
        state.ampConfigured = Boolean(res.ampConfigured || state.baseMode === 'live');
        try {
          const me = await api.me();
          state.mode = me.mode || state.mode;
          state.baseMode = me.baseMode || state.mode;
          state.isDemoOverride = Boolean(me.isDemoOverride);
          state.ampConfigured = Boolean(me.ampConfigured || state.baseMode === 'live');
          state.ampStatus = me.ampStatus || state.ampStatus;
        } catch {
          /* ignore */
        }
        state.activeTab = 'instances';
        await refreshInstances();
        startPolling();
        render();
      },
    });
    return;
  }

  const tabs = [
    { id: 'instances', label: 'Instances', icon: 'server', count: state.instances.length, show: true },
    { id: 'files', label: 'File Manager', icon: 'folder', show: hasPerm('files:read') },
    { id: 'plugins', label: 'Plugins & Mods', icon: 'puzzle', show: hasPerm('files:read') },
    { id: 'settings', label: 'Server Settings', icon: 'settings', show: hasPerm('files:read') },
    { id: 'analytics', label: 'Analytics', icon: 'chart', show: hasPerm('analytics:view') },
    { id: 'accounts', label: 'Accounts', icon: 'users', count: state.requests.pendingCount > 0 ? state.requests.pendingCount : undefined, show: isAdmin() },
  ].filter((t) => t.show);

  if (!tabs.some((t) => t.id === state.activeTab)) {
    state.activeTab = tabs[0]?.id || 'instances';
  }

  const meta = getTabMeta();
  const initials = (state.user.displayName || state.user.username)
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  app.innerHTML = `
    <div class="shell">
      <div class="sidebar-backdrop ${state.sidebarOpen ? 'open' : ''}" id="sidebar-backdrop" aria-hidden="true"></div>
      <aside class="sidebar ${state.sidebarOpen ? 'open' : ''}" id="sidebar" aria-label="Primary navigation">
        <div class="sidebar-head">
          <div class="brand" style="padding:2px 6px">
            <div class="brand-mark">${icon('server')}</div>
            <div class="brand-text">
              <strong>AMP Portal</strong>
              <span>Command Center</span>
            </div>
          </div>
          <button type="button" class="btn btn-ghost btn-icon mobile-menu-close" id="mobile-menu-close" aria-label="Close menu">${icon('close')}</button>
        </div>

        <div>
          <div class="nav-section-label">Workspace</div>
          <nav class="nav-list" role="tablist" aria-orientation="vertical">
            ${tabs
              .map(
                (t) => `
                <button type="button" class="nav-btn ${state.activeTab === t.id ? 'active' : ''}" role="tab" aria-selected="${state.activeTab === t.id}" data-tab="${t.id}">
                  ${icon(t.icon)}
                  <span>${esc(t.label)}</span>
                  ${t.count !== undefined ? `<span class="nav-count">${t.count}</span>` : ''}
                </button>`
              )
              .join('')}
          </nav>
        </div>

        <div class="sidebar-footer">
          <div class="conn-card">
            <div class="conn-row">
              <strong style="font-size:0.78rem">AMP Backend</strong>
              <span class="badge ${state.mode === 'live' ? 'badge-running' : 'badge-starting'}">${state.mode === 'live' ? 'Live' : 'Demo'}</span>
            </div>
            <div style="color:var(--text-muted);font-size:0.73rem;margin-bottom:${isAdmin() ? '8px' : '0'}">
              ${
                state.mode === 'live'
                  ? 'Proxying live CubeCoders AMP API.'
                  : state.isDemoOverride
                    ? 'Admin Demo Sandbox (only your session).'
                    : 'Running simulated AMP sandbox.'
              }
            </div>
            ${
              isAdmin()
                ? `<button type="button" class="btn btn-sm" id="sidebar-amp-cfg" style="width:100%">${icon('settings', 'icon-sm')} Connection Settings</button>`
                : ''
            }
          </div>

          <div class="user-card">
            <div class="avatar" aria-hidden="true">${esc(initials)}</div>
            <div class="user-meta">
              <strong>${esc(state.user.displayName)}</strong>
              <span>${esc(state.user.role)}</span>
            </div>
          </div>

          ${
            !isAdmin()
              ? `<div style="display:flex;gap:6px">
                   ${state.user.role === 'viewer' ? `<button type="button" class="btn btn-sm btn-primary" id="sidebar-upgrade-btn" style="flex:1">${icon('edit', 'icon-sm')} Request Editor</button>` : ''}
                   <button type="button" class="btn btn-sm" id="sidebar-myreq-btn" style="flex:1">${icon('activity', 'icon-sm')} My Requests${state.requests.pendingCount ? ` (${state.requests.pendingCount})` : ''}</button>
                 </div>`
              : ''
          }

          <div style="display:flex;gap:6px">
            <button type="button" class="btn btn-sm" id="sidebar-pw-btn" style="flex:1">${icon('lock', 'icon-sm')} Password</button>
            <button type="button" class="btn btn-sm btn-ghost" id="sidebar-logout-btn" title="Sign out" aria-label="Sign out">${icon('logout', 'icon-sm')}</button>
          </div>
        </div>
      </aside>

      <div class="main-area">
        <header class="topbar">
          <div class="topbar-left">
            <button type="button" class="btn btn-ghost btn-icon mobile-menu-btn" id="mobile-menu-btn" aria-label="Toggle menu" aria-expanded="${state.sidebarOpen}" aria-controls="sidebar">${icon('menu')}</button>
            <div class="topbar-title">
              <h1>${esc(meta.title)}</h1>
              <p>${esc(meta.sub)}</p>
            </div>
          </div>
          <div class="topbar-right">
            ${/^testportal\./i.test(location.hostname) ? `<span class="badge badge-starting topbar-env-badge" title="Connected to the testing branch">TESTING</span>` : ''}
            ${
              isAdmin()
                ? `<label class="mode-switch ${state.mode === 'demo' ? 'is-demo' : 'is-live'}" title="${
                    state.mode === 'demo'
                      ? 'Demo Sandbox active (your session only) — click to switch back to Live AMP'
                      : 'Live AMP active — click to switch to Demo Sandbox (your session only)'
                  }">
                     <input type="checkbox" role="switch" id="topbar-mode-toggle" class="mode-switch-input" switch ${state.mode === 'demo' ? 'checked' : ''} aria-checked="${state.mode === 'demo'}" aria-label="Toggle Demo Sandbox mode" />
                     <span class="mode-switch-track" aria-hidden="true">
                       <span class="mode-switch-thumb"></span>
                     </span>
                     <span class="mode-switch-label">${state.mode === 'demo' ? 'Demo' : 'Live'}</span>
                   </label>
                   <button type="button" class="btn btn-sm" id="topbar-amp-btn" title="${state.mode === 'live' ? 'Live AMP Connection Settings' : 'Connect AMP'}" aria-label="${state.mode === 'live' ? 'Live AMP Connection Settings' : 'Connect AMP'}">${icon('plug', 'icon-sm')} <span class="topbar-amp-label">${state.mode === 'live' ? 'Live AMP' : 'Connect AMP'}</span></button>`
                : ''
            }
            <button type="button" class="btn btn-ghost btn-icon" id="topbar-theme-btn" type="button" aria-label="Toggle color theme">
              ${icon(theme === 'dark' ? 'sun' : 'moon')}
            </button>
          </div>
        </header>

        <main class="page-content" id="main-content" tabindex="-1"></main>
      </div>
    </div>
    <div id="drawer-root"></div>
  `;

  if (isAdmin() && state.mode === 'demo' && (state.isDemoOverride || state.ampConfigured)) {
    const mainEl = app.querySelector('#main-content');
    if (mainEl) {
      const bar = document.createElement('div');
      bar.className = 'info-banner warn';
      bar.style.cssText = 'margin:14px 20px 0;justify-content:space-between;flex-wrap:wrap';
      bar.innerHTML = `<span>${icon('shield', 'icon-sm')} <strong>Demo Sandbox Mode:</strong> Changes stay in the sandbox for your session only — live AMP servers and other users are unaffected.</span>
        <button type="button" class="btn btn-sm btn-primary" data-mode-switch="live">Switch Back to Live AMP</button>`;
      mainEl.parentNode.insertBefore(bar, mainEl);
    }
  }

  app.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.onclick = () => switchTab(btn.dataset.tab);
  });

  const setSidebarOpen = (open) => {
    state.sidebarOpen = open;
    app.querySelector('#sidebar')?.classList.toggle('open', open);
    app.querySelector('#sidebar-backdrop')?.classList.toggle('open', open);
    app.querySelector('#mobile-menu-btn')?.setAttribute('aria-expanded', String(open));
    syncScrollLock();
  };
  app.querySelector('#mobile-menu-btn').onclick = () => setSidebarOpen(!state.sidebarOpen);
  app.querySelector('#mobile-menu-close')?.addEventListener('click', () => setSidebarOpen(false));
  app.querySelector('#sidebar-backdrop')?.addEventListener('click', () => setSidebarOpen(false));
  syncScrollLock();

  app.querySelector('#topbar-theme-btn').onclick = toggleTheme;
  app.querySelector('#sidebar-pw-btn').onclick = openPasswordModal;
  app.querySelector('#sidebar-upgrade-btn')?.addEventListener('click', () =>
    openEditorUpgradeModal({
      onSubmitted: async () => {
        await refreshRequests();
        render();
      },
    })
  );
  app.querySelector('#sidebar-myreq-btn')?.addEventListener('click', openMyRequestsModal);

  const openCfg = () =>
    openAmpConfigModal(async () => {
      try {
        const me = await api.me();
        state.mode = me.mode || state.mode;
        state.baseMode = me.baseMode || state.mode;
        state.isDemoOverride = Boolean(me.isDemoOverride);
        state.ampConfigured = Boolean(me.ampConfigured || state.baseMode === 'live');
        state.ampStatus = me.ampStatus || state.ampStatus;
      } catch {
        /* ignore */
      }
      await refreshInstances();
      if (state.activeTab === 'analytics') await loadAnalytics();
      if (state.activeTab === 'files' && state.instances[0]) {
        await loadFileDirectory(state.instances[0].id, '');
      }
      render();
    });

  app.querySelector('#topbar-mode-toggle')?.addEventListener('change', async (e) => {
    const input = e.currentTarget;
    const nextMode = input.checked ? 'demo' : 'live';
    input.disabled = true;
    input.setAttribute('aria-checked', String(input.checked));
    const ok = await switchOperatingMode(nextMode);
    if (!ok) {
      input.checked = state.mode === 'demo';
      input.setAttribute('aria-checked', String(input.checked));
      input.disabled = false;
    }
  });

  app.querySelectorAll('[data-mode-switch]').forEach((btn) => {
    btn.onclick = () => switchOperatingMode(btn.dataset.modeSwitch);
  });

  app.querySelector('#sidebar-amp-cfg')?.addEventListener('click', openCfg);
  app.querySelector('#topbar-amp-btn')?.addEventListener('click', openCfg);

  app.querySelector('#sidebar-logout-btn').onclick = async () => {
    try {
      await api.logout();
    } catch {
      /* ignore */
    }
    state.user = null;
    state.drawerInstanceId = null;
    stopPolling();
    toast('Signed out.', 'info');
    render();
  };

  renderMainBody();
  renderDrawer();
}

async function init() {
  applyTheme(theme);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.drawerInstanceId) {
        state.drawerInstanceId = null;
        renderDrawer();
      } else if (state.sidebarOpen) {
        state.sidebarOpen = false;
        document.getElementById('sidebar')?.classList.remove('open');
        document.getElementById('sidebar-backdrop')?.classList.remove('open');
        document.getElementById('mobile-menu-btn')?.setAttribute('aria-expanded', 'false');
        syncScrollLock();
      }
    }
  });
  try {
    const me = await api.me();
    state.user = me.user;
    state.mode = me.mode || 'demo';
    state.baseMode = me.baseMode || state.mode;
    state.isDemoOverride = Boolean(me.isDemoOverride);
    state.ampConfigured = Boolean(me.ampConfigured || state.baseMode === 'live');
    state.ampStatus = me.ampStatus || 'unconfigured';
    if (state.user) {
      await refreshInstances();
      startPolling();
    }
  } catch {
    state.user = null;
  }
  render();
}

init();

