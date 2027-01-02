import { api } from '../api.js';
import { icon } from '../icons.js';
import {
  esc,
  state,
  hasPerm,
  formatUptime,
  formatDiskValue,
  formatDiskSummary,
  formatRelative,
  statusBadge,
  meterClass,
  toast,
} from '../state.js';
import {
  sparklineSvg,
  areaChartSvg,
  attachChartHover,
  statusDonutSvg,
} from '../charts.js';

export async function loadAnalytics() {
  if (!hasPerm('analytics:view')) return;
  try {
    const overview = await api.getAnalyticsOverview(state.analytics.range);
    state.analytics.overview = overview;
    const list = overview.instances || [];
    if (!state.analytics.selectedInstanceId || !list.some((i) => i.id === state.analytics.selectedInstanceId)) {
      state.analytics.selectedInstanceId = list[0]?.id || null;
    }
    if (state.analytics.selectedInstanceId) {
      state.analytics.detail = await api.getAnalyticsInstance(
        state.analytics.selectedInstanceId,
        state.analytics.range
      );
    } else {
      state.analytics.detail = null;
    }
  } catch (err) {
    toast(err.message, 'error');
  }
}

function exportCsv(instances) {
  const header = ['Name', 'Module', 'Status', 'Target', 'Endpoint', 'CPU %', 'Memory Used (MB)', 'Memory Total (MB)', 'Disk Used (GB)', 'Disk Total (GB)', 'Players Online', 'Players Max', 'TPS', 'Net In (KB/s)', 'Net Out (KB/s)', 'Uptime (s)'];
  const rows = instances.map((i) => [
    i.name,
    i.module,
    i.status,
    i.target,
    i.joinAddress || i.endpoint,
    i.cpuPercent,
    i.memoryUsedMb,
    i.memoryTotalMb,
    i.diskUsedGb,
    i.diskTotalGb,
    i.playersOnline,
    i.playersMax,
    i.tps,
    i.netInKbps,
    i.netOutKbps,
    i.uptimeSeconds,
  ]);
  const csv = [header, ...rows]
    .map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
    .join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `amp-analytics-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  toast('Exported analytics snapshot CSV.', 'ok');
}

export function renderAnalytics(container, { onRerender }) {
  if (!hasPerm('analytics:view')) {
    container.innerHTML = `<div class="empty-state">${icon('lock', 'icon-lg')}<p>Your account does not have analytics access.</p></div>`;
    return;
  }

  const ov = state.analytics.overview;
  if (!ov) {
    container.innerHTML = `<div class="empty-state"><p>Loading analytics telemetry...</p></div>`;
    return;
  }

  const s = ov.summary;
  const list = [...(ov.instances || [])];
  const { sortBy, sortDir } = state.analytics;
  list.sort((a, b) => {
    const av = a[sortBy] ?? 0;
    const bv = b[sortBy] ?? 0;
    if (typeof av === 'string') return sortDir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av);
    return sortDir === 'asc' ? av - bv : bv - av;
  });

  const memPct = s.totalMemMaxGb > 0 ? Math.round((s.totalMemUsedGb / s.totalMemMaxGb) * 100) : 0;
  const hasDiskQuota = s.totalDiskMaxGb > 0;
  const diskPct = hasDiskQuota ? Math.round((s.totalDiskUsedGb / s.totalDiskMaxGb) * 100) : 0;

  const resourceBarsHtml = (ov.instances || [])
    .map(
      (i) => `
      <div class="hbar-row">
        <div class="hbar-name" title="${esc(i.name)}">${esc(i.name)}</div>
        <div class="hbar-track">
          <div class="hbar-bar" title="CPU ${i.cpuPercent}%">
            <div class="hbar-bar-fill" style="width:${Math.min(100, i.cpuPercent)}%;background:#38bdf8"></div>
          </div>
          <div class="hbar-bar" title="RAM ${i.memoryPercent}%">
            <div class="hbar-bar-fill" style="width:${Math.min(100, i.memoryPercent)}%;background:#818cf8"></div>
          </div>
        </div>
        <div class="hbar-vals">${i.cpuPercent}% • ${i.memoryPercent}%</div>
      </div>`
    )
    .join('') || '<div style="color:var(--text-muted);font-size:0.84rem">No instances available.</div>';

  const usageCardsHtml = (ov.instances || [])
    .map((i) => {
      const selected = i.id === state.analytics.selectedInstanceId;
      const instHasQuota = i.diskTotalGb > 0;
      const diskUsePct = instHasQuota ? Math.round((i.diskUsedGb / i.diskTotalGb) * 100) : 0;
      return `
        <button type="button" class="usage-card ${selected ? 'active' : ''}" data-select-inst="${esc(i.id)}">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;width:100%">
            <div style="min-width:0">
              <strong style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:0.93rem">${esc(i.name)}</strong>
              <span style="font-size:0.74rem;color:var(--text-muted)">${esc(i.module)} • ${esc(i.target)}${i.canEdit === false ? ' • View only' : ''}</span>
            </div>
            ${statusBadge(i.status)}
          </div>
          <div>${sparklineSvg(i.cpuSparkline, i.status === 'stopped' ? '#f43f5e' : '#38bdf8', 100, 32)}</div>
          <div class="usage-mini-grid">
            <div><span>CPU</span><strong>${i.cpuPercent}%</strong></div>
            <div><span>RAM</span><strong>${(i.memoryUsedMb / 1024).toFixed(1)}G</strong></div>
            <div><span>Players</span><strong>${i.playersOnline}/${i.playersMax}</strong></div>
          </div>
          <div style="display:flex;flex-direction:column;gap:4px;width:100%">
            <div style="display:flex;justify-content:space-between;font-size:0.72rem;color:var(--text-muted)">
              <span>Disk ${formatDiskSummary(i.diskUsedGb, i.diskTotalGb)}${instHasQuota ? ` (${diskUsePct}%)` : ''}</span>
              <span>Up ${formatUptime(i.uptimeSeconds, i.status)}</span>
            </div>
            <div class="meter" style="height:5px"><div class="meter-fill ${instHasQuota ? meterClass(diskUsePct) : ''}" style="width:${instHasQuota ? Math.min(100, diskUsePct) : (i.diskUsedGb > 0 ? Math.min(100, Math.max(4, Math.round((i.diskUsedGb / Math.max(1, s.totalDiskUsedGb || i.diskUsedGb)) * 100))) : 0)}%"></div></div>
          </div>
        </button>
      `;
    })
    .join('');

  const detail = state.analytics.detail;
  const detailInst = detail?.instance;
  const series = detail?.series || [];
  const timelineSegs = series.slice(-48).map((pt) => `<span class="timeline-seg ${esc(pt.status)}" title="${esc(pt.status)}"></span>`).join('');
  const maxMemGb = detailInst ? Math.max(2, +(detailInst.memoryTotalMb / 1024).toFixed(0)) : 8;

  const detailHtml = detailInst
    ? `
      <section class="panel" style="margin-bottom:18px" aria-label="Selected instance deep dive">
        <div class="panel-head">
          <div>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <h2 class="panel-title" style="font-size:1.1rem">${esc(detailInst.name)}</h2>
              ${statusBadge(detailInst.status)}
              <span class="badge badge-indigo">${esc(detailInst.module)}</span>
            </div>
            <p class="panel-sub mono" style="overflow-wrap:anywhere">${esc(detailInst.joinAddress || detailInst.endpoint)} • ${esc(detailInst.target)} • Uptime ${formatUptime(detailInst.uptimeSeconds, detailInst.status)} • Disk ${formatDiskSummary(detailInst.diskUsedGb, detailInst.diskTotalGb)} • TPS ${detailInst.tps}</p>
          </div>
          <div class="seg-control" role="group" aria-label="Time window">
            ${['1h', '6h', '24h', '7d']
              .map(
                (r) => `<button type="button" class="seg-btn ${state.analytics.range === r ? 'active' : ''}" data-range="${r}">${r.toUpperCase()}</button>`
              )
              .join('')}
          </div>
        </div>

        <div class="chart-grid">
          <div class="chart-box">
            <div class="chart-head"><span>CPU Utilization</span><strong>${detailInst.cpuPercent}%</strong></div>
            ${areaChartSvg(series, { id: 'cpu', valueKey: 'cpu', color: '#38bdf8', unit: '%', maxVal: 100, label: 'CPU usage percentage over time' })}
          </div>
          <div class="chart-box">
            <div class="chart-head"><span>Memory Footprint</span><strong>${(detailInst.memoryUsedMb / 1024).toFixed(2)} / ${maxMemGb} GB</strong></div>
            ${areaChartSvg(series, { id: 'mem', valueKey: 'memGb', color: '#818cf8', unit: 'GB', maxVal: maxMemGb, label: 'Memory usage over time' })}
          </div>
          <div class="chart-box">
            <div class="chart-head"><span>Active Players</span><strong>${detailInst.playersOnline} / ${detailInst.playersMax}</strong></div>
            ${areaChartSvg(series, { id: 'players', valueKey: 'players', color: '#10b981', unit: 'players', maxVal: Math.max(10, detailInst.playersMax), label: 'Player count over time' })}
          </div>
          <div class="chart-box">
            <div class="chart-head"><span>Network Throughput (In / Out)</span><strong>${detailInst.netInKbps} / ${detailInst.netOutKbps} KB/s</strong></div>
            ${areaChartSvg(series, { id: 'net', valueKey: 'netIn', secondaryKey: 'netOut', color: '#0ea5e9', secondaryColor: '#f59e0b', unit: 'KB/s', label: 'Network throughput over time' })}
          </div>
        </div>

        <div class="split-2">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:4px 10px;margin-bottom:8px">
              <span style="font-size:0.8rem;font-weight:600;color:var(--text-secondary)">Status Timeline (${state.analytics.range.toUpperCase()})</span>
              <span style="font-size:0.74rem;color:var(--text-muted)">Restarts (24h): <strong style="color:var(--text)">${detailInst.restarts24h ?? 0}</strong></span>
            </div>
            <div class="timeline-strip" role="img" aria-label="Instance uptime status timeline">${timelineSegs}</div>
            <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px 10px;font-size:0.72rem;color:var(--text-muted);margin-top:6px">
              <span>Earlier</span>
              <span>Green: Running • Amber: Starting • Red: Stopped</span>
              <span>Now</span>
            </div>
          </div>

          <div>
            <div style="font-size:0.8rem;font-weight:600;color:var(--text-secondary);margin-bottom:8px">Recent Instance Events</div>
            <div class="event-list">
              ${(detailInst.events || []).slice(0, 3).map((ev) => `
                <div class="event-row">
                  <span><span class="badge badge-neutral" style="margin-right:6px;text-transform:uppercase">${esc(ev.type)}</span>${esc(ev.message)}</span>
                  <time>${esc(formatRelative(ev.ts))}</time>
                </div>
              `).join('') || '<div style="font-size:0.8rem;color:var(--text-muted)">No recent events recorded.</div>'}
            </div>
          </div>
        </div>
      </section>
    `
    : '';

  const sortArrow = (key) => (sortBy === key ? (sortDir === 'asc' ? ' ↑' : ' ↓') : '');

  container.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-group">
        <span class="badge ${state.mode === 'live' ? 'badge-running' : 'badge-info'}">
          <span class="badge-dot pulse-dot"></span>${state.mode === 'live' ? 'Live AMP Telemetry' : 'Simulated Live Telemetry'}
        </span>
        <span style="font-size:0.78rem;color:var(--text-muted)">Updated ${esc(new Date(ov.generatedAt).toLocaleTimeString())}</span>
      </div>
      <div class="toolbar-group">
        <label class="check-item" style="padding:5px 10px">
          <input type="checkbox" id="an-autorefresh" ${state.analytics.autoRefresh ? 'checked' : ''} />
          <span>Auto-refresh (5s)</span>
        </label>
        <button class="btn btn-sm" id="an-refresh-btn" type="button">${icon('refresh', 'icon-sm')} Refresh</button>
        <button class="btn btn-sm" id="an-export-btn" type="button">${icon('download', 'icon-sm')} Export CSV</button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-top"><span>Fleet Health</span><span class="kpi-ico ok">${icon('activity', 'icon-sm')}</span></div>
        <div class="kpi-val">${s.fleetHealth}%</div>
        <div class="kpi-foot">${s.activeInstances} of ${s.totalInstances} instances active</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top"><span>Avg Active CPU</span><span class="kpi-ico">${icon('cpu', 'icon-sm')}</span></div>
        <div class="kpi-val">${s.avgCpu}%</div>
        <div class="kpi-foot">Across running instances</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top"><span>Total Memory</span><span class="kpi-ico indigo">${icon('server', 'icon-sm')}</span></div>
        <div class="kpi-val">${s.totalMemUsedGb} GB</div>
        <div class="kpi-foot">${memPct}% of ${s.totalMemMaxGb} GB pool</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top"><span>Disk Footprint</span><span class="kpi-ico warn">${icon('hdd', 'icon-sm')}</span></div>
        <div class="kpi-val">${formatDiskValue(s.totalDiskUsedGb)}</div>
        <div class="kpi-foot">${hasDiskQuota ? `${diskPct}% of ${s.totalDiskMaxGb} GB quota` : 'Across accessible instances'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top"><span>Players Online</span><span class="kpi-ico ok">${icon('users', 'icon-sm')}</span></div>
        <div class="kpi-val">${s.totalPlayers}</div>
        <div class="kpi-foot">${s.totalPlayersMax} total player slots</div>
      </div>
    </div>

    <div class="analytics-overview-grid">
      <section class="panel">
        <div class="panel-head">
          <div>
            <h2 class="panel-title">Status Distribution</h2>
            <p class="panel-sub">Current operational state of all instances</p>
          </div>
        </div>
        ${statusDonutSvg(s.statusCounts || {})}
      </section>

      <section class="panel">
        <div class="panel-head">
          <div>
            <h2 class="panel-title">Instance Resource Comparison</h2>
            <p class="panel-sub">CPU % (cyan) vs Memory % (indigo)</p>
          </div>
        </div>
        <div class="hbar-list">${resourceBarsHtml}</div>
      </section>
    </div>

    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
      <h2 class="panel-title">Individual Instance Usage</h2>
      <span style="font-size:0.78rem;color:var(--text-muted)">Click any instance card to inspect detailed telemetry</span>
    </div>
    <div class="usage-card-grid">${usageCardsHtml}</div>

    ${detailHtml}

    <section class="panel">
      <div class="panel-head">
        <div>
          <h2 class="panel-title">Comparative Usage &amp; Status Matrix</h2>
          <p class="panel-sub">Click column headers to sort across all instances</p>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th class="sortable" data-sort="name">Instance${sortArrow('name')}</th>
              <th class="sortable" data-sort="status">Status${sortArrow('status')}</th>
              <th class="sortable" data-sort="cpuPercent">CPU %${sortArrow('cpuPercent')}</th>
              <th class="sortable" data-sort="memoryPercent">RAM %${sortArrow('memoryPercent')}</th>
              <th class="sortable" data-sort="diskUsedGb">Disk${sortArrow('diskUsedGb')}</th>
              <th class="sortable" data-sort="playersOnline">Players${sortArrow('playersOnline')}</th>
              <th class="sortable" data-sort="tps">TPS${sortArrow('tps')}</th>
              <th class="sortable" data-sort="uptimeSeconds">Uptime${sortArrow('uptimeSeconds')}</th>
            </tr>
          </thead>
          <tbody>
            ${list
              .map(
                (i) => `
                <tr class="${i.id === state.analytics.selectedInstanceId ? 'selected' : ''}" data-row-inst="${esc(i.id)}" style="cursor:pointer">
                  <td><strong>${esc(i.name)}</strong><br><span style="font-size:0.73rem;color:var(--text-muted)">${esc(i.target)}</span></td>
                  <td>${statusBadge(i.status)}</td>
                  <td class="tabular">${i.cpuPercent}%</td>
                  <td class="tabular">${i.memoryPercent}% <span style="color:var(--text-muted);font-size:0.75rem">(${(i.memoryUsedMb / 1024).toFixed(1)}G)</span></td>
                  <td class="tabular">${formatDiskSummary(i.diskUsedGb, i.diskTotalGb)}</td>
                  <td class="tabular">${i.playersOnline} / ${i.playersMax}</td>
                  <td class="tabular">${i.tps}</td>
                  <td class="tabular">${formatUptime(i.uptimeSeconds, i.status)}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </section>
  `;

  if (detailInst) {
    attachChartHover(container, {
      cpu: series,
      mem: series,
      players: series,
      net: series,
    });
  }

  container.querySelector('#an-autorefresh').onchange = (e) => {
    state.analytics.autoRefresh = e.target.checked;
  };
  container.querySelector('#an-refresh-btn').onclick = async () => {
    await loadAnalytics();
    onRerender();
  };
  container.querySelector('#an-export-btn').onclick = () => exportCsv(ov.instances || []);

  container.querySelectorAll('[data-select-inst], [data-row-inst]').forEach((el) => {
    el.onclick = async () => {
      const id = el.dataset.selectInst || el.dataset.rowInst;
      state.analytics.selectedInstanceId = id;
      try {
        state.analytics.detail = await api.getAnalyticsInstance(id, state.analytics.range);
        onRerender();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  container.querySelectorAll('[data-range]').forEach((btn) => {
    btn.onclick = async () => {
      state.analytics.range = btn.dataset.range;
      await loadAnalytics();
      onRerender();
    };
  });

  container.querySelectorAll('[data-sort]').forEach((th) => {
    th.onclick = () => {
      const key = th.dataset.sort;
      if (state.analytics.sortBy === key) {
        state.analytics.sortDir = state.analytics.sortDir === 'asc' ? 'desc' : 'asc';
      } else {
        state.analytics.sortBy = key;
        state.analytics.sortDir = key === 'name' || key === 'status' ? 'asc' : 'desc';
      }
      onRerender();
    };
  });
}
