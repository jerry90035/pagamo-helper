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
