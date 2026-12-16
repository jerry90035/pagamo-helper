// node test/test_analysis.js
const assert = require('assert');
global.PG = {};
const A = require('../src/20-analysis.js');

const mk = (spec) => { // spec: [[x,y,'self'|'wild'|gcid], ...]
  const m = new Map();
  for (const [x, y, o] of spec) m.set(x + ',' + y, { x, y, self: o === 'self', wild: o === 'wild', g: o === 'self' ? 'me' : o === 'wild' ? 0 : o });
  return m;
};
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

// 自己：以 (0,0) 為中心的一圈 + 中心之外；(0,0) 是敵人 E 的孤島
const ring = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]];
t('neighborCounts', () => {
  const m = mk([[0, 0, 'E'], ...ring.map(([x, y]) => [x, y, 'self'])]);
  assert.deepStrictEqual(A.neighborCounts(m, { x: 0, y: 0 }), { self: 6, enemy: 0, wild: 0 });
  assert.deepStrictEqual(A.neighborCounts(m, { x: 1, y: 0 }), { self: 2, enemy: 1, wild: 0 });
});

t('findIslands', () => {
  const spec = [[0, 0, 'E'], ...ring.map(([x, y]) => [x, y, 'self']), [5, 5, 'F'], [5, 4, 'self'], [6, 4, 'self'], [4, 5, 'self'], [6, 5, 'self'], [4, 6, 'self'], [5, 6, 'wild']];
  const m = mk(spec);
  const isl = A.findIslands(m, { minSelf: 5 });
  assert.strictEqual(isl.length, 2);
  assert.strictEqual(isl[0].gcid, 'E'); assert.strictEqual(isl[0].tiles[0].self, 6);
  assert.strictEqual(isl[1].gcid, 'F'); assert.strictEqual(isl[1].tiles[0].self, 5);
  assert.strictEqual(A.findIslands(m, { minSelf: 6 }).length, 1);
});

t('frontThreat ordering', () => {
  // 自己 (0,0),(1,0),(2,0)；(0,1) 是危險鄰居 D，(2,1) 是普通 N，(1,1) 野地
  const m = mk([[0, 0, 'self'], [1, 0, 'self'], [2, 0, 'self'], [0, 1, 'D'], [2, 1, 'N'], [3, 0, 'N'], [1, 1, 'wild']]);
  const r = A.frontThreat(m, new Set(['D']), {});
  assert.strictEqual(r[0].key, '0,0'); assert.strictEqual(r[0].danger, 1);
  // 加上血量：低血量提高分數
  const r2 = A.frontThreat(m, [], { '2,0': 50, '0,0': 600 });
  assert.strictEqual(r2[0].key, '2,0');
  assert.ok(r2.find(x => x.key === '1,0').enemy === 1); // (1,0) 鄰 (0,1)=D
});

t('rankByShape', () => {
  const m = mk([[0, 0, 'self'], [1, 0, 'self'], [0, 1, 'self'], [1, 1, 'E'], [5, 5, 'E'], [5, 6, 'E']]);
  const cand = [{ x: 5, y: 5 }, { x: 1, y: 1 }];
  const r = A.rankByShape(m, cand, { minSelfNeighbors: 2 });
  assert.strictEqual(r.spike, false); assert.strictEqual(r.list.length, 1); assert.strictEqual(r.list[0].h.x, 1);
  const r2 = A.rankByShape(m, [{ x: 5, y: 5 }], { minSelfNeighbors: 2, allowSpike: false });
  assert.strictEqual(r2.spike, true); assert.strictEqual(r2.list.length, 0);
  const r3 = A.rankByShape(m, [{ x: 5, y: 5 }], { minSelfNeighbors: 2, allowSpike: true });
  assert.strictEqual(r3.list.length, 1);
  assert.ok(A.fullScore({ self: 2, enemy: 0, wild: 0 }, { current_hp: 100, monster_list: [1] }) < A.shapeScore({ self: 2, enemy: 0, wild: 0 }));
});

t('neighborsSummary + lostTiles', () => {
  const m = mk([[0, 0, 'self'], [1, 0, 'A'], [2, 0, 'A'], [3, 0, 'A'], [0, 1, 'B']]);
  const s = A.neighborsSummary(m);
  const a = s.find(v => v.gcid === 'A'); assert.strictEqual(a.tiles, 3); assert.strictEqual(a.border.size, 1); assert.deepStrictEqual(a.sample, [1, 0]);
  const l = A.lostTiles(['0,0', '1,0'], m); assert.deepStrictEqual(l, { hits: { A: 1 }, lost: 1 });
});

t('activityUpdate hits/growth/dangerous', () => {
  const H = {}; const T0 = Date.UTC(2026, 11, 1, 0, 0);
  let r = A.activityUpdate(H, { tiles: 10, hitsNow: 0, mine: 100 }, T0, {});
  assert.deepStrictEqual(r, { grew: 0, hits: 0, active: false, dangerous: false });
  r = A.activityUpdate(H, { tiles: 13, hitsNow: 0, mine: 100 }, T0 + 3600e3, {});
  assert.strictEqual(r.grew, 3); assert.strictEqual(r.active, true); assert.strictEqual(r.dangerous, false);
  const H2 = {};
  A.activityUpdate(H2, { tiles: 40, hitsNow: 0, mine: 100 }, T0, {});
  r = A.activityUpdate(H2, { tiles: 40, hitsNow: 2, mine: 100 }, T0 + 60e3, {});
  assert.strictEqual(r.hits, 2); assert.strictEqual(r.active, true); assert.strictEqual(r.dangerous, true);
  // 25 小時後打人紀錄過期
  r = A.activityUpdate(H2, { tiles: 40, hitsNow: 0, mine: 100 }, T0 + 25 * 3600e3, {});
  assert.strictEqual(r.hits, 0); assert.strictEqual(r.dangerous, false);
  assert.strictEqual(H2.events.filter(e => e.type === 'hit').length, 1);
  assert.strictEqual(H.events.filter(e => e.type === 'grow')[0].n, 3);
});

t('hourHistogram + bestHours', () => {
  const day = Date.UTC(2026, 11, 1, 0, 0); // = 台北 08:00
  assert.strictEqual(A.taipeiHour(day), 8);
  const ev = [];
  for (let d = 0; d < 5; d++) for (let h = 0; h < 24; h++) {
    const tp = (h + 24 - 8) % 24; // 台北 h 時對應 UTC
    if (h >= 2 && h <= 5) continue; // 台北 2–5 點沒有動靜
    ev.push({ t: day + d * 864e5 + tp * 3600e3, n: 1 });
  }
  const hist = A.hourHistogram(ev);
  assert.strictEqual(hist[3], 0); assert.strictEqual(hist[12], 5);
  const q = A.bestHours(hist);
  assert.deepStrictEqual(q, [2, 3, 4, 5]);
  assert.strictEqual(A.hoursLabel(q), '2–5 時');
  assert.deepStrictEqual(A.bestHours(A.hourHistogram([{ t: day }])), []); // 資料不足
});

t('estQ / wipeCost / rankNeighbors', () => {
  assert.strictEqual(A.estQ({ q: 6, tiles: 3 }, {}).q, 2);
  assert.strictEqual(A.estQ({ q: 6, tiles: 2 }, { hp: 100, mon: 1 }).q, 3);
  assert.strictEqual(A.wipeCost(1.5, 10), 15);
  const r = A.rankNeighbors([{ gcid: 'a', wipeQ: 5, tiles: 3, dangerous: true }, { gcid: 'b', wipeQ: 20, tiles: 6 }, { gcid: 'c', wipeQ: 10, tiles: 6 }]);
  assert.deepStrictEqual(r.map(v => v.gcid), ['c', 'b', 'a']);
});

t('itemAdvice / snowmanAdvice / ownedItems', () => {
  const owned = A.ownedItems([{ prop: { name: '防護罩', kind: 'land_prop' } }, { prop: { name: 'fertilizer1', kind: 'land_prop' } }]);
  assert.ok(owned.shield && owned.fertilizer && !owned.superFertilizer);
  const threat = [{ x: 0, y: 0, key: '0,0', enemy: 2, danger: 1, score: 5, hp: 80 }, { x: 1, y: 0, key: '1,0', enemy: 1, danger: 0, score: 1, hp: 300 }];
  const adv = A.itemAdvice({ threat, target: { name: 'X', x: 9, y: 9, hp: 250 }, owned, energy: 100 });
  const sh = adv.find(a => a.item === 'shield'); assert.ok(sh && sh.x === 0 && sh.owned);
  assert.ok(adv.find(a => a.item === 'waterBalloon' && !a.owned));
  assert.ok(adv.find(a => a.item === 'train' && a.x === 0)); // 有體力 → 訓練比營養劑划算
  const adv2 = A.itemAdvice({ threat, owned, energy: 5 });
  assert.ok(adv2.find(a => a.item === 'fertilizer'));
  assert.ok(!A.itemAdvice({ threat, target: { hp: 150 } }).find(a => a.item === 'waterBalloon'));
  const adv3 = A.itemAdvice({ threat: [Object.assign({}, threat[0], { trainable: false })], energy: 100 });
  assert.ok(!adv3.find(a => a.item === 'train')); // 不可訓練的格子不建議訓練
  const sn = A.snowmanAdvice(threat, { '0,0': 5, '1,0': 3 }, owned);
  assert.strictEqual(sn.length, 1); assert.strictEqual(sn[0].x, 0);
});

console.log('全部通過：' + n + ' 項');
