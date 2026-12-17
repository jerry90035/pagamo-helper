# PaGamO 半自動助手 v4.0 — 維護文件（HANDOFF）

> 版本：**v4.0.3**（2026-12-17）　檔案：`pagamo-helper-v4.0.0.user.js`
> 這一版是**完全重寫**：每個功能是一個獨立的「工作者」，可以同時進行。答題流程、攻擊目標、移動地圖畫面一次只給一個工作者使用。
> v3.x 的題庫、錯題本、題目資料、設定、情報會在第一次啟動時自動搬過來（舊資料不刪）。

---

## 1. 一句話原則

腳本負責找格子、開題目、查題庫或問 AI，然後**在建議的選項上畫框**。**點選項和按送出永遠由你自己來。** 腳本不解驗證碼，也不會購買、出售或使用任何道具，只提供建議和查價。

| 框色 | 意思 |
|---|---|
| 綠 | 題庫答案（之前看過正解） |
| 黃 | 舊題庫答案（v1 比對方式，可能不準，請確認） |
| 藍 | 文字 AI 建議 |
| 紫 | 看圖 AI 建議 |

---

## 2. 安裝與使用

1. 安裝前，先在 ScriptCat 或 Tampermonkey 停用或刪除 v3.x。
2. 安裝 `pagamo-helper-v4.0.0.user.js`。也可以直接把全文貼到 PaGamO 頁面的 Console。
3. 進入地圖後，面板會出現。背景工作者會自動開始（地圖掃描、情報、防守、孤島、建議、體力、戰報）。
4. 在「主控」頁選模式（擴張野地／攻擊目標），再按「**開始答題**」。
5. 題目出現時，面板會縮成頂端一條小字。照著框色自己點選項、按送出。

面板分頁：主控、答題、體力、情報、防守、建議、戰報、複習、市集、看圖、工作者、紀錄。

---

## 3. 架構

### 3.1 檔案（`src/`，由 `build.py` 依檔名順序串成一個 userscript）
| 檔案 | 內容 |
|---|---|
| `00-header.js` | userscript 標頭 |
| `10-core.js` | `PG.util` `PG.store` `PG.bus` `PG.cfg` `PG.log` `PG.lock` `PG.limiter` `PG.sched` |
| `12-api.js` | `PG.api`：`hexInfo`、`mapRect`、`graphql`、`me`、XHR/fetch 監聽 |
| `14-map.js` | `PG.map` 地圖模型、背景掃描工作者 `mapScan`、被動收集 |
| `16-ui.js` | `PG.ui` 面板、分頁、狀態列、精簡模式、工作者分頁 |
| `20-analysis.js` | `PG.analysis` 純函式（可在 Node 測試） |
| `30-answer.js` | `PG.answer` 答題工作者、題庫、錯題本、對錯判斷、拿下判斷 |
| `32-ollama.js` | `PG.ollama` 文字 AI |
| `34-vision.js` | `PG.vision` 看圖 AI |
| `40-intel.js` | `PG.intel` 鄰居情報、活躍、作息 |
| `42-defense.js` | `PG.defense` 前線威脅、訓練優先 |
| `44-islands.js` | `PG.islands` 敵方孤島 |
| `46-advisor.js` | `PG.advisor` 道具建議、雪人布局 |
| `50-energy.js` | `PG.energy` 體力守候、標題閃爍、被攻擊警報 |
| `52-report.js` | `PG.report` 每日戰報 |
| `54-review.js` | `PG.review` 錯題複習 |
| `56-market.js` | `PG.market` 市集查價 |
| `90-boot.js` | `PG.boot`／`PG.shutdown` |

完整介面規格見 `SPEC.md`（開發時給子代理的合約）。

### 3.2 並行模型
- **工作者**（`PG.sched.register`）：每個都有自己的非同步迴圈。一個出錯只會讓它自己退避重試（2、4、8… 秒，最多 5 分鐘），不影響其他工作者。
- **答題鎖** `PG.lock('answer')`：開題、移動地圖畫面、點地圖、題目視窗、攻擊目標都只能由持有者操作。目前只有答題工作者會拿它。其他工作者一律用**不動畫面**的 API。
- **共用限速器** `PG.limiter`：所有對遊戲伺服器的請求都要排隊。
  | 種類 | 同時 | 最小間隔 |
  |---|---|---|
  | hexInfo（格子資訊） | 1 | 500 ms |
  | map（地圖區塊） | 1 | 1.5 s |
  | graphql（背包、市集） | 1 | 2 s |
  | ollama（文字＋看圖共用） | 1 | — |
  - 任一請求遇到 429／503／`Retry later`，三種遊戲請求一起暫停 60→120→240 秒。連續 4 次就停止所有工作者。遊戲自己的請求被限速也算。
- **事件匯流排** `PG.bus`：`map:updated` → 情報、防守、孤島 → 建議；`answer:*`、`tile:*` → 戰報、情報成本；`territory:lost` → 重新掃描。

### 3.3 工作者一覽
| 名稱 | 間隔 | 做什麼 |
|---|---|---|
| `answer` | 長駐（預設關） | 開題 → 題庫／AI／看圖 → 畫框 → 等你作答 → 收尾 → 判斷拿下 |
| `mapScan` | 3 分 | 背景讀地圖（不動畫面） |
| `intel` | 地圖更新時、保底 10 分 | 鄰居排名、活躍、不要惹、作息 |
| `defense` | 地圖／情報更新時 | 前線威脅排序、下一個訓練格 |
| `islands` | 地圖更新時 | 被你包圍 ≥5 格的敵格 |
| `advisor` | 情報／防守更新時、保底 30 分 | 道具與雪人建議（背包 6 小時讀一次） |
| `energy` | 長駐 | 體力守候、標題閃爍、領地變少警報 |
| `report` | 5 分 | 每日戰報 |
| `market` | 6 小時（預設關） | 市集查價 |

在「工作者」分頁可以個別開關、立即執行，也看得到錯誤訊息。

---

## 4. 遊戲 API（2026-12-16 實測）

- **`POST /map/hexagons`**：表單 `col_array[i][x|y1|y2]`。回應有壓縮，**用遊戲自己的 `hexagonDataParser` 解碼**：暫時把 `App.mapController.pushHexagon` 換成收集函式，同步執行完後馬上換回來。每格是 `[gcid, cell, char, terrain, flags]`，flags 的位元：2 怪獸、4 自己、32 建造中。實測 400／400 格和遊戲一致。
- **被動收集**：`pushHexagon` 外面包一層轉接（只裝一次，透過 `window.__pg4OnHex`）。遊戲自己載入的格子會順便記下來，不多發任何請求。
- **`POST /api/v2/map/hexagon_info`**：單格的血量、等級、怪獸、保護罩、擁有者、能不能攻擊或訓練。
- **`POST /rooms/get_detailed_answer`**：遊戲答完題自己會呼叫，腳本只監聽。裡面有正解、解說、`question.id`、`q_info_id`，**沒有你選了哪個**，所以用 click 監聽記錄你點的選項（只記錄、不改）。
- **GraphQL**：`BackpackPropsQuery`（背包，沒有數量）、`ProductListQuery`（市集掛單，**是開價不是成交價**）。程式只允許這兩個查詢。
- 開題的題目內容走 WebSocket，所以開題時拿不到編號。

---

## 5. 實機發現與修正（v4.0 開發期間）

| 問題 | 原因 | 修正 |
|---|---|---|
| 背景掃描只看到 177／568 格 | 領地不是連成一塊，掃描從家裡往外擴、只跨 4 格空隙 | 起點範圍納入記住的自己格子（v4 與 v3 的紀錄）；空隙改成可跨 12 格；每次最多 30 區，太大時下次接著掃；加上被動收集 → **568／568** |
| 某位鄰居被誤標 ⛔不要惹、↑擴張 11 格 | 第一次掃描不完整，下一次多看到幾格就被當成擴張 | 只有掃到 ≥95% 自己格子的「完整掃描」才寫入活躍紀錄、才比對誰搶了你的地；並重設一次舊紀錄（`intel.histV = 2`） |

---

## 6. 設定（`PG.cfg`，存在 localStorage `pgHelperCfg_v4`）

常用的項目（面板上大多有開關）：

| key | 預設 | 說明 |
|---|---|---|
| `answer.openMode` | `expand` | expand／attack |
| `answer.compact`／`answer.allowSpike`／`answer.minSelfNeighbors` | true／true／2 | 緊密擴張 |
| `answer.aiMode`／`answer.attackAiMode` | brief／brief | AI 模式，攻擊題可另外設 think |
| `answer.minEnergy` | 15 | 低於就停 |
| `answer.captureCheckMs` | 5000 | 確認拿下最多等多久 |
| `ollama.model` | `hf.co/DreamFast/qwen3-8b-heretic:Q4_K_M` | 文字模型 |
| `vision.model` | `gemma3:4b` | 看圖模型（需 `ollama pull gemma3:4b`） |
| `map.scanIntervalMs`／`map.maxRects`／`map.margin` | 3 分／30／12 | 背景掃描 |
| `intel.avoidDangerous`／`intel.dangerRatio`／`intel.activeGrowTiles` | true／0.3／2 | 不要惹判斷 |
| `defense.maxQueries` | 6 | 每次查幾格前線血量 |
| `advisor.seaTerrains` | `[]` | 海的地形編號（還沒確認，所以漂流木建議先關閉） |
| `energy.guard`／`energy.threshold` | false／285 | 體力守候 |
| `sched.<工作者>.enabled` | — | 工作者開關 |

Console 範例：`__pg4.PG.cfg.set('answer.attackAiMode', 'think')`。

**localStorage 資料**（前綴 `pg4.`）：`answer.bank`、`answer.bankLegacy`、`answer.meta`、`answer.wrongBook`、`answer.targetCost`、`intel.hist`、`intel.cost`、`intel.ownTiles`、`advisor.backpack`、`report.days`、`review.mastery`、`market.cache`、`ui.pos`。

---

## 7. 測試

```
node test/test_analysis.js              # 純函式 9 組
python3 test/test_core.py               # 核心 15 項
python3 test/test_answer.py --real      # 答題 47 項
python3 test/test_sa3.py real           # 情報／防守／孤島／建議 26 項
python3 test/test_sa4.py real           # 看圖／體力／戰報／複習／市集 65 項
python3 test/test_integration.py        # 全部同時跑 24 項
```

整合測試會在模擬頁上同時跑答題和全部背景工作者，再模擬使用者答 3 題，確認以下幾點：
- 對錯統計正確
- 腳本對選項、送出的事件為 0
- 地圖畫面只在持有答題鎖時移動
- 所有工作者加起來仍守住請求間隔
- 429 時全域暫停
- 沒有 mutation
- 停止後鎖會釋放
- 重新注入後只有一個面板
- 被動收集、遠方領地掃描都有作用

`build.py` 會擋下 `src/` 裡不該出現的字眼。

**實機驗證（2026-12-16 08:40–08:55）**：
- 載入後搬移 110 筆舊資料
- 地圖 568／568 格，9 次請求，沒被限速
- 6 位鄰居已排名，孤島 1 格
- 防守與道具建議正確，只建議背包已有的
- 答題工作者選到緊密野地格，開題後畫出 AI 建議

---

## 8. 已知限制

- 「活躍」「不要惹」「安靜時段」需要累積幾次**完整掃描**才有意義（安靜時段至少 5 筆活動）。
- 鄰居格數只算地圖範圍內看得到的格子。
- 背包查詢沒有數量，「背包已有」是用名稱判斷的。
- 市集價格是賣家開價，目前只顯示英文道具代碼。
- 看圖：需要另外下載看圖模型。遊戲網域的圖片用 canvas 讀取，跨網域被擋的圖片會跳過。
- 每格成本：答題模組用實際體力差計算，情報模組用固定 15 體力估計。兩份資料並存。
- 背景分頁的計時器會變慢，遊戲分頁最好放在前景。

---

## 9. 版本紀錄
- **v4.0.3**（2026-12-17）：本地 AI 與公告視窗。
  - 預設文字模型改成 `q35-9b:latest`（94 題實測：q35-9b 86%、每題 3.5 秒；q38-distill-q4 88%、每題 6.6 秒）。
  - 簡短／只給答案模式改用 Ollama 的 `think:false` 關思考（q35-9b 不理會 /no_think）；模型不支援這個參數時自動改回 /no_think。思考模式不送這個參數，q35-9b 約 1～2 分鐘一題。
  - 「答題」分頁新增文字 AI 模型選單（列出 Ollama 已安裝的模型）。設定的模型不存在時，暫時改用第一個已安裝的文字模型並警告。
  - 連線失敗分成兩種訊息：Ollama 沒開；Ollama 擋掉 PaGamO 網頁（附 `launchctl setenv OLLAMA_ORIGINS …` 指令，Mac 重開機後要重設）。
  - 新工作者 `adClose`（每 4 秒）：沒在答題、沒有題目時，關掉 `[class*=ad-show]` 公告視窗的 ✕，不按報名或領取。
  - 沒有改用 GM_xmlhttpRequest：要加 @grant 會讓腳本跑在 ScriptCat 沙盒裡，讀不到遊戲的 App、hexagonDataParser 等物件。
- **v4.0.2**（2026-12-16）：怪獸守護。每隻怪獸要攻擊方先答對一題才能消滅，之後才扣土地血量。
  - 新設定 `answer.monsterMode`：預設 `skip`，有怪獸的格子（地圖旗標 2，或 hexagon_info 的 monster_list）在攻擊和擴張時都跳過，只有沒別格可打時才打，並記錄「要先多答對 N 題」。設成 `penalty` 就是舊行為（只降低優先）。
  - 認得「土地有怪獸守護，請先嚇跑怪獸」提示：關掉提示、這格 10 分鐘內不再選、換一格，不算「沒有開到題目」。
  - 測試：test_answer.py 新增 t_monster（5 項）。
- **v4.0.1**（2026-12-16）：加入 ScriptCat 自動更新網址。

- **v4.0.0**（2026-12-16）：完全重寫，改成工作者＋答題鎖＋共用限速器架構。新增：
  - 背景讀地圖（不動畫面）與被動收集
  - 訓練優先補前線、清理敵方孤島
  - 道具與雪人建議（只建議）
  - 看圖 AI、每日戰報、錯題複習
  - 對手作息、市集查價（只查）
  - 舊資料自動搬移
- v3.5.1：體力守候面板、標題閃爍
- v3.5.0：對手情報、拿下判斷修正
- v3.4.x：緊密擴張、對錯判斷、錯題本
- v3.3.x：半自動重建、限速退避
