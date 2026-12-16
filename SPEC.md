# PaGamO 半自動助手 v4.0 — 架構規格（所有子代理必讀）

## 0. 絕對規則（違反就是錯）
1. **半自動**：腳本**絕不**點擊題目選項（`button.choice-button`）或「送出」按鈕，也不以任何方式模擬、繞過或偽造這兩種操作。選項與送出永遠由使用者自己操作。腳本只能在選項上畫外框（outline）、設 `title`／`data-*`。
2. 程式碼與註解中**不得出現**任何「自動點擊／auto click／native click／isTrusted／Playwright／submitSuggested」之類的字眼或相關設計。測試檔（Python/Playwright）不受此限，但 `src/` 底下的檔案受限。
3. 不解驗證碼。看到 `iframe[src*="recaptcha/api2/bframe"]` 可見時，答題工作者要停下並提示使用者。
4. 不購買、不出售、不使用道具。道具、地形、市集只能「建議」與「查價」。
5. 不用 innerHTML／insertAdjacentHTML／DOMParser／outerHTML 寫入（頁面啟用 Trusted Types）。UI 一律用 `document.createElement` + `textContent`。
6. 所有對遊戲伺服器的請求都必須經過 `PG.limiter`（見 §3），不得直接 `fetch` 遊戲網址。
7. 所有使用者看得到的字（log、狀態、UI）用**繁體中文**。程式碼識別字用英文。
8. 地圖畫面（移動 viewBox、點擊地圖 canvas、開格子面板）與題目流程是**獨佔資源**，只能在持有 `PG.lock('answer')` 時操作。其他工作者只能用「不動畫面」的 API（`PG.api.mapRect`、`PG.api.hexInfo`、`PG.api.graphql`）與 `PG.map` 快照。

## 1. 檔案與組裝
- 每個模組一個檔案在 `src/`，由 `build.py` 依固定順序串接成單一 userscript `dist/pagamo-helper-v4.0.0.user.js`。
- 整體包在一個 IIFE 裡：`(() => { const PG = {}; ...各檔內容... PG.boot(); })();`
- 每個檔案**直接寫在同一個作用域**，用 `PG.xxx = ...` 掛東西，不要再包 IIFE、不要 `import/export`。
- 為了能在 Node 測純邏輯，純函式放在 `src/20-analysis.js`，該檔只能用標準 JS（不碰 `window`、`document`、`PG.api`），並在檔尾：
  `if (typeof module !== 'undefined') module.exports = PG.analysis;`（build 時會自動移除這行）。

固定順序（build.py 依檔名排序）：
```
src/00-header.js      userscript 標頭（@name PaGamO Helper v4, @version 4.0.0, @match https://www.pagamo.org/*）
src/10-core.js        PG.cfg PG.store PG.bus PG.log PG.util PG.lock PG.limiter PG.sched   [SA1]
src/12-api.js         PG.api（hexInfo / mapRect / graphql / me）                          [SA1]
src/14-map.js         PG.map（地圖模型、背景掃描工作者 mapScan）                           [SA1]
src/16-ui.js          PG.ui（面板、分頁、狀態列、精簡模式）                                [SA1]
src/20-analysis.js    PG.analysis 純函式                                                   [SA3]
src/30-answer.js      PG.answer（答題工作者、題庫、錯題本、對錯判斷、拿下判斷）           [SA2]
src/32-ollama.js      PG.ollama（文字 AI）                                                 [SA2]
src/34-vision.js      PG.vision（圖片題）                                                  [SA4]
src/40-intel.js       PG.intel（鄰居情報、活躍、作息）工作者                               [SA3]
src/42-defense.js     PG.defense（前線威脅、訓練優先）工作者                               [SA3]
src/44-islands.js     PG.islands（敵方孤島）工作者                                         [SA3]
src/46-advisor.js     PG.advisor（道具建議、雪人布局）工作者                               [SA3]
src/50-energy.js      PG.energy（體力守候、標題閃爍、被攻擊警報）工作者                   [SA4]
src/52-report.js      PG.report（每日戰報）工作者                                          [SA4]
src/54-review.js      PG.review（錯題複習）                                                [SA4]
src/56-market.js      PG.market（市集查價）工作者                                          [SA4]
src/90-boot.js        PG.boot()：建立 UI、註冊所有工作者、啟動                             [SA1]
```

## 2. 共用核心 API（由 SA1 實作；其他人照這個介面寫，不要自己再實作一份）

### PG.cfg
- `PG.cfg.get(path)` / `PG.cfg.set(path, value)`：path 例如 `'answer.mode'`。`set` 會存到 localStorage `pgHelperCfg_v4` 並 `PG.bus.emit('cfg', {path, value})`。
- 預設值由各模組在載入時用 `PG.cfg.defaults({ 'answer.mode': 'brief', ... })` 註冊（已存的值優先）。

### PG.store
- `PG.store.get(key, fallback)` / `PG.store.set(key, value)`：JSON 存取 localStorage，key 會自動加前綴 `pg4.`。set 失敗（容量滿）要吞掉並 `PG.log.warn`。
- 舊資料相容：`PG.store.legacy(key)` 直接讀不加前綴的舊 key（例如 `pgHelperBank_v2`、`pgHelperBank_v1`、`pgHelperWrongBook_v1`、`pgHelperBankMeta_v1`、`pgHelperIntel_v1`、`pgHelperTargetCost_v1`、`pgHelperOwnTiles_v1`、`pgHelperOpts34`）。答題模組第一次啟動時要把舊題庫、錯題本、Meta 搬到新 key（保留舊 key 不刪）。

### PG.bus
- `PG.bus.on(evt, fn)` 回傳取消函式；`PG.bus.emit(evt, data)`（同步呼叫，個別 handler 丟錯要被 catch 並記 log，不影響其他 handler）。
- 標準事件：
  - `'map:updated'` `{ tiles: Map, at }`（每次背景掃描完成）
  - `'answer:result'` `{ correct: true|false|null, qid, infoId, kind, at }`
  - `'answer:opened'` `{ kind: 'wild'|'attack'|'train', hex:[x,y], gcid, name, at }`
  - `'tile:captured'` `{ hex, kind, gcid, at }`、`'tile:missed'` 同
  - `'territory:lost'` `{ n, at }`
  - `'intel:updated'` `{ neighbors: [...], at }`
  - `'defense:updated'` `{ trainList: [...], at }`
  - `'islands:updated'` `{ islands: [...], at }`
  - `'energy:threshold'` `{ current, max }`
  - `'cfg'` `{ path, value }`

### PG.log
- `PG.log.info(msg)` `PG.log.warn(msg)` `PG.log.error(msg)`：寫入面板「紀錄」（最新在上，最多 200 筆）並 `console.log('[pg4]', ...)`。
- `PG.log.status(msg)`：設定面板頂端狀態列（答題工作者專用；其他工作者用 `PG.ui.setBadge(name, text)`）。

### PG.util
- `sleep(ms)`、`rand(a,b)`、`$(sel, root)`、`$$(sel, root)`、`visible(el)`（含 checkVisibility opacity/visibility、與 viewport 交集）、`waitFor(fn, timeoutMs)`、`norm(s)`（去空白與「，,。」保留小數點）、`normV1(s)`（另外去「．.」）、`htmlToText(html)`、`htmlImgKeys(html)`、`imgKeys(root)`、`beep()`、`el(tag, attrs, children)`（建立 DOM，attrs 支援 style/text/其他屬性）、`fire(el, x, y)`（對地圖 canvas／格子面板按鈕送 mousemove/mousedown/mouseup/click，並在送的當下設 `window.__pgFiring = true`、下一個 tick 設回 false）、`pressEl(el, token)`（檢查 token 仍有效、無驗證碼、元素可見後呼叫 fire）、`today()`（'YYYY-MM-DD' 台北時間）、`hour()`（0–23 台北時間）、`NB`（六方向 `[[1,0],[-1,0],[0,1],[0,-1],[1,-1],[-1,1]]`）、`key(x,y)` → `'x,y'`。

### PG.lock(name)
- 互斥鎖。`const tok = await PG.lock('answer').acquire(ownerName)`；`tok.release()`；`tok.alive()`（被 `PG.lock('answer').revoke()` 或停止後為 false）。
- 目前只有一把 `'answer'` 鎖，保護：開題流程、移動地圖畫面、點地圖、題目視窗、選定的攻擊目標。

### PG.limiter（全域請求限速，所有工作者共用）
- `await PG.limiter.run(bucket, fn)`：依 bucket 排隊執行 fn（fn 回傳 Promise）。
- 預設 bucket：
  - `'hexInfo'`：同時 1 個，間隔 ≥ 500ms
  - `'map'`：同時 1 個，間隔 ≥ 1500ms
  - `'graphql'`：同時 1 個，間隔 ≥ 2000ms
  - `'ollama'`：同時 1 個（文字與看圖共用，Mac 16GB 只能一次跑一個模型）
- **全域暫停**：任何遊戲請求遇到 HTTP 429／503 或回應以 `Retry later` 開頭，就呼叫 `PG.limiter.pause(ms, reason)`：所有遊戲 bucket（hexInfo/map/graphql）一起暫停，依序 60/120/240 秒；連續第 4 次 `PG.bus.emit('limiter:giveup')` 並 `PG.sched.stopAll('伺服器連續限速')`。成功的請求會把連續次數歸零。遊戲本身的請求被限速時（用 XHR/fetch hook 偵測，不含我們自己的請求）也觸發同樣的暫停。
- `PG.limiter.paused()` 回傳剩餘毫秒或 0。

### PG.sched（工作者排程）
- `PG.sched.register({ name, label, intervalMs, run, enabledByDefault, needsAnswerLock })`
  - `run(ctx)`：async。`ctx.alive()` 為 false 時要盡快 return。`ctx.sleep(ms)` 會在停止時提早結束。
  - 每個工作者各自一個非同步迴圈：執行 `run` → 等 `intervalMs`（±10% 抖動）→ 再執行。`run` 丟錯會被 catch、記 log、該工作者稍後重試（2^n 秒，最多 5 分鐘），不影響其他工作者。
  - `intervalMs: 0` 表示 run 自己是長駐迴圈（例如答題工作者）。
- `PG.sched.start(name)` `PG.sched.stop(name)` `PG.sched.startAll()` `PG.sched.stopAll(reason)` `PG.sched.status()` → `[{name,label,running,lastRunAt,lastError,runs}]`
- `PG.sched.trigger(name)`：讓某工作者立刻跑一次（例如收到 `map:updated` 時）。
- 面板「工作者」分頁顯示每個工作者的開關與狀態（SA1 做）。

### PG.api（全部經過 limiter；回傳純資料）
- `await PG.api.hexInfo(x, y, {fresh=false})` → `/api/v2/map/hexagon_info` 的 `data`（快取 60 秒）。欄位例：`owner_nickname, owner_gc_id, current_hp, max_hp, level, monster_list, protection_expire_time, in_attack, is_wild, self_land, terrain_name, cant_fight_status, cant_train_status, heal`。表單：`x, y, gc_check=currentGc.id`，header `X-CSRF-Token`（meta csrf-token）、`X-Requested-With: XMLHttpRequest`。
- `await PG.api.mapRect(cx, cy, radius)` → `Map<'x,y', Tile>`：用 `/map/hexagons`（見 §4）讀以 (cx,cy) 為中心、半徑 radius（≤12）範圍的格子，**不移動畫面**。
- `await PG.api.graphql(query, variables)` → `data`。header：`Accept: application/json`、`Content-Type: application/json`、`X-CSRF-Token`。
- `PG.api.me()` → `{ gcid, nickname, gcId: currentGc.id, tiles: currentGc.hex_occu }`（gcid 是地圖上的字串 id，例如 `'abc12'`，從地圖資料中 flags&4 的格子取得）。

### Tile（PG.map 與 mapRect 的格子物件）
```
{ x, y, g: gcid字串或0, wild: g===0, self: (flags & 4) !== 0, terrain: terrain_id, cell, char,
  flags, mon: (flags & 2) !== 0, cons: (flags & 32) !== 0, at: 讀取時間 }
```

### PG.map
- `PG.map.tiles`：`Map<'x,y', Tile>`，背景掃描累積（不是只有畫面上的）。
- `PG.map.get(x,y)`、`PG.map.neighbors(x,y)` → 六格 Tile（缺的為 undefined）、`PG.map.myGcid()`、`PG.map.selfTiles()`、`PG.map.borderTiles()`（自己的格子中有非自己鄰居的）、`PG.map.frontEnemies()`（和自己相鄰的敵格）、`PG.map.frontWild()`。
- 背景工作者 `mapScan`：每 3 分鐘，先讀自己的格子範圍（從上次結果的 bounding box；第一次用 `App.mapController.findSelfHex()`），用 `mapRect` 半徑 12 的方塊鋪滿「自己格子外擴 4 格」的範圍，合併進 `PG.map.tiles`，最後 emit `map:updated`。一次掃描最多 20 個 mapRect 請求。
- `PG.map.applyLocal(x,y,patch)`：答題工作者拿下一格後即時更新模型。

### PG.ui
- `PG.ui.addTab(id, label, render)`：render(container) 建立內容；`PG.ui.refresh(id?)` 重新 render。
- 分頁：`main`（主控：開始/停止答題、模式、目標選擇、勾選設定）、`workers`（工作者開關與狀態）、`intel`、`defense`、`advice`、`report`、`review`、`market`、`log`。
- `PG.ui.setBadge(name, text)`：主控頁下方一排小徽章（例如「情報：3 分鐘前」）。
- 題目視窗開著時面板自動縮成頂端小條（只顯示狀態列），不能擋到送出按鈕；可拖曳、位置記住。
- `PG.ui.info(key, text)`：主控頁資訊列的一段（例如 `'stats'`、`'energy'`）。

## 3. 並行模型總結
- 長駐：`answer`（獨佔 answer 鎖）、`energy`。
- 定期：`mapScan`（3 分）、`intel`（收到 map:updated 時 trigger，另 10 分保底）、`defense`、`islands`、`advisor`（都是 map/intel 更新後 trigger）、`report`（每 5 分存一次統計）、`market`（手動或每 6 小時）。
- 所有網路請求經 limiter，所以工作者再多，總請求量也受控；answer 工作者的請求和背景工作者在同一個 bucket 排隊。
- 背景工作者不得持有 answer 鎖，不得移動畫面、不得點地圖。

## 4. 遊戲 API 實測紀錄（2026-12-16）
### /map/hexagons
- POST form，`col_array[i][x]`、`col_array[i][y1]`、`col_array[i][y2]`，每個 i 是一欄（固定 x、y 從 y1 到 y2）。遊戲自己送的是約 25 欄 × 16 列。座標是 axial；欄 x 每 +2，y 範圍整體 −1（也就是 `y1 = cy - r - ceil((x-cx)/2)`、`y2 = cy + r - ceil((x-cx)/2)`）。
- 回應 `{status:'ok', data:[ group, ... ]}`，group = `[[gcid, x, x], [ entry, ... ]]`，entry 有壓縮格式（出現 `["",10]` 之類），**不要自己解碼**，用遊戲的解碼器：
  ```js
  const out = []; const mc = App.mapController, orig = mc.pushHexagon;
  try { mc.pushHexagon = (x, y, d) => out.push({ x, y, d }); hexagonDataParser.exec(json.data); }
  finally { mc.pushHexagon = orig; }
  // d = [gcid, cell_id, char_id, terrain_id, flags]
  ```
  這段必須同步執行完（中間不能 await），確保不影響遊戲。實測 400/400 格和遊戲地圖一致。
- flags 位元：`2` = 有怪獸、`4` = 自己的格子、`32` = 建造中；其他位元未知，原樣保留。野地 gcid 為 `0`，terrain 1。

### /api/v2/map/hexagon_info
- 見 §2 PG.api.hexInfo。敵格例：`{cant_fight_status:null, current_hp:115, max_hp:138, level:2, monster_list:[], owner_nickname:'鄰居A', owner_gc_id:11245721, protection_expire_time:null, in_attack:false, terrain_name:'grass'}`；自己格子有 `self_land:true, heal:60, cant_fight_status:'map.hexinfo_explains.is_selfs_land'`。

### /rooms/get_detailed_answer（答完題遊戲自己呼叫，可能重複多次；我們只監聽）
- `data.question.id`、`data.question.answer`（正解字母）、`render_info.q_info_id`、`render_info.content`（HTML）、`render_info.selections[] {is_answer, content, position}`、`render_info.explanation`（HTML）。**沒有使用者選了哪個**，對錯要靠記錄使用者點了哪個選項（document capture click 監聽 `button.choice-button`，只記錄不改）。
- 開題時題目由 WebSocket 送來，沒有 HTTP。

### GraphQL
- 背包：
  ```graphql
  query BackpackPropsQuery { me { gamecharacter { props { isFavorite isQuickAccessProp id prop { __typename name kind ... on PublicTerrainProp { upgradedTerrain { kind } } id } } id } id } }
  ```
  回傳每種道具一筆（沒有數量）。kind：monster、chest_prop、land_prop（fertilizer1/2/3、shield）、wild_prop（floodwood）、terrain_prop（snow、snowman、penguin_egg、school_bike…）、material。
- 市集（只讀）：
  ```graphql
  query ProductListQuery($courseCode: String!, $first: Int = 60, $propName: String, $orderBy: GameTransactionItemOrderByEnum = created_at_desc, $category: PropCategoryEnum, $kind: PropKindEnum) {
    currentTime
    course(courseCode: $courseCode) { gameTransactionItems(first: $first, propName: $propName, orderBy: $orderBy, category: $category, kind: $kind) {
      edges { node { id prop { __typename name id } propQuantity grossPrice expiredTimestamp unpurchasableReasonCode propUnitPrice serviceTaxForBuyer } cursor }
      pageInfo { endCursor hasNextPage } } id }
    me { id } }
  ```
  variables `{courseCode: 從 location.search 的 course_code, orderBy:'created_at_desc', propName:'snowman', first:60}`。注意這是**賣家開價**，不是成交價；同名不同 prop 要用 `prop.name === propName` 過濾。

### 其他
- `currentGc`：`{ id, key, nickname, hex_occu(總格數), level, course_key, ... }`。
- 體力：`#user_quota` 屬性 `energy="175/300"`。每小時約回 12 點。攻擊／前進開題扣 15，訓練扣 10。
- 你的 gcid（地圖字串）例：`'abc12'`；你的暱稱 `currentGc.nickname`。
- Ollama：`http://localhost:11434`，已允許 pagamo 來源。`/api/tags` 列模型；`/api/show {model}` 回 `capabilities`（含 `'vision'` 表示能看圖）。目前使用者只有文字模型 `hf.co/DreamFast/qwen3-8b-heretic:Q4_K_M`（用 `/no_think`）與 `hf.co/mradermacher/Qwen3.8-9B-Distill-uncensored-heretic-GGUF:Q5_K_M`。看圖模型建議 `gemma3:4b` 或 `qwen2.5vl:3b`，未安裝時要清楚提示安裝指令。

## 5. 選擇器（沿用 v3.5.1）
```
questionModal '.ReactModal__Content--after-open'
questionText  '[class*=QuestionContent-question-content]'
choiceBtn     'button.choice-button'
hexActionBtn  'button.attack-button'        文字「前進」或「訓練」
hexPanel      '[class*=hexagon-info-panel-wrapper]'  innerText 第一行 = 擁有者暱稱或「野地」
adClose       '[class*=exit-btn], .btn_exit, .notification_exit'
energy        '#user_quota'
canvas        '#tiled_container'
captcha       'iframe[src*="recaptcha/api2/bframe"]'
msgBox        '.modal-content'（含「能量不夠」）  msgBtn '.message_btn'（「我瞭解了」）
enterGame     'button[data-da-tracking="ga-ch-home-page-enter-game"]'
resultScreen  '[class*=battle-result], [class*=battle_result], [class*=victory], [class*=defeat]'
backpackBtn   '.btn_backpack'
```

## 6. 測試要求
- 純邏輯（`20-analysis.js`）：Node 單元測試 `test/test_analysis.js`（`node test/test_analysis.js`，用 `assert`，不用額外套件）。
- 其他模組：Playwright（Python，已安裝 `playwright` 與 chromium）用 `ref/mock_page.html` 為基礎擴充的模擬頁，路由攔截 `https://www.pagamo.org/map*` 回傳模擬頁，攔截 `/api/v2/map/hexagon_info`、`/map/hexagons`、`/graphql`、`http://localhost:11434/**`。各子代理把自己的測試放在 `test/test_<模組>.py`，用 `dist/` 組好的檔案或自己把 `src/10-core.js` 等必要檔串起來。
- 模擬頁的 `/map/hexagons` 可以不用真的壓縮格式：測試時把 `window.hexagonDataParser = { exec(data){ for (const [x,y,d] of data) App.mapController.pushHexagon(x,y,d) } }` 放在模擬頁，回傳 `data: [[x,y,[gcid,cell,char,terrain,flags]], ...]`。
- 每個子代理完成後回報：檔案清單、對外介面、測試結果、已知限制。

## 7. 啟動與關閉（SA1）
- `src/90-boot.js` 定義 `PG.boot()`：首頁（`/`）只做「自動進入遊戲」；`/map` 才建立 UI、註冊工作者（各模組自己在載入時呼叫 `PG.sched.register`，boot 只負責 `PG.ui.build()` 與依設定啟動預設開啟的工作者，**答題工作者預設不啟動**，要使用者按「開始」）。
- boot 設定 `window.__pg4 = { PG, shutdown() }`；`shutdown()` 停止所有工作者、撤銷 answer 鎖、移除面板、移除 bus handler、清掉計時器。重新注入新版時 build 外殼會先呼叫舊的 `shutdown()`。
- XHR/fetch hook 只安裝一次（用 `window.__pg4Hooks` 旗標），hook 內呼叫 `window.__pg4OnXhr(url, status, text)` 這種可替換的轉接函式，讓新版注入後由新版處理。
- 每個模組載入時就可以 `PG.sched.register(...)`、`PG.ui.addTab(...)`、`PG.cfg.defaults(...)`（核心必須允許在 boot 之前呼叫這些，先存起來）。
