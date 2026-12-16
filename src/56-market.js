// ============ PG.market：市集查價（只讀；只用兩個查詢，不買不賣） ============
PG.market = (() => {
  const KEY = 'market.cache';
  const TTL = 6 * 60 * 60 * 1000;
  const Q_BACKPACK = 'query BackpackPropsQuery { me { gamecharacter { props { isFavorite isQuickAccessProp id prop { __typename name kind ... on PublicTerrainProp { upgradedTerrain { kind } } id } } id } id } }';
  const Q_PRODUCTS = 'query ProductListQuery($courseCode: String!, $first: Int = 60, $propName: String, $orderBy: GameTransactionItemOrderByEnum = created_at_desc, $category: PropCategoryEnum, $kind: PropKindEnum) { currentTime course(courseCode: $courseCode) { gameTransactionItems(first: $first, propName: $propName, orderBy: $orderBy, category: $category, kind: $kind) { edges { node { id prop { __typename name id } propQuantity grossPrice expiredTimestamp unpurchasableReasonCode propUnitPrice serviceTaxForBuyer } cursor } pageInfo { endCursor hasNextPage } } id } me { id } }';
  const ALLOWED = [Q_BACKPACK, Q_PRODUCTS];

  let busy = null;
  let progress = '';
  let ui = null;

  // 只允許上面兩個查詢（防止任何寫入操作）
  function query(q, vars) {
    if (!ALLOWED.includes(q) || !/^\s*query\s/.test(q)) throw new Error('市集只允許查詢');
    return PG.api.graphql(q, vars);
  }

  function courseCode() {
    try { const c = new URLSearchParams(location.search).get('course_code'); if (c) return c; } catch (e) {}
    const g = window.currentGc;
    return (g && (g.course_key || g.course_code)) || null;
  }

  // 純計算：同名過濾、單價 = propUnitPrice / propQuantity
  function stats(name, edges) {
    const prices = [];
    for (const e of edges || []) {
      const n = e && e.node;
      if (!n || !n.prop || n.prop.name !== name) continue;
      const q = Number(n.propQuantity), p = Number(n.propUnitPrice);
      if (!(q > 0) || !Number.isFinite(p)) continue;
      prices.push(p / q);
    }
    prices.sort((a, b) => a - b);
    const r = v => Math.round(v * 10) / 10;
    const k = prices.length;
    const median = k ? (k % 2 ? prices[(k - 1) / 2] : (prices[k / 2 - 1] + prices[k / 2]) / 2) : null;
    return { name, count: k, low: k ? r(prices[0]) : null, median: median === null ? null : r(median) };
  }

  function cache() { return PG.store.get(KEY, null); }
  const fresh = c => !!(c && c.at && Date.now() - c.at < TTL);

  function setProgress(t) {
    progress = t;
    try { PG.ui.setBadge('market', t); } catch (e) {}
    if (ui && ui.prog.isConnected) ui.prog.textContent = t;
  }

  async function doRefresh(ctx) {
    const alive = () => !ctx || !ctx.alive || ctx.alive();
    const code = courseCode();
    if (!code) throw new Error('找不到課程代碼（網址沒有 course_code）');
    setProgress('查價中：讀取背包…');
    const bp = await query(Q_BACKPACK, {});
    const props = (((bp || {}).me || {}).gamecharacter || {}).props || [];
    const names = [...new Set(props.map(p => p && p.prop).filter(p => p && p.kind === 'terrain_prop' && p.name).map(p => p.name))];
    const items = [];
    for (let i = 0; i < names.length; i++) {
      if (!alive()) { setProgress('查價已停止'); return null; }
      setProgress('查價中 ' + (i + 1) + '／' + names.length + '：' + names[i]);
      const d = await query(Q_PRODUCTS, { courseCode: code, orderBy: 'created_at_desc', propName: names[i], first: 60 });
      const edges = ((((d || {}).course || {}).gameTransactionItems) || {}).edges || [];
      items.push(stats(names[i], edges));
    }
    const c = { at: Date.now(), items };
    PG.store.set(KEY, c);
    setProgress('查價完成：' + items.length + ' 種地形道具');
    paint();
    return c;
  }

  async function refresh(opts) {
    const o = opts || {};
    if (!o.force && fresh(cache())) return cache();
    if (busy) return busy;
    busy = doRefresh(o.ctx).catch(e => { setProgress('查價失敗：' + e.message); PG.log.warn('市集查價失敗：' + e.message); throw e; }).finally(() => { busy = null; paint(); });
    return busy;
  }

  PG.sched.register({
    name: 'market', label: '市集查價', intervalMs: TTL, enabledByDefault: false, needsAnswerLock: false,
    async run(ctx) { await refresh({ ctx }); },
  });

  const sorted = items => items.slice().sort((a, b) => (b.median === null ? -1 : b.median) - (a.median === null ? -1 : a.median));

  function fill(box) {
    while (box.firstChild) box.removeChild(box.firstChild);
    const el = PG.util.el, c = cache();
    if (!c || !c.items) { box.appendChild(el('div', { text: '還沒有查價資料，按「立即查價」。' })); return; }
    box.appendChild(el('div', { style: 'color:#aaa', text: '更新於 ' + new Date(c.at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' }) + (fresh(c) ? '' : '（已超過 6 小時）') }));
    const tb = el('table', { id: 'pg4-market-table', style: 'border-collapse:collapse;margin-top:4px;font-size:12px' });
    const cell = (t, h) => el(h ? 'th' : 'td', { style: 'border:1px solid #ccc;padding:2px 6px;text-align:' + (h ? 'center' : 'right'), text: t });
    tb.appendChild(el('tr', {}, ['道具', '掛單數', '最低單價', '中位單價'].map(t => cell(t, true))));
    for (const it of sorted(c.items)) {
      const name = cell(it.name); name.style.textAlign = 'left';
      tb.appendChild(el('tr', { 'data-name': it.name }, [name, cell(String(it.count)), cell(it.low === null ? '—' : String(it.low)), cell(it.median === null ? '—' : String(it.median))]));
    }
    box.appendChild(tb);
  }
  function paint() { if (ui && ui.body.isConnected) fill(ui.body); }
  function render(c) {
    const el = PG.util.el;
    const btn = el('button', { id: 'pg4-market-go', type: 'button', text: '立即查價' });
    const prog = el('span', { id: 'pg4-market-progress', style: 'margin-left:6px', text: progress });
    btn.addEventListener('click', async () => { btn.disabled = true; try { await refresh({ force: true }); } catch (e) {} finally { btn.disabled = false; } });
    c.appendChild(el('div', {}, [btn, prog]));
    c.appendChild(el('div', { style: 'color:#ef5350;margin:4px 0', text: '這是賣家開價，不是成交價。助手只查價，不會買賣。' }));
    const body = el('div', { id: 'pg4-market-body' });
    c.appendChild(body);
    ui = { prog, body };
    fill(body);
  }
  PG.ui.addTab('market', '市集', render);

  return { refresh, cache, stats, busy: () => !!busy };
})();
