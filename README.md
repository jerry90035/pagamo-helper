# PaGamO 半自動助手 v4

給 ScriptCat／Tampermonkey 用的使用者腳本。腳本負責找格子、開題目、查題庫或問本地 AI，然後在建議的選項上畫框；**點選項和按送出永遠由使用者自己操作**。

## 安裝（會自動更新）

1. 在 Chrome 裝好 ScriptCat。
2. 打開這個網址，ScriptCat 會跳出安裝畫面，按「安裝」：
   https://raw.githubusercontent.com/jerry90035/pagamo-helper/main/pagamo-helper.user.js
3. 之後只要這裡的 `pagamo-helper.user.js` 版本號變大，ScriptCat 會自己更新。

安裝前請先停用舊版（v3.x），舊資料會在第一次啟動時自動搬過來。

## 開發

- 原始碼在 `src/`，用 `python3 build.py` 組成根目錄的 `pagamo-helper.user.js`。
- 改版時記得同時改 `src/00-header.js` 的 `@version` 和 `src/10-core.js` 的 `PG.version`。
- 架構、遊戲 API、設定與測試方式見 `HANDOFF.md`；模組介面見 `SPEC.md`。
