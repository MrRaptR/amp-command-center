import { api } from '../api.js';
import { icon } from '../icons.js';
import { esc, state, isAdmin, formatRelative, toast } from '../state.js';
import { confirmDialog, openUserModal, openReviewRequestModal } from '../modals.js';

export async function loadAccountsData() {
  if (!isAdmin()) return;
  try {
    const [uRes, aRes, rRes] = await Promise.all([api.getUsers(), api.getAudit(100), api.getRequests()]);
    state.accounts.users = uRes.users || [];
    state.accounts.audit = aRes.entries || [];
    state.requests.items = rRes.requests || [];
    state.requests.pendingCount = Number(rRes.pendingCount || 0);
  } catch (err) {
    toast(err.message, 'error');
  }
}

export function renderAccounts(container, { onRerender }) {
  if (!isAdmin()) {
    container.innerHTML = `<div class="empty-state">${icon('shield', 'icon-lg')}<p>Only Administrator accounts can manage editorial users and audit logs.</p></div>`;
    return;
  }

  const users = state.accounts.users;
  const audit = state.accounts.audit;
  const requests = state.requests.items || [];
  const pendingCount = state.requests.pendingCount || 0;
  const sub = state.accounts.subTab;

  const instanceNameMap = new Map(state.instances.map((i) => [i.id, i.name]));

  const usersTableHtml = `
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>Account</th>
            <th>Role</th>
            <th>Status</th>
            <th>Instance Scope</th>
            <th>File &amp; Control Perms</th>
            <th>Last Login</th>
            <th style="text-align:right">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${users
            .map((u) => {
              const scopeText =
                u.role === 'admin' || u.allowedInstances?.includes('*')
                  ? 'All Instances'
                  : u.allowedInstances?.length
                    ? u.allowedInstances.map((id) => instanceNameMap.get(id) || id).slice(0, 2).join(', ') +
                      (u.allowedInstances.length > 2 ? ` +${u.allowedInstances.length - 2}` : '')
                    : 'None';
              const perms = u.permissions || [];
              const fileBadge = perms.includes('files:write')
                ? `<span class="badge badge-running">File Edit</span>`
                : perms.includes('files:read')
                  ? `<span class="badge badge-neutral">File Read</span>`
                  : '';
              const powerBadge = perms.includes('instances:power')
                ? `<span class="badge badge-info">Power</span>`
                : '';
              const delBadge = perms.includes('files:delete')
                ? `<span class="badge badge-starting">Delete</span>`
                : '';
              const roleCls = u.role === 'admin' ? 'badge-indigo' : u.role === 'editor' ? 'badge-info' : 'badge-neutral';
              return `
                <tr>
                  <td>
                    <strong>${esc(u.displayName)}</strong>
                    <br><span class="mono" style="font-size:0.74rem;color:var(--text-muted)">${esc(u.username)}${u.email ? ` • ${esc(u.email)}` : ''}</span>
                  </td>
                  <td><span class="badge ${roleCls}" style="text-transform:capitalize">${esc(u.role)}</span></td>
                  <td>${u.active ? `<span class="badge badge-running">Active</span>` : `<span class="badge badge-stopped">Suspended</span>`}</td>
                  <td style="max-width:210px;font-size:0.81rem">${esc(scopeText)}</td>
                  <td><div style="display:flex;gap:4px;flex-wrap:wrap">${fileBadge}${powerBadge}${delBadge || (!fileBadge && !powerBadge ? '<span style="color:var(--text-muted)">None</span>' : '')}</div></td>
                  <td style="font-size:0.79rem;color:var(--text-secondary)">${esc(formatRelative(u.lastLoginAt))}</td>
                  <td style="text-align:right;white-space:nowrap">
                    <button type="button" class="btn btn-sm" data-edit-user="${esc(u.id)}">${icon('edit', 'icon-sm')} Edit</button>
                    ${u.id !== state.user.id ? `<button type="button" class="btn btn-sm btn-danger" data-del-user="${esc(u.id)}" data-del-name="${esc(u.username)}" aria-label="Delete ${esc(u.username)}">${icon('trash', 'icon-sm')}</button>` : ''}
                  </td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  const auditHtml = `
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>Time</th>
            <th>Actor</th>
            <th>Action</th>
            <th>Target</th>
            <th>Details</th>
            <th>Mode</th>
          </tr>
        </thead>
        <tbody>
          ${audit
            .map(
              (a) => `
              <tr>
                <td class="tabular" style="white-space:nowrap;font-size:0.78rem;color:var(--text-secondary)">${esc(new Date(a.timestamp).toLocaleString())}</td>
                <td class="mono" style="font-size:0.79rem">${esc(a.actor)}</td>
                <td><span class="badge badge-neutral">${esc(a.action)}</span></td>
                <td class="mono" style="font-size:0.78rem">${esc(a.target)}</td>
                <td style="font-size:0.81rem">${esc(a.detail)}</td>
                <td><span class="badge ${a.mode === 'live' ? 'badge-running' : 'badge-info'}">${esc(a.mode)}</span></td>
              </tr>`
            )
            .join('') || `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:24px">No audit entries yet.</td></tr>`}
        </tbody>
      </table>
    </div>
  `;

  const requestsHtml = `
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>Type</th>
            <th>Requester</th>
            <th>Details</th>
            <th>Status</th>
            <th>Submitted</th>
            <th style="text-align:right">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${requests
            .map((r) => {
              const isInst = r.type === 'create_instance';
              const typeBadge = isInst
                ? `<span class="badge badge-indigo">Create Instance</span>`
                : `<span class="badge badge-info">Editor Upgrade</span>`;
              const statusCls = r.status === 'approved' ? 'badge-running' : r.status === 'denied' ? 'badge-stopped' : 'badge-starting';
              const summary = isInst
                ? `<strong>${esc(r.payload?.friendlyName || 'Game Server')}</strong><br><span style="font-size:0.75rem;color:var(--text-muted)">${esc(r.payload?.gameName || r.payload?.appId)}${r.payload?.subdomain ? ` • <code class="mono">${esc(r.payload.subdomain)}.domain.com</code>` : ''}</span>${r.payload?.reason ? `<br><span style="font-size:0.76rem;color:var(--text-secondary)">${esc(r.payload.reason)}</span>` : ''}`
                : `${esc(r.payload?.reason || 'Requesting editorial access.')}`;
              return `
                <tr>
                  <td>${typeBadge}</td>
                  <td><strong>${esc(r.requesterName)}</strong><br><span class="mono" style="font-size:0.74rem;color:var(--text-muted)">${esc(r.requesterUsername)}</span></td>
                  <td style="max-width:340px;font-size:0.81rem">${summary}${r.adminNote ? `<br><span style="font-size:0.75rem;color:var(--accent)">Note: ${esc(r.adminNote)}</span>` : ''}</td>
                  <td><span class="badge ${statusCls}" style="text-transform:capitalize">${esc(r.status)}</span></td>
                  <td style="font-size:0.78rem;color:var(--text-secondary);white-space:nowrap">${esc(formatRelative(r.createdAt))}</td>
                  <td style="text-align:right;white-space:nowrap">
                    ${
                      r.status === 'pending'
                        ? `<button type="button" class="btn btn-sm btn-primary" data-review-req="${esc(r.id)}">Review</button>`
                        : `<span style="font-size:0.75rem;color:var(--text-muted)">${esc(r.reviewedBy || 'Done')}</span>`
                    }
                  </td>
                </tr>
              `;
            })
            .join('') || `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:26px">No pending or past requests yet.</td></tr>`}
        </tbody>
      </table>
    </div>
  `;

  container.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-top"><span>Total Accounts</span><span class="kpi-ico">${icon('users', 'icon-sm')}</span></div>
        <div class="kpi-val">${users.length}</div>
        <div class="kpi-foot">${users.filter((u) => u.active).length} active</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top"><span>Editorial Accounts</span><span class="kpi-ico ok">${icon('edit', 'icon-sm')}</span></div>
        <div class="kpi-val">${users.filter((u) => u.role === 'editor').length}</div>
        <div class="kpi-foot">Scoped instance &amp; file editors</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top"><span>Pending Requests</span><span class="kpi-ico ${pendingCount ? 'warn' : 'indigo'}">${icon('activity', 'icon-sm')}</span></div>
        <div class="kpi-val">${pendingCount}</div>
        <div class="kpi-foot">${requests.length} total submitted</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top"><span>Audit Events</span><span class="kpi-ico warn">${icon('shield', 'icon-sm')}</span></div>
        <div class="kpi-val">${audit.length}</div>
        <div class="kpi-foot">Recent tracked actions</div>
      </div>
    </div>

    <div class="toolbar">
      <div class="seg-control" role="tablist" aria-label="Accounts sections">
        <button type="button" class="seg-btn ${sub === 'users' ? 'active' : ''}" data-subtab="users">User Accounts</button>
        <button type="button" class="seg-btn ${sub === 'requests' ? 'active' : ''}" data-subtab="requests">Requests${pendingCount ? ` (${pendingCount})` : ''}</button>
        <button type="button" class="seg-btn ${sub === 'audit' ? 'active' : ''}" data-subtab="audit">Audit Log</button>
      </div>
      <div class="toolbar-group">
        <button class="btn btn-sm" id="acc-refresh-btn" type="button">${icon('refresh', 'icon-sm')} Refresh</button>
        <button class="btn btn-sm btn-primary" id="acc-create-btn" type="button">${icon('plus', 'icon-sm')} Create Account</button>
      </div>
    </div>

    ${sub === 'users' ? usersTableHtml : sub === 'requests' ? requestsHtml : auditHtml}
  `;

  container.querySelectorAll('[data-review-req]').forEach((btn) => {
    btn.onclick = () => {
      const target = requests.find((r) => r.id === btn.dataset.reviewReq);
      if (!target) return;
      openReviewRequestModal(target, {
        instances: state.instances,
        onReviewed: async () => {
          await loadAccountsData();
          onRerender();
        },
      });
    };
  });

  container.querySelectorAll('[data-subtab]').forEach((btn) => {
    btn.onclick = () => {
      state.accounts.subTab = btn.dataset.subtab;
      onRerender();
    };
  });

  container.querySelector('#acc-refresh-btn').onclick = async () => {
    await loadAccountsData();
    onRerender();
  };

  container.querySelector('#acc-create-btn').onclick = () => {
    openUserModal({
      user: null,
      instances: state.instances,
      onSaved: async () => {
        await loadAccountsData();
        onRerender();
      },
    });
  };

  container.querySelectorAll('[data-edit-user]').forEach((btn) => {
    btn.onclick = () => {
      const target = users.find((u) => u.id === btn.dataset.editUser);
      if (!target) return;
      openUserModal({
        user: target,
        instances: state.instances,
        onSaved: async () => {
          await loadAccountsData();
          onRerender();
        },
      });
    };
  });

  container.querySelectorAll('[data-del-user]').forEach((btn) => {
    btn.onclick = async () => {
      const ok = await confirmDialog({
        title: `Delete account "${btn.dataset.delName}"?`,
        message: 'This user will immediately lose access to all AMP instances and files.',
        confirmText: 'Delete Account',
        danger: true,
      });
      if (!ok) return;
      try {
        await api.deleteUser(btn.dataset.delUser);
        toast(`Deleted "${btn.dataset.delName}".`, 'ok');
        await loadAccountsData();
        onRerender();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });
}
