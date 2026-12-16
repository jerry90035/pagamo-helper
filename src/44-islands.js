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
