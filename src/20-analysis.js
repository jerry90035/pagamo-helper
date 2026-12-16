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
if (typeof module !== 'undefined') module.exports = PG.analysis;
