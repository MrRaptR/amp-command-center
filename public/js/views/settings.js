import { api } from '../api.js';
import { icon } from '../icons.js';
import { esc, state, hasPerm, toast } from '../state.js';

function getPreferredInstanceId() {
  if (state.settings.instanceId && state.instances.some((i) => i.id === state.settings.instanceId)) {
    return state.settings.instanceId;
  }
  return state.instances[0]?.id || null;
}

export async function loadSettings(targetInstanceId = null) {
  const instId = targetInstanceId || getPreferredInstanceId();
  if (!instId) return;
  const st = state.settings;
  st.instanceId = instId;
  st.loading = true;
  st.dirty = {};
  try {
    const res = await api.getAmpSettings(instId);
    st.source = res.source || 'demo';
    st.scope = res.scope || 'game-only';
    st.items = Array.isArray(res.settings) ? res.settings : [];
    st.categories = Array.isArray(res.categories) ? res.categories : [];
    if (st.selectedCategory !== 'all' && !st.categories.includes(st.selectedCategory)) {
      st.selectedCategory = 'all';
    }
  } catch (err) {
    st.items = [];
    st.categories = [];
    toast(err.message, 'error');
  } finally {
    st.loading = false;
  }
}

function hasEnumBoolValues(item) {
  const ev = item?.enumValues;
  return Boolean(ev && typeof ev === 'object' && Object.prototype.hasOwnProperty.call(ev, 'True') && Object.prototype.hasOwnProperty.call(ev, 'False'));
}

function isCheckedValue(val, item) {
  const raw = String(val ?? '');
  if (hasEnumBoolValues(item)) {
    const tVal = String(item.enumValues.True ?? '');
    if (tVal !== '' && raw === tVal) return true;
    const fVal = String(item.enumValues.False ?? '');
    if (raw === fVal) return false;
  }
  const s = raw.trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes' || s === 'on';
}

function renderFieldControl(item, currentVal, canWrite) {
  const disabled = !canWrite || item.readOnly ? 'disabled' : '';
  const id = `cfg-${item.node.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  if (item.inputType === 'checkbox') {
    const checked = isCheckedValue(currentVal, item);
    return `<label class="check-item" style="margin:0;padding:6px 10px;border:1px solid var(--border);border-radius:8px;width:fit-content">
      <input type="checkbox" id="${id}" data-cfg-node="${esc(item.node)}" data-cfg-type="checkbox" ${checked ? 'checked' : ''} ${disabled} />
      <span>${checked ? 'Enabled' : 'Disabled'}</span>
    </label>`;
  }
  if (item.inputType === 'enum') {
    const entries = Object.entries(item.enumValues || {});
    const hasCurrent = entries.some(([k]) => String(k) === String(currentVal));
    return `<select class="select" id="${id}" data-cfg-node="${esc(item.node)}" data-cfg-type="enum" ${disabled} style="max-width:440px">
      ${!hasCurrent && currentVal !== '' ? `<option value="${esc(currentVal)}" selected>${esc(currentVal)}</option>` : ''}
      ${entries.map(([k, label]) => `<option value="${esc(k)}" ${String(k) === String(currentVal) ? 'selected' : ''}>${esc(label)}</option>`).join('')}
    </select>`;
  }
  if (item.inputType === 'textarea') {
    return `<textarea class="textarea mono" id="${id}" data-cfg-node="${esc(item.node)}" data-cfg-type="textarea" rows="3" placeholder="${esc(item.placeholder || '')}" ${disabled}>${esc(currentVal)}</textarea>`;
  }
  if (item.inputType === 'range') {
    const min = item.min ?? 0;
    const max = item.max ?? 100;
    const step = item.step ?? 'any';
    const numVal = currentVal === '' ? (item.defaultValue ?? min) : currentVal;
    return `<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;max-width:560px">
      <input type="range" min="${esc(min)}" max="${esc(max)}" step="${esc(step)}" value="${esc(numVal)}" data-cfg-range-for="${esc(item.node)}" style="flex:1;min-width:160px;accent-color:var(--accent);cursor:pointer" aria-label="${esc(item.displayName)} slider" ${disabled} />
      <div style="display:flex;align-items:center;gap:6px">
        <input class="input tabular" id="${id}" type="number" min="${esc(min)}" max="${esc(max)}" step="${esc(step)}" data-cfg-node="${esc(item.node)}" data-cfg-type="range" value="${esc(numVal)}" placeholder="${esc(item.placeholder || '')}" style="width:96px" ${disabled} />
        ${item.unit ? `<span class="text-muted" style="font-size:0.82rem;white-space:nowrap">${esc(item.unit)}</span>` : ''}
      </div>
      <span class="text-muted tabular" style="font-size:0.75rem;white-space:nowrap">${esc(min)}–${esc(max)}${item.unit ? ` ${esc(item.unit)}` : ''}</span>
    </div>`;
  }
  if (item.inputType === 'number') {
    return `<input class="input tabular" id="${id}" type="number" step="any" data-cfg-node="${esc(item.node)}" data-cfg-type="number" value="${esc(currentVal)}" placeholder="${esc(item.placeholder || '')}" style="max-width:220px" ${disabled} />`;
  }
  if (item.inputType === 'password') {
    return `<input class="input" id="${id}" type="password" autocomplete="new-password" data-cfg-node="${esc(item.node)}" data-cfg-type="password" value="" placeholder="${item.hasValue ? 'Saved — enter new value to replace' : 'Enter value'}" style="max-width:440px" ${disabled} />`;
  }
  return `<input class="input" id="${id}" type="text" data-cfg-node="${esc(item.node)}" data-cfg-type="text" value="${esc(currentVal)}" placeholder="${esc(item.placeholder || '')}" style="max-width:520px" ${disabled} />`;
}

export function renderSettings(container, { onRerender, onRefreshInstances }) {
  if (!hasPerm('files:read')) {
    container.innerHTML = `<div class="empty-state">${icon('lock', 'icon-lg')}<p>Your account does not have permission to view server settings.</p></div>`;
    return;
  }
  if (!state.instances.length) {
    container.innerHTML = `<div class="empty-state"><p>No instances are assigned to your account.</p></div>`;
    return;
  }

  const st = state.settings;
  st.instanceId = getPreferredInstanceId();
  const canWrite = hasPerm('files:write');
  const canPower = hasPerm('instances:power');
  const selectedInst = state.instances.find((i) => i.id === st.instanceId);
  const instStatus = selectedInst?.status || 'stopped';
  const isActivelyRunning = Boolean(selectedInst && ['running', 'starting', 'updating', 'sleeping'].includes(instStatus));
  const powerBusy = st.powerBusy || null;
  const dirtyKeys = Object.keys(st.dirty || {});
  const q = (st.query || '').trim().toLowerCase();

  const filtered = st.items.filter((item) => {
    if (st.selectedCategory !== 'all' && item.category !== st.selectedCategory) return false;
    if (!q) return true;
    return (
      item.displayName.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q) ||
      item.node.toLowerCase().includes(q)
    );
  });

  const grouped = new Map();
  for (const item of filtered) {
    const key = item.category || 'General';
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(item);
  }

  container.innerHTML = `
    <div class="toolbar" style="margin-bottom:12px">
      <div class="toolbar-group" style="flex-wrap:wrap;flex:1 1 280px;min-width:0">
        <label for="st-instance-select" style="font-size:0.8rem;color:var(--text-secondary);font-weight:500">Instance:</label>
        <select class="select" id="st-instance-select" style="flex:1 1 200px;min-width:0;max-width:340px">
          ${state.instances.map((i) => `<option value="${esc(i.id)}" ${i.id === st.instanceId ? 'selected' : ''}>${esc(i.name)} (${esc(i.module)})</option>`).join('')}
        </select>
        <div class="search-box" style="flex:1 1 200px;min-width:0;max-width:360px">
          ${icon('search', 'icon-sm')}
          <input class="input" id="st-search" type="search" value="${esc(st.query)}" placeholder="Search settings (e.g. map, players, mod)..." aria-label="Search server settings" />
        </div>
      </div>
      <div class="toolbar-group" style="flex-wrap:wrap">
        <button class="btn btn-sm" id="st-refresh-btn" type="button" ${powerBusy ? 'disabled' : ''}>${icon('refresh', 'icon-sm')} Refresh</button>
        ${
          canPower && selectedInst
            ? isActivelyRunning
              ? `<button class="btn btn-sm" id="st-restart-btn" type="button" data-power-action="restart" ${powerBusy ? 'disabled' : ''}>${icon('refresh', 'icon-sm')} ${powerBusy === 'restart' ? 'Restarting...' : 'Restart Instance'}</button>`
              : `<button class="btn btn-sm btn-ok" id="st-restart-btn" type="button" data-power-action="start" ${powerBusy ? 'disabled' : ''}>${icon('play', 'icon-sm')} ${powerBusy === 'start' ? 'Starting...' : 'Start Instance'}</button>`
            : ''
        }
      </div>
    </div>

    ${
      isActivelyRunning
        ? `<div class="info-banner warn" id="st-running-warning" role="status" style="margin-bottom:14px;justify-content:space-between;flex-wrap:wrap;gap:10px">
             <span style="display:flex;align-items:center;gap:8px;flex:1 1 280px;min-width:0">
               ${icon('alert', 'icon-sm')}
               <span><strong>Instance is actively running (${esc(instStatus)}):</strong> Stop <strong>${esc(selectedInst.name)}</strong> before making changes so settings aren't overwritten when the server shuts down.</span>
             </span>
             ${canPower ? `<button class="btn btn-sm btn-danger" id="st-stop-btn" type="button" ${powerBusy ? 'disabled' : ''}>${icon('stop', 'icon-sm')} ${powerBusy === 'stop' ? 'Stopping...' : 'Stop Instance'}</button>` : ''}
           </div>`
        : ''
    }

    <div class="info-banner" style="margin-bottom:14px">
      ${icon('settings', 'icon-sm')}
      <span><strong>${st.source === 'amp' ? (st.scope === 'game-only' ? 'Game Configs Only (Editorial Access)' : 'Live AMP Configuration') : 'Demo Sandbox Configuration'}:</strong> ${st.scope === 'game-only' ? 'Showing editable game configuration variables for your assigned instance (AMP system, backup, security, and update settings are admin-only).' : 'Edit game and server settings directly through AMP\'s schema.'} Some changes require restarting the instance to take effect.</span>
    </div>

    <div id="st-dirty-slot"></div>

    ${
      st.categories.length > 1
        ? `<div class="seg-control" role="tablist" aria-label="Setting categories" style="margin-bottom:14px;max-width:100%;overflow-x:auto">
             <button type="button" class="seg-btn ${st.selectedCategory === 'all' ? 'active' : ''}" data-st-cat="all">All (${st.items.length})</button>
             ${st.categories.map((cat) => `<button type="button" class="seg-btn ${st.selectedCategory === cat ? 'active' : ''}" data-st-cat="${esc(cat)}">${esc(cat)}</button>`).join('')}
           </div>`
        : ''
    }

    ${
      st.loading
        ? `<div class="empty-state"><p>Loading instance settings from AMP...</p></div>`
        : filtered.length === 0
          ? `<div class="empty-state">${icon('settings', 'icon-lg')}<p>${st.query || st.selectedCategory !== 'all' ? 'No configurable settings matched your filter.' : (st.scope === 'game-only' ? 'No editable game configuration settings are exposed for this instance.' : 'No configurable AMP settings were returned for this instance.')}</p>${st.query || st.selectedCategory !== 'all' ? `<button type="button" class="btn btn-sm" id="st-clear-filters-btn">Clear Filters</button>` : ''}</div>`
          : Array.from(grouped.entries())
              .map(
                ([cat, items]) => `
                  <section class="card" style="padding:16px 18px;margin-bottom:14px">
                    <h2 style="margin:0 0 12px;font-size:1rem;letter-spacing:-0.01em">${esc(cat)}</h2>
                    <div style="display:grid;gap:14px">
                      ${items
                        .map((item) => {
                          const isDirty = Object.prototype.hasOwnProperty.call(st.dirty, item.node);
                          const val = isDirty ? st.dirty[item.node] : item.value;
                          return `
                            <div data-cfg-row="${esc(item.node)}" style="padding:10px 12px;border-radius:10px;border:1px solid ${isDirty ? 'var(--accent)' : 'var(--border)'};background:${isDirty ? 'var(--accent-soft)' : 'var(--surface-sunken)'}">
                              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px">
                                <label for="cfg-${item.node.replace(/[^a-zA-Z0-9_-]/g, '_')}" style="font-weight:600;font-size:0.88rem;margin:0">${esc(item.displayName)}</label>
                                <div style="display:flex;align-items:center;gap:6px">
                                  <span class="badge badge-info" data-cfg-modified style="display:${isDirty ? 'inline-flex' : 'none'}">Modified</span>
                                  ${item.readOnly ? `<span class="badge badge-neutral">Read-only</span>` : ''}
                                  <code class="mono" style="font-size:0.7rem;color:var(--text-muted)">${esc(item.node)}</code>
                                </div>
                              </div>
                              ${item.description ? `<p style="margin:0 0 8px;font-size:0.78rem;color:var(--text-muted)">${esc(item.description)}</p>` : ''}
                              ${renderFieldControl(item, val, canWrite)}
                            </div>`;
                        })
                        .join('')}
                    </div>
                  </section>`
              )
              .join('')
    }
  `;

  const syncDirtyBar = () => {
    const slot = container.querySelector('#st-dirty-slot');
    if (!slot) return;
    const count = Object.keys(st.dirty || {}).length;
    if (!count || !canWrite) {
      slot.innerHTML = '';
      return;
    }
    slot.innerHTML = `<div class="info-banner warn" style="margin-bottom:14px;justify-content:space-between;flex-wrap:wrap;position:sticky;top:64px;z-index:10">
      <span><strong>${count}</strong> unsaved change${count === 1 ? '' : 's'} ready to save.</span>
      <div style="display:flex;gap:8px">
        <button type="button" class="btn btn-sm" id="st-discard-btn">Discard</button>
        <button type="button" class="btn btn-sm btn-primary" id="st-save-btn" ${st.saving ? 'disabled' : ''}>${icon('check', 'icon-sm')} ${st.saving ? 'Saving...' : `Save Changes (${count})`}</button>
      </div>
    </div>`;
    slot.querySelector('#st-discard-btn')?.addEventListener('click', () => {
      st.dirty = {};
      onRerender();
    });
    slot.querySelector('#st-save-btn')?.addEventListener('click', async () => {
      const changes = Object.entries(st.dirty).map(([node, value]) => ({ node, value }));
      if (!changes.length) return;
      st.saving = true;
      syncDirtyBar();
      try {
        const res = await api.saveAmpSettings(st.instanceId, changes);
        if (res.failed?.length) {
          toast(`Saved ${res.applied.length} setting(s), ${res.failed.length} failed (${res.failed[0].error}).`, 'warn');
        } else {
          toast(`Saved ${res.applied.length} setting(s) to AMP. Restart the instance if required.`, 'ok');
        }
        await loadSettings(st.instanceId);
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        st.saving = false;
        onRerender();
      }
    });
  };
  syncDirtyBar();

  container.querySelector('#st-instance-select')?.addEventListener('change', async (e) => {
    await Promise.all([onRefreshInstances ? onRefreshInstances({ skipRender: true }) : Promise.resolve(), loadSettings(e.target.value)]);
    onRerender();
  });

  container.querySelector('#st-search')?.addEventListener('input', (e) => {
    const pos = e.target.selectionStart ?? e.target.value.length;
    st.query = e.target.value;
    onRerender();
    const nextSearch = container.querySelector('#st-search');
    if (nextSearch) {
      nextSearch.focus();
      try { nextSearch.setSelectionRange(pos, pos); } catch { /* ignore */ }
    }
  });

  container.querySelectorAll('[data-st-cat]').forEach((btn) => {
    btn.onclick = () => {
      st.selectedCategory = btn.dataset.stCat;
      onRerender();
    };
  });

  container.querySelector('#st-refresh-btn')?.addEventListener('click', async () => {
    await Promise.all([onRefreshInstances ? onRefreshInstances({ skipRender: true }) : Promise.resolve(), loadSettings(st.instanceId)]);
    onRerender();
  });

  container.querySelector('#st-clear-filters-btn')?.addEventListener('click', () => {
    st.query = '';
    st.selectedCategory = 'all';
    onRerender();
  });

  const runPowerAction = async (requestedAction) => {
    if (!selectedInst || st.powerBusy) return;
    if (requestedAction !== 'stop' && Object.keys(st.dirty || {}).length > 0) {
      toast('Save or discard your unsaved changes before restarting/starting so they take effect.', 'warn');
      return;
    }
    st.powerBusy = requestedAction;
    onRerender();
    try {
      const res = await api.powerAction(selectedInst.id, requestedAction);
      const effective = res?.action || requestedAction;
      const pastLabel = effective === 'start' ? 'Start' : effective === 'stop' ? 'Stop' : 'Restart';
      toast(`${pastLabel} signal sent to "${selectedInst.name}".`, 'ok');
      await onRefreshInstances?.({ skipRender: true });
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      st.powerBusy = null;
      onRerender();
    }
  };

  container.querySelector('#st-restart-btn')?.addEventListener('click', (e) => {
    const action = e.currentTarget.dataset.powerAction || (isActivelyRunning ? 'restart' : 'start');
    runPowerAction(action);
  });

  container.querySelector('#st-stop-btn')?.addEventListener('click', () => {
    runPowerAction('stop');
  });

  container.querySelectorAll('[data-cfg-node]').forEach((el) => {
    const node = el.dataset.cfgNode;
    const type = el.dataset.cfgType;
    const itemObj = st.items.find((x) => x.node === node);
    const original = itemObj?.value ?? '';
    const onChange = () => {
      const nextVal = type === 'checkbox'
        ? (hasEnumBoolValues(itemObj)
            ? (el.checked ? String(itemObj.enumValues.True ?? 'true') : String(itemObj.enumValues.False ?? ''))
            : (el.checked ? 'true' : 'false'))
        : el.value;
      if (type === 'password' && !nextVal) {
        delete st.dirty[node];
      } else if (type !== 'password' && String(nextVal) === String(original)) {
        delete st.dirty[node];
      } else {
        st.dirty[node] = String(nextVal);
      }
      if (type === 'checkbox') {
        const span = el.parentElement?.querySelector('span');
        if (span) span.textContent = el.checked ? 'Enabled' : 'Disabled';
      }
      if (type === 'range') {
        const slider = container.querySelector(`[data-cfg-range-for="${CSS.escape(node)}"]`);
        if (slider && el.value !== '') slider.value = el.value;
      }
      const isDirty = Object.prototype.hasOwnProperty.call(st.dirty, node);
      const row = el.closest('[data-cfg-row]');
      if (row) {
        row.style.borderColor = isDirty ? 'var(--accent)' : 'var(--border)';
        row.style.background = isDirty ? 'var(--accent-soft)' : 'var(--surface-sunken)';
        const badge = row.querySelector('[data-cfg-modified]');
        if (badge) badge.style.display = isDirty ? 'inline-flex' : 'none';
      }
      syncDirtyBar();
    };
    el.addEventListener(type === 'checkbox' || type === 'enum' ? 'change' : 'input', onChange);
  });

  container.querySelectorAll('[data-cfg-range-for]').forEach((slider) => {
    slider.addEventListener('input', () => {
      const node = slider.dataset.cfgRangeFor;
      const numInput = container.querySelector(`[data-cfg-node="${CSS.escape(node)}"]`);
      if (numInput) {
        numInput.value = slider.value;
        numInput.dispatchEvent(new Event('input', { bubbles: false }));
      }
    });
  });
}
