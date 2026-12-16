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
