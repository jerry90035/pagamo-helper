#!/usr/bin/env python3
"""答題工作者（src/30-answer.js、src/32-ollama.js）的模擬頁測試。
用法：python3 test/test_answer.py [--real]
  預設用 test/stub_core.js 當核心；--real 改用 src/10-core.js 等 SA1 的正式核心。
每個情境都檢查：腳本從來沒有對題目選項或送出按鈕送出任何事件。
"""
import asyncio, json, os, re, sys, glob
from urllib.parse import parse_qs
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REAL = '--real' in sys.argv
MOCK = open(os.path.join(ROOT, 'test', 'mock_answer.html'), encoding='utf-8').read()


def src(name):
    s = open(os.path.join(ROOT, 'src', name), encoding='utf-8').read()
    return re.sub(r"^\s*if \(typeof module !== 'undefined'\) module\.exports = [^\n]*\n?", '', s, flags=re.M)


def assemble():
    parts = []
    if REAL:
        for f in sorted(glob.glob(os.path.join(ROOT, 'src', '1*.js'))):
            parts.append(src(os.path.basename(f)))
    else:
        parts.append(open(os.path.join(ROOT, 'test', 'stub_core.js'), encoding='utf-8').read())
    if os.path.exists(os.path.join(ROOT, 'src', '20-analysis.js')):
        parts.append(src('20-analysis.js'))
    parts += [src('30-answer.js'), src('32-ollama.js')]
    return "(() => { 'use strict'; const PG = {}; window.__PGT = PG;\n" + '\n'.join(parts) + "\n})();"


SCRIPT = assemble()
HEX = {}          # 'x,y' -> hexagon_info data
OLLAMA = {'content': '因為 1+1=2\n答案：B', 'delay': 0.05, 'calls': 0}
RESULTS = []


async def new_page(browser, local=None):
    ctx = await browser.new_context(viewport={'width': 1000, 'height': 700})
    pg = await ctx.new_page()
    pg.errors = []
    pg.on('pageerror', lambda e: pg.errors.append(str(e)))

    async def hexinfo(route):
        body = parse_qs(route.request.post_data or '')
        k = body.get('x', ['?'])[0] + ',' + body.get('y', ['?'])[0]
        d = HEX.get(k, {'owner_nickname': '敵人A', 'current_hp': 50, 'max_hp': 100, 'monster_list': [], 'cant_fight_status': None})
        await route.fulfill(status=200, content_type='application/json', body=json.dumps({'status': 'ok', 'data': d}))

    async def ollama(route):
        OLLAMA['calls'] += 1
        await asyncio.sleep(OLLAMA['delay'])
        try:
            await route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'},
                                body=json.dumps({'message': {'content': OLLAMA['content']}}))
        except Exception:
            pass

    await ctx.route('https://www.pagamo.org/map*', lambda r: r.fulfill(status=200, content_type='text/html; charset=utf-8', body=MOCK))
    await ctx.route('**/api/v2/map/hexagon_info', hexinfo)
    await ctx.route('http://localhost:11434/**', ollama)
    await ctx.route('**/*.png', lambda r: r.fulfill(status=200, content_type='image/png', body=b''))
    await ctx.route('https://www.google.com/**', lambda r: r.fulfill(status=200, content_type='text/html', body='<html></html>'))
    await pg.goto('https://www.pagamo.org/map?test=1')
    if local:
        await pg.evaluate('o => { for (const [k, v] of Object.entries(o)) localStorage.setItem(k, JSON.stringify(v)); }', local)
    await pg.evaluate(SCRIPT)
    if REAL:  # 正式核心：把 bus／log／status 也記到 window，測試用同一套檢查
        await pg.evaluate("""() => { const P = __PGT, oe = P.bus.emit.bind(P.bus);
          P.bus.emit = (e, d) => { (window.__busLog = window.__busLog || []).push([e, d]); return oe(e, d); };
          P.bus.on('log', e => { (window.__logs = window.__logs || []).unshift(e.msg); });
          P.bus.on('status', s => { window.__status = s; }); }""")
    await pg.evaluate("""() => { const P = __PGT; P.cfg.set('answer.waitMinMs', 100); P.cfg.set('answer.waitMaxMs', 150); P.cfg.set('answer.beep', false); }""")
    return ctx, pg


WORLD = """() => { setTile(0,0,{self:true,g:'me'}); setTile(1,0,{self:true,g:'me'}); setTile(2,0,{self:true,g:'me'}); setTile(0,1,{self:true,g:'me'}); }"""


async def script_choice_events(pg):
    return await pg.evaluate("() => __choiceEvents.filter(e => !e.user).length")


async def wait(pg, fn, timeout=8000, arg=None):
    await pg.wait_for_function(fn, arg=arg, timeout=timeout)


async def bus(pg, name):
    return await pg.evaluate("n => (window.__busLog || []).filter(e => e[0] === n).map(e => e[1])", name)


async def user_click(pg, idx):
    await pg.evaluate("() => { window.__userPhase = true; }")
    await pg.locator('button.choice-button').nth(idx).click()
    await pg.evaluate("() => { window.__userPhase = false; }")


async def stop_and_check(pg):
    await pg.evaluate("() => __PGT.answer.stop()")
    await wait(pg, "() => !__PGT.answer.running() && !__PGT.answer._t.S.loopActive", 4000)


def check(name, cond, info=''):
    RESULTS.append((name, bool(cond), info))
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else '  ' + str(info)))


# ---------------------------------------------------------------- 情境
async def t_wrong_pick(b):
    ctx, pg = await new_page(b)
    await pg.evaluate("() => showQuestion({ text: '1+1=?', opts: ['1', '2', '3', '4'] })")
    await pg.evaluate("() => __PGT.answer.start()")
    await wait(pg, "() => document.querySelectorAll('button.choice-button')[1].style.outline.includes('4px')")
    outl = await pg.evaluate("() => [...document.querySelectorAll('button.choice-button')].map(b => b.style.outline)")
    check('AI 建議畫藍框在 B', 'rgb(21, 101, 192)' in outl[1] and not outl[0], outl)
    check('續接已開的題目（開始時題目已開著）', OLLAMA['calls'] >= 1)
    await user_click(pg, 2)  # 使用者選 C（錯）
    await pg.evaluate("() => { __PGT.bus.emit('net:detail', __detail(111, 0, 999)); closeQuestion(); }")
    await wait(pg, "() => __PGT.answer.stats().answered === 1")
    st = await pg.evaluate("() => __PGT.answer.stats()")
    wb = await pg.evaluate("() => __PGT.answer.wrongBook()")
    check('答錯：統計 wrong=1 correct=0', st['wrong'] == 1 and st['correct'] == 0, st)
    check('答錯：進錯題本、記下你選的', len(wb) == 1 and wb[0]['picked'] == '3' and wb[0]['right'] == ['1'] and wb[0]['infoId'] == 999, wb)
    res = await bus(pg, 'answer:result')
    check('發出 answer:result correct=false', len(res) == 1 and res[0]['correct'] is False and res[0]['qid'] == 111, res)
    await pg.evaluate("() => { showQuestion({ text: '1+1=?', opts: ['1', '2', '3', '4'] }); __PGT.bus.emit('net:detail', __detail(111, 0, 999)); __PGT.bus.emit('net:detail', __detail(111, 0, 999)); closeQuestion(); }")
    await pg.wait_for_timeout(300)
    st2 = await pg.evaluate("() => __PGT.answer.stats()")
    check('同一個 question.id 重複詳解不重算', st2['answered'] == 1 and st2['wrong'] == 1 and len(await bus(pg, 'answer:result')) == 1, st2)
    txt = await pg.evaluate("() => __PGT.answer.wrongBookText()")
    check('錯題本匯出有 A/B/C 字母', '你選：C. 3' in txt and '正解：A. 1' in txt and '   B. 2' in txt, txt)
    bank = await pg.evaluate("() => __PGT.answer.lookup({ qText: '1+1=?', opts: ['1','2','3','4'], imgs: '' })")
    check('正解存進題庫', bank and bank['answer'] == '1' and bank['legacy'] is False, bank)
    await stop_and_check(pg)
    check('wrong_pick：腳本沒碰選項／送出', await script_choice_events(pg) == 0)
    await ctx.close()


async def t_bank_colors(b):
    legacy_key = '小品喝了145杯牛奶##05|145|2##'
    v2_key = '2.5+1=?##3.5|35|4##'
    local = {'pgHelperBank_v1': {legacy_key: '1.45'}, 'pgHelperBank_v2': {v2_key: '3.5'},
             'pgHelperWrongBook_v1': [{'qText': '舊題', 'opts': ['a', 'b'], 'picked': 'a', 'right': ['b'], 'time': 't'}]}
    ctx, pg = await new_page(b, local)
    await pg.evaluate("() => showQuestion({ text: '小品喝了1.45杯牛奶', opts: ['1.45', '2', '0.5'] })")
    await pg.evaluate("() => __PGT.answer.start()")
    await wait(pg, "() => document.querySelector('button.choice-button').style.outline.includes('4px')")
    outl = await pg.evaluate("() => [...document.querySelectorAll('button.choice-button')].map(b => b.style.outline)")
    check('舊題庫命中畫黃框', 'rgb(249, 168, 37)' in outl[0] and not outl[1], outl)
    await pg.evaluate("() => showQuestion({ text: '2.5+1=?', opts: ['35', '3.5', '4'] })")
    await wait(pg, "() => document.querySelectorAll('button.choice-button')[1].style.outline.includes('4px')")
    outl = await pg.evaluate("() => [...document.querySelectorAll('button.choice-button')].map(b => b.style.outline)")
    check('v2 題庫（保留小數點）畫綠框且不標 35', 'rgb(46, 125, 50)' in outl[1] and not outl[0], outl)
    st = await pg.evaluate("() => __PGT.answer.stats()")
    check('舊錯題本已搬移、題庫數正確', st['wrongBook'] == 1 and st['bank'] == 1 and st['legacyBank'] >= 44 and st['fromBank'] == 2, st)
    check('沒有問 AI', st['asked'] == 0, st)
    await stop_and_check(pg)
    check('bank：腳本沒碰選項／送出', await script_choice_events(pg) == 0)
    await ctx.close()


async def t_image(b):
    ctx, pg = await new_page(b)
    await pg.evaluate("""() => { __PGT.vision = { available: async () => true, suggest: async q => { window.__visionQ = q.qText; window.__visionHasImg = q.hasImg; return { letter: 'C', reason: '看圖' }; } };
      showQuestion({ text: '圖中有幾個蘋果？', opts: ['1', '2', '3'], img: 'apple.png' }); }""")
    calls0 = OLLAMA['calls']
    await pg.evaluate("() => __PGT.answer.start()")
    await wait(pg, "() => window.__visionQ")
    check('圖片題交給 PG.vision.suggest', await pg.evaluate("() => window.__visionQ === '圖中有幾個蘋果？' && window.__visionHasImg === true"))
    await pg.wait_for_timeout(200)
    check('圖片題不問文字 AI', OLLAMA['calls'] == calls0)
    await stop_and_check(pg)
    # 沒有看圖模組時提示自己作答
    await pg.evaluate("() => { delete __PGT.vision; closeQuestion(); showQuestion({ text: '圖中有幾隻貓？', opts: ['1', '2'], img: 'cat.png' }); __PGT.answer.start(); }")
    await wait(pg, "() => (window.__status || '').includes('圖片題，請自己作答') || (document.body.innerText || '').includes('圖片題，請自己作答')", 5000)
    check('沒有看圖模組：狀態「圖片題，請自己作答」', True)
    await stop_and_check(pg)
    check('image：腳本沒碰選項／送出', await script_choice_events(pg) == 0)
    await ctx.close()


async def t_expand_capture_sprite(b):
    ctx, pg = await new_page(b)
    await pg.evaluate(WORLD)
    await pg.evaluate("() => { setTile(1,1,{wild:true}); setTile(-1,0,{wild:true}); window.__attackable = [-1,0]; }")
    await pg.evaluate("() => __PGT.answer.start()")
    await wait(pg, "() => __actionClicks.length >= 1 && document.getElementById('qmodal')")
    ac = await pg.evaluate("() => __actionClicks[0]")
    check('擴張：挑凹洞野地 (1,1) 而不是邊緣 (-1,0)', ac == [1, 1], ac)
    op = await bus(pg, 'answer:opened')
    check('發出 answer:opened kind=wild', op and op[0]['kind'] == 'wild' and op[0]['hex'] == [1, 1], op)
    await user_click(pg, 1)
    await pg.evaluate("""() => { __PGT.bus.emit('net:detail', __detail(501, 1, 77)); closeQuestion();
      setTimeout(() => { __tiles.get('1,1').self = true; __tiles.get('1,1').wild = false; }, 1500); }""")
    await wait(pg, "() => (window.__busLog || []).some(e => e[0] === 'tile:captured')", 10000)
    cap = await bus(pg, 'tile:captured')
    st = await pg.evaluate("() => __PGT.answer.stats()")
    check('地圖 1.5 秒後才變色仍判斷為拿下', cap[0]['hex'] == [1, 1] and cap[0]['kind'] == 'wild', cap)
    check('答對統計與野地成本', st['correct'] == 1 and st['cost']['wild']['tiles'] == 1 and st['cost']['wild']['q'] == 1, st)
    await stop_and_check(pg)
    check('expand：腳本沒碰選項／送出', await script_choice_events(pg) == 0)
    await ctx.close()


async def t_capture_hexinfo(b):
    HEX.pop('1,1', None)
    ctx, pg = await new_page(b)
    await pg.evaluate(WORLD)
    await pg.evaluate("() => { setTile(1,1,{wild:true}); __PGT.cfg.set('answer.captureCheckMs', 1200); }")
    await pg.evaluate("() => __PGT.answer.start()")
    await wait(pg, "() => __actionClicks.length >= 1 && document.getElementById('qmodal')")
    await user_click(pg, 0)
    await pg.evaluate("() => { __PGT.bus.emit('net:detail', __detail(601, 1, 78)); closeQuestion(); }")
    await wait(pg, "() => (window.__busLog || []).some(e => e[0] === 'tile:missed')", 10000)
    check('地圖沒變、伺服器也說不是你的 → 沒拿下', True)
    await wait(pg, "() => __actionClicks.length >= 2 && document.getElementById('qmodal')", 10000)
    HEX['1,1'] = {'self_land': True, 'owner_nickname': '我'}
    await user_click(pg, 1)
    await pg.evaluate("() => { __PGT.bus.emit('net:detail', __detail(602, 1, 78)); closeQuestion(); }")
    await wait(pg, "() => (window.__busLog || []).some(e => e[0] === 'tile:captured')", 10000)
    cap = await bus(pg, 'tile:captured')
    check('地圖沒變但 hexInfo self_land → 拿下', cap[0]['hex'] == [1, 1], cap)
    check('拿下後更新 PG.map（applyLocal）', await pg.evaluate("() => { const t = __PGT.map.get(1,1); return !!(t && t.self); }"))
    await stop_and_check(pg)
    check('hexinfo：腳本沒碰選項／送出', await script_choice_events(pg) == 0)
    HEX.pop('1,1', None)
    await ctx.close()


async def t_already_mine(b):
    ctx, pg = await new_page(b)
    await pg.evaluate(WORLD)
    await pg.evaluate("() => { setTile(1,1,{wild:true, panelOwner:'我'}); setTile(-1,0,{wild:true}); }")
    await pg.evaluate("() => __PGT.answer.start()")
    await wait(pg, "() => __actionClicks.length >= 1")
    ac = await pg.evaluate("() => __actionClicks")
    logs = await pg.evaluate("() => (window.__logs || []).join('\\n')")
    check('面板是自己的暱稱 →「已經是你的」並跳過', '(1,1) 已經是你的' in logs and ac[0] == [-1, 0], [ac, logs[:300]])
    check('跳過後改打尖角並計數', '尖角' in logs and (await pg.evaluate("() => __PGT.answer.stats().spikes")) == 1)
    await stop_and_check(pg)
    check('already：腳本沒碰選項／送出', await script_choice_events(pg) == 0)
    await ctx.close()


async def t_attack_island(b):
    for with_islands in (True, False):
        ctx, pg = await new_page(b)
        await pg.evaluate(WORLD)
        await pg.evaluate("""wi => { setTile(1,1,{g:'g1', owner:'敵人A'}); setTile(-1,0,{g:'g1', owner:'敵人A'});
          __PGT.intel = { pickTarget: () => ({ gcid: 'g1', name: '敵人A', sample: [1,1] }), neighbors: () => [{ gcid: 'g1', name: '敵人A', tiles: 2 }], label: v => v.name + '（測試）' };
          if (wi) __PGT.islands = { listFor: g => g === 'g1' ? [{ gcid: 'g1', tiles: [{ x: -1, y: 0, self: 1 }] }] : [] };
          __PGT.answer.setMode('attack'); }""", with_islands)
        await pg.evaluate("() => __PGT.answer.start()")
        await wait(pg, "() => __actionClicks.length >= 1")
        ac = await pg.evaluate("() => __actionClicks[0]")
        op = await bus(pg, 'answer:opened')
        if with_islands:
            check('攻擊：優先打 PG.islands 的孤島格 (-1,0)', ac == [-1, 0], ac)
            check('answer:opened kind=attack gcid/name', op and op[0]['kind'] == 'attack' and op[0]['gcid'] == 'g1' and op[0]['name'] == '敵人A', op)
            box = await pg.evaluate("""() => { const d = document.createElement('div'); document.body.appendChild(d); __PGT.answer.controls(d);
              return [...d.querySelectorAll('select')].map(s => [...s.options].map(o => o.textContent)); }""")
            check('controls()：模式與目標選單（列出情報鄰居）', box[0] == ['擴張野地', '攻擊目標'] and '敵人A（測試）' in box[1], box)
        else:
            check('攻擊：沒有孤島資料時依緊密度打 (1,1)', ac == [1, 1], ac)
        await stop_and_check(pg)
        check('attack：腳本沒碰選項／送出', await script_choice_events(pg) == 0)
        await ctx.close()


async def t_monster(b):
    # 1) 有怪獸的格子（地圖旗標＋hexagon_info）跳過，改打沒怪獸的
    HEX['1,1'] = {'owner_nickname': '敵人A', 'current_hp': 10, 'max_hp': 100, 'cant_fight_status': None,
                  'monster_list': [{'id': 1}, {'id': 2}]}
    ctx, pg = await new_page(b)
    await pg.evaluate(WORLD)
    await pg.evaluate("""() => { setTile(1,1,{g:'g1', owner:'敵人A', mon:2}); setTile(-1,0,{g:'g1', owner:'敵人A'});
      __PGT.intel = { pickTarget: () => ({ gcid: 'g1', name: '敵人A', sample: [1,1] }), neighbors: () => [], label: v => v.name };
      __PGT.answer.setMode('attack'); }""")
    await pg.evaluate("() => __PGT.answer.start()")
    await wait(pg, "() => __actionClicks.length >= 1")
    ac = await pg.evaluate("() => __actionClicks[0]")
    check('怪獸：跳過有怪獸的 (1,1)，改打 (-1,0)', ac == [-1, 0], ac)
    await stop_and_check(pg)
    await ctx.close()
    # 2) 只剩怪獸格且跳出「怪獸守護」提示：關掉提示、記錄、換格，不碰選項
    ctx, pg = await new_page(b)
    await pg.evaluate(WORLD)
    await pg.evaluate("""() => { setTile(1,1,{g:'g1', owner:'敵人A'}); window.__monsterHexes = ['1,1'];
      __PGT.intel = { pickTarget: () => ({ gcid: 'g1', name: '敵人A', sample: [1,1] }), neighbors: () => [], label: v => v.name };
      __PGT.answer.setMode('attack'); }""")
    await pg.evaluate("() => __PGT.answer.start()")
    await wait(pg, "() => (window.__logs || []).some(l => l.includes('🐲'))", 8000)
    logs = ' '.join(await pg.evaluate("() => window.__logs || []"))
    check('怪獸提示：記錄「要先答對 2 題」', '要先答對 2 題' in logs, logs[:300])
    await wait(pg, "() => ![...document.querySelectorAll('.modal-content')].some(e => /怪獸/.test(e.textContent))", 4000)
    check('怪獸提示：已關閉', True)
    check('怪獸提示：沒有算成「沒有開到題目」', '沒有開到題目' not in logs, logs[:300])
    await stop_and_check(pg)
    check('monster：腳本沒碰選項／送出', await script_choice_events(pg) == 0)
    HEX.pop('1,1', None)
    await ctx.close()


async def t_ollama_v403(b):
    ctx, pg = await new_page(b)
    seen = []

    async def oll(route):
        req = route.request
        if req.url.endswith('/api/tags'):
            return await route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'},
                                       body=json.dumps({'models': [{'name': 'q35-9b:latest'}, {'name': 'gemma3:4b'}, {'name': 'q38-distill-q4:latest'}]}))
        body = json.loads(req.post_data or '{}'); seen.append(body)
        if body.get('model') == 'gone:latest':
            return await route.fulfill(status=404, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body=json.dumps({'error': "model 'gone:latest' not found"}))
        if body.get('model') == 'old:latest' and 'think' in body:
            return await route.fulfill(status=400, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body=json.dumps({'error': '"old:latest" does not support thinking'}))
        await route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body=json.dumps({'message': {'content': '理由\n答案：C'}}))
    await ctx.unroute('http://localhost:11434/**')
    await ctx.route('http://localhost:11434/**', oll)

    r = await pg.evaluate("async () => { __PGT.cfg.set('ollama.model', null); return await __PGT.ollama.ask('1+1', ['A. 1','B. 2','C. 3'], 'brief'); }")
    check('預設模型 q35-9b、送 think:false、提示詞沒有 /no_think',
          r['letter'] == 'C' and seen[-1]['model'] == 'q35-9b:latest' and seen[-1].get('think') is False and '/no_think' not in json.dumps(seen[-1], ensure_ascii=False), seen[-1:])
    r = await pg.evaluate("async () => { __PGT.ollama.setModel('gone:latest'); return await __PGT.ollama.ask('1+1', ['A. 1','B. 2','C. 3'], 'brief'); }")
    logs = ' '.join(await pg.evaluate("() => window.__logs || []"))
    check('模型不存在 → 改用第一個文字模型（跳過看圖模型）並警告', r['letter'] == 'C' and r['model'] == 'q35-9b:latest' and '找不到模型「gone:latest」' in logs, [r, logs[:200]])
    r = await pg.evaluate("async () => { __PGT.ollama.setModel('old:latest'); return await __PGT.ollama.ask('1+1', ['A. 1','B. 2','C. 3'], 'brief'); }")
    check('不支援 think 參數 → 改用 /no_think 重試', r['letter'] == 'C' and 'think' not in seen[-1] and '/no_think' in seen[-1]['messages'][1]['content'], seen[-1:])
    r = await pg.evaluate("async () => { __PGT.ollama.setModel('q38-distill-q4:latest'); return await __PGT.ollama.ask('1+1', ['A. 1','B. 2','C. 3'], 'think'); }")
    check('思考模式不送 think 參數', 'think' not in seen[-1], seen[-1:])
    # 模型選單
    opts = await pg.evaluate("""async () => { const d = document.createElement('div'); document.body.appendChild(d); __PGT.answer.render(d);
      await new Promise(r => setTimeout(r, 500)); const s = d.querySelector('select[data-pg-answer=model]'); return s ? [s.value, [...s.options].map(o => o.value)] : null; }""")
    check('答題分頁有模型選單並列出已安裝模型', opts and opts[0] == 'q38-distill-q4:latest' and 'q35-9b:latest' in opts[1], opts)
    # Ollama 擋網頁（CORS）→ 錯誤訊息給指令
    await ctx.unroute('http://localhost:11434/**')
    # 模擬瀏覽器擋 CORS：一般請求失敗，no-cors 探測（GET /api/tags）成功
    await ctx.route('http://localhost:11434/**', lambda r: r.abort() if r.request.method == 'POST' else r.fulfill(status=200, content_type='application/json', body='{}'))
    msg = await pg.evaluate("async () => { try { await __PGT.ollama.ask('1+1', ['A. 1'], 'brief'); return 'no error'; } catch (e) { return e.message; } }")
    check('Ollama 擋網頁 → 錯誤訊息附上 launchctl 指令', 'launchctl setenv OLLAMA_ORIGINS' in msg, msg)
    await ctx.unroute('http://localhost:11434/**')
    await ctx.route('http://localhost:11434/**', lambda r: r.abort())
    msg = await pg.evaluate("async () => { try { await __PGT.ollama.ask('1+1', ['A. 1'], 'brief'); return 'no error'; } catch (e) { return e.message; } }")
    check('Ollama 沒開 → 提示打開 Ollama', '請打開 Ollama' in msg, msg)
    await ctx.close()


async def t_ad_close(b):
    ctx, pg = await new_page(b)
    await pg.evaluate(WORLD)
    await pg.evaluate("""() => { for (let i = 0; i < 2; i++) { const bd = document.createElement('div'); bd.className = 'pgo-style-backdrop-x';
        const ad = document.createElement('div'); ad.className = 'pgo-style-ad-show-x'; const x = document.createElement('div');
        x.className = 'general_sprite exit pgo-style-exit-btn-x'; x.style.cssText = 'width:20px;height:20px'; x.onclick = () => bd.remove();
        const join = document.createElement('button'); join.textContent = '立即報名領取'; join.onclick = () => { window.__joined = true; };
        ad.appendChild(x); ad.appendChild(join); bd.appendChild(ad); document.body.appendChild(bd); }
      const p = document.createElement('div'); p.className = 'other-panel'; const px = document.createElement('div'); px.className = 'pgo-style-exit-btn-y'; px.id = 'keep';
      px.style.cssText = 'width:20px;height:20px'; p.appendChild(px); document.body.appendChild(p); }""")
    n = await pg.evaluate("() => __PGT.answer.closeAds()")
    left = await pg.evaluate("() => [document.querySelectorAll('[class*=ad-show]').length, !!document.getElementById('keep'), !!window.__joined]")
    check('關掉 2 個公告視窗，不按報名、不動其他面板的 ✕', n == 2 and left == [0, True, False], [n, left])
    ok = await pg.evaluate("() => __PGT.sched.status().some(s => s.name === 'adClose')")
    check('「關公告視窗」工作者已註冊', ok)
    await ctx.close()


async def t_train(b):
    ctx, pg = await new_page(b)
    await pg.evaluate(WORLD)
    await pg.evaluate("() => { __PGT.defense = { nextTrainTile: () => [2,0] }; }")
    await pg.evaluate("() => __PGT.answer.start()")
    await wait(pg, "() => __actionClicks.length >= 1")
    ac = await pg.evaluate("() => __actionClicks[0]")
    op = await bus(pg, 'answer:opened')
    check('沒有野地 → 訓練 PG.defense 建議的 (2,0)', ac == [2, 0] and op[0]['kind'] == 'train', [ac, op])
    await stop_and_check(pg)
    check('train：腳本沒碰選項／送出', await script_choice_events(pg) == 0)
    await ctx.close()


async def t_captcha(b):
    ctx, pg = await new_page(b)
    await pg.evaluate(WORLD)
    await pg.evaluate("""() => { const f = document.createElement('iframe'); f.src = 'https://www.google.com/recaptcha/api2/bframe?k=1';
      f.style.cssText = 'position:fixed;left:300px;top:300px;width:300px;height:200px'; document.body.appendChild(f); }""")
    await pg.evaluate("() => __PGT.answer.start()")
    await wait(pg, "() => (window.__status || document.body.innerText).includes('驗證碼')", 6000)
    await wait(pg, "() => !__PGT.answer.running()", 4000)
    free = await pg.evaluate("""async () => await Promise.race([__PGT.lock('answer').acquire('t').then(t => { t.release(); return true; }), new Promise(r => setTimeout(() => r(false), 1500))])""")
    check('驗證碼 → 停止並釋放 answer 鎖', free)
    check('驗證碼：沒有點地圖', await pg.evaluate("() => __hexClicks.length === 0"))
    await ctx.close()


async def t_low_energy(b):
    ctx, pg = await new_page(b)
    await pg.evaluate(WORLD)
    await pg.evaluate("() => { document.getElementById('user_quota').setAttribute('energy', '10/300'); }")
    await pg.evaluate("() => __PGT.answer.start()")
    await wait(pg, "() => !__PGT.answer.running()", 6000)
    stp = await bus(pg, 'answer:stopped')
    check('體力 < 15 → 停止並保持守候（keepArmed）', stp and stp[0]['keepArmed'] is True and '體力剩 10' in stp[0]['reason'], stp)
    await ctx.close()


async def t_stop_releases(b):
    OLLAMA['delay'] = 6
    ctx, pg = await new_page(b)
    await pg.evaluate("() => showQuestion({ text: '3+4=?', opts: ['6', '7', '8'] })")
    await pg.evaluate("() => __PGT.answer.start()")
    await wait(pg, "() => (window.__status || document.body.innerText).includes('問 AI 中')", 5000)
    held = await pg.evaluate("""async () => await Promise.race([__PGT.lock('answer').acquire('t').then(t => { t.release(); return true; }), new Promise(r => setTimeout(() => r(false), 300))])""")
    check('答題中持有 answer 鎖', held is False)
    t0 = await pg.evaluate("() => Date.now()")
    await pg.evaluate("() => __PGT.answer.stop()")
    await wait(pg, "() => !__PGT.answer.running() && !__PGT.answer._t.S.loopActive", 3000)
    t1 = await pg.evaluate("() => Date.now()")
    free = await pg.evaluate("""async () => await Promise.race([__PGT.lock('answer').acquire('t').then(t => { t.release(); return true; }), new Promise(r => setTimeout(() => r(false), 1000))])""")
    check('停止：迴圈 1.5 秒內結束（不等 AI）且釋放鎖', free and t1 - t0 < 1500, t1 - t0)
    await pg.wait_for_timeout(6500)
    outl = await pg.evaluate("() => [...document.querySelectorAll('button.choice-button')].map(b => b.style.outline).join('')")
    check('停止後 AI 晚到的答案不標示', outl == '', outl)
    check('stop：腳本沒碰選項／送出', await script_choice_events(pg) == 0)
    OLLAMA['delay'] = 0.05
    await ctx.close()


async def t_ui_tab(b):
    ctx, pg = await new_page(b)
    r = await pg.evaluate("""() => { const tabs = __PGT.ui._tabs || __PGT.ui.tabs; if (!tabs) return 'skip';
      const d = document.createElement('div'); document.body.appendChild(d); tabs.get('answer').render(d);
      return [...d.querySelectorAll('button')].map(b => b.textContent).concat([...d.querySelectorAll('label')].map(l => l.textContent.trim())); }""")
    if r != 'skip':
        check('答題分頁：按鈕與勾選框', all(x in r for x in ['開始答題', '匯出錯題本', '匯出題庫', '匯入題庫', '緊密擴張', '攻擊題思考模式']), r)
    ask = await pg.evaluate("async () => await __PGT.ollama.ask('1+1=?', ['A. 1', 'B. 2'], 'brief')")
    check('PG.ollama.ask 回傳字母與理由', ask['letter'] == 'B' and '1+1' in ask['reason'], ask)
    await ctx.close()


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        for t in [t_wrong_pick, t_bank_colors, t_image, t_expand_capture_sprite, t_capture_hexinfo, t_already_mine,
                  t_attack_island, t_monster, t_ollama_v403, t_ad_close, t_train, t_captcha, t_low_energy, t_stop_releases, t_ui_tab]:
            try:
                await t(b)
            except Exception as e:
                check(t.__name__ + ' 例外', False, repr(e)[:400])
        await b.close()
    bad = [r for r in RESULTS if not r[1]]
    print('\n%s：%d/%d 通過' % ('正式核心' if REAL else '測試核心', len(RESULTS) - len(bad), len(RESULTS)))
    sys.exit(1 if bad else 0)


asyncio.run(main())
