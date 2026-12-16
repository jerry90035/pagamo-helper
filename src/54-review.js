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
