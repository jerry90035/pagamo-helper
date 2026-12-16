// SA3 測試用的最小核心（依 SPEC §2 介面）。在真的 src/10-core.js 等檔案存在時，測試會改用真的。
// 檔案分兩段，測試可以只取其中一段：
// ---- SA3STUB:core ----
PG.state = PG.state || { booted: false, shutdown: false };
PG.util = PG.util || {
  sleep: ms => new Promise(r => setTimeout(r, ms)),
  NB: [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]],
  key: (x, y) => x + ',' + y,
  el(tag, attrs, children) { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) { if (k === 'text') e.textContent = v; else if (k === 'style') e.style.cssText = v; else e.setAttribute(k, v); } for (const c of [].concat(children || [])) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); return e; },
};
PG.store = {
  get(k, f) { try { const v = localStorage.getItem('pg4.' + k); return v == null ? f : JSON.parse(v); } catch (e) { return f; } },
  set(k, v) { try { localStorage.setItem('pg4.' + k, JSON.stringify(v)); } catch (e) { PG.log.warn('儲存失敗 ' + k); } },
  legacy(k, f = null) { try { const v = localStorage.getItem(k); return v == null ? f : JSON.parse(v); } catch (e) { return f; } },
};
PG.bus = (() => { const h = new Map(); return {
  on(e, fn) { if (!h.has(e)) h.set(e, new Set()); h.get(e).add(fn); return () => h.get(e).delete(fn); },
  emit(e, d) { for (const fn of [...(h.get(e) || [])]) { try { fn(d); } catch (err) { console.warn('[pg4] bus', e, err); } } },
}; })();
PG.cfg = (() => { const defs = {}, saved = {}; return {
  defaults(o) { for (const k in o) if (!(k in defs)) defs[k] = o[k]; },
  get(p) { return p in saved ? saved[p] : defs[p]; },
  set(p, v) { saved[p] = v; PG.bus.emit('cfg', { path: p, value: v }); return v; },
}; })();
PG.log = { entries: [], info(m) { this.entries.unshift(['info', m]); }, warn(m) { this.entries.unshift(['warn', m]); }, error(m) { this.entries.unshift(['error', m]); }, status() {} };
PG.limiter = (() => {
  const gaps = { hexInfo: 50, map: 50, graphql: 50 }, q = {}, last = {};
  return { async run(b, fn) {
    const prev = q[b] || Promise.resolve(); let rel; q[b] = new Promise(r => rel = r);
    await prev; const w = (last[b] || 0) + (gaps[b] || 0) - Date.now(); if (w > 0) await new Promise(r => setTimeout(r, w));
    try { return await fn(); } finally { last[b] = Date.now(); rel(); }
  }, paused: () => 0, pause() {} };
})();
PG.sched = (() => {
  const ws = new Map();
  const S = {
    register(o) { ws.set(o.name, Object.assign({ running: false, busy: false, pending: false, wake: null, runs: 0 }, o)); },
    async start(n) {
      const w = ws.get(n); if (!w || w.running) return; w.running = true;
      const ctx = { alive: () => w.running, sleep: ms => new Promise(r => setTimeout(r, ms)) };
      while (w.running) {
        w.busy = true; w.pending = false;
        try { await w.run(ctx); w.runs++; } catch (e) { w.lastError = String(e); console.warn('[pg4] worker', n, e); }
        w.busy = false;
        if (w.pending) continue;
        await new Promise(r => { const t = setTimeout(r, w.intervalMs || 60000); w.wake = () => { clearTimeout(t); w.wake = null; r(); }; });
      }
    },
    stop(n) { const w = ws.get(n); if (w) { w.running = false; if (w.wake) w.wake(); } },
    startAll() { for (const w of ws.values()) if (!w.needsAnswerLock) S.start(w.name); },
    stopAll() { for (const w of ws.values()) S.stop(w.name); },
    trigger(n) { const w = ws.get(n); if (!w || !w.running) return false; if (w.busy) w.pending = true; else if (w.wake) w.wake(); return true; },
    status: () => [...ws.values()].map(w => ({ name: w.name, running: w.running, runs: w.runs, lastError: w.lastError || null })),
    names: () => [...ws.keys()],
  };
  return S;
})();
// ---- SA3STUB:apimapui ----
PG.api = PG.api || (() => {
  const csrf = () => (document.querySelector('meta[name=csrf-token]') || {}).content || '';
  const cache = new Map();
  return {
    async hexInfo(x, y, opt) {
      const k = x + ',' + y, c = cache.get(k);
      if (!(opt && opt.fresh) && c && Date.now() - c.t < 60000) return c.d;
      return PG.limiter.run('hexInfo', async () => {
        const r = await fetch('/api/v2/map/hexagon_info', { method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-CSRF-Token': csrf(), 'X-Requested-With': 'XMLHttpRequest' },
          body: new URLSearchParams({ x, y, gc_check: String((window.currentGc || {}).id) }) });
        const d = (await r.json()).data || {}; cache.set(k, { t: Date.now(), d }); return d;
      });
    },
    async graphql(query, variables) {
      return PG.limiter.run('graphql', async () => {
        const r = await fetch('/graphql', { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() }, body: JSON.stringify({ query, variables }) });
        return (await r.json()).data;
      });
    },
    async mapRect() { return new Map(); },
    me() { const g = window.currentGc || {}; return { gcid: PG.map.myGcid(), nickname: g.nickname, gcId: g.id, tiles: g.hex_occu }; },
  };
})();
PG.map = PG.map || {
  tiles: new Map(),
  get(x, y) { return this.tiles.get(x + ',' + y); },
  neighbors(x, y) { return PG.util.NB.map(([dx, dy]) => this.get(x + dx, y + dy)); },
  myGcid() { for (const t of this.tiles.values()) if (t.self) return t.g; return null; },
  selfTiles() { return [...this.tiles.values()].filter(t => t.self); },
};
PG.ui = PG.ui || (() => {
  const tabs = new Map(), badges = {};
  return {
    addTab(id, label, render) { tabs.set(id, { label, render }); },
    refresh(id) {
      for (const [k, t] of tabs) {
        if (id && id !== k) continue;
        let box = document.getElementById('pgstub-' + k);
        if (!box) { box = document.createElement('div'); box.id = 'pgstub-' + k; document.body.appendChild(box); }
        while (box.firstChild) box.removeChild(box.firstChild);
        t.render(box);
      }
    },
    setBadge(n, t) { badges[n] = t; }, badges, info() {}, tabs,
  };
})();
