async function request(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }

  if (!res.ok) {
    const err = new Error(payload?.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return payload;
}

export const api = {
  me: () => request('/api/auth/me'),
  login: (username, password) => request('/api/auth/login', { method: 'POST', body: { username, password } }),
  register: (data) => request('/api/auth/register', { method: 'POST', body: data }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  changePassword: (currentPassword, newPassword) =>
    request('/api/auth/password', { method: 'POST', body: { currentPassword, newPassword } }),

  getAmpConfig: () => request('/api/amp/config'),
  saveAmpConfig: (data) => request('/api/amp/config', { method: 'PUT', body: data }),
  switchAmpMode: (mode) => request('/api/amp/mode', { method: 'POST', body: { mode } }),
  testAmpConfig: (data) => request('/api/amp/test', { method: 'POST', body: data }),
  getAmpApps: () => request('/api/amp/apps'),
  createInstance: (data) => request('/api/amp/create-instance', { method: 'POST', body: data }),
  getDeletePreview: (id) => request(`/api/amp/delete-preview?id=${encodeURIComponent(id)}`),
  deleteInstance: (data) => request('/api/amp/delete-instance', { method: 'POST', body: data }),

  getInstances: () => request('/api/instances'),
  powerAction: (id, action) =>
    request(`/api/instances/${encodeURIComponent(id)}/power`, { method: 'POST', body: { action } }),
  getConsole: (id) => request(`/api/instances/${encodeURIComponent(id)}/console`),
  sendConsole: (id, message) =>
    request(`/api/instances/${encodeURIComponent(id)}/console`, { method: 'POST', body: { message } }),

  listFiles: (id, dir = '') =>
    request(`/api/files/${encodeURIComponent(id)}/list?dir=${encodeURIComponent(dir)}`),
  readFile: (id, path) =>
    request(`/api/files/${encodeURIComponent(id)}/read?path=${encodeURIComponent(path)}`),
  writeFile: (id, path, content) =>
    request(`/api/files/${encodeURIComponent(id)}/write`, { method: 'POST', body: { path, content } }),
  mkdir: (id, path) =>
    request(`/api/files/${encodeURIComponent(id)}/mkdir`, { method: 'POST', body: { path } }),
  renameFile: (id, oldPath, newName) =>
    request(`/api/files/${encodeURIComponent(id)}/rename`, { method: 'POST', body: { oldPath, newName } }),
  deleteFile: (id, path) =>
    request(`/api/files/${encodeURIComponent(id)}/delete`, { method: 'POST', body: { path } }),

  searchPlugins: ({ query = '', kind = 'plugin', loader = '', version = '', sort = 'downloads', offset = 0 } = {}) =>
    request(
      `/api/plugins/search?q=${encodeURIComponent(query)}&kind=${encodeURIComponent(kind)}&loader=${encodeURIComponent(loader)}&version=${encodeURIComponent(version)}&sort=${encodeURIComponent(sort)}&offset=${offset}`
    ),
  getPluginVersions: (projectId, kind = 'plugin', loader = '', version = '') =>
    request(
      `/api/plugins/versions?projectId=${encodeURIComponent(projectId)}&kind=${encodeURIComponent(kind)}&loader=${encodeURIComponent(loader)}&version=${encodeURIComponent(version)}`
    ),
  listInstalledPlugins: (id) =>
    request(`/api/plugins/${encodeURIComponent(id)}/installed`),
  installPlugin: (id, data) =>
    request(`/api/plugins/${encodeURIComponent(id)}/install`, { method: 'POST', body: data }),
  togglePlugin: (id, path, enabled) =>
    request(`/api/plugins/${encodeURIComponent(id)}/toggle`, { method: 'POST', body: { path, enabled } }),

  searchWorkshop: ({ appId = '', query = '', sort = 'trend', page = 1 } = {}) =>
    request(
      `/api/workshop/search?appId=${encodeURIComponent(appId)}&q=${encodeURIComponent(query)}&sort=${encodeURIComponent(sort)}&page=${encodeURIComponent(page)}`
    ),
  lookupWorkshopItem: (id) =>
    request(`/api/workshop/lookup?id=${encodeURIComponent(id)}`),
  getWorkshopMods: (id) =>
    request(`/api/workshop/${encodeURIComponent(id)}/mods`),
  updateWorkshopMods: (id, payload) =>
    request(`/api/workshop/${encodeURIComponent(id)}/mods`, { method: 'POST', body: payload }),
  triggerWorkshopUpdate: (id) =>
    request(`/api/workshop/${encodeURIComponent(id)}/update`, { method: 'POST', body: {} }),

  searchCurseForge: ({ gameId = '83374', query = '', sort = 'popularity', page = 1 } = {}) =>
    request(
      `/api/curseforge/search?gameId=${encodeURIComponent(gameId)}&q=${encodeURIComponent(query)}&sort=${encodeURIComponent(sort)}&page=${encodeURIComponent(page)}`
    ),
  getCurseForgeMods: (id) =>
    request(`/api/curseforge/${encodeURIComponent(id)}/mods`),
  updateCurseForgeMods: (id, payload) =>
    request(`/api/curseforge/${encodeURIComponent(id)}/mods`, { method: 'POST', body: payload }),

  getAmpSettings: (id) =>
    request(`/api/amp/settings/${encodeURIComponent(id)}`),
  saveAmpSettings: (id, changes) =>
    request(`/api/amp/settings/${encodeURIComponent(id)}`, { method: 'POST', body: { changes } }),

  getAnalyticsOverview: (range = '1h') =>
    request(`/api/analytics/overview?range=${encodeURIComponent(range)}`),
  getAnalyticsInstance: (id, range = '1h') =>
    request(`/api/analytics/instance/${encodeURIComponent(id)}?range=${encodeURIComponent(range)}`),

  getUsers: () => request('/api/users'),
  createUser: (data) => request('/api/users', { method: 'POST', body: data }),
  updateUser: (id, data) => request(`/api/users/${encodeURIComponent(id)}`, { method: 'PUT', body: data }),
  deleteUser: (id) => request(`/api/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getAudit: (limit = 80) => request(`/api/audit?limit=${limit}`),

  getRequests: () => request('/api/requests'),
  requestEditorUpgrade: (data) => request('/api/requests/editor-upgrade', { method: 'POST', body: data }),
  requestCreateInstance: (data) => request('/api/requests/create-instance', { method: 'POST', body: data }),
  reviewRequest: (id, data) => request(`/api/requests/${encodeURIComponent(id)}/review`, { method: 'POST', body: data }),
};
