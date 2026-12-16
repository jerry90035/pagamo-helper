// ============ PG.vision：圖片題（看圖 AI 建議，只畫紫框，不代替使用者作答） ============
PG.cfg.defaults({ 'vision.model': 'gemma3:4b', 'vision.url': 'http://localhost:11434' });

PG.vision = (() => {
  const RECHECK_MS = 10 * 60 * 1000;
  const MAX_SIDE = 768;
  const COLOR = '#6a1b9a';
  const LABEL = '看圖 AI 建議';
  const SEL_Q = '[class*=QuestionContent-question-content]';
  let cache = { at: 0, ok: false, model: null, msg: '尚未檢查看圖模型' };
  let checking = null;
  let ui = null; // 目前畫面上的元素（分頁重繪時更新）

  const base = () => String(PG.cfg.get('vision.url') || 'http://localhost:11434').replace(/\/+$/, '');
  const model = () => String(PG.cfg.get('vision.model') || 'gemma3:4b').trim();
  const installHint = m => '請在 Mac 終端機執行 ollama pull ' + (m || 'gemma3:4b');

  async function ollamaJson(path, body, timeoutMs) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs || 8000);
    try {
      const r = await fetch(base() + path, body === undefined ? { signal: ac.signal } : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal,
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }

  const sameModel = (a, m) => a === m || a === m + ':latest' || (m.endsWith(':latest') && a === m.slice(0, -7));

  async function check() {
    const m = model();
    let res;
    try {
      const tags = await ollamaJson('/api/tags');
      const names = ((tags && tags.models) || []).map(x => x.name || x.model || '');
      const hit = names.find(n => sameModel(n, m));
      if (!hit) res = { ok: false, msg: '未安裝看圖模型：' + installHint(m) };
      else {
        const show = await ollamaJson('/api/show', { model: hit });
        const caps = (show && show.capabilities) || [];
        res = caps.includes('vision')
          ? { ok: true, msg: '看圖模型 ' + hit + ' 可以使用', model: hit }
          : { ok: false, msg: '模型 ' + hit + ' 不能看圖：請改用 gemma3:4b 或 qwen2.5vl:3b（' + installHint('gemma3:4b') + '）' };
      }
    } catch (e) {
      res = { ok: false, msg: '連不到 Ollama（' + (e && e.name === 'AbortError' ? '逾時' : (e && e.message) || '錯誤') + '），請確認 Ollama 已開啟' };
    }
    cache = { at: Date.now(), ok: res.ok, model: res.model || null, msg: res.msg };
    paint();
    return cache.ok;
  }

  // 有快取就用快取（10 分鐘重新檢查一次）；force 立刻重新檢查
  async function available(force) {
    if (!force && cache.at && Date.now() - cache.at < RECHECK_MS) return cache.ok;
    if (!checking) checking = check().finally(() => { checking = null; });
    return checking;
  }
  const status = () => cache.msg;

  // ---------- 圖片 → base64 ----------
  const waitLoad = img => (img.complete && img.naturalWidth) ? Promise.resolve(true) : new Promise(res => {
    const done = ok => { clearTimeout(t); img.removeEventListener('load', on); img.removeEventListener('error', off); res(ok); };
    const on = () => done(true), off = () => done(false);
    const t = setTimeout(() => done(!!img.naturalWidth), 3000);
    img.addEventListener('load', on); img.addEventListener('error', off);
  });

  function drawScaled(src, w, h) {
    if (!w || !h) return null;
    const k = Math.min(1, MAX_SIDE / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.9); // 被跨網域污染時這裡會丟錯
  }

  const blobToDataUrl = blob => new Promise((res, rej) => {
    const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => rej(fr.error); fr.readAsDataURL(blob);
  });

  function isGameHost(url) {
    try { return /(^|\.)pagamo\.org$/i.test(new URL(url, location.href).hostname); } catch (e) { return false; }
  }

  async function viaFetch(src) {
    const r = await fetch(src, { mode: 'cors', credentials: 'omit' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const blob = await r.blob();
    try {
      const bmp = await createImageBitmap(blob);
      try { return drawScaled(bmp, bmp.width, bmp.height); } finally { if (bmp.close) bmp.close(); }
    } catch (e) {
      return blobToDataUrl(blob); // 無法解碼縮圖時（例如 SVG）直接送原檔
    }
  }

  async function viaCanvas(img) {
    if (!(await waitLoad(img))) return null;
    return drawScaled(img, img.naturalWidth, img.naturalHeight);
  }

  async function imgToBase64(img) {
    const src = img.currentSrc || img.src;
    if (!src) return null;
    let url = null;
    // 遊戲網域的圖片：不另外發請求（遊戲請求一律經 limiter），同源圖片畫到 canvas 不會被污染
    if (!/^data:/i.test(src) && !isGameHost(src)) { try { url = await viaFetch(src); } catch (e) { url = null; } }
    if (!url) { try { url = await viaCanvas(img); } catch (e) { url = null; } } // 被污染就放棄這張
    if (!url) return null;
    const i = url.indexOf(',');
    return i >= 0 ? url.slice(i + 1) : null;
  }

  // ---------- 題目 ----------
  function questionRoot(q) { return (q.modal && q.modal.querySelector(SEL_Q)) || null; }

  function collectImages(q) {
    const out = [], seen = new Set();
    const add = (img, where) => { if (img && img.tagName === 'IMG' && !seen.has(img)) { seen.add(img); out.push({ img, where }); } };
    const qr = questionRoot(q);
    if (qr) qr.querySelectorAll('img').forEach(i => add(i, '題目'));
    (q.btns || []).forEach((b, k) => b.querySelectorAll('img').forEach(i => add(i, '選項 ' + String.fromCharCode(65 + k))));
    (q.imgs || []).forEach(i => { if (i && i.tagName === 'IMG') add(i, '題目'); });
    return out;
  }

  function signature(q) {
    const qr = questionRoot(q);
    const imgs = q.modal ? [...q.modal.querySelectorAll('img')].map(i => i.getAttribute('src') || '').join('|') : '';
    return [(qr ? qr.textContent : '') || '', (q.btns || []).map(b => b.textContent || '').join('|'), imgs].join('#');
  }

  function stillSame(q, sig) {
    if (!q.modal || !q.modal.isConnected) return false;
    if (q.modal.matches && !q.modal.matches('.ReactModal__Content--after-open')) return false;
    if ((q.btns || []).some(b => !b.isConnected || !q.modal.contains(b))) return false;
    return signature(q) === sig;
  }

  function parseAnswer(text, n) {
    const s = String(text || '').trim();
    const max = String.fromCharCode(64 + Math.max(1, Math.min(n || 4, 8)));
    const re = new RegExp('答案\\s*[:：]?\\s*[（(]?\\s*([A-' + max + '])', 'gi');
    let m, letter = null;
    while ((m = re.exec(s))) letter = m[1].toUpperCase();
    if (!letter) {
      const last = s.split('\n').map(x => x.trim()).filter(Boolean).pop() || '';
      const m2 = last.match(new RegExp('^[（(]?([A-' + max + '])[)）.．]?$', 'i'));
      if (m2) letter = m2[1].toUpperCase();
    }
    const reason = s.split('\n').map(x => x.trim()).filter(x => x && !/答案\s*[:：]/.test(x)).join(' ').replace(/\s+/g, ' ').slice(0, 120);
    return { letter, reason };
  }

  function buildPrompt(q, labels) {
    const opts = (q.opts || []).map((o, i) => String.fromCharCode(65 + i) + '. ' + (String(o || '').trim() || '（見圖）'));
    const pics = labels.map((w, i) => '第 ' + (i + 1) + ' 張圖是' + w + '的圖').join('；');
    return [
      '請看圖回答下面這一題選擇題。',
      '題目：' + (String(q.qText || '').trim() || '（見圖）'),
      '選項：', ...opts,
      '附圖說明：' + pics + '。',
      '請用繁體中文，先用一到兩行簡短說明理由，最後一行只寫「答案：字母」。',
    ].join('\n');
  }

  function mark(btn) {
    btn.style.outline = '4px solid ' + COLOR;
    btn.style.outlineOffset = '2px';
    btn.title = LABEL;
    btn.dataset.pgHelperLabel = LABEL;
  }

  // 只標紫框、不點選。回傳 {letter, reason} 或 null。
  async function suggest(q) {
    if (!q || !q.modal || !(q.btns || []).length) return null;
    const sig = signature(q);
    if (!(await available())) { PG.log.status(status()); return null; }
    const items = collectImages(q);
    if (!items.length) { PG.log.status('這題沒有找到圖片，請自己作答'); return null; }
    PG.log.status('讀取題目圖片中…');
    const images = [], labels = [];
    for (const it of items) {
      const b64 = await imgToBase64(it.img);
      if (b64) { images.push(b64); labels.push(it.where); }
    }
    if (!images.length) { PG.log.status('圖片讀不到（跨網域限制），請自己作答'); return null; }
    if (!stillSame(q, sig)) return null;
    PG.log.status('看圖 AI 思考中（' + images.length + ' 張圖，可能要一分鐘）…');
    const useModel = cache.model || model();
    let text;
    try {
      text = await PG.limiter.run('ollama', async () => {
        const j = await ollamaJson('/api/chat', {
          model: useModel, stream: false, options: { temperature: 0.1 },
          messages: [
            { role: 'system', content: '你是細心的學科老師，擅長看圖解題。回答一律用繁體中文。' },
            { role: 'user', content: buildPrompt(q, labels), images },
          ],
        }, 120000);
        return (j && j.message && j.message.content) || '';
      });
    } catch (e) {
      if (stillSame(q, sig)) PG.log.status('看圖 AI 失敗（' + (e && e.name === 'AbortError' ? '超過 120 秒' : (e && e.message) || '錯誤') + '），請自己作答');
      PG.log.warn('看圖 AI 錯誤：' + ((e && e.message) || e));
      return null;
    }
    if (!stillSame(q, sig)) return null; // 題目已換，不標
    const { letter, reason } = parseAnswer(text, q.btns.length);
    const i = letter ? letter.charCodeAt(0) - 65 : -1;
    if (i < 0 || !q.btns[i]) { PG.log.status('看圖 AI 沒給出答案，請自己作答'); return null; }
    mark(q.btns[i]);
    PG.log.status('看圖 AI 建議 ' + letter + '（紫框，請自己確認後作答）' + (reason ? '｜' + reason : ''));
    return { letter, reason }; // 提示音由答題工作者負責
  }

  // ---------- 分頁 ----------
  function paint() {
    if (!ui || !ui.state.isConnected) return;
    ui.state.textContent = (cache.at ? (cache.ok ? '✅ ' : '❌ ') : '') + cache.msg;
    ui.state.style.color = cache.ok ? '#66bb6a' : '#ef5350';
  }

  function render(c) {
    const el = PG.util.el;
    const input = el('input', { id: 'pg4-vision-model', type: 'text', style: 'width:180px' });
    input.value = model();
    input.addEventListener('change', () => {
      const v = input.value.trim() || 'gemma3:4b';
      PG.cfg.set('vision.model', v); cache = { at: 0, ok: false, model: null, msg: '檢查中…' }; paint(); available(true);
    });
    const state = el('div', { id: 'pg4-vision-state', style: 'margin:6px 0' });
    const btn = el('button', { id: 'pg4-vision-test', type: 'button', text: '檢查看圖模型' });
    btn.addEventListener('click', async () => { btn.disabled = true; state.textContent = '檢查中…'; try { await available(true); } finally { btn.disabled = false; } });
    c.appendChild(el('div', { style: 'font-weight:bold;margin-bottom:4px', text: '圖片題：看圖 AI（只畫紫框建議，作答與送出仍由你自己）' }));
    c.appendChild(el('div', {}, ['模型名稱：', input, ' ', btn]));
    c.appendChild(state);
    c.appendChild(el('div', { style: 'color:#aaa', text: '安裝方法：' + installHint(model()) + '（約 3 GB；也可用 qwen2.5vl:3b）。16GB 的 Mac 一次只跑一個模型，看圖和文字 AI 會排隊。' }));
    ui = { state };
    paint();
    if (!cache.at) available();
  }

  PG.ui.addTab('vision', '看圖', render);

  return { available, status, suggest, _test: { parseAnswer, imgToBase64, collectImages, buildPrompt, reset() { cache = { at: 0, ok: false, model: null, msg: '尚未檢查看圖模型' }; } } };
})();
