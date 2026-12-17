// ==UserScript==
// @name         PaGamO Helper v4
// @namespace    https://www.pagamo.org/
// @version      4.0.3
// @description  PaGamO 半自動助手 v4：多工作者並行（地圖掃描、情報、防守、建議、戰報、市集查價）；題目選項與送出永遠由使用者自己操作
// @match        https://www.pagamo.org/*
// @run-at       document-idle
// @grant        none
// @homepageURL  https://github.com/jerry90035/pagamo-helper
// @updateURL    https://raw.githubusercontent.com/jerry90035/pagamo-helper/main/pagamo-helper.user.js
// @downloadURL  https://raw.githubusercontent.com/jerry90035/pagamo-helper/main/pagamo-helper.user.js
// ==/UserScript==

(() => {
  'use strict';
  if (window.__pg4) { try { window.__pg4.shutdown(); } catch (e) {} }
  const PG = {};
// ===== 10-core.js =====
// 核心：設定、儲存、事件、紀錄、小工具、鎖、限速、工作者排程
// 這些都允許在 PG.boot() 之前呼叫（各模組載入時就會註冊）。

PG.version = '4.0.3';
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

// ===== 12-api.js =====
// 遊戲 API：全部經過 PG.limiter；不移動畫面。
// 另外安裝一次性的 XHR/fetch 監聽（window.__pg4Hooks），只看不改：
//   - 遊戲自己的請求被限速 → PG.limiter.pause
//   - /rooms/get_detailed_answer 的 JSON → PG.bus.emit('net:detail', json)

PG.api = (() => {
  const { pgError } = PG.util;
  // 我們自己的請求用「原始」fetch，不會經過監聽（所以不會被當成遊戲的請求）
  const rawFetch = (...a) => ((window.__pg4Hooks && window.__pg4Hooks.origFetch) || window.fetch).apply(window, a);
  const csrf = () => ((document.querySelector('meta[name=csrf-token]') || {}).content || '');
  const gcCheck = () => String((window.currentGc && window.currentGc.id) || '');
  const isLimited = (status, text) => status === 429 || status === 503 || /^\s*Retry later/i.test(String(text || '').slice(0, 40));

  async function checkedJson(r, source) {
    const body = await r.text();
    if (isLimited(r.status, body)) {
      const ra = parseInt((r.headers && r.headers.get('Retry-After')) || '', 10);
      throw pgError('server_pause', source + '｜HTTP ' + r.status + '｜伺服器要求稍後再試', { serverPause: true, retryAfterMs: Number.isFinite(ra) ? ra * 1000 : null });
    }
    if (!r.ok) throw pgError('http', source + '｜HTTP ' + r.status);
    try { return JSON.parse(body); } catch (_) { throw pgError('runtime', source + '｜非 JSON 回應：' + body.slice(0, 80)); }
  }

  const stats = { hexInfo: 0, mapRect: 0, graphql: 0, cacheHits: 0 };
  const hexCache = new Map(); // 'x,y' → { t, data }
  const hexInflight = new Map();
  const HEX_TTL = 60000;

  function hexInfo(x, y, opts) {
    const fresh = !!(opts && opts.fresh);
    const k = x + ',' + y, c = hexCache.get(k);
    if (!fresh && c && Date.now() - c.t < HEX_TTL) { stats.cacheHits++; return Promise.resolve(c.data); }
    if (!fresh && hexInflight.has(k)) return hexInflight.get(k);
    const p = PG.limiter.run('hexInfo', async () => {
      stats.hexInfo++;
      const r = await rawFetch('/api/v2/map/hexagon_info', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-CSRF-Token': csrf(), 'X-Requested-With': 'XMLHttpRequest' },
        body: new URLSearchParams({ x: String(x), y: String(y), gc_check: gcCheck() }).toString(),
      });
      const j = await checkedJson(r, 'hexagon_info');
      const data = (j && j.data) || {};
      hexCache.set(k, { t: Date.now(), data });
      if (hexCache.size > 3000) { const first = hexCache.keys().next().value; hexCache.delete(first); }
      return data;
    }).finally(() => { if (hexInflight.get(k) === p) hexInflight.delete(k); });
    hexInflight.set(k, p);
    return p;
  }

  // 欄位：x 每 +2，y 範圍整體 −1
  function rectColumns(cx, cy, radius) {
    const r = Math.max(0, Math.min(12, Math.round(radius)));
    const cols = [];
    for (let x = cx - r; x <= cx + r; x++) {
      const off = Math.ceil((x - cx) / 2) || 0;
      cols.push({ x, y1: cy - r - off, y2: cy + r - off });
    }
    return cols;
  }
  // 用遊戲自己的解碼器解 /map/hexagons 回應；必須同步執行完，結束一定還原 pushHexagon
  function decodeHexagons(data) {
    const parser = window.hexagonDataParser, mc = window.App && window.App.mapController;
    if (!parser || typeof parser.exec !== 'function' || !mc) throw pgError('runtime', '找不到遊戲的地圖解碼器');
    const out = []; const orig = mc.pushHexagon;
    try {
      mc.pushHexagon = (x, y, d) => { out.push({ x, y, d }); };
      parser.exec(data);
    } finally { mc.pushHexagon = orig; }
    return out;
  }
  function toTile(x, y, d, at) {
    d = d || [];
    const g = d[0] || 0, flags = Number(d[4]) || 0;
    return { x, y, g, wild: g === 0, self: (flags & 4) !== 0, terrain: d[3], cell: d[1], char: d[2], flags, mon: (flags & 2) !== 0, cons: (flags & 32) !== 0, at };
  }
  function mapRect(cx, cy, radius = 12) {
    cx = Math.round(cx); cy = Math.round(cy);
    return PG.limiter.run('map', async () => {
      stats.mapRect++;
      const form = new URLSearchParams();
      rectColumns(cx, cy, radius).forEach((c, i) => {
        form.append('col_array[' + i + '][x]', String(c.x));
        form.append('col_array[' + i + '][y1]', String(c.y1));
        form.append('col_array[' + i + '][y2]', String(c.y2));
      });
      const r = await rawFetch('/map/hexagons', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-CSRF-Token': csrf(), 'X-Requested-With': 'XMLHttpRequest' },
        body: form.toString(),
      });
      const j = await checkedJson(r, 'map/hexagons');
      if (j && j.status && j.status !== 'ok') throw pgError('http', 'map/hexagons｜狀態 ' + j.status);
      const at = Date.now(), m = new Map();
      for (const h of decodeHexagons((j && j.data) || [])) m.set(h.x + ',' + h.y, toTile(h.x, h.y, h.d, at));
      return m;
    });
  }

  function graphql(query, variables) {
    return PG.limiter.run('graphql', async () => {
      stats.graphql++;
      const r = await rawFetch('/graphql', {
        method: 'POST', credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
        body: JSON.stringify({ query, variables: variables || {} }),
      });
      const j = await checkedJson(r, 'graphql');
      if (j && j.errors && j.errors.length && !j.data) throw pgError('graphql', 'graphql｜' + (j.errors[0].message || '錯誤'));
      return (j && j.data) || null;
    });
  }

  function me() {
    const gc = window.currentGc || {};
    return { gcid: PG.map ? PG.map.myGcid() : null, nickname: gc.nickname || null, gcId: gc.id != null ? gc.id : null, tiles: typeof gc.hex_occu === 'number' ? gc.hex_occu : null };
  }

  // ---- XHR/fetch 監聽（只安裝一次；轉接函式可替換）----
  const urlOf = input => { try { return typeof input === 'string' ? input : input instanceof URL ? input.href : (input && input.url) || ''; } catch (e) { return ''; } };
  function installHooks() {
    window.__pg4OnXhr = onNet;
    if (window.__pg4Hooks) return false;
    const H = window.__pg4Hooks = { origFetch: window.fetch, origOpen: XMLHttpRequest.prototype.open, origSend: XMLHttpRequest.prototype.send, installedAt: Date.now() };
    const report = (u, st, txt) => { try { if (typeof window.__pg4OnXhr === 'function') window.__pg4OnXhr(u, st, txt); } catch (e) {} };
    XMLHttpRequest.prototype.open = function (m, u) { try { this.__pg4u = String(u); } catch (e) {} return H.origOpen.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () {
      try {
        this.addEventListener('load', () => {
          let txt = null;
          try { if (this.responseType === '' || this.responseType === 'text') txt = this.responseText; else if (this.responseType === 'json') txt = JSON.stringify(this.response); } catch (e) {}
          report(this.__pg4u || '', this.status, txt);
        });
      } catch (e) {}
      return H.origSend.apply(this, arguments);
    };
    window.fetch = function (input) {
      const p = H.origFetch.apply(window, arguments);
      p.then(r => {
        try {
          const u = urlOf(input) || r.url || '';
          const ct = (r.headers && r.headers.get('content-type')) || '';
          if (/get_detailed_answer/.test(u) || r.status === 429 || r.status === 503 || /text\/plain/i.test(ct)) {
            r.clone().text().then(t => report(u, r.status, t), () => report(u, r.status, null));
          } else report(u, r.status, null);
        } catch (e) {}
      }, () => {});
      return p;
    };
    return true;
  }
  function onNet(url, status, text) {
    url = String(url || '');
    if (/^https?:\/\/(localhost|127\.0\.0\.1)/i.test(url)) return;
    if (/^https?:\/\//i.test(url)) { try { if (new URL(url).host !== location.host) return; } catch (e) { return; } }
    if (/get_detailed_answer/.test(url) && status >= 200 && status < 300 && text) {
      let j = null; try { j = JSON.parse(text); } catch (e) {}
      if (j) PG.bus.emit('net:detail', j);
      return;
    }
    if (isLimited(status, text)) {
      PG.limiter.pause(null, '遊戲請求被限速｜' + url.split('?')[0].slice(-60) + '｜HTTP ' + status);
    }
  }
  function unhookAdapter() { if (window.__pg4OnXhr === onNet) window.__pg4OnXhr = null; }

  return { hexInfo, mapRect, graphql, me, installHooks, unhookAdapter, checkedJson, rectColumns, decodeHexagons, toTile, hexCache, stats, csrf, _onNet: onNet };
})();

// ===== 14-map.js =====
// 地圖模型：背景掃描累積的格子（不只畫面上的）。背景掃描不移動畫面、不點地圖。

PG.cfg.defaults({ 'map.scanIntervalMs': 180000, 'map.maxRects': 30, 'map.margin': 12 });

PG.map = (() => {
  const { NB, key } = PG.util;
  const tiles = new Map();
  let myG = null, lastScanAt = 0;
  const M = {
    tiles,
    get: (x, y) => tiles.get(key(x, y)),
    neighbors: (x, y) => NB.map(([dx, dy]) => tiles.get(key(x + dx, y + dy))),
    myGcid() {
      if (myG && [...tiles.values()].some(t => t.self && t.g === myG)) return myG;
      for (const t of tiles.values()) if (t.self && t.g) { myG = t.g; return myG; }
      return myG;
    },
    selfTiles: () => [...tiles.values()].filter(t => t.self),
    // 自己的格子中，有非自己鄰居的
    borderTiles: () => [...tiles.values()].filter(t => t.self && M.neighbors(t.x, t.y).some(n => n && !n.self)),
    // 和自己相鄰的敵格
    frontEnemies: () => [...tiles.values()].filter(t => !t.self && !t.wild && M.neighbors(t.x, t.y).some(n => n && n.self)),
    frontWild: () => [...tiles.values()].filter(t => !t.self && t.wild && M.neighbors(t.x, t.y).some(n => n && n.self)),
    // 合併一批格子（例如 mapRect 的結果）
    merge(m) { let n = 0; for (const [k, t] of m) { tiles.set(k, t); n++; } return n; },
    // 答題工作者拿下一格後即時更新
    applyLocal(x, y, patch) {
      const k = key(x, y), old = tiles.get(k) || { x, y, g: 0, wild: true, self: false, terrain: 1, cell: 0, char: 0, flags: 0, mon: false, cons: false };
      const t = Object.assign({}, old, patch || {}, { x, y, at: Date.now(), local: true });
      if (patch && 'self' in patch) {
        t.flags = patch.self ? (t.flags | 4) : (t.flags & ~4);
        if (patch.self && !('g' in patch) && M.myGcid()) t.g = M.myGcid();
      }
      if ('g' in (patch || {})) t.wild = t.g === 0;
      tiles.set(k, t); return t;
    },
    // 自己格子的範圍（座標 x 與 v = y + ceil(x/2)，在這個座標系 mapRect 是正方形）
    selfBox() {
      let b = null;
      for (const t of tiles.values()) {
        if (!t.self) continue; const v = t.y + Math.ceil(t.x / 2);
        if (!b) b = { x0: t.x, x1: t.x, v0: v, v1: v };
        else { b.x0 = Math.min(b.x0, t.x); b.x1 = Math.max(b.x1, t.x); b.v0 = Math.min(b.v0, v); b.v1 = Math.max(b.v1, v); }
      }
      return b;
    },
    // 用半徑 12 的方塊鋪滿範圍；回傳 [{cx, cy}]（cx 一律為偶數，這樣方塊在 x/v 座標上剛好是正方形）
    planRects(box, margin = 4) {
      const R = 12, STEP = 24, out = [];
      const x0 = box.x0 - margin, x1 = box.x1 + margin, v0 = box.v0 - margin, v1 = box.v1 + margin;
      for (let x = x0 + R; ; x += STEP) {
        const cx = x % 2 === 0 ? x : x - 1;
        for (let v = v0 + R; ; v += STEP) {
          out.push({ cx, cy: v - cx / 2 });
          if (v + R >= v1) break;
        }
        if (cx + R >= x1) break;
      }
      return out;
    },
    lastScanAt: () => lastScanAt,
    clear() { tiles.clear(); myG = null; lastScanAt = 0; },
  };

  // ---- 背景掃描工作者 ----
  // 領地不一定連在一起：起點範圍也納入「之前記住的自己格子」（情報模組存的 intel.ownTiles）
  const growBox = (b, x, y) => { const v = y + Math.ceil(x / 2); if (!b) return { x0: x, x1: x, v0: v, v1: v }; b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.v0 = Math.min(b.v0, v); b.v1 = Math.max(b.v1, v); return b; };
  function rememberedBox(b) {
    try {
      for (const o of [PG.store.get('intel.ownTiles', null), PG.store.legacy('pgHelperOwnTiles_v1')]) {
        for (const k of (o && o.coords) || []) { const [x, y] = String(k).split(',').map(Number); if (Number.isFinite(x) && Number.isFinite(y)) b = growBox(b, x, y); }
      }
    } catch (e) {}
    return b;
  }
  let cursor = 0; // 範圍太大一次掃不完時，下次從這裡接著掃
  async function scan(ctx) {
    const maxRects = PG.cfg.get('map.maxRects') || 30, margin = PG.cfg.get('map.margin');
    let box = rememberedBox(M.selfBox());
    if (!box) {
      const mc = window.App && window.App.mapController;
      const s = mc && typeof mc.findSelfHex === 'function' ? mc.findSelfHex() : null;
      if (!s) throw PG.util.pgError('runtime', '找不到自己的格子（地圖還沒載入？）');
      box = growBox(null, s[0], s[1]);
    }
    const done = new Set(); let req = 0, got = 0, round = 0;
    while (ctx.alive() && req < maxRects && round < 6) {
      round++;
      let plan = M.planRects(box, margin).filter(r => !done.has(r.cx + ',' + r.cy));
      if (!plan.length) break;
      if (round === 1 && plan.length > maxRects) { const c = cursor % plan.length; plan = plan.slice(c).concat(plan.slice(0, c)); cursor = c + maxRects; }
      for (const r of plan) {
        if (!ctx.alive() || req >= maxRects) break;
        done.add(r.cx + ',' + r.cy); req++;
        const m = await PG.api.mapRect(r.cx, r.cy, 12);
        got += M.merge(m);
        PG.ui && PG.ui.setBadge && PG.ui.setBadge('map', '地圖：掃描中 ' + req + ' 區');
      }
      const nb = M.selfBox(); if (!nb) break;
      if (nb.x0 === box.x0 && nb.x1 === box.x1 && nb.v0 === box.v0 && nb.v1 === box.v1) break;
      box = nb;
    }
    if (!ctx.alive()) return;
    lastScanAt = Date.now();
    if (req >= maxRects && M.planRects(M.selfBox() || box, margin).some(r => !done.has(r.cx + ',' + r.cy))) PG.log.warn('地圖太大，這次只掃了 ' + maxRects + ' 區');
    const mine = M.selfTiles().length, total = window.currentGc && Number(currentGc.hex_occu);
    PG.ui && PG.ui.setBadge && PG.ui.setBadge('map', '地圖：' + tiles.size + ' 格（自己 ' + mine + (total ? '／' + total : '') + '）' + PG.util.fmtTime(lastScanAt).slice(0, 5));
    PG.bus.emit('map:updated', { tiles, at: lastScanAt, requests: req, read: got });
  }
  PG.sched.register({ name: 'mapScan', label: '地圖掃描', intervalMs: PG.cfg.get('map.scanIntervalMs') || 180000, run: scan, enabledByDefault: true, needsAnswerLock: false });
  M.scan = scan;

  // 被動收集：遊戲自己載入地圖（你捲動畫面時）的每一格也記下來，不多發任何請求。
  // 只在遊戲的 pushHexagon 外面包一層轉接，原本的行為完全不變；轉接只裝一次，新版注入後改由新版處理。
  function onGameHex(x, y, d) { try { tiles.set(x + ',' + y, PG.api.toTile(x, y, d, Date.now())); } catch (e) {} }
  M.installTap = function () {
    window.__pg4OnHex = onGameHex;
    const mc = window.App && window.App.mapController;
    if (!mc || typeof mc.pushHexagon !== 'function' || mc.pushHexagon.__pg4Tap) return false;
    const orig = mc.pushHexagon;
    const tap = function (x, y, d) { try { if (typeof window.__pg4OnHex === 'function') window.__pg4OnHex(x, y, d); } catch (e) {} return orig.apply(this, arguments); };
    tap.__pg4Tap = true; tap.__pg4Orig = orig; mc.pushHexagon = tap;
    return true;
  };
  PG.onShutdown(() => { if (window.__pg4OnHex === onGameHex) window.__pg4OnHex = null; });
  return M;
})();

// ===== 16-ui.js =====
// 控制面板：可拖曳（位置記住）、分頁、狀態列、徽章、資訊列；題目視窗開著時縮成頂端小條。
// 一律用 createElement + textContent（頁面啟用 Trusted Types）。

PG.cfg.defaults({ 'ui.tab': 'main', 'ui.collapsed': false });

PG.ui = (() => {
  const { el, $$, visible } = PG.util;
  const ORDER = ['main', 'answer', 'energy', 'intel', 'defense', 'advice', 'report', 'review', 'market', 'vision', 'workers', 'log'];
  const tabs = new Map();      // id → { id, label, render }
  const sections = new Map();  // 主控頁的區塊：id → { id, render, order }
  const badges = new Map();
  const infos = new Map();
  const offs = [];
  const timers = [];
  const U = {
    el: null, compact: null, built: false, dirty: new Set(),
    tabs, badges, infos, sections,
    addTab(id, label, render) {
      const old = tabs.get(id);
      tabs.set(id, { id, label: label || (old && old.label) || id, render });
      if (U.built) { buildTabBar(); if (U.active() === id) U.refresh(id); }
    },
    removeTab(id) { tabs.delete(id); if (U.built) { buildTabBar(); if (U.active() === id) U.show('main'); } },
    // 主控頁加一個區塊（給其他模組放按鈕或設定）
    addSection(id, render, order = 50) { sections.set(id, { id, render, order }); if (U.built && U.active() === 'main') U.refresh('main'); },
    active: () => (tabs.has(PG.cfg.get('ui.tab')) ? PG.cfg.get('ui.tab') : 'main'),
    show(id) {
      if (!tabs.has(id)) return;
      PG.cfg.set('ui.tab', id);
      if (U.built) { buildTabBar(); renderActive(); }
    },
    refresh(id) {
      if (!U.built) return;
      const act = U.active();
      if (id && id !== act) { U.dirty.add(id); return; }
      renderActive();
    },
    setBadge(name, text) {
      if (text == null || text === '') badges.delete(name); else badges.set(name, String(text));
      if (U.built) drawBadges();
    },
    info(key, text) {
      if (text == null || text === '') infos.delete(key); else infos.set(key, String(text));
      if (U.built) drawInfo();
    },
    isCompact: () => !!U.compact,
    build,
    destroy,
  };

  // ---- 樣式 ----
  const CSS = [
    '#pg4-panel{position:fixed;z-index:2147483647;background:rgba(18,22,30,.96);color:#f0f0f0;font:13px/1.45 "Noto Sans TC","Microsoft JhengHei",sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.5);border:1px solid #444;box-sizing:border-box}',
    '#pg4-panel *{box-sizing:border-box}',
    '#pg4-panel.pg4-full{width:340px;padding:8px;border-radius:10px}',
    '#pg4-panel.pg4-compact{top:3px!important;left:50%!important;transform:translateX(-50%);max-width:50vw;width:auto;padding:2px 12px;border-radius:14px;pointer-events:none;opacity:.92}',
    '#pg4-panel.pg4-compact .pg4-hide-compact{display:none!important}',
    '#pg4-panel.pg4-compact #pg4-status{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin:0}',
    '#pg4-panel.pg4-collapsed .pg4-hide-collapsed{display:none!important}',
    '#pg4-panel button{padding:3px 10px;border-radius:6px;border:0;cursor:pointer;color:#000;background:#ffd54f;font-weight:bold;font-size:12px;margin:2px 2px 2px 0}',
    '#pg4-panel button:hover{background:#ffe082}',
    '#pg4-panel button:disabled{background:#777;color:#222;cursor:default}',
    '#pg4-panel select,#pg4-panel input[type=number],#pg4-panel input[type=text]{color:#000;background:#fff;border:1px solid #888;border-radius:4px;font-size:12px;padding:1px 3px}',
    '#pg4-panel input[type=checkbox]{accent-color:#ffd54f;vertical-align:middle}',
    '#pg4-panel label{cursor:pointer}',
    '#pg4-head{display:flex;justify-content:space-between;align-items:center;cursor:move;user-select:none;margin-bottom:4px}',
    '#pg4-head b{color:#ffd54f}',
    '#pg4-status{color:#ffd54f;font-weight:bold;margin-bottom:4px;word-break:break-all}',
    '#pg4-tabs{display:flex;flex-wrap:wrap;gap:2px;margin-bottom:6px;border-bottom:1px solid #555;padding-bottom:4px}',
    '#pg4-tabs button{background:#333;color:#fff;font-weight:normal;padding:2px 7px}',
    '#pg4-tabs button.pg4-on{background:#ffd54f;color:#000;font-weight:bold}',
    '#pg4-content{max-height:52vh;overflow:auto}',
    '#pg4-info{color:#ccc;margin-top:4px;font-size:12px}',
    '#pg4-badges{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}',
    '#pg4-badges span{background:#2b3445;color:#fff;border:1px solid #556;border-radius:10px;padding:0 7px;font-size:11px}',
    '.pg4-row{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:3px 0}',
    '.pg4-muted{color:#aaa;font-size:11px}',
    '.pg4-err{color:#ff8a80;font-size:11px;word-break:break-all}',
    '.pg4-wk{border-bottom:1px solid #333;padding:4px 0}',
    '#pg4-log{font-size:12px;white-space:pre-wrap;color:#ddd}',
    '#pg4-log .pg4-l-warn{color:#ffcc80}#pg4-log .pg4-l-error{color:#ff8a80}',
  ].join('\n');

  // ---- 內建分頁 ----
  function renderMain(c) {
    const ans = PG.sched.get('answer');
    if (ans) {
      const st = PG.sched.status().find(s => s.name === 'answer') || {};
      c.appendChild(el('div', { class: 'pg4-row' }, [
        el('button', { id: 'pg4-answer-go', text: st.running ? '停止答題' : '開始答題', onclick: () => { const A = PG.answer; if (PG.sched.get('answer').running) { if (A && typeof A.stop === 'function') A.stop({ manual: true }); else PG.sched.stop('answer', '使用者按停止'); } else { if (A && typeof A.start === 'function') A.start(); else PG.sched.start('answer'); } U.refresh('main'); } }),
      ]));
    }
    const list = [...sections.values()].sort((a, b) => a.order - b.order);
    for (const s of list) {
      const box = el('div', { class: 'pg4-sec', 'data-sec': s.id });
      try { s.render(box); } catch (e) { box.appendChild(el('div', { class: 'pg4-err', text: '區塊「' + s.id + '」顯示失敗：' + e.message })); }
      c.appendChild(box);
    }
    if (!ans && !list.length) c.appendChild(el('div', { class: 'pg4-muted', text: '答題模組尚未載入' }));
  }
  function workerLine(s) {
    if (!s.running) return s.busy ? '手動執行中…' : '已關閉';
    if (s.busy) return '執行中…';
    if (s.fails) return '出錯，' + Math.max(0, Math.round((s.nextAt - Date.now()) / 1000)) + ' 秒後重試';
    return s.nextAt ? '等待中，' + Math.max(0, Math.round((s.nextAt - Date.now()) / 1000)) + ' 秒後執行' : '執行中';
  }
  function renderWorkers(c) {
    const pz = PG.limiter.paused();
    c.appendChild(el('div', { class: 'pg4-row' }, [
      el('button', { text: '全部啟動', onclick: () => { for (const s of PG.sched.status()) if (!s.needsAnswerLock) PG.sched.setEnabled(s.name, true); U.refresh('workers'); } }),
      el('button', { text: '全部停止', onclick: () => { PG.sched.stopAll('使用者按全部停止'); U.refresh('workers'); } }),
      pz ? el('button', { text: '解除限速暫停', onclick: () => { PG.limiter.resume(); U.refresh('workers'); } }) : null,
    ]));
    c.appendChild(el('div', { class: pz ? 'pg4-err' : 'pg4-muted', id: 'pg4-limiter',
      text: (pz ? '伺服器限速暫停中，剩 ' + Math.ceil(pz / 1000) + ' 秒｜' : '請求佇列：') + PG.limiter.stats().map(b => b.name + ' ' + b.queued + '/' + b.done).join('、') }));
    for (const s of PG.sched.status()) {
      const cb = el('input', { type: 'checkbox', 'data-worker': s.name, checked: s.needsAnswerLock ? s.running : s.enabled });
      cb.addEventListener('change', () => {
        if (s.needsAnswerLock) { if (cb.checked) PG.sched.start(s.name); else PG.sched.stop(s.name, '使用者關閉'); }
        else PG.sched.setEnabled(s.name, cb.checked);
        U.refresh('workers');
      });
      c.appendChild(el('div', { class: 'pg4-wk', 'data-worker-row': s.name }, [
        el('div', { class: 'pg4-row' }, [
          el('label', {}, [cb, ' ' + s.label]),
          el('span', { class: 'pg4-muted', text: workerLine(s) }),
          el('button', { text: '立即執行', 'data-run': s.name, onclick: () => { if (s.running) PG.sched.trigger(s.name); else PG.sched.runOnce(s.name); setTimeout(() => U.refresh('workers'), 50); } }),
        ]),
        el('div', { class: 'pg4-muted', text: '已執行 ' + s.runs + ' 次｜上次 ' + PG.util.ago(s.lastRunAt) + (s.intervalMs ? '｜間隔 ' + Math.round(s.intervalMs / 60000 * 10) / 10 + ' 分' : '｜長駐') }),
        s.lastError ? el('div', { class: 'pg4-err', text: '錯誤：' + s.lastError }) : null,
      ]));
    }
  }
  function renderLog(c) {
    const box = el('div', { id: 'pg4-log' });
    for (const e of PG.log.entries) box.appendChild(el('div', { class: 'pg4-l-' + e.level, text: PG.log.format(e) }));
    c.appendChild(el('div', { class: 'pg4-row' }, [
      el('button', { text: '清除紀錄', onclick: () => { PG.log.entries.length = 0; U.refresh('log'); } }),
    ]));
    c.appendChild(box);
  }
  tabs.set('main', { id: 'main', label: '主控', render: renderMain });
  tabs.set('workers', { id: 'workers', label: '工作者', render: renderWorkers });
  tabs.set('log', { id: 'log', label: '紀錄', render: renderLog });

  // ---- 建立與更新 ----
  const sortedTabs = () => [...tabs.values()].sort((a, b) => {
    const ia = ORDER.indexOf(a.id), ib = ORDER.indexOf(b.id);
    return (ia < 0 ? ORDER.length - 1.5 : ia) - (ib < 0 ? ORDER.length - 1.5 : ib);
  });
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function buildTabBar() {
    const bar = U.el && U.el.querySelector('#pg4-tabs'); if (!bar) return;
    clear(bar); const act = U.active();
    for (const t of sortedTabs()) bar.appendChild(el('button', { 'data-tab': t.id, class: t.id === act ? 'pg4-on' : null, text: t.label, onclick: () => U.show(t.id) }));
  }
  function renderActive() {
    const c = U.el && U.el.querySelector('#pg4-content'); if (!c) return;
    const id = U.active(), t = tabs.get(id); U.dirty.delete(id);
    const top = c.scrollTop; clear(c);
    c.dataset.tab = id;
    try { if (id === 'main' && t.render !== renderMain) { t.render(c); renderMainExtras(c); } else t.render(c); }
    catch (e) { c.appendChild(el('div', { class: 'pg4-err', text: '分頁「' + t.label + '」顯示失敗：' + e.message })); }
    c.scrollTop = top;
    const foot = U.el.querySelector('#pg4-foot'); if (foot) foot.style.display = id === 'main' ? '' : 'none';
  }
  // 其他模組自己接管主控頁時，仍附上其他區塊
  function renderMainExtras(c) {
    for (const s of [...sections.values()].sort((a, b) => a.order - b.order)) {
      const box = el('div', { class: 'pg4-sec', 'data-sec': s.id });
      try { s.render(box); } catch (e) { box.appendChild(el('div', { class: 'pg4-err', text: e.message })); }
      c.appendChild(box);
    }
  }
  function drawBadges() {
    const b = U.el && U.el.querySelector('#pg4-badges'); if (!b) return; clear(b);
    for (const [k, v] of badges) b.appendChild(el('span', { 'data-badge': k, text: v }));
  }
  function drawInfo() {
    const b = U.el && U.el.querySelector('#pg4-info'); if (!b) return;
    b.textContent = [...infos.values()].join('｜');
  }
  function drawStatus() { const s = U.el && U.el.querySelector('#pg4-status'); if (s) s.textContent = PG.state.status || ''; }
  const posKey = 'ui.pos';
  function applyMode() {
    const d = U.el; if (!d) return;
    d.classList.toggle('pg4-compact', !!U.compact);
    d.classList.toggle('pg4-full', !U.compact);
    d.classList.toggle('pg4-collapsed', !!PG.cfg.get('ui.collapsed'));
    if (U.compact) { d.style.left = ''; d.style.top = ''; }
    else {
      const p = PG.store.get(posKey, { left: 170, top: 50 }) || {};
      const left = Math.max(0, Math.min((innerWidth || 800) - 80, Number(p.left) || 0));
      const top = Math.max(0, Math.min((innerHeight || 600) - 40, Number(p.top) || 0));
      d.style.left = left + 'px'; d.style.top = top + 'px'; d.style.transform = '';
    }
  }
  function setCompact(on) {
    if (U.compact === on) return; U.compact = on; applyMode();
    PG.bus.emit('ui:compact', { on });
  }
  const questionOpen = () => $$(PG.SEL.questionModal).some(m => m !== U.el && visible(m));

  function build() {
    if (U.built) return U.el;
    const old = document.getElementById('pg4-panel'); if (old) old.remove();
    const oldStyle = document.getElementById('pg4-style'); if (oldStyle) oldStyle.remove();
    const style = el('style', { id: 'pg4-style', text: CSS });
    (document.head || document.documentElement).appendChild(style);
    const collapseBtn = el('button', { id: 'pg4-collapse', title: '收合／展開', text: PG.cfg.get('ui.collapsed') ? '＋' : '－' });
    const d = el('div', { id: 'pg4-panel', class: 'pg4-full' }, [
      el('div', { id: 'pg4-head', class: 'pg4-hide-compact' }, [
        el('b', { text: 'PaGamO 半自動助手 v' + PG.version }),
        el('span', {}, [el('span', { class: 'pg4-muted', text: '拖曳移動 ' }), collapseBtn]),
      ]),
      el('div', { id: 'pg4-status' }),
      el('div', { id: 'pg4-tabs', class: 'pg4-hide-compact pg4-hide-collapsed' }),
      el('div', { id: 'pg4-content', class: 'pg4-hide-compact pg4-hide-collapsed' }),
      el('div', { id: 'pg4-foot', class: 'pg4-hide-compact pg4-hide-collapsed' }, [el('div', { id: 'pg4-info' }), el('div', { id: 'pg4-badges' })]),
    ]);
    document.body.appendChild(d); U.el = d; U.built = true;
    collapseBtn.addEventListener('click', ev => {
      ev.stopPropagation(); const v = !PG.cfg.get('ui.collapsed'); PG.cfg.set('ui.collapsed', v);
      collapseBtn.textContent = v ? '＋' : '－'; applyMode();
    });
    // 拖曳
    const head = d.querySelector('#pg4-head');
    head.addEventListener('mousedown', ev => {
      if (U.compact || ev.button !== 0 || ev.target.closest('button')) return;
      const r = d.getBoundingClientRect(), dx = ev.clientX - r.left, dy = ev.clientY - r.top;
      const move = e => {
        d.style.left = Math.max(0, Math.min(innerWidth - 60, e.clientX - dx)) + 'px';
        d.style.top = Math.max(0, Math.min(innerHeight - 30, e.clientY - dy)) + 'px';
      };
      const up = () => {
        removeEventListener('mousemove', move, true); removeEventListener('mouseup', up, true);
        PG.store.set(posKey, { left: parseInt(d.style.left, 10) || 0, top: parseInt(d.style.top, 10) || 0 });
      };
      addEventListener('mousemove', move, true); addEventListener('mouseup', up, true); ev.preventDefault();
    });
    U.compact = null; setCompact(questionOpen());
    buildTabBar(); renderActive(); drawBadges(); drawInfo(); drawStatus();
    // 事件
    let logPending = false;
    offs.push(PG.bus.on('status', drawStatus));
    offs.push(PG.bus.on('log', () => {
      if (U.active() !== 'log' || logPending) return; logPending = true;
      setTimeout(() => { logPending = false; if (U.built && U.active() === 'log') renderActive(); }, 250);
    }));
    let wkPending = false, mainDirty = false;
    offs.push(PG.bus.on('sched', ev => {
      if (ev && (ev.name === 'answer' || ev.event === 'stopAll')) mainDirty = true;
      if (wkPending) return; wkPending = true;
      setTimeout(() => {
        wkPending = false; if (!U.built || editing()) return;
        const a = U.active();
        if (a === 'workers' || (a === 'main' && mainDirty)) { mainDirty = false; renderActive(); }
      }, 150);
    }));
    timers.push(PG.util.every(300, () => setCompact(questionOpen())));
    timers.push(PG.util.every(5000, () => { if (U.active() === 'workers' && !editing() && !U.compact) renderActive(); }));
    return d;
  }
  // 使用者正在輸入或下拉選單時不要重畫
  function editing() {
    const a = document.activeElement;
    return !!(a && U.el && U.el.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && a.type !== 'checkbox');
  }
  function destroy() {
    while (offs.length) { try { offs.pop()(); } catch (e) {} }
    while (timers.length) { try { timers.pop()(); } catch (e) {} }
    if (U.el) U.el.remove();
    const st = document.getElementById('pg4-style'); if (st) st.remove();
    U.el = null; U.built = false; U.compact = null;
  }
  return U;
})();

// ===== 20-analysis.js =====
// PG.analysis：純函式（不碰 window／document／PG.api），可在 Node 單元測試。
// tiles：Map<'x,y', Tile>，Tile = { x, y, g, wild, self, terrain, mon, ... }
PG.analysis = (() => {
  const NB = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]];
  const key = (x, y) => x + ',' + y;
  const isEnemy = t => !!t && !t.self && !t.wild && !!t.g;

  const DEFAULT_W = { selfW: 10, enemyW: 4, wildW: 1, hpPer: 50, monsterW: 3 };

  // 一格周圍六格：自己的、別人的、野地各幾格（沒讀到的格子不算）
  function neighborCounts(tiles, h) {
    let self = 0, enemy = 0, wild = 0;
    for (const [dx, dy] of NB) {
      const n = tiles.get(key(h.x + dx, h.y + dy)); if (!n) continue;
      if (n.self) self++; else if (n.wild) wild++; else enemy++;
    }
    return { self, enemy, wild };
  }
  function shapeScore(c, w) { const k = Object.assign({}, DEFAULT_W, w); return c.self * k.selfW - c.enemy * k.enemyW - c.wild * k.wildW; }
  function fullScore(c, d, w) {
    const k = Object.assign({}, DEFAULT_W, w); d = d || {};
    return shapeScore(c, k) - (d.current_hp || 0) / k.hpPer - ((d.monster_list || []).length) * k.monsterW;
  }
  // 依緊密度排序候選格；回傳 { list:[{h,c,s}], spike }，spike=true 表示只剩尖角格
  function rankByShape(tiles, cand, opts) {
    const o = Object.assign({ minSelfNeighbors: 2, allowSpike: true }, opts);
    const scored = cand.map(h => { const c = neighborCounts(tiles, h); return { h, c, s: shapeScore(c, o.weights) }; })
      .sort((a, b) => b.s - a.s);
    const good = scored.filter(v => v.c.self >= o.minSelfNeighbors);
    if (good.length) return { list: good, spike: false };
    return { list: o.allowSpike ? scored : [], spike: true };
  }

  // 敵方孤島：周圍至少 minSelf 格是自己的敵格，依 gcid 分組
  function findIslands(tiles, opts) {
    const minSelf = (opts && opts.minSelf) || 5;
    const groups = new Map();
    for (const t of tiles.values()) {
      if (!isEnemy(t)) continue;
      const c = neighborCounts(tiles, t);
      if (c.self < minSelf) continue;
      if (!groups.has(t.g)) groups.set(t.g, []);
      groups.get(t.g).push({ x: t.x, y: t.y, self: c.self });
    }
    const out = [];
    for (const [gcid, list] of groups) {
      list.sort((a, b) => (b.self - a.self) || (a.x - b.x) || (a.y - b.y));
      out.push({ gcid, tiles: list });
    }
    return out.sort((a, b) => (b.tiles[0].self - a.tiles[0].self) || (b.tiles.length - a.tiles.length));
  }

  // 自己的邊界格威脅分數：敵鄰 1 分、危險鄰居 3 分、血量越低越高
  function toSet(v) { if (!v) return new Set(); if (v instanceof Set) return v; if (Array.isArray(v)) return new Set(v); return new Set(Object.keys(v)); }
  function frontThreat(tiles, threatGcids, hpByKey) {
    const threat = toSet(threatGcids), hpm = hpByKey || {};
    const getHp = k => (hpm instanceof Map ? hpm.get(k) : hpm[k]);
    const out = [];
    for (const t of tiles.values()) {
      if (!t.self) continue;
      let enemy = 0, danger = 0, wild = 0; const foes = new Set();
      for (const [dx, dy] of NB) {
        const n = tiles.get(key(t.x + dx, t.y + dy)); if (!n || n.self) continue;
        if (n.wild) { wild++; continue; }
        enemy++; foes.add(n.g); if (threat.has(n.g)) danger++;
      }
      if (!enemy && !wild) continue;
      const k = key(t.x, t.y), hp = getHp(k);
      const hpTerm = (typeof hp === 'number') ? (1 - Math.min(hp, 600) / 600) * 3 : 0;
      const score = (enemy - danger) + danger * 3 + hpTerm;
      out.push({ x: t.x, y: t.y, key: k, enemy, danger, wild, hp: typeof hp === 'number' ? hp : null, foes: [...foes], score: +score.toFixed(3) });
    }
    return out.sort((a, b) => (b.score - a.score) || (b.enemy - a.enemy) || (a.x - b.x) || (a.y - b.y));
  }

  // 每位相鄰敵人：地圖上的格數、和自己相鄰的前線格、抽樣格、中心
  function neighborsSummary(tiles) {
    const nb = new Map();
    for (const t of tiles.values()) {
      if (!t.self) continue;
      for (const [dx, dy] of NB) {
        const n = tiles.get(key(t.x + dx, t.y + dy));
        if (!isEnemy(n)) continue;
        if (!nb.has(n.g)) nb.set(n.g, { gcid: n.g, tiles: 0, border: new Set(), sample: [n.x, n.y], center: null, sx: 0, sy: 0 });
        nb.get(n.g).border.add(key(n.x, n.y));
      }
    }
    for (const t of tiles.values()) {
      if (!isEnemy(t) || !nb.has(t.g)) continue;
      const v = nb.get(t.g); v.tiles++; v.sx += t.x; v.sy += t.y;
    }
    const out = [];
    for (const v of nb.values()) {
      v.center = v.tiles ? [Math.round(v.sx / v.tiles), Math.round(v.sy / v.tiles)] : v.sample;
      // 抽樣格選前線中周圍自己格最多的（最可能被打，也最具代表性）
      let best = null, bs = -1;
      for (const k of v.border) { const [x, y] = k.split(',').map(Number); const c = neighborCounts(tiles, { x, y }); if (c.self > bs) { bs = c.self; best = [x, y]; } }
      if (best) v.sample = best;
      delete v.sx; delete v.sy;
      out.push(v);
    }
    return out.sort((a, b) => (b.border.size - a.border.size) || (a.gcid < b.gcid ? -1 : 1));
  }

  // 自己上次的格子現在屬於誰 → 誰打過你。prevOwn：可迭代的 'x,y'
  function lostTiles(prevOwn, tiles) {
    const hits = {}; let lost = 0;
    for (const k of prevOwn || []) {
      const t = tiles.get(k); if (!t || t.self) continue;
      lost++; if (isEnemy(t)) hits[t.g] = (hits[t.g] || 0) + 1;
    }
    return { hits, lost };
  }

  const ACT_DEF = { activeWindowMs: 24 * 3600e3, activeGrowTiles: 2, dangerRatio: 0.3, snapEveryMs: 20 * 60e3, maxSnaps: 90, keepMs: 14 * 864e5, maxEvents: 300 };
  // history：某位鄰居的歷史（會被就地更新）{ snaps:[{t,tiles}], hits:[{t,n}], events:[{t,type,n}] }
  // snapshot：{ tiles, hitsNow, mine }
  function activityUpdate(history, snapshot, now, cfg) {
    const c = Object.assign({}, ACT_DEF, cfg), H = history;
    H.snaps = H.snaps || []; H.hits = H.hits || []; H.events = H.events || [];
    const last = H.snaps[H.snaps.length - 1];
    if (last && snapshot.tiles > last.tiles) H.events.push({ t: now, type: 'grow', n: snapshot.tiles - last.tiles });
    if (snapshot.hitsNow) { H.hits.push({ t: now, n: snapshot.hitsNow }); H.events.push({ t: now, type: 'hit', n: snapshot.hitsNow }); }
    if (!last || now - last.t >= c.snapEveryMs) H.snaps.push({ t: now, tiles: snapshot.tiles });
    else last.tiles = snapshot.tiles, last.t2 = now;
    H.snaps = H.snaps.filter(s => now - s.t < Math.max(c.activeWindowMs * 2, 864e5)).slice(-c.maxSnaps);
    H.hits = H.hits.filter(x => now - x.t < 7 * 864e5);
    H.events = H.events.filter(e => now - e.t < c.keepMs).slice(-c.maxEvents);
    const base = H.snaps.find(s => now - s.t < c.activeWindowMs);
    const grew = base ? snapshot.tiles - base.tiles : 0;
    const hits = H.hits.filter(x => now - x.t < c.activeWindowMs).reduce((a, x) => a + x.n, 0);
    const active = hits > 0 || grew >= c.activeGrowTiles;
    const dangerous = active && snapshot.mine > 0 && snapshot.tiles >= c.dangerRatio * snapshot.mine;
    return { grew, hits, active, dangerous };
  }

  // 台北時間（UTC+8，無日光節約）的小時
  const taipeiHour = t => Math.floor(((t / 3600e3) + 8) % 24 + 24) % 24;
  function hourHistogram(events) {
    const h = new Array(24).fill(0);
    for (const e of events || []) h[taipeiHour(e.t)] += (e.n || 1);
    return h;
  }
  // 安靜時段：資料夠多（事件 ≥ minEvents）時，回傳相鄰三小時合計最少的幾個小時（依時間排序）
  function bestHours(hist, opts) {
    const o = Object.assign({ n: 4, minEvents: 5 }, opts);
    const total = (hist || []).reduce((a, b) => a + b, 0);
    if (total < o.minEvents) return [];
    const sm = hist.map((v, i) => v * 2 + hist[(i + 23) % 24] + hist[(i + 1) % 24]);
    return sm.map((v, i) => ({ i, v })).sort((a, b) => (a.v - b.v) || (a.i - b.i)).slice(0, o.n).map(x => x.i).sort((a, b) => a - b);
  }
  // [1,2,3,7] → '1–3 時、7 時'
  function hoursLabel(hours) {
    if (!hours || !hours.length) return '';
    const parts = []; let s = hours[0], p = hours[0];
    for (const h of hours.slice(1).concat([null])) {
      if (h === p + 1) { p = h; continue; }
      parts.push(s === p ? s + ' 時' : s + '–' + p + ' 時'); s = p = h;
    }
    return parts.join('、');
  }

  // 每格題數：實測（拿下 ≥ minSamples 格）或估計
  function estQ(cost, front, minSamples) {
    const ms = minSamples || 3;
    if (cost && cost.tiles >= ms) return { q: cost.q / cost.tiles, src: '實測' };
    const f = front || {};
    return { q: 1 + (f.hp || 0) / 100 + (f.mon || 0), src: '估計' };
  }
  function wipeCost(q, tiles) { return Math.round((q || 0) * (tiles || 0)); }
  function rankNeighbors(list) {
    return list.slice().sort((a, b) => ((a.dangerous ? 1 : 0) - (b.dangerous ? 1 : 0)) || (a.wipeQ - b.wipeQ) || (a.tiles - b.tiles));
  }
  function summarizeFront(ds) {
    ds = (ds || []).filter(Boolean); const n = ds.length || 1, avg = f => ds.reduce((a, d) => a + f(d), 0) / n;
    return { hp: Math.round(avg(d => d.current_hp || 0)), hpPct: Math.round(avg(d => d.max_hp ? (d.current_hp || 0) / d.max_hp : 0) * 100),
      lv: +avg(d => d.level || 0).toFixed(1), mon: +avg(d => (d.monster_list || []).length).toFixed(1),
      shield: ds.filter(d => d.protection_expire_time).length, maxHp: ds.reduce((a, d) => Math.max(a, d.current_hp || 0), 0) };
  }

  // ---- 道具與雪人建議（只建議，不購買不使用）----
  const ITEMS = {
    shield: { name: '防護罩', price: 1150, re: /防護罩|shield/i },
    floodwood: { name: '漂流木', price: 1250, re: /漂流木|floodwood/i },
    waterBalloon: { name: '水球', price: 4400, re: /水球|water.?balloon|balloon/i },
    fertilizer: { name: '營養劑', price: 1200, re: /^(?!.*終極).*營養劑|fertilizer1\b/i },
    superFertilizer: { name: '終極營養劑', price: 5400, re: /終極營養劑|fertilizer3\b/i },
    snowman: { name: '雪人', price: null, re: /雪人|snowman/i },
  };
  // props：BackpackPropsQuery 的 props 陣列 → 擁有哪些道具 { shield:true, ... }
  function ownedItems(props) {
    const own = {};
    for (const p of props || []) {
      const pr = (p && p.prop) || p || {};
      const s = [pr.name, pr.__typename, pr.kind, pr.upgradedTerrain && pr.upgradedTerrain.kind].filter(Boolean).join(' ');
      for (const id in ITEMS) if (ITEMS[id].re.test(s)) own[id] = true;
    }
    return own;
  }
  // input：{ threat:[frontThreat 結果，含 hostile 標記], target:{name, hp, x, y}|null, owned, energy, seaKeys:Set|null }
  function itemAdvice(input) {
    const o = Object.assign({ threat: [], target: null, owned: {}, energy: null, seaKeys: null, maxShield: 2 }, input);
    const out = [], own = id => !!o.owned[id];
    const hostile = o.threat.filter(t => t.danger > 0).sort((a, b) => b.score - a.score);
    for (const t of hostile.slice(0, o.maxShield)) {
      out.push({ item: 'shield', name: ITEMS.shield.name, x: t.x, y: t.y, owned: own('shield'), price: ITEMS.shield.price, prio: 50 + t.score,
        reason: '旁邊有 ' + t.danger + ' 格是打過你或不要惹的鄰居' + (t.hp != null ? '，血量 ' + t.hp : '') + '；防護罩可擋一次道具攻擊' });
    }
    if (o.target && o.target.hp > 200) {
      out.push({ item: 'waterBalloon', name: ITEMS.waterBalloon.name, x: o.target.x, y: o.target.y, owned: own('waterBalloon'), price: ITEMS.waterBalloon.price, prio: 30,
        reason: '目標「' + (o.target.name || '?') + '」這格血量 ' + o.target.hp + '（> 200），水球可打掉 100 血；很貴，背包有才考慮' });
    }
    // 營養劑 vs 訓練：訓練 10 體力 +60 血，營養劑 $1200 只 +50 → 有體力就訓練
    const weak = o.threat.filter(t => t.hp != null && t.hp < 100 && t.enemy > 0 && t.trainable !== false).sort((a, b) => a.hp - b.hp)[0];
    if (weak) {
      const noEnergy = o.energy != null && o.energy < 10;
      if (noEnergy && (own('fertilizer') || own('superFertilizer'))) {
        const id = own('fertilizer') ? 'fertilizer' : 'superFertilizer';
        out.push({ item: id, name: ITEMS[id].name, x: weak.x, y: weak.y, owned: true, price: ITEMS[id].price, prio: 40,
          reason: '體力不足 10 點無法訓練，這格血量只剩 ' + weak.hp + '；背包已有' + ITEMS[id].name + '可先補' });
      } else {
        out.push({ item: 'train', name: '訓練', x: weak.x, y: weak.y, owned: true, price: 0, prio: 35,
          reason: '這格血量只剩 ' + weak.hp + '：訓練 10 體力 +60 血，比營養劑（$1200 +50 血）划算，先用訓練' });
      }
    }
    if (o.seaKeys && o.seaKeys.size) {
      const coast = o.threat.filter(t => t.seaN > 0).slice(0, 1);
      for (const t of coast) out.push({ item: 'floodwood', name: ITEMS.floodwood.name, x: t.x, y: t.y, owned: own('floodwood'), price: ITEMS.floodwood.price, prio: 10, reason: '靠海的前線格，漂流木可提高相鄰海域血量' });
    }
    return out.sort((a, b) => (b.owned - a.owned) || (b.prio - a.prio));
  }
  // levels：{ 'x,y': level }。前線且面對威脅、等級 ≥ 5 的格子最適合蓋雪人
  function snowmanAdvice(threat, levels, owned, opts) {
    const o = Object.assign({ minLevel: 5, max: 3 }, opts), lv = levels || {};
    const getLv = k => (lv instanceof Map ? lv.get(k) : lv[k]);
    return (threat || []).filter(t => (getLv(t.key) || 0) >= o.minLevel)
      .sort((a, b) => (b.danger - a.danger) || (b.score - a.score))
      .slice(0, o.max)
      .map(t => ({ item: 'snowman', name: '雪人地形', x: t.x, y: t.y, owned: !!(owned && owned.snowman), level: getLv(t.key),
        reason: '等級 ' + getLv(t.key) + '，' + (t.danger ? '面對 ' + t.danger + ' 格危險鄰居' : '在前線') + '；雪人每天 24 金幣（雪地只有 2）且可放怪獸守地' }));
  }

  return { NB, key, neighborCounts, shapeScore, fullScore, rankByShape, findIslands, frontThreat, neighborsSummary, lostTiles,
    activityUpdate, taipeiHour, hourHistogram, bestHours, hoursLabel, estQ, wipeCost, rankNeighbors, summarizeFront,
    ITEMS, ownedItems, itemAdvice, snowmanAdvice };
})();

// ===== 30-answer.js =====
// ============ PG.answer：答題工作者（題庫、錯題本、對錯判斷、開題、拿下判斷） ============
// 分工：腳本找格子、開題目、在建議選項畫外框；使用者自己點選項、按「送出」。
// 這個檔案對選項只會設定 outline／title／data-*，對選項與送出按鈕不送任何事件。
PG.cfg.defaults({
  'answer.openMode': 'expand',      // 'expand' 擴張野地｜'attack' 攻擊目標
  'answer.aiMode': 'brief',         // 一般題目的文字 AI 模式：brief／think／direct
  'answer.attackAiMode': 'brief',   // 攻擊題的文字 AI 模式（面板「攻擊題思考模式」= think）
  'answer.compact': true,           // 緊密擴張
  'answer.allowSpike': true,        // 找不到好格子時允許打尖角
  'answer.minSelfNeighbors': 2,
  'answer.minEnergy': 15,
  'answer.beep': true,
  'answer.waitMinMs': 500,
  'answer.waitMaxMs': 1000,
  'answer.captureCheckMs': 5000,
  'answer.maxHexQueries': 5,
  'answer.maxTargetSwitches': 3,
  'answer.sameHexMaxFails': 3,
  'answer.skipHexMs': 600000,
  'answer.maxFails': 3,
  'answer.pickMaxAgeMs': 600000,
  'answer.monsterMode': 'skip',     // 有怪獸守護的格子：'skip' 跳過（沒別格才打）｜'penalty' 只降低優先
});

PG.answer = (() => {
  const SEL = {
    questionModal: '.ReactModal__Content--after-open',
    questionText: '[class*=QuestionContent-question-content]',
    choiceBtn: 'button.choice-button',
    hexActionBtn: 'button.attack-button',
    hexPanel: '[class*=hexagon-info-panel-wrapper]',
    adClose: '[class*=exit-btn], .btn_exit, .notification_exit',
    adPopupClose: '[class*=ad-show] [class*=exit-btn]',
    energy: '#user_quota',
    canvas: '#tiled_container',
    captcha: 'iframe[src*="recaptcha/api2/bframe"]',
    msgBox: '.modal-content',
    msgBtn: '.message_btn',
    monsterMsg: '.modal-content, [class*=toast], [class*=Toast], [class*=notification], [class*=message], [class*=alert]',
    resultScreen: '[class*=battle-result], [class*=battle_result], [class*=victory], [class*=defeat]',
  };
  const COLOR = { bank: '#2e7d32', legacy: '#f9a825', ai: '#1565c0' };
  const U = PG.util;
  const $ = (s, r) => U.$(s, r);
  const $$ = (s, r) => U.$$(s, r);
  const cfg = (k, d) => { const v = PG.cfg.get(k); return v === undefined || v === null ? d : v; };
  const num = (k, d) => { const v = Number(PG.cfg.get(k)); return Number.isFinite(v) ? v : d; };
  const letter = i => String.fromCharCode(65 + i);
  const keyOf = (x, y) => x + ',' + y;
  function err(code, message) { const e = new Error(message); e.code = code; return e; }

  const newCost = () => ({ energy: 0, q: 0, tiles: 0 });
  const S = {
    mode: 'expand', target: { gcid: null, name: null, sample: null, hex: null, spike: false, nb: null, manual: false, island: false },
    tried: new Set(), badHex: new Map(), hexFails: new Map(), countedQids: new Map(),
    pick: null, current: null, opened: null, detailSeq: 0, loopActive: false, tok: null, stopReq: null,
    neighbors: [], widgets: [], unsubs: [], loaded: false,
    stats: { answered: 0, correct: 0, wrong: 0, unknown: 0, fromBank: 0, asked: 0, vision: 0, spikes: 0, opened: 0,
      cost: { attack: newCost(), wild: newCost(), train: newCost() } },
  };

  // ============ 題庫 ============
  const SEED_BANK = {"附圖中量角器量出來的角各是幾度？##100度|130度|30度|70度##image1.jpeg": "70度", "一根竹竿長501公尺垂直插入水裡露出水面的部分是19公尺在水面下的部分是幾公尺？##311公尺|482公尺|52公尺|691公尺##": "3.11公尺", "于立的一步長約是68公分志興的一步長約是72公分兩人同時同地往同方向各走25步後相距多少公分？##100公分|3500公分|350公分|80公分##": "100 公分", "計算後的答案如果是假分數要換成帶分數或是整數278+5＝？##1078|218|7716|778##": "778", "「爸爸比媽媽大6歲媽媽今年42歲育晨12歲此時爸爸的歲數是育晨的幾倍？」下列哪一個算式正確？##(42＋6)÷12|(42－12)÷6|42＋6÷12|42－12÷6##": "(42＋6)÷12", "兩個形狀和大小完全相同且可以完全疊合的圖形叫作什麼圖形？##全等圖形|對應圖形|正圖形|疊合圖形##": "全等圖形", "比大小在□中填入><或＝五點零九□509##<|>|＝##": "＝", "地圖上甲地、乙地和丙地在同一直線上從甲地去丙地的路上會經過乙地甲地和乙地距離17公里乙地和丙地距離23公里丙地到甲地的距離是幾公里？##17公里|23公里|40公里|6公里##": "40公里", "200個萬合起來和下列的哪一個數一樣多？##2000個千|20個百萬|2個十萬|2個千萬##": "2000個千", "一年一度的電腦資訊展特賣會又來了筆記型電腦只要11500元蔡董帶了2000000元可以買幾臺筆記型電腦？剩下多少元？##173臺10050元|173臺10500元|174臺10050元|174臺10500元##": "173臺，10500元", "把帶分數換成假分數347##207|257|337|547##": "257", "∠1和∠2都是銳角這兩個角合起來不可能是什麼角？##平角|直角|鈍角|銳角##": "平角", "圖中的兩個三角形是全等三角形請問∠B的對應角是哪一個？##∠A|∠B|∠E|∠F##7b165c74f064cf116afb51f4eb7670e4.png": "∠F", "做一朵裝飾花需要38公分的緞帶有一捲長7公尺的緞帶最多可以做幾朵裝飾花？##17朵|18朵|19朵|20朵##": "18 朵", "12478公尺=□公里□公尺□中應填入多少？##1247公里8公尺|124公里78公尺|12公里478公尺|1公里2478公尺##": "12 公里 478 公尺", "有一條鐵絲長563公分每15公分剪成一段最多可以剪成幾段？還剩下幾公分？##36段剩下13公分|36段剩下23公分|37段剩下18公分|37段剩下8公分##": "37 段，剩下 8 公分", "兩個三角形的形狀和大小完全相同且可以完全疊合在一起這兩個三角形叫作什麼？##全等三角形|正三角形|等腰三角形|等腰直角三角形##": "全等三角形", "把8個披薩平分給5人每人可分到幾個披薩？##115個|125個|135個|58個##": "135個", "有一個角是135°請問這個角又稱作什麼？##圓心角|平角|鈍角|銳角##": "鈍角", "甲班有35人乙班有30人若每5人發1瓶飲料兩個班共需發幾瓶？##11|12|13|14##": "13", "小品上午喝了145杯牛奶下午又喝了152杯牛奶她共喝了幾杯牛奶？##295|296|297|298##": "2.97", "對於正三角形的敘述下列何者錯誤？##三個角一樣大|三個角都是銳角|三個邊一樣長|其中一個角一定是鈍角##": "其中一個角一定是鈍角", "有一個直角（90°）內部被兩條線分割成三個相鄰的角分別是∠A、∠B和∠C已知∠A和∠B合起來是64°的角∠B和∠C合起來是55°的角請問位於中間的∠B各是幾度？##26°|29°|35°|61°##0e6b7a20b8c82864dad58d94107c0d8d.png": "29°", "1包糖果有100顆小弘拿了135包小全拿了162包他們兩人共拿了幾包糖果？##296|297|298|299##": "2.97", "量角器內圈刻度20的線到內圈刻度170的線所形成的角是幾度？##150度|170度|190度|20度##": "150度", "音樂會共有1300張票第一週賣出416張第二週賣出572張已經賣出的票比還沒有賣出的票多了幾張？##260張|312張|676張|728張##": "676 張", "下面哪個分數和54相等？##114|115|17|45##": "114", "4盒相同的巧克力一共有160顆哥哥買了同樣的巧克力3盒共有幾顆？##120顆|13顆|1920顆|213顆##": "120 顆", "想想看「550÷5＝110」和「110÷22＝5」可以合併成下面哪一個式子？##(550÷110)÷22＝5|(550÷5)÷22＝5|550÷(110÷22)＝5|550÷(110÷5)＝110##": "(550÷5)÷22＝5", "3140000－2860000＝？##208000|2080000|280000|2800000##": "280000", "100×40的積共有幾個0？##1個|2個|3個|4個##": "3 個", "貞子家距離球場1公里50公尺等於多少公尺？##10500公尺|1050公尺|1500公尺|150公尺##": "1050公尺", "強棒公司到奇偉工廠的距離是9公里484公尺強棒公司到奇偉工廠的距離是誠信公司到奇偉工廠距離的4倍多700公尺誠信公司到奇偉工廠的距離是幾公里幾公尺？##2公里196公尺|2公里546公尺|38公里636公尺|8公里784公尺##": "2公里196公尺", "一包糖25元麵粉6包132元一包糖比一包麵粉貴多少元？##107元|18元|19元|3元##": "3元", "動物園內遊園路線分為三條甲:12公里乙:15公里丙:17公里這三條路線一共長多少公里？##33公里|34公里|43公里|44公里##": "44 公里", "下圖表示的是偶數還是奇數？##以上皆是|以上皆非|偶數|奇數##image1.png": "奇數", "250-(75+45)＝？##120|130|220|370##": "130", "兒童戲劇廳內有3724個座位《美女與野獸》在此舉辦了8場歌舞劇場場坐滿一共有多少位觀眾來觀看？##29762|29772|29782|29792##": "29792", "1條珍珠項鍊賣1500元媽媽帶了65000元共可買幾條珍珠項鍊？還剩下幾元？##42條剩下1200元|42條剩下1400元|43條剩下300元|43條剩下500元##": "43條，剩下500元", "調配一桶水果茶需要用125杯番茄汁調味媽媽想調配4桶水果茶一共需要幾杯番茄汁？##185杯|4820杯|485杯|535杯##": "535杯", "工程隊一天可以修築長3公里455公尺道路連續工作5天一共修築了多少公里多少公尺？##15公里275公尺|17公里275公尺|691公尺|6公里91公尺##": "17公里275公尺", "圖中的量角器量出來的角是幾度？##140°|160°|40°|60°##44c03d2674fc6a45dc8a8d483d4a33b5.png": "140°", "2是幾個001合起來的？##02|2|20|200##": "200"};
  const legacyGet = k => {
    try { let v = PG.store.legacy(k); if (typeof v === 'string') v = JSON.parse(v); return v == null ? null : v; } catch (e) { return null; }
  };
  // 第一次啟動時把舊版資料搬到新 key（舊 key 保留不刪）
  function migrate() {
    if (PG.store.get('answer.migrated', 0)) return;
    let n = 0;
    const merge = (newKey, oldKey) => {
      const old = legacyGet(oldKey); if (!old || typeof old !== 'object' || Array.isArray(old)) return;
      PG.store.set(newKey, Object.assign({}, old, PG.store.get(newKey, {}))); n += Object.keys(old).length;
    };
    merge('answer.bank', 'pgHelperBank_v2');
    merge('answer.bankLegacy', 'pgHelperBank_v1');
    merge('answer.meta', 'pgHelperBankMeta_v1');
    merge('answer.targetCost', 'pgHelperTargetCost_v1');
    const wb = legacyGet('pgHelperWrongBook_v1');
    if (Array.isArray(wb) && wb.length) { PG.store.set('answer.wrongBook', wb.concat(PG.store.get('answer.wrongBook', [])).slice(-1000)); n += wb.length; }
    const o = legacyGet('pgHelperOpts34');
    if (o && typeof o === 'object') {
      if (typeof o.compact === 'boolean') PG.cfg.set('answer.compact', o.compact);
      if (o.attackAiMode === 'think' || o.attackAiMode === 'brief') PG.cfg.set('answer.attackAiMode', o.attackAiMode);
    }
    PG.store.set('answer.migrated', 1);
    if (n) PG.log.info('答題：已搬移舊版題庫／錯題本／題目資料，共 ' + n + ' 筆');
  }

  const Bank = {
    data: {}, legacy: {},
    key(qText, opts, imgs) { return U.norm(qText) + '##' + opts.map(U.norm).sort().join('|') + '##' + (imgs || ''); },
    legacyKey(qText, opts, imgs) { return U.normV1(qText) + '##' + opts.map(U.normV1).sort().join('|') + '##' + (imgs || ''); },
    // 先查新題庫；查不到再查舊題庫（舊題庫可能把 1.45 和 145 當成同一題）
    lookup(q) {
      const v = this.data[this.key(q.qText, q.opts, q.imgs)];
      if (v) return { answer: v, legacy: false };
      const o = this.legacy[this.legacyKey(q.qText, q.opts, q.imgs)];
      return o ? { answer: o, legacy: true } : null;
    },
    set(k, ans) { this.data[k] = ans; PG.store.set('answer.bank', this.data); },
    size() { return Object.keys(this.data).length; },
    legacySize() { return Object.keys(this.legacy).length; },
    exportFile() {
      download('pagamo-bank-' + U.today() + '.json', JSON.stringify(Object.assign({ __format: 'v2' }, this.data), null, 1), 'application/json');
      PG.log.info('已匯出題庫，共 ' + this.size() + ' 題');
    },
    importText(text) {
      const j = JSON.parse(text);
      if (!j || typeof j !== 'object') throw new Error('格式不對');
      if (j.__format === 'v2') { delete j.__format; Object.assign(this.data, j); PG.store.set('answer.bank', this.data); }
      else { Object.assign(this.legacy, j); PG.store.set('answer.bankLegacy', Object.assign(PG.store.get('answer.bankLegacy', {}), j)); }
      PG.log.info('匯入題庫完成：新題庫 ' + this.size() + ' 題、舊題庫 ' + this.legacySize() + ' 題');
      refresh();
    },
  };

  // 題目附加資料：鍵值和題庫相同；qids／infoIds 看過的編號、expl 解說、ok／ng 答對答錯次數
  const Meta = {
    data: {},
    note(k, { qid, infoId, expl, correct }) {
      const m = this.data[k] = this.data[k] || { qids: [], infoIds: [], expl: '', ok: 0, ng: 0 };
      if (qid != null && !m.qids.includes(qid)) { m.qids.push(qid); if (m.qids.length > 20) m.qids.shift(); }
      if (infoId != null && !m.infoIds.includes(infoId)) m.infoIds.push(infoId);
      if (expl) m.expl = expl;
      if (correct === true) m.ok++; else if (correct === false) m.ng++;
      PG.store.set('answer.meta', this.data); return m;
    },
    // 同一題出現兩次以上時，哪種編號保持不變
    idStability() {
      let rep = 0, qidSame = 0, infoSame = 0;
      for (const m of Object.values(this.data)) { if (m.ok + m.ng < 2) continue; rep++; if (m.qids.length === 1) qidSame++; if (m.infoIds.length === 1) infoSame++; }
      return { rep, qidSame, infoSame };
    },
  };

  const WrongBook = {
    list: [],
    add(item) {
      this.list.push(item);
      if (this.list.length > 1000) this.list.splice(0, this.list.length - 1000);
      PG.store.set('answer.wrongBook', this.list);
    },
    text() {
      const lines = ['PaGamO 錯題本（' + new Date().toLocaleString('zh-TW') + '，共 ' + this.list.length + ' 題）', ''];
      this.list.forEach((w, i) => {
        const opts = w.opts || [];
        const idx = t => opts.findIndex(o => U.norm(o) === U.norm(t));
        const tag = t => { const j = idx(t); return (j >= 0 ? letter(j) + '. ' : '') + t; };
        lines.push((i + 1) + '. ' + String(w.qText || '').replace(/\s+/g, ' ').trim());
        opts.forEach((o, j) => lines.push('   ' + letter(j) + '. ' + o));
        lines.push('   你選：' + (w.picked ? tag(w.picked) : '（沒有記錄）') + '　正解：' + (w.right || []).map(tag).join(' / '));
        if (w.expl) lines.push('   解說：' + String(w.expl).replace(/\s+/g, ' ').trim());
        lines.push('   時間：' + (w.time || '') + (w.infoId != null ? '　題目編號：' + w.infoId : ''), '');
      });
      return lines.join('\n');
    },
    exportFile() {
      if (!this.list.length) { PG.log.status('錯題本目前是空的'); return false; }
      download('pagamo-wrong-' + U.today() + '.txt', this.text(), 'text/plain;charset=utf-8');
      PG.log.info('已匯出錯題本，共 ' + this.list.length + ' 題'); return true;
    },
  };

  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  function load() {
    if (S.loaded) return; S.loaded = true;
    try { migrate(); } catch (e) { PG.log.warn('答題：搬移舊資料失敗：' + e.message); }
    Bank.data = PG.store.get('answer.bank', {}) || {};
    Bank.legacy = Object.assign({}, SEED_BANK, PG.store.get('answer.bankLegacy', {}) || {});
    Meta.data = PG.store.get('answer.meta', {}) || {};
    WrongBook.list = PG.store.get('answer.wrongBook', []) || [];
    S.mode = cfg('answer.openMode', 'expand') === 'attack' ? 'attack' : 'expand';
  }

  // ============ 對錯判斷：記下使用者點的選項（只記錄），收到詳解時比對 ============
  function onPick(ev) {
    try {
      const b = ev.target && ev.target.closest && ev.target.closest(SEL.choiceBtn); if (!b) return;
      const m = b.closest(SEL.questionModal), qEl = m && $(SEL.questionText, m);
      const btns = m ? $$(SEL.choiceBtn, m) : [];
      S.pick = { qText: qEl ? qEl.innerText.trim() : '', opt: b.innerText.trim().replace(/^[A-H]\s*/, '').trim(), idx: btns.indexOf(b), at: Date.now() };
    } catch (e) { /* 只是記錄，失敗就算了 */ }
  }
  document.addEventListener('click', onPick, true);

  const asBool = v => v === true || v === 1 || v === 'true' ? true : (v === false || v === 0 || v === 'false' ? false : null);
  function detailCorrect(json, ri, right, selected) {
    const d = (json && json.data) || {};
    for (const v of [d.is_correct, d.correct, d.answer_correct, d.result && d.result.is_correct, ri.is_correct, ri.correct]) {
      const b = asBool(v); if (b !== null) return b;
    }
    if (selected.length) return selected.length === right.length && selected.every(x => right.map(U.norm).includes(U.norm(x)));
    return null;
  }
  function onDetail(payload) {
    try {
      load();
      const json = payload && payload.json && !payload.data ? payload.json : payload;
      const q = json && json.data && json.data.question; if (!q || !q.render_info) return;
      const ri = q.render_info, sels = ri.selections || [];
      const qText = U.htmlToText(ri.content);
      const opts = sels.map(s => U.htmlToText(s.content).trim());
      const imgs = U.htmlImgKeys(ri.content);
      const right = sels.filter(s => s.is_answer).map(s => U.htmlToText(s.content).trim());
      const selected = sels.filter(s => s.is_selected || s.selected || s.user_selected || s.checked).map(s => U.htmlToText(s.content).trim());
      const key = Bank.key(qText, opts, imgs);
      if (right.length) Bank.set(key, right.join(' || '));
      let picked = null;
      const p = S.pick;
      if (p && Date.now() - p.at < num('answer.pickMaxAgeMs', 600000) &&
        (!p.qText || U.norm(p.qText) === U.norm(qText) || U.norm(qText).includes(U.norm(p.qText).slice(0, 12)))) picked = p.opt;
      let correct = detailCorrect(json, ri, right, selected);
      if (correct === null && picked !== null) correct = right.map(U.norm).includes(U.norm(picked));
      const qid = q.id != null ? q.id : null, infoId = ri.q_info_id != null ? ri.q_info_id : null;
      const now = Date.now();
      for (const [k, t] of S.countedQids) if (now - t > 120000) S.countedQids.delete(k);
      const dup = qid != null && S.countedQids.has(qid); // 同一次作答遊戲可能回傳好幾次
      if (!dup) {
        if (qid != null) S.countedQids.set(qid, now);
        const expl = U.htmlToText(ri.explanation || '').trim();
        Meta.note(key, { qid, infoId, expl, correct });
        S.pick = null;
        const st = S.stats; st.answered++;
        if (correct === true) st.correct++; else if (correct === false) st.wrong++; else st.unknown++;
        if (correct === false) WrongBook.add({ qText, opts, picked, right, expl, infoId, qid, time: new Date().toLocaleString('zh-TW'), kind: S.opened ? S.opened.kind : null });
        PG.log.info((correct === true ? '答對' : correct === false ? '答錯' : '已作答') + '，正解：' + right.join(' / ') +
          (correct === false && picked ? '（你選 ' + picked + '）' : '') + '｜題庫 ' + Bank.size() + ' 題');
        PG.bus.emit('answer:result', { correct, qid, infoId, kind: S.opened ? S.opened.kind : null, at: now, qText, right, picked });
        refresh();
      }
      S.detailSeq++;
    } catch (e) { PG.log.warn('答題：解析詳解失敗：' + e.message); }
  }

  // ============ 讀題目、標建議答案 ============
  function readQuestion() {
    const m = $$(SEL.questionModal).find(U.visible); if (!m) return null;
    const qEl = $(SEL.questionText, m); const btns = $$(SEL.choiceBtn, m);
    if (!qEl || !btns.length) return null;
    const opts = btns.map(b => b.innerText.trim().replace(/^[A-H]\s*/, '').trim());
    return { modal: m, qEl, qText: qEl.innerText.trim(), btns, opts, imgs: U.imgKeys(qEl), hasImg: $$('img', qEl).length > 0 };
  }
  function sameQuestion(q) {
    const now = readQuestion();
    return !!now && now.modal === q.modal && now.qText === q.qText && now.opts.join('|') === q.opts.join('|');
  }
  // 只改外框與 title／data-*，不改按鈕內容、不送事件
  function mark(btn, label, color) {
    btn.style.outline = '4px solid ' + color; btn.style.outlineOffset = '2px';
    btn.dataset.pgHelperLabel = label; btn.title = label;
  }
  const status = s => { try { PG.log.status(s); } catch (e) { /* 面板未建立 */ } };
  const beep = () => { if (cfg('answer.beep', true)) try { U.beep(); } catch (e) { /* 沒有音效 */ } };

  async function suggest(q, alive) {
    const hit = Bank.lookup(q);
    if (hit) {
      const n = hit.legacy ? U.normV1 : U.norm, answers = hit.answer.split(' || ').map(n);
      let marked = 0;
      q.btns.forEach((b, i) => { if (answers.includes(n(q.opts[i]))) { mark(b, hit.legacy ? '舊題庫答案' : '題庫答案', hit.legacy ? COLOR.legacy : COLOR.bank); marked++; } });
      if (marked) {
        S.stats.fromBank++;
        status(hit.legacy ? '舊題庫答案（黃框，可能不準，請確認）' : '題庫答案（綠框），請點選後送出'); beep(); refresh(); return;
      }
    }
    if (q.hasImg) {
      let can = false;
      try { can = !!(PG.vision && typeof PG.vision.available === 'function' && await PG.vision.available()); } catch (e) { can = false; }
      if (!can) { let hint = ''; try { hint = PG.vision && typeof PG.vision.status === 'function' ? PG.vision.status() : ''; } catch (e) {} status('圖片題，請自己作答' + (hint ? '（' + hint + '）' : '')); beep(); return; }
      S.stats.vision++;
      try {
        const r = await raceAlive(PG.vision.suggest(q), alive);
        if (r && r.letter && sameQuestion(q)) status('看圖 AI 建議 ' + r.letter + (r.reason ? '｜' + r.reason : ''));
      } catch (e) { if (e.code === 'stopped') throw e; status('看圖 AI 失敗，請自己作答'); }
      beep(); return;
    }
    if (!PG.ollama || typeof PG.ollama.ask !== 'function') { status('沒有文字 AI，請自己作答'); return; }
    const aiMode = S.opened && S.opened.kind === 'attack' ? cfg('answer.attackAiMode', 'brief') : cfg('answer.aiMode', 'brief');
    status(aiMode === 'think' ? '問 AI 中（思考模式，約 1～2 分鐘）…' : '問 AI 中…');
    const lines = q.opts.map((o, i) => letter(i) + '. ' + o);
    try {
      S.stats.asked++; refresh();
      const r = await raceAlive(PG.ollama.ask(q.qText, lines, aiMode), alive);
      if (!sameQuestion(q)) return; // 必須還是同一題（同一個視窗、同樣題目與選項）才標示
      const i = r && r.letter ? r.letter.charCodeAt(0) - 65 : -1;
      if (i >= 0 && q.btns[i]) { mark(q.btns[i], 'AI 建議', COLOR.ai); status('AI 建議 ' + r.letter + (r.reason ? '｜' + r.reason : '')); }
      else status('AI 沒給出答案，請自己作答');
    } catch (e) {
      if (e.code === 'stopped') throw e;
      status('AI 失敗，請自己作答｜' + String(e.message || e).slice(0, 80)); PG.log.warn('Ollama 錯誤：' + e.message);
    }
    beep();
  }

  // 等待 promise，但停止時立刻放手（promise 自己跑完，結果不用）
  async function raceAlive(p, alive) {
    let done = false, val, er = null;
    Promise.resolve(p).then(v => { done = true; val = v; }, e => { done = true; er = e || new Error('錯誤'); });
    while (!done) { if (!alive()) throw err('stopped', '已停止'); await U.sleep(100); }
    if (er) throw er;
    return val;
  }
  async function waitAlive(fn, ms, alive) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (!alive()) return null;
      try { const v = fn(); if (v) return v; } catch (e) { /* 再等 */ }
      await U.sleep(100);
    }
    return null;
  }

  // ============ 地圖：快照、點格子、挑格子 ============
  function energy() {
    const el = $(SEL.energy), v = el && el.getAttribute('energy');
    const n = v ? parseInt(v.split('/')[0], 10) : NaN;
    return Number.isFinite(n) ? n : null;
  }
  const myName = () => (window.currentGc && window.currentGc.nickname) || '';
  const myGcid = () => { try { return PG.map.myGcid(); } catch (e) { return null; } };
  const minePatch = () => { const g = myGcid(); return g ? { self: true, wild: false, g } : { self: true, wild: false }; };
  const captchaShown = () => $$(SEL.captcha).some(U.visible);
  // 「土地有怪獸守護，請先嚇跑怪獸」提示
  const monsterMsgEl = () => $$(SEL.monsterMsg).find(e => /怪獸守護|嚇跑怪獸/.test(e.textContent || '') && U.visible(e) && !e.closest(SEL.choiceBtn));
  function handleMonsterMsg(o) {
    const el = monsterMsgEl(); if (!el) return false;
    const n = o && o.mon ? o.mon : 0;
    if (o && o.hex) { S.badHex.set(keyOf(o.hex[0], o.hex[1]), Date.now()); if (S.target.hex && S.target.hex[0] === o.hex[0] && S.target.hex[1] === o.hex[1]) S.target.hex = null; }
    S.stats.monsterBlocked = (S.stats.monsterBlocked || 0) + 1;
    const msg = '這格有怪獸守護' + (n ? '（' + n + ' 隻，要先答對 ' + n + ' 題才會扣血）' : '') + '，換一格';
    PG.log.info('🐲 ' + msg + (o && o.hex ? ' (' + o.hex[0] + ',' + o.hex[1] + ')' : '')); status(msg);
    const btn = [...$$(SEL.msgBtn, el), ...$$(SEL.adClose, el)].find(b => U.visible(b) && !untouchable(b))
      || $$(SEL.adClose).find(b => U.visible(b) && !untouchable(b));
    if (btn) btn.click();
    return true;
  }
  const lowEnergyShown = () => $$(SEL.msgBox).some(e => /能量不夠/.test(e.textContent) && U.visible(e));

  // PG.map 的背景掃描結果，再用畫面上的格子覆蓋（畫面較新）
  function snapshot() {
    const m = new Map();
    try { if (PG.map && PG.map.tiles) for (const t of PG.map.tiles.values()) m.set(keyOf(t.x, t.y), { x: t.x, y: t.y, self: !!t.self, wild: !!t.wild, g: t.g, mon: !!t.mon }); } catch (e) { /* 還沒有地圖 */ }
    try {
      App.mapController.spriteManager.eachHexSprite((x, y, s) => {
        let d = {}; try { d = s.getPData() || {}; } catch (e) { /* 沒資料 */ }
        const self = !!s.isSelf(), wild = !!s.isWild();
        const old = m.get(keyOf(x, y));
        m.set(keyOf(x, y), { x, y, self, wild, g: wild ? 0 : (d.gcid != null ? d.gcid : (old ? old.g : null)), mon: d.mon_cnt != null ? d.mon_cnt > 0 : !!(old && old.mon) });
      });
    } catch (e) { /* 畫面沒有格子 */ }
    return m;
  }
  const adjSelf = (m, h) => U.NB.some(([dx, dy]) => { const n = m.get(keyOf(h.x + dx, h.y + dy)); return n && n.self; });
  const skipped = (x, y) => Date.now() - (S.badHex.get(keyOf(x, y)) || 0) < num('answer.skipHexMs', 600000);
  const monSkip = () => cfg('answer.monsterMode', 'skip') === 'skip';
  const monCount = d => ((d && d.monster_list) || []).length;
  const descNb = c => c ? '己' + c.self + '／敵' + c.enemy + '／野' + c.wild : '';

  function localRank(m, cand, o) {
    const W = { selfW: 10, enemyW: 4, wildW: 1 };
    const counts = h => { let self = 0, enemy = 0, wild = 0; for (const [dx, dy] of U.NB) { const n = m.get(keyOf(h.x + dx, h.y + dy)); if (!n) continue; if (n.self) self++; else if (n.wild) wild++; else enemy++; } return { self, enemy, wild }; };
    const scored = cand.map(h => { const c = counts(h); return { h, c, s: c.self * W.selfW - c.enemy * W.enemyW - c.wild * W.wildW }; }).sort((a, b) => b.s - a.s);
    const good = scored.filter(v => v.c.self >= o.minSelfNeighbors);
    if (good.length) return { list: good, spike: false };
    return { list: o.allowSpike ? scored : [], spike: true };
  }
  function rankByShape(m, cand) {
    const o = { minSelfNeighbors: num('answer.minSelfNeighbors', 2), allowSpike: !!cfg('answer.allowSpike', true) };
    try {
      if (PG.analysis && typeof PG.analysis.rankByShape === 'function') {
        const r = PG.analysis.rankByShape(m, cand, o);
        if (r && Array.isArray(r.list)) return r;
      }
    } catch (e) { /* 用內建的 */ }
    return localRank(m, cand, o);
  }
  function fullScore(v, d) {
    try { if (PG.analysis && typeof PG.analysis.fullScore === 'function') return PG.analysis.fullScore(v.c, d); } catch (e) { /* 用內建的 */ }
    return v.s - (d.current_hp || 0) / 50 - ((d.monster_list || []).length) * 3;
  }
  // 各模組回傳的座標格式不一，統一成 [x, y]
  function toXY(v) {
    if (!v) return null;
    if (Array.isArray(v) && v.length >= 2 && Number.isFinite(+v[0]) && Number.isFinite(+v[1])) return [+v[0], +v[1]];
    if (typeof v === 'string' && /^-?\d+,-?\d+$/.test(v)) return v.split(',').map(Number);
    if (typeof v === 'object') {
      if (Number.isFinite(v.x) && Number.isFinite(v.y)) return [v.x, v.y];
      if (v.hex) return toXY(v.hex);
    }
    return null;
  }
  function collectKeys(v, out, depth) {
    if (!v || depth > 4) return out;
    const xy = toXY(v);
    if (xy) { out.add(keyOf(xy[0], xy[1])); return out; }
    if (Array.isArray(v)) v.forEach(x => collectKeys(x, out, depth + 1));
    else if (typeof v === 'object') for (const k of ['tiles', 'list', 'coords', 'hexes']) if (v[k]) collectKeys(v[k], out, depth + 1);
    return out;
  }
  function islandKeys(gcid) {
    try {
      if (!PG.islands || typeof PG.islands.listFor !== 'function') return null;
      const s = collectKeys(PG.islands.listFor(gcid), new Set(), 0);
      return s.size ? s : null;
    } catch (e) { return null; }
  }

  const check = alive => { if (!alive()) throw err('stopped', '已停止'); };
  // 點地圖：只對地圖 canvas 送滑鼠事件
  async function clickHex(x, y, ctx, alive) {
    check(alive);
    const mc = App.mapController; mc.moveViewBox(x, y); await ctx.sleep(300); check(alive);
    if (captchaShown()) throw err('captcha', '需要驗證');
    const p = mc.coordinatesMgr.hex2Canvas(x, y), cv = $(SEL.canvas);
    if (!cv) throw err('nocanvas', '找不到地圖');
    U.fire(cv, p.x - 8, p.y - 8); await ctx.sleep(250); check(alive); U.fire(cv, p.x - 8, p.y - 8);
    return await waitAlive(() => { const b = $(SEL.hexActionBtn); return U.visible(b) && b; }, 2500, alive);
  }
  // 安全檢查：題目選項、送出按鈕（以及含有它們的元素）一律不碰
  function untouchable(el) {
    if (!el || !el.closest) return true;
    if (el.closest(SEL.choiceBtn) || (el.querySelector && el.querySelector(SEL.choiceBtn))) return true;
    if (el.closest(SEL.questionModal) && /送出|提交/.test(el.textContent || '')) return true;
    return false;
  }
  // 按格子面板上的「前進／訓練」
  function pressAction(btn) {
    if (untouchable(btn) || !btn.matches(SEL.hexActionBtn)) throw err('guard', '不是格子面板按鈕');
    if (S.tok && typeof U.pressEl === 'function') return U.pressEl(btn, S.tok);
    if (captchaShown()) throw err('captcha', '需要驗證');
    if (!U.visible(btn)) throw err('offscreen', '按鈕不可見');
    const r = btn.getBoundingClientRect(); U.fire(btn, r.x + r.width / 2, r.y + r.height / 2);
  }
  const panelOwner = () => { const p = $(SEL.hexPanel); return p ? String(p.innerText || '').split('\n')[0].trim() : ''; };
  const panelText = () => { const p = $(SEL.hexPanel); return p ? String(p.innerText || '') : ''; };

  function markOpened(kind, hex, gcid, name, extra) {
    S.opened = Object.assign({ kind, hex, e0: energy(), gcid: gcid || null, name: name || null, at: Date.now() }, extra || {});
    S.stats.opened++;
    PG.bus.emit('answer:opened', { kind, hex, gcid: gcid || null, name: name || null, at: S.opened.at });
  }
  function alreadyMine(x, y) {
    S.badHex.set(keyOf(x, y), Date.now());
    try { PG.map.applyLocal(x, y, minePatch()); } catch (e) { /* 沒有地圖模型 */ }
    PG.log.info('(' + x + ',' + y + ') 已經是你的，換一格');
  }

  // ---- 無主地 ----
  async function pickWild(ctx) {
    const mc = App.mapController;
    const fallback = () => {
      try { const a = mc.findAttackableHex(); return a && a[2] && a[2].isWild() && !skipped(a[0], a[1]) ? { x: a[0], y: a[1], c: null, spike: false } : null; } catch (e) { return null; }
    };
    if (!cfg('answer.compact', true)) return fallback();
    const collect = () => { const m = snapshot(); const all = [...m.values()].filter(h => h.wild && !skipped(h.x, h.y) && adjSelf(m, h)); const free = monSkip() ? all.filter(h => !h.mon) : all; return { m, cand: free.length ? free : all }; };
    let { m, cand } = collect();
    if (!cand.length) { const s = mc.findSelfHex(); if (s) { mc.moveViewBox(s[0], s[1]); await ctx.sleep(600); ({ m, cand } = collect()); } }
    if (!cand.length) return fallback();
    const { list, spike } = rankByShape(m, cand);
    if (!list.length) return fallback();
    return { x: list[0].h.x, y: list[0].h.y, c: list[0].c, spike };
  }
  async function openWild(ctx, alive) {
    for (let tries = 0; tries < 3; tries++) {
      const w = await pickWild(ctx); check(alive);
      if (!w) return null;
      const btn = await clickHex(w.x, w.y, ctx, alive);
      const owner = panelOwner();
      if (owner && owner === myName()) { alreadyMine(w.x, w.y); continue; }
      if (btn && /野地/.test(panelText()) && /前進/.test(btn.innerText)) {
        const nb = w.c ? '，' + descNb(w.c) : '';
        if (w.spike) { S.stats.spikes++; PG.log.info('⚠️尖角 佔領無主地 (' + w.x + ',' + w.y + nb + ')'); }
        else PG.log.info('佔領無主地 (' + w.x + ',' + w.y + nb + ')');
        markOpened('wild', [w.x, w.y], null, null, { spike: w.spike });
        pressAction(btn); return true;
      }
      S.badHex.set(keyOf(w.x, w.y), Date.now()); PG.log.info('無主地面板不符（' + (owner || '沒有面板') + '），改訓練'); return null;
    }
    return null;
  }

  // ---- 攻擊 ----
  const clearTarget = () => Object.assign(S.target, { gcid: null, name: null, sample: null, hex: null, spike: false, nb: null, manual: false, island: false, mon: 0 });
  function chooseTargetSelf(m) {
    const groups = new Map();
    for (const t of m.values()) {
      if (t.self || t.wild || !t.g) continue;
      const g = groups.get(t.g) || { gcid: t.g, tiles: 0, border: 0, sample: null };
      g.tiles++; if (adjSelf(m, t)) { g.border++; g.sample = [t.x, t.y]; }
      groups.set(t.g, g);
    }
    return [...groups.values()].filter(g => g.border > 0 && !S.tried.has(g.gcid)).sort((a, b) => (a.tiles - b.tiles) || (b.border - a.border))[0] || null;
  }
  async function resolveTarget(m) {
    if (S.target.gcid) return true;
    let t = null;
    if (PG.intel && typeof PG.intel.pickTarget === 'function') {
      try { t = await PG.intel.pickTarget(new Set(S.tried)); } catch (e) { t = null; }
      if (typeof t === 'string') t = { gcid: t };
      if (t) t = { gcid: t.gcid || t.g, name: t.name || null, sample: toXY(t.sample) };
      if (t && (!t.gcid || S.tried.has(t.gcid))) t = null;
      if (t) PG.log.info('選擇目標：' + (PG.intel.label ? (() => { try { return PG.intel.label(PG.intel.neighbors().find(v => v.gcid === t.gcid)) || t.name; } catch (e) { return t.name; } })() : t.name));
    } else {
      const g = chooseTargetSelf(m);
      if (g) { t = { gcid: g.gcid, name: null, sample: g.sample }; PG.log.info('選擇目標：' + g.gcid + '（地圖上 ' + g.tiles + ' 格，相鄰 ' + g.border + ' 格）'); }
    }
    if (!t) return false;
    Object.assign(S.target, { gcid: t.gcid, name: t.name, sample: t.sample, hex: null, manual: false });
    refresh();
    return true;
  }
  async function pickTargetHex(ctx, alive) {
    const T = S.target;
    const focus = T.hex || T.sample;
    if (focus) { App.mapController.moveViewBox(focus[0], focus[1]); await ctx.sleep(600); check(alive); }
    const m = snapshot();
    let cand = [...m.values()].filter(h => h.g === T.gcid && !h.self && !h.wild && !skipped(h.x, h.y) && adjSelf(m, h));
    if (T.hex && cand.some(h => h.x === T.hex[0] && h.y === T.hex[1])) return T.hex;
    if (monSkip()) { const free = cand.filter(h => !h.mon); if (free.length) cand = free; }
    const isl = islandKeys(T.gcid);
    const inIsl = isl ? cand.filter(h => isl.has(keyOf(h.x, h.y))) : [];
    T.island = inIsl.length > 0;
    if (inIsl.length) cand = inIsl;
    if (!cand.length) return null;
    const maxQ = num('answer.maxHexQueries', 5);
    if (!cfg('answer.compact', true)) {
      let best = null, bestCost = 1e9, bestMon = 0;
      for (const h of cand.slice(0, maxQ)) {
        const d = await raceAlive(PG.api.hexInfo(h.x, h.y), alive);
        if (d.cant_fight_status || d.self_land) continue;
        if (!T.name && d.owner_nickname) T.name = d.owner_nickname;
        const cost = (d.current_hp || 0) + 70 * monCount(d) + (monSkip() && monCount(d) ? 1e6 : 0);
        if (cost < bestCost) { bestCost = cost; best = [h.x, h.y]; bestMon = monCount(d); }
      }
      if (best) Object.assign(T, { hex: best, sample: best, spike: false, nb: null, mon: bestMon });
      if (best && bestMon) PG.log.info('⚠️ 只剩有怪獸守護的格子（' + bestMon + ' 隻，要先多答對 ' + bestMon + ' 題才扣血）');
      return best;
    }
    const { list, spike } = T.island ? { list: localRank(m, cand, { minSelfNeighbors: 0, allowSpike: true }).list, spike: false } : rankByShape(m, cand);
    let best = null;
    for (const v of list.slice(0, maxQ)) {
      const d = await raceAlive(PG.api.hexInfo(v.h.x, v.h.y), alive);
      if (!d || d.cant_fight_status || d.self_land) continue;
      if (!T.name && d.owner_nickname) T.name = d.owner_nickname;
      const mon = monCount(d);
      const s = fullScore(v, d) - (monSkip() && mon ? 1e6 : 0);
      if (!best || s > best.s) best = { h: v.h, c: v.c, s, mon };
    }
    if (!best) return null;
    Object.assign(T, { hex: [best.h.x, best.h.y], sample: [best.h.x, best.h.y], spike, nb: best.c, mon: best.mon });
    if (best.mon) PG.log.info('⚠️ 只剩有怪獸守護的格子（' + best.mon + ' 隻，要先多答對 ' + best.mon + ' 題才扣血）');
    return T.hex;
  }
  async function openAttack(ctx, alive) {
    for (let sw = 0; sw <= num('answer.maxTargetSwitches', 3); sw++) {
      if (!S.target.gcid && !await resolveTarget(snapshot())) break;
      const T = S.target;
      const t = await pickTargetHex(ctx, alive);
      if (t) {
        const btn = await clickHex(t[0], t[1], ctx, alive);
        const owner = panelOwner();
        if (owner && owner === myName()) { T.hex = null; alreadyMine(t[0], t[1]); continue; }
        if (btn && /前進/.test(btn.innerText) && owner && owner !== '野地' && (!T.name || owner === T.name)) {
          if (!T.name) T.name = owner;
          const nb = T.nb ? '，' + descNb(T.nb) : '';
          if (T.spike) { S.stats.spikes++; PG.log.info('⚠️尖角 攻擊 ' + T.name + ' (' + t[0] + ',' + t[1] + nb + ')'); }
          else PG.log.info('攻擊 ' + T.name + (T.island ? '（孤島）' : '') + ' (' + t[0] + ',' + t[1] + nb + ')');
          markOpened('attack', t, T.gcid, T.name, { spike: T.spike, island: T.island, mon: T.mon || 0 });
          pressAction(btn); return true;
        }
        T.hex = null;
        PG.log.info('格子面板不符（' + (owner || '沒有面板') + '），換一格'); S.badHex.set(keyOf(t[0], t[1]), Date.now()); return false;
      }
      PG.log.info('「' + (T.name || T.gcid) + '」已經沒有和你相鄰、可攻擊的格子');
      S.tried.add(T.gcid); clearTarget(); refresh();
    }
    PG.log.info('沒有可攻擊的相鄰對手，這一題改擴張野地／訓練');
    return null;
  }

  // ---- 訓練 ----
  async function openTrain(ctx, alive) {
    let s = null, src = '';
    try { if (PG.defense && typeof PG.defense.nextTrainTile === 'function') { s = toXY(PG.defense.nextTrainTile()); if (s) src = '（防守建議）'; } } catch (e) { s = null; }
    if (!s) s = toXY(App.mapController.findSelfHex());
    if (!s) { PG.log.info('找不到自己的格子'); return false; }
    let btn = await clickHex(s[0], s[1], ctx, alive);
    // 面板可能還停在上一格：再點一次
    if (!(btn && /訓練/.test(btn.innerText))) { await ctx.sleep(600); btn = await clickHex(s[0], s[1], ctx, alive); }
    if (btn && /訓練/.test(btn.innerText)) {
      PG.log.info('訓練自己的領地 (' + s[0] + ',' + s[1] + ')' + src);
      markOpened('train', s); pressAction(btn); return true;
    }
    PG.log.info('找不到「訓練」按鈕'); return false;
  }

  async function openNext(ctx, alive) {
    if (S.mode === 'attack') { const r = await openAttack(ctx, alive); if (r !== null) return r; }
    const w = await openWild(ctx, alive); if (w !== null) return w;
    return await openTrain(ctx, alive);
  }

  // ============ 答完收尾：拿下判斷、每格成本 ============
  function spriteIsMine(hex) {
    let mine = false;
    try { App.mapController.spriteManager.eachHexSprite((x, y, s) => { if (x === hex[0] && y === hex[1]) { try { mine = !!s.isSelf(); } catch (e) { /* 沒資料 */ } } }); } catch (e) { /* 畫面沒有格子 */ }
    return mine;
  }
  async function settle(ctx, alive) {
    const o = S.opened; S.opened = null; if (!o) return;
    const c = S.stats.cost[o.kind]; c.q++;
    await ctx.sleep(600);
    const e1 = energy(), spent = o.e0 !== null && e1 !== null && o.e0 >= e1 ? o.e0 - e1 : 0; c.energy += spent;
    if (o.kind !== 'train' && o.hex) {
      // 地圖更新比較慢：每 0.5 秒看一次，最多等 captureCheckMs；還看不出來就問伺服器一次
      let mine = spriteIsMine(o.hex);
      const maxMs = num('answer.captureCheckMs', 5000);
      for (let waited = 600; !mine && waited < maxMs && alive(); waited += 500) { await ctx.sleep(500); mine = spriteIsMine(o.hex); }
      if (!mine) { try { const d = await PG.api.hexInfo(o.hex[0], o.hex[1], { fresh: true }); mine = !!(d && d.self_land); } catch (e) { /* 查不到就算沒拿下 */ } }
      const hk = keyOf(o.hex[0], o.hex[1]), at = Date.now();
      if (o.kind === 'attack' && o.gcid) {
        const tc = PG.store.get('answer.targetCost', {}) || {};
        const t = tc[o.gcid] = tc[o.gcid] || { name: o.name, energy: 0, q: 0, tiles: 0 };
        t.name = o.name || t.name; t.energy += spent; t.q++; t.tiles += mine ? 1 : 0;
        PG.store.set('answer.targetCost', tc);
      }
      if (mine) {
        c.tiles++; S.hexFails.delete(hk); if (o.kind === 'attack' && S.target.hex && keyOf(S.target.hex[0], S.target.hex[1]) === hk) S.target.hex = null;
        try { PG.map.applyLocal(o.hex[0], o.hex[1], minePatch()); } catch (e) { /* 沒有地圖模型 */ }
        PG.log.info('拿下 (' + hk + ')');
        PG.bus.emit('tile:captured', { hex: o.hex, kind: o.kind, gcid: o.gcid, at, energy: spent });
      } else {
        const n = (S.hexFails.get(hk) || 0) + 1; S.hexFails.set(hk, n);
        PG.log.info('沒拿下 (' + hk + ')，第 ' + n + ' 次');
        if (n >= num('answer.sameHexMaxFails', 3)) {
          S.badHex.set(hk, Date.now()); S.hexFails.delete(hk);
          if (S.target.hex && keyOf(S.target.hex[0], S.target.hex[1]) === hk) S.target.hex = null;
          PG.log.info('(' + hk + ') 連續 ' + n + ' 次沒拿下，先跳過 10 分鐘');
        }
        PG.bus.emit('tile:missed', { hex: o.hex, kind: o.kind, gcid: o.gcid, at, energy: spent });
      }
    }
    refresh();
  }

  // ============ 彈窗、結果畫面 ============
  function closePopups() {
    const b = $$(SEL.adClose).find(e => U.visible(e) && !untouchable(e));
    if (!b) return 0;
    b.click(); return 1;
  }
  async function dismissResults(ctx, alive) {
    for (let i = 0; i < 8 && alive(); i++) {
      await ctx.sleep(400);
      const n = closePopups();
      const res = $$(SEL.resultScreen).find(e => U.visible(e) && !untouchable(e));
      if (res) { const r = res.getBoundingClientRect(); U.fire(res, r.x + r.width / 2, r.y + r.height / 2); continue; }
      if (!n && !$$(SEL.questionModal).some(U.visible)) break;
    }
  }
  async function ackLowEnergy(ctx) {
    for (let i = 0; i < 8; i++) {
      const b = $$(SEL.msgBtn).find(x => (x.innerText || '').trim() === '我瞭解了' && U.visible(x) && !untouchable(x));
      if (!b) break; b.click(); await ctx.sleep(500);
    }
  }

  // ============ 主迴圈（工作者 'answer'，持有 answer 鎖） ============
  function stopWith(msg, opt) {
    const keepArmed = !!(opt && opt.keepArmed);
    status(msg); PG.log.warn(msg); beep();
    S.stopReq = { msg, keepArmed };
    PG.bus.emit('answer:stopped', { reason: msg, keepArmed, manual: false, at: Date.now() });
    try { PG.sched.stop('answer'); } catch (e) { /* 排程器不在 */ }
  }
  async function loop(ctx, alive) {
    let fails = 0;
    const maxFails = () => num('answer.maxFails', 3);
    while (alive()) {
      try {
        const pz = PG.limiter && PG.limiter.paused ? PG.limiter.paused() : 0;
        if (pz > 0) { status('伺服器限速，' + Math.ceil(pz / 1000) + ' 秒後繼續'); await ctx.sleep(Math.min(pz, 1000)); continue; }
        if (captchaShown()) { stopWith('出現驗證碼！請自己完成，完成後按「開始」'); break; }
        if (lowEnergyShown()) { await ackLowEnergy(ctx); stopWith('能量不夠（剩 ' + energy() + '），已停止', { keepArmed: true }); break; }

        if (S.current && S.detailSeq !== S.current.seq) {
          S.current = null; status('收尾中…');
          await dismissResults(ctx, alive); await settle(ctx, alive);
          const lo = num('answer.waitMinMs', 500), hi = Math.max(lo, num('answer.waitMaxMs', 1000));
          const w = U.rand(lo, hi); status('休息 ' + (w / 1000).toFixed(1) + ' 秒'); await ctx.sleep(w);
          fails = 0; continue;
        }
        const q = readQuestion();
        if (q) {
          const sig = q.qText + '|' + q.opts.join('|');
          if (!S.current || S.current.sig !== sig) { S.current = { sig, seq: S.detailSeq }; await suggest(q, alive); }
          fails = 0; await ctx.sleep(300); continue;
        }
        if (S.current) {
          const seq = S.current.seq;
          await waitAlive(() => S.detailSeq !== seq, 1500, alive);
          if (S.detailSeq !== seq) continue;
          S.current = null; await dismissResults(ctx, alive); await settle(ctx, alive);
        }
        if (closePopups()) { await ctx.sleep(400); continue; }
        const e = energy();
        if (e !== null && e < num('answer.minEnergy', 15)) { stopWith('體力剩 ' + e + '，已停止', { keepArmed: true }); break; }

        status('找下一題…（體力 ' + (e === null ? '未知' : e) + '）');
        const ok = await openNext(ctx, alive);
        if (!alive()) break;
        const o0 = S.opened;
        const opened = ok && await waitAlive(() => readQuestion() || lowEnergyShown() || monsterMsgEl(), 4000, alive);
        if (opened && !readQuestion() && monsterMsgEl()) { S.opened = null; handleMonsterMsg(o0); await ctx.sleep(600); continue; }
        if (opened && lowEnergyShown()) continue;
        if (!opened) {
          S.opened = null; if (!alive()) break;
          fails++; PG.log.info('沒有開到題目（第 ' + fails + ' 次）');
          if (fails >= maxFails()) { stopWith('連續 ' + fails + ' 次開不到題目，已停止'); break; }
          await ctx.sleep(1500 * fails);
        } else fails = 0;
      } catch (e) {
        if (!alive() || e.code === 'stopped') break;
        if (e.code === 'captcha') { stopWith('出現驗證碼！請自己完成，完成後按「開始」'); break; }
        fails++; PG.log.warn('答題錯誤：' + (e.message || e));
        if (fails >= maxFails()) { stopWith('連續出錯（' + (e.message || e) + '），已停止'); break; }
        await ctx.sleep(2000 * fails);
      }
    }
  }
  async function run(ctx) {
    load();
    while (S.loopActive && ctx.alive()) await ctx.sleep(100); // 舊迴圈還在收尾
    if (!ctx.alive()) return;
    S.loopActive = true; S.stopReq = null;
    let tok = null, own = false;
    try {
      if (ctx.token && typeof ctx.token.alive === 'function' && ctx.token.alive()) tok = ctx.token;
      else {
        status('等待地圖控制權…');
        const p = Promise.resolve(PG.lock('answer').acquire('answer'));
        let got = null; p.then(t => { got = t; }, () => {});
        while (!got && ctx.alive()) await ctx.sleep(100);
        if (!got) { p.then(t => { try { t && t.release(); } catch (e) { /* 已釋放 */ } }, () => {}); return; }
        tok = got; own = true;
      }
      S.tok = tok;
      const alive = () => ctx.alive() && tok.alive() && !S.stopReq;
      PG.log.info('開始答題（' + (S.mode === 'attack' ? '攻擊目標' : '擴張野地') + '）');
      status('答題中'); refresh();
      await loop(ctx, alive);
    } finally {
      S.loopActive = false; S.tok = null; S.current = null;
      if (own && tok) { try { tok.release(); } catch (e) { /* 已釋放 */ } }
      refresh();
    }
  }
  // 公告／活動彈出視窗：只按廣告視窗右上角的 ✕；答題中或有題目時不動（答題流程自己會處理）
  function closeAds() {
    if (S.loopActive || running()) return 0;
    if ($$(SEL.questionModal).some(U.visible) || $$(SEL.choiceBtn).some(U.visible)) return 0;
    let n = 0;
    for (let i = 0; i < 6; i++) {
      const b = $$(SEL.adPopupClose).find(e => U.visible(e) && !untouchable(e));
      if (!b) break; b.click(); n++;
    }
    if (n) PG.log.info('關掉 ' + n + ' 個公告視窗');
    return n;
  }
  PG.sched.register({ name: 'adClose', label: '關公告視窗', intervalMs: 4000, run: () => { closeAds(); }, enabledByDefault: true, needsAnswerLock: false });
  PG.sched.register({ name: 'answer', label: '答題', intervalMs: 0, run, enabledByDefault: false, needsAnswerLock: true });

  // ============ 對外介面 ============
  function running() {
    if (S.loopActive) return true;
    try { const s = PG.sched.status().find(w => w.name === 'answer'); return !!(s && s.running); } catch (e) { return false; }
  }
  function start() {
    load(); S.stopReq = null;
    const r = PG.sched.start('answer'); setTimeout(refresh, 0); return r;
  }
  function stop(opt) {
    const keepArmed = !!(opt && opt.keepArmed);
    S.stopReq = { msg: '停止', keepArmed, manual: true };
    const r = PG.sched.stop('answer');
    PG.log.info('停止答題'); status('已停止');
    PG.bus.emit('answer:stopped', { reason: '手動停止', keepArmed, manual: true, at: Date.now() });
    setTimeout(refresh, 0); return r;
  }
  function setMode(m) {
    const v = m === 'attack' ? 'attack' : 'expand';
    if (S.mode === v) return;
    S.mode = v; if (cfg('answer.openMode') !== v) PG.cfg.set('answer.openMode', v);
    PG.log.info('模式：' + (v === 'attack' ? '攻擊目標' : '擴張野地')); refresh();
  }
  function setTarget(gcid, name) {
    if (gcid === '' || gcid == null) { clearTarget(); PG.log.info('目標：自動挑最划算'); refresh(); return; }
    let nm = name || null, sample = null;
    const v = neighborList().find(n => String(n.gcid) === String(gcid));
    if (v) { nm = nm || v.name || null; sample = toXY(v.sample); }
    Object.assign(S.target, { gcid: v ? v.gcid : gcid, name: nm, sample, hex: null, spike: false, nb: null, manual: true, island: false });
    S.tried.delete(S.target.gcid);
    if (S.mode !== 'attack') setMode('attack');
    PG.log.info('目標：' + (nm || gcid) + (v && v.dangerous ? '（你手動選了「不要惹」的對象）' : '')); refresh();
  }
  function stats() {
    const s = S.stats, cp = c => ({ energy: c.energy, q: c.q, tiles: c.tiles });
    return { answered: s.answered, correct: s.correct, wrong: s.wrong, unknown: s.unknown, fromBank: s.fromBank, asked: s.asked, vision: s.vision,
      opened: s.opened, spikes: s.spikes, cost: { attack: cp(s.cost.attack), wild: cp(s.cost.wild), train: cp(s.cost.train) },
      bank: Bank.size(), legacyBank: Bank.legacySize(), wrongBook: WrongBook.list.length };
  }
  const perTile = c => c.tiles ? Math.round(c.energy / c.tiles) + ' 體力／' + (c.q / c.tiles).toFixed(1) + ' 題' : '—';
  function statsText() {
    const s = S.stats, rate = s.correct + s.wrong ? Math.round(s.correct * 100 / (s.correct + s.wrong)) + '%' : '—';
    return '題庫 ' + Bank.size() + '（舊 ' + Bank.legacySize() + '）題｜作答 ' + s.answered + '｜對 ' + s.correct + '／錯 ' + s.wrong +
      '｜正確率 ' + rate + '｜錯題本 ' + WrongBook.list.length + '｜題庫命中 ' + s.fromBank + '｜問 AI ' + s.asked +
      '｜每格成本：攻擊 ' + perTile(s.cost.attack) + '、野地 ' + perTile(s.cost.wild) + '｜訓練 ' + s.cost.train.q + ' 題' +
      (s.spikes ? '｜尖角 ' + s.spikes + ' 次' : '') + (S.mode === 'attack' && (S.target.name || S.target.gcid) ? '｜目標 ' + (S.target.name || S.target.gcid) : '');
  }

  // ============ 面板 ============
  function neighborList() {
    try { if (PG.intel && typeof PG.intel.neighbors === 'function') { const l = PG.intel.neighbors(); if (Array.isArray(l) && l.length) return l.map(normNb); } } catch (e) { /* 沒有情報 */ }
    return S.neighbors;
  }
  function normNb(v) { return Object.assign({}, v, { gcid: v.gcid != null ? v.gcid : v.g }); }
  function nbLabel(v) {
    try { if (PG.intel && typeof PG.intel.label === 'function') { const l = PG.intel.label(v); if (l) return l; } } catch (e) { /* 用簡單的 */ }
    return (v.name || v.gcid) + (v.tiles != null ? '（' + v.tiles + ' 格）' : '');
  }
  const E = (tag, attrs, kids) => U.el(tag, attrs || {}, kids || []);
  function fillTargets(sel) {
    const list = neighborList();
    const sig = list.map(v => v.gcid + ':' + nbLabel(v)).join('|') + '#' + S.target.gcid;
    if (sel.__pgSig === sig) return; sel.__pgSig = sig;
    while (sel.firstChild) sel.removeChild(sel.firstChild);
    sel.appendChild(E('option', { value: '', text: '（自動挑最划算）' }));
    for (const v of list) sel.appendChild(E('option', { value: String(v.gcid), text: nbLabel(v) }));
    if (S.target.gcid && !list.some(v => String(v.gcid) === String(S.target.gcid))) sel.appendChild(E('option', { value: String(S.target.gcid), text: S.target.name || String(S.target.gcid) }));
    sel.value = S.target.gcid && S.target.manual ? String(S.target.gcid) : '';
  }
  // 開始／停止、模式、目標：主控頁與「答題」分頁都可以嵌入
  // opt.go === false：不放開始／停止按鈕（主控頁已經有）
  function controls(container, opt) {
    load();
    const withGo = !(opt && opt.go === false);
    const btn = E('button', { text: running() ? '停止答題' : '開始答題', 'data-pg-answer': 'go' });
    btn.addEventListener('click', () => { if (running()) stop(); else start(); });
    const mode = E('select', { 'data-pg-answer': 'mode', style: 'font-size:12px;color:#111;background:#fff' },
      [E('option', { value: 'expand', text: '擴張野地' }), E('option', { value: 'attack', text: '攻擊目標' })]);
    mode.value = S.mode;
    mode.addEventListener('change', () => setMode(mode.value));
    const tgt = E('select', { 'data-pg-answer': 'target', style: 'font-size:12px;max-width:180px;color:#111;background:#fff' });
    fillTargets(tgt);
    tgt.addEventListener('change', () => setTarget(tgt.value || null));
    const row = E('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:6px' }, withGo ? [btn, mode, tgt] : [mode, tgt]);
    if (container) container.appendChild(row);
    S.widgets.push({ btn, mode, tgt });
    return row;
  }
  function checkbox(label, get, set) {
    const box = E('input', { type: 'checkbox' }); box.checked = !!get();
    box.addEventListener('change', () => set(box.checked));
    return E('label', { style: 'cursor:pointer;margin-right:10px' }, [box, E('span', { text: ' ' + label })]);
  }
  function renderTab(box) {
    load();
    controls(box);
    box.appendChild(E('div', { style: 'margin-bottom:6px;font-size:12px' }, [
      checkbox('緊密擴張', () => cfg('answer.compact', true), v => { PG.cfg.set('answer.compact', v); S.target.hex = null; PG.log.info('緊密擴張：' + (v ? '開' : '關')); }),
      checkbox('允許尖角', () => cfg('answer.allowSpike', true), v => { PG.cfg.set('answer.allowSpike', v); }),
      checkbox('攻擊題思考模式', () => cfg('answer.attackAiMode', 'brief') === 'think', v => { PG.cfg.set('answer.attackAiMode', v ? 'think' : 'brief'); PG.log.info('攻擊題 AI：' + (v ? '思考模式（約 1～2 分鐘）' : '簡短模式')); }),
      checkbox('提示音', () => cfg('answer.beep', true), v => PG.cfg.set('answer.beep', v)),
    ]));
    const ai = E('select', { style: 'font-size:12px;color:#111;background:#fff' }, [
      E('option', { value: 'brief', text: '簡短推理（約 2～4 秒）' }), E('option', { value: 'think', text: '長篇思考（約 1～2 分鐘）' }), E('option', { value: 'direct', text: '只給答案（最快）' })]);
    ai.value = cfg('answer.aiMode', 'brief');
    ai.addEventListener('change', () => PG.cfg.set('answer.aiMode', ai.value));
    box.appendChild(E('div', { style: 'margin-bottom:6px;font-size:12px' }, [E('span', { text: '一般題 AI 模式：' }), ai]));
    if (PG.ollama && typeof PG.ollama.models === 'function') {
      const cur = PG.ollama.status().model;
      const sel = E('select', { 'data-pg-answer': 'model', style: 'font-size:12px;max-width:200px;color:#111;background:#fff' }, [E('option', { value: cur, text: cur })]);
      sel.value = cur;
      const note = E('span', { style: 'margin-left:6px;color:#c62828' });
      sel.addEventListener('change', () => { PG.ollama.setModel(sel.value); note.textContent = ''; });
      PG.ollama.models().then(list => {
        const names = [...new Set([cur, ...list])];
        while (sel.firstChild) sel.removeChild(sel.firstChild);
        names.forEach(n => sel.appendChild(E('option', { value: n, text: n + (list.includes(n) ? '' : '（不存在）') })));
        sel.value = cur;
        if (!list.includes(cur)) note.textContent = '這個模型不在 Ollama 裡，請換一個';
      }).catch(e => { note.textContent = String(e.message || e).slice(0, 120); });
      box.appendChild(E('div', { style: 'margin-bottom:6px;font-size:12px' }, [E('span', { text: '文字 AI 模型：' }), sel, note]));
    }
    const exWrong = E('button', { text: '匯出錯題本' }); exWrong.addEventListener('click', () => WrongBook.exportFile());
    const exBank = E('button', { text: '匯出題庫' }); exBank.addEventListener('click', () => Bank.exportFile());
    const file = E('input', { type: 'file', accept: '.json', style: 'display:none' });
    file.addEventListener('change', () => {
      const f = file.files && file.files[0]; if (!f) return;
      const fr = new FileReader();
      fr.onload = () => { try { Bank.importText(String(fr.result)); } catch (e) { PG.log.warn('匯入題庫失敗：' + e.message); } };
      fr.readAsText(f);
    });
    const imp = E('button', { text: '匯入題庫' }); imp.addEventListener('click', () => file.click());
    box.appendChild(E('div', { style: 'display:flex;gap:6px;margin-bottom:6px' }, [exWrong, exBank, imp, file]));
    const st = Meta.idStability();
    box.appendChild(E('div', { 'data-pg-answer': 'info', style: 'font-size:12px;opacity:.85', text: statsText() }));
    box.appendChild(E('div', { style: 'font-size:11px;opacity:.7', text: '題目編號觀察：重複出現 ' + st.rep + ' 題，question.id 不變 ' + st.qidSame + '、q_info_id 不變 ' + st.infoSame +
      '｜框色：綠＝題庫、黃＝舊題庫（請確認）、藍＝文字 AI、紫＝看圖 AI。選項與送出請自己按。' }));
  }
  let refreshTimer = null;
  function refresh() {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      try { PG.ui.info('stats', statsText()); } catch (e) { /* 面板未建立 */ }
      S.widgets = S.widgets.filter(w => w.btn.isConnected);
      const on = running();
      for (const w of S.widgets) {
        w.btn.textContent = on ? '停止答題' : '開始答題';
        if (w.mode.value !== S.mode) w.mode.value = S.mode;
        fillTargets(w.tgt);
      }
      try { for (const el of document.querySelectorAll('[data-pg-answer="info"]')) el.textContent = statsText(); } catch (e) { /* 沒有分頁 */ }
    }, 50);
  }
  try { PG.ui.addTab('answer', '答題', renderTab); } catch (e) { /* 面板未建立 */ }
  // 主控頁：模式與目標選單（開始／停止按鈕由主控頁自己提供）
  try { if (typeof PG.ui.addSection === 'function') PG.ui.addSection('answer', box => controls(box, { go: false }), 10); } catch (e) { /* 面板未建立 */ }

  S.unsubs.push(PG.bus.on('net:detail', onDetail));
  S.unsubs.push(PG.bus.on('intel:updated', d => { if (d && Array.isArray(d.neighbors)) S.neighbors = d.neighbors.map(normNb); refresh(); }));
  S.unsubs.push(PG.bus.on('cfg', d => {
    if (!d) return;
    if ((d.path === 'answer.openMode' || d.path === 'answer.mode') && (d.value === 'attack' || d.value === 'expand') && d.value !== S.mode) { S.mode = d.value; refresh(); }
  }));
  function dispose() {
    document.removeEventListener('click', onPick, true);
    for (const u of S.unsubs) { try { typeof u === 'function' && u(); } catch (e) { /* 已移除 */ } }
    S.unsubs = [];
  }
  if (Array.isArray(PG._cleanups)) PG._cleanups.push(dispose);

  return {
    start, stop, running, setMode, mode: () => S.mode, setTarget, target: () => Object.assign({}, S.target), stats, statsText,
    wrongBook: () => WrongBook.list.slice(), exportWrongBook: () => WrongBook.exportFile(), wrongBookText: () => WrongBook.text(),
    bankSize: () => Bank.size(), legacyBankSize: () => Bank.legacySize(), exportBank: () => Bank.exportFile(), importBank: t => Bank.importText(t),
    lookup: q => Bank.lookup(q), targetCost: () => PG.store.get('answer.targetCost', {}) || {}, idStability: () => Meta.idStability(),
    readQuestion, controls, render: renderTab, dispose, onDetail, closeAds,
    _t: { S, Bank, Meta, WrongBook, snapshot, rankByShape, pickWild, pickTargetHex, settle, spriteIsMine, load, untouchable },
  };
})();

// ===== 32-ollama.js =====
// ============ PG.ollama：本地文字 AI（只回傳建議字母，標示由答題工作者負責） ============
PG.cfg.defaults({
  'ollama.url': 'http://localhost:11434',
  'ollama.model': 'q35-9b:latest',
  'ollama.timeoutMs': 180000,
});

PG.ollama = (() => {
  // 簡短／只給答案：用 Ollama 的 think:false 關掉思考（q35-9b 不理會 /no_think，只認這個參數）。
  // 模型不支援 think 參數時，改在提示詞加 /no_think 再試一次。
  const PROMPTS = {
    brief: { sys: '你是台灣國小考題作答助手。先用一到兩行寫出關鍵算式或理由（要簡短），最後一行固定寫「答案：字母」。', max: 300, think: false },
    think: { sys: '你是台灣國小考題作答助手。仔細想清楚後，最後一行固定寫「答案：字母」。', max: 4096, think: null },
    direct: { sys: '你是台灣國小考題作答助手。只輸出「答案：字母」，不要其他文字。', max: 20, think: false },
  };
  const S = { noThinkParam: {}, fallback: null, warned: {}, lastError: '', models: null, modelsAt: 0 };
  const DEFAULT_MODEL = 'q35-9b:latest';
  const base = () => String(PG.cfg.get('ollama.url') || 'http://localhost:11434').replace(/\/+$/, '');
  const model = () => String(PG.cfg.get('ollama.model') || DEFAULT_MODEL).trim();
  const ORIGIN_CMD = 'launchctl setenv OLLAMA_ORIGINS "https://www.pagamo.org,https://pagamo.org"';
  const visionModel = () => String(PG.cfg.get('vision.model') || '').trim();

  function parse(content) {
    const after = String(content || '').split('</think>').pop().trim();
    const m = after.match(/答案[:：]\s*([A-H])/);
    const letter = m ? m[1] : ((after.match(/[A-H]/g) || []).pop() || null);
    const reason = after.replace(/答案[:：]\s*[A-H][\s\S]*$/, '').trim().slice(0, 120);
    return { letter, reason };
  }

  // fetch 失敗時分辨：Ollama 沒開，還是 Ollama 擋掉了 PaGamO 網頁
  async function diagnose() {
    try { await fetch(base() + '/api/tags', { mode: 'no-cors' }); return 'origin'; } catch (e) { return 'down'; }
  }
  function netError(kind) {
    const msg = kind === 'origin'
      ? 'Ollama 擋掉了 PaGamO 網頁。請在 Mac 終端機執行：' + ORIGIN_CMD + '，再完全結束並重開 Ollama'
      : 'Ollama 沒有開（連不到 ' + base() + '），請打開 Ollama';
    const e = new Error(msg); e.code = 'ollama-' + kind; return e;
  }

  async function post(path, body, signal) {
    let r;
    try {
      r = await fetch(base() + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) });
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      throw netError(await diagnose());
    }
    let j = null; try { j = await r.json(); } catch (e) { /* 不是 JSON */ }
    return { status: r.status, ok: r.ok, j: j || {} };
  }

  // 已安裝的模型（1 分鐘快取）
  async function models(force) {
    if (!force && S.models && Date.now() - S.modelsAt < 60000) return S.models;
    let r;
    try { r = await fetch(base() + '/api/tags'); } catch (e) { throw netError(await diagnose()); }
    const j = await r.json();
    S.models = ((j && j.models) || []).map(m => m.name).filter(Boolean);
    S.modelsAt = Date.now();
    return S.models;
  }
  const textModels = list => list.filter(n => n !== visionModel() && !/embed/i.test(n));

  async function chat(name, p, qText, optLines, signal) {
    const useParam = p.think === false && !S.noThinkParam[name];
    const tail = p.think === false && !useParam ? ' /no_think' : '';
    const body = { model: name, stream: false, options: { temperature: 0, num_predict: p.max },
      messages: [{ role: 'system', content: (tail ? '/no_think ' : '') + p.sys }, { role: 'user', content: '題目：' + qText + '\n' + (optLines || []).join('\n') + tail }] };
    if (useParam) body.think = false;
    const r = await post('/api/chat', body, signal);
    const er = String(r.j.error || '');
    if (useParam && !r.ok && /think/i.test(er)) { S.noThinkParam[name] = true; return chat(name, p, qText, optLines, signal); }
    return r;
  }

  // 回傳 { letter, reason, ms, model }；失敗會丟錯（呼叫端顯示「請自己作答」）
  async function ask(qText, optLines, mode) {
    const p = PROMPTS[mode] || PROMPTS[PG.cfg.get('answer.aiMode')] || PROMPTS.brief;
    return PG.limiter.run('ollama', async () => {
      const t0 = Date.now();
      const ctrl = new AbortController();
      const timeout = Number(PG.cfg.get('ollama.timeoutMs')) || 180000;
      const t = setTimeout(() => ctrl.abort(), timeout);
      try {
        let name = S.fallback && S.fallback.from === model() ? S.fallback.to : model();
        let r = await chat(name, p, qText, optLines, ctrl.signal);
        if (r.status === 404 || /not found/i.test(String(r.j.error || ''))) {
          // 設定的模型不存在：改用第一個已安裝的文字模型
          const list = textModels(await models(true));
          const alt = list.find(n => n !== name);
          if (!alt) throw new Error('找不到模型「' + name + '」，Ollama 裡也沒有其他文字模型');
          S.fallback = { from: model(), to: alt };
          if (!S.warned[name]) { S.warned[name] = 1; PG.log.warn('找不到模型「' + name + '」，暫時改用「' + alt + '」（可在「答題」分頁換模型）'); }
          name = alt;
          r = await chat(name, p, qText, optLines, ctrl.signal);
        }
        if (!r.ok || r.j.error) throw new Error('Ollama｜' + (r.j.error || 'HTTP ' + r.status));
        S.lastError = '';
        return Object.assign(parse(r.j.message && r.j.message.content), { ms: Date.now() - t0, model: name });
      } catch (e) {
        if (e && e.name === 'AbortError') e = new Error('Ollama 超過 ' + Math.round(timeout / 1000) + ' 秒沒有回應');
        S.lastError = e.message || String(e);
        throw e;
      } finally { clearTimeout(t); }
    });
  }

  function setModel(name) {
    name = String(name || '').trim(); if (!name) return;
    PG.cfg.set('ollama.model', name); S.fallback = null;
    PG.log.info('文字 AI 模型：' + name);
  }
  const status = () => ({ model: model(), using: S.fallback && S.fallback.from === model() ? S.fallback.to : model(), lastError: S.lastError });

  return { ask, parse, PROMPTS, models, setModel, status, ORIGIN_CMD, _t: { S, textModels } };
})();

// ===== 34-vision.js =====
// ============ PG.vision：圖片題（看圖 AI 建議，只畫紫框，不代替使用者作答） ============
PG.cfg.defaults({ 'vision.model': 'gemma3:4b', 'vision.url': 'http://localhost:11434' });

PG.vision = (() => {
  const RECHECK_MS = 10 * 60 * 1000;
  const MAX_SIDE = 768;
  const COLOR = '#6a1b9a';
  const LABEL = '看圖 AI 建議';
  const SEL_Q = '[class*=QuestionContent-question-content]';
  let cache = { at: 0, ok: false, model: null, msg: '尚未檢查看圖模型' };
  let checking = null;
  let ui = null; // 目前畫面上的元素（分頁重繪時更新）

  const base = () => String(PG.cfg.get('vision.url') || 'http://localhost:11434').replace(/\/+$/, '');
  const model = () => String(PG.cfg.get('vision.model') || 'gemma3:4b').trim();
  const installHint = m => '請在 Mac 終端機執行 ollama pull ' + (m || 'gemma3:4b');

  async function ollamaJson(path, body, timeoutMs) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs || 8000);
    try {
      const r = await fetch(base() + path, body === undefined ? { signal: ac.signal } : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal,
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }

  const sameModel = (a, m) => a === m || a === m + ':latest' || (m.endsWith(':latest') && a === m.slice(0, -7));

  async function check() {
    const m = model();
    let res;
    try {
      const tags = await ollamaJson('/api/tags');
      const names = ((tags && tags.models) || []).map(x => x.name || x.model || '');
      const hit = names.find(n => sameModel(n, m));
      if (!hit) res = { ok: false, msg: '未安裝看圖模型：' + installHint(m) };
      else {
        const show = await ollamaJson('/api/show', { model: hit });
        const caps = (show && show.capabilities) || [];
        res = caps.includes('vision')
          ? { ok: true, msg: '看圖模型 ' + hit + ' 可以使用', model: hit }
          : { ok: false, msg: '模型 ' + hit + ' 不能看圖：請改用 gemma3:4b 或 qwen2.5vl:3b（' + installHint('gemma3:4b') + '）' };
      }
    } catch (e) {
      res = { ok: false, msg: '連不到 Ollama（' + (e && e.name === 'AbortError' ? '逾時' : (e && e.message) || '錯誤') + '），請確認 Ollama 已開啟' };
    }
    cache = { at: Date.now(), ok: res.ok, model: res.model || null, msg: res.msg };
    paint();
    return cache.ok;
  }

  // 有快取就用快取（10 分鐘重新檢查一次）；force 立刻重新檢查
  async function available(force) {
    if (!force && cache.at && Date.now() - cache.at < RECHECK_MS) return cache.ok;
    if (!checking) checking = check().finally(() => { checking = null; });
    return checking;
  }
  const status = () => cache.msg;

  // ---------- 圖片 → base64 ----------
  const waitLoad = img => (img.complete && img.naturalWidth) ? Promise.resolve(true) : new Promise(res => {
    const done = ok => { clearTimeout(t); img.removeEventListener('load', on); img.removeEventListener('error', off); res(ok); };
    const on = () => done(true), off = () => done(false);
    const t = setTimeout(() => done(!!img.naturalWidth), 3000);
    img.addEventListener('load', on); img.addEventListener('error', off);
  });

  function drawScaled(src, w, h) {
    if (!w || !h) return null;
    const k = Math.min(1, MAX_SIDE / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.9); // 被跨網域污染時這裡會丟錯
  }

  const blobToDataUrl = blob => new Promise((res, rej) => {
    const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => rej(fr.error); fr.readAsDataURL(blob);
  });

  function isGameHost(url) {
    try { return /(^|\.)pagamo\.org$/i.test(new URL(url, location.href).hostname); } catch (e) { return false; }
  }

  async function viaFetch(src) {
    const r = await fetch(src, { mode: 'cors', credentials: 'omit' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const blob = await r.blob();
    try {
      const bmp = await createImageBitmap(blob);
      try { return drawScaled(bmp, bmp.width, bmp.height); } finally { if (bmp.close) bmp.close(); }
    } catch (e) {
      return blobToDataUrl(blob); // 無法解碼縮圖時（例如 SVG）直接送原檔
    }
  }

  async function viaCanvas(img) {
    if (!(await waitLoad(img))) return null;
    return drawScaled(img, img.naturalWidth, img.naturalHeight);
  }

  async function imgToBase64(img) {
    const src = img.currentSrc || img.src;
    if (!src) return null;
    let url = null;
    // 遊戲網域的圖片：不另外發請求（遊戲請求一律經 limiter），同源圖片畫到 canvas 不會被污染
    if (!/^data:/i.test(src) && !isGameHost(src)) { try { url = await viaFetch(src); } catch (e) { url = null; } }
    if (!url) { try { url = await viaCanvas(img); } catch (e) { url = null; } } // 被污染就放棄這張
    if (!url) return null;
    const i = url.indexOf(',');
    return i >= 0 ? url.slice(i + 1) : null;
  }

  // ---------- 題目 ----------
  function questionRoot(q) { return (q.modal && q.modal.querySelector(SEL_Q)) || null; }

  function collectImages(q) {
    const out = [], seen = new Set();
    const add = (img, where) => { if (img && img.tagName === 'IMG' && !seen.has(img)) { seen.add(img); out.push({ img, where }); } };
    const qr = questionRoot(q);
    if (qr) qr.querySelectorAll('img').forEach(i => add(i, '題目'));
    (q.btns || []).forEach((b, k) => b.querySelectorAll('img').forEach(i => add(i, '選項 ' + String.fromCharCode(65 + k))));
    (q.imgs || []).forEach(i => { if (i && i.tagName === 'IMG') add(i, '題目'); });
    return out;
  }

  function signature(q) {
    const qr = questionRoot(q);
    const imgs = q.modal ? [...q.modal.querySelectorAll('img')].map(i => i.getAttribute('src') || '').join('|') : '';
    return [(qr ? qr.textContent : '') || '', (q.btns || []).map(b => b.textContent || '').join('|'), imgs].join('#');
  }

  function stillSame(q, sig) {
    if (!q.modal || !q.modal.isConnected) return false;
    if (q.modal.matches && !q.modal.matches('.ReactModal__Content--after-open')) return false;
    if ((q.btns || []).some(b => !b.isConnected || !q.modal.contains(b))) return false;
    return signature(q) === sig;
  }

  function parseAnswer(text, n) {
    const s = String(text || '').trim();
    const max = String.fromCharCode(64 + Math.max(1, Math.min(n || 4, 8)));
    const re = new RegExp('答案\\s*[:：]?\\s*[（(]?\\s*([A-' + max + '])', 'gi');
    let m, letter = null;
    while ((m = re.exec(s))) letter = m[1].toUpperCase();
    if (!letter) {
      const last = s.split('\n').map(x => x.trim()).filter(Boolean).pop() || '';
      const m2 = last.match(new RegExp('^[（(]?([A-' + max + '])[)）.．]?$', 'i'));
      if (m2) letter = m2[1].toUpperCase();
    }
    const reason = s.split('\n').map(x => x.trim()).filter(x => x && !/答案\s*[:：]/.test(x)).join(' ').replace(/\s+/g, ' ').slice(0, 120);
    return { letter, reason };
  }

  function buildPrompt(q, labels) {
    const opts = (q.opts || []).map((o, i) => String.fromCharCode(65 + i) + '. ' + (String(o || '').trim() || '（見圖）'));
    const pics = labels.map((w, i) => '第 ' + (i + 1) + ' 張圖是' + w + '的圖').join('；');
    return [
      '請看圖回答下面這一題選擇題。',
      '題目：' + (String(q.qText || '').trim() || '（見圖）'),
      '選項：', ...opts,
      '附圖說明：' + pics + '。',
      '請用繁體中文，先用一到兩行簡短說明理由，最後一行只寫「答案：字母」。',
    ].join('\n');
  }

  function mark(btn) {
    btn.style.outline = '4px solid ' + COLOR;
    btn.style.outlineOffset = '2px';
    btn.title = LABEL;
    btn.dataset.pgHelperLabel = LABEL;
  }

  // 只標紫框、不點選。回傳 {letter, reason} 或 null。
  async function suggest(q) {
    if (!q || !q.modal || !(q.btns || []).length) return null;
    const sig = signature(q);
    if (!(await available())) { PG.log.status(status()); return null; }
    const items = collectImages(q);
    if (!items.length) { PG.log.status('這題沒有找到圖片，請自己作答'); return null; }
    PG.log.status('讀取題目圖片中…');
    const images = [], labels = [];
    for (const it of items) {
      const b64 = await imgToBase64(it.img);
      if (b64) { images.push(b64); labels.push(it.where); }
    }
    if (!images.length) { PG.log.status('圖片讀不到（跨網域限制），請自己作答'); return null; }
    if (!stillSame(q, sig)) return null;
    PG.log.status('看圖 AI 思考中（' + images.length + ' 張圖，可能要一分鐘）…');
    const useModel = cache.model || model();
    let text;
    try {
      text = await PG.limiter.run('ollama', async () => {
        const j = await ollamaJson('/api/chat', {
          model: useModel, stream: false, options: { temperature: 0.1 },
          messages: [
            { role: 'system', content: '你是細心的學科老師，擅長看圖解題。回答一律用繁體中文。' },
            { role: 'user', content: buildPrompt(q, labels), images },
          ],
        }, 120000);
        return (j && j.message && j.message.content) || '';
      });
    } catch (e) {
      if (stillSame(q, sig)) PG.log.status('看圖 AI 失敗（' + (e && e.name === 'AbortError' ? '超過 120 秒' : (e && e.message) || '錯誤') + '），請自己作答');
      PG.log.warn('看圖 AI 錯誤：' + ((e && e.message) || e));
      return null;
    }
    if (!stillSame(q, sig)) return null; // 題目已換，不標
    const { letter, reason } = parseAnswer(text, q.btns.length);
    const i = letter ? letter.charCodeAt(0) - 65 : -1;
    if (i < 0 || !q.btns[i]) { PG.log.status('看圖 AI 沒給出答案，請自己作答'); return null; }
    mark(q.btns[i]);
    PG.log.status('看圖 AI 建議 ' + letter + '（紫框，請自己確認後作答）' + (reason ? '｜' + reason : ''));
    return { letter, reason }; // 提示音由答題工作者負責
  }

  // ---------- 分頁 ----------
  function paint() {
    if (!ui || !ui.state.isConnected) return;
    ui.state.textContent = (cache.at ? (cache.ok ? '✅ ' : '❌ ') : '') + cache.msg;
    ui.state.style.color = cache.ok ? '#66bb6a' : '#ef5350';
  }

  function render(c) {
    const el = PG.util.el;
    const input = el('input', { id: 'pg4-vision-model', type: 'text', style: 'width:180px' });
    input.value = model();
    input.addEventListener('change', () => {
      const v = input.value.trim() || 'gemma3:4b';
      PG.cfg.set('vision.model', v); cache = { at: 0, ok: false, model: null, msg: '檢查中…' }; paint(); available(true);
    });
    const state = el('div', { id: 'pg4-vision-state', style: 'margin:6px 0' });
    const btn = el('button', { id: 'pg4-vision-test', type: 'button', text: '檢查看圖模型' });
    btn.addEventListener('click', async () => { btn.disabled = true; state.textContent = '檢查中…'; try { await available(true); } finally { btn.disabled = false; } });
    c.appendChild(el('div', { style: 'font-weight:bold;margin-bottom:4px', text: '圖片題：看圖 AI（只畫紫框建議，作答與送出仍由你自己）' }));
    c.appendChild(el('div', {}, ['模型名稱：', input, ' ', btn]));
    c.appendChild(state);
    c.appendChild(el('div', { style: 'color:#aaa', text: '安裝方法：' + installHint(model()) + '（約 3 GB；也可用 qwen2.5vl:3b）。16GB 的 Mac 一次只跑一個模型，看圖和文字 AI 會排隊。' }));
    ui = { state };
    paint();
    if (!cache.at) available();
  }

  PG.ui.addTab('vision', '看圖', render);

  return { available, status, suggest, _test: { parseAnswer, imgToBase64, collectImages, buildPrompt, reset() { cache = { at: 0, ok: false, model: null, msg: '尚未檢查看圖模型' }; } } };
})();

// ===== 40-intel.js =====
// PG.intel：鄰居情報（誰打過你、誰在擴張、誰不要惹、每格幾題、吃光要幾題、作息）
// 只用 PG.map 快照與 PG.api.hexInfo（經 limiter），不移動畫面、不點任何東西。
PG.intel = (() => {
  const A = PG.analysis;
  PG.cfg.defaults({
    'intel.avoidDangerous': true,
    'intel.frontSamples': 2,
    'intel.maxNeighbors': 15,
    'intel.activeWindowMs': 24 * 3600e3,
    'intel.activeGrowTiles': 2,
    'intel.dangerRatio': 0.3,
    'intel.minCostSamples': 3,
  });
  const K_HIST = 'intel.hist', K_COST = 'intel.cost', K_OWN = 'intel.ownTiles';
  const S = { hist: null, cost: null, list: [], at: 0, lastLost: 0, pending: null };

  function load() {
    if (S.hist) return;
    S.hist = PG.store.get(K_HIST, null);
    // 舊版（v3）與 v4.0 初版的活躍紀錄來自不完整的地圖，格數變化不可信：重設一次
    if (PG.store.get('intel.histV', 0) < 2) { S.hist = {}; PG.store.set(K_HIST, S.hist); PG.store.set('intel.histV', 2); PG.log.info('情報：重設鄰居活躍紀錄（舊紀錄來自不完整的地圖），之後每次完整掃描重新累積'); }
    S.cost = PG.store.get(K_COST, null);
    if (!S.cost) S.cost = PG.store.legacy('pgHelperTargetCost_v1') || {};
    if (!PG.store.get(K_OWN, null)) { const o = PG.store.legacy('pgHelperOwnTiles_v1'); if (o && o.coords) PG.store.set(K_OWN, o); }
  }
  function save() { PG.store.set(K_HIST, S.hist); PG.store.set(K_COST, S.cost); }

  // ---- 實測每格題數：開題記一題，拿下記一格 ----
  PG.bus.on('answer:opened', e => {
    if (!e || e.kind !== 'attack' || !e.gcid) { S.pending = null; return; }
    load();
    const c = S.cost[e.gcid] = S.cost[e.gcid] || { name: e.name || '', energy: 0, q: 0, tiles: 0 };
    if (e.name) c.name = e.name;
    c.q++; c.energy += 15;
    S.pending = { gcid: e.gcid, hex: e.hex, at: e.at || Date.now() };
    save();
  });
  PG.bus.on('tile:captured', e => {
    if (!e || e.kind !== 'attack') return;
    load();
    const g = e.gcid || (S.pending && S.pending.gcid); if (!g) return;
    const c = S.cost[g] = S.cost[g] || { name: '', energy: 0, q: 0, tiles: 0 };
    c.tiles++; S.pending = null; save();
  });
  PG.bus.on('tile:missed', e => { if (e && e.kind === 'attack') S.pending = null; });

  function mineCount(tiles) {
    let n = 0; for (const t of tiles.values()) if (t.self) n++;
    try { const me = PG.api.me && PG.api.me(); if (me && me.tiles > n) n = me.tiles; } catch (e) { /* 忽略 */ }
    return n;
  }

  // 同一時間只跑一次；跑的途中又被觸發就在結束後再跑一次
  function run(ctx) {
    if (S.p) { S.again = true; return S.p; }
    S.p = (async () => {
      try { do { S.again = false; await scan(ctx || { alive: () => true }); } while (S.again && (!ctx || ctx.alive())); }
      finally { S.p = null; }
    })();
    return S.p;
  }

  async function scan(ctx) {
    load();
    const tiles = PG.map.tiles;
    if (!tiles || !tiles.size) return;
    const now = Date.now(), mine = mineCount(tiles);
    if (!mine) return;
    // 地圖要讀到幾乎全部自己的格子，格數比較才有意義（否則「擴張」可能只是這次多看到幾格）
    let selfSeen = 0; for (const t of tiles.values()) if (t.self) selfSeen++;
    const total = Number(window.currentGc && currentGc.hex_occu) || 0;
    const full = !total || selfSeen >= 0.95 * total;
    S.coverage = { selfSeen, total, full };
    // 誰打過你：上次自己的格子現在屬於誰
    const prev = PG.store.get(K_OWN, null);
    let { hits, lost } = A.lostTiles(prev && prev.coords, tiles);
    if (!full) { hits = {}; lost = 0; }
    S.lastLost = lost;
    if (full) PG.store.set(K_OWN, { t: now, coords: [...tiles.values()].filter(t => t.self).map(t => A.key(t.x, t.y)) });

    const summ = A.neighborsSummary(tiles).slice(0, PG.cfg.get('intel.maxNeighbors') || 15);
    const nSamples = Math.max(1, PG.cfg.get('intel.frontSamples') || 2);
    const actCfg = { activeWindowMs: PG.cfg.get('intel.activeWindowMs'), activeGrowTiles: PG.cfg.get('intel.activeGrowTiles'), dangerRatio: PG.cfg.get('intel.dangerRatio') };
    const list = [];
    for (const v of summ) {
      if (!ctx.alive()) return;
      const coords = [v.sample, ...[...v.border].map(k => k.split(',').map(Number)).filter(c => c[0] !== v.sample[0] || c[1] !== v.sample[1])].slice(0, nSamples);
      const ds = [];
      for (const c of coords) {
        if (!ctx.alive()) return;
        try { const d = await PG.api.hexInfo(c[0], c[1]); if (d) ds.push(Object.assign({ x: c[0], y: c[1] }, d)); } catch (e) { PG.log.warn('情報：查格子 (' + c + ') 失敗：' + (e && e.message || e)); }
      }
      const H = S.hist[v.gcid] = S.hist[v.gcid] || { snaps: [], hits: [], events: [] };
      const named = ds.find(d => d.owner_nickname);
      if (named) H.name = named.owner_nickname;
      const front = A.summarizeFront(ds);
      // 地圖不完整時只看、不寫入歷史
      const act = A.activityUpdate(full ? H : JSON.parse(JSON.stringify(H)), { tiles: v.tiles, hitsNow: hits[v.gcid] || 0, mine }, now, actCfg);
      const est = A.estQ(S.cost[v.gcid], front, PG.cfg.get('intel.minCostSamples'));
      list.push({ gcid: v.gcid, name: H.name || String(v.gcid), tiles: v.tiles, border: v.border.size,
        borderList: [...v.border].map(k => k.split(',').map(Number)), sample: v.sample, center: v.center,
        front, samples: ds.map(d => ({ x: d.x, y: d.y, hp: d.current_hp || 0, maxHp: d.max_hp || 0, level: d.level || 0, mon: (d.monster_list || []).length, shield: !!d.protection_expire_time })),
        g: v.gcid, hitUs: act.hits, hits: act.hits, grew: act.grew, active: act.active, dangerous: act.dangerous,
        estQ: est.q, estSrc: est.src, wipeQ: A.wipeCost(est.q, v.tiles),
        quiet: A.bestHours(A.hourHistogram(H.events)) });
    }
    // 不再相鄰的舊鄰居：只保留 30 天
    for (const g of Object.keys(S.hist)) { const H = S.hist[g], l = H.snaps && H.snaps[H.snaps.length - 1]; if (!l || now - l.t > 30 * 864e5) delete S.hist[g]; }
    S.list = A.rankNeighbors(list); S.at = now;
    save();
    if (lost) PG.log.warn('情報：上次到現在少了 ' + lost + ' 格' + (Object.keys(hits).length ? '（' + Object.keys(hits).map(g => nameOf(g) + ' ' + hits[g] + ' 格').join('、') + '）' : ''));
    try { PG.ui.setBadge('intel', '情報：' + S.list.length + ' 位鄰居'); } catch (e) { /* 面板未建立 */ }
    PG.bus.emit('intel:updated', { neighbors: S.list, at: now });
    try { PG.ui.refresh('intel'); } catch (e) { /* 面板未建立 */ }
  }
  function nameOf(g) { return (S.hist && S.hist[g] && S.hist[g].name) || String(g); }

  function tag(v) {
    return (v.dangerous ? '⛔不要惹 ' : '') + (v.hitUs ? '🔥打過你 ' + v.hitUs + ' 格 ' : '') +
      (v.grew >= (PG.cfg.get('intel.activeGrowTiles') || 2) ? '↑擴張 ' + v.grew + ' 格 ' : '');
  }
  function label(v) {
    if (!v) return '';
    const t = tag(v).trim();
    return v.name + '（' + v.tiles + ' 格｜約 ' + (v.estQ || 0).toFixed(1) + ' 題／格' + (v.estSrc === '估計' ? '·估' : '') + '｜吃光約 ' + v.wipeQ + ' 題）' + (t ? ' ' + t : '');
  }
  // 最划算、非「不要惹」的鄰居（exclude：要跳過的 gcid 集合）
  function pickTarget(exclude) {
    const ex = exclude instanceof Set ? exclude : new Set(exclude || []);
    const all = S.list.filter(v => !ex.has(v.gcid));
    const ok = PG.cfg.get('intel.avoidDangerous') ? all.filter(v => !v.dangerous) : all;
    if (ok.length < all.length) PG.log.info('情報：跳過不要惹的鄰居：' + all.filter(v => v.dangerous).map(v => v.name).join('、'));
    return ok[0] || null;
  }
  function quietHours(gcid) {
    load(); const H = S.hist[gcid]; if (!H) return [];
    return A.bestHours(A.hourHistogram(H.events));
  }

  // ---- 面板「情報」 ----
  function cell(tr, text, title) { const td = document.createElement('td'); td.textContent = text; if (title) td.title = title; td.style.padding = '1px 4px'; tr.appendChild(td); }
  function render(box) {
    const head = document.createElement('div');
    head.textContent = S.at ? '更新於 ' + new Date(S.at).toLocaleTimeString('zh-TW') + '，共 ' + S.list.length + ' 位相鄰鄰居' + (S.lastLost ? '｜⚠️上次以來少了 ' + S.lastLost + ' 格' : '') : '尚未分析（等地圖掃描完成）';
    box.appendChild(head);
    const btn = document.createElement('button'); btn.textContent = '立刻更新情報';
    btn.addEventListener('click', () => PG.sched.trigger('intel')); box.appendChild(btn);
    if (!S.list.length) return;
    const tb = document.createElement('table'); tb.style.borderCollapse = 'collapse'; tb.style.fontSize = '12px';
    const hr = document.createElement('tr');
    for (const h of ['鄰居', '格數', '前線', '題／格', '吃光', '標記', '安靜時段']) cell(hr, h);
    hr.style.fontWeight = 'bold'; tb.appendChild(hr);
    for (const v of S.list) {
      const tr = document.createElement('tr');
      cell(tr, v.name, 'gcid ' + v.gcid + '｜抽樣 (' + v.sample + ')');
      cell(tr, String(v.tiles)); cell(tr, String(v.border));
      cell(tr, v.estQ.toFixed(1) + (v.estSrc === '估計' ? '·估' : ''), v.estSrc === '估計' ? '估計：1 ＋ 前線平均血量／100 ＋ 平均怪獸數' : '實測');
      cell(tr, '約 ' + v.wipeQ + ' 題');
      cell(tr, tag(v).trim() || '—');
      cell(tr, A.hoursLabel(v.quiet) || '資料不足');
      if (v.dangerous) tr.style.color = '#c00';
      tb.appendChild(tr);
    }
    box.appendChild(tb);
    const note = document.createElement('div'); note.style.fontSize = '11px'; note.style.opacity = '0.7';
    note.textContent = '格數只算地圖掃描範圍內看得到的格子；安靜時段依對方擴張／搶地的時間（台北時間）推算。';
    box.appendChild(note);
  }
  PG.ui.addTab('intel', '情報', render);

  let unsub = null;
  PG.sched.register({ name: 'intel', label: '鄰居情報', intervalMs: 10 * 60e3, run, enabledByDefault: true, needsAnswerLock: false });
  unsub = PG.bus.on('map:updated', () => PG.sched.trigger('intel'));

  return { run, refresh: () => run({ alive: () => true }), neighbors: () => S.list.slice(), pickTarget, label, tag, quietHours,
    lastLost: () => S.lastLost, nameOf, _state: S, _unsub: () => unsub && unsub() };
})();

// ===== 42-defense.js =====
// PG.defense：前線威脅排名與訓練優先（N1）
// 只用 PG.map 快照與 PG.api.hexInfo（經 limiter），不移動畫面、不點任何東西。
PG.defense = (() => {
  const A = PG.analysis;
  PG.cfg.defaults({ 'defense.maxQueries': 6, 'defense.cacheMs': 10 * 60e3 });
  const S = { info: new Map(), list: [], at: 0, lastTrained: null };

  function threatGcids() {
    const set = new Set();
    try { for (const v of PG.intel.neighbors()) if (v.dangerous || v.hitUs > 0) set.add(v.gcid); } catch (e) { /* 情報尚未就緒 */ }
    return set;
  }
  function hpMap() {
    const m = {}; for (const [k, v] of S.info) if (typeof v.hp === 'number') m[k] = v.hp; return m;
  }
  // 同一時間只跑一次；跑的途中又被觸發就在結束後再跑一次
  function run(ctx) {
    if (S.p) { S.again = true; return S.p; }
    S.p = (async () => {
      try { do { S.again = false; await update(ctx || { alive: () => true }); } while (S.again && (!ctx || ctx.alive())); }
      finally { S.p = null; }
    })();
    return S.p;
  }

  async function update(ctx) {
    const tiles = PG.map.tiles; if (!tiles || !tiles.size) return;
    const threat = threatGcids(), now = Date.now(), ttl = PG.cfg.get('defense.cacheMs') || 600e3;
    // 自己的格子若已不屬於自己，清掉快取
    for (const k of [...S.info.keys()]) { const t = tiles.get(k); if (!t || !t.self) S.info.delete(k); }
    // 要查血量的格子：只看地形位置（不含血量）的威脅排名前 maxQ 格，過期才查
    const maxQ = PG.cfg.get('defense.maxQueries') || 6;
    const structural = A.frontThreat(tiles, threat, {}).filter(t => t.enemy > 0);
    for (const t of structural.slice(0, maxQ)) {
      if (!ctx.alive()) return;
      const c = S.info.get(t.key);
      if (c && now - c.at < ttl) continue;
      try {
        const d = await PG.api.hexInfo(t.x, t.y) || {};
        S.info.set(t.key, { at: Date.now(), hp: d.current_hp || 0, maxHp: d.max_hp || 0, level: d.level || 0,
          trainable: d.cant_train_status == null && d.self_land !== false, cantTrain: d.cant_train_status || null,
          shield: !!d.protection_expire_time, inAttack: !!d.in_attack, mon: (d.monster_list || []).length, terrain: d.terrain_name || '' });
      } catch (e) { PG.log.warn('防守：查格子 (' + t.key + ') 失敗：' + (e && e.message || e)); }
    }
    const ranked = A.frontThreat(tiles, threat, hpMap()).filter(t => t.enemy > 0);
    for (const t of ranked) { const c = S.info.get(t.key); if (c) Object.assign(t, { level: c.level, trainable: c.trainable, maxHp: c.maxHp, shield: c.shield }); }
    S.list = ranked; S.at = now;
    const next = nextTrainTile();
    try { PG.ui.setBadge('defense', next ? '防守：建議訓練 (' + next + ')' : '防守：前線 ' + ranked.length + ' 格'); } catch (e) { /* 面板未建立 */ }
    PG.bus.emit('defense:updated', { trainList: trainList(), at: now });
    try { PG.ui.refresh('defense'); } catch (e) { /* 面板未建立 */ }
  }
  // 可訓練、面對敵人的前線格，血量由低到高；同血量時避開上一次訓練的格子
  function trainList() {
    const cand = [];
    for (const t of S.list) {
      const c = S.info.get(t.key);
      if (!c || !c.trainable) continue;
      cand.push({ x: t.x, y: t.y, key: t.key, hp: c.hp, danger: t.danger, enemy: t.enemy, score: t.score });
    }
    return cand.sort((a, b) => (a.hp - b.hp) || ((a.key === S.lastTrained) - (b.key === S.lastTrained)) || (b.score - a.score));
  }
  function nextTrainTile() {
    const l = trainList(); if (!l.length) return null;
    let pick = l[0];
    // 輪替：上一次剛訓練過這格，除非它還是嚴格最弱，否則換下一格
    if (pick.key === S.lastTrained && l[1] && l[1].hp <= pick.hp) pick = l[1];
    return [pick.x, pick.y];
  }
  // 開了訓練題：記下並先在本地加 60 血（等下次查詢更新）
  PG.bus.on('answer:opened', e => {
    if (!e || e.kind !== 'train' || !e.hex) return;
    const k = A.key(e.hex[0], e.hex[1]); S.lastTrained = k;
    const c = S.info.get(k); if (c) c.hp += 60;
  });
  PG.bus.on('territory:lost', () => PG.sched.trigger('defense'));

  function cell(tr, text) { const td = document.createElement('td'); td.textContent = text; td.style.padding = '1px 4px'; tr.appendChild(td); }
  function render(box) {
    const next = nextTrainTile();
    const head = document.createElement('div');
    head.textContent = S.at ? '前線 ' + S.list.length + ' 格；下一個建議訓練：' + (next ? '(' + next + ')' : '無（還沒查到可訓練的格子）') : '尚未分析（等地圖掃描完成）';
    box.appendChild(head);
    const btn = document.createElement('button'); btn.textContent = '立刻更新防守';
    btn.addEventListener('click', () => PG.sched.trigger('defense')); box.appendChild(btn);
    if (!S.list.length) return;
    const tb = document.createElement('table'); tb.style.borderCollapse = 'collapse'; tb.style.fontSize = '12px';
    const hr = document.createElement('tr'); hr.style.fontWeight = 'bold';
    for (const h of ['格子', '敵鄰', '危險鄰', '血量', '等級', '可訓練', '威脅分']) cell(hr, h);
    tb.appendChild(hr);
    for (const t of S.list.slice(0, 15)) {
      const c = S.info.get(t.key), tr = document.createElement('tr');
      cell(tr, '(' + t.key + ')'); cell(tr, String(t.enemy)); cell(tr, String(t.danger));
      cell(tr, c ? c.hp + (c.maxHp ? '／' + c.maxHp : '') : '?'); cell(tr, c ? String(c.level) : '?');
      cell(tr, c ? (c.trainable ? '可' : '不可') : '?'); cell(tr, t.score.toFixed(1));
      if (t.danger) tr.style.color = '#c00';
      tb.appendChild(tr);
    }
    box.appendChild(tb);
  }
  PG.ui.addTab('defense', '防守', render);

  PG.sched.register({ name: 'defense', label: '前線防守', intervalMs: 10 * 60e3, run, enabledByDefault: true, needsAnswerLock: false });
  PG.bus.on('map:updated', () => PG.sched.trigger('defense'));
  PG.bus.on('intel:updated', () => PG.sched.trigger('defense'));

  return { run, refresh: () => run({ alive: () => true }), list: () => S.list.slice(), trainList, nextTrainTile,
    info: k => S.info.get(k) || null, _state: S };
})();

// ===== 44-islands.js =====
// PG.islands：被自己的地包圍的敵方孤島（N3）。純計算，不發任何請求。
PG.islands = (() => {
  const A = PG.analysis;
  PG.cfg.defaults({ 'islands.minSelf': 5 });
  const S = { groups: [], at: 0 };

  async function run() {
    const tiles = PG.map.tiles; if (!tiles || !tiles.size) return;
    S.groups = A.findIslands(tiles, { minSelf: PG.cfg.get('islands.minSelf') || 5 });
    S.at = Date.now();
    const flat = list().length;
    try { PG.ui.setBadge('islands', flat ? '孤島：' + flat + ' 格' : '孤島：無'); } catch (e) { /* 面板未建立 */ }
    PG.bus.emit('islands:updated', { islands: S.groups, at: S.at });
    try { PG.ui.refresh('advice'); } catch (e) { /* 面板未建立 */ }
  }
  function sortFlat(arr) { return arr.sort((a, b) => (b.self - a.self) || (a.x - b.x) || (a.y - b.y)).map(t => [t.x, t.y]); }
  // 全部孤島格 [[x,y],...]，周圍自己格最多的在前
  function list() { const all = []; for (const g of S.groups) for (const t of g.tiles) all.push(t); return sortFlat(all); }
  function listFor(gcid) { const g = S.groups.find(v => String(v.gcid) === String(gcid)); return g ? sortFlat(g.tiles.slice()) : []; }
  function groups() { return S.groups.map(g => ({ gcid: g.gcid, tiles: g.tiles.map(t => Object.assign({}, t)) })); }

  // 給「建議」分頁用的區塊
  function renderInto(box) {
    const h = document.createElement('div'); h.style.fontWeight = 'bold'; h.style.marginTop = '6px';
    h.textContent = '敵方孤島（周圍 ≥ ' + (PG.cfg.get('islands.minSelf') || 5) + ' 格是你的地，最好打）';
    box.appendChild(h);
    if (!S.groups.length) { const d = document.createElement('div'); d.textContent = S.at ? '目前沒有孤島' : '尚未分析'; box.appendChild(d); return; }
    for (const g of S.groups) {
      const d = document.createElement('div');
      let name = String(g.gcid); try { name = PG.intel.nameOf(g.gcid); } catch (e) { /* 情報未就緒 */ }
      d.textContent = name + '：' + g.tiles.map(t => '(' + t.x + ',' + t.y + ') 被 ' + t.self + ' 格包圍').join('、');
      box.appendChild(d);
    }
  }

  PG.sched.register({ name: 'islands', label: '敵方孤島', intervalMs: 10 * 60e3, run, enabledByDefault: true, needsAnswerLock: false });
  PG.bus.on('map:updated', () => PG.sched.trigger('islands'));

  return { run, refresh: run, list, listFor, groups, renderInto };
})();

// ===== 46-advisor.js =====
// PG.advisor：道具建議（N4）與雪人布局（N8）。只建議，絕不購買、不使用。
// 只讀資料：PG.intel／PG.defense 結果、PG.api.hexInfo（每次最多 4 格）、背包查詢（每 6 小時最多一次）。
PG.advisor = (() => {
  const A = PG.analysis;
  PG.cfg.defaults({ 'advisor.backpackEveryMs': 6 * 3600e3, 'advisor.maxExtraHex': 4, 'advisor.seaTerrains': [] });
  const K_BP = 'advisor.backpack';
  const BACKPACK_Q = 'query BackpackPropsQuery { me { gamecharacter { props { isFavorite isQuickAccessProp id prop { __typename name kind ... on PublicTerrainProp { upgradedTerrain { kind } } id } } id } id } }';
  const S = { items: [], snow: [], at: 0, levels: {}, again: false, p: null };

  async function backpack(ctx) {
    const bp = PG.store.get(K_BP, null);
    const every = PG.cfg.get('advisor.backpackEveryMs') || 6 * 3600e3;
    if (bp && Date.now() - bp.at < every) return bp;
    if (!ctx.alive()) return bp;
    try {
      const d = await PG.api.graphql(BACKPACK_Q, {});
      const props = (((d || {}).me || {}).gamecharacter || {}).props || [];
      const out = { at: Date.now(), props: props.map(p => ({ id: p.id, prop: p.prop ? { __typename: p.prop.__typename, name: p.prop.name, kind: p.prop.kind, id: p.prop.id, upgradedTerrain: p.prop.upgradedTerrain || null } : null })) };
      PG.store.set(K_BP, out);
      return out;
    } catch (e) {
      PG.log.warn('建議：讀背包失敗：' + (e && e.message || e));
      return bp || { at: 0, props: [] };
    }
  }
  function energyNow() {
    try { const el = document.querySelector('#user_quota'); const m = el && /(\d+)\s*\/\s*(\d+)/.exec(el.getAttribute('energy') || ''); return m ? +m[1] : null; } catch (e) { return null; }
  }
  function run(ctx) {
    if (S.p) { S.again = true; return S.p; }
    S.p = (async () => {
      try { do { S.again = false; await update(ctx || { alive: () => true }); } while (S.again && (!ctx || ctx.alive())); }
      finally { S.p = null; }
    })();
    return S.p;
  }
  async function update(ctx) {
    const tiles = PG.map.tiles; if (!tiles || !tiles.size) return;
    const bp = await backpack(ctx);
    const owned = A.ownedItems(bp && bp.props);
    let threat = [];
    try { threat = PG.defense.list().map(t => Object.assign({}, t)); } catch (e) { /* 防守未就緒 */ }
    if (!threat.length) {
      const hostile = new Set();
      try { for (const v of PG.intel.neighbors()) if (v.dangerous || v.hitUs > 0) hostile.add(v.gcid); } catch (e) { /* 情報未就緒 */ }
      threat = A.frontThreat(tiles, hostile, {}).filter(t => t.enemy > 0);
    }
    // 等級：先用防守快取，不夠再查最多 maxExtraHex 格
    const levels = {};
    let extra = 0; const maxExtra = PG.cfg.get('advisor.maxExtraHex') || 4;
    for (const t of threat.slice(0, 12)) {
      let c = null; try { c = PG.defense.info(t.key); } catch (e) { /* 防守未就緒 */ }
      if (c) { levels[t.key] = c.level; continue; }
      if (S.levels[t.key] && Date.now() - S.levels[t.key].at < 30 * 60e3) { levels[t.key] = S.levels[t.key].level; continue; }
      if (extra >= maxExtra || !ctx.alive()) continue;
      extra++;
      try { const d = await PG.api.hexInfo(t.x, t.y) || {}; levels[t.key] = d.level || 0; S.levels[t.key] = { at: Date.now(), level: d.level || 0 }; if (t.hp == null && typeof d.current_hp === 'number') t.hp = d.current_hp; }
      catch (e) { PG.log.warn('建議：查格子 (' + t.key + ') 失敗：' + (e && e.message || e)); }
    }
    // 攻擊目標：情報挑出的對象，取前線抽樣中血量最高的一格
    let target = null;
    try {
      const v = PG.intel.pickTarget();
      if (v && v.samples && v.samples.length) { const s = v.samples.slice().sort((a, b) => b.hp - a.hp)[0]; target = { name: v.name, x: s.x, y: s.y, hp: s.hp }; }
    } catch (e) { /* 情報未就緒 */ }
    // 海：地形編號未確認，只有使用者在設定填了海的 terrain id 才判斷
    const seaIds = PG.cfg.get('advisor.seaTerrains') || [];
    let seaKeys = null;
    if (seaIds.length) {
      seaKeys = new Set(); for (const t of tiles.values()) if (seaIds.includes(t.terrain)) seaKeys.add(A.key(t.x, t.y));
      for (const t of threat) { t.seaN = 0; for (const [dx, dy] of A.NB) if (seaKeys.has(A.key(t.x + dx, t.y + dy))) t.seaN++; }
    }
    S.items = A.itemAdvice({ threat, target, owned, energy: energyNow(), seaKeys });
    S.snow = A.snowmanAdvice(threat, levels, owned);
    S.owned = owned; S.bpAt = bp && bp.at; S.sea = !!seaKeys; S.at = Date.now();
    try { PG.ui.setBadge('advisor', '建議：' + (S.items.length + S.snow.length) + ' 條'); } catch (e) { /* 面板未建立 */ }
    PG.bus.emit('advisor:updated', { items: S.items, snowman: S.snow, at: S.at });
    try { PG.ui.refresh('advice'); } catch (e) { /* 面板未建立 */ }
  }

  function line(box, text, color) { const d = document.createElement('div'); d.textContent = text; if (color) d.style.color = color; box.appendChild(d); }
  function render(box) {
    line(box, '只提供建議，腳本不會購買或使用任何道具；金幣有限，請先用背包裡已有的。', '#666');
    const btn = document.createElement('button'); btn.textContent = '立刻更新建議';
    btn.addEventListener('click', () => PG.sched.trigger('advisor')); box.appendChild(btn);
    if (!S.at) { line(box, '尚未分析（等地圖與情報完成）'); }
    else {
      const ownNames = Object.keys(S.owned || {}).map(k => A.ITEMS[k] ? A.ITEMS[k].name : k);
      line(box, '背包裡有：' + (ownNames.length ? ownNames.join('、') : '（沒有相關道具或尚未讀到）'));
      const h1 = document.createElement('div'); h1.style.fontWeight = 'bold'; h1.style.marginTop = '6px'; h1.textContent = '道具'; box.appendChild(h1);
      if (!S.items.length) line(box, '目前沒有需要用道具的地方，省下金幣。');
      for (const s of S.items) line(box, (s.owned ? '✅' : '💰') + ' ' + s.name + ' → (' + s.x + ',' + s.y + ')：' + s.reason + (s.owned || !s.price ? '' : '（需購買 $' + s.price + '）'));
      if (!S.sea) line(box, '漂流木：還不知道海的地形編號，暫不建議（確認後可在設定 advisor.seaTerrains 填入）。', '#888');
      const h2 = document.createElement('div'); h2.style.fontWeight = 'bold'; h2.style.marginTop = '6px'; h2.textContent = '雪人布局（等級 5 以上的前線格）'; box.appendChild(h2);
      if (!S.snow.length) line(box, '目前查到的前線格沒有等級 5 以上的。');
      for (const s of S.snow) line(box, '⛄ (' + s.x + ',' + s.y + ')：' + s.reason);
    }
    try { PG.islands.renderInto(box); } catch (e) { /* 孤島未就緒 */ }
  }
  PG.ui.addTab('advice', '建議', render);

  PG.sched.register({ name: 'advisor', label: '道具與雪人建議', intervalMs: 30 * 60e3, run, enabledByDefault: true, needsAnswerLock: false });
  PG.bus.on('intel:updated', () => PG.sched.trigger('advisor'));
  PG.bus.on('defense:updated', () => PG.sched.trigger('advisor'));

  return { run, refresh: () => run({ alive: () => true }), items: () => S.items.slice(), snowman: () => S.snow.slice(), _state: S };
})();

// ===== 50-energy.js =====
// ============ PG.energy：體力守候、標題閃爍、領地減少警報 ============
PG.cfg.defaults({ 'energy.guard': false, 'energy.threshold': 285 });

PG.energy = (() => {
  const SEL_ENERGY = '#user_quota';
  const SEL_CAPTCHA = 'iframe[src*="recaptcha/api2/bframe"]';
  const REGEN_PER_HOUR = 12;
  const RECHECK_MS = 30000;
  const OCCU_POLL_MS = 5000;

  function info() {
    const e = document.querySelector(SEL_ENERGY), v = e && e.getAttribute('energy');
    if (!v) return { current: null, max: null, raw: null };
    const [a, b] = v.split('/').map(x => parseInt(x, 10));
    return { current: Number.isFinite(a) ? a : null, max: Number.isFinite(b) ? b : null, raw: v };
  }

  const threshold = () => {
    const n = Number(PG.cfg.get('energy.threshold'));
    return Number.isFinite(n) ? Math.min(300, Math.max(30, n)) : 285;
  };

  function answerRunning() {
    const a = PG.answer;
    if (a) {
      if (typeof a.running === 'function') { try { return !!a.running(); } catch (e) {} }
      if (typeof a.running === 'boolean') return a.running;
      if (typeof a.isRunning === 'function') { try { return !!a.isRunning(); } catch (e) {} }
    }
    try { const s = PG.sched.status().find(w => w.name === 'answer'); return !!(s && s.running); } catch (e) { return false; }
  }

  // 瀏覽器分頁標題閃爍：你回到遊戲頁點一下或按任何鍵就停
  const TitleFlash = {
    timer: null, orig: null, msg: null,
    start(msg) {
      this.msg = msg;
      if (this.timer) return;
      this.orig = document.title; let on = true;
      this.timer = setInterval(() => { on = !on; document.title = on ? this.msg : this.orig; }, 1000);
      document.title = msg;
    },
    stop() { if (!this.timer) return; clearInterval(this.timer); this.timer = null; document.title = this.orig; },
    active() { return !!this.timer; },
  };
  const onAct = () => { if (!window.__pgFiring) TitleFlash.stop(); };

  // 每次到門檻只提醒一次，體力掉回門檻以下才重新準備
  let fired = false;
  let lastOccu = null;
  let ui = null;

  function etaText(cur, thr) {
    if (cur === null) return '—';
    const need = thr - cur;
    if (need <= 0) return '已達門檻';
    const mins = Math.ceil(need * 60 / REGEN_PER_HOUR - 1e-9);
    const h = Math.floor(mins / 60), m = mins % 60;
    return '約 ' + (h ? h + ' 小時 ' : '') + m + ' 分後（每小時約回 ' + REGEN_PER_HOUR + ' 點）';
  }

  function paint() {
    const e = info(), thr = threshold(), guard = !!PG.cfg.get('energy.guard');
    try { PG.ui.info('energy', '體力 ' + (e.raw || '未知') + (guard ? '｜守候中（≥' + thr + '）' : '')); } catch (err) {}
    if (!ui || !ui.cur.isConnected) return;
    ui.cur.textContent = '目前體力：' + (e.raw || '未知');
    ui.eta.textContent = '到 ' + thr + '：' + etaText(e.current, Math.min(thr, e.max || thr));
  }

  function check() {
    const e = info();
    paint();
    if (e.current === null || e.max === null) return false;
    const thr = Math.min(threshold(), e.max);
    if (e.current < thr) { fired = false; return false; }
    if (!PG.cfg.get('energy.guard') || fired || answerRunning()) return false;
    if ([...document.querySelectorAll(SEL_CAPTCHA)].some(f => PG.util.visible(f))) { PG.log.warn('體力已到門檻，但畫面上有驗證碼，請自己完成'); return false; }
    fired = true;
    PG.log.info('⚡ 體力 ' + e.raw + ' 到門檻');
    PG.bus.emit('energy:threshold', { current: e.current, max: e.max });
    try { PG.util.beep(); } catch (err) {}
    TitleFlash.start('⚡體力 ' + e.current + '，快來答題');
    if (PG.answer && typeof PG.answer.start === 'function') {
      try { const r = PG.answer.start(); if (r && r.catch) r.catch(err => PG.log.warn('體力守候開始答題失敗：' + err.message)); } catch (err) { PG.log.warn('體力守候開始答題失敗：' + err.message); }
    }
    return true;
  }

  function checkTerritory() {
    const gc = window.currentGc, occ = gc && Number(gc.hex_occu);
    if (!Number.isFinite(occ)) return false;
    const prev = lastOccu; lastOccu = occ;
    if (prev === null || occ >= prev) return false;
    const n = prev - occ;
    PG.bus.emit('territory:lost', { n, at: Date.now() });
    PG.log.warn('⚠️ 領地少了 ' + n + ' 格，可能被攻擊（已安排重新掃描地圖）');
    try { PG.util.beep(); } catch (err) {}
    try { PG.sched.trigger('mapScan'); } catch (err) {}
    return true;
  }

  // 長駐工作者：MutationObserver 盯體力屬性；30 秒重新綁定＋再檢查；5 秒看一次總格數
  async function run(ctx) {
    let bound = null;
    const mo = new MutationObserver(() => check());
    const bind = () => {
      const el = document.querySelector(SEL_ENERGY);
      if (!el || el === bound) return;
      bound = el; mo.disconnect(); mo.observe(el, { attributes: true, attributeFilter: ['energy'] });
    };
    document.addEventListener('click', onAct, true);
    document.addEventListener('keydown', onAct, true);
    const offCfg = PG.bus.on('cfg', d => { if (d && /^energy\./.test(d.path)) { if (d.path === 'energy.guard' && !d.value) TitleFlash.stop(); check(); } });
    try {
      lastOccu = null; checkTerritory();
      let lastFull = 0;
      while (ctx.alive()) {
        if (Date.now() - lastFull >= RECHECK_MS) { lastFull = Date.now(); bind(); check(); }
        checkTerritory();
        await ctx.sleep(OCCU_POLL_MS);
      }
    } finally {
      mo.disconnect();
      document.removeEventListener('click', onAct, true);
      document.removeEventListener('keydown', onAct, true);
      offCfg();
      TitleFlash.stop();
    }
  }

  PG.sched.register({ name: 'energy', label: '體力守候／領地警報', intervalMs: 0, run, enabledByDefault: true, needsAnswerLock: false });

  function render(c) {
    const el = PG.util.el;
    const cb = el('input', { id: 'pg4-energy-guard', type: 'checkbox' });
    cb.checked = !!PG.cfg.get('energy.guard');
    cb.addEventListener('change', () => PG.cfg.set('energy.guard', cb.checked));
    const num = el('input', { id: 'pg4-energy-threshold', type: 'number', min: '30', max: '300', step: '5', style: 'width:60px' });
    num.value = String(threshold());
    num.addEventListener('change', () => {
      let v = Math.round(Number(num.value) / 5) * 5;
      v = Number.isFinite(v) ? Math.min(300, Math.max(30, v)) : 285;
      num.value = String(v); PG.cfg.set('energy.threshold', v);
    });
    const cur = el('div', { id: 'pg4-energy-cur' }), eta = el('div', { id: 'pg4-energy-eta' });
    c.appendChild(el('label', {}, [cb, ' 體力守候：到門檻就提醒並開始（題目一樣由你自己作答）']));
    c.appendChild(el('div', { style: 'margin:4px 0' }, ['體力到 ', num, ' 就開始（30～300）']));
    c.appendChild(cur); c.appendChild(eta);
    c.appendChild(el('div', { style: 'color:#aaa;margin-top:4px', text: '提醒時分頁標題會閃爍，回到遊戲點一下或按任意鍵就停。領地格數變少時會嗶一聲並重新掃描地圖。' }));
    ui = { cur, eta };
    paint();
  }
  PG.ui.addTab('energy', '體力', render);

  return { info, check, checkTerritory, etaText, TitleFlash, threshold };
})();

// ===== 52-report.js =====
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

// ===== 54-review.js =====
// ============ PG.review：錯題複習（純本機，用助手面板自己的按鈕，不碰遊戲） ============
PG.review = (() => {
  const MKEY = 'review.mastery';
  const NEED = 2; // 連續答對 2 次 → 熟練
  let mastery = PG.store.get(MKEY, {}) || {};
  let order = null, idx = 0, showMastered = false, answered = null, ui = null;

  const norm = s => (PG.util.norm ? PG.util.norm(s) : String(s || '').replace(/\s+/g, ''));
  const stripTags = s => String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

  function hash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
  function idOf(w) {
    if (w.qid != null && w.qid !== '') return 'q' + w.qid;
    if (w.infoId != null && w.infoId !== '') return 'i' + w.infoId;
    return 'h' + hash(norm(w.qText) + '|' + (w.opts || []).map(norm).join('|'));
  }
  function rightList(w) {
    const r = w.right != null ? w.right : w.answer;
    if (Array.isArray(r)) return r.map(String);
    if (r == null) return [];
    return String(r).split(' || ');
  }

  function rawBook() {
    try { if (PG.answer && typeof PG.answer.wrongBook === 'function') { const b = PG.answer.wrongBook(); if (Array.isArray(b)) return b; } } catch (e) {}
    const s = PG.store.get('wrongBook', null);
    if (Array.isArray(s)) return s;
    const l = PG.store.legacy('pgHelperWrongBook_v1');
    return Array.isArray(l) ? l : [];
  }

  // 同一題只留最新一筆
  function items() {
    const m = new Map();
    for (const w of rawBook()) {
      if (!w || !w.qText) continue;
      const id = idOf(w);
      m.set(id, { id, qText: stripTags(w.qText), opts: (w.opts || []).map(o => stripTags(o)), right: rightList(w).map(stripTags), picked: w.picked, expl: stripTags(w.expl), time: w.time });
    }
    return [...m.values()];
  }

  const rec = id => mastery[id] || { streak: 0, seen: 0, correct: 0, wrong: 0, mastered: false, last: 0 };

  // 純邏輯：記錄一次作答，回傳 {correct, mastered, streak}
  function answer(id, optText) {
    const it = items().find(x => x.id === id);
    if (!it) return null;
    const ok = it.right.some(r => norm(r) === norm(optText));
    const r = rec(id);
    r.seen++; r.last = Date.now();
    if (ok) { r.correct++; r.streak++; if (r.streak >= NEED) r.mastered = true; } else { r.wrong++; r.streak = 0; r.mastered = false; }
    mastery[id] = r; PG.store.set(MKEY, mastery);
    return { correct: ok, mastered: r.mastered, streak: r.streak, right: it.right, expl: it.expl };
  }

  function pool() { return items().filter(it => showMastered || !rec(it.id).mastered); }
  function counts() {
    const all = items(), m = all.filter(it => rec(it.id).mastered).length;
    return { total: all.length, mastered: m, todo: all.length - m };
  }
  function ensureOrder() {
    const ids = pool().map(x => x.id);
    const curId = order && order[idx];
    if (!order) order = ids;
    else order = order.filter(id => ids.includes(id)).concat(ids.filter(id => !order.includes(id)));
    // 目前這題若還在（例如剛答完），維持位置；若已熟練被移出，就停在原本的位置（等於下一題）
    if (curId && order.includes(curId)) idx = order.indexOf(curId);
    if (idx >= order.length) idx = 0;
  }
  function shuffle() {
    order = pool().map(x => x.id);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    idx = 0; answered = null; paint();
  }
  function current() {
    if (answered) { const a = items().find(x => x.id === answered.id); if (a) return a; }
    ensureOrder(); const id = order[idx]; return id ? items().find(x => x.id === id) : null;
  }
  function next() {
    const was = answered ? answered.id : (order && order[idx]);
    answered = null; ensureOrder();
    const i = order.indexOf(was);
    if (i >= 0) idx = (i + 1) % order.length; // 還在清單裡 → 往下一題；已熟練被移出 → 原位置就是下一題
    else if (idx >= order.length) idx = 0;
    paint();
  }

  // ---------- 分頁 ----------
  function fill(box) {
    while (box.firstChild) box.removeChild(box.firstChild);
    if (!answered) ensureOrder(); else if (!order) order = pool().map(x => x.id);
    const el = PG.util.el, c = counts(), it = current();
    box.appendChild(el('div', { id: 'pg4-review-counts', style: 'margin:4px 0', text: '錯題 ' + c.total + ' 題｜已熟練 ' + c.mastered + '｜待複習 ' + c.todo }));
    if (!it) { box.appendChild(el('div', { text: c.total ? '都熟練了！勾選「顯示已熟練」可以再複習。' : '錯題本目前是空的。' })); return; }
    const r = rec(it.id);
    box.appendChild(el('div', { style: 'color:#aaa;font-size:11px', text: '第 ' + (idx + 1) + '／' + order.length + ' 題｜連對 ' + r.streak + '／' + NEED + (r.mastered ? '｜已熟練' : '') }));
    box.appendChild(el('div', { id: 'pg4-review-q', style: 'margin:6px 0;white-space:pre-wrap;font-weight:bold', text: it.qText }));
    const res = el('div', { id: 'pg4-review-result', style: 'margin-top:6px' });
    const opts = el('div', {});
    const done = answered && answered.id === it.id;
    it.opts.forEach((o, i) => {
      const b = el('button', { type: 'button', class: 'pg4-rv-opt', 'data-i': String(i), style: 'display:block;width:100%;text-align:left;margin:2px 0;padding:4px', text: String.fromCharCode(65 + i) + '. ' + (o || '（圖片選項）') });
      if (done) {
        b.disabled = true;
        if (it.right.some(x => norm(x) === norm(o))) b.style.background = '#c8e6c9';
        else if (answered.pick === i) b.style.background = '#ffcdd2';
      } else b.addEventListener('click', () => { const out = answer(it.id, o); answered = Object.assign({ id: it.id, pick: i }, out); paint(); });
      opts.appendChild(b);
    });
    if (!it.opts.length) {
      const b = el('button', { type: 'button', text: '顯示答案' });
      b.addEventListener('click', () => { answered = { id: it.id, pick: -1, shown: true }; paint(); });
      if (!done) opts.appendChild(b);
    }
    box.appendChild(opts);
    if (done) {
      if (answered.shown) res.appendChild(el('div', { text: '正解：' + it.right.join(' / ') }));
      else {
        res.appendChild(el('div', { style: 'font-weight:bold;color:' + (answered.correct ? '#66bb6a' : '#ef5350'), text: answered.correct ? '✔ 答對了' + (answered.mastered ? '（已熟練）' : '') : '✘ 答錯了，正解：' + it.right.join(' / ') }));
      }
      if (it.expl) res.appendChild(el('div', { style: 'color:#bbb;margin-top:4px;white-space:pre-wrap', text: '解說：' + it.expl }));
      const nb = el('button', { id: 'pg4-review-next', type: 'button', text: '下一題', style: 'margin-top:6px' });
      nb.addEventListener('click', next);
      res.appendChild(nb);
    }
    box.appendChild(res);
  }
  function paint() { if (ui && ui.isConnected) fill(ui); }
  function render(c) {
    const el = PG.util.el;
    const sh = el('button', { id: 'pg4-review-shuffle', type: 'button', text: '洗牌' });
    sh.addEventListener('click', shuffle);
    const sk = el('button', { id: 'pg4-review-skip', type: 'button', text: '跳過' });
    sk.addEventListener('click', next);
    const cb = el('input', { id: 'pg4-review-showall', type: 'checkbox' });
    cb.checked = showMastered;
    cb.addEventListener('change', () => { showMastered = cb.checked; order = null; idx = 0; answered = null; paint(); });
    c.appendChild(el('div', { style: 'color:#aaa;margin-bottom:4px', text: '用錯題本自己練習（只在助手面板裡作答，不會動到遊戲）。連續答對 2 次算熟練。' }));
    c.appendChild(el('div', {}, [sh, ' ', sk, ' ', el('label', {}, [cb, ' 顯示已熟練'])]));
    ui = el('div', { id: 'pg4-review-body' });
    c.appendChild(ui);
    fill(ui);
  }
  PG.ui.addTab('review', '複習', render);
  PG.bus.on('answer:result', r => { if (r && r.correct === false) { order = null; paint(); } });

  return { items, answer, counts, shuffle, next, current, mastery: id => rec(id), idOf, _reset() { mastery = {}; PG.store.set(MKEY, mastery); order = null; idx = 0; answered = null; paint(); } };
})();

// ===== 56-market.js =====
// ============ PG.market：市集查價（只讀；只用兩個查詢，不買不賣） ============
PG.market = (() => {
  const KEY = 'market.cache';
  const TTL = 6 * 60 * 60 * 1000;
  const Q_BACKPACK = 'query BackpackPropsQuery { me { gamecharacter { props { isFavorite isQuickAccessProp id prop { __typename name kind ... on PublicTerrainProp { upgradedTerrain { kind } } id } } id } id } }';
  const Q_PRODUCTS = 'query ProductListQuery($courseCode: String!, $first: Int = 60, $propName: String, $orderBy: GameTransactionItemOrderByEnum = created_at_desc, $category: PropCategoryEnum, $kind: PropKindEnum) { currentTime course(courseCode: $courseCode) { gameTransactionItems(first: $first, propName: $propName, orderBy: $orderBy, category: $category, kind: $kind) { edges { node { id prop { __typename name id } propQuantity grossPrice expiredTimestamp unpurchasableReasonCode propUnitPrice serviceTaxForBuyer } cursor } pageInfo { endCursor hasNextPage } } id } me { id } }';
  const ALLOWED = [Q_BACKPACK, Q_PRODUCTS];

  let busy = null;
  let progress = '';
  let ui = null;

  // 只允許上面兩個查詢（防止任何寫入操作）
  function query(q, vars) {
    if (!ALLOWED.includes(q) || !/^\s*query\s/.test(q)) throw new Error('市集只允許查詢');
    return PG.api.graphql(q, vars);
  }

  function courseCode() {
    try { const c = new URLSearchParams(location.search).get('course_code'); if (c) return c; } catch (e) {}
    const g = window.currentGc;
    return (g && (g.course_key || g.course_code)) || null;
  }

  // 純計算：同名過濾、單價 = propUnitPrice / propQuantity
  function stats(name, edges) {
    const prices = [];
    for (const e of edges || []) {
      const n = e && e.node;
      if (!n || !n.prop || n.prop.name !== name) continue;
      const q = Number(n.propQuantity), p = Number(n.propUnitPrice);
      if (!(q > 0) || !Number.isFinite(p)) continue;
      prices.push(p / q);
    }
    prices.sort((a, b) => a - b);
    const r = v => Math.round(v * 10) / 10;
    const k = prices.length;
    const median = k ? (k % 2 ? prices[(k - 1) / 2] : (prices[k / 2 - 1] + prices[k / 2]) / 2) : null;
    return { name, count: k, low: k ? r(prices[0]) : null, median: median === null ? null : r(median) };
  }

  function cache() { return PG.store.get(KEY, null); }
  const fresh = c => !!(c && c.at && Date.now() - c.at < TTL);

  function setProgress(t) {
    progress = t;
    try { PG.ui.setBadge('market', t); } catch (e) {}
    if (ui && ui.prog.isConnected) ui.prog.textContent = t;
  }

  async function doRefresh(ctx) {
    const alive = () => !ctx || !ctx.alive || ctx.alive();
    const code = courseCode();
    if (!code) throw new Error('找不到課程代碼（網址沒有 course_code）');
    setProgress('查價中：讀取背包…');
    const bp = await query(Q_BACKPACK, {});
    const props = (((bp || {}).me || {}).gamecharacter || {}).props || [];
    const names = [...new Set(props.map(p => p && p.prop).filter(p => p && p.kind === 'terrain_prop' && p.name).map(p => p.name))];
    const items = [];
    for (let i = 0; i < names.length; i++) {
      if (!alive()) { setProgress('查價已停止'); return null; }
      setProgress('查價中 ' + (i + 1) + '／' + names.length + '：' + names[i]);
      const d = await query(Q_PRODUCTS, { courseCode: code, orderBy: 'created_at_desc', propName: names[i], first: 60 });
      const edges = ((((d || {}).course || {}).gameTransactionItems) || {}).edges || [];
      items.push(stats(names[i], edges));
    }
    const c = { at: Date.now(), items };
    PG.store.set(KEY, c);
    setProgress('查價完成：' + items.length + ' 種地形道具');
    paint();
    return c;
  }

  async function refresh(opts) {
    const o = opts || {};
    if (!o.force && fresh(cache())) return cache();
    if (busy) return busy;
    busy = doRefresh(o.ctx).catch(e => { setProgress('查價失敗：' + e.message); PG.log.warn('市集查價失敗：' + e.message); throw e; }).finally(() => { busy = null; paint(); });
    return busy;
  }

  PG.sched.register({
    name: 'market', label: '市集查價', intervalMs: TTL, enabledByDefault: false, needsAnswerLock: false,
    async run(ctx) { await refresh({ ctx }); },
  });

  const sorted = items => items.slice().sort((a, b) => (b.median === null ? -1 : b.median) - (a.median === null ? -1 : a.median));

  function fill(box) {
    while (box.firstChild) box.removeChild(box.firstChild);
    const el = PG.util.el, c = cache();
    if (!c || !c.items) { box.appendChild(el('div', { text: '還沒有查價資料，按「立即查價」。' })); return; }
    box.appendChild(el('div', { style: 'color:#aaa', text: '更新於 ' + new Date(c.at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' }) + (fresh(c) ? '' : '（已超過 6 小時）') }));
    const tb = el('table', { id: 'pg4-market-table', style: 'border-collapse:collapse;margin-top:4px;font-size:12px' });
    const cell = (t, h) => el(h ? 'th' : 'td', { style: 'border:1px solid #ccc;padding:2px 6px;text-align:' + (h ? 'center' : 'right'), text: t });
    tb.appendChild(el('tr', {}, ['道具', '掛單數', '最低單價', '中位單價'].map(t => cell(t, true))));
    for (const it of sorted(c.items)) {
      const name = cell(it.name); name.style.textAlign = 'left';
      tb.appendChild(el('tr', { 'data-name': it.name }, [name, cell(String(it.count)), cell(it.low === null ? '—' : String(it.low)), cell(it.median === null ? '—' : String(it.median))]));
    }
    box.appendChild(tb);
  }
  function paint() { if (ui && ui.body.isConnected) fill(ui.body); }
  function render(c) {
    const el = PG.util.el;
    const btn = el('button', { id: 'pg4-market-go', type: 'button', text: '立即查價' });
    const prog = el('span', { id: 'pg4-market-progress', style: 'margin-left:6px', text: progress });
    btn.addEventListener('click', async () => { btn.disabled = true; try { await refresh({ force: true }); } catch (e) {} finally { btn.disabled = false; } });
    c.appendChild(el('div', {}, [btn, prog]));
    c.appendChild(el('div', { style: 'color:#ef5350;margin:4px 0', text: '這是賣家開價，不是成交價。助手只查價，不會買賣。' }));
    const body = el('div', { id: 'pg4-market-body' });
    c.appendChild(body);
    ui = { prog, body };
    fill(body);
  }
  PG.ui.addTab('market', '市集', render);

  return { refresh, cache, stats, busy: () => !!busy };
})();

// ===== 90-boot.js =====
// 啟動與關閉

PG.shutdown = function shutdown() {
  if (PG.state.shutdown) return;
  try { PG.sched.stopAll(); } catch (e) {}
  PG.state.shutdown = true;
  try { PG.lock.revokeAll(); } catch (e) {}
  try { PG.limiter.clear(); } catch (e) {}
  for (const fn of PG._cleanups.splice(0)) { try { fn(); } catch (e) { console.warn('[pg4] cleanup', e); } }
  for (const h of [...PG._timers]) { try { h.cancel(); } catch (e) {} }
  try { PG.ui.destroy(); } catch (e) {}
  try { PG.api.unhookAdapter(); } catch (e) {}
  try { PG.bus.clear(); } catch (e) {}
  if (window.__pg4 && window.__pg4.PG === PG) { try { delete window.__pg4; } catch (e) { window.__pg4 = undefined; } }
};

PG.enterGame = async function enterGame() {
  const btn = await PG.util.waitFor(() => PG.util.$$(PG.SEL.enterGame).find(PG.util.visible), 10000);
  if (!btn || PG.state.shutdown) return false;
  try { sessionStorage.setItem('pg4AutoEntered', String(Date.now())); } catch (e) {}
  btn.click(); // 首頁的「進入遊戲」按鈕（不是題目）
  return true;
};

PG.boot = function boot() {
  window.__pg4 = { PG, version: PG.version, shutdown: PG.shutdown };
  const path = location.pathname || '/';
  if (path === '/' || path === '') {
    PG.enterGame().catch(e => console.warn('[pg4] 進入遊戲失敗', e));
    return 'landing';
  }
  if (!path.startsWith('/map')) return 'idle';
  try { PG.api.installHooks(); } catch (e) { console.warn('[pg4] hooks', e); }
  try { PG.map.installTap(); } catch (e) { console.warn('[pg4] map tap', e); }
  PG.ui.build();
  PG.state.booted = true;
  PG.log.status('待命，按「開始答題」');
  PG.sched.startAll(); // 答題工作者（needsAnswerLock）不會在這裡啟動
  const on = PG.sched.status().filter(s => s.running).map(s => s.label);
  PG.log.info('已載入 v' + PG.version + (on.length ? '，背景工作者：' + on.join('、') : ''));
  try { if (sessionStorage.getItem('pg4AutoEntered')) { sessionStorage.removeItem('pg4AutoEntered'); PG.log.info('已從首頁進入遊戲'); } } catch (e) {}
  PG.bus.emit('boot', { at: Date.now() });
  return 'map';
};

  if (typeof PG.boot === 'function') PG.boot();
})();
