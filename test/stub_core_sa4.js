// 測試用的最小核心（只給 SA4 測試用；真正的核心在 src/10-core.js 等，由 SA1 實作）
// 依 SPEC §2 的介面實作必要部分。
PG.cfg = (() => {
  const KEY = 'pgHelperCfg_v4';
  let saved = {}; try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
  const defs = {};
  return {
    defaults(o) { Object.assign(defs, o); },
    get(p) { return Object.prototype.hasOwnProperty.call(saved, p) ? saved[p] : defs[p]; },
    set(p, v) { saved[p] = v; try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (e) {} PG.bus.emit('cfg', { path: p, value: v }); },
  };
})();
PG.store = {
  get(k, fb) { try { const v = localStorage.getItem('pg4.' + k); return v === null ? fb : JSON.parse(v); } catch (e) { return fb; } },
  set(k, v) { try { localStorage.setItem('pg4.' + k, JSON.stringify(v)); } catch (e) { PG.log.warn('儲存失敗：' + k); } },
  legacy(k) { try { const v = localStorage.getItem(k); return v === null ? null : JSON.parse(v); } catch (e) { return null; } },
};
PG.bus = (() => {
  const h = {};
  return {
    on(e, fn) { (h[e] = h[e] || []).push(fn); return () => { h[e] = (h[e] || []).filter(f => f !== fn); }; },
    emit(e, d) { for (const fn of (h[e] || []).slice()) { try { fn(d); } catch (err) { console.log('[pg4] bus error', e, err); } } },
  };
})();
PG.log = (() => {
  const lines = []; let status = '';
  const add = (lv, m) => { lines.unshift(lv + ' ' + m); lines.length = Math.min(lines.length, 200); console.log('[pg4]', m); };
  return { info: m => add('I', m), warn: m => add('W', m), error: m => add('E', m), status: m => { status = m; }, _lines: lines, _status: () => status };
})();
PG.util = {
  sleep: ms => new Promise(r => setTimeout(r, ms)),
  rand: (a, b) => a + Math.random() * (b - a),
  $: (s, r) => (r || document).querySelector(s),
  $$: (s, r) => [...(r || document).querySelectorAll(s)],
  visible(el) { if (!el || !el.isConnected) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; },
  norm: s => String(s || '').replace(/[\s，,。]/g, ''),
  beep() { window.__pgBeeps = (window.__pgBeeps || 0) + 1; },
  el(tag, attrs, children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'style') e.style.cssText = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v);
    }
    for (const c of children || []) if (c != null) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return e;
  },
  today() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date()); },
  hour() { return +new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', hour12: false }).format(new Date()) % 24; },
};
PG.limiter = (() => {
  const gaps = { hexInfo: 500, map: 1500, graphql: 2000, ollama: 0 };
  const q = {};
  return {
    run(bucket, fn) {
      const b = q[bucket] = q[bucket] || { tail: Promise.resolve(), last: 0 };
      const p = b.tail.then(async () => {
        const wait = (gaps[bucket] || 0) - (Date.now() - b.last);
        if (wait > 0) await PG.util.sleep(wait);
        try { return await fn(); } finally { b.last = Date.now(); }
      });
      b.tail = p.catch(() => {});
      return p;
    },
    paused: () => 0, pause() {},
  };
})();
PG.sched = (() => {
  const ws = {};
  function loop(w) {
    const id = ++w.gen; w.running = true;
    const alive = () => w.running && w.gen === id;
    const ctx = { alive, sleep: ms => new Promise(r => { const t = setTimeout(r, ms); w.wake = () => { clearTimeout(t); r(); }; }) };
    (async () => {
      while (alive()) {
        try { w.runs++; w.lastRunAt = Date.now(); await w.def.run(ctx); w.lastError = null; } catch (e) { w.lastError = String(e && e.message || e); PG.log.error(w.def.name + '：' + w.lastError); }
        if (!alive()) break;
        if (!w.def.intervalMs) { if (w.lastError) await ctx.sleep(1000); continue; }
        await ctx.sleep(w.def.intervalMs);
      }
    })();
  }
  return {
    register(def) { ws[def.name] = { def, running: false, gen: 0, runs: 0, triggers: 0 }; },
    start(n) { const w = ws[n]; if (w && !w.running) loop(w); },
    stop(n) { const w = ws[n]; if (w) { w.running = false; w.wake && w.wake(); } },
    startAll() { Object.keys(ws).forEach(n => this.start(n)); },
    stopAll() { Object.keys(ws).forEach(n => this.stop(n)); },
    trigger(n) { const w = ws[n]; if (!w) return; w.triggers++; if (w.running) w.wake && w.wake(); else { Promise.resolve().then(() => w.def.run({ alive: () => true, sleep: PG.util.sleep })).catch(e => PG.log.error(String(e))); } },
    status() { return Object.values(ws).map(w => ({ name: w.def.name, label: w.def.label, running: w.running, lastRunAt: w.lastRunAt, lastError: w.lastError, runs: w.runs, triggers: w.triggers })); },
    _ws: ws,
  };
})();
PG.api = {
  graphql(query, variables) {
    return PG.limiter.run('graphql', async () => {
      const csrf = document.querySelector('meta[name=csrf-token]');
      const r = await fetch('/graphql', { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-Token': csrf ? csrf.content : '' }, body: JSON.stringify({ query, variables }) });
      const j = await r.json(); if (j.errors) throw new Error(j.errors[0].message); return j.data;
    });
  },
};
// ==== UI & BOOT ====
PG.ui = (() => {
  const tabs = []; let root = null; const badges = {}, infos = {};
  function render(t) { const c = document.getElementById('pg4-tab-' + t.id); if (!c) return; while (c.firstChild) c.removeChild(c.firstChild); t.render(c); }
  return {
    addTab(id, label, r) { tabs.push({ id, label, render: r }); if (root) { root.appendChild(PG.util.el('div', { id: 'pg4-tab-' + id })); render(tabs[tabs.length - 1]); } },
    refresh(id) { tabs.filter(t => !id || t.id === id).forEach(render); },
    setBadge(n, t) { badges[n] = t; }, info(k, t) { infos[k] = t; },
    build() { root = PG.util.el('div', { id: 'pg4-panel', style: 'position:fixed;right:0;top:0;width:420px;max-height:100vh;overflow:auto;background:#fff;z-index:99999;font-size:12px' }); document.body.appendChild(root); for (const t of tabs) { root.appendChild(PG.util.el('div', { id: 'pg4-tab-' + t.id })); render(t); } },
    _badges: badges, _infos: infos,
  };
})();
PG.boot = () => {
  PG.ui.build();
  if (PG.state) PG.state.booted = true;
  if (PG.sched._ws) { for (const w of Object.values(PG.sched._ws)) if (w.def.enabledByDefault) PG.sched.start(w.def.name); } else PG.sched.startAll();
  window.__pg4 = { PG, shutdown() { PG.sched.stopAll(); } };
};
