// 遊戲 API：全部經過 PG.limiter；不移動畫面。
// 另外安裝一次性的 XHR/fetch 監聽（window.__pg4Hooks），只看不改：
//   - 遊戲自己的請求被限速 → PG.limiter.pause
//   - /rooms/get_detailed_answer 的 JSON → PG.bus.emit('net:detail', json)

PG.api = (() => {
  const { pgError } = PG.util;
  // 我們自己的請求用「原始」fetch，不會經過監聽（所以不會被當成遊戲的請求）
  const rawFetch = (...a) => ((window.__pg4Hooks && window.__pg4Hooks.origFetch) || window.fetch).apply(window, a);
  const csrf = () => ((document.querySelector('meta[name=csrf-token]') || {}).content || '');
  const gcCheck = () => String((window.currentGc && window.currentGc.id) || '');
  const isLimited = (status, text) => status === 429 || status === 503 || /^\s*Retry later/i.test(String(text || '').slice(0, 40));

  async function checkedJson(r, source) {
    const body = await r.text();
    if (isLimited(r.status, body)) {
      const ra = parseInt((r.headers && r.headers.get('Retry-After')) || '', 10);
      throw pgError('server_pause', source + '｜HTTP ' + r.status + '｜伺服器要求稍後再試', { serverPause: true, retryAfterMs: Number.isFinite(ra) ? ra * 1000 : null });
    }
    if (!r.ok) throw pgError('http', source + '｜HTTP ' + r.status);
    try { return JSON.parse(body); } catch (_) { throw pgError('runtime', source + '｜非 JSON 回應：' + body.slice(0, 80)); }
  }

  const stats = { hexInfo: 0, mapRect: 0, graphql: 0, cacheHits: 0 };
  const hexCache = new Map(); // 'x,y' → { t, data }
  const hexInflight = new Map();
  const HEX_TTL = 60000;

  function hexInfo(x, y, opts) {
    const fresh = !!(opts && opts.fresh);
    const k = x + ',' + y, c = hexCache.get(k);
    if (!fresh && c && Date.now() - c.t < HEX_TTL) { stats.cacheHits++; return Promise.resolve(c.data); }
    if (!fresh && hexInflight.has(k)) return hexInflight.get(k);
    const p = PG.limiter.run('hexInfo', async () => {
      stats.hexInfo++;
      const r = await rawFetch('/api/v2/map/hexagon_info', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-CSRF-Token': csrf(), 'X-Requested-With': 'XMLHttpRequest' },
        body: new URLSearchParams({ x: String(x), y: String(y), gc_check: gcCheck() }).toString(),
      });
      const j = await checkedJson(r, 'hexagon_info');
      const data = (j && j.data) || {};
      hexCache.set(k, { t: Date.now(), data });
      if (hexCache.size > 3000) { const first = hexCache.keys().next().value; hexCache.delete(first); }
      return data;
    }).finally(() => { if (hexInflight.get(k) === p) hexInflight.delete(k); });
    hexInflight.set(k, p);
    return p;
  }

  // 欄位：x 每 +2，y 範圍整體 −1
  function rectColumns(cx, cy, radius) {
    const r = Math.max(0, Math.min(12, Math.round(radius)));
    const cols = [];
    for (let x = cx - r; x <= cx + r; x++) {
      const off = Math.ceil((x - cx) / 2) || 0;
      cols.push({ x, y1: cy - r - off, y2: cy + r - off });
    }
    return cols;
  }
  // 用遊戲自己的解碼器解 /map/hexagons 回應；必須同步執行完，結束一定還原 pushHexagon
  function decodeHexagons(data) {
    const parser = window.hexagonDataParser, mc = window.App && window.App.mapController;
    if (!parser || typeof parser.exec !== 'function' || !mc) throw pgError('runtime', '找不到遊戲的地圖解碼器');
    const out = []; const orig = mc.pushHexagon;
    try {
      mc.pushHexagon = (x, y, d) => { out.push({ x, y, d }); };
      parser.exec(data);
    } finally { mc.pushHexagon = orig; }
    return out;
  }
  function toTile(x, y, d, at) {
    d = d || [];
    const g = d[0] || 0, flags = Number(d[4]) || 0;
    return { x, y, g, wild: g === 0, self: (flags & 4) !== 0, terrain: d[3], cell: d[1], char: d[2], flags, mon: (flags & 2) !== 0, cons: (flags & 32) !== 0, at };
  }
  function mapRect(cx, cy, radius = 12) {
    cx = Math.round(cx); cy = Math.round(cy);
    return PG.limiter.run('map', async () => {
      stats.mapRect++;
      const form = new URLSearchParams();
      rectColumns(cx, cy, radius).forEach((c, i) => {
        form.append('col_array[' + i + '][x]', String(c.x));
        form.append('col_array[' + i + '][y1]', String(c.y1));
        form.append('col_array[' + i + '][y2]', String(c.y2));
      });
      const r = await rawFetch('/map/hexagons', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-CSRF-Token': csrf(), 'X-Requested-With': 'XMLHttpRequest' },
        body: form.toString(),
      });
      const j = await checkedJson(r, 'map/hexagons');
      if (j && j.status && j.status !== 'ok') throw pgError('http', 'map/hexagons｜狀態 ' + j.status);
      const at = Date.now(), m = new Map();
      for (const h of decodeHexagons((j && j.data) || [])) m.set(h.x + ',' + h.y, toTile(h.x, h.y, h.d, at));
      return m;
    });
  }

  function graphql(query, variables) {
    return PG.limiter.run('graphql', async () => {
      stats.graphql++;
      const r = await rawFetch('/graphql', {
        method: 'POST', credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
        body: JSON.stringify({ query, variables: variables || {} }),
      });
      const j = await checkedJson(r, 'graphql');
      if (j && j.errors && j.errors.length && !j.data) throw pgError('graphql', 'graphql｜' + (j.errors[0].message || '錯誤'));
      return (j && j.data) || null;
    });
  }

  function me() {
    const gc = window.currentGc || {};
    return { gcid: PG.map ? PG.map.myGcid() : null, nickname: gc.nickname || null, gcId: gc.id != null ? gc.id : null, tiles: typeof gc.hex_occu === 'number' ? gc.hex_occu : null };
  }

  // ---- XHR/fetch 監聽（只安裝一次；轉接函式可替換）----
  const urlOf = input => { try { return typeof input === 'string' ? input : input instanceof URL ? input.href : (input && input.url) || ''; } catch (e) { return ''; } };
  function installHooks() {
    window.__pg4OnXhr = onNet;
    if (window.__pg4Hooks) return false;
    const H = window.__pg4Hooks = { origFetch: window.fetch, origOpen: XMLHttpRequest.prototype.open, origSend: XMLHttpRequest.prototype.send, installedAt: Date.now() };
    const report = (u, st, txt) => { try { if (typeof window.__pg4OnXhr === 'function') window.__pg4OnXhr(u, st, txt); } catch (e) {} };
    XMLHttpRequest.prototype.open = function (m, u) { try { this.__pg4u = String(u); } catch (e) {} return H.origOpen.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () {
      try {
        this.addEventListener('load', () => {
          let txt = null;
          try { if (this.responseType === '' || this.responseType === 'text') txt = this.responseText; else if (this.responseType === 'json') txt = JSON.stringify(this.response); } catch (e) {}
          report(this.__pg4u || '', this.status, txt);
        });
      } catch (e) {}
      return H.origSend.apply(this, arguments);
    };
    window.fetch = function (input) {
      const p = H.origFetch.apply(window, arguments);
      p.then(r => {
        try {
          const u = urlOf(input) || r.url || '';
          const ct = (r.headers && r.headers.get('content-type')) || '';
          if (/get_detailed_answer/.test(u) || r.status === 429 || r.status === 503 || /text\/plain/i.test(ct)) {
            r.clone().text().then(t => report(u, r.status, t), () => report(u, r.status, null));
          } else report(u, r.status, null);
        } catch (e) {}
      }, () => {});
      return p;
    };
    return true;
  }
  function onNet(url, status, text) {
    url = String(url || '');
    if (/^https?:\/\/(localhost|127\.0\.0\.1)/i.test(url)) return;
    if (/^https?:\/\//i.test(url)) { try { if (new URL(url).host !== location.host) return; } catch (e) { return; } }
    if (/get_detailed_answer/.test(url) && status >= 200 && status < 300 && text) {
      let j = null; try { j = JSON.parse(text); } catch (e) {}
      if (j) PG.bus.emit('net:detail', j);
      return;
    }
    if (isLimited(status, text)) {
      PG.limiter.pause(null, '遊戲請求被限速｜' + url.split('?')[0].slice(-60) + '｜HTTP ' + status);
    }
  }
  function unhookAdapter() { if (window.__pg4OnXhr === onNet) window.__pg4OnXhr = null; }

  return { hexInfo, mapRect, graphql, me, installHooks, unhookAdapter, checkedJson, rectColumns, decodeHexagons, toTile, hexCache, stats, csrf, _onNet: onNet };
})();
