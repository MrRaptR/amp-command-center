import { api } from '../api.js';
import { icon } from '../icons.js';
import { esc, state, hasPerm, formatBytes, formatRelative, toast } from '../state.js';
import { confirmDialog, promptDialog } from '../modals.js';

export async function loadFileDirectory(instanceId, dir = '') {
  state.files.instanceId = instanceId;
  state.files.dir = dir;
  state.files.loading = true;
  try {
    const res = await api.listFiles(instanceId, dir);
    state.files.entries = res.entries || [];
  } catch (err) {
    toast(err.message, 'error');
    state.files.entries = [];
  } finally {
    state.files.loading = false;
  }
}

export async function loadFileContent(instanceId, filePath) {
  try {
    const res = await api.readFile(instanceId, filePath);
    state.files.selectedPath = res.path;
    state.files.content = res.content;
    state.files.originalContent = res.content;
  } catch (err) {
    toast(err.message, 'error');
  }
}

export function renderFiles(container, { onRerender }) {
  if (!hasPerm('files:read')) {
    container.innerHTML = `<div class="empty-state">${icon('lock', 'icon-lg')}<p>Your account does not have file manager access.</p></div>`;
    return;
  }
  if (!state.instances.length) {
    container.innerHTML = `<div class="empty-state"><p>No instances are assigned to your account.</p></div>`;
    return;
  }

  const canWrite = hasPerm('files:write');
  const canDelete = hasPerm('files:delete');
  const f = state.files;
  const dirty = f.selectedPath !== null && f.content !== f.originalContent;

  const crumbs = f.dir ? f.dir.split('/') : [];
  const crumbHtml = `
    <button type="button" class="crumb-btn ${crumbs.length === 0 ? 'current' : ''}" data-nav-dir="">/root</button>
    ${crumbs
      .map((part, idx) => {
        const pathSoFar = crumbs.slice(0, idx + 1).join('/');
        return `<span>/</span><button type="button" class="crumb-btn ${idx === crumbs.length - 1 ? 'current' : ''}" data-nav-dir="${esc(pathSoFar)}">${esc(part)}</button>`;
      })
      .join('')}
  `;

  const entriesHtml = f.entries.length
    ? f.entries
        .map((entry) => {
          const isSelected = !entry.isDirectory && f.selectedPath === entry.path;
          return `
            <div class="fm-item ${isSelected ? 'active' : ''}" data-entry-path="${esc(entry.path)}" data-entry-dir="${entry.isDirectory ? '1' : '0'}" tabindex="0" role="button">
              <span style="color:${entry.isDirectory ? 'var(--warn)' : 'var(--accent)'}">${icon(entry.isDirectory ? 'folder' : 'file', 'icon-sm')}</span>
              <span class="fm-item-name" title="${esc(entry.name)}">${esc(entry.name)}</span>
              <span class="fm-item-meta">${entry.isDirectory ? `${entry.size} items` : formatBytes(entry.size)}</span>
              <div class="fm-item-actions">
                ${canWrite ? `<button type="button" class="btn btn-ghost btn-sm" style="padding:5px 7px" data-rename="${esc(entry.path)}" data-name="${esc(entry.name)}" title="Rename" aria-label="Rename ${esc(entry.name)}">${icon('edit', 'icon-sm')}</button>` : ''}
                ${canDelete ? `<button type="button" class="btn btn-ghost btn-sm" style="padding:5px 7px;color:var(--danger)" data-delete="${esc(entry.path)}" title="Delete" aria-label="Delete ${esc(entry.name)}">${icon('trash', 'icon-sm')}</button>` : ''}
              </div>
            </div>
          `;
        })
        .join('')
    : `<div style="padding:28px 16px;text-align:center;color:var(--text-muted);font-size:0.84rem">This directory is empty.</div>`;

  const lineCount = f.selectedPath ? Math.max(1, f.content.split('\n').length) : 0;
  const lineNumbers = f.selectedPath ? Array.from({ length: lineCount }, (_, i) => i + 1).join('\n') : '';

  container.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-group">
        <label for="fm-instance-select" style="font-size:0.8rem;color:var(--text-secondary);font-weight:500">Instance:</label>
        <select class="select" id="fm-instance-select" style="flex:1 1 200px;min-width:0;max-width:100%">
          ${state.instances.map((i) => `<option value="${esc(i.id)}" ${i.id === f.instanceId ? 'selected' : ''}>${esc(i.name)} (${esc(i.module)})</option>`).join('')}
        </select>
        ${canWrite ? `<span class="badge badge-running">Editorial Write Enabled</span>` : `<span class="badge badge-neutral">${icon('lock', 'icon-sm')} Read-Only</span>`}
      </div>
      <div class="toolbar-group">
        ${
          canWrite
            ? `<button class="btn btn-sm" id="fm-new-file" type="button">${icon('filePlus', 'icon-sm')} New File</button>
               <button class="btn btn-sm" id="fm-new-dir" type="button">${icon('folderPlus', 'icon-sm')} New Folder</button>
               <label class="btn btn-sm" style="cursor:pointer">
                 ${icon('upload', 'icon-sm')} Upload
                 <input type="file" id="fm-upload-input" hidden />
               </label>`
            : ''
        }
        <button class="btn btn-sm" id="fm-refresh" type="button">${icon('refresh', 'icon-sm')}</button>
      </div>
    </div>

    <div class="fm-layout">
      <section class="fm-sidebar" aria-label="Directory browser">
        <div class="fm-top">
          <div class="breadcrumbs">${crumbHtml}</div>
          <div style="font-size:0.74rem;color:var(--text-muted)">${f.entries.length} entries • updated ${f.entries[0] ? formatRelative(f.entries[0].modifiedAt) : 'now'}</div>
        </div>
        <div class="fm-list">${entriesHtml}</div>
      </section>

      <section class="fm-editor" aria-label="File editor">
        ${
          f.selectedPath
            ? `<div class="editor-head">
                 <div style="display:flex;align-items:center;gap:8px;min-width:0">
                   ${icon('file', 'icon-sm')}
                   <strong class="mono" style="font-size:0.84rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(f.selectedPath)}</strong>
                   ${dirty ? `<span class="badge badge-starting" id="dirty-badge">Unsaved</span>` : `<span class="badge badge-neutral" id="dirty-badge">Saved</span>`}
                 </div>
                 <div class="toolbar-group">
                   <button class="btn btn-sm btn-ghost" id="ed-wrap-btn" type="button">${f.wrap ? 'No Wrap' : 'Wrap'}</button>
                   <button class="btn btn-sm" id="ed-download-btn" type="button">${icon('download', 'icon-sm')} Download</button>
                   ${canWrite ? `<button class="btn btn-sm" id="ed-revert-btn" type="button" ${dirty ? '' : 'disabled'}>Revert</button>
                                 <button class="btn btn-sm btn-primary" id="ed-save-btn" type="button">${icon('save', 'icon-sm')} Save</button>` : ''}
                 </div>
               </div>
               <div class="editor-body">
                 <div class="editor-gutter" id="ed-gutter" aria-hidden="true">${lineNumbers}</div>
                 <textarea id="ed-textarea" class="editor-textarea ${f.wrap ? '' : 'nowrap'}" ${canWrite ? '' : 'readonly'} spellcheck="false" aria-label="File contents"></textarea>
               </div>`
            : `<div class="editor-empty">
                 <div>
                   <div style="margin-bottom:10px;opacity:0.55">${icon('file', 'icon-lg')}</div>
                   <strong style="color:var(--text);display:block;margin-bottom:4px">Select a file to inspect or edit</strong>
                   <span>Configs like <code class="mono">server.properties</code>, <code class="mono">.yml</code>, <code class="mono">.json</code>, and scripts open directly here.</span>
                 </div>
               </div>`
        }
      </section>
    </div>
  `;

  // Populate textarea safely via .value so HTML inside configs never breaks rendering
  const textarea = container.querySelector('#ed-textarea');
  const gutter = container.querySelector('#ed-gutter');
  if (textarea) {
    textarea.value = f.content;
    textarea.onscroll = () => {
      if (gutter) gutter.scrollTop = textarea.scrollTop;
    };
    textarea.oninput = () => {
      f.content = textarea.value;
      if (gutter) {
        const lines = Math.max(1, f.content.split('\n').length);
        gutter.textContent = Array.from({ length: lines }, (_, i) => i + 1).join('\n');
      }
      const badge = container.querySelector('#dirty-badge');
      const revertBtn = container.querySelector('#ed-revert-btn');
      const isDirtyNow = f.content !== f.originalContent;
      if (badge) {
        badge.className = `badge ${isDirtyNow ? 'badge-starting' : 'badge-neutral'}`;
        badge.textContent = isDirtyNow ? 'Unsaved' : 'Saved';
      }
      if (revertBtn) revertBtn.disabled = !isDirtyNow;
    };
    textarea.onkeydown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && canWrite) {
        e.preventDefault();
        container.querySelector('#ed-save-btn')?.click();
      }
    };
  }

  container.querySelector('#fm-instance-select').onchange = async (e) => {
    const nextId = e.target.value;
    f.selectedPath = null;
    f.content = '';
    f.originalContent = '';
    await loadFileDirectory(nextId, '');
    onRerender();
  };

  container.querySelector('#fm-refresh').onclick = async () => {
    await loadFileDirectory(f.instanceId, f.dir);
    onRerender();
  };

  container.querySelectorAll('[data-nav-dir]').forEach((btn) => {
    btn.onclick = async () => {
      await loadFileDirectory(f.instanceId, btn.dataset.navDir);
      onRerender();
    };
  });

  container.querySelectorAll('.fm-item').forEach((item) => {
    const activate = async () => {
      const targetPath = item.dataset.entryPath;
      if (item.dataset.entryDir === '1') {
        await loadFileDirectory(f.instanceId, targetPath);
        onRerender();
      } else {
        await loadFileContent(f.instanceId, targetPath);
        onRerender();
        if (window.innerWidth <= 1080) {
          container.querySelector('.fm-editor')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    };
    item.onclick = (e) => {
      if (e.target.closest('button')) return;
      activate();
    };
    item.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        activate();
      }
    };
  });

  container.querySelectorAll('[data-rename]').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const newName = await promptDialog({
        title: 'Rename Entry',
        label: 'New name',
        defaultValue: btn.dataset.name,
        confirmText: 'Rename',
      });
      if (!newName || newName === btn.dataset.name) return;
      try {
        await api.renameFile(f.instanceId, btn.dataset.rename, newName);
        toast(`Renamed to "${newName}".`, 'ok');
        await loadFileDirectory(f.instanceId, f.dir);
        if (f.selectedPath === btn.dataset.rename) f.selectedPath = null;
        onRerender();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  container.querySelectorAll('[data-delete]').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const target = btn.dataset.delete;
      const ok = await confirmDialog({
        title: 'Delete Entry?',
        message: `Remove "${target}" from this instance? This cannot be undone.`,
        confirmText: 'Delete',
        danger: true,
      });
      if (!ok) return;
      try {
        await api.deleteFile(f.instanceId, target);
        toast(`Deleted "${target}".`, 'ok');
        if (f.selectedPath === target) {
          f.selectedPath = null;
          f.content = '';
          f.originalContent = '';
        }
        await loadFileDirectory(f.instanceId, f.dir);
        onRerender();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  const newFileBtn = container.querySelector('#fm-new-file');
  if (newFileBtn) {
    newFileBtn.onclick = async () => {
      const name = await promptDialog({
        title: 'Create New File',
        label: 'Filename',
        placeholder: 'notes.txt or custom.yml',
        confirmText: 'Create File',
      });
      if (!name) return;
      const fullPath = f.dir ? `${f.dir}/${name}` : name;
      try {
        await api.writeFile(f.instanceId, fullPath, '');
        await loadFileDirectory(f.instanceId, f.dir);
        await loadFileContent(f.instanceId, fullPath);
        toast(`Created "${fullPath}".`, 'ok');
        onRerender();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }

  const newDirBtn = container.querySelector('#fm-new-dir');
  if (newDirBtn) {
    newDirBtn.onclick = async () => {
      const name = await promptDialog({
        title: 'Create New Folder',
        label: 'Folder name',
        placeholder: 'configs',
        confirmText: 'Create Folder',
      });
      if (!name) return;
      const fullPath = f.dir ? `${f.dir}/${name}` : name;
      try {
        await api.mkdir(f.instanceId, fullPath);
        await loadFileDirectory(f.instanceId, f.dir);
        toast(`Created folder "${fullPath}".`, 'ok');
        onRerender();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }

  const uploadInput = container.querySelector('#fm-upload-input');
  if (uploadInput) {
    uploadInput.onchange = async () => {
      const file = uploadInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const fullPath = f.dir ? `${f.dir}/${file.name}` : file.name;
        await api.writeFile(f.instanceId, fullPath, text);
        await loadFileDirectory(f.instanceId, f.dir);
        await loadFileContent(f.instanceId, fullPath);
        toast(`Uploaded "${file.name}".`, 'ok');
        onRerender();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }

  const saveBtn = container.querySelector('#ed-save-btn');
  if (saveBtn) {
    saveBtn.onclick = async () => {
      saveBtn.disabled = true;
      try {
        await api.writeFile(f.instanceId, f.selectedPath, f.content);
        f.originalContent = f.content;
        toast(`Saved "${f.selectedPath}".`, 'ok');
        await loadFileDirectory(f.instanceId, f.dir);
        onRerender();
      } catch (err) {
        toast(err.message, 'error');
        saveBtn.disabled = false;
      }
    };
  }

  const revertBtn = container.querySelector('#ed-revert-btn');
  if (revertBtn) {
    revertBtn.onclick = () => {
      f.content = f.originalContent;
      onRerender();
    };
  }

  const wrapBtn = container.querySelector('#ed-wrap-btn');
  if (wrapBtn) {
    wrapBtn.onclick = () => {
      f.wrap = !f.wrap;
      onRerender();
    };
  }

  const dlBtn = container.querySelector('#ed-download-btn');
  if (dlBtn) {
    dlBtn.onclick = () => {
      const blob = new Blob([f.content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = f.selectedPath.split('/').pop() || 'file.txt';
      a.click();
      URL.revokeObjectURL(url);
    };
  }
}
