// ============ PG.answer：答題工作者（題庫、錯題本、對錯判斷、開題、拿下判斷） ============
// 分工：腳本找格子、開題目、在建議選項畫外框；使用者自己點選項、按「送出」。
// 這個檔案對選項只會設定 outline／title／data-*，對選項與送出按鈕不送任何事件。
PG.cfg.defaults({
  'answer.openMode': 'expand',      // 'expand' 擴張野地｜'attack' 攻擊目標
  'answer.aiMode': 'brief',         // 一般題目的文字 AI 模式：brief／think／direct
  'answer.attackAiMode': 'brief',   // 攻擊題的文字 AI 模式（面板「攻擊題思考模式」= think）
  'answer.compact': true,           // 緊密擴張
  'answer.allowSpike': true,        // 找不到好格子時允許打尖角
  'answer.minSelfNeighbors': 2,
  'answer.minEnergy': 15,
  'answer.beep': true,
  'answer.waitMinMs': 500,
  'answer.waitMaxMs': 1000,
  'answer.captureCheckMs': 5000,
  'answer.maxHexQueries': 5,
  'answer.maxTargetSwitches': 3,
  'answer.sameHexMaxFails': 3,
  'answer.skipHexMs': 600000,
  'answer.maxFails': 3,
  'answer.pickMaxAgeMs': 600000,
  'answer.monsterMode': 'skip',     // 有怪獸守護的格子：'skip' 跳過（沒別格才打）｜'penalty' 只降低優先
});

PG.answer = (() => {
  const SEL = {
    questionModal: '.ReactModal__Content--after-open',
    questionText: '[class*=QuestionContent-question-content]',
    choiceBtn: 'button.choice-button',
    hexActionBtn: 'button.attack-button',
    hexPanel: '[class*=hexagon-info-panel-wrapper]',
    adClose: '[class*=exit-btn], .btn_exit, .notification_exit',
    adPopupClose: '[class*=ad-show] [class*=exit-btn]',
    energy: '#user_quota',
    canvas: '#tiled_container',
    captcha: 'iframe[src*="recaptcha/api2/bframe"]',
    msgBox: '.modal-content',
    msgBtn: '.message_btn',
    monsterMsg: '.modal-content, [class*=toast], [class*=Toast], [class*=notification], [class*=message], [class*=alert]',
    resultScreen: '[class*=battle-result], [class*=battle_result], [class*=victory], [class*=defeat]',
  };
  const COLOR = { bank: '#2e7d32', legacy: '#f9a825', ai: '#1565c0' };
  const U = PG.util;
  const $ = (s, r) => U.$(s, r);
  const $$ = (s, r) => U.$$(s, r);
  const cfg = (k, d) => { const v = PG.cfg.get(k); return v === undefined || v === null ? d : v; };
  const num = (k, d) => { const v = Number(PG.cfg.get(k)); return Number.isFinite(v) ? v : d; };
  const letter = i => String.fromCharCode(65 + i);
  const keyOf = (x, y) => x + ',' + y;
  function err(code, message) { const e = new Error(message); e.code = code; return e; }

  const newCost = () => ({ energy: 0, q: 0, tiles: 0 });
  const S = {
    mode: 'expand', target: { gcid: null, name: null, sample: null, hex: null, spike: false, nb: null, manual: false, island: false },
    tried: new Set(), badHex: new Map(), hexFails: new Map(), countedQids: new Map(),
    pick: null, current: null, opened: null, detailSeq: 0, loopActive: false, tok: null, stopReq: null,
    neighbors: [], widgets: [], unsubs: [], loaded: false,
    stats: { answered: 0, correct: 0, wrong: 0, unknown: 0, fromBank: 0, asked: 0, vision: 0, spikes: 0, opened: 0,
      cost: { attack: newCost(), wild: newCost(), train: newCost() } },
  };

  // ============ 題庫 ============
  const SEED_BANK = {"附圖中量角器量出來的角各是幾度？##100度|130度|30度|70度##image1.jpeg": "70度", "一根竹竿長501公尺垂直插入水裡露出水面的部分是19公尺在水面下的部分是幾公尺？##311公尺|482公尺|52公尺|691公尺##": "3.11公尺", "于立的一步長約是68公分志興的一步長約是72公分兩人同時同地往同方向各走25步後相距多少公分？##100公分|3500公分|350公分|80公分##": "100 公分", "計算後的答案如果是假分數要換成帶分數或是整數278+5＝？##1078|218|7716|778##": "778", "「爸爸比媽媽大6歲媽媽今年42歲育晨12歲此時爸爸的歲數是育晨的幾倍？」下列哪一個算式正確？##(42＋6)÷12|(42－12)÷6|42＋6÷12|42－12÷6##": "(42＋6)÷12", "兩個形狀和大小完全相同且可以完全疊合的圖形叫作什麼圖形？##全等圖形|對應圖形|正圖形|疊合圖形##": "全等圖形", "比大小在□中填入><或＝五點零九□509##<|>|＝##": "＝", "地圖上甲地、乙地和丙地在同一直線上從甲地去丙地的路上會經過乙地甲地和乙地距離17公里乙地和丙地距離23公里丙地到甲地的距離是幾公里？##17公里|23公里|40公里|6公里##": "40公里", "200個萬合起來和下列的哪一個數一樣多？##2000個千|20個百萬|2個十萬|2個千萬##": "2000個千", "一年一度的電腦資訊展特賣會又來了筆記型電腦只要11500元蔡董帶了2000000元可以買幾臺筆記型電腦？剩下多少元？##173臺10050元|173臺10500元|174臺10050元|174臺10500元##": "173臺，10500元", "把帶分數換成假分數347##207|257|337|547##": "257", "∠1和∠2都是銳角這兩個角合起來不可能是什麼角？##平角|直角|鈍角|銳角##": "平角", "圖中的兩個三角形是全等三角形請問∠B的對應角是哪一個？##∠A|∠B|∠E|∠F##7b165c74f064cf116afb51f4eb7670e4.png": "∠F", "做一朵裝飾花需要38公分的緞帶有一捲長7公尺的緞帶最多可以做幾朵裝飾花？##17朵|18朵|19朵|20朵##": "18 朵", "12478公尺=□公里□公尺□中應填入多少？##1247公里8公尺|124公里78公尺|12公里478公尺|1公里2478公尺##": "12 公里 478 公尺", "有一條鐵絲長563公分每15公分剪成一段最多可以剪成幾段？還剩下幾公分？##36段剩下13公分|36段剩下23公分|37段剩下18公分|37段剩下8公分##": "37 段，剩下 8 公分", "兩個三角形的形狀和大小完全相同且可以完全疊合在一起這兩個三角形叫作什麼？##全等三角形|正三角形|等腰三角形|等腰直角三角形##": "全等三角形", "把8個披薩平分給5人每人可分到幾個披薩？##115個|125個|135個|58個##": "135個", "有一個角是135°請問這個角又稱作什麼？##圓心角|平角|鈍角|銳角##": "鈍角", "甲班有35人乙班有30人若每5人發1瓶飲料兩個班共需發幾瓶？##11|12|13|14##": "13", "小品上午喝了145杯牛奶下午又喝了152杯牛奶她共喝了幾杯牛奶？##295|296|297|298##": "2.97", "對於正三角形的敘述下列何者錯誤？##三個角一樣大|三個角都是銳角|三個邊一樣長|其中一個角一定是鈍角##": "其中一個角一定是鈍角", "有一個直角（90°）內部被兩條線分割成三個相鄰的角分別是∠A、∠B和∠C已知∠A和∠B合起來是64°的角∠B和∠C合起來是55°的角請問位於中間的∠B各是幾度？##26°|29°|35°|61°##0e6b7a20b8c82864dad58d94107c0d8d.png": "29°", "1包糖果有100顆小弘拿了135包小全拿了162包他們兩人共拿了幾包糖果？##296|297|298|299##": "2.97", "量角器內圈刻度20的線到內圈刻度170的線所形成的角是幾度？##150度|170度|190度|20度##": "150度", "音樂會共有1300張票第一週賣出416張第二週賣出572張已經賣出的票比還沒有賣出的票多了幾張？##260張|312張|676張|728張##": "676 張", "下面哪個分數和54相等？##114|115|17|45##": "114", "4盒相同的巧克力一共有160顆哥哥買了同樣的巧克力3盒共有幾顆？##120顆|13顆|1920顆|213顆##": "120 顆", "想想看「550÷5＝110」和「110÷22＝5」可以合併成下面哪一個式子？##(550÷110)÷22＝5|(550÷5)÷22＝5|550÷(110÷22)＝5|550÷(110÷5)＝110##": "(550÷5)÷22＝5", "3140000－2860000＝？##208000|2080000|280000|2800000##": "280000", "100×40的積共有幾個0？##1個|2個|3個|4個##": "3 個", "貞子家距離球場1公里50公尺等於多少公尺？##10500公尺|1050公尺|1500公尺|150公尺##": "1050公尺", "強棒公司到奇偉工廠的距離是9公里484公尺強棒公司到奇偉工廠的距離是誠信公司到奇偉工廠距離的4倍多700公尺誠信公司到奇偉工廠的距離是幾公里幾公尺？##2公里196公尺|2公里546公尺|38公里636公尺|8公里784公尺##": "2公里196公尺", "一包糖25元麵粉6包132元一包糖比一包麵粉貴多少元？##107元|18元|19元|3元##": "3元", "動物園內遊園路線分為三條甲:12公里乙:15公里丙:17公里這三條路線一共長多少公里？##33公里|34公里|43公里|44公里##": "44 公里", "下圖表示的是偶數還是奇數？##以上皆是|以上皆非|偶數|奇數##image1.png": "奇數", "250-(75+45)＝？##120|130|220|370##": "130", "兒童戲劇廳內有3724個座位《美女與野獸》在此舉辦了8場歌舞劇場場坐滿一共有多少位觀眾來觀看？##29762|29772|29782|29792##": "29792", "1條珍珠項鍊賣1500元媽媽帶了65000元共可買幾條珍珠項鍊？還剩下幾元？##42條剩下1200元|42條剩下1400元|43條剩下300元|43條剩下500元##": "43條，剩下500元", "調配一桶水果茶需要用125杯番茄汁調味媽媽想調配4桶水果茶一共需要幾杯番茄汁？##185杯|4820杯|485杯|535杯##": "535杯", "工程隊一天可以修築長3公里455公尺道路連續工作5天一共修築了多少公里多少公尺？##15公里275公尺|17公里275公尺|691公尺|6公里91公尺##": "17公里275公尺", "圖中的量角器量出來的角是幾度？##140°|160°|40°|60°##44c03d2674fc6a45dc8a8d483d4a33b5.png": "140°", "2是幾個001合起來的？##02|2|20|200##": "200"};
  const legacyGet = k => {
    try { let v = PG.store.legacy(k); if (typeof v === 'string') v = JSON.parse(v); return v == null ? null : v; } catch (e) { return null; }
  };
  // 第一次啟動時把舊版資料搬到新 key（舊 key 保留不刪）
  function migrate() {
    if (PG.store.get('answer.migrated', 0)) return;
    let n = 0;
    const merge = (newKey, oldKey) => {
      const old = legacyGet(oldKey); if (!old || typeof old !== 'object' || Array.isArray(old)) return;
      PG.store.set(newKey, Object.assign({}, old, PG.store.get(newKey, {}))); n += Object.keys(old).length;
    };
    merge('answer.bank', 'pgHelperBank_v2');
    merge('answer.bankLegacy', 'pgHelperBank_v1');
    merge('answer.meta', 'pgHelperBankMeta_v1');
    merge('answer.targetCost', 'pgHelperTargetCost_v1');
    const wb = legacyGet('pgHelperWrongBook_v1');
    if (Array.isArray(wb) && wb.length) { PG.store.set('answer.wrongBook', wb.concat(PG.store.get('answer.wrongBook', [])).slice(-1000)); n += wb.length; }
    const o = legacyGet('pgHelperOpts34');
    if (o && typeof o === 'object') {
      if (typeof o.compact === 'boolean') PG.cfg.set('answer.compact', o.compact);
      if (o.attackAiMode === 'think' || o.attackAiMode === 'brief') PG.cfg.set('answer.attackAiMode', o.attackAiMode);
    }
    PG.store.set('answer.migrated', 1);
    if (n) PG.log.info('答題：已搬移舊版題庫／錯題本／題目資料，共 ' + n + ' 筆');
  }

  const Bank = {
    data: {}, legacy: {},
    key(qText, opts, imgs) { return U.norm(qText) + '##' + opts.map(U.norm).sort().join('|') + '##' + (imgs || ''); },
    legacyKey(qText, opts, imgs) { return U.normV1(qText) + '##' + opts.map(U.normV1).sort().join('|') + '##' + (imgs || ''); },
    // 先查新題庫；查不到再查舊題庫（舊題庫可能把 1.45 和 145 當成同一題）
    lookup(q) {
      const v = this.data[this.key(q.qText, q.opts, q.imgs)];
      if (v) return { answer: v, legacy: false };
      const o = this.legacy[this.legacyKey(q.qText, q.opts, q.imgs)];
      return o ? { answer: o, legacy: true } : null;
    },
    set(k, ans) { this.data[k] = ans; PG.store.set('answer.bank', this.data); },
    size() { return Object.keys(this.data).length; },
    legacySize() { return Object.keys(this.legacy).length; },
    exportFile() {
      download('pagamo-bank-' + U.today() + '.json', JSON.stringify(Object.assign({ __format: 'v2' }, this.data), null, 1), 'application/json');
      PG.log.info('已匯出題庫，共 ' + this.size() + ' 題');
    },
    importText(text) {
      const j = JSON.parse(text);
      if (!j || typeof j !== 'object') throw new Error('格式不對');
      if (j.__format === 'v2') { delete j.__format; Object.assign(this.data, j); PG.store.set('answer.bank', this.data); }
      else { Object.assign(this.legacy, j); PG.store.set('answer.bankLegacy', Object.assign(PG.store.get('answer.bankLegacy', {}), j)); }
      PG.log.info('匯入題庫完成：新題庫 ' + this.size() + ' 題、舊題庫 ' + this.legacySize() + ' 題');
      refresh();
    },
  };

  // 題目附加資料：鍵值和題庫相同；qids／infoIds 看過的編號、expl 解說、ok／ng 答對答錯次數
  const Meta = {
    data: {},
    note(k, { qid, infoId, expl, correct }) {
      const m = this.data[k] = this.data[k] || { qids: [], infoIds: [], expl: '', ok: 0, ng: 0 };
      if (qid != null && !m.qids.includes(qid)) { m.qids.push(qid); if (m.qids.length > 20) m.qids.shift(); }
      if (infoId != null && !m.infoIds.includes(infoId)) m.infoIds.push(infoId);
      if (expl) m.expl = expl;
      if (correct === true) m.ok++; else if (correct === false) m.ng++;
      PG.store.set('answer.meta', this.data); return m;
    },
    // 同一題出現兩次以上時，哪種編號保持不變
    idStability() {
      let rep = 0, qidSame = 0, infoSame = 0;
      for (const m of Object.values(this.data)) { if (m.ok + m.ng < 2) continue; rep++; if (m.qids.length === 1) qidSame++; if (m.infoIds.length === 1) infoSame++; }
      return { rep, qidSame, infoSame };
    },
  };

  const WrongBook = {
    list: [],
    add(item) {
      this.list.push(item);
      if (this.list.length > 1000) this.list.splice(0, this.list.length - 1000);
      PG.store.set('answer.wrongBook', this.list);
    },
    text() {
      const lines = ['PaGamO 錯題本（' + new Date().toLocaleString('zh-TW') + '，共 ' + this.list.length + ' 題）', ''];
      this.list.forEach((w, i) => {
        const opts = w.opts || [];
        const idx = t => opts.findIndex(o => U.norm(o) === U.norm(t));
        const tag = t => { const j = idx(t); return (j >= 0 ? letter(j) + '. ' : '') + t; };
        lines.push((i + 1) + '. ' + String(w.qText || '').replace(/\s+/g, ' ').trim());
        opts.forEach((o, j) => lines.push('   ' + letter(j) + '. ' + o));
        lines.push('   你選：' + (w.picked ? tag(w.picked) : '（沒有記錄）') + '　正解：' + (w.right || []).map(tag).join(' / '));
        if (w.expl) lines.push('   解說：' + String(w.expl).replace(/\s+/g, ' ').trim());
        lines.push('   時間：' + (w.time || '') + (w.infoId != null ? '　題目編號：' + w.infoId : ''), '');
      });
      return lines.join('\n');
    },
    exportFile() {
      if (!this.list.length) { PG.log.status('錯題本目前是空的'); return false; }
      download('pagamo-wrong-' + U.today() + '.txt', this.text(), 'text/plain;charset=utf-8');
      PG.log.info('已匯出錯題本，共 ' + this.list.length + ' 題'); return true;
    },
  };

  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  function load() {
    if (S.loaded) return; S.loaded = true;
    try { migrate(); } catch (e) { PG.log.warn('答題：搬移舊資料失敗：' + e.message); }
    Bank.data = PG.store.get('answer.bank', {}) || {};
    Bank.legacy = Object.assign({}, SEED_BANK, PG.store.get('answer.bankLegacy', {}) || {});
    Meta.data = PG.store.get('answer.meta', {}) || {};
    WrongBook.list = PG.store.get('answer.wrongBook', []) || [];
    S.mode = cfg('answer.openMode', 'expand') === 'attack' ? 'attack' : 'expand';
  }

  // ============ 對錯判斷：記下使用者點的選項（只記錄），收到詳解時比對 ============
  function onPick(ev) {
    try {
      const b = ev.target && ev.target.closest && ev.target.closest(SEL.choiceBtn); if (!b) return;
      const m = b.closest(SEL.questionModal), qEl = m && $(SEL.questionText, m);
      const btns = m ? $$(SEL.choiceBtn, m) : [];
      S.pick = { qText: qEl ? qEl.innerText.trim() : '', opt: b.innerText.trim().replace(/^[A-H]\s*/, '').trim(), idx: btns.indexOf(b), at: Date.now() };
    } catch (e) { /* 只是記錄，失敗就算了 */ }
  }
  document.addEventListener('click', onPick, true);

  const asBool = v => v === true || v === 1 || v === 'true' ? true : (v === false || v === 0 || v === 'false' ? false : null);
  function detailCorrect(json, ri, right, selected) {
    const d = (json && json.data) || {};
    for (const v of [d.is_correct, d.correct, d.answer_correct, d.result && d.result.is_correct, ri.is_correct, ri.correct]) {
      const b = asBool(v); if (b !== null) return b;
    }
    if (selected.length) return selected.length === right.length && selected.every(x => right.map(U.norm).includes(U.norm(x)));
    return null;
  }
  function onDetail(payload) {
    try {
      load();
      const json = payload && payload.json && !payload.data ? payload.json : payload;
      const q = json && json.data && json.data.question; if (!q || !q.render_info) return;
      const ri = q.render_info, sels = ri.selections || [];
      const qText = U.htmlToText(ri.content);
      const opts = sels.map(s => U.htmlToText(s.content).trim());
      const imgs = U.htmlImgKeys(ri.content);
      const right = sels.filter(s => s.is_answer).map(s => U.htmlToText(s.content).trim());
      const selected = sels.filter(s => s.is_selected || s.selected || s.user_selected || s.checked).map(s => U.htmlToText(s.content).trim());
      const key = Bank.key(qText, opts, imgs);
      if (right.length) Bank.set(key, right.join(' || '));
      let picked = null;
      const p = S.pick;
      if (p && Date.now() - p.at < num('answer.pickMaxAgeMs', 600000) &&
        (!p.qText || U.norm(p.qText) === U.norm(qText) || U.norm(qText).includes(U.norm(p.qText).slice(0, 12)))) picked = p.opt;
      let correct = detailCorrect(json, ri, right, selected);
      if (correct === null && picked !== null) correct = right.map(U.norm).includes(U.norm(picked));
      const qid = q.id != null ? q.id : null, infoId = ri.q_info_id != null ? ri.q_info_id : null;
      const now = Date.now();
      for (const [k, t] of S.countedQids) if (now - t > 120000) S.countedQids.delete(k);
      const dup = qid != null && S.countedQids.has(qid); // 同一次作答遊戲可能回傳好幾次
      if (!dup) {
        if (qid != null) S.countedQids.set(qid, now);
        const expl = U.htmlToText(ri.explanation || '').trim();
        Meta.note(key, { qid, infoId, expl, correct });
        S.pick = null;
        const st = S.stats; st.answered++;
        if (correct === true) st.correct++; else if (correct === false) st.wrong++; else st.unknown++;
        if (correct === false) WrongBook.add({ qText, opts, picked, right, expl, infoId, qid, time: new Date().toLocaleString('zh-TW'), kind: S.opened ? S.opened.kind : null });
        PG.log.info((correct === true ? '答對' : correct === false ? '答錯' : '已作答') + '，正解：' + right.join(' / ') +
          (correct === false && picked ? '（你選 ' + picked + '）' : '') + '｜題庫 ' + Bank.size() + ' 題');
        PG.bus.emit('answer:result', { correct, qid, infoId, kind: S.opened ? S.opened.kind : null, at: now, qText, right, picked });
        refresh();
      }
      S.detailSeq++;
    } catch (e) { PG.log.warn('答題：解析詳解失敗：' + e.message); }
  }

  // ============ 讀題目、標建議答案 ============
  function readQuestion() {
    const m = $$(SEL.questionModal).find(U.visible); if (!m) return null;
    const qEl = $(SEL.questionText, m); const btns = $$(SEL.choiceBtn, m);
    if (!qEl || !btns.length) return null;
    const opts = btns.map(b => b.innerText.trim().replace(/^[A-H]\s*/, '').trim());
    return { modal: m, qEl, qText: qEl.innerText.trim(), btns, opts, imgs: U.imgKeys(qEl), hasImg: $$('img', qEl).length > 0 };
  }
  function sameQuestion(q) {
    const now = readQuestion();
    return !!now && now.modal === q.modal && now.qText === q.qText && now.opts.join('|') === q.opts.join('|');
  }
  // 只改外框與 title／data-*，不改按鈕內容、不送事件
  function mark(btn, label, color) {
    btn.style.outline = '4px solid ' + color; btn.style.outlineOffset = '2px';
    btn.dataset.pgHelperLabel = label; btn.title = label;
  }
  const status = s => { try { PG.log.status(s); } catch (e) { /* 面板未建立 */ } };
  const beep = () => { if (cfg('answer.beep', true)) try { U.beep(); } catch (e) { /* 沒有音效 */ } };

  async function suggest(q, alive) {
    const hit = Bank.lookup(q);
    if (hit) {
      const n = hit.legacy ? U.normV1 : U.norm, answers = hit.answer.split(' || ').map(n);
      let marked = 0;
      q.btns.forEach((b, i) => { if (answers.includes(n(q.opts[i]))) { mark(b, hit.legacy ? '舊題庫答案' : '題庫答案', hit.legacy ? COLOR.legacy : COLOR.bank); marked++; } });
      if (marked) {
        S.stats.fromBank++;
        status(hit.legacy ? '舊題庫答案（黃框，可能不準，請確認）' : '題庫答案（綠框），請點選後送出'); beep(); refresh(); return;
      }
    }
    if (q.hasImg) {
      let can = false;
      try { can = !!(PG.vision && typeof PG.vision.available === 'function' && await PG.vision.available()); } catch (e) { can = false; }
      if (!can) { let hint = ''; try { hint = PG.vision && typeof PG.vision.status === 'function' ? PG.vision.status() : ''; } catch (e) {} status('圖片題，請自己作答' + (hint ? '（' + hint + '）' : '')); beep(); return; }
      S.stats.vision++;
      try {
        const r = await raceAlive(PG.vision.suggest(q), alive);
        if (r && r.letter && sameQuestion(q)) status('看圖 AI 建議 ' + r.letter + (r.reason ? '｜' + r.reason : ''));
      } catch (e) { if (e.code === 'stopped') throw e; status('看圖 AI 失敗，請自己作答'); }
      beep(); return;
    }
    if (!PG.ollama || typeof PG.ollama.ask !== 'function') { status('沒有文字 AI，請自己作答'); return; }
    const aiMode = S.opened && S.opened.kind === 'attack' ? cfg('answer.attackAiMode', 'brief') : cfg('answer.aiMode', 'brief');
    status(aiMode === 'think' ? '問 AI 中（思考模式，約 1～2 分鐘）…' : '問 AI 中…');
    const lines = q.opts.map((o, i) => letter(i) + '. ' + o);
    try {
      S.stats.asked++; refresh();
      const r = await raceAlive(PG.ollama.ask(q.qText, lines, aiMode), alive);
      if (!sameQuestion(q)) return; // 必須還是同一題（同一個視窗、同樣題目與選項）才標示
      const i = r && r.letter ? r.letter.charCodeAt(0) - 65 : -1;
      if (i >= 0 && q.btns[i]) { mark(q.btns[i], 'AI 建議', COLOR.ai); status('AI 建議 ' + r.letter + (r.reason ? '｜' + r.reason : '')); }
      else status('AI 沒給出答案，請自己作答');
    } catch (e) {
      if (e.code === 'stopped') throw e;
      status('AI 失敗，請自己作答｜' + String(e.message || e).slice(0, 80)); PG.log.warn('Ollama 錯誤：' + e.message);
    }
    beep();
  }

  // 等待 promise，但停止時立刻放手（promise 自己跑完，結果不用）
  async function raceAlive(p, alive) {
    let done = false, val, er = null;
    Promise.resolve(p).then(v => { done = true; val = v; }, e => { done = true; er = e || new Error('錯誤'); });
    while (!done) { if (!alive()) throw err('stopped', '已停止'); await U.sleep(100); }
    if (er) throw er;
    return val;
  }
  async function waitAlive(fn, ms, alive) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (!alive()) return null;
      try { const v = fn(); if (v) return v; } catch (e) { /* 再等 */ }
      await U.sleep(100);
    }
    return null;
  }

  // ============ 地圖：快照、點格子、挑格子 ============
  function energy() {
    const el = $(SEL.energy), v = el && el.getAttribute('energy');
    const n = v ? parseInt(v.split('/')[0], 10) : NaN;
    return Number.isFinite(n) ? n : null;
  }
  const myName = () => (window.currentGc && window.currentGc.nickname) || '';
  const myGcid = () => { try { return PG.map.myGcid(); } catch (e) { return null; } };
  const minePatch = () => { const g = myGcid(); return g ? { self: true, wild: false, g } : { self: true, wild: false }; };
  const captchaShown = () => $$(SEL.captcha).some(U.visible);
  // 「土地有怪獸守護，請先嚇跑怪獸」提示
  const monsterMsgEl = () => $$(SEL.monsterMsg).find(e => /怪獸守護|嚇跑怪獸/.test(e.textContent || '') && U.visible(e) && !e.closest(SEL.choiceBtn));
  function handleMonsterMsg(o) {
    const el = monsterMsgEl(); if (!el) return false;
    const n = o && o.mon ? o.mon : 0;
    if (o && o.hex) { S.badHex.set(keyOf(o.hex[0], o.hex[1]), Date.now()); if (S.target.hex && S.target.hex[0] === o.hex[0] && S.target.hex[1] === o.hex[1]) S.target.hex = null; }
    S.stats.monsterBlocked = (S.stats.monsterBlocked || 0) + 1;
    const msg = '這格有怪獸守護' + (n ? '（' + n + ' 隻，要先答對 ' + n + ' 題才會扣血）' : '') + '，換一格';
    PG.log.info('🐲 ' + msg + (o && o.hex ? ' (' + o.hex[0] + ',' + o.hex[1] + ')' : '')); status(msg);
    const btn = [...$$(SEL.msgBtn, el), ...$$(SEL.adClose, el)].find(b => U.visible(b) && !untouchable(b))
      || $$(SEL.adClose).find(b => U.visible(b) && !untouchable(b));
    if (btn) btn.click();
    return true;
  }
  const lowEnergyShown = () => $$(SEL.msgBox).some(e => /能量不夠/.test(e.textContent) && U.visible(e));

  // PG.map 的背景掃描結果，再用畫面上的格子覆蓋（畫面較新）
  function snapshot() {
    const m = new Map();
    try { if (PG.map && PG.map.tiles) for (const t of PG.map.tiles.values()) m.set(keyOf(t.x, t.y), { x: t.x, y: t.y, self: !!t.self, wild: !!t.wild, g: t.g, mon: !!t.mon }); } catch (e) { /* 還沒有地圖 */ }
    try {
      App.mapController.spriteManager.eachHexSprite((x, y, s) => {
        let d = {}; try { d = s.getPData() || {}; } catch (e) { /* 沒資料 */ }
        const self = !!s.isSelf(), wild = !!s.isWild();
        const old = m.get(keyOf(x, y));
        m.set(keyOf(x, y), { x, y, self, wild, g: wild ? 0 : (d.gcid != null ? d.gcid : (old ? old.g : null)), mon: d.mon_cnt != null ? d.mon_cnt > 0 : !!(old && old.mon) });
      });
    } catch (e) { /* 畫面沒有格子 */ }
    return m;
  }
  const adjSelf = (m, h) => U.NB.some(([dx, dy]) => { const n = m.get(keyOf(h.x + dx, h.y + dy)); return n && n.self; });
  const skipped = (x, y) => Date.now() - (S.badHex.get(keyOf(x, y)) || 0) < num('answer.skipHexMs', 600000);
  const monSkip = () => cfg('answer.monsterMode', 'skip') === 'skip';
  const monCount = d => ((d && d.monster_list) || []).length;
  const descNb = c => c ? '己' + c.self + '／敵' + c.enemy + '／野' + c.wild : '';

  function localRank(m, cand, o) {
    const W = { selfW: 10, enemyW: 4, wildW: 1 };
    const counts = h => { let self = 0, enemy = 0, wild = 0; for (const [dx, dy] of U.NB) { const n = m.get(keyOf(h.x + dx, h.y + dy)); if (!n) continue; if (n.self) self++; else if (n.wild) wild++; else enemy++; } return { self, enemy, wild }; };
    const scored = cand.map(h => { const c = counts(h); return { h, c, s: c.self * W.selfW - c.enemy * W.enemyW - c.wild * W.wildW }; }).sort((a, b) => b.s - a.s);
    const good = scored.filter(v => v.c.self >= o.minSelfNeighbors);
    if (good.length) return { list: good, spike: false };
    return { list: o.allowSpike ? scored : [], spike: true };
  }
  function rankByShape(m, cand) {
    const o = { minSelfNeighbors: num('answer.minSelfNeighbors', 2), allowSpike: !!cfg('answer.allowSpike', true) };
    try {
      if (PG.analysis && typeof PG.analysis.rankByShape === 'function') {
        const r = PG.analysis.rankByShape(m, cand, o);
        if (r && Array.isArray(r.list)) return r;
      }
    } catch (e) { /* 用內建的 */ }
    return localRank(m, cand, o);
  }
  function fullScore(v, d) {
    try { if (PG.analysis && typeof PG.analysis.fullScore === 'function') return PG.analysis.fullScore(v.c, d); } catch (e) { /* 用內建的 */ }
    return v.s - (d.current_hp || 0) / 50 - ((d.monster_list || []).length) * 3;
  }
  // 各模組回傳的座標格式不一，統一成 [x, y]
  function toXY(v) {
    if (!v) return null;
    if (Array.isArray(v) && v.length >= 2 && Number.isFinite(+v[0]) && Number.isFinite(+v[1])) return [+v[0], +v[1]];
    if (typeof v === 'string' && /^-?\d+,-?\d+$/.test(v)) return v.split(',').map(Number);
    if (typeof v === 'object') {
      if (Number.isFinite(v.x) && Number.isFinite(v.y)) return [v.x, v.y];
      if (v.hex) return toXY(v.hex);
    }
    return null;
  }
  function collectKeys(v, out, depth) {
    if (!v || depth > 4) return out;
    const xy = toXY(v);
    if (xy) { out.add(keyOf(xy[0], xy[1])); return out; }
    if (Array.isArray(v)) v.forEach(x => collectKeys(x, out, depth + 1));
    else if (typeof v === 'object') for (const k of ['tiles', 'list', 'coords', 'hexes']) if (v[k]) collectKeys(v[k], out, depth + 1);
    return out;
  }
  function islandKeys(gcid) {
    try {
      if (!PG.islands || typeof PG.islands.listFor !== 'function') return null;
      const s = collectKeys(PG.islands.listFor(gcid), new Set(), 0);
      return s.size ? s : null;
    } catch (e) { return null; }
  }

  const check = alive => { if (!alive()) throw err('stopped', '已停止'); };
  // 點地圖：只對地圖 canvas 送滑鼠事件
  async function clickHex(x, y, ctx, alive) {
    check(alive);
    const mc = App.mapController; mc.moveViewBox(x, y); await ctx.sleep(300); check(alive);
    if (captchaShown()) throw err('captcha', '需要驗證');
    const p = mc.coordinatesMgr.hex2Canvas(x, y), cv = $(SEL.canvas);
    if (!cv) throw err('nocanvas', '找不到地圖');
    U.fire(cv, p.x - 8, p.y - 8); await ctx.sleep(250); check(alive); U.fire(cv, p.x - 8, p.y - 8);
    return await waitAlive(() => { const b = $(SEL.hexActionBtn); return U.visible(b) && b; }, 2500, alive);
  }
  // 安全檢查：題目選項、送出按鈕（以及含有它們的元素）一律不碰
  function untouchable(el) {
    if (!el || !el.closest) return true;
    if (el.closest(SEL.choiceBtn) || (el.querySelector && el.querySelector(SEL.choiceBtn))) return true;
    if (el.closest(SEL.questionModal) && /送出|提交/.test(el.textContent || '')) return true;
    return false;
  }
  // 按格子面板上的「前進／訓練」
  function pressAction(btn) {
    if (untouchable(btn) || !btn.matches(SEL.hexActionBtn)) throw err('guard', '不是格子面板按鈕');
    if (S.tok && typeof U.pressEl === 'function') return U.pressEl(btn, S.tok);
    if (captchaShown()) throw err('captcha', '需要驗證');
    if (!U.visible(btn)) throw err('offscreen', '按鈕不可見');
    const r = btn.getBoundingClientRect(); U.fire(btn, r.x + r.width / 2, r.y + r.height / 2);
  }
  const panelOwner = () => { const p = $(SEL.hexPanel); return p ? String(p.innerText || '').split('\n')[0].trim() : ''; };
  const panelText = () => { const p = $(SEL.hexPanel); return p ? String(p.innerText || '') : ''; };

  function markOpened(kind, hex, gcid, name, extra) {
    S.opened = Object.assign({ kind, hex, e0: energy(), gcid: gcid || null, name: name || null, at: Date.now() }, extra || {});
    S.stats.opened++;
    PG.bus.emit('answer:opened', { kind, hex, gcid: gcid || null, name: name || null, at: S.opened.at });
  }
  function alreadyMine(x, y) {
    S.badHex.set(keyOf(x, y), Date.now());
    try { PG.map.applyLocal(x, y, minePatch()); } catch (e) { /* 沒有地圖模型 */ }
    PG.log.info('(' + x + ',' + y + ') 已經是你的，換一格');
  }

  // ---- 無主地 ----
  async function pickWild(ctx) {
    const mc = App.mapController;
    const fallback = () => {
      try { const a = mc.findAttackableHex(); return a && a[2] && a[2].isWild() && !skipped(a[0], a[1]) ? { x: a[0], y: a[1], c: null, spike: false } : null; } catch (e) { return null; }
    };
    if (!cfg('answer.compact', true)) return fallback();
    const collect = () => { const m = snapshot(); const all = [...m.values()].filter(h => h.wild && !skipped(h.x, h.y) && adjSelf(m, h)); const free = monSkip() ? all.filter(h => !h.mon) : all; return { m, cand: free.length ? free : all }; };
    let { m, cand } = collect();
    if (!cand.length) { const s = mc.findSelfHex(); if (s) { mc.moveViewBox(s[0], s[1]); await ctx.sleep(600); ({ m, cand } = collect()); } }
    if (!cand.length) return fallback();
    const { list, spike } = rankByShape(m, cand);
    if (!list.length) return fallback();
    return { x: list[0].h.x, y: list[0].h.y, c: list[0].c, spike };
  }
  async function openWild(ctx, alive) {
    for (let tries = 0; tries < 3; tries++) {
      const w = await pickWild(ctx); check(alive);
      if (!w) return null;
      const btn = await clickHex(w.x, w.y, ctx, alive);
      const owner = panelOwner();
      if (owner && owner === myName()) { alreadyMine(w.x, w.y); continue; }
      if (btn && /野地/.test(panelText()) && /前進/.test(btn.innerText)) {
        const nb = w.c ? '，' + descNb(w.c) : '';
        if (w.spike) { S.stats.spikes++; PG.log.info('⚠️尖角 佔領無主地 (' + w.x + ',' + w.y + nb + ')'); }
        else PG.log.info('佔領無主地 (' + w.x + ',' + w.y + nb + ')');
        markOpened('wild', [w.x, w.y], null, null, { spike: w.spike });
        pressAction(btn); return true;
      }
      S.badHex.set(keyOf(w.x, w.y), Date.now()); PG.log.info('無主地面板不符（' + (owner || '沒有面板') + '），改訓練'); return null;
    }
    return null;
  }

  // ---- 攻擊 ----
  const clearTarget = () => Object.assign(S.target, { gcid: null, name: null, sample: null, hex: null, spike: false, nb: null, manual: false, island: false, mon: 0 });
  function chooseTargetSelf(m) {
    const groups = new Map();
    for (const t of m.values()) {
      if (t.self || t.wild || !t.g) continue;
      const g = groups.get(t.g) || { gcid: t.g, tiles: 0, border: 0, sample: null };
      g.tiles++; if (adjSelf(m, t)) { g.border++; g.sample = [t.x, t.y]; }
      groups.set(t.g, g);
    }
    return [...groups.values()].filter(g => g.border > 0 && !S.tried.has(g.gcid)).sort((a, b) => (a.tiles - b.tiles) || (b.border - a.border))[0] || null;
  }
  async function resolveTarget(m) {
    if (S.target.gcid) return true;
    let t = null;
    if (PG.intel && typeof PG.intel.pickTarget === 'function') {
      try { t = await PG.intel.pickTarget(new Set(S.tried)); } catch (e) { t = null; }
      if (typeof t === 'string') t = { gcid: t };
      if (t) t = { gcid: t.gcid || t.g, name: t.name || null, sample: toXY(t.sample) };
      if (t && (!t.gcid || S.tried.has(t.gcid))) t = null;
      if (t) PG.log.info('選擇目標：' + (PG.intel.label ? (() => { try { return PG.intel.label(PG.intel.neighbors().find(v => v.gcid === t.gcid)) || t.name; } catch (e) { return t.name; } })() : t.name));
    } else {
      const g = chooseTargetSelf(m);
      if (g) { t = { gcid: g.gcid, name: null, sample: g.sample }; PG.log.info('選擇目標：' + g.gcid + '（地圖上 ' + g.tiles + ' 格，相鄰 ' + g.border + ' 格）'); }
    }
    if (!t) return false;
    Object.assign(S.target, { gcid: t.gcid, name: t.name, sample: t.sample, hex: null, manual: false });
    refresh();
    return true;
  }
  async function pickTargetHex(ctx, alive) {
    const T = S.target;
    const focus = T.hex || T.sample;
    if (focus) { App.mapController.moveViewBox(focus[0], focus[1]); await ctx.sleep(600); check(alive); }
    const m = snapshot();
    let cand = [...m.values()].filter(h => h.g === T.gcid && !h.self && !h.wild && !skipped(h.x, h.y) && adjSelf(m, h));
    if (T.hex && cand.some(h => h.x === T.hex[0] && h.y === T.hex[1])) return T.hex;
    if (monSkip()) { const free = cand.filter(h => !h.mon); if (free.length) cand = free; }
    const isl = islandKeys(T.gcid);
    const inIsl = isl ? cand.filter(h => isl.has(keyOf(h.x, h.y))) : [];
    T.island = inIsl.length > 0;
    if (inIsl.length) cand = inIsl;
    if (!cand.length) return null;
    const maxQ = num('answer.maxHexQueries', 5);
    if (!cfg('answer.compact', true)) {
      let best = null, bestCost = 1e9, bestMon = 0;
      for (const h of cand.slice(0, maxQ)) {
        const d = await raceAlive(PG.api.hexInfo(h.x, h.y), alive);
        if (d.cant_fight_status || d.self_land) continue;
        if (!T.name && d.owner_nickname) T.name = d.owner_nickname;
        const cost = (d.current_hp || 0) + 70 * monCount(d) + (monSkip() && monCount(d) ? 1e6 : 0);
        if (cost < bestCost) { bestCost = cost; best = [h.x, h.y]; bestMon = monCount(d); }
      }
      if (best) Object.assign(T, { hex: best, sample: best, spike: false, nb: null, mon: bestMon });
      if (best && bestMon) PG.log.info('⚠️ 只剩有怪獸守護的格子（' + bestMon + ' 隻，要先多答對 ' + bestMon + ' 題才扣血）');
      return best;
    }
    const { list, spike } = T.island ? { list: localRank(m, cand, { minSelfNeighbors: 0, allowSpike: true }).list, spike: false } : rankByShape(m, cand);
    let best = null;
    for (const v of list.slice(0, maxQ)) {
      const d = await raceAlive(PG.api.hexInfo(v.h.x, v.h.y), alive);
      if (!d || d.cant_fight_status || d.self_land) continue;
      if (!T.name && d.owner_nickname) T.name = d.owner_nickname;
      const mon = monCount(d);
      const s = fullScore(v, d) - (monSkip() && mon ? 1e6 : 0);
      if (!best || s > best.s) best = { h: v.h, c: v.c, s, mon };
    }
    if (!best) return null;
    Object.assign(T, { hex: [best.h.x, best.h.y], sample: [best.h.x, best.h.y], spike, nb: best.c, mon: best.mon });
    if (best.mon) PG.log.info('⚠️ 只剩有怪獸守護的格子（' + best.mon + ' 隻，要先多答對 ' + best.mon + ' 題才扣血）');
    return T.hex;
  }
  async function openAttack(ctx, alive) {
    for (let sw = 0; sw <= num('answer.maxTargetSwitches', 3); sw++) {
      if (!S.target.gcid && !await resolveTarget(snapshot())) break;
      const T = S.target;
      const t = await pickTargetHex(ctx, alive);
      if (t) {
        const btn = await clickHex(t[0], t[1], ctx, alive);
        const owner = panelOwner();
        if (owner && owner === myName()) { T.hex = null; alreadyMine(t[0], t[1]); continue; }
        if (btn && /前進/.test(btn.innerText) && owner && owner !== '野地' && (!T.name || owner === T.name)) {
          if (!T.name) T.name = owner;
          const nb = T.nb ? '，' + descNb(T.nb) : '';
          if (T.spike) { S.stats.spikes++; PG.log.info('⚠️尖角 攻擊 ' + T.name + ' (' + t[0] + ',' + t[1] + nb + ')'); }
          else PG.log.info('攻擊 ' + T.name + (T.island ? '（孤島）' : '') + ' (' + t[0] + ',' + t[1] + nb + ')');
          markOpened('attack', t, T.gcid, T.name, { spike: T.spike, island: T.island, mon: T.mon || 0 });
          pressAction(btn); return true;
        }
        T.hex = null;
        PG.log.info('格子面板不符（' + (owner || '沒有面板') + '），換一格'); S.badHex.set(keyOf(t[0], t[1]), Date.now()); return false;
      }
      PG.log.info('「' + (T.name || T.gcid) + '」已經沒有和你相鄰、可攻擊的格子');
      S.tried.add(T.gcid); clearTarget(); refresh();
    }
    PG.log.info('沒有可攻擊的相鄰對手，這一題改擴張野地／訓練');
    return null;
  }

  // ---- 訓練 ----
  async function openTrain(ctx, alive) {
    let s = null, src = '';
    try { if (PG.defense && typeof PG.defense.nextTrainTile === 'function') { s = toXY(PG.defense.nextTrainTile()); if (s) src = '（防守建議）'; } } catch (e) { s = null; }
    if (!s) s = toXY(App.mapController.findSelfHex());
    if (!s) { PG.log.info('找不到自己的格子'); return false; }
    let btn = await clickHex(s[0], s[1], ctx, alive);
    // 面板可能還停在上一格：再點一次
    if (!(btn && /訓練/.test(btn.innerText))) { await ctx.sleep(600); btn = await clickHex(s[0], s[1], ctx, alive); }
    if (btn && /訓練/.test(btn.innerText)) {
      PG.log.info('訓練自己的領地 (' + s[0] + ',' + s[1] + ')' + src);
      markOpened('train', s); pressAction(btn); return true;
    }
    PG.log.info('找不到「訓練」按鈕'); return false;
  }

  async function openNext(ctx, alive) {
    if (S.mode === 'attack') { const r = await openAttack(ctx, alive); if (r !== null) return r; }
    const w = await openWild(ctx, alive); if (w !== null) return w;
    return await openTrain(ctx, alive);
  }

  // ============ 答完收尾：拿下判斷、每格成本 ============
  function spriteIsMine(hex) {
    let mine = false;
    try { App.mapController.spriteManager.eachHexSprite((x, y, s) => { if (x === hex[0] && y === hex[1]) { try { mine = !!s.isSelf(); } catch (e) { /* 沒資料 */ } } }); } catch (e) { /* 畫面沒有格子 */ }
    return mine;
  }
  async function settle(ctx, alive) {
    const o = S.opened; S.opened = null; if (!o) return;
    const c = S.stats.cost[o.kind]; c.q++;
    await ctx.sleep(600);
    const e1 = energy(), spent = o.e0 !== null && e1 !== null && o.e0 >= e1 ? o.e0 - e1 : 0; c.energy += spent;
    if (o.kind !== 'train' && o.hex) {
      // 地圖更新比較慢：每 0.5 秒看一次，最多等 captureCheckMs；還看不出來就問伺服器一次
      let mine = spriteIsMine(o.hex);
      const maxMs = num('answer.captureCheckMs', 5000);
      for (let waited = 600; !mine && waited < maxMs && alive(); waited += 500) { await ctx.sleep(500); mine = spriteIsMine(o.hex); }
      if (!mine) { try { const d = await PG.api.hexInfo(o.hex[0], o.hex[1], { fresh: true }); mine = !!(d && d.self_land); } catch (e) { /* 查不到就算沒拿下 */ } }
      const hk = keyOf(o.hex[0], o.hex[1]), at = Date.now();
      if (o.kind === 'attack' && o.gcid) {
        const tc = PG.store.get('answer.targetCost', {}) || {};
        const t = tc[o.gcid] = tc[o.gcid] || { name: o.name, energy: 0, q: 0, tiles: 0 };
        t.name = o.name || t.name; t.energy += spent; t.q++; t.tiles += mine ? 1 : 0;
        PG.store.set('answer.targetCost', tc);
      }
      if (mine) {
        c.tiles++; S.hexFails.delete(hk); if (o.kind === 'attack' && S.target.hex && keyOf(S.target.hex[0], S.target.hex[1]) === hk) S.target.hex = null;
        try { PG.map.applyLocal(o.hex[0], o.hex[1], minePatch()); } catch (e) { /* 沒有地圖模型 */ }
        PG.log.info('拿下 (' + hk + ')');
        PG.bus.emit('tile:captured', { hex: o.hex, kind: o.kind, gcid: o.gcid, at, energy: spent });
      } else {
        const n = (S.hexFails.get(hk) || 0) + 1; S.hexFails.set(hk, n);
        PG.log.info('沒拿下 (' + hk + ')，第 ' + n + ' 次');
        if (n >= num('answer.sameHexMaxFails', 3)) {
          S.badHex.set(hk, Date.now()); S.hexFails.delete(hk);
          if (S.target.hex && keyOf(S.target.hex[0], S.target.hex[1]) === hk) S.target.hex = null;
          PG.log.info('(' + hk + ') 連續 ' + n + ' 次沒拿下，先跳過 10 分鐘');
        }
        PG.bus.emit('tile:missed', { hex: o.hex, kind: o.kind, gcid: o.gcid, at, energy: spent });
      }
    }
    refresh();
  }

  // ============ 彈窗、結果畫面 ============
  function closePopups() {
    const b = $$(SEL.adClose).find(e => U.visible(e) && !untouchable(e));
    if (!b) return 0;
    b.click(); return 1;
  }
  async function dismissResults(ctx, alive) {
    for (let i = 0; i < 8 && alive(); i++) {
      await ctx.sleep(400);
      const n = closePopups();
      const res = $$(SEL.resultScreen).find(e => U.visible(e) && !untouchable(e));
      if (res) { const r = res.getBoundingClientRect(); U.fire(res, r.x + r.width / 2, r.y + r.height / 2); continue; }
      if (!n && !$$(SEL.questionModal).some(U.visible)) break;
    }
  }
  async function ackLowEnergy(ctx) {
    for (let i = 0; i < 8; i++) {
      const b = $$(SEL.msgBtn).find(x => (x.innerText || '').trim() === '我瞭解了' && U.visible(x) && !untouchable(x));
      if (!b) break; b.click(); await ctx.sleep(500);
    }
  }

  // ============ 主迴圈（工作者 'answer'，持有 answer 鎖） ============
  function stopWith(msg, opt) {
    const keepArmed = !!(opt && opt.keepArmed);
    status(msg); PG.log.warn(msg); beep();
    S.stopReq = { msg, keepArmed };
    PG.bus.emit('answer:stopped', { reason: msg, keepArmed, manual: false, at: Date.now() });
    try { PG.sched.stop('answer'); } catch (e) { /* 排程器不在 */ }
  }
  async function loop(ctx, alive) {
    let fails = 0;
    const maxFails = () => num('answer.maxFails', 3);
    while (alive()) {
      try {
        const pz = PG.limiter && PG.limiter.paused ? PG.limiter.paused() : 0;
        if (pz > 0) { status('伺服器限速，' + Math.ceil(pz / 1000) + ' 秒後繼續'); await ctx.sleep(Math.min(pz, 1000)); continue; }
        if (captchaShown()) { stopWith('出現驗證碼！請自己完成，完成後按「開始」'); break; }
        if (lowEnergyShown()) { await ackLowEnergy(ctx); stopWith('能量不夠（剩 ' + energy() + '），已停止', { keepArmed: true }); break; }

        if (S.current && S.detailSeq !== S.current.seq) {
          S.current = null; status('收尾中…');
          await dismissResults(ctx, alive); await settle(ctx, alive);
          const lo = num('answer.waitMinMs', 500), hi = Math.max(lo, num('answer.waitMaxMs', 1000));
          const w = U.rand(lo, hi); status('休息 ' + (w / 1000).toFixed(1) + ' 秒'); await ctx.sleep(w);
          fails = 0; continue;
        }
        const q = readQuestion();
        if (q) {
          const sig = q.qText + '|' + q.opts.join('|');
          if (!S.current || S.current.sig !== sig) { S.current = { sig, seq: S.detailSeq }; await suggest(q, alive); }
          fails = 0; await ctx.sleep(300); continue;
        }
        if (S.current) {
          const seq = S.current.seq;
          await waitAlive(() => S.detailSeq !== seq, 1500, alive);
          if (S.detailSeq !== seq) continue;
          S.current = null; await dismissResults(ctx, alive); await settle(ctx, alive);
        }
        if (closePopups()) { await ctx.sleep(400); continue; }
        const e = energy();
        if (e !== null && e < num('answer.minEnergy', 15)) { stopWith('體力剩 ' + e + '，已停止', { keepArmed: true }); break; }

        status('找下一題…（體力 ' + (e === null ? '未知' : e) + '）');
        const ok = await openNext(ctx, alive);
        if (!alive()) break;
        const o0 = S.opened;
        const opened = ok && await waitAlive(() => readQuestion() || lowEnergyShown() || monsterMsgEl(), 4000, alive);
        if (opened && !readQuestion() && monsterMsgEl()) { S.opened = null; handleMonsterMsg(o0); await ctx.sleep(600); continue; }
        if (opened && lowEnergyShown()) continue;
        if (!opened) {
          S.opened = null; if (!alive()) break;
          fails++; PG.log.info('沒有開到題目（第 ' + fails + ' 次）');
          if (fails >= maxFails()) { stopWith('連續 ' + fails + ' 次開不到題目，已停止'); break; }
          await ctx.sleep(1500 * fails);
        } else fails = 0;
      } catch (e) {
        if (!alive() || e.code === 'stopped') break;
        if (e.code === 'captcha') { stopWith('出現驗證碼！請自己完成，完成後按「開始」'); break; }
        fails++; PG.log.warn('答題錯誤：' + (e.message || e));
        if (fails >= maxFails()) { stopWith('連續出錯（' + (e.message || e) + '），已停止'); break; }
        await ctx.sleep(2000 * fails);
      }
    }
  }
  async function run(ctx) {
    load();
    while (S.loopActive && ctx.alive()) await ctx.sleep(100); // 舊迴圈還在收尾
    if (!ctx.alive()) return;
    S.loopActive = true; S.stopReq = null;
    let tok = null, own = false;
    try {
      if (ctx.token && typeof ctx.token.alive === 'function' && ctx.token.alive()) tok = ctx.token;
      else {
        status('等待地圖控制權…');
        const p = Promise.resolve(PG.lock('answer').acquire('answer'));
        let got = null; p.then(t => { got = t; }, () => {});
        while (!got && ctx.alive()) await ctx.sleep(100);
        if (!got) { p.then(t => { try { t && t.release(); } catch (e) { /* 已釋放 */ } }, () => {}); return; }
        tok = got; own = true;
      }
      S.tok = tok;
      const alive = () => ctx.alive() && tok.alive() && !S.stopReq;
      PG.log.info('開始答題（' + (S.mode === 'attack' ? '攻擊目標' : '擴張野地') + '）');
      status('答題中'); refresh();
      await loop(ctx, alive);
    } finally {
      S.loopActive = false; S.tok = null; S.current = null;
      if (own && tok) { try { tok.release(); } catch (e) { /* 已釋放 */ } }
      refresh();
    }
  }
  // 公告／活動彈出視窗：只按廣告視窗右上角的 ✕；答題中或有題目時不動（答題流程自己會處理）
  function closeAds() {
    if (S.loopActive || running()) return 0;
    if ($$(SEL.questionModal).some(U.visible) || $$(SEL.choiceBtn).some(U.visible)) return 0;
    let n = 0;
    for (let i = 0; i < 6; i++) {
      const b = $$(SEL.adPopupClose).find(e => U.visible(e) && !untouchable(e));
      if (!b) break; b.click(); n++;
    }
    if (n) PG.log.info('關掉 ' + n + ' 個公告視窗');
    return n;
  }
  PG.sched.register({ name: 'adClose', label: '關公告視窗', intervalMs: 4000, run: () => { closeAds(); }, enabledByDefault: true, needsAnswerLock: false });
  PG.sched.register({ name: 'answer', label: '答題', intervalMs: 0, run, enabledByDefault: false, needsAnswerLock: true });

  // ============ 對外介面 ============
  function running() {
    if (S.loopActive) return true;
    try { const s = PG.sched.status().find(w => w.name === 'answer'); return !!(s && s.running); } catch (e) { return false; }
  }
  function start() {
    load(); S.stopReq = null;
    const r = PG.sched.start('answer'); setTimeout(refresh, 0); return r;
  }
  function stop(opt) {
    const keepArmed = !!(opt && opt.keepArmed);
    S.stopReq = { msg: '停止', keepArmed, manual: true };
    const r = PG.sched.stop('answer');
    PG.log.info('停止答題'); status('已停止');
    PG.bus.emit('answer:stopped', { reason: '手動停止', keepArmed, manual: true, at: Date.now() });
    setTimeout(refresh, 0); return r;
  }
  function setMode(m) {
    const v = m === 'attack' ? 'attack' : 'expand';
    if (S.mode === v) return;
    S.mode = v; if (cfg('answer.openMode') !== v) PG.cfg.set('answer.openMode', v);
    PG.log.info('模式：' + (v === 'attack' ? '攻擊目標' : '擴張野地')); refresh();
  }
  function setTarget(gcid, name) {
    if (gcid === '' || gcid == null) { clearTarget(); PG.log.info('目標：自動挑最划算'); refresh(); return; }
    let nm = name || null, sample = null;
    const v = neighborList().find(n => String(n.gcid) === String(gcid));
    if (v) { nm = nm || v.name || null; sample = toXY(v.sample); }
    Object.assign(S.target, { gcid: v ? v.gcid : gcid, name: nm, sample, hex: null, spike: false, nb: null, manual: true, island: false });
    S.tried.delete(S.target.gcid);
    if (S.mode !== 'attack') setMode('attack');
    PG.log.info('目標：' + (nm || gcid) + (v && v.dangerous ? '（你手動選了「不要惹」的對象）' : '')); refresh();
  }
  function stats() {
    const s = S.stats, cp = c => ({ energy: c.energy, q: c.q, tiles: c.tiles });
    return { answered: s.answered, correct: s.correct, wrong: s.wrong, unknown: s.unknown, fromBank: s.fromBank, asked: s.asked, vision: s.vision,
      opened: s.opened, spikes: s.spikes, cost: { attack: cp(s.cost.attack), wild: cp(s.cost.wild), train: cp(s.cost.train) },
      bank: Bank.size(), legacyBank: Bank.legacySize(), wrongBook: WrongBook.list.length };
  }
  const perTile = c => c.tiles ? Math.round(c.energy / c.tiles) + ' 體力／' + (c.q / c.tiles).toFixed(1) + ' 題' : '—';
  function statsText() {
    const s = S.stats, rate = s.correct + s.wrong ? Math.round(s.correct * 100 / (s.correct + s.wrong)) + '%' : '—';
    return '題庫 ' + Bank.size() + '（舊 ' + Bank.legacySize() + '）題｜作答 ' + s.answered + '｜對 ' + s.correct + '／錯 ' + s.wrong +
      '｜正確率 ' + rate + '｜錯題本 ' + WrongBook.list.length + '｜題庫命中 ' + s.fromBank + '｜問 AI ' + s.asked +
      '｜每格成本：攻擊 ' + perTile(s.cost.attack) + '、野地 ' + perTile(s.cost.wild) + '｜訓練 ' + s.cost.train.q + ' 題' +
      (s.spikes ? '｜尖角 ' + s.spikes + ' 次' : '') + (S.mode === 'attack' && (S.target.name || S.target.gcid) ? '｜目標 ' + (S.target.name || S.target.gcid) : '');
  }

  // ============ 面板 ============
  function neighborList() {
    try { if (PG.intel && typeof PG.intel.neighbors === 'function') { const l = PG.intel.neighbors(); if (Array.isArray(l) && l.length) return l.map(normNb); } } catch (e) { /* 沒有情報 */ }
    return S.neighbors;
  }
  function normNb(v) { return Object.assign({}, v, { gcid: v.gcid != null ? v.gcid : v.g }); }
  function nbLabel(v) {
    try { if (PG.intel && typeof PG.intel.label === 'function') { const l = PG.intel.label(v); if (l) return l; } } catch (e) { /* 用簡單的 */ }
    return (v.name || v.gcid) + (v.tiles != null ? '（' + v.tiles + ' 格）' : '');
  }
  const E = (tag, attrs, kids) => U.el(tag, attrs || {}, kids || []);
  function fillTargets(sel) {
    const list = neighborList();
    const sig = list.map(v => v.gcid + ':' + nbLabel(v)).join('|') + '#' + S.target.gcid;
    if (sel.__pgSig === sig) return; sel.__pgSig = sig;
    while (sel.firstChild) sel.removeChild(sel.firstChild);
    sel.appendChild(E('option', { value: '', text: '（自動挑最划算）' }));
    for (const v of list) sel.appendChild(E('option', { value: String(v.gcid), text: nbLabel(v) }));
    if (S.target.gcid && !list.some(v => String(v.gcid) === String(S.target.gcid))) sel.appendChild(E('option', { value: String(S.target.gcid), text: S.target.name || String(S.target.gcid) }));
    sel.value = S.target.gcid && S.target.manual ? String(S.target.gcid) : '';
  }
  // 開始／停止、模式、目標：主控頁與「答題」分頁都可以嵌入
  // opt.go === false：不放開始／停止按鈕（主控頁已經有）
  function controls(container, opt) {
    load();
    const withGo = !(opt && opt.go === false);
    const btn = E('button', { text: running() ? '停止答題' : '開始答題', 'data-pg-answer': 'go' });
    btn.addEventListener('click', () => { if (running()) stop(); else start(); });
    const mode = E('select', { 'data-pg-answer': 'mode', style: 'font-size:12px;color:#111;background:#fff' },
      [E('option', { value: 'expand', text: '擴張野地' }), E('option', { value: 'attack', text: '攻擊目標' })]);
    mode.value = S.mode;
    mode.addEventListener('change', () => setMode(mode.value));
    const tgt = E('select', { 'data-pg-answer': 'target', style: 'font-size:12px;max-width:180px;color:#111;background:#fff' });
    fillTargets(tgt);
    tgt.addEventListener('change', () => setTarget(tgt.value || null));
    const row = E('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:6px' }, withGo ? [btn, mode, tgt] : [mode, tgt]);
    if (container) container.appendChild(row);
    S.widgets.push({ btn, mode, tgt });
    return row;
  }
  function checkbox(label, get, set) {
    const box = E('input', { type: 'checkbox' }); box.checked = !!get();
    box.addEventListener('change', () => set(box.checked));
    return E('label', { style: 'cursor:pointer;margin-right:10px' }, [box, E('span', { text: ' ' + label })]);
  }
  function renderTab(box) {
    load();
    controls(box);
    box.appendChild(E('div', { style: 'margin-bottom:6px;font-size:12px' }, [
      checkbox('緊密擴張', () => cfg('answer.compact', true), v => { PG.cfg.set('answer.compact', v); S.target.hex = null; PG.log.info('緊密擴張：' + (v ? '開' : '關')); }),
      checkbox('允許尖角', () => cfg('answer.allowSpike', true), v => { PG.cfg.set('answer.allowSpike', v); }),
      checkbox('攻擊題思考模式', () => cfg('answer.attackAiMode', 'brief') === 'think', v => { PG.cfg.set('answer.attackAiMode', v ? 'think' : 'brief'); PG.log.info('攻擊題 AI：' + (v ? '思考模式（約 1～2 分鐘）' : '簡短模式')); }),
      checkbox('提示音', () => cfg('answer.beep', true), v => PG.cfg.set('answer.beep', v)),
    ]));
    const ai = E('select', { style: 'font-size:12px;color:#111;background:#fff' }, [
      E('option', { value: 'brief', text: '簡短推理（約 2～4 秒）' }), E('option', { value: 'think', text: '長篇思考（約 1～2 分鐘）' }), E('option', { value: 'direct', text: '只給答案（最快）' })]);
    ai.value = cfg('answer.aiMode', 'brief');
    ai.addEventListener('change', () => PG.cfg.set('answer.aiMode', ai.value));
    box.appendChild(E('div', { style: 'margin-bottom:6px;font-size:12px' }, [E('span', { text: '一般題 AI 模式：' }), ai]));
    if (PG.ollama && typeof PG.ollama.models === 'function') {
      const cur = PG.ollama.status().model;
      const sel = E('select', { 'data-pg-answer': 'model', style: 'font-size:12px;max-width:200px;color:#111;background:#fff' }, [E('option', { value: cur, text: cur })]);
      sel.value = cur;
      const note = E('span', { style: 'margin-left:6px;color:#c62828' });
      sel.addEventListener('change', () => { PG.ollama.setModel(sel.value); note.textContent = ''; });
      PG.ollama.models().then(list => {
        const names = [...new Set([cur, ...list])];
        while (sel.firstChild) sel.removeChild(sel.firstChild);
        names.forEach(n => sel.appendChild(E('option', { value: n, text: n + (list.includes(n) ? '' : '（不存在）') })));
        sel.value = cur;
        if (!list.includes(cur)) note.textContent = '這個模型不在 Ollama 裡，請換一個';
      }).catch(e => { note.textContent = String(e.message || e).slice(0, 120); });
      box.appendChild(E('div', { style: 'margin-bottom:6px;font-size:12px' }, [E('span', { text: '文字 AI 模型：' }), sel, note]));
    }
    const exWrong = E('button', { text: '匯出錯題本' }); exWrong.addEventListener('click', () => WrongBook.exportFile());
    const exBank = E('button', { text: '匯出題庫' }); exBank.addEventListener('click', () => Bank.exportFile());
    const file = E('input', { type: 'file', accept: '.json', style: 'display:none' });
    file.addEventListener('change', () => {
      const f = file.files && file.files[0]; if (!f) return;
      const fr = new FileReader();
      fr.onload = () => { try { Bank.importText(String(fr.result)); } catch (e) { PG.log.warn('匯入題庫失敗：' + e.message); } };
      fr.readAsText(f);
    });
    const imp = E('button', { text: '匯入題庫' }); imp.addEventListener('click', () => file.click());
    box.appendChild(E('div', { style: 'display:flex;gap:6px;margin-bottom:6px' }, [exWrong, exBank, imp, file]));
    const st = Meta.idStability();
    box.appendChild(E('div', { 'data-pg-answer': 'info', style: 'font-size:12px;opacity:.85', text: statsText() }));
    box.appendChild(E('div', { style: 'font-size:11px;opacity:.7', text: '題目編號觀察：重複出現 ' + st.rep + ' 題，question.id 不變 ' + st.qidSame + '、q_info_id 不變 ' + st.infoSame +
      '｜框色：綠＝題庫、黃＝舊題庫（請確認）、藍＝文字 AI、紫＝看圖 AI。選項與送出請自己按。' }));
  }
  let refreshTimer = null;
  function refresh() {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      try { PG.ui.info('stats', statsText()); } catch (e) { /* 面板未建立 */ }
      S.widgets = S.widgets.filter(w => w.btn.isConnected);
      const on = running();
      for (const w of S.widgets) {
        w.btn.textContent = on ? '停止答題' : '開始答題';
        if (w.mode.value !== S.mode) w.mode.value = S.mode;
        fillTargets(w.tgt);
      }
      try { for (const el of document.querySelectorAll('[data-pg-answer="info"]')) el.textContent = statsText(); } catch (e) { /* 沒有分頁 */ }
    }, 50);
  }
  try { PG.ui.addTab('answer', '答題', renderTab); } catch (e) { /* 面板未建立 */ }
  // 主控頁：模式與目標選單（開始／停止按鈕由主控頁自己提供）
  try { if (typeof PG.ui.addSection === 'function') PG.ui.addSection('answer', box => controls(box, { go: false }), 10); } catch (e) { /* 面板未建立 */ }

  S.unsubs.push(PG.bus.on('net:detail', onDetail));
  S.unsubs.push(PG.bus.on('intel:updated', d => { if (d && Array.isArray(d.neighbors)) S.neighbors = d.neighbors.map(normNb); refresh(); }));
  S.unsubs.push(PG.bus.on('cfg', d => {
    if (!d) return;
    if ((d.path === 'answer.openMode' || d.path === 'answer.mode') && (d.value === 'attack' || d.value === 'expand') && d.value !== S.mode) { S.mode = d.value; refresh(); }
  }));
  function dispose() {
    document.removeEventListener('click', onPick, true);
    for (const u of S.unsubs) { try { typeof u === 'function' && u(); } catch (e) { /* 已移除 */ } }
    S.unsubs = [];
  }
  if (Array.isArray(PG._cleanups)) PG._cleanups.push(dispose);

  return {
    start, stop, running, setMode, mode: () => S.mode, setTarget, target: () => Object.assign({}, S.target), stats, statsText,
    wrongBook: () => WrongBook.list.slice(), exportWrongBook: () => WrongBook.exportFile(), wrongBookText: () => WrongBook.text(),
    bankSize: () => Bank.size(), legacyBankSize: () => Bank.legacySize(), exportBank: () => Bank.exportFile(), importBank: t => Bank.importText(t),
    lookup: q => Bank.lookup(q), targetCost: () => PG.store.get('answer.targetCost', {}) || {}, idStability: () => Meta.idStability(),
    readQuestion, controls, render: renderTab, dispose, onDetail, closeAds,
    _t: { S, Bank, Meta, WrongBook, snapshot, rankByShape, pickWild, pickTargetHex, settle, spriteIsMine, load, untouchable },
  };
})();
