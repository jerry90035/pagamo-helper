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
