import { esc } from './state.js';

export function sparklineSvg(values, color = '#38bdf8', maxVal = null, height = 34) {
  const arr = Array.isArray(values) && values.length ? values : [0, 0];
  const w = 180;
  const h = height;
  const pad = 2;
  const max = maxVal !== null ? maxVal : Math.max(1, ...arr);
  const pts = arr.map((v, i) => {
    const x = pad + (i / Math.max(1, arr.length - 1)) * (w - pad * 2);
    const y = h - pad - (Math.max(0, Math.min(max, v)) / max) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const line = pts.join(' ');
  const area = `${pad},${h - pad} ${line} ${w - pad},${h - pad}`;
  const gradId = `sp_${color.replace('#', '')}_${Math.random().toString(36).slice(2, 7)}`;
  return `
    <svg class="chart-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${color}" stop-opacity="0.32"/>
          <stop offset="100%" stop-color="${color}" stop-opacity="0.0"/>
        </linearGradient>
      </defs>
      <polygon points="${area}" fill="url(#${gradId})"/>
      <polyline points="${line}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    </svg>
  `;
}

export function areaChartSvg(series, {
  id,
  valueKey,
  secondaryKey = null,
  color = '#38bdf8',
  secondaryColor = '#818cf8',
  unit = '%',
  maxVal = null,
  label = 'Metric chart',
}) {
  const ptsData = Array.isArray(series) && series.length ? series : [{ ts: Date.now(), [valueKey]: 0 }];
  const w = 440;
  const h = 190;
  const padL = 48;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;

  const allVals = ptsData.flatMap((d) =>
    secondaryKey ? [Number(d[valueKey] || 0), Number(d[secondaryKey] || 0)] : [Number(d[valueKey] || 0)]
  );
  const rawMax = maxVal !== null ? maxVal : Math.max(1, ...allVals);
  const yMax = maxVal !== null ? maxVal : Math.ceil(rawMax * 1.15);

  const xOf = (i) => padL + (i / Math.max(1, ptsData.length - 1)) * innerW;
  const yOf = (v) => padT + innerH - (Math.max(0, Math.min(yMax, Number(v || 0))) / Math.max(0.001, yMax)) * innerH;

  const buildPath = (key) =>
    ptsData.map((d, i) => `${xOf(i).toFixed(1)},${yOf(d[key]).toFixed(1)}`).join(' ');

  const primaryLine = buildPath(valueKey);
  const primaryArea = `${padL},${padT + innerH} ${primaryLine} ${padL + innerW},${padT + innerH}`;
  const secondaryLine = secondaryKey ? buildPath(secondaryKey) : '';

  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((t) => {
    const val = +(yMax * t).toFixed(yMax < 10 ? 1 : 0);
    const y = yOf(val);
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + innerW}" y2="${y.toFixed(1)}" stroke="rgba(148,163,184,0.14)" stroke-dasharray="3 3"/>
      <text x="${padL - 7}" y="${(y + 4).toFixed(1)}" fill="#889bb8" font-size="11.5" text-anchor="end">${val}${unit === '%' ? '%' : ''}</text>
    `;
  }).join('');

  const xLabels = [0, 0.5, 1].map((t) => {
    const idx = Math.round(t * (ptsData.length - 1));
    const pt = ptsData[idx];
    const dt = new Date(pt?.ts || Date.now());
    const txt = dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const anchor = t === 0 ? 'start' : t === 1 ? 'end' : 'middle';
    return `<text x="${xOf(idx).toFixed(1)}" y="${h - 6}" fill="#889bb8" font-size="11.5" text-anchor="${anchor}">${esc(txt)}</text>`;
  }).join('');

  const gradId = `ac_${esc(id)}`;

  return `
    <svg class="chart-svg interactive-chart" data-chart-id="${esc(id)}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${color}" stop-opacity="0.3"/>
          <stop offset="100%" stop-color="${color}" stop-opacity="0.02"/>
        </linearGradient>
      </defs>
      ${gridLines}
      <polygon points="${primaryArea}" fill="url(#${gradId})"/>
      <polyline points="${primaryLine}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
      ${secondaryLine ? `<polyline points="${secondaryLine}" fill="none" stroke="${secondaryColor}" stroke-width="2" stroke-dasharray="5 3" stroke-linejoin="round" stroke-linecap="round"/>` : ''}
      ${xLabels}
      <line class="hover-line" x1="0" y1="${padT}" x2="0" y2="${padT + innerH}" stroke="${color}" stroke-opacity="0.55" stroke-width="1" style="display:none"/>
      <circle class="hover-dot" cx="0" cy="0" r="4" fill="${color}" stroke="#080d16" stroke-width="2" style="display:none"/>
      <rect class="hover-hit" x="${padL}" y="${padT}" width="${innerW}" height="${innerH}" fill="transparent"
        data-key="${esc(valueKey)}" data-secondary="${esc(secondaryKey || '')}" data-unit="${esc(unit)}" data-ymax="${yMax}"/>
    </svg>
    <div class="chart-tooltip" id="tt_${esc(id)}"></div>
  `;
}

export function attachChartHover(container, seriesByChartId) {
  container.querySelectorAll('.interactive-chart').forEach((svg) => {
    const id = svg.dataset.chartId;
    const series = seriesByChartId[id];
    const hit = svg.querySelector('.hover-hit');
    const line = svg.querySelector('.hover-line');
    const dot = svg.querySelector('.hover-dot');
    const tt = container.querySelector(`#tt_${id}`);
    if (!hit || !series?.length || !tt) return;

    const padL = 48;
    const padT = 14;
    const innerW = 440 - padL - 14;
    const innerH = 190 - padT - 26;
    const key = hit.dataset.key;
    const secondary = hit.dataset.secondary;
    const unit = hit.dataset.unit;
    const yMax = Math.max(0.001, Number(hit.dataset.ymax || 100));

    hit.addEventListener('pointermove', (e) => {
      const rect = svg.getBoundingClientRect();
      const svgX = ((e.clientX - rect.left) / rect.width) * 440;
      const ratio = Math.max(0, Math.min(1, (svgX - padL) / innerW));
      const idx = Math.round(ratio * (series.length - 1));
      const pt = series[idx];
      if (!pt) return;
      const cx = padL + (idx / Math.max(1, series.length - 1)) * innerW;
      const val = Number(pt[key] || 0);
      const cy = padT + innerH - (Math.max(0, Math.min(yMax, val)) / yMax) * innerH;

      line.setAttribute('x1', cx.toFixed(1));
      line.setAttribute('x2', cx.toFixed(1));
      line.style.display = 'block';
      dot.setAttribute('cx', cx.toFixed(1));
      dot.setAttribute('cy', cy.toFixed(1));
      dot.style.display = 'block';

      const timeStr = new Date(pt.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const extra = secondary ? ` / Out ${Number(pt[secondary] || 0)} ${unit}` : '';
      tt.textContent = `${timeStr} — ${val} ${unit}${extra}`;
      const leftPct = Math.max(22, Math.min(78, (cx / 440) * 100));
      const topPct = Math.max(12, (cy / 190) * 100);
      tt.style.left = `${leftPct}%`;
      tt.style.top = `${topPct}%`;
      tt.style.display = 'block';
    });

    hit.addEventListener('pointerleave', () => {
      line.style.display = 'none';
      dot.style.display = 'none';
      tt.style.display = 'none';
    });
  });
}

export function statusDonutSvg(counts) {
  const segments = [
    { key: 'running', label: 'Running', color: '#10b981', value: counts.running || 0 },
    { key: 'sleeping', label: 'Sleeping', color: '#818cf8', value: counts.sleeping || 0 },
    { key: 'starting', label: 'Starting', color: '#f59e0b', value: counts.starting || 0 },
    { key: 'updating', label: 'Updating', color: '#38bdf8', value: counts.updating || 0 },
    { key: 'stopped', label: 'Stopped', color: '#f43f5e', value: (counts.stopped || 0) + (counts.stopping || 0) },
  ];
  const total = segments.reduce((s, x) => s + x.value, 0);
  const r = 54;
  const c = 2 * Math.PI * r;
  let offset = 0;

  const arcs = total === 0
    ? `<circle cx="70" cy="70" r="${r}" fill="none" stroke="rgba(148,163,184,0.2)" stroke-width="16"/>`
    : segments
        .filter((s) => s.value > 0)
        .map((s) => {
          const dash = (s.value / total) * c;
          const html = `<circle cx="70" cy="70" r="${r}" fill="none" stroke="${s.color}" stroke-width="16" stroke-dasharray="${dash.toFixed(2)} ${c.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 70 70)"/>`;
          offset += dash;
          return html;
        })
        .join('');

  const legend = segments
    .map(
      (s) => `
      <div class="legend-row">
        <span class="legend-label"><span class="legend-swatch" style="background:${s.color}"></span>${esc(s.label)}</span>
        <strong class="tabular">${s.value}</strong>
      </div>`
    )
    .join('');

  return `
    <div class="donut-wrap">
      <svg width="144" height="144" viewBox="0 0 140 140" role="img" aria-label="Instance status distribution">
        <circle cx="70" cy="70" r="${r}" fill="none" stroke="rgba(148,163,184,0.12)" stroke-width="16"/>
        ${arcs}
        <text x="70" y="66" text-anchor="middle" fill="currentColor" font-size="24" font-weight="700">${total}</text>
        <text x="70" y="84" text-anchor="middle" fill="#7f93b0" font-size="11">instances</text>
      </svg>
      <div class="donut-legend">${legend}</div>
    </div>
  `;
}
