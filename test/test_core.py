"""SA1 核心測試：PG.cfg/store/bus/log/lock/limiter/sched、PG.api、PG.map、PG.ui、PG.boot。
執行：python3 test/test_core.py   （也可用 pytest）
只組裝 SA1 的檔案（加上測試用模組），不受其他子代理的檔案影響。
"""
import json, os, re, shutil, subprocess, sys, tempfile, time, traceback
from urllib.parse import parse_qs
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MOCK = open(os.path.join(ROOT, 'test', 'mock_core.html'), encoding='utf-8').read()
CORE_FILES = ['00-header.js', '10-core.js', '12-api.js', '14-map.js', '16-ui.js', '90-boot.js']


def build(extra=None):
    d = tempfile.mkdtemp(prefix='pg4core_')
    os.makedirs(os.path.join(d, 'src'))
    shutil.copy(os.path.join(ROOT, 'build.py'), d)
    for f in CORE_FILES:
        shutil.copy(os.path.join(ROOT, 'src', f), os.path.join(d, 'src', f))
    for name, body in (extra or {}).items():
        open(os.path.join(d, 'src', name), 'w', encoding='utf-8').write(body)
    out = os.path.join(d, 'out.user.js')
    r = subprocess.run([sys.executable, os.path.join(d, 'build.py'), out], capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr
    s = open(out, encoding='utf-8').read()
    shutil.rmtree(d, ignore_errors=True)
    return s


SCRIPT = build()
TESTMOD = r"""
PG.ui.addTab('intel', '情報', c => c.appendChild(PG.util.el('div', { id: 'tm-intel', text: '情報內容' })));
PG.ui.addTab('zzz', '其他', c => c.appendChild(PG.util.el('div', { id: 'tm-zzz', text: '其他' })));
PG.cfg.defaults({ 'tm.x': 5 });
PG.sched.register({ name: 'answer', label: '答題', intervalMs: 0, needsAnswerLock: true, enabledByDefault: true,
  run: async ctx => { const tok = await PG.lock('answer').acquire('answer'); window.__ansTok = tok; while (ctx.alive() && tok.alive()) await ctx.sleep(100); tok.release(); } });
PG.sched.register({ name: 'tmBg', label: '測試背景', intervalMs: 60000, enabledByDefault: true, run: async () => { window.__tmBg = (window.__tmBg || 0) + 1; } });
"""
SCRIPT_UI = build({'50-testmod.js': TESTMOD})

INIT_SPY = r"""
(() => {
  const d = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  Object.defineProperty(Element.prototype, 'innerHTML', { get() { return d.get.call(this); }, set(v) { window.__innerHTMLSets = (window.__innerHTMLSets || 0) + 1; return d.set.call(this, v); }, configurable: true });
  const ia = Element.prototype.insertAdjacentHTML;
  Element.prototype.insertAdjacentHTML = function () { window.__iaHTML = (window.__iaHTML || 0) + 1; return ia.apply(this, arguments); };
})();
"""

# 伺服器端的模擬世界
WORLD = {(0, 0): 'me', (1, 0): 'me', (2, 0): 'me', (18, 0): 'me', (3, 0): 'A', (0, 1): 'B', (1, 1): 'B'}


class Env:
    def __init__(self, browser, cfg=None, script=SCRIPT, inject=True, path='/map?x=1'):
        self.s = {'hex': 'ok', 'hex_times': [], 'map_forms': [], 'map_times': [], 'gql_times': []}
        self.errors = []
        self.ctx = browser.new_context(viewport={'width': 1280, 'height': 800})
        self.ctx.add_init_script(INIT_SPY)
        if cfg is not None:
            self.ctx.add_init_script("if (!sessionStorage.getItem('cfgSet')) { localStorage.setItem('pgHelperCfg_v4', %s); sessionStorage.setItem('cfgSet','1'); }" % json.dumps(json.dumps(cfg)))
        self.page = self.ctx.new_page()
        self.page.on('pageerror', lambda e: self.errors.append(str(e)))
        p = self.page
        p.route('https://www.pagamo.org/map*', lambda r: r.fulfill(status=200, content_type='text/html; charset=utf-8', body=MOCK))
        p.route('https://www.pagamo.org/', lambda r: r.fulfill(status=200, content_type='text/html; charset=utf-8', body=LANDING))
        p.route('**/api/v2/map/hexagon_info', self.hex)
        p.route('**/map/hexagons', self.hexagons)
        p.route('**/graphql', self.gql)
        p.route('**/rooms/**', self.rooms)
        p.route('**/game/**', self.game)
        p.route('http://localhost:11434/**', lambda r: r.fulfill(status=429, body='busy', headers={'Access-Control-Allow-Origin': '*'}))
        p.goto('https://www.pagamo.org' + path)
        self.script = script
        if inject:
            p.evaluate(script)
            p.wait_for_timeout(100)

    def hex(self, route):
        self.s['hex_times'].append(time.time())
        mode = self.s['hex']
        if mode == '429once':
            self.s['hex'] = 'ok'
            return route.fulfill(status=429, body='Too Many')
        if mode == '429':
            return route.fulfill(status=429, body='Too Many')
        if mode == 'retry':
            self.s['hex'] = 'ok'
            return route.fulfill(status=200, content_type='text/plain', body='Retry later\n')
        body = route.request.post_data or ''
        q = parse_qs(body)
        data = {'owner_nickname': 'X', 'current_hp': 50, 'max_hp': 100, 'x': q.get('x', [''])[0], 'gc': q.get('gc_check', [''])[0],
                'csrf': route.request.headers.get('x-csrf-token')}
        route.fulfill(status=200, content_type='application/json', body=json.dumps({'status': 'ok', 'data': data}))

    def hexagons(self, route):
        self.s['map_times'].append(time.time())
        q = parse_qs(route.request.post_data or '')
        cols = []
        i = 0
        while 'col_array[%d][x]' % i in q:
            cols.append((int(q['col_array[%d][x]' % i][0]), int(q['col_array[%d][y1]' % i][0]), int(q['col_array[%d][y2]' % i][0])))
            i += 1
        self.s['map_forms'].append(cols)
        data = []
        for x, y1, y2 in cols:
            for y in range(y1, y2 + 1):
                g = WORLD.get((x, y), 0)
                flags = 4 if g == 'me' else (2 if (x, y) == (1, 1) else 0)
                data.append([x, y, [g, 7, 8, 1 if g == 0 else 3, flags]])
        route.fulfill(status=200, content_type='application/json', body=json.dumps({'status': 'ok', 'data': data}))

    def gql(self, route):
        self.s['gql_times'].append(time.time())
        route.fulfill(status=200, content_type='application/json', body=json.dumps({'data': {'me': {'id': '1'}}}))

    def rooms(self, route):
        if 'get_detailed_answer' in route.request.url:
            return route.fulfill(status=200, content_type='application/json', body=json.dumps({'data': {'question': {'id': 77, 'answer': 'B'}}}))
        route.fulfill(status=429, body='slow down')

    def game(self, route):
        route.fulfill(status=200, content_type='text/plain', body='Retry later\n')

    def ev(self, js, arg=None):
        return self.page.evaluate(js, arg) if arg is not None else self.page.evaluate(js)

    def close(self):
        self.ctx.close()


LANDING = """<!doctype html><html><head><meta charset="utf-8"></head><body>
<button data-da-tracking="ga-ch-home-page-enter-game" style="width:100px;height:40px" onclick="window.__entered=(window.__entered||0)+1">進入遊戲</button></body></html>"""

NOBG = {'sched.mapScan.enabled': False}

# ---------------------------------------------------------------- tests

def test_limiter_spacing(b):
    e = Env(b, cfg=NOBG)
    try:
        r = e.ev("""async () => { const PG = __pg4.PG; const t = [];
          const job = () => PG.limiter.run('hexInfo', async () => { t.push(Date.now()); await new Promise(r => setTimeout(r, 20)); });
          await Promise.all([job(), job(), job(), job()]);
          const tm = []; const jm = () => PG.limiter.run('map', async () => { tm.push(Date.now()); });
          await Promise.all([jm(), jm()]);
          return { t, tm } }""")
        d = [r['t'][i + 1] - r['t'][i] for i in range(3)]
        assert all(x >= 499 for x in d), d
        assert r['tm'][1] - r['tm'][0] >= 1499, r['tm']
        # 3 個呼叫者同時查格子（經過網路）
        e.s['hex_times'].clear()
        out = e.ev("async () => { const PG = __pg4.PG; return Promise.all([PG.api.hexInfo(10,10), PG.api.hexInfo(11,10), PG.api.hexInfo(12,10)]) }")
        ts = e.s['hex_times']
        assert len(ts) == 3, ts
        gaps = [ts[i + 1] - ts[i] for i in range(2)]
        assert all(g >= 0.45 for g in gaps), gaps
        assert out[0]['csrf'] == 'tok' and out[0]['gc'] == '1' and out[1]['x'] == '11'
        # 快取：再查一次不發請求
        e.ev("async () => __pg4.PG.api.hexInfo(10,10)")
        assert len(e.s['hex_times']) == 3
        return 'hexInfo 間隔 %s ms；網路 %s s' % (d, [round(g, 3) for g in gaps])
    finally:
        e.close()


def test_global_pause_and_resume(b):
    e = Env(b, cfg=NOBG)
    try:
        e.s['hex'] = '429once'
        r = e.ev("""async () => { const PG = __pg4.PG; PG.limiter.backoffMs = [800, 800, 800]; const ev = [];
          PG.bus.on('limiter:pause', x => ev.push(x.ms));
          const t0 = Date.now(); let err = null;
          try { await PG.api.hexInfo(5, 5) } catch (e) { err = { code: e.code, sp: !!e.serverPause } }
          const paused = PG.limiter.paused(), consec = PG.limiter.consecutive();
          const starts = {}; const mk = b => PG.limiter.run(b, async () => { starts[b] = Date.now() - t0 });
          await Promise.all(['map', 'graphql', 'ollama'].map(mk));
          const h = await PG.api.hexInfo(5, 5); starts.hexInfo = Date.now() - t0;
          return { err, paused, consec, starts, after: PG.limiter.consecutive(), ev, h: h.owner_nickname } }""")
        assert r['err'] == {'code': 'server_pause', 'sp': True}, r
        assert r['paused'] > 600 and r['consec'] == 1, r
        assert r['starts']['ollama'] < 300, r
        for k in ('map', 'graphql', 'hexInfo'):
            assert r['starts'][k] >= 780, (k, r)
        assert r['after'] == 0 and r['h'] == 'X' and r['ev'] == [800], r
        # 「Retry later」純文字也算限速
        e.s['hex'] = 'retry'
        r2 = e.ev("""async () => { const PG = __pg4.PG; PG.limiter.backoffMs = [300, 300, 300];
          try { await PG.api.hexInfo(6, 6) } catch (e) { return { code: e.code, p: PG.limiter.paused() } } return null }""")
        assert r2 and r2['code'] == 'server_pause' and r2['p'] > 0, r2
        return 'pause=%dms，各 bucket 開始時間 %s' % (r['paused'], r['starts'])
    finally:
        e.close()


def test_giveup_after_4(b):
    e = Env(b, cfg=NOBG)
    try:
        e.s['hex'] = '429'
        r = e.ev("""async () => { const PG = __pg4.PG; PG.limiter.backoffMs = [150, 150, 150]; let gave = 0;
          PG.bus.on('limiter:giveup', () => gave++);
          PG.sched.register({ name: 'dummy', label: '假', intervalMs: 100, run: async () => {} }); PG.sched.start('dummy');
          const before = PG.sched.get('dummy').running; const seen = [];
          for (let i = 0; i < 4; i++) { try { await PG.api.hexInfo(1, 1, { fresh: true }) } catch (e) { seen.push(PG.limiter.consecutive()) } }
          return { before, gave, seen, after: PG.sched.get('dummy').running, paused: PG.limiter.paused() } }""")
        assert r['before'] is True and r['gave'] == 1 and r['after'] is False, r
        assert r['seen'] == [1, 2, 3, 0], r
        assert r['paused'] > 0, r
        logs = e.ev("() => __pg4.PG.log.entries.map(x => x.msg).join('\\n')")
        assert '伺服器連續限速' in logs
        return '連續次數 %s，giveup=%d' % (r['seen'], r['gave'])
    finally:
        e.close()


def test_game_hooks(b):
    e = Env(b, cfg=NOBG)
    try:
        r = e.ev("""async () => { const PG = __pg4.PG; PG.limiter.backoffMs = [5000, 5000, 5000]; const det = [];
          PG.bus.on('net:detail', j => det.push(j.data.question.id));
          await fetch('/rooms/some_call'); await new Promise(r => setTimeout(r, 50));
          const a = { p: PG.limiter.paused() > 0, c: PG.limiter.consecutive() }; PG.limiter.reset();
          await new Promise(res => { const x = new XMLHttpRequest(); x.open('GET', '/game/xhr'); x.onload = res; x.send(); }); await new Promise(r => setTimeout(r, 20));
          const bb = PG.limiter.paused() > 0; PG.limiter.reset();
          try { await fetch('http://localhost:11434/api/tags') } catch (e) {} await new Promise(r => setTimeout(r, 50));
          const c = PG.limiter.paused() > 0;
          await new Promise(res => { const x = new XMLHttpRequest(); x.open('POST', '/rooms/get_detailed_answer'); x.onload = res; x.send('a=1'); });
          await fetch('/rooms/get_detailed_answer', { method: 'POST' }); await new Promise(r => setTimeout(r, 50));
          const r2 = new Request('/rooms/get_detailed_answer'); await fetch(r2); await new Promise(r => setTimeout(r, 50));
          return { a, bb, c, det } }""")
        assert r['a'] == {'p': True, 'c': 1}, r
        assert r['bb'] is True and r['c'] is False, r
        assert r['det'] == [77, 77, 77], r
        # 我們自己的 429 只算一次（監聽不會重複計算）
        e.s['hex'] = '429once'
        c = e.ev("""async () => { const PG = __pg4.PG; PG.limiter.reset(); try { await PG.api.hexInfo(9, 9) } catch (e) {} await new Promise(r => setTimeout(r, 50)); return PG.limiter.consecutive() }""")
        assert c == 1, c
        return 'net:detail XHR+fetch+Request 共 %d 次；localhost 不觸發暫停' % len(r['det'])
    finally:
        e.close()


def test_sched_concurrency_and_backoff(b):
    e = Env(b, cfg=NOBG)
    try:
        r = e.ev("""async () => { const PG = __pg4.PG; const c = { a: 0, b: 0, bad: 0 }, spans = { a: [], b: [] };
          const sl = ms => new Promise(r => setTimeout(r, ms));
          PG.sched.register({ name: 'wa', label: 'A', intervalMs: 300, run: async () => { const s = Date.now(); c.a++; await sl(150); spans.a.push([s, Date.now()]) } });
          PG.sched.register({ name: 'wb', label: 'B', intervalMs: 700, run: async () => { const s = Date.now(); c.b++; await sl(150); spans.b.push([s, Date.now()]) } });
          PG.sched.register({ name: 'wbad', label: '壞', intervalMs: 200, run: async () => { c.bad++; throw new Error('壞掉') } });
          PG.sched.start('wa'); PG.sched.start('wb'); PG.sched.start('wbad');
          await sl(2600); const cs = Object.assign({}, c);
          const st = Object.fromEntries(PG.sched.status().map(s => [s.name, s]));
          let overlap = false; for (const [s1, e1] of spans.a) for (const [s2, e2] of spans.b) if (s1 < e2 && s2 < e1) overlap = true;
          while (PG.sched.get('wb').busy) await sl(10);
          const b0 = c.b; PG.sched.trigger('wb'); await sl(60); const trig = c.b - b0;
          while (PG.sched.get('wb').busy) await sl(10);
          const b1 = c.b; PG.sched.trigger('wb'); await sl(30); PG.sched.trigger('wb'); await sl(400); const trigBusy = c.b - b1; // 執行中觸發 → 結束後補跑一次
          let slept = null; PG.sched.register({ name: 'wsl', label: '睡', intervalMs: 1000, run: async ctx => { const t = Date.now(); await ctx.sleep(5000); slept = Date.now() - t } });
          PG.sched.start('wsl'); await sl(100); PG.sched.stop('wsl'); await sl(30);
          let once = 0; PG.sched.register({ name: 'w1', label: '一次', intervalMs: 1000, run: async () => { once++ } }); await PG.sched.runOnce('w1');
          PG.sched.stopAll('測試結束');
          return { c: cs, overlap, trig, trigBusy, slept, once, wa: st.wa, wb: st.wb, wbad: st.wbad, runningAfter: PG.sched.status().filter(s => s.running).length } }""")
        c = r['c']
        assert 6 <= c['a'] <= 9, c
        assert 3 <= c['b'] <= 4, c
        assert c['bad'] == 2, c   # 0 秒與 2 秒（2^1 秒退避）
        assert r['wbad']['running'] and r['wbad']['lastError'] == '壞掉' and r['wbad']['fails'] >= 1, r['wbad']
        assert r['wa']['lastError'] is None and r['wb']['lastError'] is None and r['wa']['running']
        assert r['overlap'], '兩個工作者沒有同時執行'
        assert r['trig'] == 1 and r['trigBusy'] == 2, r
        assert r['slept'] is not None and r['slept'] < 500, r
        assert r['once'] == 1 and r['runningAfter'] == 0, r
        return '2.6 秒內 A=%d B=%d 壞=%d；trigger=%d；stop 叫醒 sleep %dms' % (c['a'], c['b'], c['bad'], r['trig'], r['slept'])
    finally:
        e.close()


def test_lock(b):
    e = Env(b, cfg=NOBG)
    try:
        r = e.ev("""async () => { const L = __pg4.PG.lock('answer'); const t1 = await L.acquire('w1'); let got = null;
          const p = L.acquire('w2').then(t => { got = t }); await new Promise(r => setTimeout(r, 100)); const waited = got === null;
          const owner1 = L.owner(); t1.release(); await p; const aliveB = got.alive(), owner2 = L.owner();
          L.revoke(); const after = got.alive(), busy = L.busy();
          const t3 = await L.acquire('w3'); t1.release(); const t3alive = t3.alive(); t3.release();
          // 同一擁有者可重入
          const a = await L.acquire('x'), a2 = await L.acquire('x'); a2.release(); const stillX = L.owner(); a.release();
          return { waited, owner1, aliveB, owner2, after, busy, t1alive: t1.alive(), t3alive, stillX, free: !L.busy() } }""")
        assert r == {'waited': True, 'owner1': 'w1', 'aliveB': True, 'owner2': 'w2', 'after': False, 'busy': False, 't1alive': False, 't3alive': True, 'stillX': 'x', 'free': True}, r
        # 停止需要 answer 鎖的工作者會撤銷鎖
        r2 = e.ev("""async () => { const PG = __pg4.PG; let tok = null;
          PG.sched.register({ name: 'ans', label: '答', intervalMs: 0, needsAnswerLock: true, run: async ctx => { tok = await PG.lock('answer').acquire('ans'); while (ctx.alive()) await ctx.sleep(50); } });
          PG.sched.start('ans'); await new Promise(r => setTimeout(r, 100)); const a = tok.alive(); PG.sched.stop('ans'); return { a, b: tok.alive() } }""")
        assert r2 == {'a': True, 'b': False}, r2
        return '等待、釋放、撤銷、重入皆正確'
    finally:
        e.close()


def test_maprect_decode(b):
    e = Env(b, cfg=NOBG)
    try:
        r = e.ev("""async () => { const PG = __pg4.PG; const m = await PG.api.mapRect(0, 0, 2);
          return { n: m.size, t00: m.get('0,0'), t11: m.get('1,1'), t21: m.get('2,1'), restored: (App.mapController.pushHexagon === __origPush || App.mapController.pushHexagon.__pg4Orig === __origPush), pushes: __pushes.length } }""")
        cols = e.s['map_forms'][-1]
        assert cols == [(-2, -1, 3), (-1, -2, 2), (0, -2, 2), (1, -3, 1), (2, -3, 1)], cols
        assert r['n'] == 25 and r['restored'] and r['pushes'] == 0, r
        t = r['t00']
        assert t['g'] == 'me' and t['self'] and not t['wild'] and t['flags'] == 4 and t['cell'] == 7 and t['char'] == 8 and t['terrain'] == 3 and t['at'] > 0, t
        assert r['t11']['g'] == 'B' and r['t11']['mon'] and not r['t11']['self'], r
        assert r['t21']['wild'] and r['t21']['g'] == 0 and r['t21']['terrain'] == 1, r
        r2 = e.ev("""async () => { const PG = __pg4.PG; window.__parserThrow = true; let err = null;
          try { await PG.api.mapRect(0, 0, 1) } catch (e) { err = e.message } window.__parserThrow = false;
          return { err, restored: (App.mapController.pushHexagon === __origPush || App.mapController.pushHexagon.__pg4Orig === __origPush), pushes: __pushes.length } }""")
        assert r2['err'] == 'parser boom' and r2['restored'] and r2['pushes'] == 0, r2
        return '25 格解碼正確；解碼器丟錯時 pushHexagon 仍還原'
    finally:
        e.close()


def test_mapscan(b):
    e = Env(b, cfg=NOBG)
    try:
        r = e.ev("""async () => { const PG = __pg4.PG; const got = new Promise(res => PG.bus.on('map:updated', res));
          PG.sched.setEnabled('mapScan', true); const ev = await got; PG.sched.setEnabled('mapScan', false);
          const k = t => t.x + ',' + t.y;
          return { req: ev.requests, size: ev.tiles.size, same: ev.tiles === PG.map.tiles, moves: __moves, my: PG.map.myGcid(), me: PG.api.me(),
            self: PG.map.selfTiles().map(k).sort(), fe: PG.map.frontEnemies().map(k).sort(), fw: PG.map.frontWild().some(t => k(t) === '2,1'),
            border: PG.map.borderTiles().length, nb: PG.map.neighbors(0, 0).map(t => t ? t.g : null), badge: PG.ui.badges.get('map') } }""")
        assert r['moves'] == 0, r
        # v4.0 起外擴 12 格：第 1 輪就涵蓋 (18,0)，一共 4 區；之後範圍不變就停
        assert r['req'] == 4 and len(e.s['map_forms']) == 4, (r['req'], len(e.s['map_forms']))
        assert r['same'] and r['my'] == 'me' and r['me']['gcid'] == 'me' and r['me']['nickname'] == '測試者' and r['me']['gcId'] == 1 and r['me']['tiles'] == 3, r
        assert r['self'] == ['0,0', '1,0', '18,0', '2,0'], r['self']
        assert r['fe'] == ['0,1', '1,1', '3,0'], r['fe']
        assert r['fw'] and r['border'] == 4 and r['nb'][0] == 'me', r
        assert '地圖' in (r['badge'] or ''), r
        gaps = [e.s['map_times'][i + 1] - e.s['map_times'][i] for i in range(1)]
        assert all(g >= 1.4 for g in gaps), gaps
        # applyLocal
        r3 = e.ev("() => { const t = __pg4.PG.map.applyLocal(3, 0, { self: true }); return { g: t.g, self: t.self, flags: t.flags, wild: t.wild, fe: __pg4.PG.map.frontEnemies().length } }")
        assert r3['g'] == 'me' and r3['self'] and r3['flags'] & 4 and not r3['wild'], r3
        # 上限：maxRects = 1
        r2 = e.ev("""async () => { const PG = __pg4.PG; PG.cfg.set('map.maxRects', 1); const n0 = PG.api.stats.mapRect;
          const got = new Promise(res => PG.bus.on('map:updated', res)); PG.sched.runOnce('mapScan'); const ev = await got; return { req: ev.requests, calls: PG.api.stats.mapRect - n0 } }""")
        assert r2 == {'req': 1, 'calls': 1}, r2
        assert '只掃了 1 區' in e.ev("() => __pg4.PG.log.entries.map(x => x.msg).join('|')")
        assert e.ev("() => __pg4.PG.map && __moves") == 0
        return '%d 次 mapRect（間隔 %s s），%d 格，畫面移動 0 次' % (r['req'], [round(g, 2) for g in gaps], r['size'])
    finally:
        e.close()


def test_bus_isolation_and_log(b):
    e = Env(b, cfg=NOBG)
    try:
        r = e.ev("""() => { const PG = __pg4.PG; const got = []; PG.bus.on('x', () => { throw new Error('壞 handler') });
          const off = PG.bus.on('x', d => got.push(d)); const n = PG.bus.emit('x', 1); off(); PG.bus.emit('x', 2);
          const err = PG.log.entries.some(e => e.level === 'error' && /壞 handler/.test(e.msg));
          for (let i = 0; i < 250; i++) PG.log.info('第 ' + i);
          return { got, n, err, len: PG.log.entries.length, top: PG.log.entries[0].msg } }""")
        assert r['got'] == [1] and r['n'] == 1 and r['err'] and r['len'] == 200 and r['top'] == '第 249', r
        return 'handler 丟錯不影響其他 handler；紀錄上限 200'
    finally:
        e.close()


def test_cfg_and_store(b):
    e = Env(b, cfg=NOBG)
    try:
        r = e.ev("""() => { const PG = __pg4.PG; const ev = []; PG.bus.on('cfg', x => ev.push(x));
          PG.cfg.defaults({ 'a.b': 1, 'a.c': 'x' }); PG.cfg.defaults({ 'a.b': 99 }); const d = PG.cfg.get('a.b');
          PG.cfg.set('a.b', 2); PG.store.set('k', { v: [1, 2] }); localStorage.setItem('pgHelperBank_v2', JSON.stringify({ q: 'a' }));
          return { d, now: PG.cfg.get('a.b'), c: PG.cfg.get('a.c'), ev, raw: JSON.parse(localStorage.getItem('pgHelperCfg_v4'))['a.b'],
            st: PG.store.get('k'), fb: PG.store.get('nope', 7), rawStore: localStorage.getItem('pg4.k'), legacy: PG.store.legacy('pgHelperBank_v2'), nolegacy: PG.store.legacy('zz') } }""")
        assert r['d'] == 1 and r['now'] == 2 and r['c'] == 'x' and r['raw'] == 2 and r['ev'] == [{'path': 'a.b', 'value': 2}], r
        assert r['st'] == {'v': [1, 2]} and r['fb'] == 7 and r['rawStore'] == '{"v":[1,2]}' and r['legacy'] == {'q': 'a'} and r['nolegacy'] is None, r
        # 重新載入後保留，預設值不蓋掉已存的值
        e.page.reload(); e.page.evaluate(SCRIPT); e.page.wait_for_timeout(100)
        r2 = e.ev("() => { const PG = __pg4.PG; PG.cfg.defaults({ 'a.b': 1 }); return [PG.cfg.get('a.b'), PG.store.get('k')] }")
        assert r2 == [2, {'v': [1, 2]}], r2
        # 容量滿時吞掉並警告
        r3 = e.ev("""() => { const PG = __pg4.PG; const o = Storage.prototype.setItem; Storage.prototype.setItem = function () { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e };
          const ok = PG.store.set('big', 1); Storage.prototype.setItem = o; return { ok, warn: PG.log.entries[0].level, msg: PG.log.entries[0].msg } }""")
        assert r3['ok'] is False and r3['warn'] == 'warn' and '空間已滿' in r3['msg'], r3
        return '預設、儲存、重新載入、舊 key、容量滿皆正確'
    finally:
        e.close()


def test_ui(b):
    e = Env(b, cfg=NOBG, script=SCRIPT_UI)
    try:
        p = e.page
        assert p.locator('#pg4-panel').count() == 1
        tabs = p.eval_on_selector_all('#pg4-tabs button', 'bs => bs.map(b => b.dataset.tab)')
        assert tabs == ['main', 'intel', 'workers', 'zzz', 'log'], tabs
        # 答題工作者預設不啟動；其他預設開啟的工作者會啟動
        st = e.ev("() => Object.fromEntries(__pg4.PG.sched.status().map(s => [s.name, s.running]))")
        assert st['answer'] is False and st['tmBg'] is True and st['mapScan'] is False, st
        assert e.ev("() => window.__tmBg") == 1
        assert p.locator('#pg4-answer-go').inner_text() == '開始答題'
        p.click('#pg4-tabs button[data-tab=intel]')
        assert p.locator('#tm-intel').inner_text() == '情報內容'
        assert p.locator('#pg4-foot').is_hidden()
        # 樣式：按鈕黃底黑字
        p.click('#pg4-tabs button[data-tab=main]')
        css = p.eval_on_selector('#pg4-answer-go', 'b => [getComputedStyle(b).backgroundColor, getComputedStyle(b).color]')
        assert css == ['rgb(255, 213, 79)', 'rgb(0, 0, 0)'], css
        p.click('#pg4-answer-go'); p.wait_for_timeout(300)
        assert e.ev("() => __pg4.PG.sched.get('answer').running") is True
        assert p.locator('#pg4-answer-go').inner_text() == '停止答題'
        p.click('#pg4-answer-go'); p.wait_for_timeout(300)
        assert e.ev("() => [__pg4.PG.sched.get('answer').running, window.__ansTok.alive()]") == [False, False]
        # 徽章與資訊列
        e.ev("() => { __pg4.PG.ui.setBadge('intel', '情報：3 分鐘前'); __pg4.PG.ui.info('stats', '作答 3'); __pg4.PG.ui.info('energy', '體力 200/300'); __pg4.PG.log.status('測試狀態') }")
        assert p.locator('#pg4-badges span[data-badge=intel]').inner_text() == '情報：3 分鐘前'
        assert p.locator('#pg4-info').inner_text() == '作答 3｜體力 200/300'
        assert p.locator('#pg4-status').inner_text() == '測試狀態'
        # 工作者分頁：開關
        p.click('#pg4-tabs button[data-tab=workers]')
        assert p.locator('[data-worker-row=mapScan]').count() == 1 and p.locator('[data-worker-row=answer]').count() == 1
        p.check('input[data-worker=mapScan]'); p.wait_for_timeout(200)
        assert e.ev("() => [__pg4.PG.sched.get('mapScan').running, __pg4.PG.cfg.get('sched.mapScan.enabled')]") == [True, True]
        p.wait_for_timeout(300)
        p.uncheck('input[data-worker=mapScan]'); p.wait_for_timeout(200)
        assert e.ev("() => [__pg4.PG.sched.get('mapScan').running, __pg4.PG.cfg.get('sched.mapScan.enabled')]") == [False, False]
        # 紀錄分頁
        p.click('#pg4-tabs button[data-tab=log]')
        e.ev("() => __pg4.PG.log.info('紀錄測試')"); p.wait_for_timeout(400)
        assert '紀錄測試' in p.locator('#pg4-log').inner_text()
        # 拖曳並記住位置
        p.click('#pg4-tabs button[data-tab=main]')
        hb = p.locator('#pg4-head').bounding_box(); box = p.locator('#pg4-panel').bounding_box()
        p.mouse.move(hb['x'] + 30, hb['y'] + 8); p.mouse.down(); p.mouse.move(hb['x'] + 230, hb['y'] + 108, steps=5); p.mouse.up()
        pos = e.ev("() => __pg4.PG.store.get('ui.pos')")
        assert abs(pos['left'] - (box['x'] + 200)) <= 2 and abs(pos['top'] - (box['y'] + 100)) <= 2, (pos, box)
        # 題目視窗：縮成頂端小條，不擋送出
        e.ev("""() => { const m = document.createElement('div'); m.id = 'qm'; m.className = 'ReactModal__Content ReactModal__Content--after-open';
          m.style.cssText = 'position:fixed;left:240px;top:30px;width:800px;height:500px;background:#fff';
          const q = document.createElement('div'); q.className = 'QuestionContent-question-content-x'; q.textContent = '1+1=?'; m.appendChild(q);
          for (const t of ['A 1', 'B 2']) { const b = document.createElement('button'); b.className = 'choice-button'; b.textContent = t; m.appendChild(b) }
          const s = document.createElement('button'); s.id = 'submit'; s.textContent = '送出'; s.style.cssText = 'position:absolute;left:340px;bottom:20px;width:120px;height:40px'; m.appendChild(s);
          document.body.appendChild(m) }""")
        p.wait_for_timeout(500)
        r = e.ev("""() => { const d = document.getElementById('pg4-panel'), r = d.getBoundingClientRect(), s = document.getElementById('submit').getBoundingClientRect();
          const hit = document.elementFromPoint(s.x + s.width / 2, s.y + s.height / 2);
          const inter = r.left < s.right && s.left < r.right && r.top < s.bottom && s.top < r.bottom;
          return { compact: d.classList.contains('pg4-compact'), pe: getComputedStyle(d).pointerEvents, inter, hit: hit && hit.id, top: r.top, h: r.height,
            tabsHidden: getComputedStyle(document.getElementById('pg4-tabs')).display === 'none', status: document.getElementById('pg4-status').textContent } }""")
        assert r['compact'] and r['pe'] == 'none' and not r['inter'] and r['hit'] == 'submit' and r['tabsHidden'] and r['top'] < 10 and r['h'] < 40, r
        # 縮小時點頂端小條也點不到面板（點擊穿透）
        e.ev("() => document.getElementById('qm').remove()"); p.wait_for_timeout(500)
        r2 = e.ev("() => { const d = document.getElementById('pg4-panel'); return { compact: d.classList.contains('pg4-compact'), left: d.style.left, top: d.style.top } }")
        assert not r2['compact'] and r2['left'] == '%dpx' % pos['left'] and r2['top'] == '%dpx' % pos['top'], (r2, pos)
        # 收合
        p.click('#pg4-collapse')
        assert p.locator('#pg4-tabs').is_hidden() and p.locator('#pg4-status').is_visible()
        p.click('#pg4-collapse')
        assert p.locator('#pg4-tabs').is_visible()
        # 不用 innerHTML，也沒有頁面錯誤（Trusted Types CSP）
        assert e.ev("() => [window.__innerHTMLSets || 0, window.__iaHTML || 0]") == [0, 0]
        assert e.errors == [], e.errors
        # 重新注入後位置與分頁仍在
        p.evaluate(SCRIPT_UI); p.wait_for_timeout(200)
        r3 = e.ev("() => { const d = document.getElementById('pg4-panel'); return { n: document.querySelectorAll('#pg4-panel').length, left: d.style.left } }")
        assert r3 == {'n': 1, 'left': '%dpx' % pos['left']}, r3
        return '分頁順序 %s；精簡模式不擋送出；拖曳位置記住' % tabs
    finally:
        e.close()


def test_shutdown(b):
    e = Env(b, script=SCRIPT_UI)
    try:
        e.page.wait_for_timeout(200)
        r = e.ev("""() => { const PG = __pg4.PG; const before = PG.sched.status().filter(s => s.running).length; const t0 = PG._timers.size; window.__oldPG = PG;
          __pg4.shutdown(); return { before, t0, panel: !!document.getElementById('pg4-panel'), style: !!document.getElementById('pg4-style'),
            running: PG.sched.status().filter(s => s.running).length, timers: PG._timers.size, pg4: typeof window.__pg4, adapter: window.__pg4OnXhr, bus: PG.bus.count('log'), hooks: !!window.__pg4Hooks } }""")
        assert r['before'] >= 2 and r['t0'] >= 2, r
        assert r == dict(r, panel=False, style=False, running=0, timers=0, pg4='undefined', adapter=None, bus=0, hooks=True), r
        n = len(e.s['map_forms'])
        e.page.wait_for_timeout(1500)
        assert len(e.s['map_forms']) <= n + 1
        return '停止 %d 個工作者、清除 %d 個計時器、移除面板' % (r['before'], r['t0'])
    finally:
        e.close()


def test_reinject(b):
    e = Env(b, cfg=NOBG, script=SCRIPT_UI)
    try:
        e.ev("() => { window.__old = __pg4.PG; window.__h1 = window.__pg4Hooks; window.__send1 = XMLHttpRequest.prototype.send; window.__fetch1 = window.fetch; __old.bus.on('net:detail', () => { window.__oldGot = (window.__oldGot || 0) + 1 }) }")
        e.page.evaluate(SCRIPT_UI); e.page.wait_for_timeout(200)
        r = e.ev("""async () => { const PG = __pg4.PG; let n = 0; PG.bus.on('net:detail', () => n++);
          await new Promise(res => { const x = new XMLHttpRequest(); x.open('POST', '/rooms/get_detailed_answer'); x.onload = res; x.send(); });
          await fetch('/rooms/get_detailed_answer'); await new Promise(r => setTimeout(r, 80));
          return { panels: document.querySelectorAll('#pg4-panel').length, styles: document.querySelectorAll('#pg4-style').length, sameHooks: window.__pg4Hooks === __h1,
            sameSend: XMLHttpRequest.prototype.send === __send1, sameFetch: window.fetch === __fetch1, n, oldGot: window.__oldGot || 0,
            oldDown: __old.state.shutdown, oldRunning: __old.sched.status().filter(s => s.running).length, newPG: PG !== __old } }""")
        assert r == {'panels': 1, 'styles': 1, 'sameHooks': True, 'sameSend': True, 'sameFetch': True, 'n': 2, 'oldGot': 0, 'oldDown': True, 'oldRunning': 0, 'newPG': True}, r
        return '面板 1 個、監聽 1 組、net:detail 只送到新版'
    finally:
        e.close()


def test_landing_and_press(b):
    e = Env(b, cfg=NOBG, path='/')
    try:
        e.page.wait_for_timeout(400)
        assert e.ev("() => window.__entered") == 1
        assert e.page.locator('#pg4-panel').count() == 0
    finally:
        e.close()
    e = Env(b, cfg=NOBG)
    try:
        r = e.ev("""() => { const U = __pg4.PG.util; const m = document.createElement('div'); m.className = 'ReactModal__Content--after-open';
          const c = document.createElement('button'); c.className = 'choice-button'; c.textContent = 'A 1'; m.appendChild(c);
          const s = document.createElement('button'); s.textContent = '送出'; m.appendChild(s); document.body.appendChild(m);
          let hits = 0; c.addEventListener('click', () => hits++); s.addEventListener('click', () => hits++);
          const errs = []; for (const x of [c, s]) { try { U.pressEl(x) } catch (e) { errs.push(e.code) } }
          U.pressEl(document.getElementById('tiled_container')); m.remove();
          const dead = { alive: () => false }; let e2 = null; try { U.pressEl(document.getElementById('tiled_container'), dead) } catch (e) { e2 = e.code }
          return { errs, hits, canvas: __clicks.length, e2, today: U.today(), hour: U.hour(), norm: U.norm(' 1.5，個。'), n1: U.normV1('1.5'), txt: U.htmlToText('<p>a&amp;b</p><br>c'), img: U.htmlImgKeys('<img src="/x/b.png?1"><img src="a.jpg">') } }""")
        assert r['errs'] == ['forbidden', 'forbidden'] and r['hits'] == 0 and r['canvas'] == 1 and r['e2'] == 'stopped', r
        assert re.match(r'^\d{4}-\d{2}-\d{2}$', r['today']) and 0 <= r['hour'] <= 23, r
        assert r['norm'] == '1.5個' and r['n1'] == '15' and r['txt'] == 'a&b\n\nc' and r['img'] == 'a.jpg,b.png', r
        return '首頁自動進入遊戲；pressEl 拒絕選項與送出'
    finally:
        e.close()


def test_forbidden_words():
    bad = re.compile(r'自動點|auto.?click|native.?click|isTrusted|playwright|submitSuggested|innerHTML|insertAdjacentHTML|DOMParser|outerHTML', re.I)
    hits = []
    for f in CORE_FILES:
        for i, line in enumerate(open(os.path.join(ROOT, 'src', f), encoding='utf-8'), 1):
            if bad.search(line):
                hits.append('%s:%d' % (f, i))
    assert not hits, hits
    return '無禁止字眼'


TESTS = [test_limiter_spacing, test_global_pause_and_resume, test_giveup_after_4, test_game_hooks, test_sched_concurrency_and_backoff,
         test_lock, test_maprect_decode, test_mapscan, test_bus_isolation_and_log, test_cfg_and_store, test_ui, test_shutdown,
         test_reinject, test_landing_and_press]


def main():
    passed = failed = 0
    try:
        print('PASS test_forbidden_words:', test_forbidden_words()); passed += 1
    except AssertionError as ex:
        print('FAIL test_forbidden_words:', ex); failed += 1
    only = sys.argv[1:]
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        for t in TESTS:
            if only and t.__name__ not in only:
                continue
            t0 = time.time()
            try:
                msg = t(b)
                passed += 1
                print('PASS %s (%.1fs): %s' % (t.__name__, time.time() - t0, msg))
            except Exception:
                failed += 1
                print('FAIL %s (%.1fs)' % (t.__name__, time.time() - t0))
                traceback.print_exc()
        b.close()
    print('\n%d passed, %d failed' % (passed, failed))
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
