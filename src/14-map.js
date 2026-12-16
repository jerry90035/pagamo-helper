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
