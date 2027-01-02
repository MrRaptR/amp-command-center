import { api } from './api.js';
import { icon } from './icons.js';
import { esc, state, PERMISSION_LABELS, toast } from './state.js';

function getDialog() {
  return document.getElementById('app-dialog');
}

export function openModal({ title, bodyHtml, footHtml = '', width = '560px', onMount = null }) {
  const dlg = getDialog();
  if (!dlg) return;
  dlg.style.width = `min(${width}, calc(100vw - 24px))`;
  dlg.innerHTML = `
    <div class="modal-head">
      <h2>${esc(title)}</h2>
      <button class="btn btn-ghost btn-icon" type="button" data-close-modal aria-label="Close dialog">${icon('close')}</button>
    </div>
    <div class="modal-body">${bodyHtml}</div>
    ${footHtml ? `<div class="modal-foot">${footHtml}</div>` : ''}
  `;
  dlg.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.onclick = () => dlg.close();
  });
  dlg.onclick = (e) => {
    if (e.target === dlg) dlg.close();
  };
  if (typeof onMount === 'function') onMount(dlg);
  if (!dlg.open) dlg.showModal();
  return dlg;
}

export function closeModal() {
  const dlg = getDialog();
  if (dlg?.open) dlg.close();
}

export function confirmDialog({ title, message, confirmText = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let resolved = false;
    const dlg = openModal({
      title,
      width: '440px',
      bodyHtml: `<p style="margin:0;color:var(--text-secondary)">${esc(message)}</p>`,
      footHtml: `
        <button type="button" class="btn" data-close-modal>Cancel</button>
        <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="modal-confirm-btn">${esc(confirmText)}</button>
      `,
      onMount: (d) => {
        d.querySelector('#modal-confirm-btn').onclick = () => {
          resolved = true;
          d.close();
          resolve(true);
        };
      },
    });
    dlg.onclose = () => {
      if (!resolved) resolve(false);
    };
  });
}

export function promptDialog({ title, label, placeholder = '', defaultValue = '', confirmText = 'Create' }) {
  return new Promise((resolve) => {
    let resolved = false;
    const dlg = openModal({
      title,
      width: '440px',
      bodyHtml: `
        <form id="prompt-form">
          <div class="field" style="margin-bottom:0">
            <label for="prompt-input">${esc(label)}</label>
            <input class="input" id="prompt-input" value="${esc(defaultValue)}" placeholder="${esc(placeholder)}" required autocomplete="off" />
          </div>
        </form>
      `,
      footHtml: `
        <button type="button" class="btn" data-close-modal>Cancel</button>
        <button type="submit" form="prompt-form" class="btn btn-primary">${esc(confirmText)}</button>
      `,
      onMount: (d) => {
        const input = d.querySelector('#prompt-input');
        setTimeout(() => { input?.focus(); input?.select(); }, 30);
        d.querySelector('#prompt-form').onsubmit = (e) => {
          e.preventDefault();
          const val = input.value.trim();
          if (!val) return;
          resolved = true;
          d.close();
          resolve(val);
        };
      },
    });
    dlg.onclose = () => {
      if (!resolved) resolve(null);
    };
  });
}

export async function openAmpConfigModal(onSaved) {
  let cfg;
  try {
    cfg = await api.getAmpConfig();
  } catch (err) {
    toast(err.message, 'error');
    return;
  }

  openModal({
    title: 'AMP Webserver Connection',
    width: '560px',
    bodyHtml: `
      <div id="amp-cfg-error" class="form-error" style="display:none"></div>
      <div id="amp-cfg-status" class="badge badge-neutral" style="margin-bottom:14px">
        Current mode: ${esc(cfg.mode.toUpperCase())} ${cfg.lastStatus === 'connected' ? '• Live Connected' : ''}
      </div>
      <form id="amp-cfg-form">
        <div class="field">
          <label for="amp-url">AMP ADS Webserver URL</label>
          <input class="input" id="amp-url" type="url" value="${esc(cfg.baseUrl)}" placeholder="https://domain.com" />
        </div>
        <div class="field-row">
          <div class="field">
            <label for="amp-user">AMP API Username</label>
            <input class="input" id="amp-user" value="${esc(cfg.username)}" placeholder="admin" autocomplete="off" />
          </div>
          <div class="field">
            <label for="amp-pass">AMP Password ${cfg.hasPassword ? '(saved — leave blank to keep)' : ''}</label>
            <input class="input" id="amp-pass" type="password" placeholder="${cfg.hasPassword ? '••••••••' : 'Enter password'}" autocomplete="new-password" />
          </div>
        </div>
        <div class="field">
          <label for="amp-2fa">2FA Token (optional, for connection test)</label>
          <input class="input" id="amp-2fa" placeholder="6-digit authenticator code if enabled" autocomplete="off" />
        </div>
        <label class="check-item">
          <input type="checkbox" id="amp-tls" ${cfg.allowInsecureTls ? 'checked' : ''} />
          <span>Allow self-signed TLS certificates (LAN / homelab AMP panels)</span>
        </label>
      </form>
      <p style="font-size:0.78rem;color:var(--text-muted);margin:14px 0 0">
        Credentials are kept strictly on the backend server. Editor and Viewer accounts never see your AMP password or session token. Use the <strong>Live / Demo</strong> slider toggle in the top-right bar to test in Demo Sandbox without affecting live servers or other users.
      </p>
    `,
    footHtml: `
      <button type="button" class="btn" id="amp-test-btn">${icon('plug', 'icon-sm')} Test Connection</button>
      <button type="button" class="btn" data-close-modal>Cancel</button>
      <button type="submit" form="amp-cfg-form" class="btn btn-primary">Save Settings</button>
    `,
    onMount: (d) => {
      const errBox = d.querySelector('#amp-cfg-error');
      const statusBadgeEl = d.querySelector('#amp-cfg-status');
      const showErr = (msg) => {
        errBox.textContent = msg;
        errBox.style.display = 'block';
      };

      d.querySelector('#amp-test-btn').onclick = async () => {
        errBox.style.display = 'none';
        const btn = d.querySelector('#amp-test-btn');
        btn.disabled = true;
        btn.textContent = 'Testing...';
        try {
          const res = await api.testAmpConfig({
            baseUrl: d.querySelector('#amp-url').value.trim(),
            username: d.querySelector('#amp-user').value.trim(),
            password: d.querySelector('#amp-pass').value,
            twoFactorToken: d.querySelector('#amp-2fa').value.trim(),
            allowInsecureTls: d.querySelector('#amp-tls').checked,
          });
          statusBadgeEl.className = 'badge badge-running';
          statusBadgeEl.textContent = `Connected! Found ${res.instances} instances across ${res.targets} target(s).`;
          toast('Live AMP connection verified!', 'ok');
        } catch (err) {
          showErr(err.message);
        } finally {
          btn.disabled = false;
          btn.innerHTML = `${icon('plug', 'icon-sm')} Test Connection`;
        }
      };

      d.querySelector('#amp-cfg-form').onsubmit = async (e) => {
        e.preventDefault();
        errBox.style.display = 'none';
        try {
          const baseUrl = d.querySelector('#amp-url').value.trim();
          const username = d.querySelector('#amp-user').value.trim();
          const mode = baseUrl && username ? 'live' : (cfg.mode || 'demo');
          const updated = await api.saveAmpConfig({
            mode,
            baseUrl,
            username,
            password: d.querySelector('#amp-pass').value,
            allowInsecureTls: d.querySelector('#amp-tls').checked,
          });
          state.baseMode = updated.mode;
          state.ampConfigured = Boolean(baseUrl && username);
          state.ampStatus = updated.lastStatus;
          if (!state.isDemoOverride) state.mode = updated.mode;
          toast(`Saved AMP settings (${updated.mode.toUpperCase()} mode).`, 'ok');
          d.close();
          if (onSaved) onSaved(updated);
        } catch (err) {
          showErr(err.message);
        }
      };
    },
  });
}

export function openPasswordModal() {
  openModal({
    title: 'Change Password',
    width: '440px',
    bodyHtml: `
      <div id="pw-error" class="form-error" style="display:none"></div>
      <form id="pw-form">
        <div class="field">
          <label for="pw-cur">Current Password</label>
          <input class="input" id="pw-cur" type="password" required autocomplete="current-password" />
        </div>
        <div class="field">
          <label for="pw-new">New Password (min 6 chars)</label>
          <input class="input" id="pw-new" type="password" minlength="6" required autocomplete="new-password" />
        </div>
      </form>
    `,
    footHtml: `
      <button type="button" class="btn" data-close-modal>Cancel</button>
      <button type="submit" form="pw-form" class="btn btn-primary">Update Password</button>
    `,
    onMount: (d) => {
      d.querySelector('#pw-form').onsubmit = async (e) => {
        e.preventDefault();
        const errBox = d.querySelector('#pw-error');
        errBox.style.display = 'none';
        try {
          await api.changePassword(
            d.querySelector('#pw-cur').value,
            d.querySelector('#pw-new').value
          );
          toast('Password updated successfully.', 'ok');
          d.close();
        } catch (err) {
          errBox.textContent = err.message;
          errBox.style.display = 'block';
        }
      };
    },
  });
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

function shortSubdomainForName(name) {
  const raw = String(name || '').trim();
  for (const [re, short] of SHORT_DOMAIN_MAP) {
    if (re.test(raw)) return short;
  }
  const cleaned = raw
    .toLowerCase()
    .replace(/\b(dedicated|server|edition|enhanced|mod|official|linux|windows|hosted|survival)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  let slug = 'play';
  if (words.length === 1) {
    slug = words[0].slice(0, 10);
  } else if (words.length > 1) {
    slug = words[0].length >= 3 && words[0].length <= 8
      ? words[0]
      : words.map((w) => w[0]).join('').slice(0, 6);
  }
  slug = slug.replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '') || 'play';
  if (RESERVED_SUBDOMAINS.has(slug)) slug = `${slug}-srv`;
  return slug;
}

function previewDomainForSubdomain(sub) {
  const clean = String(sub || '').toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '');
  return `${clean || 'play'}.domain.com`;
}

export async function openCreateInstanceModal({ onCreated, requestMode = false } = {}) {
  const modalTitle = requestMode ? 'Request New Game Instance' : 'Create New Game Instance';
  openModal({
    title: modalTitle,
    width: '560px',
    bodyHtml: `
      <div id="ci-loading" style="padding:26px 0;text-align:center;color:var(--text-secondary)">
        Loading AMP game catalog...
      </div>
    `,
    footHtml: `<button type="button" class="btn" data-close-modal>Cancel</button>`,
  });

  let catalog;
  try {
    catalog = await api.getAmpApps();
  } catch (err) {
    openModal({
      title: modalTitle,
      width: '480px',
      bodyHtml: `<div class="form-error" style="display:block">${esc(err.message)}</div>`,
      footHtml: `<button type="button" class="btn" data-close-modal>Close</button>`,
    });
    return;
  }

  const apps = Array.isArray(catalog.apps) ? catalog.apps : [];
  const targets = Array.isArray(catalog.targets) ? catalog.targets : [];

  if (!apps.length) {
    openModal({
      title: modalTitle,
      width: '480px',
      bodyHtml: `<div class="form-error" style="display:block">No supported applications returned from AMP.</div>`,
      footHtml: `<button type="button" class="btn" data-close-modal>Close</button>`,
    });
    return;
  }

  const defaultApp =
    apps.find((a) => /^minecraft java edition$/i.test(a.name)) ||
    apps.find((a) => /^minecraft/i.test(a.name)) ||
    apps[0];

  const renderOptions = (list, selectedId) =>
    list
      .map(
        (a) =>
          `<option value="${esc(a.id)}" ${a.id === selectedId ? 'selected' : ''}>${esc(a.name)}${a.deprecated ? ' (Deprecated)' : ''}</option>`
      )
      .join('');

  const targetOptions = targets.length
    ? targets.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')
    : '<option value="">Local Instances (default)</option>';

  openModal({
    title: modalTitle,
    width: '580px',
    bodyHtml: `
      ${requestMode ? `<div class="info-banner" style="margin-bottom:12px">${icon('shield', 'icon-sm')}<span>This request will be queued for an <strong>Administrator</strong> to approve and deploy in AMP.</span></div>` : ''}
      <div id="ci-error" class="form-error" style="display:none" role="alert"></div>
      <form id="ci-form">
        <div class="field">
          <label for="ci-filter">Search Game Catalog (${apps.length} available)</label>
          <input class="input" id="ci-filter" type="search" placeholder="Type to filter (e.g. Minecraft, Rust, Valheim, Palworld, Satisfactory...)" autocomplete="off" />
        </div>
        <div class="field">
          <label for="ci-app">Application / Game</label>
          <select class="select" id="ci-app" required>
            ${renderOptions(apps, defaultApp.id)}
          </select>
          <div id="ci-app-desc" style="font-size:0.78rem;color:var(--text-muted);margin-top:4px">${esc(defaultApp.description || 'Managed via AMP application template.')}</div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="ci-name">Friendly Name</label>
            <input class="input" id="ci-name" value="${esc(defaultApp.name)}" required maxlength="64" placeholder="My Game Server" />
          </div>
          <div class="field">
            <label for="ci-target">Target Node</label>
            <select class="select" id="ci-target">${targetOptions}</select>
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="ci-postcreate">After Creation</label>
            <select class="select" id="ci-postcreate">
              <option value="3" selected>Update &amp; Start Once</option>
              <option value="1">Update Only (Don't Start)</option>
              <option value="4">Update &amp; Start Always</option>
              <option value="0">Do Nothing</option>
            </select>
          </div>
          <div class="field field-align-bottom">
            <label class="check-item">
              <input type="checkbox" id="ci-boot" checked />
              <span>Start on host boot</span>
            </label>
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="ci-subdomain">Short Domain Subdomain</label>
            <div style="display:flex;align-items:center;gap:6px">
              <input class="input mono" id="ci-subdomain" style="min-width:0;flex:1" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" value="${esc(shortSubdomainForName(defaultApp.name))}" maxlength="24" placeholder="val" autocomplete="off" />
              <span class="mono" style="font-size:0.8rem;color:var(--text-muted);white-space:nowrap">.domain.com</span>
            </div>
          </div>
          <div class="field field-align-bottom">
            <div style="background:var(--surface-sunken);border:1px solid var(--border);border-radius:9px;padding:9px 12px;font-size:0.79rem;color:var(--text-secondary);display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px 8px">
              <span>${requestMode ? 'Proposed link:' : 'Live link:'}</span>
              <strong class="mono" id="ci-domain-preview" style="color:var(--accent);overflow-wrap:anywhere">${esc(previewDomainForSubdomain(shortSubdomainForName(defaultApp.name)))}</strong>
            </div>
          </div>
        </div>
        ${
          requestMode
            ? `<div class="field" style="margin-bottom:0">
                 <label for="ci-reason">Reason / Notes for Admin <span style="color:var(--text-muted);font-weight:400">(optional)</span></label>
                 <textarea class="textarea" id="ci-reason" rows="2" maxlength="500" placeholder="e.g. Weekend Valheim server for our group, 10 slots..."></textarea>
               </div>`
            : ''
        }
      </form>
    `,
    footHtml: `
      <button type="button" class="btn" data-close-modal>Cancel</button>
      <button type="submit" form="ci-form" class="btn btn-primary" id="ci-submit-btn">${icon('plus', 'icon-sm')} ${requestMode ? 'Queue Instance Request' : 'Create Instance'}</button>
    `,
    onMount: (d) => {
      const filterEl = d.querySelector('#ci-filter');
      const selectEl = d.querySelector('#ci-app');
      const descEl = d.querySelector('#ci-app-desc');
      const nameEl = d.querySelector('#ci-name');
      const subEl = d.querySelector('#ci-subdomain');
      const domainEl = d.querySelector('#ci-domain-preview');
      const errEl = d.querySelector('#ci-error');
      let nameEdited = false;
      let subEdited = false;

      const syncPreview = () => {
        domainEl.textContent = previewDomainForSubdomain(subEl.value || shortSubdomainForName(nameEl.value));
      };

      const syncSelected = () => {
        const chosen = apps.find((a) => a.id === selectEl.value);
        if (!chosen) return;
        descEl.textContent = chosen.description || 'Managed via AMP application template.';
        if (!nameEdited) nameEl.value = chosen.name;
        if (!subEdited) subEl.value = shortSubdomainForName(chosen.name);
        syncPreview();
      };

      filterEl.oninput = () => {
        const q = filterEl.value.trim().toLowerCase();
        const prevVal = selectEl.value;
        const filtered = q
          ? apps.filter(
              (a) =>
                a.name.toLowerCase().includes(q) ||
                (a.description || '').toLowerCase().includes(q)
            )
          : apps;
        const nextList = filtered.length ? filtered : [{ id: '', name: 'No matching games found' }];
        const nextSelected = filtered.some((a) => a.id === prevVal) ? prevVal : nextList[0].id;
        selectEl.innerHTML = renderOptions(nextList, nextSelected);
        syncSelected();
      };

      selectEl.onchange = syncSelected;
      nameEl.oninput = () => {
        nameEdited = true;
        if (!subEdited) subEl.value = shortSubdomainForName(nameEl.value);
        syncPreview();
      };
      subEl.oninput = () => {
        subEdited = true;
        subEl.value = subEl.value.toLowerCase().replace(/[^a-z0-9-]/g, '');
        syncPreview();
      };

      d.querySelector('#ci-form').onsubmit = async (e) => {
        e.preventDefault();
        errEl.style.display = 'none';
        const appId = selectEl.value;
        const friendlyName = nameEl.value.trim();
        const subdomain = subEl.value.trim() || shortSubdomainForName(friendlyName);
        if (!appId) {
          errEl.textContent = 'Please select a valid game from the dropdown.';
          errEl.style.display = 'block';
          return;
        }
        const submitBtn = d.querySelector('#ci-submit-btn');
        submitBtn.disabled = true;
        submitBtn.textContent = requestMode ? 'Submitting...' : 'Creating...';
        try {
          if (requestMode) {
            const chosen = apps.find((a) => a.id === appId);
            const res = await api.requestCreateInstance({
              appId,
              gameName: chosen?.name || friendlyName,
              friendlyName,
              subdomain,
              targetId: d.querySelector('#ci-target').value || '',
              postCreate: Number(d.querySelector('#ci-postcreate').value),
              startOnBoot: d.querySelector('#ci-boot').checked,
              reason: d.querySelector('#ci-reason')?.value.trim() || '',
            });
            toast(`Queued instance request for "${friendlyName}" — awaiting admin approval.`, 'ok');
            d.close();
            if (onCreated) onCreated(res);
          } else {
            const res = await api.createInstance({
              appId,
              friendlyName,
              subdomain,
              targetId: d.querySelector('#ci-target').value || undefined,
              postCreate: Number(d.querySelector('#ci-postcreate').value),
              startOnBoot: d.querySelector('#ci-boot').checked,
            });
            toast(
              `Queued "${res.friendlyName || friendlyName}" — join domain: ${res.joinDomain || 'play.domain.com'}`,
              'ok'
            );
            d.close();
            if (onCreated) onCreated(res);
          }
        } catch (err) {
          errEl.textContent = err.message;
          errEl.style.display = 'block';
          submitBtn.disabled = false;
          submitBtn.innerHTML = `${icon('plus', 'icon-sm')} ${requestMode ? 'Queue Instance Request' : 'Create Instance'}`;
        }
      };
    },
  });
}

export function openUserModal({ user = null, instances = [], onSaved }) {
  const isEdit = Boolean(user);
  const role = user?.role || 'editor';
  const defaultPerms = user?.permissions || [
    'instances:view',
    'instances:power',
    'instances:console',
    'files:read',
    'files:write',
    'analytics:view',
  ];
  const allowed = new Set(user?.allowedInstances || []);

  const instBoxes = instances
    .map(
      (i) => `
      <label class="check-item">
        <input type="checkbox" name="inst" value="${esc(i.id)}" ${allowed.has('*') || allowed.has(i.id) ? 'checked' : ''} />
        <span><strong>${esc(i.name)}</strong><br><small style="color:var(--text-muted)">${esc(i.module)}</small></span>
      </label>`
    )
    .join('');

  const permBoxes = Object.entries(PERMISSION_LABELS)
    .map(
      ([key, label]) => `
      <label class="check-item">
        <input type="checkbox" name="perm" value="${esc(key)}" ${defaultPerms.includes(key) ? 'checked' : ''} />
        <span>${esc(label)}</span>
      </label>`
    )
    .join('');

  openModal({
    title: isEdit ? `Edit Account — ${user.username}` : 'Create Editorial Account',
    width: '620px',
    bodyHtml: `
      <div id="usr-error" class="form-error" style="display:none"></div>
      <form id="usr-form">
        <div class="field-row">
          <div class="field">
            <label for="usr-username">Username</label>
            <input class="input" id="usr-username" value="${esc(user?.username || '')}" ${isEdit ? 'disabled' : 'required'} placeholder="maya.editor" autocomplete="off" />
          </div>
          <div class="field">
            <label for="usr-display">Display Name</label>
            <input class="input" id="usr-display" value="${esc(user?.displayName || '')}" required placeholder="Maya Chen" />
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="usr-email">Email</label>
            <input class="input" id="usr-email" type="email" value="${esc(user?.email || '')}" placeholder="user@domain.com" />
          </div>
          <div class="field">
            <label for="usr-password">${isEdit ? 'Reset Password (optional)' : 'Password (min 6 chars)'}</label>
            <input class="input" id="usr-password" type="password" ${isEdit ? '' : 'required minlength="6"'} placeholder="${isEdit ? 'Leave blank to keep' : 'Strong password'}" autocomplete="new-password" />
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="usr-role">Role</label>
            <select class="select" id="usr-role">
              <option value="editor" ${role === 'editor' ? 'selected' : ''}>Editor (Assigned instances + file edit)</option>
              <option value="viewer" ${role === 'viewer' ? 'selected' : ''}>Viewer (Read-only access)</option>
              <option value="admin" ${role === 'admin' ? 'selected' : ''}>Admin (Full system access)</option>
            </select>
          </div>
          <div class="field field-align-bottom">
            <label class="check-item">
              <input type="checkbox" id="usr-active" ${user?.active !== false ? 'checked' : ''} />
              <span>Account Active</span>
            </label>
          </div>
        </div>

        <div id="usr-scope-section">
          <div class="field">
            <label>Accessible Instances</label>
            <div class="check-grid">${instBoxes || '<div style="color:var(--text-muted);font-size:0.82rem">No instances loaded yet.</div>'}</div>
          </div>
          <div class="field" style="margin-bottom:0">
            <label>Granular Editorial Permissions</label>
            <div class="check-grid">${permBoxes}</div>
          </div>
        </div>
      </form>
    `,
    footHtml: `
      <button type="button" class="btn" data-close-modal>Cancel</button>
      <button type="submit" form="usr-form" class="btn btn-primary">${isEdit ? 'Save Changes' : 'Create Account'}</button>
    `,
    onMount: (d) => {
      const roleSelect = d.querySelector('#usr-role');
      const scopeSection = d.querySelector('#usr-scope-section');
      const syncRole = () => {
        const isAdm = roleSelect.value === 'admin';
        scopeSection.style.display = isAdm ? 'none' : 'block';
      };
      roleSelect.onchange = () => {
        syncRole();
        if (!isEdit) {
          const viewerSet = new Set(['instances:view', 'files:read', 'analytics:view']);
          const editorSet = new Set(['instances:view', 'instances:power', 'instances:console', 'files:read', 'files:write', 'analytics:view']);
          const target = roleSelect.value === 'viewer' ? viewerSet : editorSet;
          d.querySelectorAll('input[name="perm"]').forEach((cb) => {
            cb.checked = target.has(cb.value);
          });
        }
      };
      syncRole();

      d.querySelector('#usr-form').onsubmit = async (e) => {
        e.preventDefault();
        const errBox = d.querySelector('#usr-error');
        errBox.style.display = 'none';
        const payload = {
          displayName: d.querySelector('#usr-display').value.trim(),
          email: d.querySelector('#usr-email').value.trim(),
          role: roleSelect.value,
          active: d.querySelector('#usr-active').checked,
          allowedInstances: [...d.querySelectorAll('input[name="inst"]:checked')].map((cb) => cb.value),
          permissions: [...d.querySelectorAll('input[name="perm"]:checked')].map((cb) => cb.value),
        };
        const pw = d.querySelector('#usr-password').value;
        if (pw) payload.password = pw;

        try {
          if (isEdit) {
            await api.updateUser(user.id, payload);
            toast(`Updated account "${user.username}".`, 'ok');
          } else {
            payload.username = d.querySelector('#usr-username').value.trim();
            await api.createUser(payload);
            toast(`Created account "${payload.username}".`, 'ok');
          }
          d.close();
          if (onSaved) onSaved();
        } catch (err) {
          errBox.textContent = err.message;
          errBox.style.display = 'block';
        }
      };
    },
  });
}

export async function openEditorUpgradeModal({ onSubmitted } = {}) {
  let existingPending = null;
  try {
    const res = await api.getRequests();
    existingPending = (res.requests || []).find((r) => r.type === 'editor_upgrade' && r.status === 'pending') || null;
  } catch {
    /* ignore */
  }

  if (existingPending) {
    openModal({
      title: 'Editor Upgrade Request Pending',
      width: '480px',
      bodyHtml: `
        <div class="info-banner" style="margin-bottom:12px">
          ${icon('shield', 'icon-sm')}
          <span>Your request to upgrade to an <strong>Editorial Account</strong> is currently awaiting admin review.</span>
        </div>
        <div style="font-size:0.84rem;color:var(--text-secondary)">
          <strong>Submitted:</strong> ${esc(new Date(existingPending.createdAt).toLocaleString())}<br>
          <strong>Reason:</strong> ${esc(existingPending.payload?.reason || '—')}
        </div>
      `,
      footHtml: `<button type="button" class="btn btn-primary" data-close-modal>OK</button>`,
    });
    return;
  }

  openModal({
    title: 'Request Editorial Account Upgrade',
    width: '500px',
    bodyHtml: `
      <div class="info-banner" style="margin-bottom:12px">
        ${icon('edit', 'icon-sm')}
        <span>Editorial accounts can manage server power, console commands, files, and mods on assigned instances.</span>
      </div>
      <div id="eu-err" class="form-error" style="display:none"></div>
      <form id="eu-form">
        <div class="field" style="margin-bottom:0">
          <label for="eu-reason">Why would you like editorial access?</label>
          <textarea class="textarea" id="eu-reason" rows="3" maxlength="500" placeholder="e.g. Helping manage mods and restarts for the Conan Exiles server..." required></textarea>
        </div>
      </form>
    `,
    footHtml: `
      <button type="button" class="btn" data-close-modal>Cancel</button>
      <button type="submit" form="eu-form" class="btn btn-primary" id="eu-submit">Submit Request</button>
    `,
    onMount: (d) => {
      d.querySelector('#eu-form').onsubmit = async (e) => {
        e.preventDefault();
        const errEl = d.querySelector('#eu-err');
        const btn = d.querySelector('#eu-submit');
        errEl.style.display = 'none';
        btn.disabled = true;
        btn.textContent = 'Submitting...';
        try {
          await api.requestEditorUpgrade({ reason: d.querySelector('#eu-reason').value.trim() });
          toast('Editor upgrade request sent to administrators!', 'ok');
          d.close();
          if (onSubmitted) onSubmitted();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.style.display = 'block';
          btn.disabled = false;
          btn.textContent = 'Submit Request';
        }
      };
    },
  });
}

export async function openMyRequestsModal() {
  openModal({
    title: 'My Requests',
    width: '620px',
    bodyHtml: `<div style="padding:20px;text-align:center;color:var(--text-secondary)">Loading your requests...</div>`,
    footHtml: `<button type="button" class="btn" data-close-modal>Close</button>`,
  });
  try {
    const res = await api.getRequests();
    const items = res.requests || [];
    const statusCls = (s) => (s === 'approved' ? 'badge-running' : s === 'denied' ? 'badge-stopped' : 'badge-starting');
    openModal({
      title: `My Requests (${items.length})`,
      width: '640px',
      bodyHtml: items.length
        ? `<div style="display:flex;flex-direction:column;gap:10px;max-height:55vh;overflow:auto">
             ${items
               .map((r) => {
                 const isInst = r.type === 'create_instance';
                 const title = isInst
                   ? `New Instance: ${r.payload?.friendlyName || 'Game Server'}`
                   : 'Upgrade to Editorial Account';
                 const detail = isInst
                   ? `${r.payload?.gameName || ''}${r.payload?.subdomain ? ` • ${r.payload.subdomain}.domain.com` : ''}`
                   : (r.payload?.reason || '');
                 return `
                   <div class="card" style="padding:12px 14px">
                     <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px 8px">
                       <strong>${esc(title)}</strong>
                       <span class="badge ${statusCls(r.status)}" style="text-transform:capitalize">${esc(r.status)}</span>
                     </div>
                     <div style="font-size:0.81rem;color:var(--text-secondary);margin-top:4px">${esc(detail)}</div>
                     ${r.payload?.reason && isInst ? `<div style="font-size:0.78rem;color:var(--text-muted);margin-top:3px">Note: ${esc(r.payload.reason)}</div>` : ''}
                     ${r.adminNote ? `<div style="font-size:0.79rem;color:var(--accent);margin-top:6px">Admin note: ${esc(r.adminNote)}</div>` : ''}
                     <div style="font-size:0.72rem;color:var(--text-muted);margin-top:5px">Submitted ${esc(new Date(r.createdAt).toLocaleString())}${r.reviewedBy ? ` • Reviewed by ${esc(r.reviewedBy)}` : ''}</div>
                   </div>
                 `;
               })
               .join('')}
           </div>`
        : `<div class="empty-state" style="padding:28px"><p>You haven't submitted any requests yet.</p></div>`,
      footHtml: `<button type="button" class="btn btn-primary" data-close-modal>Close</button>`,
    });
  } catch (err) {
    openModal({
      title: 'My Requests',
      width: '480px',
      bodyHtml: `<div class="form-error" style="display:block">${esc(err.message)}</div>`,
      footHtml: `<button type="button" class="btn" data-close-modal>Close</button>`,
    });
  }
}

export function openReviewRequestModal(reqItem, { instances = [], onReviewed }) {
  const isUpgrade = reqItem.type === 'editor_upgrade';
  const defaultPerms = ['instances:view', 'instances:power', 'instances:console', 'files:read', 'files:write', 'analytics:view'];

  const scopeHtml = isUpgrade
    ? `
        <div class="field">
          <label>Instances to Assign</label>
          <div class="check-grid">
            ${instances
              .map(
                (i) => `<label class="check-item">
                  <input type="checkbox" name="rv-inst" value="${esc(i.id)}" checked />
                  <span><strong>${esc(i.name)}</strong><br><small style="color:var(--text-muted)">${esc(i.module)}</small></span>
                </label>`
              )
              .join('') || '<span style="font-size:0.82rem;color:var(--text-muted)">All instances (*)</span>'}
          </div>
        </div>
        <div class="field">
          <label>Editorial Permissions</label>
          <div class="check-grid">
            ${Object.entries(PERMISSION_LABELS)
              .map(
                ([k, label]) => `<label class="check-item">
                  <input type="checkbox" name="rv-perm" value="${esc(k)}" ${defaultPerms.includes(k) ? 'checked' : ''} />
                  <span>${esc(label)}</span>
                </label>`
              )
              .join('')}
          </div>
        </div>
      `
    : `
        <div class="info-banner" style="margin-bottom:12px">
          ${icon('server', 'icon-sm')}
          <span>Approving will immediately queue <strong>${esc(reqItem.payload?.friendlyName)}</strong> (${esc(reqItem.payload?.gameName || reqItem.payload?.appId)}) in AMP${reqItem.payload?.subdomain ? ` at <code class="mono">${esc(reqItem.payload.subdomain)}.domain.com</code>` : ''} and automatically grant <strong>${esc(reqItem.requesterUsername)}</strong> access to it.</span>
        </div>
      `;

  openModal({
    title: isUpgrade ? `Review Editor Upgrade — ${reqItem.requesterUsername}` : `Review Instance Request — ${reqItem.payload?.friendlyName || ''}`,
    width: '580px',
    bodyHtml: `
      <div id="rv-err" class="form-error" style="display:none"></div>
      <div style="font-size:0.83rem;color:var(--text-secondary);margin-bottom:12px">
        <strong>From:</strong> ${esc(reqItem.requesterName)} (<span class="mono">${esc(reqItem.requesterUsername)}</span>)<br>
        <strong>Reason / Note:</strong> ${esc(reqItem.payload?.reason || 'No note provided.')}
      </div>
      ${scopeHtml}
      <div class="field" style="margin-bottom:0">
        <label for="rv-note">Admin Note <span style="color:var(--text-muted);font-weight:400">(optional, visible to requester)</span></label>
        <textarea class="textarea" id="rv-note" rows="2" maxlength="400" placeholder="Welcome to the editor team! / Server queued and starting soon."></textarea>
      </div>
    `,
    footHtml: `
      <button type="button" class="btn" data-close-modal>Cancel</button>
      <button type="button" class="btn btn-danger" id="rv-deny-btn">Deny</button>
      <button type="button" class="btn btn-primary" id="rv-approve-btn">${isUpgrade ? 'Approve & Upgrade' : 'Approve & Deploy'}</button>
    `,
    onMount: (d) => {
      const errEl = d.querySelector('#rv-err');
      const denyBtn = d.querySelector('#rv-deny-btn');
      const approveBtn = d.querySelector('#rv-approve-btn');

      const submitDecision = async (decision) => {
        errEl.style.display = 'none';
        denyBtn.disabled = true;
        approveBtn.disabled = true;
        try {
          const payload = {
            decision,
            adminNote: d.querySelector('#rv-note').value.trim(),
          };
          if (isUpgrade && decision === 'approve') {
            payload.permissions = [...d.querySelectorAll('input[name="rv-perm"]:checked')].map((cb) => cb.value);
            const checkedInsts = [...d.querySelectorAll('input[name="rv-inst"]:checked')].map((cb) => cb.value);
            payload.allowedInstances = checkedInsts.length === instances.length && instances.length > 0 ? ['*'] : checkedInsts;
          }
          const res = await api.reviewRequest(reqItem.id, payload);
          toast(
            decision === 'approve'
              ? (isUpgrade
                  ? `Upgraded ${reqItem.requesterUsername} to Editor!`
                  : `Approved & queued "${reqItem.payload?.friendlyName}"${res.joinDomain ? ` (${res.joinDomain})` : ''}!`)
              : 'Request denied.',
            'ok'
          );
          d.close();
          if (onReviewed) onReviewed();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.style.display = 'block';
          denyBtn.disabled = false;
          approveBtn.disabled = false;
        }
      };

      denyBtn.onclick = () => submitDecision('deny');
      approveBtn.onclick = () => submitDecision('approve');
    },
  });
}

export async function openDeleteInstanceModal(inst, { onDeleted } = {}) {
  openModal({
    title: `Delete ${inst.name}`,
    width: '540px',
    bodyHtml: `<div style="padding:20px 0;text-align:center;color:var(--text-secondary)">Checking Cloudflare DNS &amp; safety locks...</div>`,
    footHtml: `<button type="button" class="btn" data-close-modal>Cancel</button>`,
  });

  let preview = null;
  try {
    preview = await api.getDeletePreview(inst.id);
  } catch (err) {
    openModal({
      title: `Delete ${inst.name}`,
      width: '480px',
      bodyHtml: `<div class="form-error" style="display:block">${esc(err.message)}</div>`,
      footHtml: `<button type="button" class="btn" data-close-modal>Close</button>`,
    });
    return;
  }

  const hostLine = preview.hostname
    ? `<code class="mono">${esc(preview.hostname)}</code>`
    : '<em>No dedicated subdomain recorded</em>';

  let dnsDetailsHtml = '';
  if (preview.isProtected) {
    dnsDetailsHtml = `<span style="color:var(--warn)">Protected/critical domain — will be kept safe.</span>`;
  } else if (preview.sharedWithOther) {
    dnsDetailsHtml = `<span style="color:var(--warn)">Still referenced by another active instance — will be kept safe.</span>`;
  } else if (preview.dnsAutoDeleteEnabled && preview.candidateRecords?.length) {
    dnsDetailsHtml = preview.candidateRecords
      .map((r) => `<div class="mono" style="font-size:0.78rem">• ${esc(r.type)} ${esc(r.name)} → ${esc(r.content)}</div>`)
      .join('');
  } else if (preview.dnsAutoDeleteEnabled) {
    dnsDetailsHtml = `<span style="color:var(--text-muted)">No explicit Cloudflare DNS records matched ${hostLine}.</span>`;
  } else {
    dnsDetailsHtml = `<span style="color:var(--warn)">Cloudflare auto-cleanup needs the <code class="mono">CF_DNS_TOKEN</code> secret (Zone DNS Edit for <code class="mono">domain.com</code>) on the Worker. Shared wildcard <code class="mono">*.domain.com</code> stays intact.</span>`;
  }

  openModal({
    title: `Permanently Delete "${inst.name}"?`,
    width: '560px',
    bodyHtml: `
      <div id="del-err" class="form-error" style="display:none" role="alert"></div>
      <div class="info-banner warn" style="margin-bottom:14px">
        ${icon('trash', 'icon-sm')}
        <span>This <strong>stops and permanently deletes</strong> the instance and all its files/worlds from AMP to free disk and RAM. This cannot be undone.</span>
      </div>

      <div class="card" style="padding:12px 14px;margin-bottom:14px;font-size:0.82rem">
        <div style="margin-bottom:6px"><strong>Instance:</strong> ${esc(inst.name)} <span class="badge badge-indigo" style="margin-left:4px">${esc(inst.module)}</span></div>
        <div style="margin-bottom:6px"><strong>Dedicated Hostname:</strong> ${hostLine}</div>
        <div style="margin-bottom:6px"><strong>Cloudflare DNS Cleanup:</strong><div style="margin-top:4px">${dnsDetailsHtml}</div></div>
        <div style="font-size:0.75rem;color:var(--text-muted);margin-top:8px">
          Always preserved: <code class="mono">${esc((preview.protectedHosts || []).join(', '))}</code>
        </div>
      </div>

      <label class="check-item" style="margin-bottom:14px">
        <input type="checkbox" id="del-remove-dns" ${preview.isProtected || preview.sharedWithOther ? 'disabled' : 'checked'} />
        <span>Also remove instance-specific Cloudflare DNS records (never touches critical/shared records)</span>
      </label>

      <div class="field" style="margin-bottom:0">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px">
          <label for="del-confirm-name" style="margin:0;display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span>Type <strong class="mono">${esc(inst.name)}</strong></span>
          </label>
          <button type="button" class="btn btn-sm" id="del-copy-name-btn" title="Copy instance name" aria-label="Copy instance name ${esc(inst.name)}" style="padding:2px 8px;min-height:24px;font-size:0.74rem;gap:4px">
            ${icon('copy', 'icon-sm')} <span>Copy</span>
          </button>
          <span style="font-size:0.84rem;color:var(--text-secondary)">to confirm permanent deletion</span>
        </div>
        <input class="input" id="del-confirm-name" type="text" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="${esc(inst.name)}" />
      </div>
    `,
    footHtml: `
      <button type="button" class="btn" data-close-modal>Cancel</button>
      <button type="button" class="btn btn-danger" id="del-submit-btn" disabled>${icon('trash', 'icon-sm')} Delete Permanently</button>
    `,
    onMount: (d) => {
      const input = d.querySelector('#del-confirm-name');
      const btn = d.querySelector('#del-submit-btn');
      const copyBtn = d.querySelector('#del-copy-name-btn');
      const dnsCb = d.querySelector('#del-remove-dns');
      const errEl = d.querySelector('#del-err');

      if (copyBtn) {
        copyBtn.onclick = async () => {
          let copied = false;
          try {
            if (navigator.clipboard?.writeText) {
              await navigator.clipboard.writeText(inst.name);
              copied = true;
            }
          } catch {
            /* fallback below */
          }
          if (!copied) {
            const ta = document.createElement('textarea');
            ta.value = inst.name;
            ta.setAttribute('readonly', '');
            ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
            document.body.appendChild(ta);
            ta.select();
            try { copied = document.execCommand('copy'); } catch { /* ignore */ }
            ta.remove();
          }
          if (copied) {
            const original = copyBtn.innerHTML;
            copyBtn.innerHTML = `${icon('check', 'icon-sm')} <span>Copied</span>`;
            toast(`Copied "${inst.name}" to clipboard.`, 'ok');
            setTimeout(() => {
              if (copyBtn.isConnected) copyBtn.innerHTML = original;
            }, 1800);
          } else {
            toast('Could not access clipboard — please copy the name manually.', 'error');
          }
        };
      }

      input.oninput = () => {
        btn.disabled = input.value.trim() !== inst.name;
      };

      btn.onclick = async () => {
        if (input.value.trim() !== inst.name) return;
        errEl.style.display = 'none';
        btn.disabled = true;
        btn.textContent = 'Stopping & deleting...';
        try {
          const res = await api.deleteInstance({
            instanceId: inst.id,
            instanceName: inst.name,
            removeDns: Boolean(dnsCb?.checked),
          });
          const dnsMsg = res.dns?.deleted?.length
            ? ` Removed DNS: ${res.dns.deleted.join(', ')}.`
            : res.dns?.skippedReason
              ? ` (${res.dns.skippedReason})`
              : '';
          toast(`Deleted "${res.friendlyName || inst.name}".${dnsMsg}`, 'ok');
          d.close();
          if (onDeleted) onDeleted(res);
        } catch (err) {
          errEl.textContent = err.message;
          errEl.style.display = 'block';
          btn.disabled = false;
          btn.innerHTML = `${icon('trash', 'icon-sm')} Delete Permanently`;
        }
      };
    },
  });
}

