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
