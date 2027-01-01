import { api } from '../api.js';
import { icon } from '../icons.js';
import {
  esc,
  state,
  hasPerm,
  isAdmin,
  formatUptime,
  formatDiskValue,
  formatTime,
  statusBadge,
  meterClass,
  toast,
} from '../state.js';
import { confirmDialog, openCreateInstanceModal, openEditorUpgradeModal, openDeleteInstanceModal } from '../modals.js';

function copyAddrBtn(inst) {
  const addr = inst.joinAddress || inst.endpoint;
  return `<button type="button" class="copy-addr" data-copy-addr="${esc(addr)}" title="Copy join address">${esc(addr)} ${icon('copy', 'icon-sm')}</button>`;
}

function bindCopyButtons(root) {
  root.querySelectorAll('[data-copy-addr]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const addr = btn.dataset.copyAddr;
      navigator.clipboard?.writeText(addr)
        .then(() => toast(`Copied ${addr}`, 'ok'))
        .catch(() => toast('Could not copy address.', 'error'));
    };
  });
}

function getFilteredInstances() {
  const { query, status } = state.instanceFilter;
  const q = query.trim().toLowerCase();
  return state.instances.filter((inst) => {
    if (status !== 'all' && inst.status !== status) return false;
    if (!q) return true;
    return (
      inst.name.toLowerCase().includes(q) ||
      inst.module.toLowerCase().includes(q) ||
      (inst.joinAddress || inst.endpoint).toLowerCase().includes(q) ||
      inst.endpoint.toLowerCase().includes(q) ||
      inst.target.toLowerCase().includes(q)
    );
  });
}

export function renderInstances(container, { onRefresh, onOpenFiles, onOpenPlugins, onOpenAnalytics, onOpenDrawer }) {
  const all = state.instances;
  const filtered = getFilteredInstances();
  const runningCount = all.filter((i) => i.status === 'running' || i.status === 'starting' || i.status === 'sleeping').length;
  const totalPlayers = all.reduce((s, i) => s + i.playersOnline, 0);
  const totalPlayersMax = all.reduce((s, i) => s + i.playersMax, 0);
  const memUsedGb = (all.reduce((s, i) => s + i.memoryUsedMb, 0) / 1024).toFixed(1);
  const memMaxGb = (all.reduce((s, i) => s + i.memoryTotalMb, 0) / 1024).toFixed(1);
  const canPower = hasPerm('instances:power');
  const canFiles = hasPerm('files:read');
  const canAnalytics = hasPerm('analytics:view');

  const cardsHtml = filtered.length
    ? filtered
        .map((inst) => {
          const isUp = inst.status === 'running' || inst.status === 'starting';
          return `
            <article class="inst-card">
              <div class="inst-head">
                <div style="min-width:0">
                  <h3 class="inst-title">${esc(inst.name)}</h3>
                  <div class="inst-meta">
                    <span class="badge badge-indigo">${esc(inst.module)}</span>
                    ${copyAddrBtn(inst)}
                  </div>
                </div>
                ${statusBadge(inst.status)}
              </div>

              <div class="inst-metrics">
                <div class="metric-item">
                  <div class="metric-label"><span>CPU</span><strong>${inst.cpuPercent}%</strong></div>
                  <div class="meter"><div class="meter-fill ${meterClass(inst.cpuPercent)}" style="width:${Math.min(100, inst.cpuPercent)}%"></div></div>
                </div>
                <div class="metric-item">
                  <div class="metric-label"><span>RAM</span><strong>${(inst.memoryUsedMb / 1024).toFixed(1)} / ${(inst.memoryTotalMb / 1024).toFixed(0)} GB</strong></div>
                  <div class="meter"><div class="meter-fill ${meterClass(inst.memoryPercent)}" style="width:${Math.min(100, inst.memoryPercent)}%"></div></div>
                </div>
                <div class="metric-item">
                  <div class="metric-label"><span>Players</span><strong>${inst.playersOnline} / ${inst.playersMax}</strong></div>
                  <div class="meter"><div class="meter-fill" style="width:${inst.playersMax ? Math.min(100, (inst.playersOnline / inst.playersMax) * 100) : 0}%"></div></div>
                </div>
                <div class="metric-item">
                  <div class="metric-label"><span>Uptime / Disk</span><strong>${formatUptime(inst.uptimeSeconds, inst.status)} • ${formatDiskValue(inst.diskUsedGb)}</strong></div>
                  <span style="font-size:0.73rem;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(inst.target)} • v${esc(inst.version)}">${esc(inst.target)} • v${esc(inst.version)}</span>
                </div>
              </div>

              <div class="inst-foot">
                <div class="toolbar-group">
                  <button class="btn btn-sm" type="button" data-open-console="${esc(inst.id)}">${icon('terminal', 'icon-sm')} Console</button>
                  ${canFiles ? `<button class="btn btn-sm" type="button" data-open-files="${esc(inst.id)}">${icon('folder', 'icon-sm')} Files</button>` : ''}
                  ${canFiles && /minecraft|conan|ark|zomboid|garry|gmod|dayz|arma|rust|7\s*days|space\s*engineers|unturned|terraria|tmodloader|starve|barotrauma|squad|rimworld|valheim/i.test(`${inst.name} ${inst.module}`) && onOpenPlugins ? `<button class="btn btn-sm" type="button" data-open-plugins="${esc(inst.id)}" title="Browse & install plugins/mods">${icon('puzzle', 'icon-sm')}</button>` : ''}
                  ${canAnalytics ? `<button class="btn btn-sm btn-ghost" type="button" data-open-analytics="${esc(inst.id)}" aria-label="Analytics for ${esc(inst.name)}">${icon('chart', 'icon-sm')}</button>` : ''}
                </div>
                ${
                  canPower
                    ? `<div class="toolbar-group">
                        ${
                          isUp
                            ? `<button class="btn btn-sm btn-warn" type="button" data-power="restart" data-id="${esc(inst.id)}" title="Restart">${icon('refresh', 'icon-sm')}</button>
                               <button class="btn btn-sm btn-danger" type="button" data-power="stop" data-id="${esc(inst.id)}" title="Stop">${icon('stop', 'icon-sm')}</button>`
                            : `<button class="btn btn-sm btn-ok" type="button" data-power="start" data-id="${esc(inst.id)}" title="Start">${icon('play', 'icon-sm')} Start</button>`
                        }
                        ${isAdmin() ? `<button class="btn btn-sm btn-ghost" type="button" style="color:var(--danger)" data-delete-inst="${esc(inst.id)}" title="Delete Instance" aria-label="Delete ${esc(inst.name)}">${icon('trash', 'icon-sm')}</button>` : ''}
                      </div>`
                    : `<span class="badge badge-neutral">${icon('lock', 'icon-sm')} View Only</span>`
                }
              </div>
            </article>
          `;
        })
        .join('')
    : `<div class="empty-state" style="grid-column:1/-1">
        <p style="margin:0 0 6px;font-weight:600;color:var(--text)">No matching instances</p>
        <p style="margin:0">${all.length === 0 ? 'Ask an administrator to assign instances to your account.' : 'Try clearing your search or status filter.'}</p>
      </div>`;

  const tableHtml = `
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>Instance</th>
            <th>Status</th>
            <th>Module</th>
            <th>CPU</th>
            <th>Memory</th>
            <th>Players</th>
            <th>Uptime</th>
            <th style="text-align:right">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${filtered
            .map((inst) => {
              const isUp = inst.status === 'running' || inst.status === 'starting';
              return `
                <tr>
                  <td><strong>${esc(inst.name)}</strong><br><span style="font-size:0.74rem">${copyAddrBtn(inst)}</span></td>
                  <td>${statusBadge(inst.status)}</td>
                  <td><span class="badge badge-indigo">${esc(inst.module)}</span></td>
                  <td class="tabular">${inst.cpuPercent}%</td>
                  <td class="tabular">${(inst.memoryUsedMb / 1024).toFixed(1)} / ${(inst.memoryTotalMb / 1024).toFixed(0)} GB</td>
                  <td class="tabular">${inst.playersOnline} / ${inst.playersMax}</td>
                  <td class="tabular">${formatUptime(inst.uptimeSeconds, inst.status)}</td>
                  <td style="text-align:right;white-space:nowrap">
                    <button class="btn btn-sm" data-open-console="${esc(inst.id)}" aria-label="Console for ${esc(inst.name)}">${icon('terminal', 'icon-sm')}</button>
                    ${canFiles ? `<button class="btn btn-sm" data-open-files="${esc(inst.id)}" aria-label="Files for ${esc(inst.name)}">${icon('folder', 'icon-sm')}</button>` : ''}
                    ${canPower ? (isUp
                      ? `<button class="btn btn-sm btn-warn" data-power="restart" data-id="${esc(inst.id)}" aria-label="Restart ${esc(inst.name)}">${icon('refresh', 'icon-sm')}</button>
                         <button class="btn btn-sm btn-danger" data-power="stop" data-id="${esc(inst.id)}" aria-label="Stop ${esc(inst.name)}">${icon('stop', 'icon-sm')}</button>`
                      : `<button class="btn btn-sm btn-ok" data-power="start" data-id="${esc(inst.id)}" aria-label="Start ${esc(inst.name)}">${icon('play', 'icon-sm')}</button>`) : ''}
                    ${isAdmin() ? `<button class="btn btn-sm btn-ghost" style="color:var(--danger)" data-delete-inst="${esc(inst.id)}" title="Delete Instance" aria-label="Delete ${esc(inst.name)}">${icon('trash', 'icon-sm')}</button>` : ''}
                  </td>
                </tr>
              `;
            })
            .join('') || `<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:28px">No matching instances.</td></tr>`}
        </tbody>
      </table>
    </div>
  `;

  container.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-top"><span>Active Instances</span><span class="kpi-ico ok">${icon('server', 'icon-sm')}</span></div>
        <div class="kpi-val">${runningCount} / ${all.length}</div>
        <div class="kpi-foot">${all.length - runningCount} offline or idle</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top"><span>Players Online</span><span class="kpi-ico">${icon('users', 'icon-sm')}</span></div>
        <div class="kpi-val">${totalPlayers}</div>
        <div class="kpi-foot">${totalPlayersMax} total capacity</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top"><span>Memory Allocated</span><span class="kpi-ico indigo">${icon('cpu', 'icon-sm')}</span></div>
        <div class="kpi-val">${memUsedGb} GB</div>
        <div class="kpi-foot">of ${memMaxGb} GB pool</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top"><span>Access Scope</span><span class="kpi-ico warn">${icon('shield', 'icon-sm')}</span></div>
        <div class="kpi-val" style="text-transform:capitalize">${esc(state.user.role)}</div>
        <div class="kpi-foot">${hasPerm('files:write') ? 'Editorial file access enabled' : 'Read-only file access'}</div>
      </div>
    </div>

    <div class="toolbar">
      <div class="toolbar-group">
        <div class="search-box">
          ${icon('search', 'icon-sm')}
          <input class="input" id="inst-search" type="search" enterkeyhint="search" autocapitalize="none" spellcheck="false" value="${esc(state.instanceFilter.query)}" placeholder="Filter by name, game, node..." aria-label="Filter instances" />
        </div>
        <div class="seg-control" role="group" aria-label="Filter by status">
          ${['all', 'running', 'sleeping', 'starting', 'stopped']
            .map(
              (st) => `<button type="button" class="seg-btn ${state.instanceFilter.status === st ? 'active' : ''}" data-status-filter="${st}">${st[0].toUpperCase() + st.slice(1)}</button>`
            )
            .join('')}
        </div>
      </div>
      <div class="toolbar-group">
        <div class="seg-control" role="group" aria-label="View layout">
          <button type="button" class="seg-btn ${state.instanceFilter.view === 'grid' ? 'active' : ''}" data-view="grid" aria-label="Grid view">${icon('grid', 'icon-sm')}</button>
          <button type="button" class="seg-btn ${state.instanceFilter.view === 'table' ? 'active' : ''}" data-view="table" aria-label="Table view">${icon('list', 'icon-sm')}</button>
        </div>
        <button class="btn btn-sm" id="inst-refresh-btn" type="button">${icon('refresh', 'icon-sm')} Refresh</button>
        ${
          isAdmin()
            ? `<button class="btn btn-sm btn-primary" id="inst-create-btn" type="button">${icon('plus', 'icon-sm')} Create Instance</button>`
            : state.user?.role === 'editor'
              ? `<button class="btn btn-sm btn-primary" id="inst-request-btn" type="button">${icon('plus', 'icon-sm')} Request Instance</button>`
              : `<button class="btn btn-sm btn-primary" id="inst-upgrade-btn" type="button">${icon('edit', 'icon-sm')} Request Editor Access</button>`
        }
      </div>
    </div>

    ${state.instanceFilter.view === 'grid' ? `<div class="instance-grid">${cardsHtml}</div>` : tableHtml}
  `;

  container.querySelector('#inst-search').oninput = (e) => {
    state.instanceFilter.query = e.target.value;
    renderInstances(container, { onRefresh, onOpenFiles, onOpenPlugins, onOpenAnalytics, onOpenDrawer });
    const nextInput = container.querySelector('#inst-search');
    if (nextInput) {
      nextInput.focus();
      nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length);
    }
  };

  container.querySelectorAll('[data-status-filter]').forEach((btn) => {
    btn.onclick = () => {
      state.instanceFilter.status = btn.dataset.statusFilter;
      renderInstances(container, { onRefresh, onOpenFiles, onOpenPlugins, onOpenAnalytics, onOpenDrawer });
    };
  });

  container.querySelectorAll('[data-view]').forEach((btn) => {
    btn.onclick = () => {
      state.instanceFilter.view = btn.dataset.view;
      renderInstances(container, { onRefresh, onOpenFiles, onOpenPlugins, onOpenAnalytics, onOpenDrawer });
    };
  });

  container.querySelector('#inst-refresh-btn').onclick = onRefresh;
  container.querySelector('#inst-create-btn')?.addEventListener('click', () => {
    openCreateInstanceModal({
      onCreated: () => {
        setTimeout(() => onRefresh(), 3000);
        setTimeout(() => onRefresh(), 12000);
      },
    });
  });
  container.querySelector('#inst-request-btn')?.addEventListener('click', () => {
    openCreateInstanceModal({
      requestMode: true,
      onCreated: () => onRefresh(),
    });
  });
  container.querySelector('#inst-upgrade-btn')?.addEventListener('click', () => {
    openEditorUpgradeModal({
      onSubmitted: () => onRefresh(),
    });
  });
  bindCopyButtons(container);

  container.querySelectorAll('[data-open-console]').forEach((btn) => {
    btn.onclick = () => onOpenDrawer(btn.dataset.openConsole);
  });
  container.querySelectorAll('[data-open-files]').forEach((btn) => {
    btn.onclick = () => onOpenFiles(btn.dataset.openFiles);
  });
  container.querySelectorAll('[data-open-plugins]').forEach((btn) => {
    btn.onclick = () => onOpenPlugins && onOpenPlugins(btn.dataset.openPlugins);
  });
  container.querySelectorAll('[data-open-analytics]').forEach((btn) => {
    btn.onclick = () => onOpenAnalytics(btn.dataset.openAnalytics);
  });

  container.querySelectorAll('[data-delete-inst]').forEach((btn) => {
    btn.onclick = () => {
      const inst = state.instances.find((i) => i.id === btn.dataset.deleteInst);
      if (!inst) return;
      openDeleteInstanceModal(inst, {
        onDeleted: () => onRefresh(),
      });
    };
  });

  container.querySelectorAll('[data-power]').forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.id;
      const action = btn.dataset.power;
      const inst = state.instances.find((i) => i.id === id);
      if (action === 'stop') {
        const ok = await confirmDialog({
          title: `Stop ${inst?.name || 'instance'}?`,
          message: 'Active players will be disconnected while the server shuts down gracefully.',
          confirmText: 'Stop Instance',
          danger: true,
        });
        if (!ok) return;
      }
      btn.disabled = true;
      try {
        await api.powerAction(id, action);
        toast(`Sent ${action.toUpperCase()} command to ${inst?.name || id}.`, 'ok');
        await onRefresh();
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    };
  });
}

export function renderConsoleDrawer(root, { onClose, onRefreshInstances }) {
  if (!state.drawerInstanceId) {
    root.innerHTML = '';
    return;
  }
  const inst = state.instances.find((i) => i.id === state.drawerInstanceId);
  if (!inst) {
    state.drawerInstanceId = null;
    root.innerHTML = '';
    return;
  }
  const canCmd = hasPerm('instances:console');
  const lines = state.consoleEntries
    .map(
      (e) => `<div class="log-line">
        <span class="log-ts">${esc(formatTime(e.ts))}</span>
        <span class="log-src">[${esc(e.source)}]</span>
        <span class="log-${esc(e.level || 'info')}">${esc(e.message)}</span>
      </div>`
    )
    .join('');

  root.innerHTML = `
    <div class="drawer-backdrop" id="drawer-bg">
      <aside class="drawer" role="dialog" aria-label="Instance Console">
        <div class="drawer-head">
          <div style="min-width:0;flex:1">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <h2 style="margin:0;font-size:1.05rem">${esc(inst.name)}</h2>
              ${statusBadge(inst.status)}
            </div>
            <div style="font-size:0.76rem;color:var(--text-muted);margin-top:2px;overflow-wrap:anywhere" class="mono">${copyAddrBtn(inst)} • CPU ${inst.cpuPercent}% • RAM ${(inst.memoryUsedMb / 1024).toFixed(1)} GB</div>
          </div>
          <button class="btn btn-ghost btn-icon" id="drawer-close" type="button" aria-label="Close console">${icon('close')}</button>
        </div>
        <div class="drawer-body">
          <div class="console-box" id="console-scroll">${lines || '<span style="color:#64748b">No console entries yet.</span>'}</div>
          ${
            canCmd
              ? `<form class="console-form" id="console-send-form">
                  <input class="input mono" id="console-cmd-input" style="min-width:0;flex:1" placeholder="Send command (e.g. status, say Hello!)" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="send" />
                  <button class="btn btn-primary" type="submit">Send</button>
                </form>`
              : `<div class="badge badge-neutral" style="align-self:flex-start">${icon('lock', 'icon-sm')} Read-only console access</div>`
          }
        </div>
      </aside>
    </div>
  `;

  const scroller = root.querySelector('#console-scroll');
  if (scroller) scroller.scrollTop = scroller.scrollHeight;

  root.querySelector('#drawer-close').onclick = onClose;
  bindCopyButtons(root);
  root.querySelector('#drawer-bg').onclick = (e) => {
    if (e.target.id === 'drawer-bg') onClose();
  };

  const form = root.querySelector('#console-send-form');
  if (form) {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const input = root.querySelector('#console-cmd-input');
      const msg = input.value.trim();
      if (!msg) return;
      input.value = '';
      try {
        await api.sendConsole(inst.id, msg);
        const res = await api.getConsole(inst.id);
        state.consoleEntries = res.entries || [];
        renderConsoleDrawer(root, { onClose, onRefreshInstances });
        root.querySelector('#console-cmd-input')?.focus();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }
}
