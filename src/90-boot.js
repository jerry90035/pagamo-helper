// 啟動與關閉

PG.shutdown = function shutdown() {
  if (PG.state.shutdown) return;
  try { PG.sched.stopAll(); } catch (e) {}
  PG.state.shutdown = true;
  try { PG.lock.revokeAll(); } catch (e) {}
  try { PG.limiter.clear(); } catch (e) {}
  for (const fn of PG._cleanups.splice(0)) { try { fn(); } catch (e) { console.warn('[pg4] cleanup', e); } }
  for (const h of [...PG._timers]) { try { h.cancel(); } catch (e) {} }
  try { PG.ui.destroy(); } catch (e) {}
  try { PG.api.unhookAdapter(); } catch (e) {}
  try { PG.bus.clear(); } catch (e) {}
  if (window.__pg4 && window.__pg4.PG === PG) { try { delete window.__pg4; } catch (e) { window.__pg4 = undefined; } }
};

PG.enterGame = async function enterGame() {
  const btn = await PG.util.waitFor(() => PG.util.$$(PG.SEL.enterGame).find(PG.util.visible), 10000);
  if (!btn || PG.state.shutdown) return false;
  try { sessionStorage.setItem('pg4AutoEntered', String(Date.now())); } catch (e) {}
  btn.click(); // 首頁的「進入遊戲」按鈕（不是題目）
  return true;
};

PG.boot = function boot() {
  window.__pg4 = { PG, version: PG.version, shutdown: PG.shutdown };
  const path = location.pathname || '/';
  if (path === '/' || path === '') {
    PG.enterGame().catch(e => console.warn('[pg4] 進入遊戲失敗', e));
    return 'landing';
  }
  if (!path.startsWith('/map')) return 'idle';
  try { PG.api.installHooks(); } catch (e) { console.warn('[pg4] hooks', e); }
  try { PG.map.installTap(); } catch (e) { console.warn('[pg4] map tap', e); }
  PG.ui.build();
  PG.state.booted = true;
  PG.log.status('待命，按「開始答題」');
  PG.sched.startAll(); // 答題工作者（needsAnswerLock）不會在這裡啟動
  const on = PG.sched.status().filter(s => s.running).map(s => s.label);
  PG.log.info('已載入 v' + PG.version + (on.length ? '，背景工作者：' + on.join('、') : ''));
  try { if (sessionStorage.getItem('pg4AutoEntered')) { sessionStorage.removeItem('pg4AutoEntered'); PG.log.info('已從首頁進入遊戲'); } } catch (e) {}
  PG.bus.emit('boot', { at: Date.now() });
  return 'map';
};
