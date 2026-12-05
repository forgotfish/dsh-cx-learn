#!/usr/bin/env node
/* ============================================================================
 * d081-jump-and-doc.test.cjs —— 复测 v0.3.11 的必现硬停（card_detect_timeout 67s）
 *
 * 真机现场：课程做到 44/66 后，1.1 在目录里已是 done → pickStart 返回 mode:'jump'；
 *   jump 只设 _lastCurIdx 不导航 → 页面仍在 1.1；第一拍在已完成的 1.1 上跑逐卡采集；
 *   「教学课件」是 document 卡（引擎读不到任务点）→ _cardScan 永远缺它
 *   → 并集 fail-closed 永久 false → 等 15s → card_detect_timeout 硬停（3/3 必现）。
 *
 *   X1 整节已完成 + 多卡（含永远扫不到的卡）→ 必须 advance，**不得** card_detect_timeout
 *   X2 整节已完成 → 不做逐卡采集（源码断言 + 行为）
 *   X3 无目标类任务点的卡 → 记为 noTarget 并放行，并集不再永久 false
 *   X4 切卡等待超时 + 整节已完成 → 软跳过不 stop
 *   X5 jump 分支真的导航（源码断言）
 * ==========================================================================*/
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const TEST_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d081-'));
process.env.CX_STATE_DIR = TEST_STATE;

let pass = 0;
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass += 1; console.log('  \u2713 ' + name); }
  else { fails.push(name); console.log('  \u2717 ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}

const E = require(path.join(__dirname, 'chaoxing-autolearn.js'));

function mkCfg(over) {
  const cfg = E.mergeConfig(E.CONFIG, {
    humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseEveryOps: [99, 99], longPauseMs: [1, 1], pollMs: [1, 1] },
  });
  E.humanize.configure(cfg.humanize);
  return over ? E.mergeConfig(cfg, over) : cfg;
}

const K = 'h_k';
function mkSt(opts) {
  const o = opts || {};
  return {
    url: 'https://repro.invalid/x?chapterId=' + K,
    topUrl: 'https://repro.invalid/x?chapterId=' + K,
    frames: [
      { frameId: 'top', url: 'https://repro.invalid/x?chapterId=' + K, isTop: true },
      { frameId: 'cards', url: 'https://repro.invalid/knowledge/cards?knowledgeid=' + K + '&num=1', isTop: false },
    ],
    toc: { found: true, layer: 1, items: [{ chapterId: K, current: true, title: '1.1', done: o.done === true, unfinish: o.done ? 0 : 1 }] },
    video: o.video || { found: false },
    videoFrameId: 'cards',
    dialogs: [], human: [], loginInvalid: false, loginEvidence: [],
    quiz: { present: false, parseable: false, options: [], blocks: [] },
    videoQuiz: { present: false }, quizTab: { present: false },
  };
}

function mkMachine(opts) {
  const o = opts || {};
  const a = {
    engine: 'repro',
    async evalInFrame(fid, expr) {
      const e = String(expr);
      if (e.indexOf('cardsInfo') >= 0) return o.cardsInfo || { ok: true, total: 2, cards: [
        { i: 0, seq: 1, num: 0, total: 2, cardid: 'CA', title: '教学视频' },
        { i: 1, seq: 2, num: 1, total: 2, cardid: 'CB', title: '教学课件' },
      ] };
      if (e.indexOf('__cx.find(') >= 0) return { ok: true, rect: { x: 1, y: 2, w: 3, h: 4 }, layer: 1, note: 'cardsTab' };
      return { ok: false, noProbe: true };
    },
    async click() { return { mode: 'repro' }; },
    async jsClick() { return { ok: false }; },
    getTargetId() { return 'top'; }, shutdown() { },
  };
  const m = new E.LearnMachine(a, mkCfg(o.cfg));
  /* ★ D-110：透传包装，真实记账照旧，只桩掉点击/等页。 */
  const __realAdvance = m.advanceSection.bind(m);
  m.advanceSection = async (st2, outcome) => __realAdvance(st2, outcome);
  m.clickFound = async () => ({ ok: true, note: 'fake' });
  m.waitLoad = async () => true;
  return m;
}

(async () => {
  console.log('== X1. 整节已完成 + 多卡（含永远扫不到的卡）→ 必须 advance，不得 card_detect_timeout ==');
  {
    const m = mkMachine();
    m._lastInventory = { at: Date.now(), tasks: [] };   /* document 卡：读不到任务点 */
    m.gatherState = async () => mkSt({ done: true });
    m._currentTitle = '1.1';
    /* 模拟「已完成节 + 并集本会 fail-closed」的现场：卡账里有 CA，CB 永远缺 */
    m._cardCollect = { key: K, state: 'multi', startedAt: Date.now(), total: 2, title: '1.1',
      cards: [{ i: 0, seq: 1, num: 0, total: 2, cardid: 'CA', title: '教学视频' },
              { i: 1, seq: 2, num: 1, total: 2, cardid: 'CB', title: '教学课件' }] };
    m._cardScan = new Map([['CA', { media: 1, finished: 1 }]]);
    let advances = 0;
    const orig = m.advanceSection;
    m.advanceSection = async (st, outcome) => { advances += 1; return orig(st, outcome); };

    const r = await m.tick();
    ok(advances >= 1, '★ ★ 整节已完成 → 直接 advance（实际 advance=' + advances + '，outcome=' + (r && r.outcome) + '）');
    ok(m.stopReason !== 'card_detect_timeout',
      '★ ★ ★ 不再是 card_detect_timeout 硬停（实际 ' + String(m.stopReason) + '）');
    ok(m.counters.sectionsSkipped === 1 && m.counters.sectionsCompleted === 0,
      '★ 未播过 → skipped+1（实际 completed=' + m.counters.sectionsCompleted + ' skipped=' + m.counters.sectionsSkipped + '）');
  }

  console.log('== X2. 整节已完成 → 不做逐卡采集 ==');
  {
    const src = fs.readFileSync(path.join(__dirname, 'src', 'learn', 'machine.js'), 'utf8');
    const a = src.indexOf('D-081（复测 v0.3.11，必现硬停）');
    const b = src.indexOf('const cardStep = await this._ensureCardsScanned(st);');
    ok(a > 0 && b > a, '★ ★ 源码顺序：D-081 早退在 _ensureCardsScanned 之前（早退@' + a + ' < 采集@' + b + '）');

    const m = mkMachine();
    let scanned = 0;
    m._ensureCardsScanned = async () => { scanned += 1; return null; };
    m.gatherState = async () => mkSt({ done: true });
    await m.tick();
    ok(scanned === 0, '★ ★ 整节已完成 → 一次逐卡采集都没发（实际 ' + scanned + '）');
  }

  console.log('== X3. 并集对「无目标点卡(noTarget)」放行（C2 单元保证）==');
  {
    const src = fs.readFileSync(path.join(__dirname, 'src', 'learn', 'machine.js'), 'utf8');
    ok(/if \(r\.noTarget\) continue;/.test(src), '★ ★ 源码：并集跳过 noTarget 卡（不再永久 fail-closed）');

    const m = mkMachine();
    m.gatherState = async () => mkSt({ done: false });
    m._currentTitle = '1.2';
    m._cardCollect = { key: K, state: 'multi', startedAt: Date.now(), total: 2, title: '1.2',
      cards: [{ i: 0, seq: 1, num: 0, total: 2, cardid: 'CA', title: '教学视频' },
              { i: 1, seq: 2, num: 1, total: 2, cardid: 'CB', title: '教学课件' }] };
    const st1 = mkSt({ done: false });

    /* 反例：未采集 → 仍 fail-closed（fail-closed 本身不能被这次修改废掉） */
    m._cardScan = new Map([['CA', { media: 1, finished: 1 }]]);
    ok(m._cardsUnionDone(st1) === false,
      '★ ★ 反例：有卡完全没采集 → 仍然 false（fail-closed 未被废掉）');

    /* 正例：该卡已明确「无目标类任务点」→ 放行 */
    m._cardScan = new Map([['CA', { media: 1, finished: 1 }], ['CB', { media: 0, finished: 0, noTarget: true }]]);
    ok(m._cardsUnionDone(st1) === true,
      '★ ★ ★ noTarget 卡不再阻塞 → 并集 true（实际 ' + m._cardsUnionDone(st1) + '）');

    /* 反例：failed 卡仍不许参与通过 */
    m._cardScan = new Map([['CA', { media: 1, finished: 1 }], ['CB', { media: 0, finished: 0, failed: true }]]);
    ok(m._cardsUnionDone(st1) === false, '★ ★ failed 卡仍然不许通过（D-073 的约束未被破坏）');
  }

  console.log('== X4. 两处 card 超时都有「整节已完成 → 软跳过」守卫（防御纵深）==');
  {
    const src = fs.readFileSync(path.join(__dirname, 'src', 'learn', 'machine.js'), 'utf8');
    const guards = (src.match(/整节已完成 → 软跳过并切下一节/g) || []).length;
    ok(guards >= 2, '★ ★ ★ 切卡等待超时 + 卡片清单超时两处都有软跳过（实际 ' + guards + ' 处）');
    ok(/cardNoTargetSettleMs/.test(src) && /noTarget: true/.test(src),
      '★ 有 noTarget 记录与 cardNoTargetSettleMs 配置');
    /* 行为：整节已完成时，tick 根本不会走到超时分支（A 早退先接管） */
    const m = mkMachine();
    m._lastInventory = { at: Date.now(), tasks: [] };
    m.gatherState = async () => mkSt({ done: true });
    m._cardAwait = { cardid: 'CB', since: Date.now() - 600000 };
    m._cardCollect = { key: K, state: 'multi', startedAt: Date.now(), total: 1, title: 'x',
      cards: [{ i: 0, seq: 1, num: 0, total: 1, cardid: 'CB', title: 'y' }] };
    m._cardScan = new Map();
    let advances = 0;
    const orig = m.advanceSection;
    m.advanceSection = async (st, outcome) => { advances += 1; return orig(st, outcome); };
    /* ★ D-110：现在 orig 是**真实** advanceSection（记账在它内部），
       它会一路走到 pickNextSection 并正常收尾，所以这里要桩掉点击/等页。 */
    m.clickFound = async () => ({ ok: true, note: 'fake' });
    m.waitLoad = async () => true;
    await m.tick();
    /* 要守的语义没变：**不许硬停在 card_detect_timeout**。
       真实 advanceSection 走完后停在 toc_end_reached 是正常收尾（在 NORMAL_STOP 里），
       以前这条写 `!m.stopReason` 是因为桩函数根本不导航、永远不停；
       那不是产品行为，是桩造成的假象。 */
    ok(advances >= 1 && m.stopReason !== 'card_detect_timeout',
      '★ ★ 整节已完成时不会硬停（advance=' + advances + '，stop=' + String(m.stopReason) + '）');
  }

  console.log('== X5. jump 分支真的导航（源码断言）==');
  {
    const src = fs.readFileSync(path.join(__dirname, 'src', 'learn', 'run.js'), 'utf8');
    const i = src.indexOf("start0.mode === 'jump'");
    const seg = src.slice(i, i + 1800);
    ok(/await machine\.advanceSection\(st0\)/.test(seg),
      '★ ★ ★ jump 分支里调用了 advanceSection（不再只设索引）');
    ok(/起跑跳节结果/.test(seg), '★ 有跳节结果日志（可核对）');
  }

  console.log('');
  try { fs.rmSync(TEST_STATE, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  if (fails.length) { console.log('== 失败 ' + fails.length + ' 项 =='); fails.forEach((f) => console.log('  ✗ ' + f)); process.exit(1); }
  console.log('== 全部通过（' + pass + ' 项）==');
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(2); });