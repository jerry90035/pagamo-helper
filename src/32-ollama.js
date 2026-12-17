// ============ PG.ollama：本地文字 AI（只回傳建議字母，標示由答題工作者負責） ============
PG.cfg.defaults({
  'ollama.url': 'http://localhost:11434',
  'ollama.model': 'q35-9b:latest',
  'ollama.timeoutMs': 180000,
});

PG.ollama = (() => {
  // 簡短／只給答案：用 Ollama 的 think:false 關掉思考（q35-9b 不理會 /no_think，只認這個參數）。
  // 模型不支援 think 參數時，改在提示詞加 /no_think 再試一次。
  const PROMPTS = {
    brief: { sys: '你是台灣國小考題作答助手。先用一到兩行寫出關鍵算式或理由（要簡短），最後一行固定寫「答案：字母」。', max: 300, think: false },
    think: { sys: '你是台灣國小考題作答助手。仔細想清楚後，最後一行固定寫「答案：字母」。', max: 4096, think: null },
    direct: { sys: '你是台灣國小考題作答助手。只輸出「答案：字母」，不要其他文字。', max: 20, think: false },
  };
  const S = { noThinkParam: {}, fallback: null, warned: {}, lastError: '', models: null, modelsAt: 0 };
  const DEFAULT_MODEL = 'q35-9b:latest';
  const base = () => String(PG.cfg.get('ollama.url') || 'http://localhost:11434').replace(/\/+$/, '');
  const model = () => String(PG.cfg.get('ollama.model') || DEFAULT_MODEL).trim();
  const ORIGIN_CMD = 'launchctl setenv OLLAMA_ORIGINS "https://www.pagamo.org,https://pagamo.org"';
  const visionModel = () => String(PG.cfg.get('vision.model') || '').trim();

  function parse(content) {
    const after = String(content || '').split('</think>').pop().trim();
    const m = after.match(/答案[:：]\s*([A-H])/);
    const letter = m ? m[1] : ((after.match(/[A-H]/g) || []).pop() || null);
    const reason = after.replace(/答案[:：]\s*[A-H][\s\S]*$/, '').trim().slice(0, 120);
    return { letter, reason };
  }

  // fetch 失敗時分辨：Ollama 沒開，還是 Ollama 擋掉了 PaGamO 網頁
  async function diagnose() {
    try { await fetch(base() + '/api/tags', { mode: 'no-cors' }); return 'origin'; } catch (e) { return 'down'; }
  }
  function netError(kind) {
    const msg = kind === 'origin'
      ? 'Ollama 擋掉了 PaGamO 網頁。請在 Mac 終端機執行：' + ORIGIN_CMD + '，再完全結束並重開 Ollama'
      : 'Ollama 沒有開（連不到 ' + base() + '），請打開 Ollama';
    const e = new Error(msg); e.code = 'ollama-' + kind; return e;
  }

  async function post(path, body, signal) {
    let r;
    try {
      r = await fetch(base() + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) });
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      throw netError(await diagnose());
    }
    let j = null; try { j = await r.json(); } catch (e) { /* 不是 JSON */ }
    return { status: r.status, ok: r.ok, j: j || {} };
  }

  // 已安裝的模型（1 分鐘快取）
  async function models(force) {
    if (!force && S.models && Date.now() - S.modelsAt < 60000) return S.models;
    let r;
    try { r = await fetch(base() + '/api/tags'); } catch (e) { throw netError(await diagnose()); }
    const j = await r.json();
    S.models = ((j && j.models) || []).map(m => m.name).filter(Boolean);
    S.modelsAt = Date.now();
    return S.models;
  }
  const textModels = list => list.filter(n => n !== visionModel() && !/embed/i.test(n));

  async function chat(name, p, qText, optLines, signal) {
    const useParam = p.think === false && !S.noThinkParam[name];
    const tail = p.think === false && !useParam ? ' /no_think' : '';
    const body = { model: name, stream: false, options: { temperature: 0, num_predict: p.max },
      messages: [{ role: 'system', content: (tail ? '/no_think ' : '') + p.sys }, { role: 'user', content: '題目：' + qText + '\n' + (optLines || []).join('\n') + tail }] };
    if (useParam) body.think = false;
    const r = await post('/api/chat', body, signal);
    const er = String(r.j.error || '');
    if (useParam && !r.ok && /think/i.test(er)) { S.noThinkParam[name] = true; return chat(name, p, qText, optLines, signal); }
    return r;
  }

  // 回傳 { letter, reason, ms, model }；失敗會丟錯（呼叫端顯示「請自己作答」）
  async function ask(qText, optLines, mode) {
    const p = PROMPTS[mode] || PROMPTS[PG.cfg.get('answer.aiMode')] || PROMPTS.brief;
    return PG.limiter.run('ollama', async () => {
      const t0 = Date.now();
      const ctrl = new AbortController();
      const timeout = Number(PG.cfg.get('ollama.timeoutMs')) || 180000;
      const t = setTimeout(() => ctrl.abort(), timeout);
      try {
        let name = S.fallback && S.fallback.from === model() ? S.fallback.to : model();
        let r = await chat(name, p, qText, optLines, ctrl.signal);
        if (r.status === 404 || /not found/i.test(String(r.j.error || ''))) {
          // 設定的模型不存在：改用第一個已安裝的文字模型
          const list = textModels(await models(true));
          const alt = list.find(n => n !== name);
          if (!alt) throw new Error('找不到模型「' + name + '」，Ollama 裡也沒有其他文字模型');
          S.fallback = { from: model(), to: alt };
          if (!S.warned[name]) { S.warned[name] = 1; PG.log.warn('找不到模型「' + name + '」，暫時改用「' + alt + '」（可在「答題」分頁換模型）'); }
          name = alt;
          r = await chat(name, p, qText, optLines, ctrl.signal);
        }
        if (!r.ok || r.j.error) throw new Error('Ollama｜' + (r.j.error || 'HTTP ' + r.status));
        S.lastError = '';
        return Object.assign(parse(r.j.message && r.j.message.content), { ms: Date.now() - t0, model: name });
      } catch (e) {
        if (e && e.name === 'AbortError') e = new Error('Ollama 超過 ' + Math.round(timeout / 1000) + ' 秒沒有回應');
        S.lastError = e.message || String(e);
        throw e;
      } finally { clearTimeout(t); }
    });
  }

  function setModel(name) {
    name = String(name || '').trim(); if (!name) return;
    PG.cfg.set('ollama.model', name); S.fallback = null;
    PG.log.info('文字 AI 模型：' + name);
  }
  const status = () => ({ model: model(), using: S.fallback && S.fallback.from === model() ? S.fallback.to : model(), lastError: S.lastError });

  return { ask, parse, PROMPTS, models, setModel, status, ORIGIN_CMD, _t: { S, textModels } };
})();
