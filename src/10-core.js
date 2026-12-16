// 核心：設定、儲存、事件、紀錄、小工具、鎖、限速、工作者排程
// 這些都允許在 PG.boot() 之前呼叫（各模組載入時就會註冊）。

PG.version = '4.0.1';
PG.state = { status: '待命', booted: false, shutdown: false };

// ---- 選擇器（SPEC §5）----
PG.SEL = {
  questionModal: '.ReactModal__Content--after-open',
  questionText: '[class*=QuestionContent-question-content]',
  choiceBtn: 'button.choice-button',
  hexActionBtn: 'button.attack-button',
  hexPanel: '[class*=hexagon-info-panel-wrapper]',
  adClose: '[class*=exit-btn], .btn_exit, .notification_exit',
  energy: '#user_quota',
  canvas: '#tiled_container',
  captcha: 'iframe[src*="recaptcha/api2/bframe"]',
  msgBox: '.modal-content',
  msgBtn: '.message_btn',
  enterGame: 'button[data-da-tracking="ga-ch-home-page-enter-game"]',
  resultScreen: '[class*=battle-result], [class*=battle_result], [class*=victory], [class*=defeat]',
  backpackBtn: '.btn_backpack',
};

// ---- 計時器登記：關閉時一次清掉 ----
PG._timers = new Set();
PG._cleanups = [];
PG.onShutdown = fn => { if (typeof fn === 'function') PG._cleanups.push(fn); };

// ============ PG.util ============
PG.util = (() => {
  const sleep = ms => new Promise(r => setTimeout(r, Math.max(0, ms || 0)));
  const rand = (a, b) => a + Math.random() * (b - a);
  const $ = (s, root) => (root || document).querySelector(s);
  const $$ = (s, root) => [...(root || document).querySelectorAll(s)];
  const viewport = () => ({ left: 0, top: 0, right: document.documentElement.clientWidth || innerWidth, bottom: document.documentElement.clientHeight || innerHeight });
  // 退場動畫中的節點可能仍有尺寸但已移出畫面：必須和 viewport 有交集才算看得到
  const visible = el => {
    if (!el || !el.isConnected) return false;
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect(), c = getComputedStyle(el), v = viewport();
    const l = Math.max(r.left, v.left), t = Math.max(r.top, v.top), rr = Math.min(r.right, v.right), b = Math.min(r.bottom, v.bottom);
    return r.width > 0 && r.height > 0 && rr > l && b > t && c.visibility === 'visible' && c.display !== 'none' && Number(c.opacity || 1) > 0;
  };
  async function waitFor(fn, timeoutMs = 3000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) { try { const v = fn(); if (v) return v; } catch (e) {} await sleep(100); }
    return null;
  }
  const norm = s => String(s || '').replace(/\s+/g, '').replace(/[，,。]/g, '');
  const normV1 = s => String(s || '').replace(/\s+/g, '').replace(/[，,。．.]/g, '');
  const decodeEntities = t => t
    .replace(/&#x([0-9a-f]+);/gi, (_, x) => String.fromCodePoint(parseInt(x, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
  const htmlToText = h => decodeEntities(String(h || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n').replace(/<[^>]*>/g, ''));
  const htmlImgKeys = h => [...String(h || '').matchAll(/<img[^>]*\ssrc=["']([^"']+)["']/gi)].map(m => m[1].split('?')[0].split('/').pop()).sort().join(',');
  const imgKeys = root => $$('img', root).map(i => (i.getAttribute('src') || '').split('?')[0].split('/').pop()).sort().join(',');
  function beep() {
    if (PG.cfg.get('ui.beep') === false) return;
    try {
      const c = new (window.AudioContext || window.webkitAudioContext)(); const o = c.createOscillator(); const g = c.createGain();
      o.connect(g); g.connect(c.destination); o.frequency.value = 880; g.gain.value = 0.08; o.start();
      setTimeout(() => { try { o.stop(); c.close(); } catch (e) {} }, 180);
    } catch (e) {}
  }
  // 建立 DOM（只用 createElement + textContent；頁面啟用 Trusted Types）
  function el(tag, attrs, children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'style') { if (typeof v === 'string') e.style.cssText = v; else Object.assign(e.style, v); }
      else if (k === 'text') e.textContent = String(v);
      else if (k === 'on' && typeof v === 'object') { for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn); }
      else if (typeof v === 'function' && /^on/.test(k)) e.addEventListener(k.slice(2), v);
      else if (k === 'checked' || k === 'value' || k === 'disabled' || k === 'selected') e[k] = v;
      else if (k === 'dataset' && typeof v === 'object') Object.assign(e.dataset, v);
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of [].concat(children == null ? [] : children)) {
      if (c == null || c === false) continue;
      e.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
    }
    return e;
  }
  // 地圖 canvas／格子面板按鈕用：在元素上送出滑鼠事件序列
  function fire(target, x, y) {
    window.__pgFiring = true; setTimeout(() => { window.__pgFiring = false; }, 0);
    const o = { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window, button: 0, buttons: 1 };
    target.dispatchEvent(new MouseEvent('mousemove', o));
    target.dispatchEvent(new MouseEvent('mousedown', o));
    target.dispatchEvent(new MouseEvent('mouseup', Object.assign({}, o, { buttons: 0 })));
    target.dispatchEvent(new MouseEvent('click', Object.assign({}, o, { buttons: 0 })));
  }
  function pgError(code, message, extra) { const e = new Error(message); e.code = code; Object.assign(e, extra || {}); return e; }
  // 只能用在地圖 canvas 與格子面板按鈕；題目選項與送出按鈕一律拒絕
  function pressEl(target, token) {
    if (token && typeof token.alive === 'function' && !token.alive()) throw pgError('stopped', '已停止');
    if ($$(PG.SEL.captcha).some(visible)) throw pgError('captcha', '需要驗證');
    if (!target || !target.isConnected) throw pgError('detached', '目標已離開 DOM');
    if ((target.closest && target.closest(PG.SEL.choiceBtn)) || /送出|提交/.test(target.textContent || '')) throw pgError('forbidden', '題目選項與送出只能由使用者操作');
    if (!visible(target)) throw pgError('offscreen', '目標不可見或在畫面外');
    const r = target.getBoundingClientRect(); fire(target, r.x + r.width / 2, r.y + r.height / 2);
  }
  const tzParts = d => { const t = new Date((d ? +d : Date.now()) + 8 * 3600e3); return t; };
  const today = d => tzParts(d).toISOString().slice(0, 10);
  const hour = d => tzParts(d).getUTCHours();
  const NB = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]];
  const key = (x, y) => x + ',' + y;
  // 受管理的計時器：PG 關閉時自動清掉
  function every(ms, fn) {
    const id = setInterval(() => { try { fn(); } catch (e) { console.warn('[pg4] timer', e); } }, ms);
    const h = { cancel() { clearInterval(id); PG._timers.delete(h); } }; PG._timers.add(h); return h.cancel;
  }
  function after(ms, fn) {
    const h = { cancel() { clearTimeout(id); PG._timers.delete(h); } };
    const id = setTimeout(() => { PG._timers.delete(h); try { fn(); } catch (e) { console.warn('[pg4] timer', e); } }, ms);
    PG._timers.add(h); return h.cancel;
  }
  const ago = t => { if (!t) return '—'; const s = Math.round((Date.now() - t) / 1000); return s < 60 ? s + ' 秒前' : s < 3600 ? Math.round(s / 60) + ' 分鐘前' : Math.round(s / 3600) + ' 小時前'; };
  const fmtTime = t => { const d = new Date(t || Date.now()); return d.toTimeString().slice(0, 8); };
  return { sleep, rand, $, $$, visible, waitFor, norm, normV1, decodeEntities, htmlToText, htmlImgKeys, imgKeys, beep, el, fire, pressEl, pgError, today, hour, NB, key, every, after, ago, fmtTime };
})();

// ============ PG.store ============
PG.store = {
  prefix: 'pg4.',
  get(k, fallback) {
    try { const v = localStorage.getItem(this.prefix + k); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
  },
  set(k, v) {
    try { localStorage.setItem(this.prefix + k, JSON.stringify(v)); return true; }
    catch (e) { try { PG.log.warn('儲存失敗（' + k + '）：' + (e && e.name === 'QuotaExceededError' ? '瀏覽器儲存空間已滿' : e.message)); } catch (_) {} return false; }
  },
  remove(k) { try { localStorage.removeItem(this.prefix + k); } catch (e) {} },
  legacy(k, fallback = null) {
    try { const v = localStorage.getItem(k); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
  },
};

// ============ PG.bus ============
PG.bus = (() => {
  const handlers = new Map();
  return {
    on(evt, fn) {
      if (!handlers.has(evt)) handlers.set(evt, new Set());
      handlers.get(evt).add(fn);
      return () => { const s = handlers.get(evt); if (s) s.delete(fn); };
    },
    off(evt, fn) { const s = handlers.get(evt); if (s) s.delete(fn); },
    emit(evt, data) {
      const s = handlers.get(evt); if (!s) return 0;
      let n = 0;
      for (const fn of [...s]) {
        try { fn(data); n++; }
        catch (e) {
          console.warn('[pg4] bus handler error', evt, e);
          if (evt !== 'log') { try { PG.log.error('事件「' + evt + '」處理出錯：' + (e && e.message || e)); } catch (_) {} }
        }
      }
      return n;
    },
    count(evt) { const s = handlers.get(evt); return s ? s.size : 0; },
    clear() { handlers.clear(); },
  };
})();

// ============ PG.cfg ============
PG.cfg = (() => {
  const KEY = 'pgHelperCfg_v4';
  const defs = {};
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { saved = {}; }
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (e) { try { PG.log.warn('設定儲存失敗：' + e.message); } catch (_) {} } };
  return {
    KEY,
    defaults(obj) { for (const [k, v] of Object.entries(obj || {})) if (!(k in defs)) defs[k] = v; },
    get(path) { return Object.prototype.hasOwnProperty.call(saved, path) ? saved[path] : defs[path]; },
    set(path, value) { saved[path] = value; persist(); PG.bus.emit('cfg', { path, value }); return value; },
    reset(path) { delete saved[path]; persist(); PG.bus.emit('cfg', { path, value: defs[path] }); },
    all() { return Object.assign({}, defs, saved); },
    reload() { try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { saved = {}; } },
  };
})();
PG.cfg.defaults({ 'ui.beep': true });

// ============ PG.log ============
PG.log = (() => {
  const entries = [];
  const MAX = 200;
  const push = (level, msg) => {
    const e = { t: Date.now(), level, msg: String(msg) };
    entries.unshift(e); if (entries.length > MAX) entries.length = MAX;
    try { (level === 'error' ? console.warn : console.log)('[pg4]', e.msg); } catch (_) {}
    PG.bus.emit('log', e);
    return e;
  };
  return {
    entries,
    info: m => push('info', m),
    warn: m => push('warn', m),
    error: m => push('error', m),
    status(m) { PG.state.status = String(m); PG.bus.emit('status', PG.state.status); },
    format: e => PG.util.fmtTime(e.t) + ' ' + (e.level === 'warn' ? '⚠️ ' : e.level === 'error' ? '❌ ' : '') + e.msg,
  };
})();

// ============ PG.lock ============
PG.lock = (() => {
  const locks = {};
  function make(name) {
    let hold = null; // { owner, depth, dead }
    const waiters = [];
    const tokenFor = h => {
      let released = false;
      return {
        owner: h.owner,
        alive: () => !released && !h.dead,
        release() {
          if (released) return; released = true;
          if (h.dead) return;
          h.depth--; if (h.depth <= 0 && hold === h) { hold = null; next(); }
        },
      };
    };
    function next() {
      while (!hold && waiters.length) {
        const w = waiters.shift();
        if (w.cancelled) continue;
        hold = { owner: w.owner, depth: 1, dead: false };
        w.resolve(tokenFor(hold));
      }
    }
    return {
      name,
      acquire(owner = '?') {
        if (!hold) { hold = { owner, depth: 1, dead: false }; return Promise.resolve(tokenFor(hold)); }
        if (hold.owner === owner && !hold.dead) { hold.depth++; return Promise.resolve(tokenFor(hold)); }
        return new Promise((resolve, reject) => waiters.push({ owner, resolve, reject }));
      },
      tryAcquire(owner = '?') {
        if (hold && !(hold.owner === owner && !hold.dead)) return null;
        if (!hold) hold = { owner, depth: 0, dead: false };
        hold.depth++; return tokenFor(hold);
      },
      // 撤銷目前持有者：它的 token.alive() 變成 false；鎖交給下一位等待者
      revoke(reason) {
        if (hold) {
          hold.dead = true; const o = hold.owner; hold = null;
          if (reason) { try { PG.log.info('撤銷「' + name + '」鎖（' + o + '）：' + reason); } catch (e) {} }
        }
        next();
      },
      // 撤銷並讓所有等待者失敗（關閉時用）
      revokeAll() {
        if (hold) { hold.dead = true; hold = null; }
        while (waiters.length) { const w = waiters.shift(); try { w.reject(PG.util.pgError('stopped', '已停止')); } catch (e) {} }
      },
      busy: () => !!hold,
      owner: () => (hold ? hold.owner : null),
      waiting: () => waiters.length,
    };
  }
  const fn = name => locks[name] || (locks[name] = make(name));
  fn.revokeAll = () => { for (const l of Object.values(locks)) l.revokeAll(); };
  return fn;
})();

// ============ PG.limiter ============
PG.limiter = (() => {
  const buckets = {};
  let pauseUntil = 0, consec = 0, pauseTimer = null;
  const L = {
    backoffMs: [60000, 120000, 240000],
    giveupAfter: 4,
    lastReason: '',
    configure(name, o) {
      const b = buckets[name] || (buckets[name] = { name, active: 0, last: 0, q: [], timer: null, done: 0, failed: 0 });
      Object.assign(b, { conc: o.concurrency || 1, gap: o.gapMs || 0, game: !!o.game });
      return b;
    },
    run(name, fn) {
      const b = buckets[name] || L.configure(name, { concurrency: 1, gapMs: 0, game: false });
      return new Promise((resolve, reject) => { b.q.push({ fn, resolve, reject }); pump(b); });
    },
    paused: () => Math.max(0, pauseUntil - Date.now()),
    pause(ms, reason) {
      const left = L.paused();
      if (left > 0) return left; // 已經在暫停中：同一波限速只算一次
      consec++;
      L.lastReason = reason || '';
      if (consec >= L.giveupAfter) {
        const d = L.backoffMs[L.backoffMs.length - 1];
        pauseUntil = Date.now() + d; consec = 0;
        PG.log.error('伺服器連續限速 ' + L.giveupAfter + ' 次，停止所有工作者（' + (reason || '') + '）');
        armResume(d);
        PG.bus.emit('limiter:giveup', { reason, at: Date.now() });
        try { PG.sched.stopAll('伺服器連續限速'); } catch (e) {}
        return d;
      }
      const d = Math.max(Number(ms) || 0, L.backoffMs[Math.min(consec - 1, L.backoffMs.length - 1)]);
      pauseUntil = Date.now() + d;
      PG.log.warn('伺服器要求稍後再試，所有遊戲請求暫停 ' + Math.round(d / 1000) + ' 秒（第 ' + consec + ' 次）' + (reason ? '｜' + reason : ''));
      PG.bus.emit('limiter:pause', { ms: d, n: consec, reason, at: Date.now() });
      armResume(d);
      return d;
    },
    resume() { pauseUntil = 0; if (pauseTimer) { clearTimeout(pauseTimer); pauseTimer = null; } Object.values(buckets).forEach(pump); PG.bus.emit('limiter:resume', {}); },
    ok() { consec = 0; },
    consecutive: () => consec,
    reset() { consec = 0; L.resume(); },
    clear() {
      for (const b of Object.values(buckets)) {
        if (b.timer) { clearTimeout(b.timer); b.timer = null; }
        while (b.q.length) { const j = b.q.shift(); try { j.reject(PG.util.pgError('stopped', '已停止')); } catch (e) {} }
      }
      if (pauseTimer) { clearTimeout(pauseTimer); pauseTimer = null; }
    },
    stats: () => Object.values(buckets).map(b => ({ name: b.name, queued: b.q.length, active: b.active, done: b.done, failed: b.failed, game: b.game })),
  };
  function armResume(d) {
    if (pauseTimer) clearTimeout(pauseTimer);
    pauseTimer = setTimeout(() => { pauseTimer = null; PG.bus.emit('limiter:resume', {}); Object.values(buckets).forEach(pump); }, d + 5);
    // 已排定的等待計時器要重新檢查
    for (const b of Object.values(buckets)) if (b.game && b.timer) { clearTimeout(b.timer); b.timer = null; }
  }
  function pump(b) {
    if (b.timer) return;
    while (b.q.length && b.active < b.conc) {
      if (b.game && L.paused() > 0) return; // armResume 會在暫停結束時再叫 pump
      const wait = b.last + b.gap - Date.now();
      if (wait > 0) { b.timer = setTimeout(() => { b.timer = null; pump(b); }, wait); return; }
      const job = b.q.shift();
      b.active++; b.last = Date.now();
      Promise.resolve().then(job.fn).then(v => {
        b.done++; if (b.game) L.ok(); job.resolve(v);
      }, e => {
        b.failed++;
        if (e && e.serverPause && b.game) L.pause(e.retryAfterMs, e.message);
        job.reject(e);
      }).finally(() => { b.active--; pump(b); });
    }
  }
  L.configure('hexInfo', { concurrency: 1, gapMs: 500, game: true });
  L.configure('map', { concurrency: 1, gapMs: 1500, game: true });
  L.configure('graphql', { concurrency: 1, gapMs: 2000, game: true });
  L.configure('ollama', { concurrency: 1, gapMs: 0, game: false });
  return L;
})();

// ============ PG.sched ============
PG.sched = (() => {
  const workers = new Map();
  const S = {
    register(o) {
      if (!o || !o.name || typeof o.run !== 'function') throw new Error('register 需要 name 與 run');
      const old = workers.get(o.name);
      if (old && old.running) S.stop(o.name);
      const w = {
        name: o.name, label: o.label || o.name, intervalMs: o.intervalMs == null ? 60000 : o.intervalMs, run: o.run,
        enabledByDefault: !!o.enabledByDefault, needsAnswerLock: !!o.needsAnswerLock,
        running: false, gen: 0, lastRunAt: 0, lastError: null, runs: 0, fails: 0, busy: false, pending: false, wake: null, sleepers: new Set(), nextAt: 0,
      };
      workers.set(o.name, w);
      PG.cfg.defaults({ ['sched.' + o.name + '.enabled']: w.enabledByDefault });
      PG.bus.emit('sched', { name: w.name, event: 'register' });
      // boot 之後才註冊的工作者：依設定啟動
      if (PG.state.booted && !w.needsAnswerLock && S.enabled(w.name)) S.start(w.name);
      return w.name;
    },
    get: name => workers.get(name),
    names: () => [...workers.keys()],
    enabled(name) { const v = PG.cfg.get('sched.' + name + '.enabled'); return v == null ? !!(workers.get(name) || {}).enabledByDefault : !!v; },
    setEnabled(name, on) {
      PG.cfg.set('sched.' + name + '.enabled', !!on);
      if (on) S.start(name); else S.stop(name);
    },
    start(name) {
      const w = workers.get(name); if (!w || w.running) return false;
      w.running = true; w.fails = 0; const gen = ++w.gen;
      PG.bus.emit('sched', { name, event: 'start' });
      loop(w, gen);
      return true;
    },
    stop(name, reason) {
      const w = workers.get(name); if (!w || !w.running) return false;
      w.running = false; w.gen++;
      wakeAll(w);
      if (w.needsAnswerLock) { try { PG.lock('answer').revoke(); } catch (e) {} }
      if (reason) PG.log.info('停止「' + w.label + '」：' + reason);
      PG.bus.emit('sched', { name, event: 'stop' });
      return true;
    },
    startAll() { for (const w of workers.values()) if (!w.needsAnswerLock && S.enabled(w.name)) S.start(w.name); },
    stopAll(reason) {
      let n = 0;
      for (const w of workers.values()) if (S.stop(w.name)) n++;
      try { PG.lock('answer').revoke(); } catch (e) {}
      if (reason) PG.log.warn('停止所有工作者：' + reason + (n ? '（' + n + ' 個）' : ''));
      PG.bus.emit('sched', { event: 'stopAll', reason });
      return n;
    },
    trigger(name) {
      const w = workers.get(name); if (!w || !w.running) return false;
      if (w.busy) { w.pending = true; return true; }
      if (w.wake) w.wake();
      return true;
    },
    // 手動執行一次（工作者關閉時也可以，例如「立即查價」）
    async runOnce(name) {
      const w = workers.get(name); if (!w) return false;
      if (w.running) return S.trigger(name);
      if (w.busy) return false;
      const gen = w.gen;
      const ctx = mkCtx(w, () => w.gen === gen && !PG.state.shutdown);
      w.busy = true; w.busyGen = -1; PG.bus.emit('sched', { name, event: 'run' });
      try { await w.run(ctx); w.runs++; w.lastRunAt = Date.now(); w.lastError = null; }
      catch (e) { w.lastError = errMsg(e); PG.log.warn('「' + w.label + '」執行失敗：' + w.lastError); }
      finally { w.busy = false; PG.bus.emit('sched', { name, event: 'done' }); }
      return true;
    },
    status: () => [...workers.values()].map(w => ({ name: w.name, label: w.label, running: w.running, busy: w.busy, enabled: S.enabled(w.name), lastRunAt: w.lastRunAt, lastError: w.lastError, runs: w.runs, fails: w.fails, nextAt: w.nextAt, intervalMs: w.intervalMs, needsAnswerLock: w.needsAnswerLock })),
  };
  const errMsg = e => (e && (e.message || e.code)) || String(e);
  function wakeAll(w) { if (w.wake) w.wake(); for (const s of [...w.sleepers]) s(); }
  function mkCtx(w, aliveFn) {
    return {
      name: w.name,
      alive: aliveFn,
      sleep(ms) {
        return new Promise(resolve => {
          if (!aliveFn()) return resolve(false);
          let done = false;
          const fin = () => { if (done) return; done = true; clearTimeout(t); w.sleepers.delete(fin); resolve(aliveFn()); };
          const t = setTimeout(fin, Math.max(0, ms || 0));
          w.sleepers.add(fin);
        });
      },
    };
  }
  // 等待下一輪：可被 trigger 或 stop 提早叫醒
  function waitNext(w, ms, wakeable) {
    return new Promise(resolve => {
      let done = false;
      const fin = () => { if (done) return; done = true; clearTimeout(t); if (w.wake === fin) w.wake = null; w.sleepers.delete(fin); resolve(); };
      const t = setTimeout(fin, Math.max(0, ms));
      w.nextAt = Date.now() + ms;
      if (wakeable) w.wake = fin;
      w.sleepers.add(fin);
    });
  }
  async function loop(w, gen) {
    const alive = () => w.running && w.gen === gen && !PG.state.shutdown;
    const ctx = mkCtx(w, alive);
    await Promise.resolve();
    while (alive()) {
      w.busy = true; w.busyGen = gen; w.pending = false; w.nextAt = 0;
      PG.bus.emit('sched', { name: w.name, event: 'run' });
      let failed = false;
      try {
        await w.run(ctx);
        if (w.gen !== gen) break;
        w.runs++; w.lastRunAt = Date.now(); w.lastError = null; w.fails = 0;
      } catch (e) {
        if (w.gen !== gen) break;
        failed = true; w.fails++; w.lastError = errMsg(e); w.lastRunAt = Date.now();
        if (alive()) PG.log.warn('「' + w.label + '」出錯（第 ' + w.fails + ' 次）：' + w.lastError);
      } finally {
        if (w.busyGen === gen) w.busy = false;
        PG.bus.emit('sched', { name: w.name, event: 'done' });
      }
      if (!alive()) break;
      if (failed) {
        const backoff = Math.min(300000, 1000 * Math.pow(2, w.fails));
        await waitNext(w, backoff, false);
        continue;
      }
      if (w.intervalMs === 0) { // 長駐型：run 正常結束代表工作完成
        w.running = false; w.gen++;
        PG.bus.emit('sched', { name: w.name, event: 'stop' });
        break;
      }
      if (w.pending) continue;
      const jitter = w.intervalMs * (0.9 + Math.random() * 0.2);
      await waitNext(w, jitter, true);
    }
  }
  return S;
})();
