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
