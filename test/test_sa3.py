"""SA3 模組（intel / defense / islands / advisor）的 Playwright 測試。
用法：python3 test/test_sa3.py [stub|real|all]   預設 all
- stub：全部用 test/stub_core_sa3.js 的最小核心
- real：用 src/ 裡已存在的 SA1 核心檔（10-core/12-api/14-map/16-ui），缺的部分用 stub 補
"""
import asyncio, json, os, re, sys
from urllib.parse import parse_qs
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'src')
MINE = ['20-analysis.js', '40-intel.js', '42-defense.js', '44-islands.js', '46-advisor.js']

def rd(p): return open(p, encoding='utf-8').read()
def strip(s): return re.sub(r"^\s*if \(typeof module !== 'undefined'\) module\.exports = [^\n]*\n?", '', s, flags=re.M)

def bundle(mode):
    stub = rd(os.path.join(ROOT, 'test', 'stub_core_sa3.js'))
    stub_core, stub_rest = stub.split('// ---- SA3STUB:apimapui ----')
    parts, used = [], []
    if mode == 'real' and os.path.exists(os.path.join(SRC, '10-core.js')):
        parts.append(rd(os.path.join(SRC, '10-core.js'))); used.append('10-core.js')
        for f in ['12-api.js', '14-map.js', '16-ui.js']:
            if os.path.exists(os.path.join(SRC, f)): parts.append(rd(os.path.join(SRC, f))); used.append(f)
        parts.append(stub_rest)  # 只補缺的（stub 用 PG.x = PG.x || ...）
    else:
        parts.append(stub_core + stub_rest); used.append('stub')
    for f in MINE: parts.append(strip(rd(os.path.join(SRC, f))))
    return '(() => { const PG = {};\n' + '\n'.join(parts) + '\nwindow.__PG = PG; })();', used

# ---- 模擬世界 ----
WORLD = {}
def put(x, y, g): WORLD[(x, y)] = g
for x in range(0, 5):
    for y in range(0, 3): put(x, y, 'me')
put(2, 1, 'D')                     # 孤島：被自己 6 格包圍
for y in range(0, 3): put(5, y, 'A')  # 弱鄰居 A：3 格
for x in range(-3, 0):
    for y in range(0, 3): put(x, y, 'C')  # C：9 格（舊版實測成本很高）
for x in range(-5, 10):
    for y in range(3, 6): put(x, y, 'B')  # B：45 格，搶過你 (0,3)
SELF_HP = {(0, 2): 40, (1, 2): 30, (2, 2): 120, (3, 2): 90, (4, 2): 200}
UNTRAINABLE = {(1, 2)}
NAMES = {'A': '弱弱A', 'B': '大魔王B', 'C': '中等C', 'D': '孤島D'}

def tiles_js():
    arr = []
    for (x, y), g in WORLD.items():
        if g == 'me': arr.append([x, y, '2fu7e', 4])
        else: arr.append([x, y, g, 0])
    return json.dumps(arr)

HTML = rd(os.path.join(ROOT, 'ref', 'mock_page.html'))
HTML = HTML.replace("moveViewBox(){}", "moveViewBox(){window.__moves=(window.__moves||0)+1}")
HTML = HTML.replace('energy="200/300"', 'energy="120/300"')
HTML = HTML.replace('window.currentGc={id:1};', "window.currentGc={id:1,nickname:'我',hex_occu:14};")

def hexinfo(x, y):
    g = WORLD.get((x, y), 0)
    if g == 'me':
        return {'self_land': True, 'owner_nickname': '我', 'current_hp': SELF_HP.get((x, y), 300), 'max_hp': 400, 'level': 5 if (x, y) == (4, 2) else 2,
                'monster_list': [], 'protection_expire_time': None, 'heal': 60,
                'cant_fight_status': 'map.hexinfo_explains.is_selfs_land',
                'cant_train_status': 'map.hexinfo_explains.cant_train' if (x, y) in UNTRAINABLE else None}
    if g == 0: return {'is_wild': True, 'current_hp': 0}
    return {'owner_nickname': NAMES[g], 'owner_gc_id': 100, 'current_hp': {'A': 50, 'B': 300, 'C': 150, 'D': 60}[g], 'max_hp': 300,
            'level': 3, 'monster_list': [], 'protection_expire_time': None, 'in_attack': False, 'cant_fight_status': None}

async def run(mode):
    script, used = bundle(mode)
    fails = []
    def check(name, cond, extra=''):
        print(('  ok   ' if cond else '  FAIL ') + name + (' ' + str(extra) if extra and not cond else ''))
        if not cond: fails.append(name)
    async with async_playwright() as p:
        b = await p.chromium.launch(); ctx = await b.new_context(); pg = await ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        reqs = []
        async def api(route):
            body = route.request.post_data or ''
            q = parse_qs(body); x, y = int(q['x'][0]), int(q['y'][0])
            reqs.append(('hexagon_info', body))
            await route.fulfill(status=200, content_type='application/json', body=json.dumps({'status': 'ok', 'data': hexinfo(x, y)}))
        async def gql(route):
            body = route.request.post_data or ''
            reqs.append(('graphql', body))
            data = {'me': {'id': '1', 'gamecharacter': {'id': '2', 'props': [
                {'id': 'p1', 'isFavorite': False, 'isQuickAccessProp': False, 'prop': {'__typename': 'LandProp', 'name': '防護罩', 'kind': 'land_prop', 'id': 's1'}}]}}}
            await route.fulfill(status=200, content_type='application/json', body=json.dumps({'data': data}))
        async def other(route):
            reqs.append(('other', route.request.url)); await route.fulfill(status=404, body='')
        await pg.route('**/api/v2/map/hexagon_info', api)
        await pg.route('**/graphql', gql)
        await pg.route('**/map/hexagons', lambda r: (reqs.append(('hexagons', '')), r.fulfill(status=200, content_type='application/json', body='{"status":"ok","data":[]}'))[1])
        await pg.route(re.compile(r'https://www\.pagamo\.org/(?!map(\?|$)|api/v2/map/hexagon_info|graphql|map/hexagons).*'), other)
        await pg.route(re.compile(r'https://www\.pagamo\.org/map(\?.*)?$'), lambda r: r.fulfill(status=200, content_type='text/html; charset=utf-8', body=HTML))
        await pg.goto('https://www.pagamo.org/map?course_code=x')
        # 舊版資料：上次自己的格子含 (0,3)；C 的舊實測成本 10 題／格
        own = [f'{x},{y}' for (x, y), g in WORLD.items() if g == 'me'] + ['0,3']
        await pg.evaluate("""([own]) => { localStorage.clear();
            localStorage.setItem('pgHelperOwnTiles_v1', JSON.stringify({t: Date.now() - 600000, coords: own}));
            localStorage.setItem('pgHelperTargetCost_v1', JSON.stringify({C: {name: '中等C', energy: 450, q: 30, tiles: 3}})); }""", [own])
        await pg.evaluate("document.addEventListener('click', () => { window.__docClicks = (window.__docClicks||0) + 1 }, true)")
        await pg.evaluate(script)
        await pg.evaluate("""(arr) => { const PG = window.__PG; PG.map.tiles.clear();
            for (const [x,y,g,f] of arr) PG.map.tiles.set(x+','+y, {x, y, g, wild: g === 0, self: (f & 4) !== 0, terrain: 2, flags: f, mon: false, cons: false, at: Date.now()}); }""", json.loads(tiles_js()))
        print(f'[{mode}] 使用：{used}')
        # 正式流程：啟動工作者 → emit map:updated → 等建議出來
        await pg.evaluate("""() => { const PG = window.__PG; window.__ev = {};
            for (const e of ['intel:updated','defense:updated','islands:updated','advisor:updated']) PG.bus.on(e, () => window.__ev[e] = (window.__ev[e]||0) + 1);
            for (const n of ['intel','defense','islands','advisor']) PG.sched.start(n);
            PG.bus.emit('map:updated', { tiles: PG.map.tiles, at: Date.now() }); }""")
        ok = False; prev = None
        for _ in range(120):
            await pg.wait_for_timeout(250)
            st = await pg.evaluate("() => { const PG = window.__PG; return { ev: window.__ev, adv: PG.advisor.items().length, nt: PG.defense.nextTrainTile(), nb: PG.intel.neighbors().length } }")
            if st['ev'].get('advisor:updated') and st['nt'] and st['nb'] == 4 and st['adv']:
                if prev == st['ev']: ok = True; break
                prev = st['ev']; await pg.wait_for_timeout(1000)
        check('工作者經事件串起來（intel→defense→advisor）', ok, st)
        r = await pg.evaluate("""() => { const PG = window.__PG; const n = PG.intel.neighbors();
            return { order: n.map(v => v.gcid), B: n.find(v => v.gcid === 'B'), C: n.find(v => v.gcid === 'C'), A: n.find(v => v.gcid === 'A'),
              pick: PG.intel.pickTarget(), labelB: PG.intel.label(n.find(v => v.gcid === 'B')) } }""")
        check('打過你：B hitUs=1', r['B']['hitUs'] == 1, r['B'])
        check('不要惹：B dangerous', r['B']['dangerous'] is True)
        check('名字來自 hexInfo', r['A']['name'] == '弱弱A', r['A']['name'])
        check('舊實測成本搬移：C 10 題／格 實測', r['C']['estSrc'] == '實測' and abs(r['C']['estQ'] - 10) < 1e-9, r['C'])
        check('依吃光成本排序（孤島 D 1 格最便宜）、不要惹放最後', r['order'] == ['D', 'A', 'C', 'B'], r['order'])
        check('pickTarget 回傳最划算的非不要惹 → D', r['pick'] and r['pick']['gcid'] == 'D', r['pick'] and r['pick']['gcid'])
        r2 = await pg.evaluate("() => { const v = window.__PG.intel.pickTarget(['D']); return v && v.gcid }")
        check('pickTarget(exclude D) → A', r2 == 'A', r2)
        check('label 含標記', '⛔不要惹' in r['labelB'] and '🔥打過你' in r['labelB'], r['labelB'])
        r = await pg.evaluate("""() => { const PG = window.__PG; PG.cfg.set('intel.avoidDangerous', false);
            const all = PG.intel.pickTarget(['A','D','C']); PG.cfg.set('intel.avoidDangerous', true); return all && all.gcid }""")
        check('關掉 avoidDangerous 時可選 B', r == 'B', r)
        # 實測成本：A 開 6 題拿下 3 格 → 2.0
        await pg.evaluate("""() => { const PG = window.__PG;
            for (let i = 0; i < 6; i++) { PG.bus.emit('answer:opened', {kind:'attack', hex:[5,0], gcid:'A', name:'弱弱A', at: Date.now()});
              PG.bus.emit(i % 2 ? 'tile:captured' : 'tile:missed', {hex:[5,0], kind:'attack', gcid:'A', at: Date.now()}); } }""")
        r = await pg.evaluate("async () => { const PG = window.__PG; await PG.intel.refresh(); return PG.intel.neighbors().find(v => v.gcid === 'A') }")
        check('實測成本 6 題 3 格 → 2.0 題／格', r['estSrc'] == '實測' and abs(r['estQ'] - 2) < 1e-9, (r['estQ'], r['estSrc']))
        # 作息：事件有時間戳
        r = await pg.evaluate("() => { const PG = window.__PG; return { ev: (JSON.parse(localStorage.getItem('pg4.intel.hist'))||{}).B.events, q: PG.intel.quietHours('B') } }")
        check('B 的搶地事件記錄時間（作息）', r['ev'] and r['ev'][0]['type'] == 'hit', r)
        # 孤島
        r = await pg.evaluate("() => { const PG = window.__PG; return { all: PG.islands.list(), d: PG.islands.listFor('D'), a: PG.islands.listFor('A') } }")
        check('孤島 D (2,1)', r['d'] == [[2, 1]] and [2, 1] in r['all'] and r['a'] == [], r)
        # 防守
        r = await pg.evaluate("() => { const PG = window.__PG; return { nt: PG.defense.nextTrainTile(), list: PG.defense.trainList().map(t => t.key + ':' + t.hp) } }")
        check('nextTrainTile = 最弱且可訓練 (0,2)（(1,2) 不可訓練）', r['nt'] == [0, 2], r)
        r = await pg.evaluate("""() => { const PG = window.__PG; const out = [];
            for (let i = 0; i < 3; i++) { const t = PG.defense.nextTrainTile(); out.push(t.join(',')); PG.bus.emit('answer:opened', {kind:'train', hex:t, at: Date.now()}); }
            return out }""")
        check('訓練輪替 (0,2)→(3,2)→(0,2)', r == ['0,2', '3,2', '0,2'], r)
        # 建議
        r = await pg.evaluate("() => { const PG = window.__PG; return { items: PG.advisor.items(), snow: PG.advisor.snowman() } }")
        sh = [i for i in r['items'] if i['item'] == 'shield']
        b_adj = lambda i: any(WORLD.get((i['x'] + dx, i['y'] + dy)) == 'B' for dx, dy in [(1, 0), (-1, 0), (0, 1), (0, -1), (1, -1), (-1, 1)])
        check('防護罩建議在 B 旁邊且標示背包已有', bool(sh) and all(b_adj(i) for i in sh) and sh[0]['owned'], r['items'])
        check('雪人建議 (4,2)（等級 5 的前線格）', any(s['x'] == 4 and s['y'] == 2 for s in r['snow']), r['snow'])
        # 背包查詢 6 小時內不重查
        n0 = len([q for q in reqs if q[0] == 'graphql'])
        await pg.evaluate("async () => { await window.__PG.advisor.refresh(); await window.__PG.advisor.refresh(); }")
        n1 = len([q for q in reqs if q[0] == 'graphql'])
        check('背包 6 小時內只查一次', n0 == 1 and n1 == 1, (n0, n1))
        # 分頁 render
        if mode == 'stub' or not os.path.exists(os.path.join(SRC, '16-ui.js')):
            await pg.evaluate("() => window.__PG.ui.refresh()")
            txt = await pg.evaluate("() => ['intel','defense','advice'].map(k => (document.getElementById('pgstub-' + k)||{}).textContent || '')")
            check('情報分頁有標記', '⛔不要惹' in txt[0] and '🔥打過你' in txt[0], txt[0][:200])
            check('防守分頁', '(0,2)' in txt[1] or '(3,2)' in txt[1], txt[1][:200])
            check('建議分頁含防護罩與孤島', '防護罩' in txt[2] and '孤島' in txt[2] and '(2,1)' in txt[2], txt[2][:300])
        # 安全性
        kinds = set(q[0] for q in reqs)
        check('只發 hexagon_info／graphql 讀取請求', kinds <= {'hexagon_info', 'graphql', 'hexagons'}, kinds)
        gq = [q[1] for q in reqs if q[0] == 'graphql']
        check('graphql 只有 BackpackPropsQuery、沒有 mutation', all('BackpackPropsQuery' in g and 'mutation' not in g.lower() for g in gq), gq)
        moves = await pg.evaluate("window.__moves || 0")
        check('沒有呼叫 moveViewBox', moves == 0, moves)
        clicks = await pg.evaluate("window.__docClicks || 0")
        check('頁面沒有任何 click 事件', clicks == 0, clicks)
        hx = len([q for q in reqs if q[0] == 'hexagon_info'])
        print('  hexagon_info 請求數：', hx)
        check('沒有頁面錯誤', not errs, errs)
        await pg.evaluate("() => window.__PG.sched.stopAll && window.__PG.sched.stopAll()")
        await b.close()
    return fails

async def main():
    which = sys.argv[1] if len(sys.argv) > 1 else 'all'
    modes = ['stub', 'real'] if which == 'all' else [which]
    allf = []
    for m in modes: allf += [m + ':' + f for f in await run(m)]
    print('結果：' + ('全部通過' if not allf else '失敗 ' + ', '.join(allf)))
    sys.exit(1 if allf else 0)

asyncio.run(main())
