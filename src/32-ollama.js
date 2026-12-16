// ============ PG.ollama：本地文字 AI（只回傳建議字母，標示由答題工作者負責） ============
PG.cfg.defaults({
  'ollama.url': 'http://localhost:11434',
  'ollama.model': 'hf.co/DreamFast/qwen3-8b-heretic:Q4_K_M',
  'ollama.timeoutMs': 180000,
});

PG.ollama = (() => {
  // Qwen3 這兩個 GGUF 不吃 think:false，用 /no_think 關掉長篇思考
  const PROMPTS = {
    brief: { sys: '/no_think 你是台灣國小考題作答助手。先用一到兩行寫出關鍵算式或理由（要簡短），最後一行固定寫「答案：字母」。', tail: ' /no_think', max: 300 },
    think: { sys: '你是台灣國小考題作答助手。仔細想清楚後，最後一行固定寫「答案：字母」。', tail: '', max: 4096 },
    direct: { sys: '/no_think 你是台灣國小考題作答助手。只輸出「答案：字母」，不要其他文字。', tail: ' /no_think', max: 20 },
  };
  const base = () => String(PG.cfg.get('ollama.url') || 'http://localhost:11434').replace(/\/+$/, '');
  const model = () => String(PG.cfg.get('ollama.model') || 'hf.co/DreamFast/qwen3-8b-heretic:Q4_K_M').trim();

  function parse(content) {
    const after = String(content || '').split('</think>').pop().trim();
    const m = after.match(/答案[:：]\s*([A-H])/);
    const letter = m ? m[1] : ((after.match(/[A-H]/g) || []).pop() || null);
    const reason = after.replace(/答案[:：]\s*[A-H][\s\S]*$/, '').trim().slice(0, 120);
    return { letter, reason };
  }

  // 回傳 { letter, reason, ms }；連線失敗會丟錯（呼叫端顯示「請自己作答」）
  async function ask(qText, optLines, mode) {
    const p = PROMPTS[mode] || PROMPTS[PG.cfg.get('answer.aiMode')] || PROMPTS.brief;
    return PG.limiter.run('ollama', async () => {
      const t0 = Date.now();
      const ctrl = new AbortController();
      const timeout = Number(PG.cfg.get('ollama.timeoutMs')) || 180000;
      const t = setTimeout(() => ctrl.abort(), timeout);
      try {
        const r = await fetch(base() + '/api/chat', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctrl.signal,
          body: JSON.stringify({ model: model(), stream: false, options: { temperature: 0, num_predict: p.max },
            messages: [{ role: 'system', content: p.sys }, { role: 'user', content: '題目：' + qText + '\n' + (optLines || []).join('\n') + p.tail }] }),
        });
        if (!r.ok) throw new Error('Ollama｜HTTP ' + r.status);
        const j = await r.json(); if (j.error) throw new Error('Ollama｜' + j.error);
        return Object.assign(parse(j.message && j.message.content), { ms: Date.now() - t0 });
      } catch (e) {
        if (e && e.name === 'AbortError') throw new Error('Ollama 超過 ' + Math.round(timeout / 1000) + ' 秒沒有回應');
        throw e;
      } finally { clearTimeout(t); }
    });
  }

  return { ask, parse, PROMPTS };
})();
