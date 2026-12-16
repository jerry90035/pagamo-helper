// ============ PG.report：每日戰報（台北日期，保留 60 天） ============
PG.report = (() => {
  const KEY = 'report.days';
  const KEEP_DAYS = 60;
  const KINDS = ['wild', 'attack', 'train'];
  const KIND_NAME = { wild: '野地', attack: '攻擊', train: '訓練' };
  const OPEN_COST = { wild: 15, attack: 15, train: 10 }; // PG.answer.stats 沒有體力資料時的估計
  let days = PG.store.get(KEY, {}) || {};
  let lastStatsEnergy = null; // 答題統計是本次載入的累計值：載入時先記下基準
  let ui = null;

  const kc = () => ({ wild: 0, attack: 0, train: 0, other: 0 });
  function blank() {
    return { answered: 0, correct: 0, wrong: 0, unknown: 0, captured: kc(), missed: kc(), lost: 0, energySpent: 0,
      tilesStart: null, tilesEnd: null, threats: 0, threatHits: 0, islands: 0, updatedAt: 0 };
  }
  function day(d) {
    const k = d || PG.util.today();
    if (!days[k]) days[k] = blank();
    const o = days[k];
    for (const f of ['captured', 'missed']) o[f] = Object.assign(kc(), o[f] || {});
    return o;
  }
  const kindOf = k => (KINDS.includes(k) ? k : 'other');

  function prune() {
    const keys = Object.keys(days).sort();
    while (keys.length > KEEP_DAYS) delete days[keys.shift()];
  }
  function save() { prune(); PG.store.set(KEY, days); }

  function statsEnergy() {
    const a = PG.answer;
    if (!a || a.stats == null) return null;
    let s; try { s = typeof a.stats === 'function' ? a.stats() : a.stats; } catch (e) { return null; }
    if (!s || typeof s !== 'object') return null;
    if (Number.isFinite(s.energySpent)) return s.energySpent;
    if (Number.isFinite(s.energy)) return s.energy;
    if (s.cost && typeof s.cost === 'object') {
      let t = 0, any = false;
      for (const v of Object.values(s.cost)) if (v && Number.isFinite(v.energy)) { t += v.energy; any = true; }
      if (any) return t;
    }
    return null;
  }
  function syncEnergy() {
    const e = statsEnergy();
    if (e === null) return false;
    if (lastStatsEnergy !== null && e > lastStatsEnergy) day().energySpent += e - lastStatsEnergy;
    lastStatsEnergy = e; // 第一次看到或統計被重設（變小）時只更新基準
    return true;
  }

  function tilesNow() { const g = window.currentGc; const n = g && Number(g.hex_occu); return Number.isFinite(n) ? n : null; }

  function sample() {
    const d = day();
    const t = tilesNow();
    if (t !== null) { if (d.tilesStart === null) d.tilesStart = t; d.tilesEnd = t; }
    syncEnergy();
    try {
      if (PG.intel && typeof PG.intel.neighbors === 'function') {
        const ns = PG.intel.neighbors() || [];
        const danger = ns.filter(n => n && n.dangerous);
        d.threats = Math.max(d.threats, danger.length);
        d.threatHits = Math.max(d.threatHits, ns.reduce((s, n) => s + (Number(n && n.hits) || 0), 0));
      }
    } catch (e) {}
    d.updatedAt = Date.now();
  }

  // ---------- 事件 ----------
  const bump = fn => { try { fn(day()); day().updatedAt = Date.now(); save(); paint(); } catch (e) { PG.log.warn('戰報記錄失敗：' + e.message); } };
  PG.bus.on('answer:result', r => bump(d => {
    d.answered++;
    if (r && r.correct === true) d.correct++; else if (r && r.correct === false) d.wrong++; else d.unknown++;
  }));
  PG.bus.on('tile:captured', r => bump(d => { d.captured[kindOf(r && r.kind)]++; }));
  PG.bus.on('tile:missed', r => bump(d => { d.missed[kindOf(r && r.kind)]++; }));
  PG.bus.on('territory:lost', r => bump(d => { d.lost += Number(r && r.n) || 0; }));
  PG.bus.on('answer:opened', r => bump(d => { if (statsEnergy() === null) d.energySpent += OPEN_COST[r && r.kind] || 0; else syncEnergy(); }));
  PG.bus.on('islands:updated', r => bump(d => { d.islands = Math.max(d.islands, ((r && r.islands) || []).length); }));
  PG.bus.on('intel:updated', r => bump(d => {
    const ns = (r && r.neighbors) || [];
    d.threats = Math.max(d.threats, ns.filter(n => n && n.dangerous).length);
    d.threatHits = Math.max(d.threatHits, ns.reduce((s, n) => s + (Number(n && n.hits) || 0), 0));
  }));

  lastStatsEnergy = statsEnergy();

  PG.sched.register({
    name: 'report', label: '每日戰報', intervalMs: 5 * 60 * 1000, enabledByDefault: true, needsAnswerLock: false,
    async run() { sample(); save(); paint(); },
  });

  // ---------- 查詢 ----------
  function list(n) {
    const out = [];
    const base = new Date(PG.util.today() + 'T12:00:00+08:00').getTime();
    for (let i = n - 1; i >= 0; i--) {
      const k = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date(base - i * 86400000));
      out.push({ date: k, d: days[k] ? day(k) : blank() });
    }
    return out;
  }
  const sum = o => Object.values(o || {}).reduce((s, v) => s + (Number(v) || 0), 0);
  const rate = d => (d.correct + d.wrong ? Math.round(d.correct / (d.correct + d.wrong) * 100) + '%' : '—');
  const delta = d => (d.tilesStart === null || d.tilesEnd === null ? '—' : (d.tilesEnd - d.tilesStart >= 0 ? '+' : '') + (d.tilesEnd - d.tilesStart));
  const byKind = o => KINDS.map(k => KIND_NAME[k] + ' ' + (o[k] || 0)).join('、') + (o.other ? '、其他 ' + o.other : '');

  function summaryLines(d) {
    return [
      '作答 ' + d.answered + ' 題（對 ' + d.correct + '／錯 ' + d.wrong + (d.unknown ? '／未知 ' + d.unknown : '') + '，正確率 ' + rate(d) + '）',
      '拿下 ' + sum(d.captured) + ' 格（' + byKind(d.captured) + '）',
      '失手 ' + sum(d.missed) + ' 格（' + byKind(d.missed) + '）',
      '被佔走 ' + d.lost + ' 格｜花費體力約 ' + d.energySpent,
      '總格數 ' + (d.tilesStart === null ? '—' : d.tilesStart + ' → ' + d.tilesEnd + '（' + delta(d) + '）'),
      '危險鄰居 ' + d.threats + '（被打 ' + d.threatHits + ' 次）｜敵方孤島 ' + d.islands,
    ];
  }

  // ---------- 圖表（createElementNS 建立 SVG 節點） ----------
  function chart(rows) {
    const NS = 'http://www.w3.org/2000/svg';
    const W = 380, H = 140, pad = 22, bw = (W - pad * 2) / rows.length;
    const mk = (t, a) => { const e = document.createElementNS(NS, t); for (const [k, v] of Object.entries(a)) e.setAttribute(k, String(v)); return e; };
    const svg = mk('svg', { width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, id: 'pg4-report-chart' });
    const max = Math.max(1, ...rows.map(r => r.d.answered));
    const scale = v => (H - pad * 2) * v / max;
    svg.appendChild(mk('line', { x1: pad, y1: H - pad, x2: W - pad, y2: H - pad, stroke: '#999' }));
    rows.forEach((r, i) => {
      const x = pad + i * bw + bw * 0.15, w = bw * 0.7;
      const a = mk('rect', { x, y: H - pad - scale(r.d.answered), width: w, height: scale(r.d.answered), fill: '#90caf9', 'data-kind': 'answered' });
      const t1 = document.createElementNS(NS, 'title'); t1.textContent = r.date + ' 作答 ' + r.d.answered; a.appendChild(t1);
      const c = mk('rect', { x, y: H - pad - scale(r.d.correct), width: w, height: scale(r.d.correct), fill: '#2e7d32', 'data-kind': 'correct' });
      const t2 = document.createElementNS(NS, 'title'); t2.textContent = r.date + ' 答對 ' + r.d.correct; c.appendChild(t2);
      svg.appendChild(a); svg.appendChild(c);
      const lb = mk('text', { x: x + w / 2, y: H - 6, 'font-size': 10, 'text-anchor': 'middle', fill: '#bbb' }); lb.textContent = r.date.slice(5); svg.appendChild(lb);
      if (r.d.answered) { const v = mk('text', { x: x + w / 2, y: H - pad - scale(r.d.answered) - 2, 'font-size': 10, 'text-anchor': 'middle', fill: '#ddd' }); v.textContent = String(r.d.answered); svg.appendChild(v); }
    });
    return svg;
  }

  const HEAD = ['日期', '作答', '對', '錯', '正確率', '拿下', '失手', '被佔', '體力', '格數'];
  const rowCells = r => [r.date.slice(5), r.d.answered, r.d.correct, r.d.wrong, rate(r.d), sum(r.d.captured), sum(r.d.missed), r.d.lost, r.d.energySpent, delta(r.d)].map(String);

  function exportHtml() {
    sample(); save();
    const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const today = PG.util.today(), rows = list(7);
    const html = ['<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>PaGamO 戰報 ' + esc(today) + '</title>',
      '<style>body{font-family:sans-serif;margin:24px}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 8px;text-align:right}</style></head><body>',
      '<h1>PaGamO 戰報 ' + esc(today) + '</h1><ul>', ...summaryLines(day()).map(l => '<li>' + esc(l) + '</li>'), '</ul>',
      '<h2>最近 7 天</h2><table><tr>', ...HEAD.map(h => '<th>' + esc(h) + '</th>'), '</tr>',
      ...rows.map(r => '<tr>' + rowCells(r).map(v => '<td>' + esc(v) + '</td>').join('') + '</tr>'),
      '</table><p>產生時間：' + esc(new Date().toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })) + '</p></body></html>'].join('\n');
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'pagamo-report-' + today + '.html';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    return html;
  }

  // ---------- 分頁 ----------
  function fill(box) {
    while (box.firstChild) box.removeChild(box.firstChild);
    const el = PG.util.el;
    const rows = list(7);
    box.appendChild(el('div', { style: 'font-weight:bold', text: '今天（' + PG.util.today() + '）' }));
    const ul = el('ul', { id: 'pg4-report-today', style: 'margin:4px 0 8px 16px;padding:0' });
    summaryLines(day()).forEach(l => ul.appendChild(el('li', { text: l })));
    box.appendChild(ul);
    box.appendChild(chart(rows));
    box.appendChild(el('div', { style: 'color:#aaa;font-size:11px', text: '淺藍＝作答題數，深綠＝答對題數' }));
    const tb = el('table', { id: 'pg4-report-table', style: 'border-collapse:collapse;margin-top:6px;font-size:11px' });
    tb.appendChild(el('tr', {}, HEAD.map(h => el('th', { style: 'border:1px solid #ccc;padding:2px 4px', text: h }))));
    rows.slice().reverse().forEach(r => tb.appendChild(el('tr', {}, rowCells(r).map(v => el('td', { style: 'border:1px solid #ccc;padding:2px 4px;text-align:right', text: v })))));
    box.appendChild(tb);
  }
  function paint() { if (ui && ui.isConnected) fill(ui); }
  function render(c) {
    const el = PG.util.el;
    const btn = el('button', { id: 'pg4-report-export', type: 'button', text: '匯出今日戰報' });
    btn.addEventListener('click', () => { exportHtml(); PG.log.info('已匯出今日戰報'); });
    c.appendChild(el('div', { style: 'margin-bottom:6px' }, [btn]));
    ui = el('div', { id: 'pg4-report-body' });
    c.appendChild(ui);
    fill(ui);
  }
  PG.ui.addTab('report', '戰報', render);

  return { today: () => day(), day, days: list, sample, save, exportHtml, summaryLines, _reset() { days = {}; lastStatsEnergy = null; save(); paint(); } };
})();
