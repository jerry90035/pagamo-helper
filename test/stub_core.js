// 測試用的最小核心（照 SPEC §2 介面）；SA1 的正式核心完成後測試會改用它。
PG.cfg = (() => {
  const KEY = 'pgHelperCfg_v4'; let saved = {}; const defs = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { saved = {}; }
  return {
    defaults(o) { Object.assign(defs, o); },
    get(p) { return p in saved ? saved[p] : defs[p]; },
    set(p, v) { saved[p] = v; try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (e) {} PG.bus.emit('cfg', { path: p, value: v }); },
  };
})();
PG.store = {
  get(k, fb) { try { const v = localStorage.getItem('pg4.' + k); return v == null ? fb : JSON.parse(v); } catch (e) { return fb; } },
  set(k, v) { try { localStorage.setItem('pg4.' + k, JSON.stringify(v)); } catch (e) { PG.log.warn('存檔失敗'); } },
  legacy(k) { try { const v = localStorage.getItem(k); return v == null ? null : JSON.parse(v); } catch (e) { return null; } },
};
PG.bus = (() => {
  const h = new Map();
  return {
    on(e, f) { if (!h.has(e)) h.set(e, new Set()); h.get(e).add(f); return () => h.get(e).delete(f); },
    emit(e, d) { (window.__busLog = window.__busLog || []).push([e, d]); for (const f of [...(h.get(e) || [])]) { try { f(d); } catch (er) { console.warn('bus', e, er); } } },
  };
})();
PG.log = (() => {
  const logs = []; window.__logs = logs; window.__status = '';
  const add = m => { logs.unshift(String(m)); console.log('[pg4]', m); };
  return { info: add, warn: add, error: add, status(m) { window.__status = m; } };
})();
PG.util = (() => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
  const visible = el => {
    if (!el || !el.isConnected) return false;
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
  };
  const dec = t => t.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const fire = (el, x, y) => {
    window.__pgFiring = true; setTimeout(() => { window.__pgFiring = false; }, 0);
    const o = { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window, button: 0, buttons: 1 };
    el.dispatchEvent(new MouseEvent('mousemove', o)); el.dispatchEvent(new MouseEvent('mousedown', o));
    el.dispatchEvent(new MouseEvent('mouseup', { ...o, buttons: 0 })); el.dispatchEvent(new MouseEvent('click', { ...o, buttons: 0 }));
  };
  return {
    sleep, rand: (a, b) => a + Math.random() * (b - a), $, $$, visible,
    async waitFor(fn, ms = 3000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = fn(); if (v) return v; } catch (e) {} await sleep(100); } return null; },
    norm: s => (s || '').replace(/\s+/g, '').replace(/[，,。]/g, ''),
    normV1: s => (s || '').replace(/\s+/g, '').replace(/[，,。．.]/g, ''),
    htmlToText: h => dec((h || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n').replace(/<[^>]*>/g, '')),
    htmlImgKeys: h => [...(h || '').matchAll(/<img[^>]*\ssrc=["']([^"']+)["']/gi)].map(m => m[1].split('?')[0].split('/').pop()).sort().join(','),
    imgKeys: r => $$('img', r).map(i => (i.getAttribute('src') || '').split('?')[0].split('/').pop()).sort().join(','),
    beep() { window.__beeps = (window.__beeps || 0) + 1; },
    el(tag, attrs, kids) {
      const e = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs || {})) { if (k === 'style') e.style.cssText = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v); }
      for (const c of kids || []) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      return e;
    },
    fire,
    pressEl(el, tok) {
      if (tok && !tok.alive()) { const e = new Error('已停止'); e.code = 'stopped'; throw e; }
      if ($$('iframe[src*="recaptcha/api2/bframe"]').some(visible)) { const e = new Error('需要驗證'); e.code = 'captcha'; throw e; }
      if (!visible(el)) { const e = new Error('不可見'); e.code = 'offscreen'; throw e; }
      const r = el.getBoundingClientRect(); fire(el, r.x + r.width / 2, r.y + r.height / 2);
    },
    today: () => new Date().toISOString().slice(0, 10), hour: () => new Date().getHours(),
    NB: [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]], key: (x, y) => x + ',' + y,
  };
})();
PG.lock = (() => {
  const locks = {};
  return name => {
    const L = locks[name] = locks[name] || { holder: null, q: [], gen: 0 };
    return {
      acquire(owner) {
        return new Promise(res => {
          const grant = () => { const g = ++L.gen; let rel = false; L.holder = owner;
            res({ alive: () => !rel && L.gen === g, release() { if (rel) return; rel = true; if (L.gen === g) { L.holder = null; const n = L.q.shift(); if (n) n(); } } }); };
          if (!L.holder) grant(); else L.q.push(grant);
        });
      },
      revoke() { L.gen++; L.holder = null; const n = L.q.shift(); if (n) n(); },
      holder: () => L.holder,
    };
  };
})();
PG.limiter = (() => {
  const chains = {}; let pausedUntil = 0;
  return {
    run(b, fn) { const p = (chains[b] || Promise.resolve()).then(() => fn()); chains[b] = p.catch(() => {}); return p; },
    pause(ms) { pausedUntil = Date.now() + ms; },
    paused: () => Math.max(0, pausedUntil - Date.now()),
  };
})();
PG.sched = (() => {
  const W = new Map();
  function start(name) {
    const w = W.get(name); if (!w || w.running) return;
    w.running = true; const gen = ++w.gen; const wakers = new Set();
    const alive = () => w.running && w.gen === gen;
    w.wake = () => { for (const f of wakers) f(); };
    const ctx = { alive, sleep: ms => new Promise(r => { const t = setTimeout(() => { wakers.delete(f); r(); }, ms); const f = () => { clearTimeout(t); r(); }; wakers.add(f); }) };
    (async () => {
      while (alive()) {
        try { await w.run(ctx); w.runs++; } catch (e) { w.lastError = String(e); console.warn('worker', name, e); }
        if (!alive()) break;
        await ctx.sleep(w.intervalMs || 200);
      }
      w.done = (w.done || 0) + 1;
    })();
  }
  return {
    register(w) { W.set(w.name, Object.assign({ running: false, gen: 0, runs: 0 }, w)); },
    start, stop(name) { const w = W.get(name); if (!w) return; w.running = false; w.wake && w.wake(); },
    startAll() { for (const n of W.keys()) start(n); }, stopAll() { for (const n of W.keys()) this.stop(n); },
    status: () => [...W.values()].map(w => ({ name: w.name, label: w.label, running: w.running, runs: w.runs, lastError: w.lastError })),
    trigger() {}, _W: W,
  };
})();
PG.api = (() => {
  const cache = new Map();
  return {
    async hexInfo(x, y, o) {
      const k = x + ',' + y, c = cache.get(k);
      if (!(o && o.fresh) && c && Date.now() - c.t < 60000) return c.d;
      return PG.limiter.run('hexInfo', async () => {
        window.__hexCalls = (window.__hexCalls || 0) + 1;
        const r = await fetch('/api/v2/map/hexagon_info', { method: 'POST', body: new URLSearchParams({ x, y, gc_check: String(currentGc.id) }) });
        const d = (await r.json()).data || {}; cache.set(k, { t: Date.now(), d }); return d;
      });
    },
    _cache: cache,
  };
})();
PG.map = {
  tiles: new Map(),
  get(x, y) { return this.tiles.get(x + ',' + y); },
  myGcid: () => 'me',
  applyLocal(x, y, patch) { const k = x + ',' + y; this.tiles.set(k, Object.assign({ x, y }, this.tiles.get(k) || {}, patch)); window.__applied = (window.__applied || []).concat([[x, y]]); },
};
PG.ui = (() => {
  const tabs = new Map(); const info = {};
  return {
    addTab(id, label, render) { tabs.set(id, { label, render }); },
    info(k, t) { info[k] = t; window.__info = info; },
    refresh() {}, setBadge() {},
    renderTo(id, box) { tabs.get(id).render(box); }, _tabs: tabs,
  };
})();
