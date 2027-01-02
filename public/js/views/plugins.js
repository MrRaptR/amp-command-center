import { api } from '../api.js';
import { icon } from '../icons.js';
import { esc, state, hasPerm, formatBytes, formatRelative, toast } from '../state.js';
import { confirmDialog, openModal, closeModal } from '../modals.js';

const PLUGIN_LOADERS = [
  { value: '', label: 'All Plugin Loaders' },
  { value: 'paper', label: 'Paper' },
  { value: 'spigot', label: 'Spigot' },
  { value: 'purpur', label: 'Purpur' },
  { value: 'bukkit', label: 'Bukkit' },
  { value: 'velocity', label: 'Velocity' },
  { value: 'bungeecord', label: 'BungeeCord' },
];

const MOD_LOADERS = [
  { value: '', label: 'All Mod Loaders' },
  { value: 'fabric', label: 'Fabric' },
  { value: 'forge', label: 'Forge' },
  { value: 'neoforge', label: 'NeoForge' },
  { value: 'quilt', label: 'Quilt' },
];

const MC_VERSIONS = ['', '1.21.4', '1.21.1', '1.20.4', '1.20.1', '1.19.4', '1.18.2'];

const STEAM_GAME_PRESETS = [
  { appId: '440900', label: 'Conan Exiles (440900)' },
  { appId: '2399830', label: 'ARK: Survival Ascended (CurseForge)' },
  { appId: '346110', label: 'ARK: Survival Evolved (346110)' },
  { appId: '108600', label: 'Project Zomboid (108600)' },
  { appId: '4000', label: "Garry's Mod (4000)" },
  { appId: '221100', label: 'DayZ (221100)' },
  { appId: '107410', label: 'Arma 3 (107410)' },
  { appId: '252490', label: 'Rust (252490)' },
  { appId: '244850', label: 'Space Engineers (244850)' },
  { appId: '304930', label: 'Unturned (304930)' },
  { appId: '1281930', label: 'tModLoader (1281930)' },
  { appId: '322330', label: "Don't Starve Together (322330)" },
  { appId: '602960', label: 'Barotrauma (602960)' },
  { appId: '892970', label: 'Valheim (892970)' },
  { appId: '251570', label: '7 Days to Die (251570)' },
];

function formatCount(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(num);
}

function isMinecraftInst(inst) {
  return /minecraft/i.test(`${inst?.name || ''} ${inst?.module || ''}`);
}

function isArkAscendedInst(inst) {
  return /ark.*ascended/i.test(`${inst?.name || ''} ${inst?.module || ''}`);
}

function guessSteamAppId(inst) {
  const t = `${inst?.name || ''} ${inst?.module || ''}`.toLowerCase();
  if (/conan\s*exiles/.test(t)) return '440900';
  if (/ark.*ascended/.test(t)) return '2399830';
  if (/ark/.test(t)) return '346110';
  if (/project\s*zomboid/.test(t)) return '108600';
  if (/garry|gmod/.test(t)) return '4000';
  if (/dayz/.test(t)) return '221100';
  if (/arma\s*3/.test(t)) return '107410';
  if (/rust/.test(t)) return '252490';
  if (/space\s*engineers/.test(t)) return '244850';
  if (/unturned/.test(t)) return '304930';
  if (/tmodloader/.test(t)) return '1281930';
  if (/terraria/.test(t)) return '105600';
  if (/don'?t\s*starve/.test(t)) return '322330';
  if (/barotrauma/.test(t)) return '602960';
  if (/squad/.test(t)) return '393380';
  if (/rimworld/.test(t)) return '294100';
  if (/valheim/.test(t)) return '892970';
  if (/7\s*days|7dtd/.test(t)) return '251570';
  return '';
}

function getActiveSource(inst) {
  if (
    state.plugins.source === 'modrinth' ||
    state.plugins.source === 'workshop' ||
    state.plugins.source === 'curseforge'
  ) {
    return state.plugins.source;
  }
  if (isMinecraftInst(inst)) return 'modrinth';
  if (isArkAscendedInst(inst)) return 'curseforge';
  return 'workshop';
}

function getPreferredInstanceId() {
  if (state.plugins.instanceId && state.instances.some((i) => i.id === state.plugins.instanceId)) {
    return state.plugins.instanceId;
  }
  const mc = state.instances.find((i) => isMinecraftInst(i));
  return mc?.id || state.instances[0]?.id || null;
}

export async function loadInstalledPlugins(instanceId) {
  if (!instanceId) return;
  try {
    const res = await api.listInstalledPlugins(instanceId);
    state.plugins.installed = res.items || [];
  } catch (err) {
    state.plugins.installed = [];
    toast(err.message, 'error');
  }
}

export async function searchModrinthCatalog() {
  const p = state.plugins;
  p.loading = true;
  try {
    const res = await api.searchPlugins({
      query: p.query,
      kind: p.kind,
      loader: p.loader,
      version: p.version,
      sort: p.sort,
    });
    p.results = res.hits || [];
    p.totalHits = res.totalHits || 0;
    p.loadedOnce = true;
  } catch (err) {
    toast(err.message, 'error');
    p.results = [];
  } finally {
    p.loading = false;
  }
}

export async function loadWorkshopMods(instanceId) {
  if (!instanceId) return;
  const ws = state.plugins.workshop;
  try {
    const res = await api.getWorkshopMods(instanceId);
    ws.supported = Boolean(res.supported);
    ws.addedIds = res.workshopIds || [];
    ws.items = res.items || [];
    ws.downloadedIds = res.downloadedIds || [];
    ws.pakFiles = res.pakFiles || [];
    if (res.appId) ws.appId = res.appId;
  } catch (err) {
    ws.addedIds = [];
    ws.items = [];
    const inst = state.instances.find((i) => i.id === instanceId);
    if (!ws.appId) ws.appId = guessSteamAppId(inst);
    toast(err.message, 'error');
  }
}

export async function searchWorkshopCatalog(pageOverride = null) {
  const ws = state.plugins.workshop;
  if (!ws.appId) {
    ws.results = [];
    ws.totalHits = 0;
    return;
  }
  if (pageOverride !== null) ws.page = pageOverride;
  ws.loading = true;
  try {
    const res = await api.searchWorkshop({
      appId: ws.appId,
      query: ws.query,
      sort: ws.sort,
      page: ws.page,
    });
    ws.results = res.hits || [];
    ws.totalHits = Number(res.totalHits || 0);
    ws.page = Number(res.page || 1);
    ws.totalPages = Number(res.totalPages || 1);
    ws.loadedAppId = ws.appId;
    if (res.warning) toast(res.warning, 'warn');
  } catch (err) {
    toast(err.message, 'error');
    ws.results = [];
  } finally {
    ws.loading = false;
  }
}

export async function loadCurseForgeMods(instanceId) {
  if (!instanceId) return;
  const cf = state.plugins.curseforge;
  try {
    const res = await api.getCurseForgeMods(instanceId);
    cf.supported = Boolean(res.supported);
    cf.configured = Boolean(res.configured);
    cf.modsIds = res.modsIds || [];
    cf.passiveIds = res.passiveIds || [];
    cf.items = res.items || [];
    if (res.gameId) cf.gameId = res.gameId;
  } catch (err) {
    cf.modsIds = [];
    cf.passiveIds = [];
    cf.items = [];
    toast(err.message, 'error');
  }
}

export async function searchCurseForgeCatalog(pageOverride = null) {
  const cf = state.plugins.curseforge;
  if (pageOverride !== null) cf.page = pageOverride;
  cf.loading = true;
  try {
    const res = await api.searchCurseForge({
      gameId: cf.gameId || '83374',
      query: cf.query,
      sort: cf.sort,
      page: cf.page,
    });
    cf.configured = Boolean(res.configured);
    cf.results = res.hits || [];
    cf.totalHits = Number(res.totalHits || 0);
    cf.page = Number(res.page || 1);
    cf.totalPages = Number(res.totalPages || 1);
    cf.notice = res.notice || '';
    cf.loadedOnce = true;
  } catch (err) {
    toast(err.message, 'error');
    cf.results = [];
  } finally {
    cf.loading = false;
  }
}

export async function initPluginsView(targetInstanceId = null) {
  const instId = targetInstanceId || getPreferredInstanceId();
  const changedInst = targetInstanceId && targetInstanceId !== state.plugins.instanceId;
  state.plugins.instanceId = instId;
  const inst = state.instances.find((i) => i.id === instId);
  if (changedInst) {
    if (isMinecraftInst(inst)) state.plugins.source = 'modrinth';
    else if (isArkAscendedInst(inst)) state.plugins.source = 'curseforge';
    else state.plugins.source = 'workshop';
    state.plugins.subTab = 'browse';
    state.plugins.workshop.appId = guessSteamAppId(inst);
    state.plugins.workshop.page = 1;
    state.plugins.workshop.query = '';
    state.plugins.workshop.loadedAppId = '';
    state.plugins.curseforge.page = 1;
    state.plugins.curseforge.query = '';
  }

  let activeSource = getActiveSource(inst);
  const tasks = [];
  if (activeSource === 'curseforge') {
    if (instId && hasPerm('files:read')) tasks.push(loadCurseForgeMods(instId));
    if (!state.plugins.curseforge.loadedOnce) tasks.push(searchCurseForgeCatalog(1));
    await Promise.all(tasks);
  } else if (activeSource === 'workshop') {
    if (!state.plugins.workshop.appId) state.plugins.workshop.appId = guessSteamAppId(inst);
    if (instId && hasPerm('files:read')) tasks.push(loadWorkshopMods(instId));
    await Promise.all(tasks);
    // Auto-switch ARK: Survival Ascended (2399830) instances to CurseForge even if instance name omits "Ascended"
    if (state.plugins.workshop.appId === '2399830') {
      state.plugins.source = 'curseforge';
      activeSource = 'curseforge';
      const cfTasks = [];
      if (instId && hasPerm('files:read')) cfTasks.push(loadCurseForgeMods(instId));
      if (!state.plugins.curseforge.loadedOnce) cfTasks.push(searchCurseForgeCatalog(1));
      await Promise.all(cfTasks);
    } else if (state.plugins.workshop.appId && state.plugins.workshop.loadedAppId !== state.plugins.workshop.appId) {
      await searchWorkshopCatalog(1);
    }
  } else {
    if (instId && hasPerm('files:read')) tasks.push(loadInstalledPlugins(instId));
    if (!state.plugins.loadedOnce) tasks.push(searchModrinthCatalog());
    await Promise.all(tasks);
  }
}

function openVersionInstallModal(project, { onInstalled }) {
  const p = state.plugins;
  const inst = state.instances.find((i) => i.id === p.instanceId);
  const targetFolder = p.kind === 'mod' ? 'mods' : 'plugins';

  openModal({
    title: `Install ${project.title}`,
    width: '560px',
    bodyHtml: `<div style="padding:20px 0;text-align:center;color:var(--text-secondary)">Loading compatible versions from Modrinth...</div>`,
    footHtml: `<button type="button" class="btn" data-close-modal>Cancel</button>`,
  });

  api
    .getPluginVersions(project.projectId, p.kind, p.loader, p.version)
    .then((res) => {
      const versions = res.versions || [];
      if (!versions.length) {
        openModal({
          title: `Install ${project.title}`,
          width: '480px',
          bodyHtml: `<div class="form-error" style="display:block">No downloadable versions matched the current loader/version filter. Try clearing the filter.</div>`,
          footHtml: `<button type="button" class="btn" data-close-modal>Close</button>`,
        });
        return;
      }
      openModal({
        title: `Install ${project.title}`,
        width: '580px',
        bodyHtml: `
          <div id="pi-err" class="form-error" style="display:none"></div>
          <p style="margin:0 0 12px;font-size:0.84rem;color:var(--text-secondary)">
            Installing into <strong class="mono">${esc(inst?.name || p.instanceId)}</strong> → <code class="mono">${targetFolder}/</code>
          </p>
          <div class="field">
            <label for="pi-version">Choose Version</label>
            <select class="select mono" id="pi-version">
              ${versions
                .map(
                  (v, idx) =>
                    `<option value="${idx}">${esc(v.versionNumber)} • ${esc((v.loaders || []).join('/'))} • MC ${esc((v.gameVersions || []).slice(0, 3).join(', '))} (${formatBytes(v.size)})</option>`
                )
                .join('')}
            </select>
          </div>
          <div style="font-size:0.78rem;color:var(--text-muted)">
            File: <span class="mono" id="pi-filename">${esc(versions[0].filename)}</span>
          </div>
        `,
        footHtml: `
          <button type="button" class="btn" data-close-modal>Cancel</button>
          <button type="button" class="btn btn-primary" id="pi-install-btn">${icon('download', 'icon-sm')} Install to /${targetFolder}</button>
        `,
        onMount: (d) => {
          const sel = d.querySelector('#pi-version');
          const fnEl = d.querySelector('#pi-filename');
          const errEl = d.querySelector('#pi-err');
          const btn = d.querySelector('#pi-install-btn');
          sel.onchange = () => {
            const v = versions[Number(sel.value)];
            if (v) fnEl.textContent = v.filename;
          };
          btn.onclick = async () => {
            const chosen = versions[Number(sel.value)];
            if (!chosen) return;
            errEl.style.display = 'none';
            btn.disabled = true;
            btn.textContent = 'Downloading & Installing...';
            try {
              const out = await api.installPlugin(p.instanceId, {
                kind: p.kind,
                projectId: project.projectId,
                title: project.title,
                filename: chosen.filename,
                downloadUrl: chosen.url,
              });
              toast(`Installed "${out.filename}" into /${out.folder} — restart server to load it.`, 'ok');
              closeModal();
              if (onInstalled) onInstalled();
            } catch (err) {
              errEl.textContent = err.message;
              errEl.style.display = 'block';
              btn.disabled = false;
              btn.innerHTML = `${icon('download', 'icon-sm')} Install to /${targetFolder}`;
            }
          };
        },
      });
    })
    .catch((err) => {
      openModal({
        title: `Install ${project.title}`,
        width: '480px',
        bodyHtml: `<div class="form-error" style="display:block">${esc(err.message)}</div>`,
        footHtml: `<button type="button" class="btn" data-close-modal>Close</button>`,
      });
    });
}

function renderWorkshopSection(container, { selectedInst, onRerender }) {
  const p = state.plugins;
  const ws = p.workshop;
  const canWrite = hasPerm('files:write');
  const canPower = hasPerm('instances:power');
  const isConan = /conan\s*exiles/i.test(`${selectedInst?.name || ''} ${selectedInst?.module || ''}`);
  const addedSet = new Set(ws.addedIds || []);
  const hasPreset = STEAM_GAME_PRESETS.some((g) => g.appId === ws.appId);
  const allPakPaths = (ws.pakFiles || []).map((f) => f.path);

  const browseHtml = `
    <div class="toolbar" style="margin-bottom:14px">
      <form id="ws-search-form" class="toolbar-group" style="flex:1 1 260px;min-width:0">
        <div class="search-box" style="flex:1 1 180px;min-width:0;max-width:440px">
          ${icon('search', 'icon-sm')}
          <input class="input" id="ws-query" type="search" enterkeyhint="search" autocapitalize="none" autocorrect="off" spellcheck="false" value="${esc(ws.query)}" placeholder="Search Steam Workshop or paste a Mod ID / URL..." aria-label="Search Steam Workshop" />
        </div>
        <button class="btn btn-primary btn-sm" type="submit">${icon('search', 'icon-sm')} Search</button>
      </form>
      <div class="toolbar-group">
        <select class="select" id="ws-game-select" style="flex:1 1 160px;min-width:0;max-width:100%;padding:6px 10px;font-size:0.82rem" aria-label="Steam game">
          ${!hasPreset && ws.appId ? `<option value="${esc(ws.appId)}" selected>Detected AppID (${esc(ws.appId)})</option>` : ''}
          ${!ws.appId ? `<option value="" selected>Choose Steam Game...</option>` : ''}
          ${STEAM_GAME_PRESETS.map((g) => `<option value="${esc(g.appId)}" ${ws.appId === g.appId ? 'selected' : ''}>${esc(g.label)}</option>`).join('')}
        </select>
        <select class="select" id="ws-sort" style="flex:1 1 120px;min-width:0;max-width:100%;padding:6px 10px;font-size:0.82rem" aria-label="Sort Workshop items">
          <option value="trend" ${ws.sort === 'trend' ? 'selected' : ''}>Trending</option>
          <option value="toprated" ${ws.sort === 'toprated' ? 'selected' : ''}>Top Rated</option>
          <option value="mostrecent" ${ws.sort === 'mostrecent' ? 'selected' : ''}>Most Recent</option>
          <option value="lastupdated" ${ws.sort === 'lastupdated' ? 'selected' : ''}>Recently Updated</option>
        </select>
      </div>
    </div>

    ${
      !ws.appId
        ? `<div class="empty-state"><p>Select a Steam Workshop game above to browse mods and add Workshop IDs to this instance.</p></div>`
        : ws.loading
          ? `<div class="empty-state"><p>Searching Steam Workshop (AppID ${esc(ws.appId)})...</p></div>`
          : ws.results.length
            ? `<div class="ws-meta-bar">
                 <span>${ws.totalHits.toLocaleString()} items on Steam Workshop (AppID <code class="mono">${esc(ws.appId)}</code>) • Page ${ws.page} of ${Math.max(1, ws.totalPages)}</span>
                 <div class="toolbar-group">
                   <button type="button" class="btn btn-sm" id="ws-prev-btn" ${ws.page <= 1 ? 'disabled' : ''}>Prev</button>
                   <button type="button" class="btn btn-sm" id="ws-next-btn" ${ws.page >= ws.totalPages ? 'disabled' : ''}>Next</button>
                 </div>
               </div>
               <div class="plugin-grid">
                 ${ws.results
                   .map((item) => {
                     const isAdded = addedSet.has(item.id);
                     return `
                       <article class="plugin-card">
                         <div class="plugin-head">
                           ${
                             item.previewUrl
                               ? `<img class="ws-thumb" src="${esc(item.previewUrl)}" alt="" loading="lazy" />`
                               : `<div class="ws-thumb plugin-icon-fallback">${icon('puzzle')}</div>`
                           }
                           <div style="min-width:0;flex:1">
                             <h3 class="plugin-title" title="${esc(item.title)}">${esc(item.title)}</h3>
                             <div class="plugin-meta">${formatCount(item.subscriptions)} subs • ${item.fileSize ? formatBytes(item.fileSize) : 'Size N/A'}</div>
                             <div class="ws-id-row">
                               <button type="button" class="copy-addr" data-copy-id="${esc(item.id)}" title="Copy Steam Workshop ID">ID: ${esc(item.id)} ${icon('copy', 'icon-sm')}</button>
                             </div>
                           </div>
                         </div>
                         <p class="plugin-desc">${esc(item.description || 'No description provided.')}</p>
                         <div class="plugin-tags">
                           ${(item.tags || []).slice(0, 3).map((t) => `<span class="badge badge-neutral">${esc(t)}</span>`).join('')}
                           ${isAdded ? `<span class="badge badge-running">Added</span>` : ''}
                         </div>
                         <div class="inst-foot" style="padding-top:10px">
                           <a class="btn btn-sm btn-ghost" href="${esc(item.workshopUrl)}" target="_blank" rel="noopener noreferrer">${icon('external', 'icon-sm')} Steam</a>
                           ${
                             canWrite
                               ? isAdded
                                 ? `<button type="button" class="btn btn-sm btn-ok" data-ws-toggle="${esc(item.id)}" data-ws-action="remove" title="Remove from instance">✓ Added</button>`
                                 : `<button type="button" class="btn btn-sm btn-primary" data-ws-toggle="${esc(item.id)}" data-ws-action="add">${icon('plus', 'icon-sm')} Add ID</button>`
                               : `<span class="badge badge-neutral">${icon('lock', 'icon-sm')} Read-Only</span>`
                           }
                         </div>
                       </article>
                     `;
                   })
                   .join('')}
               </div>
               ${
                 ws.totalPages > 1
                   ? `<div class="ws-meta-bar" style="margin-top:14px;margin-bottom:0">
                        <span>Page ${ws.page} of ${ws.totalPages}</span>
                        <div class="toolbar-group">
                          <button type="button" class="btn btn-sm" id="ws-prev-btn-b" ${ws.page <= 1 ? 'disabled' : ''}>Previous Page</button>
                          <button type="button" class="btn btn-sm" id="ws-next-btn-b" ${ws.page >= ws.totalPages ? 'disabled' : ''}>Next Page</button>
                        </div>
                      </div>`
                   : ''
               }`
            : `<div class="empty-state"><p>No matching Steam Workshop items found for AppID ${esc(ws.appId)}. Try another search term or paste a Workshop ID directly.</p></div>`
    }
  `;

  const addedHtml = `
    ${
      canWrite
        ? `<div class="card" style="padding:14px 16px;margin-bottom:14px">
             <form id="ws-quick-add-form" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
               <input class="input mono" id="ws-quick-ids" type="text" style="flex:1 1 220px;min-width:0" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="done" placeholder="Paste Steam Workshop ID(s) or URLs (e.g. 880454836, 2377569193)..." aria-label="Quick add Steam Workshop mod IDs" />
               <button type="submit" class="btn btn-primary btn-sm">${icon('plus', 'icon-sm')} Add Mod ID(s)</button>
               ${
                 canPower
                   ? `<button type="button" class="btn btn-sm btn-ok" id="ws-update-server-btn">${icon('download', 'icon-sm')} Update &amp; Download Mods</button>`
                   : ''
               }
             </form>
           </div>`
        : ''
    }

    ${
      isConan && allPakPaths.length
        ? `<div class="info-banner" style="justify-content:space-between;flex-wrap:wrap">
             <span>${icon('file', 'icon-sm')} Found <strong>${allPakPaths.length}</strong> downloaded <code class="mono">.pak</code> file(s) in <code class="mono">ConanSandbox/Mods/</code> for your AMP <strong>Mods List</strong>.</span>
             <button type="button" class="btn btn-sm" id="ws-copy-paks-btn">${icon('copy', 'icon-sm')} Copy .pak Paths</button>
           </div>`
        : ''
    }

    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>Mod</th>
            <th>Workshop ID</th>
            <th>Status</th>
            <th>Size</th>
            <th>Updated</th>
            <th style="text-align:right">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${
            ws.items.length
              ? ws.items
                  .map(
                    (m) => `
                      <tr>
                        <td>
                          <div style="display:flex;align-items:center;gap:10px;min-width:200px">
                            ${
                              m.previewUrl
                                ? `<img src="${esc(m.previewUrl)}" alt="" style="width:48px;height:32px;object-fit:cover;border-radius:6px;flex-shrink:0;background:var(--bg-elevated)" loading="lazy" />`
                                : `<div style="width:48px;height:32px;border-radius:6px;background:var(--bg-elevated);display:flex;align-items:center;justify-content:center;flex-shrink:0">${icon('puzzle', 'icon-sm')}</div>`
                            }
                            <div style="min-width:0">
                              <strong style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:300px">${esc(m.title)}</strong>
                              ${
                                m.pakPaths?.length
                                  ? `<span class="mono" style="font-size:0.72rem;color:var(--text-muted)">${esc(m.pakPaths.join(', '))}</span>`
                                  : ''
                              }
                            </div>
                          </div>
                        </td>
                        <td><button type="button" class="copy-addr" data-copy-id="${esc(m.id)}">${esc(m.id)} ${icon('copy', 'icon-sm')}</button></td>
                        <td>${
                          m.downloaded
                            ? `<span class="badge badge-running">Downloaded</span>`
                            : `<span class="badge badge-starting">Pending Update</span>`
                        }</td>
                        <td class="tabular">${m.fileSize ? formatBytes(m.fileSize) : '—'}</td>
                        <td style="font-size:0.79rem;color:var(--text-secondary)">${m.updatedAt ? esc(formatRelative(m.updatedAt)) : '—'}</td>
                        <td style="text-align:right;white-space:nowrap">
                          <a class="btn btn-sm btn-ghost" href="${esc(m.workshopUrl)}" target="_blank" rel="noopener noreferrer" aria-label="View on Steam">${icon('external', 'icon-sm')}</a>
                          ${
                            canWrite
                              ? `<button type="button" class="btn btn-sm btn-danger" data-ws-toggle="${esc(m.id)}" data-ws-action="remove" aria-label="Remove ${esc(m.id)}">${icon('trash', 'icon-sm')}</button>`
                              : ''
                          }
                        </td>
                      </tr>
                    `
                  )
                  .join('')
              : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:30px">No Steam Workshop mod IDs added yet. Use <strong>Browse Workshop</strong> or paste IDs above.</td></tr>`
          }
        </tbody>
      </table>
    </div>
  `;

  return {
    bannerHtml: isConan
      ? `<div class="info-banner">${icon('puzzle', 'icon-sm')}<span><strong>Conan Exiles Mod Flow:</strong> Click <strong>+ Add ID</strong> to save Workshop IDs to AMP's <code class="mono">SteamWorkshop.WorkshopItemIDs</code>, then click <strong>Update &amp; Download Mods</strong> so SteamCMD pulls the <code class="mono">.pak</code> files into <code class="mono">ConanSandbox/Mods/</code>. Load order uses <code class="mono">&lt;id&gt;/&lt;file&gt;.pak</code> in AMP's <em>Mods List</em>.</span></div>`
      : `<div class="info-banner">${icon('puzzle', 'icon-sm')}<span><strong>Steam Workshop:</strong> Add mod IDs directly to AMP's <code class="mono">SteamWorkshop.WorkshopItemIDs</code> list, then run <strong>Update &amp; Download Mods</strong> to pull them via SteamCMD.</span></div>`,
    contentHtml: p.subTab === 'browse' ? browseHtml : addedHtml,
    bind: () => {
      container.querySelectorAll('[data-copy-id]').forEach((btn) => {
        btn.onclick = (e) => {
          e.stopPropagation();
          const id = btn.dataset.copyId;
          navigator.clipboard?.writeText(id)
            .then(() => toast(`Copied Workshop ID ${id}`, 'ok'))
            .catch(() => toast('Could not copy ID.', 'error'));
        };
      });

      container.querySelector('#ws-copy-paks-btn')?.addEventListener('click', () => {
        const text = allPakPaths.join('\n');
        navigator.clipboard?.writeText(text)
          .then(() => toast(`Copied ${allPakPaths.length} .pak path(s).`, 'ok'))
          .catch(() => toast('Could not copy paths.', 'error'));
      });

      container.querySelector('#ws-search-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        ws.query = container.querySelector('#ws-query').value.trim();
        await searchWorkshopCatalog(1);
        onRerender();
      });

      container.querySelector('#ws-game-select')?.addEventListener('change', async (e) => {
        if (e.target.value === '2399830') {
          state.plugins.source = 'curseforge';
          state.plugins.subTab = 'browse';
          await Promise.all([loadCurseForgeMods(p.instanceId), searchCurseForgeCatalog(1)]);
          onRerender();
          return;
        }
        ws.appId = e.target.value;
        ws.page = 1;
        await searchWorkshopCatalog(1);
        onRerender();
      });

      container.querySelector('#ws-sort')?.addEventListener('change', async (e) => {
        ws.sort = e.target.value;
        await searchWorkshopCatalog(1);
        onRerender();
      });

      const goPrev = async () => {
        if (ws.page > 1) {
          await searchWorkshopCatalog(ws.page - 1);
          onRerender();
        }
      };
      const goNext = async () => {
        if (ws.page < ws.totalPages) {
          await searchWorkshopCatalog(ws.page + 1);
          onRerender();
        }
      };
      container.querySelector('#ws-prev-btn')?.addEventListener('click', goPrev);
      container.querySelector('#ws-prev-btn-b')?.addEventListener('click', goPrev);
      container.querySelector('#ws-next-btn')?.addEventListener('click', goNext);
      container.querySelector('#ws-next-btn-b')?.addEventListener('click', goNext);

      container.querySelectorAll('[data-ws-toggle]').forEach((btn) => {
        btn.onclick = async () => {
          const modId = btn.dataset.wsToggle;
          const action = btn.dataset.wsAction;
          btn.disabled = true;
          try {
            await api.updateWorkshopMods(p.instanceId, { action, modId });
            toast(
              action === 'add'
                ? `Added Workshop ID ${modId} to ${selectedInst?.name || 'instance'}.`
                : `Removed Workshop ID ${modId}.`,
              'ok'
            );
            await loadWorkshopMods(p.instanceId);
            onRerender();
          } catch (err) {
            toast(err.message, 'error');
            btn.disabled = false;
          }
        };
      });

      container.querySelector('#ws-quick-add-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = container.querySelector('#ws-quick-ids');
        const raw = input.value.trim();
        if (!raw) return;
        const tokens = raw.split(/[\s,;]+/).filter(Boolean);
        try {
          const res = await api.updateWorkshopMods(p.instanceId, { action: 'add', modIds: tokens });
          input.value = '';
          toast(`Updated Workshop list (${res.workshopIds.length} total IDs).`, 'ok');
          await loadWorkshopMods(p.instanceId);
          onRerender();
        } catch (err) {
          toast(err.message, 'error');
        }
      });

      container.querySelector('#ws-update-server-btn')?.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: `Update ${selectedInst?.name || 'instance'} via SteamCMD?`,
          message: 'This triggers AMP to download queued Steam Workshop mods and validate game files.',
          confirmText: 'Run Update',
          danger: false,
        });
        if (!ok) return;
        try {
          await api.triggerWorkshopUpdate(p.instanceId);
          toast('Triggered AMP UpdateApplication — check the Console tab for SteamCMD progress.', 'ok');
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    },
  };
}

function renderCurseForgeSection(container, { selectedInst, onRerender }) {
  const p = state.plugins;
  const cf = p.curseforge;
  const canWrite = hasPerm('files:write');
  const activeSet = new Set(cf.modsIds || []);
  const passiveSet = new Set(cf.passiveIds || []);
  const itemMeta = new Map((cf.items || []).map((x) => [x.id, x]));

  const bannerHtml = `<div class="info-banner">${icon('puzzle', 'icon-sm')}<span><strong>ARK: Survival Ascended (CurseForge):</strong> Mods are saved directly into AMP's <code class="mono">modslist</code> / <code class="mono">passivemodslist</code> (with <code class="mono">Use Mods</code> &amp; <code class="mono">Use Passive Mods</code> managed safely). Restart the instance after saving so ARK downloads them.</span></div>`;

  const quickAddHtml = canWrite
    ? `<div class="card" style="padding:14px 16px;margin-bottom:14px">
         <form id="cf-quick-add-form" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
           <label for="cf-quick-id" style="font-size:0.82rem;font-weight:600">Quick-add CurseForge Mod ID(s):</label>
           <input class="input mono" id="cf-quick-id" type="text" placeholder="e.g. 900062, 893657 or CurseForge URL" style="flex:1 1 240px;min-width:0;max-width:420px" />
           <button type="submit" class="btn btn-primary btn-sm" data-cf-target="add_active">${icon('plus', 'icon-sm')} Add Active</button>
           <button type="submit" class="btn btn-sm" data-cf-target="add_passive">${icon('plus', 'icon-sm')} Add Passive</button>
           <a class="btn btn-sm btn-ghost" href="https://www.curseforge.com/ark-survival-ascended/mods" target="_blank" rel="noopener noreferrer">${icon('external', 'icon-sm')} Open CurseForge</a>
         </form>
       </div>`
    : '';

  const browseHtml = `
    ${
      !cf.configured
        ? `<div class="info-banner warn" style="margin-bottom:14px">${icon('shield', 'icon-sm')}<span>${esc(cf.notice || 'Live CurseForge search needs the optional CF_API_KEY Worker secret (free from console.curseforge.com). You can paste Mod IDs directly below anytime!')}</span></div>`
        : ''
    }
    ${quickAddHtml}
    <div class="toolbar" style="margin-bottom:14px">
      <form id="cf-search-form" class="toolbar-group" style="flex:1 1 260px;min-width:0">
        <div class="search-box" style="flex:1 1 180px;min-width:0;max-width:440px">
          ${icon('search', 'icon-sm')}
          <input class="input" id="cf-query" type="search" enterkeyhint="search" autocapitalize="none" autocorrect="off" spellcheck="false" value="${esc(cf.query)}" placeholder="Search CurseForge mods or paste a Mod ID / URL..." aria-label="Search CurseForge" />
        </div>
        <button class="btn btn-primary btn-sm" type="submit">${icon('search', 'icon-sm')} Search</button>
      </form>
      <div class="toolbar-group">
        <select class="select" id="cf-sort" style="flex:1 1 130px;min-width:0;max-width:100%;padding:6px 10px;font-size:0.82rem" aria-label="Sort CurseForge mods">
          <option value="popularity" ${cf.sort === 'popularity' ? 'selected' : ''}>Popularity</option>
          <option value="featured" ${cf.sort === 'featured' ? 'selected' : ''}>Featured</option>
          <option value="downloads" ${cf.sort === 'downloads' ? 'selected' : ''}>Most Downloads</option>
          <option value="lastupdated" ${cf.sort === 'lastupdated' ? 'selected' : ''}>Last Updated</option>
          <option value="name" ${cf.sort === 'name' ? 'selected' : ''}>Name</option>
        </select>
      </div>
    </div>

    ${
      cf.loading
        ? `<div class="empty-state"><p>Searching CurseForge (ARK: Survival Ascended)...</p></div>`
        : cf.results.length
          ? `<div class="ws-meta-bar">
               <span>${cf.totalHits.toLocaleString()} mods on CurseForge • Page ${cf.page} of ${Math.max(1, cf.totalPages)}</span>
               <div class="toolbar-group">
                 <button type="button" class="btn btn-sm" id="cf-prev-btn" ${cf.page <= 1 ? 'disabled' : ''}>Prev</button>
                 <button type="button" class="btn btn-sm" id="cf-next-btn" ${cf.page >= cf.totalPages ? 'disabled' : ''}>Next</button>
               </div>
             </div>
             <div class="plugin-grid">
               ${cf.results
                 .map((item) => {
                   const inActive = activeSet.has(item.id);
                   const inPassive = passiveSet.has(item.id);
                   return `
                     <article class="plugin-card">
                       <div class="plugin-head">
                         ${
                           item.thumbnailUrl
                             ? `<img class="ws-thumb" src="${esc(item.thumbnailUrl)}" alt="" loading="lazy" />`
                             : `<div class="ws-thumb plugin-icon-fallback">${icon('puzzle')}</div>`
                         }
                         <div style="min-width:0;flex:1">
                           <h3 class="plugin-title" title="${esc(item.title)}">${esc(item.title)}</h3>
                           <div class="plugin-meta">${formatCount(item.downloads)} downloads${item.author ? ` • ${esc(item.author)}` : ''}</div>
                           <div class="ws-id-row">
                             <button type="button" class="copy-addr" data-cf-copy="${esc(item.id)}" title="Copy CurseForge Mod ID">ID: ${esc(item.id)} ${icon('copy', 'icon-sm')}</button>
                           </div>
                         </div>
                       </div>
                       <p class="plugin-desc">${esc(item.summary || 'No description provided.')}</p>
                       <div class="plugin-tags">
                         ${(item.categories || []).slice(0, 3).map((c) => `<span class="badge badge-neutral">${esc(c)}</span>`).join('')}
                         ${inActive ? `<span class="badge badge-running">Active</span>` : ''}
                         ${inPassive ? `<span class="badge badge-starting">Passive</span>` : ''}
                       </div>
                       <div class="inst-foot" style="padding-top:10px;gap:6px;flex-wrap:wrap">
                         <a class="btn btn-sm btn-ghost" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${icon('external', 'icon-sm')} CurseForge</a>
                         ${
                           canWrite
                             ? `${
                                 inActive
                                   ? `<button type="button" class="btn btn-sm btn-ok" data-cf-action="remove_active" data-cf-id="${esc(item.id)}">✓ Active</button>`
                                   : `<button type="button" class="btn btn-sm btn-primary" data-cf-action="add_active" data-cf-id="${esc(item.id)}">${icon('plus', 'icon-sm')} Active</button>`
                               }
                                ${
                                  inPassive
                                    ? `<button type="button" class="btn btn-sm btn-ok" data-cf-action="remove_passive" data-cf-id="${esc(item.id)}">✓ Passive</button>`
                                    : `<button type="button" class="btn btn-sm" data-cf-action="add_passive" data-cf-id="${esc(item.id)}">Passive</button>`
                                }`
                             : ''
                         }
                       </div>
                     </article>`;
                 })
                 .join('')}
             </div>`
          : `<div class="empty-state">
               ${icon('puzzle', 'icon-lg')}
               <p>${
                 cf.configured
                   ? 'No CurseForge mods matched that search. Try a different keyword or paste a numeric Mod ID.'
                   : 'Live browsing is waiting for the optional <code class="mono">CF_API_KEY</code> secret — use <strong>Quick-add CurseForge Mod ID(s)</strong> above or browse on CurseForge directly.'
               }</p>
             </div>`
    }
  `;

  const renderChipList = (ids, removeAction) =>
    ids.length
      ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">
           ${ids
             .map((id) => {
               const meta = itemMeta.get(id);
               const label = meta && meta.title !== 'CurseForge Mod ' + id ? `${meta.title} (${id})` : id;
               return `<span class="badge badge-neutral" style="display:inline-flex;align-items:center;gap:6px;padding:5px 9px">
                         <span class="mono" style="font-size:0.78rem">${esc(label)}</span>
                         ${canWrite ? `<button type="button" class="btn-ghost" data-cf-action="${removeAction}" data-cf-id="${esc(id)}" aria-label="Remove ${esc(id)}" style="border:none;padding:0 2px;cursor:pointer;color:var(--text-muted);line-height:1">✕</button>` : ''}
                       </span>`;
             })
             .join('')}
         </div>`
      : `<p style="font-size:0.82rem;color:var(--text-muted);margin:0 0 10px">No mod IDs configured yet.</p>`;

  const installedHtml = `
    <div style="display:grid;gap:14px">
      <div class="card" style="padding:16px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px">
          <div>
            <strong style="font-size:0.95rem">Active Mods (<code class="mono">modslist</code>)</strong>
            <div style="font-size:0.78rem;color:var(--text-muted)">Loaded in order via <code class="mono">-mods=...</code> on startup.</div>
          </div>
          ${cf.modsIds.length ? `<button type="button" class="btn btn-sm" id="cf-copy-active-flag">${icon('copy', 'icon-sm')} Copy -mods Flag</button>` : ''}
        </div>
        ${renderChipList(cf.modsIds, 'remove_active')}
        ${canWrite ? `<textarea class="textarea mono" id="cf-active-textarea" rows="3" placeholder="Paste comma, space, or newline separated CurseForge Mod IDs (e.g. 900062,893657)">${esc(cf.modsIds.join(','))}</textarea>` : ''}
      </div>

      <div class="card" style="padding:16px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px">
          <div>
            <strong style="font-size:0.95rem">Passive Mods (<code class="mono">passivemodslist</code>)</strong>
            <div style="font-size:0.78rem;color:var(--text-muted)">Loaded passively via <code class="mono">-passivemods=...</code> (automatically disabled if empty so AMP always boots cleanly).</div>
          </div>
          ${cf.passiveIds.length ? `<button type="button" class="btn btn-sm" id="cf-copy-passive-flag">${icon('copy', 'icon-sm')} Copy -passivemods Flag</button>` : ''}
        </div>
        ${renderChipList(cf.passiveIds, 'remove_passive')}
        ${canWrite ? `<textarea class="textarea mono" id="cf-passive-textarea" rows="2" placeholder="Optional passive CurseForge Mod IDs (e.g. 927090)">${esc(cf.passiveIds.join(','))}</textarea>` : ''}
      </div>

      ${
        canWrite
          ? `<div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap">
               <button type="button" class="btn btn-primary" id="cf-save-both-btn">${icon('check', 'icon-sm')} Save Mod Lists to AMP</button>
             </div>`
          : ''
      }
    </div>
  `;

  const copyText = async (txt, msg) => {
    try {
      await navigator.clipboard.writeText(txt);
      toast(msg, 'ok');
    } catch {
      toast('Clipboard unavailable — please copy manually.', 'error');
    }
  };

  return {
    bannerHtml,
    contentHtml: p.subTab === 'installed' ? installedHtml : browseHtml,
    bind: () => {
      container.querySelector('#cf-search-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        cf.query = container.querySelector('#cf-query').value.trim();
        await searchCurseForgeCatalog(1);
        onRerender();
      });
      container.querySelector('#cf-sort')?.addEventListener('change', async (e) => {
        cf.sort = e.target.value;
        await searchCurseForgeCatalog(1);
        onRerender();
      });
      container.querySelector('#cf-prev-btn')?.addEventListener('click', async () => {
        if (cf.page > 1) { await searchCurseForgeCatalog(cf.page - 1); onRerender(); }
      });
      container.querySelector('#cf-next-btn')?.addEventListener('click', async () => {
        if (cf.page < cf.totalPages) { await searchCurseForgeCatalog(cf.page + 1); onRerender(); }
      });

      let quickTarget = 'add_active';
      container.querySelectorAll('[data-cf-target]').forEach((b) => {
        b.addEventListener('click', () => { quickTarget = b.dataset.cfTarget; });
      });
      container.querySelector('#cf-quick-add-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const raw = container.querySelector('#cf-quick-id').value.trim();
        if (!raw) return;
        try {
          const res = await api.updateCurseForgeMods(p.instanceId, { action: quickTarget, modId: raw });
          toast(`Saved to AMP (${res.modsIds.length} active, ${res.passiveIds.length} passive).`, 'ok');
          await loadCurseForgeMods(p.instanceId);
          onRerender();
        } catch (err) {
          toast(err.message, 'error');
        }
      });

      container.querySelectorAll('[data-cf-copy]').forEach((btn) => {
        btn.onclick = () => copyText(btn.dataset.cfCopy, `Copied ID ${btn.dataset.cfCopy}.`);
      });
      container.querySelector('#cf-copy-active-flag')?.addEventListener('click', () =>
        copyText(`-mods=${cf.modsIds.join(',')}`, 'Copied -mods flag.')
      );
      container.querySelector('#cf-copy-passive-flag')?.addEventListener('click', () =>
        copyText(`-passivemods=${cf.passiveIds.join(',')}`, 'Copied -passivemods flag.')
      );

      container.querySelectorAll('[data-cf-action]').forEach((btn) => {
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            const res = await api.updateCurseForgeMods(p.instanceId, {
              action: btn.dataset.cfAction,
              modId: btn.dataset.cfId,
            });
            toast(`Updated CurseForge list (${res.modsIds.length} active, ${res.passiveIds.length} passive).`, 'ok');
            await loadCurseForgeMods(p.instanceId);
            onRerender();
          } catch (err) {
            toast(err.message, 'error');
            btn.disabled = false;
          }
        };
      });

      container.querySelector('#cf-save-both-btn')?.addEventListener('click', async () => {
        const modsIds = container.querySelector('#cf-active-textarea')?.value ?? '';
        const passiveIds = container.querySelector('#cf-passive-textarea')?.value ?? '';
        try {
          const res = await api.updateCurseForgeMods(p.instanceId, { action: 'set', modsIds, passiveIds });
          toast(`Saved CurseForge lists (${res.modsIds.length} active, ${res.passiveIds.length} passive).`, 'ok');
          await loadCurseForgeMods(p.instanceId);
          onRerender();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    },
  };
}

export function renderPlugins(container, { onRerender }) {
  if (!hasPerm('files:read')) {
    container.innerHTML = `<div class="empty-state">${icon('lock', 'icon-lg')}<p>Your account does not have access to browse or manage plugins and mods.</p></div>`;
    return;
  }
  if (!state.instances.length) {
    container.innerHTML = `<div class="empty-state"><p>No instances are assigned to your account.</p></div>`;
    return;
  }

  const p = state.plugins;
  if (!p.instanceId) p.instanceId = getPreferredInstanceId();
  const canWrite = hasPerm('files:write');
  const canDelete = hasPerm('files:delete');
  const selectedInst = state.instances.find((i) => i.id === p.instanceId);
  const activeSource = getActiveSource(selectedInst);
  const isMc = isMinecraftInst(selectedInst);

  let bannerHtml = '';
  let contentHtml = '';
  let bindSub = () => {};

  if (activeSource === 'curseforge') {
    const cfUI = renderCurseForgeSection(container, { selectedInst, onRerender });
    bannerHtml = cfUI.bannerHtml;
    contentHtml = cfUI.contentHtml;
    bindSub = cfUI.bind;
  } else if (activeSource === 'workshop') {
    const wsUI = renderWorkshopSection(container, { selectedInst, onRerender });
    bannerHtml = wsUI.bannerHtml;
    contentHtml = wsUI.contentHtml;
    bindSub = wsUI.bind;
  } else {
    const loaders = p.kind === 'mod' ? MOD_LOADERS : PLUGIN_LOADERS;
    const installedNames = new Set((p.installed || []).map((x) => x.name.toLowerCase()));

    bannerHtml = isMc
      ? `<div class="info-banner">${icon('puzzle', 'icon-sm')}<span><strong>Tip:</strong> Plugins load on <strong>Paper / Spigot / Purpur</strong> (<code class="mono">/plugins</code>) and Mods load on <strong>Fabric / Forge / NeoForge</strong> (<code class="mono">/mods</code>). Restart the instance after installing so changes take effect.</span></div>`
      : `<div class="info-banner warn">${icon('puzzle', 'icon-sm')}<span>This Modrinth catalog is for Minecraft-compatible plugins and mods. Switch to <strong>Steam Workshop</strong> for games like Conan Exiles.</span></div>`;

    const browseHtml = `
      <div class="toolbar" style="margin-bottom:14px">
        <form id="pl-search-form" class="toolbar-group" style="flex:1 1 260px;min-width:0">
          <div class="search-box" style="flex:1 1 180px;min-width:0;max-width:420px">
            ${icon('search', 'icon-sm')}
            <input class="input" id="pl-query" type="search" enterkeyhint="search" autocapitalize="none" autocorrect="off" spellcheck="false" value="${esc(p.query)}" placeholder="Search Modrinth ${p.kind === 'mod' ? 'mods' : 'plugins'} (e.g. Essentials, LuckPerms, WorldEdit)..." aria-label="Search plugins and mods" />
          </div>
          <button class="btn btn-primary btn-sm" type="submit">${icon('search', 'icon-sm')} Search</button>
        </form>
        <div class="toolbar-group">
          <div class="seg-control" role="group" aria-label="Catalog type">
            <button type="button" class="seg-btn ${p.kind === 'plugin' ? 'active' : ''}" data-kind="plugin">Plugins</button>
            <button type="button" class="seg-btn ${p.kind === 'mod' ? 'active' : ''}" data-kind="mod">Mods</button>
          </div>
          <select class="select" id="pl-loader" style="flex:1 1 125px;min-width:0;max-width:100%;padding:6px 10px;font-size:0.82rem" aria-label="Filter by loader">
            ${loaders.map((l) => `<option value="${esc(l.value)}" ${p.loader === l.value ? 'selected' : ''}>${esc(l.label)}</option>`).join('')}
          </select>
          <select class="select" id="pl-version" style="flex:1 1 110px;min-width:0;max-width:100%;padding:6px 10px;font-size:0.82rem" aria-label="Filter by Minecraft version">
            ${MC_VERSIONS.map((v) => `<option value="${esc(v)}" ${p.version === v ? 'selected' : ''}>${v ? `MC ${v}` : 'All Versions'}</option>`).join('')}
          </select>
          <select class="select" id="pl-sort" style="flex:1 1 120px;min-width:0;max-width:100%;padding:6px 10px;font-size:0.82rem" aria-label="Sort results">
            <option value="downloads" ${p.sort === 'downloads' ? 'selected' : ''}>Most Downloaded</option>
            <option value="relevance" ${p.sort === 'relevance' ? 'selected' : ''}>Relevance</option>
            <option value="updated" ${p.sort === 'updated' ? 'selected' : ''}>Recently Updated</option>
            <option value="newest" ${p.sort === 'newest' ? 'selected' : ''}>Newest</option>
          </select>
        </div>
      </div>

      ${
        p.loading
          ? `<div class="empty-state"><p>Searching Modrinth catalog...</p></div>`
          : p.results.length
            ? `<div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:10px">${p.totalHits.toLocaleString()} results on Modrinth • showing top ${p.results.length}</div>
               <div class="plugin-grid">
                 ${p.results
                   .map((item) => {
                     const slugLower = item.slug.toLowerCase();
                     const already = [...installedNames].some((n) => n.includes(slugLower));
                     const safeUrl = `https://modrinth.com/${p.kind === 'mod' ? 'mod' : 'plugin'}/${encodeURIComponent(item.slug)}`;
                     return `
                       <article class="plugin-card">
                         <div class="plugin-head">
                           ${
                             item.iconUrl
                               ? `<img class="plugin-icon" src="${esc(item.iconUrl)}" alt="" loading="lazy" />`
                               : `<div class="plugin-icon plugin-icon-fallback">${icon('puzzle')}</div>`
                           }
                           <div style="min-width:0;flex:1">
                             <h3 class="plugin-title">${esc(item.title)}</h3>
                             <div class="plugin-meta">by ${esc(item.author)} • ${formatCount(item.downloads)} downloads</div>
                           </div>
                         </div>
                         <p class="plugin-desc">${esc(item.description || 'No description provided.')}</p>
                         <div class="plugin-tags">
                           ${(item.categories || []).slice(0, 3).map((c) => `<span class="badge badge-neutral">${esc(c)}</span>`).join('')}
                           ${already ? `<span class="badge badge-running">Installed</span>` : ''}
                         </div>
                         <div class="inst-foot" style="padding-top:10px">
                           <a class="btn btn-sm btn-ghost" href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer">${icon('external', 'icon-sm')} Details</a>
                           ${
                             canWrite
                               ? `<button type="button" class="btn btn-sm btn-primary" data-install-idx="${p.results.indexOf(item)}">${icon('download', 'icon-sm')} ${already ? 'Reinstall' : 'Install'}</button>`
                               : `<span class="badge badge-neutral">${icon('lock', 'icon-sm')} Read-Only</span>`
                           }
                         </div>
                       </article>
                     `;
                   })
                   .join('')}
               </div>`
            : `<div class="empty-state"><p>No matching ${p.kind === 'mod' ? 'mods' : 'plugins'} found. Try another search query or clear filters.</p></div>`
      }
    `;

    const installedHtml = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>File</th>
              <th>Folder</th>
              <th>Status</th>
              <th>Size</th>
              <th>Modified</th>
              <th style="text-align:right">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${
              p.installed.length
                ? p.installed
                    .map(
                      (f) => `
                      <tr>
                        <td class="mono"><strong>${esc(f.name)}</strong></td>
                        <td><span class="badge badge-indigo">/${esc(f.folder)}</span></td>
                        <td>${f.enabled ? `<span class="badge badge-running">Enabled</span>` : `<span class="badge badge-stopped">Disabled</span>`}</td>
                        <td class="tabular">${formatBytes(f.size)}</td>
                        <td style="font-size:0.79rem;color:var(--text-secondary)">${esc(formatRelative(f.modifiedAt))}</td>
                        <td style="text-align:right;white-space:nowrap">
                          ${canWrite ? `<button type="button" class="btn btn-sm" data-toggle-path="${esc(f.path)}" data-toggle-next="${f.enabled ? '0' : '1'}">${f.enabled ? 'Disable' : 'Enable'}</button>` : ''}
                          ${canDelete ? `<button type="button" class="btn btn-sm btn-danger" data-remove-path="${esc(f.path)}" data-remove-name="${esc(f.name)}" aria-label="Remove ${esc(f.name)}">${icon('trash', 'icon-sm')}</button>` : ''}
                        </td>
                      </tr>`
                    )
                    .join('')
                : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:30px">No plugins or mods installed yet. Switch to <strong>Browse &amp; Install</strong> to add one from Modrinth.</td></tr>`
            }
          </tbody>
        </table>
      </div>
    `;

    contentHtml = p.subTab === 'browse' ? browseHtml : installedHtml;
    bindSub = () => {
      container.querySelector('#pl-search-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        p.query = container.querySelector('#pl-query').value.trim();
        await searchModrinthCatalog();
        onRerender();
      });
      container.querySelectorAll('[data-kind]').forEach((btn) => {
        btn.onclick = async () => {
          p.kind = btn.dataset.kind;
          p.loader = '';
          await searchModrinthCatalog();
          onRerender();
        };
      });
      container.querySelector('#pl-loader')?.addEventListener('change', async (e) => {
        p.loader = e.target.value;
        await searchModrinthCatalog();
        onRerender();
      });
      container.querySelector('#pl-version')?.addEventListener('change', async (e) => {
        p.version = e.target.value;
        await searchModrinthCatalog();
        onRerender();
      });
      container.querySelector('#pl-sort')?.addEventListener('change', async (e) => {
        p.sort = e.target.value;
        await searchModrinthCatalog();
        onRerender();
      });
      container.querySelectorAll('[data-install-idx]').forEach((btn) => {
        btn.onclick = () => {
          const proj = p.results[Number(btn.dataset.installIdx)];
          if (!proj) return;
          openVersionInstallModal(proj, {
            onInstalled: async () => {
              await loadInstalledPlugins(p.instanceId);
              onRerender();
            },
          });
        };
      });
      container.querySelectorAll('[data-toggle-path]').forEach((btn) => {
        btn.onclick = async () => {
          try {
            await api.togglePlugin(p.instanceId, btn.dataset.togglePath, btn.dataset.toggleNext === '1');
            toast(btn.dataset.toggleNext === '1' ? 'Enabled package.' : 'Disabled package.', 'ok');
            await loadInstalledPlugins(p.instanceId);
            onRerender();
          } catch (err) {
            toast(err.message, 'error');
          }
        };
      });
      container.querySelectorAll('[data-remove-path]').forEach((btn) => {
        btn.onclick = async () => {
          const ok = await confirmDialog({
            title: `Remove "${btn.dataset.removeName}"?`,
            message: 'This deletes the file from the instance. Restart the server afterwards.',
            confirmText: 'Remove',
            danger: true,
          });
          if (!ok) return;
          try {
            await api.deleteFile(p.instanceId, btn.dataset.removePath);
            toast(`Removed "${btn.dataset.removeName}".`, 'ok');
            await loadInstalledPlugins(p.instanceId);
            onRerender();
          } catch (err) {
            toast(err.message, 'error');
          }
        };
      });
    };
  }

  const subBrowseLabel =
    activeSource === 'curseforge'
      ? 'Browse CurseForge'
      : activeSource === 'workshop'
        ? 'Browse Workshop'
        : 'Browse & Install';
  const subInstalledLabel =
    activeSource === 'curseforge'
      ? `Configured IDs (${p.curseforge.modsIds.length + p.curseforge.passiveIds.length})`
      : activeSource === 'workshop'
        ? `Added Mod IDs (${p.workshop.addedIds.length})`
        : `Installed (${p.installed.length})`;

  container.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-group" style="flex-wrap:wrap">
        <label for="pl-instance-select" style="font-size:0.8rem;color:var(--text-secondary);font-weight:500">Instance:</label>
        <select class="select" id="pl-instance-select" style="flex:1 1 200px;min-width:0;max-width:100%">
          ${state.instances.map((i) => `<option value="${esc(i.id)}" ${i.id === p.instanceId ? 'selected' : ''}>${esc(i.name)} (${esc(i.module)})</option>`).join('')}
        </select>
        <div class="seg-control" role="tablist" aria-label="Catalog source">
          <button type="button" class="seg-btn ${activeSource === 'modrinth' ? 'active' : ''}" data-pl-src="modrinth">Modrinth</button>
          <button type="button" class="seg-btn ${activeSource === 'workshop' ? 'active' : ''}" data-pl-src="workshop">Steam Workshop</button>
          <button type="button" class="seg-btn ${activeSource === 'curseforge' ? 'active' : ''}" data-pl-src="curseforge">CurseForge</button>
        </div>
        <div class="seg-control" role="tablist" aria-label="Plugins sections">
          <button type="button" class="seg-btn ${p.subTab === 'browse' ? 'active' : ''}" data-pl-sub="browse">${esc(subBrowseLabel)}</button>
          <button type="button" class="seg-btn ${p.subTab === 'installed' ? 'active' : ''}" data-pl-sub="installed">${esc(subInstalledLabel)}</button>
        </div>
      </div>
      <div class="toolbar-group">
        <button class="btn btn-sm" id="pl-refresh-btn" type="button">${icon('refresh', 'icon-sm')} Refresh</button>
      </div>
    </div>

    ${bannerHtml}
    ${contentHtml}
  `;

  container.querySelector('#pl-instance-select').onchange = async (e) => {
    await initPluginsView(e.target.value);
    onRerender();
  };

  container.querySelectorAll('[data-pl-src]').forEach((btn) => {
    btn.onclick = async () => {
      p.source = btn.dataset.plSrc;
      p.subTab = 'browse';
      if (p.source === 'curseforge') {
        await Promise.all([
          loadCurseForgeMods(p.instanceId),
          !p.curseforge.loadedOnce ? searchCurseForgeCatalog(1) : Promise.resolve(),
        ]);
      } else if (p.source === 'workshop') {
        if (!p.workshop.appId) p.workshop.appId = guessSteamAppId(selectedInst);
        await loadWorkshopMods(p.instanceId);
        if (p.workshop.appId && p.workshop.appId !== '2399830' && p.workshop.loadedAppId !== p.workshop.appId) {
          await searchWorkshopCatalog(1);
        }
      } else {
        await loadInstalledPlugins(p.instanceId);
        if (!p.loadedOnce) await searchModrinthCatalog();
      }
      onRerender();
    };
  });

  container.querySelectorAll('[data-pl-sub]').forEach((btn) => {
    btn.onclick = async () => {
      p.subTab = btn.dataset.plSub;
      if (p.subTab === 'installed') {
        if (activeSource === 'curseforge') await loadCurseForgeMods(p.instanceId);
        else if (activeSource === 'workshop') await loadWorkshopMods(p.instanceId);
        else await loadInstalledPlugins(p.instanceId);
      }
      onRerender();
    };
  });

  container.querySelector('#pl-refresh-btn').onclick = async () => {
    if (activeSource === 'curseforge') {
      await loadCurseForgeMods(p.instanceId);
      if (p.subTab === 'browse') await searchCurseForgeCatalog();
    } else if (activeSource === 'workshop') {
      await loadWorkshopMods(p.instanceId);
      if (p.subTab === 'browse' && p.workshop.appId !== '2399830') await searchWorkshopCatalog();
    } else {
      await loadInstalledPlugins(p.instanceId);
      if (p.subTab === 'browse') await searchModrinthCatalog();
    }
    onRerender();
  };

  bindSub();
}
