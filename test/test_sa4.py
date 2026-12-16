#!/usr/bin/env python3
"""SA4 模組測試：vision / energy / report / review / market
用法：python3 test/test_sa4.py [stub|real|both]（預設 both：real 需要 src/10-core.js 與 src/12-api.js）
"""
import asyncio, base64, json, os, re, struct, sys, time, zlib
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'src')
MINE = ['34-vision.js', '50-energy.js', '52-report.js', '54-review.js', '56-market.js']


def rd(p):
    return open(p, encoding='utf-8').read()


def strip_module(s):
    return re.sub(r"^\s*if \(typeof module !== 'undefined'\) module\.exports = [^\n]*\n?", '', s, flags=re.M)


def assemble(mode):
    stub = rd(os.path.join(ROOT, 'test', 'stub_core_sa4.js'))
    if mode == 'stub':
        core = stub
    else:
        parts = [rd(os.path.join(SRC, '10-core.js')), rd(os.path.join(SRC, '12-api.js'))]
        parts.append(stub[stub.index('// ==== UI & BOOT ===='):])  # 真正的 UI 由 SA1 提供；這裡用測試 UI 承載分頁
        core = '\n'.join(parts)
    body = core + '\n' + '\n'.join(rd(os.path.join(SRC, f)) for f in MINE)
    return "(() => { 'use strict'; const PG = {};\n" + strip_module(body) + "\nPG.boot(); window.__pgT = PG; })();"


def png(w, h, rgb=(200, 30, 30)):
    raw = b''.join(b'\x00' + bytes(rgb) * w for _ in range(h))
    def chunk(t, d):
        c = struct.pack('>I', len(d)) + t + d
        return c + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')


HTML = rd(os.path.join(ROOT, 'ref', 'mock_page.html'))
OK, FAIL = [], []


def check(name, cond, info=''):
    (OK if cond else FAIL).append(name)
    print(('  PASS ' if cond else '  FAIL ') + name + ('' if cond else '  ' + str(info)[:300]))


MAKE_Q = """(opts) => {
  document.querySelectorAll('.ReactModal__Content').forEach(m => m.remove());
  const m = document.createElement('div'); m.className = 'ReactModal__Content ReactModal__Content--after-open';
  m.style.cssText = 'width:420px;height:360px;position:fixed;left:0;top:0;background:#fff;z-index:1';
  const q = document.createElement('div'); q.className = 'QuestionContent-question-content-x'; q.textContent = opts.text;
  for (const s of opts.qimgs || []) { const i = document.createElement('img'); i.src = s; i.width = 40; q.appendChild(i); }
  m.appendChild(q);
  window.__choiceClicks = window.__choiceClicks || [];
  const btns = ['甲', '乙', '丙', '丁'].map((t, k) => { const b = document.createElement('button'); b.className = 'choice-button'; b.textContent = t;
    b.style.cssText = 'display:block;width:100px;height:30px';
    if (opts.oimg && k === 1) { const i = document.createElement('img'); i.src = opts.oimg; i.width = 20; b.appendChild(i); }
    for (const ev of ['click', 'mousedown', 'mouseup', 'pointerdown']) b.addEventListener(ev, () => window.__choiceClicks.push(ev + ':' + t), true);
    m.appendChild(b); return b; });
  document.body.appendChild(m);
  return true;
}"""
Q_ARG = "() => { const m = document.querySelector('.ReactModal__Content--after-open'); const btns = [...m.querySelectorAll('button.choice-button')]; return { modal: m, qText: m.querySelector('[class*=QuestionContent-question-content]').textContent, btns, opts: btns.map(b => b.textContent), imgs: [] }; }"


async def run_mode(mode):
    print('=== 模式：%s ===' % mode)
    script = assemble(mode)
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context()
        pg = await ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        state = {'tags': ['qwen3:8b'], 'caps': ['completion'], 'chat': [], 'chat_delay': 0, 'gql': [], 'answer': 'B'}
        IMG = png(1200, 600)

        async def page_route(r):
            await r.fulfill(status=200, content_type='text/html; charset=utf-8', body=HTML)

        async def ollama(r):
            url = r.request.url
            hdr = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*'}
            if r.request.method == 'OPTIONS':
                await r.fulfill(status=204, headers=hdr); return
            if url.endswith('/api/tags'):
                await r.fulfill(status=200, headers=hdr, content_type='application/json', body=json.dumps({'models': [{'name': n} for n in state['tags']]})); return
            if url.endswith('/api/show'):
                await r.fulfill(status=200, headers=hdr, content_type='application/json', body=json.dumps({'capabilities': state['caps']})); return
            if url.endswith('/api/chat'):
                state['chat'].append(json.loads(r.request.post_data))
                if state['chat_delay']:
                    await asyncio.sleep(state['chat_delay'])
                txt = '圖中是紅色長方形，和選項乙相符。\n答案：' + state['answer']
                await r.fulfill(status=200, headers=hdr, content_type='application/json', body=json.dumps({'message': {'role': 'assistant', 'content': txt}, 'done': True})); return
            await r.fulfill(status=404, headers=hdr, body='')

        async def img_same(r):
            await r.fulfill(status=200, content_type='image/png', body=IMG)

        async def img_cdn(r):
            await r.fulfill(status=200, content_type='image/png', headers={'Access-Control-Allow-Origin': '*'}, body=png(50, 50, (0, 0, 200)))

        async def gql(r):
            body = json.loads(r.request.post_data)
            q = body['query']
            m = re.match(r'\s*(query|mutation)\s+(\w+)', q)
            state['gql'].append({'t': time.time(), 'kind': m.group(1), 'op': m.group(2), 'vars': body.get('variables')})
            if m.group(2) == 'BackpackPropsQuery':
                props = [{'id': i, 'prop': {'__typename': 'P', 'name': n, 'kind': k, 'id': i}} for i, (n, k) in enumerate([('snowman', 'terrain_prop'), ('snow', 'terrain_prop'), ('shield', 'land_prop'), ('snowman', 'terrain_prop')])]
                data = {'me': {'gamecharacter': {'props': props, 'id': 1}, 'id': 1}}
            else:
                name = body['variables']['propName']
                rows = {'snowman': [(100, 1), (300, 2), (90, 1), (1000, 2), (5, 1, 'snowman_big')], 'snow': [(10, 1), (20, 2)]}[name]
                edges = [{'node': {'id': i, 'prop': {'__typename': 'P', 'name': (x[2] if len(x) > 2 else name), 'id': 9}, 'propQuantity': x[1], 'propUnitPrice': x[0], 'grossPrice': x[0], 'expiredTimestamp': 0, 'unpurchasableReasonCode': None, 'serviceTaxForBuyer': 0}, 'cursor': str(i)} for i, x in enumerate(rows)]
                data = {'currentTime': 0, 'course': {'gameTransactionItems': {'edges': edges, 'pageInfo': {'endCursor': None, 'hasNextPage': False}}, 'id': 1}, 'me': {'id': 1}}
            await r.fulfill(status=200, content_type='application/json', body=json.dumps({'data': data}))

        await pg.route('http://localhost:11434/**', ollama)
        await pg.route('https://www.pagamo.org/assets/**', img_same)
        await pg.route('https://cdn.example.com/**', img_cdn)
        await pg.route('https://www.pagamo.org/graphql', gql)
        await pg.route('https://www.pagamo.org/map*', page_route)
        await pg.goto('https://www.pagamo.org/map?course_code=ABC123')
        await pg.evaluate(script)
        await pg.evaluate("() => { const PG = window.__pgT; window.__beeps = 0; PG.util.beep = () => { window.__beeps++; }; window.__ev = []; for (const e of ['energy:threshold','territory:lost']) PG.bus.on(e, d => window.__ev.push([e, d])); }")
        await pg.wait_for_timeout(200)

        # ---------- vision ----------
        print('[vision]')
        r = await pg.evaluate("async () => { const PG = window.__pgT; const ok = await PG.vision.available(true); return { ok, st: PG.vision.status(), ui: (document.getElementById('pg4-vision-state')||{}).textContent } }")
        check('vision 未安裝 → 回傳 false', r['ok'] is False, r)
        check('vision 未安裝 → 狀態有安裝指令', '未安裝看圖模型' in r['st'] and 'ollama pull gemma3:4b' in r['st'], r)
        check('vision 分頁顯示狀態', 'ollama pull' in (r['ui'] or ''), r)
        await pg.evaluate(MAKE_Q, {'text': '圖中是什麼形狀？', 'qimgs': ['https://www.pagamo.org/assets/q1.png']})
        r = await pg.evaluate("async () => { const PG = window.__pgT; const q = (" + Q_ARG + ")(); const res = await PG.vision.suggest(q); return { res, st: PG.state ? PG.state.status : null, outl: q.btns.map(b => b.style.outline) } }")
        check('未安裝時 suggest 回 null 且不畫框', r['res'] is None and not any(r['outl']), r)
        check('未安裝時不呼叫 /api/chat', len(state['chat']) == 0)

        state['tags'] = ['qwen3:8b', 'gemma3:4b']
        state['caps'] = ['completion', 'vision']
        r = await pg.evaluate("async () => { const PG = window.__pgT; const cached = await PG.vision.available(); const forced = await PG.vision.available(true); return { cached, forced, st: PG.vision.status() } }")
        check('可用性有快取（10 分鐘內不重查）', r['cached'] is False, r)
        check('強制重查 → 可用', r['forced'] is True and 'gemma3:4b' in r['st'], r)

        data_url = 'data:image/png;base64,' + base64.b64encode(png(30, 30, (0, 200, 0))).decode()
        await pg.evaluate(MAKE_Q, {'text': '圖中是什麼形狀？', 'qimgs': ['https://www.pagamo.org/assets/q1.png', data_url], 'oimg': 'https://cdn.example.com/o.png'})
        await pg.wait_for_timeout(300)
        r = await pg.evaluate("async () => { const PG = window.__pgT; const q = (" + Q_ARG + ")(); const res = await PG.vision.suggest(q); return { res, outl: q.btns.map(b => b.style.outline), titles: q.btns.map(b => b.title) } }")
        check('vision suggest 回傳字母 B', r['res'] and r['res']['letter'] == 'B' and r['res']['reason'], r)
        check('紫框只畫在 B', 'rgb(106, 27, 154)' in r['outl'][1] and not r['outl'][0] and not r['outl'][2], r)
        check('title = 看圖 AI 建議', r['titles'][1] == '看圖 AI 建議', r)
        msg = state['chat'][-1]['messages'][-1] if state['chat'] else {}
        imgs = msg.get('images', [])
        check('送出 3 張圖（題目 2 + 選項 1）', len(imgs) == 3, len(imgs))
        check('base64 沒有 data: 前綴', all(not i.startswith('data:') and len(i) > 50 for i in imgs))
        check('模型 = gemma3:4b、prompt 有「答案：字母」', state['chat'] and state['chat'][-1]['model'] == 'gemma3:4b' and '答案：字母' in msg.get('content', ''))
        dims = await pg.evaluate("async (b64) => { const i = new Image(); i.src = 'data:image/jpeg;base64,' + b64; await i.decode(); return [i.naturalWidth, i.naturalHeight]; }", imgs[0] if imgs else '')
        check('大圖縮到最長邊 768', dims == [768, 384], dims)

        # 題目換掉 → 不標
        state['chat_delay'] = 1.0
        r = await pg.evaluate("async () => { const PG = window.__pgT; const q = (" + Q_ARG + ")(); q.btns.forEach(b => { b.style.outline = ''; b.title = ''; }); const p = PG.vision.suggest(q); await new Promise(r => setTimeout(r, 400)); q.modal.querySelector('[class*=QuestionContent-question-content]').firstChild.textContent = '另一題'; const res = await p; return { res, outl: q.btns.map(b => b.style.outline) } }")
        check('題目已換 → 不畫框、回 null', r['res'] is None and not any(r['outl']), r)
        state['chat_delay'] = 0
        # 視窗關掉 → 不標
        state['chat_delay'] = 1.0
        r = await pg.evaluate("async () => { const PG = window.__pgT; const q = (" + Q_ARG + ")(); const p = PG.vision.suggest(q); await new Promise(r => setTimeout(r, 400)); q.modal.remove(); const res = await p; return { res, outl: q.btns.map(b => b.style.outline) } }")
        check('視窗已關 → 不畫框', r['res'] is None and not any(r['outl']), r)
        state['chat_delay'] = 0
        r = await pg.evaluate("() => window.__pgT.vision._test.parseAnswer('理由一\\n理由二\\n答案：(c)', 4)")
        check('parseAnswer 解析「答案：(c)」', r['letter'] == 'C' and '理由一' in r['reason'], r)
        check('沒有任何選項被點擊', await pg.evaluate("() => (window.__choiceClicks||[]).length") == 0)

        # ---------- energy ----------
        print('[energy]')
        await pg.evaluate("() => { document.querySelectorAll('.ReactModal__Content').forEach(m => m.remove()); const PG = window.__pgT; window.__started = 0; PG.answer = { start() { window.__started++; }, running: () => false }; PG.cfg.set('energy.threshold', 250); PG.cfg.set('energy.guard', true); PG.ui.refresh('energy'); }")
        await pg.wait_for_timeout(300)
        r = await pg.evaluate("() => ({ ev: window.__ev.length, eta: document.getElementById('pg4-energy-eta').textContent, cur: document.getElementById('pg4-energy-cur').textContent, cb: document.getElementById('pg4-energy-guard').checked, thr: document.getElementById('pg4-energy-threshold').value })")
        check('200 < 250 不觸發', r['ev'] == 0, r)
        check('體力分頁：目前體力與預估時間', '200/300' in r['cur'] and '4 小時 10 分' in r['eta'] and r['cb'] and r['thr'] == '250', r)
        title0 = await pg.title()
        await pg.evaluate("() => document.getElementById('user_quota').setAttribute('energy', '255/300')")
        await pg.wait_for_timeout(200)
        r = await pg.evaluate("() => ({ ev: window.__ev.map(e => e[0]), d: window.__ev[0] && window.__ev[0][1], started: window.__started, beeps: window.__beeps })")
        check('到門檻 emit energy:threshold', r['ev'] == ['energy:threshold'] and r['d'] == {'current': 255, 'max': 300}, r)
        check('到門檻呼叫 PG.answer.start 並嗶聲', r['started'] == 1 and r['beeps'] >= 1, r)
        titles = set()
        for _ in range(6):
            titles.add(await pg.title()); await pg.wait_for_timeout(300)
        check('標題閃爍', any('⚡體力 255' in t for t in titles) and title0 in titles, titles)
        await pg.evaluate("() => document.getElementById('user_quota').setAttribute('energy', '260/300')")
        await pg.wait_for_timeout(200)
        check('同一次到門檻不重複觸發', await pg.evaluate("() => window.__started") == 1)
        await pg.evaluate("() => { window.__pgFiring = true; document.getElementById('tiled_container').dispatchEvent(new MouseEvent('click', { bubbles: true })); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })); setTimeout(() => { window.__pgFiring = false; }, 0); }")
        await pg.wait_for_timeout(1300)
        r = await pg.evaluate("() => window.__pgT.energy.TitleFlash.active()")
        check('__pgFiring 時腳本事件不停止閃爍', r is True, r)
        await pg.mouse.click(600, 500)
        await pg.wait_for_timeout(1200)
        r = await pg.evaluate("() => ({ a: window.__pgT.energy.TitleFlash.active(), t: document.title })")
        check('使用者點一下就停止閃爍、還原標題', r['a'] is False and r['t'] == title0, (r, title0))
        # 再降到門檻以下再上來 → 重新觸發；答題中則不觸發
        await pg.evaluate("() => { document.getElementById('user_quota').setAttribute('energy', '100/300'); }")
        await pg.wait_for_timeout(100)
        await pg.evaluate("() => { window.__pgT.answer.running = () => true; document.getElementById('user_quota').setAttribute('energy', '290/300'); }")
        await pg.wait_for_timeout(200)
        check('答題中不觸發', await pg.evaluate("() => window.__started") == 1)
        await pg.evaluate("() => { window.__pgT.answer.running = () => false; window.__pgT.energy.check(); window.__pgT.energy.TitleFlash.stop(); }")
        check('答題停止後重新檢查會觸發', await pg.evaluate("() => window.__started") == 2)
        # 元素被換掉 → 重新綁定（直接用 check 模擬 30 秒的重查）
        await pg.evaluate("() => { const PG = window.__pgT; PG.cfg.set('energy.guard', false); const o = document.getElementById('user_quota'); const n = o.cloneNode(); n.setAttribute('energy', '10/300'); o.replaceWith(n); PG.energy.check(); }")
        r = await pg.evaluate("() => document.getElementById('pg4-energy-cur').textContent")
        check('元素替換後讀到新體力', '10/300' in r, r)

        # territory
        await pg.evaluate("() => { const PG = window.__pgT; window.__scans = 0; PG.sched.register({ name: 'mapScan', label: 'm', intervalMs: 600000, enabledByDefault: true, run: async () => { window.__scans++; } }); PG.sched.start('mapScan'); window.currentGc.hex_occu = 50; PG.energy.checkTerritory(); }")
        await pg.wait_for_timeout(200)
        s0 = await pg.evaluate("() => window.__scans")
        await pg.evaluate("() => { window.__ev = []; window.currentGc.hex_occu = 47; window.__pgT.energy.checkTerritory(); }")
        await pg.wait_for_timeout(300)
        r = await pg.evaluate("() => ({ ev: window.__ev, scans: window.__scans })")
        check('格數減少 emit territory:lost n=3', len(r['ev']) == 1 and r['ev'][0][0] == 'territory:lost' and r['ev'][0][1]['n'] == 3, r)
        check('格數減少 trigger mapScan', r['scans'] == s0 + 1, (s0, r))
        await pg.evaluate("() => { window.currentGc.hex_occu = 49; window.__pgT.energy.checkTerritory(); }")
        check('格數增加不警報', await pg.evaluate("() => window.__ev.length") == 1)
        await pg.evaluate("() => { window.currentGc.hex_occu = 45; }")
        await pg.wait_for_timeout(5600)
        r = await pg.evaluate("() => window.__ev.map(e => e[1].n)")
        check('工作者 5 秒輪詢也會偵測到', r == [3, 4], r)

        # ---------- report ----------
        print('[report]')
        await pg.evaluate("""() => { const PG = window.__pgT; PG.report._reset(); delete PG.answer.stats; window.currentGc.hex_occu = 45; PG.report.sample();
          const e = (n, d) => PG.bus.emit(n, Object.assign({ at: Date.now() }, d));
          e('answer:result', { correct: true }); e('answer:result', { correct: true }); e('answer:result', { correct: false }); e('answer:result', { correct: null });
          e('answer:opened', { kind: 'attack' }); e('answer:opened', { kind: 'train' });
          e('tile:captured', { kind: 'wild' }); e('tile:captured', { kind: 'attack' }); e('tile:missed', { kind: 'attack' });
          e('territory:lost', { n: 2 }); e('islands:updated', { islands: [1, 2, 3] });
          PG.intel = { neighbors: () => [{ dangerous: true, hits: 3 }, { dangerous: false, hits: 1 }] };
          window.currentGc.hex_occu = 48; PG.report.sample(); PG.report.save(); PG.ui.refresh('report'); }""")
        r = await pg.evaluate("() => window.__pgT.report.today()")
        check('今日作答/對/錯', (r['answered'], r['correct'], r['wrong'], r['unknown']) == (4, 2, 1, 1), r)
        check('拿下/失手依類別', r['captured']['wild'] == 1 and r['captured']['attack'] == 1 and r['missed']['attack'] == 1, r)
        check('被佔/體力估計/格數/威脅/孤島', r['lost'] == 2 and r['energySpent'] == 25 and r['tilesStart'] == 45 and r['tilesEnd'] == 48 and r['threats'] == 1 and r['threatHits'] == 4 and r['islands'] == 3, r)
        await pg.evaluate("() => { const PG = window.__pgT; let n = 100; PG.answer.stats = () => ({ cost: { attack: { energy: n }, train: { energy: 0 } } }); PG.report.sample(); n = 130; PG.report.sample(); }")
        r = await pg.evaluate("() => window.__pgT.report.today().energySpent")
        check('有 PG.answer.stats 時用差值算體力', r == 55, r)
        r = await pg.evaluate("() => { const s = document.getElementById('pg4-report-chart'); return { ns: s && s.namespaceURI, rects: s ? s.querySelectorAll('rect').length : 0, rows: document.querySelectorAll('#pg4-report-table tr').length, today: document.getElementById('pg4-report-today').textContent } }")
        check('SVG 長條圖（7 天 × 2）', r['ns'] == 'http://www.w3.org/2000/svg' and r['rects'] == 14, r)
        check('7 天表格', r['rows'] == 8, r)
        check('今日摘要文字', '作答 4 題' in r['today'] and '正確率 67%' in r['today'], r)
        async with pg.expect_download() as dl:
            await pg.click('#pg4-report-export')
        d = await dl.value
        check('匯出今日戰報 .html', d.suggested_filename.startswith('pagamo-report-') and d.suggested_filename.endswith('.html'), d.suggested_filename)
        # 保留 60 天：直接用 days 物件測
        r = await pg.evaluate("() => { const PG = window.__pgT; for (let i = 0; i < 70; i++) PG.report.day('2025-' + String(1 + Math.floor(i / 28)).padStart(2, '0') + '-' + String(1 + i % 28).padStart(2, '0')); PG.report.save(); return Object.keys(JSON.parse(localStorage.getItem('pg4.report.days'))).length; }")
        check('只保留 60 天', r == 60, r)
        check('今天仍保留', await pg.evaluate("() => !!JSON.parse(localStorage.getItem('pg4.report.days'))[window.__pgT.util.today()]"))

        # ---------- review ----------
        print('[review]')
        book = [
            {'qText': '1+1=?', 'opts': ['1', '2', '3'], 'picked': '1', 'right': ['2'], 'expl': '<b>一加一</b>等於二', 'infoId': 11, 'qid': 101},
            {'qText': '台灣最高的山？', 'opts': ['玉山', '雪山'], 'picked': '雪山', 'right': ['玉山'], 'expl': '', 'infoId': 12},
            {'qText': '1+1=?', 'opts': ['1', '2', '3'], 'picked': '3', 'right': ['2'], 'expl': '重複', 'infoId': 11, 'qid': 101},
        ]
        await pg.evaluate("(b) => { localStorage.setItem('pgHelperWrongBook_v1', JSON.stringify(b)); delete window.__pgT.answer.wrongBook; window.__pgT.review._reset(); window.__pgT.ui.refresh('review'); }", book)
        r = await pg.evaluate("() => ({ items: window.__pgT.review.items().map(i => i.id), c: document.getElementById('pg4-review-counts').textContent })")
        check('讀取舊錯題本並去重', r['items'] == ['q101', 'i12'] and '錯題 2 題' in r['c'], r)
        r = await pg.evaluate("""() => { const R = window.__pgT.review; const a = R.answer('q101', '1'); const b = R.answer('q101', '2'); const c = R.answer('q101', '2'); const d = R.answer('i12', '玉山'); const e = R.answer('i12', '雪山'); const f = R.answer('i12', '玉山');
           return { a, b, c, d, e, f, counts: R.counts() } }""")
        check('答錯 → 不熟練', r['a']['correct'] is False and r['a']['mastered'] is False, r['a'])
        check('連對 2 次 → 熟練', r['b']['mastered'] is False and r['c']['mastered'] is True, (r['b'], r['c']))
        check('中間答錯會重算連對', r['d']['streak'] == 1 and r['e']['streak'] == 0 and r['f']['mastered'] is False, (r['d'], r['e'], r['f']))
        check('熟練計數', r['counts'] == {'total': 2, 'mastered': 1, 'todo': 1}, r['counts'])
        await pg.evaluate("() => window.__pgT.ui.refresh('review')")
        r = await pg.evaluate("() => ({ q: document.getElementById('pg4-review-q').textContent, opts: [...document.querySelectorAll('.pg4-rv-opt')].map(b => b.textContent) })")
        check('已熟練預設隱藏', r['q'] == '台灣最高的山？', r)
        await pg.click('.pg4-rv-opt[data-i="1"]')
        r = await pg.evaluate("() => ({ res: document.getElementById('pg4-review-result').textContent, m: window.__pgT.review.mastery('i12') })")
        check('面板作答：顯示答錯與正解', '答錯' in r['res'] and '玉山' in r['res'] and r['m']['wrong'] == 2, r)
        await pg.click('#pg4-review-showall')
        r = await pg.evaluate("() => document.getElementById('pg4-review-counts').textContent + '|' + window.__pgT.review.items().length")
        await pg.click('#pg4-review-shuffle')
        seen = set()
        for _ in range(3):
            seen.add(await pg.evaluate("() => document.getElementById('pg4-review-q').textContent"))
            await pg.click('#pg4-review-skip')
        check('顯示已熟練後兩題都會出現', seen == {'1+1=?', '台灣最高的山？'}, seen)
        await pg.evaluate("() => { const PG = window.__pgT; PG.answer.wrongBook = () => [{ qText: '新題', opts: ['a', 'b'], right: 'b', qid: 7 }]; }")
        r = await pg.evaluate("() => window.__pgT.review.items().map(i => i.id + ':' + i.right.join())")
        check('優先用 PG.answer.wrongBook()', r == ['q7:b'], r)
        check('複習沒有點到遊戲選項', await pg.evaluate("() => (window.__choiceClicks||[]).length") == 0)

        # ---------- market ----------
        print('[market]')
        await pg.evaluate("() => window.__pgT.ui.refresh('market')")
        await pg.click('#pg4-market-go')
        await pg.wait_for_function("() => /查價完成|查價失敗/.test(document.getElementById('pg4-market-progress').textContent)", timeout=20000)
        ops = [g['op'] for g in state['gql']]
        kinds = {g['kind'] for g in state['gql']}
        check('只送兩種查詢', ops == ['BackpackPropsQuery', 'ProductListQuery', 'ProductListQuery'], ops)
        check('沒有 mutation', kinds == {'query'}, kinds)
        gaps = [state['gql'][i + 1]['t'] - state['gql'][i]['t'] for i in range(len(state['gql']) - 1)]
        check('limiter 間隔 ≥ 2 秒', all(g >= 1.9 for g in gaps), gaps)
        check('variables 正確', state['gql'][1]['vars'] == {'courseCode': 'ABC123', 'orderBy': 'created_at_desc', 'propName': 'snowman', 'first': 60}, state['gql'][1]['vars'])
        r = await pg.evaluate("() => window.__pgT.market.cache().items")
        sm = next(i for i in r if i['name'] == 'snowman')
        sn = next(i for i in r if i['name'] == 'snow')
        check('snowman：過濾同名、最低 90、中位 125', sm == {'name': 'snowman', 'count': 4, 'low': 90, 'median': 125}, sm)
        check('snow：最低 10、中位 10', sn == {'name': 'snow', 'count': 2, 'low': 10, 'median': 10}, sn)
        r = await pg.evaluate("() => ({ rows: [...document.querySelectorAll('#pg4-market-table tr[data-name]')].map(t => t.dataset.name), note: document.getElementById('pg4-tab-market').textContent })")
        check('表格依中位價由高到低', r['rows'] == ['snowman', 'snow'], r)
        check('註明賣家開價', '這是賣家開價，不是成交價' in r['note'])
        n0 = len(state['gql'])
        await pg.evaluate("() => window.__pgT.market.refresh()")
        check('6 小時快取內不重查', len(state['gql']) == n0)

        check('沒有頁面錯誤', not errs, errs)
        await b.close()


def static_checks():
    print('[static]')
    bad = re.compile(r'自動點|auto.?click|native.?click|isTrusted|playwright|submitSuggested|innerHTML|insertAdjacentHTML|DOMParser|outerHTML', re.I)
    hits = []
    for f in MINE:
        for i, line in enumerate(rd(os.path.join(SRC, f)).split('\n'), 1):
            if bad.search(line):
                hits.append('%s:%d' % (f, i))
    check('src 沒有禁止字眼／innerHTML', not hits, hits)
    mk = rd(os.path.join(SRC, '56-market.js'))
    check('market 原始碼沒有 mutation', 'mutation' not in mk.lower())
    for f in MINE:
        s = rd(os.path.join(SRC, f))
        if '.click()' in s and f != '52-report.js':
            check('只有下載用的 a.click()：' + f, False)


async def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else 'both'
    static_checks()
    modes = ['stub', 'real'] if mode == 'both' else [mode]
    if 'real' in modes and not (os.path.exists(os.path.join(SRC, '10-core.js')) and os.path.exists(os.path.join(SRC, '12-api.js'))):
        print('（沒有 src/10-core.js 或 12-api.js，略過 real 模式）'); modes.remove('real')
    for m in modes:
        await run_mode(m)
    print('\n通過 %d，失敗 %d' % (len(OK), len(FAIL)))
    if FAIL:
        print('失敗：', FAIL); sys.exit(1)

asyncio.run(main())
