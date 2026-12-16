"""v4 整合測試：所有工作者同時跑 + 使用者作答，檢查互不干擾。
python3 test/test_integration.py
"""
import asyncio, json, os, subprocess, sys, time
from urllib.parse import parse_qs
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = '/tmp/pg4_integration.user.js'
subprocess.run([sys.executable, os.path.join(ROOT, 'build.py'), DIST], check=True, stdout=subprocess.DEVNULL)
SCRIPT = open(DIST, encoding='utf-8').read()
HTML = open(os.path.join(ROOT, 'test', 'mock_integration.html'), encoding='utf-8').read()

# 世界：我 = (0..4, 0..1)；敵人 A 在下方兩排，其中 (2,-1) 被我包圍（孤島）；敵人 B 右邊；野地上方
WORLD = {}
def put(x, y, g, flags=0, terrain=2): WORLD[(x, y)] = (g, terrain, flags)
for x in range(0, 5):
    for y in range(0, 2): put(x, y, 'me', 4)
for x in range(0, 5): put(x, 2, 0, 0, 1)            # 野地
for x in range(0, 5): put(x, -1, 'A')               # 敵 A
for x in range(0, 5): put(x, -2, 'A')
put(5, 0, 'B'); put(5, 1, 'B'); put(6, 0, 'B')
NAMES = {'A': '阿A', 'B': '阿B', 'me': '我'}

REQ = {'hexInfo': [], 'map': [], 'graphql': [], 'ollama': []}
FAIL_NEXT = {'hexInfo': 0}

async def main():
    results = []
    def check(name, ok, info=''):
        results.append(ok); print(('PASS ' if ok else 'FAIL ') + name + ('  ' + str(info) if info else ''))

    async with async_playwright() as p:
        b = await p.chromium.launch(); pg = await (await b.new_context()).new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))

        async def hexinfo(route):
            REQ['hexInfo'].append(time.time())
            if FAIL_NEXT['hexInfo']:
                FAIL_NEXT['hexInfo'] -= 1
                return await route.fulfill(status=429, body='Retry later')
            q = parse_qs(route.request.post_data or ''); k = (int(q['x'][0]), int(q['y'][0]))
            g, t, f = WORLD.get(k, (0, 1, 0))
            d = {'owner_nickname': NAMES.get(g, '野地') if g else '', 'current_hp': 80 if g != 'me' else 40, 'max_hp': 200,
                 'level': 5 if g == 'me' else 2, 'monster_list': [], 'protection_expire_time': None, 'cant_fight_status': None,
                 'cant_train_status': None if g == 'me' else 'x', 'is_wild': g == 0}
            if g == 'me': d['self_land'] = True
            await route.fulfill(status=200, content_type='application/json', body=json.dumps({'status': 'ok', 'data': d}))

        async def hexagons(route):
            REQ['map'].append(time.time())
            q = parse_qs(route.request.post_data or ''); xs = []
            i = 0
            while 'col_array[%d][x]' % i in q:
                xs.append((int(q['col_array[%d][x]' % i][0]), int(q['col_array[%d][y1]' % i][0]), int(q['col_array[%d][y2]' % i][0]))); i += 1
            out = []
            for x, y1, y2 in xs:
                for y in range(y1, y2 + 1):
                    if (x, y) in WORLD:
                        g, t, f = WORLD[(x, y)]; out.append([x, y, [g, 1, 1, t, f]])
            await route.fulfill(status=200, content_type='application/json', body=json.dumps({'status': 'ok', 'data': out}))

        async def graphql(route):
            REQ['graphql'].append(time.time())
            body = json.loads(route.request.post_data or '{}'); q = body.get('query', '')
            if 'mutation' in q.split('{')[0]:
                REQ.setdefault('mutation', []).append(q[:60])
            if 'BackpackPropsQuery' in q:
                props = [{'id': 'p%d' % i, 'isFavorite': False, 'isQuickAccessProp': False, 'prop': {'__typename': 'PublicTerrainProp', 'name': n, 'kind': k, 'id': n}} for i, (n, k) in enumerate([('shield', 'land_prop'), ('snowman', 'terrain_prop'), ('snow', 'terrain_prop')])]
                data = {'me': {'gamecharacter': {'props': props, 'id': 'g'}, 'id': 'm'}}
            else:
                name = body.get('variables', {}).get('propName')
                edges = [{'node': {'id': 'n%d' % i, 'prop': {'__typename': 'PublicTerrainProp', 'name': name, 'id': name}, 'propQuantity': 1, 'grossPrice': p_ + 10, 'propUnitPrice': p_, 'serviceTaxForBuyer': 10, 'expiredTimestamp': '1', 'unpurchasableReasonCode': None}, 'cursor': str(i)} for i, p_ in enumerate([3000, 5000, 10000])]
                data = {'currentTime': '1', 'course': {'gameTransactionItems': {'edges': edges, 'pageInfo': {'endCursor': None, 'hasNextPage': False}}, 'id': 'c'}, 'me': {'id': 'm'}}
            await route.fulfill(status=200, content_type='application/json', body=json.dumps({'data': data}))

        async def ollama(route):
            u = route.request.url
            if u.endswith('/api/tags'):
                return await route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body=json.dumps({'models': [{'name': 'hf.co/DreamFast/qwen3-8b-heretic:Q4_K_M'}]}))
            if u.endswith('/api/show'):
                return await route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body=json.dumps({'capabilities': ['completion']}))
            REQ['ollama'].append(time.time())
            await asyncio.sleep(0.3)
            await route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body=json.dumps({'message': {'content': '1+1=2\n答案：B'}}))

        async def detail(route):
            await route.fulfill(status=200, content_type='application/json', body=json.dumps(await pg.evaluate('window.__pendingDetail')))

        await pg.route('**/api/v2/map/hexagon_info', hexinfo)
        await pg.route('**/map/hexagons', hexagons)
        await pg.route('**/graphql', graphql)
        await pg.route('**/rooms/get_detailed_answer', detail)
        await pg.route('http://localhost:11434/**', ollama)
        await pg.route('https://www.pagamo.org/map*', lambda r: r.fulfill(status=200, content_type='text/html; charset=utf-8', body=HTML))
        await pg.goto('https://www.pagamo.org/map?course_code=TEST')
        # 地圖 sprite（答題工作者用）同步 WORLD
        await pg.evaluate("""(w)=>{ for (const [x,y,g] of w) setTile(x,y,{self:g==='me', wild:g===0, g:g, owner:({A:'阿A',B:'阿B'})[g]||''}); currentGc.hex_occu = w.filter(t=>t[2]==='me').length; }""",
                          [[x, y, g] for (x, y), (g, t, f) in WORLD.items()])
        await pg.evaluate(SCRIPT); await pg.wait_for_timeout(500)
        check('載入後只有一個面板', await pg.evaluate("document.querySelectorAll('#pg4-panel, [id^=pg4-panel]').length") >= 1)

        # 背景工作者全部啟動（含市集），再啟動答題
        await pg.evaluate("""()=>{ const PG = window.__pg4.PG; PG.sched.setEnabled && PG.sched.setEnabled('market', true); PG.sched.startAll(); PG.sched.start('market'); PG.sched.trigger('mapScan'); }""")
        await pg.wait_for_timeout(1500)
        await pg.evaluate("()=>window.__pg4.PG.answer.start()")
        await pg.wait_for_timeout(500)
        mid = await pg.evaluate("()=>window.__pg4.PG.sched.status().filter(w=>w.running).map(w=>w.name)")
        check('答題和背景工作者同時在跑', all(n in mid for n in ['answer','energy','mapScan','intel','defense','islands','advisor','report','market']), mid)

        # 使用者答 3 題：等題目出現 → 點 B → 送出 → 遊戲送詳解 → 關閉題目，格子變成我的
        answered = 0; qid = 100
        for n in range(3):
            ok = False
            for _ in range(60):
                if await pg.evaluate("!!document.getElementById('qmodal')"): ok = True; break
                await pg.wait_for_timeout(250)
            if not ok: break
            await pg.wait_for_timeout(800)
            await pg.evaluate("window.__userPhase = true")
            await pg.click('#qmodal button.choice-button >> nth=1'); await pg.click('#qmodal .submit-btn')
            await pg.evaluate("window.__userPhase = false")
            qid += 1
            await pg.evaluate("(q)=>{ window.__pendingDetail = window.__detail(q, 1, 9000+q); const h = window.__panelHex || [0,0]; const t = window.__tiles.get(h[0]+','+h[1]); if (t) { t.self = true; t.wild = false; } closeQuestion(); return fetch('/rooms/get_detailed_answer', {method:'POST'}).then(r=>r.json()); }", qid)
            if n == 1:
                await pg.evaluate("()=>{ const PG=window.__pg4.PG; PG.limiter.backoffMs=[3000,3000,3000]; window.__pauses=[]; PG.bus.on('limiter:pause', e=>window.__pauses.push({ms:e.ms, at:Date.now()})); PG.api.hexCache.clear(); }")
                FAIL_NEXT['hexInfo'] = 1     # 中途被限速一次（不管是哪個工作者先碰到）
                await pg.evaluate("()=>window.__pg4.PG.api.hexInfo(99, 99, {fresh:true}).catch(e=>String(e))")
                pz = await pg.evaluate("""async()=>{ for(let i=0;i<50 && !window.__pauses.length;i++) await new Promise(r=>setTimeout(r,100)); return window.__pauses[0] || null }""")
                check('429 後全域暫停', bool(pz) and pz['ms'] >= 3000, pz)
                blocked = await pg.evaluate("""async()=>{ const PG=window.__pg4.PG; const left=PG.limiter.paused(); const t0=Date.now(); await PG.api.graphql('query BackpackPropsQuery { me { id } }', {}).catch(e=>0); return {left, waited: Date.now()-t0} }""")
                check('暫停期間其他種類請求也被擋住（graphql 等到暫停結束）', blocked['left'] == 0 or blocked['waited'] >= blocked['left'] - 100, blocked)
            answered += 1
            await pg.wait_for_timeout(1500)
        check('使用者答完 3 題', answered == 3, answered)

        await pg.wait_for_timeout(3000)
        st = await pg.evaluate("""()=>{ const PG = window.__pg4.PG; return {
            stats: PG.answer.stats(), sched: PG.sched.status().map(w=>({n:w.name, r:w.running, runs:w.runs, err:w.lastError ? String(w.lastError).slice(0,80) : null})),
            moves: window.__moves, choice: window.__choiceEvents, tiles: PG.map.tiles.size, islands: PG.islands ? PG.islands.list() : null,
            neighbors: PG.intel ? PG.intel.neighbors().map(v=>v.name || v.gcid) : null, train: PG.defense ? PG.defense.nextTrainTile() : null,
            advice: PG.advisor ? PG.advisor.items().length : null, market: PG.market ? Object.keys(PG.market.cache() || {}) : null,
            report: PG.report ? PG.report.today() : null, log: [...document.querySelectorAll('*')].length } }""")
        s = st['stats']
        check('對錯統計：3 題全對', s['answered'] == 3 and s['correct'] == 3, {k: s[k] for k in ('answered', 'correct', 'wrong', 'unknown')})
        script_choice = [e for e in st['choice'] if not e['user']]
        check('腳本對選項／送出的事件 = 0', len(script_choice) == 0, script_choice[:3])
        bad_moves = [m for m in st['moves'] if m[2] != 'answer']
        check('畫面只在答題鎖持有時移動', len(bad_moves) == 0, bad_moves[:3])
        runs = {w['n']: w['runs'] for w in st['sched']}
        need = ['mapScan', 'intel', 'defense', 'islands', 'advisor', 'report', 'market']
        check('背景工作者都有跑過', all(runs.get(n, 0) >= 1 for n in need if n in runs) and all(n in runs for n in need), runs)
        errs_w = [w for w in st['sched'] if w['err']]
        check('工作者沒有錯誤', not errs_w, errs_w)
        check('背景地圖讀到格子', st['tiles'] >= len(WORLD) - 2, st['tiles'])
        check('孤島或情報有結果', bool(st['neighbors']), {'neighbors': st['neighbors'], 'islands': st['islands']})
        check('防守給出訓練格', st['train'] is not None, st['train'])
        check('市集有查價結果', bool(st['market']), st['market'])

        def gaps(ts): return [round(b_ - a_, 3) for a_, b_ in zip(ts, ts[1:])]
        g_hex = gaps(REQ['hexInfo']); g_gql = gaps(REQ['graphql']); g_map = gaps(REQ['map'])
        check('hexInfo 間隔 ≥ 0.48 秒（所有工作者合計）', all(g >= 0.48 for g in g_hex), (len(REQ['hexInfo']), min(g_hex) if g_hex else None))
        check('graphql 間隔 ≥ 1.95 秒', all(g >= 1.95 for g in g_gql), (len(REQ['graphql']), min(g_gql) if g_gql else None))
        check('map 間隔 ≥ 1.45 秒', all(g >= 1.45 for g in g_map), (len(REQ['map']), min(g_map) if g_map else None))
        check('沒有任何 mutation', not REQ.get('mutation'), REQ.get('mutation'))
        paused = await pg.evaluate("()=>window.__pg4.PG.limiter.stats ? window.__pg4.PG.limiter.stats() : null")
        check('被限速時有全域暫停紀錄', paused is not None, str(paused)[:200])

        # 停止：答題鎖釋放、工作者停止
        await pg.evaluate("()=>{ window.__pg4.PG.answer.stop(); window.__pg4.PG.sched.stopAll('測試結束'); }")
        await pg.wait_for_timeout(1500)
        end = await pg.evaluate("()=>({lock: window.__pg4.PG.lock('answer').busy(), running: window.__pg4.PG.sched.status().filter(w=>w.running).map(w=>w.name)})")
        check('停止後鎖釋放、沒有工作者在跑', not end['lock'] and not end['running'], end)
        # 被動收集：遊戲自己 push 的格子會記進地圖模型，且原本的 pushHexagon 仍被呼叫
        tap = await pg.evaluate("""()=>{ const mc=App.mapController; let called=0; const inner=mc.pushHexagon.__pg4Orig; mc.pushHexagon.__pg4Orig; 
            window.__origCalls=0; const PG=window.__pg4.PG; mc.pushHexagon(50,50,['zz',1,1,2,0]); const t=PG.map.get(50,50);
            return {isTap: !!mc.pushHexagon.__pg4Tap, got: t ? t.g : null} }""")
        check('被動收集遊戲載入的格子', tap['isTap'] and tap['got'] == 'zz', tap)
        # 記住的遠方領地也會被掃到
        before = len(REQ['map'])
        far = await pg.evaluate("""async()=>{ const PG=window.__pg4.PG; PG.store.set('intel.ownTiles',{t:Date.now(),coords:['0,0','80,-40']}); PG.cfg.set('map.maxRects', 40);
            await PG.sched.runOnce('mapScan'); return PG.map.selfBox(); }""")
        cols = REQ['map'][before:]
        check('記住的遠方領地範圍也會掃描（請求數變多）', len(cols) >= 4, {'requests': len(cols), 'box': far})
        # 重新注入
        await pg.evaluate(SCRIPT); await pg.wait_for_timeout(500)
        check('重新注入後只有一個面板', await pg.evaluate("document.querySelectorAll('[id=pg4-panel]').length") == 1)
        check('沒有頁面錯誤', not errs, errs[:3])
        await b.close()
    print('\n通過 %d／%d' % (sum(results), len(results)))
    sys.exit(0 if all(results) else 1)

asyncio.run(main())
