#!/usr/bin/env node
/* ============================================================================
 * d115-quiz-skip-gate.test.cjs — 「跳过测验」不许替本节下「结束」的判决（D-115）
 * ============================================================================
 *
 * 【真机来源（2026-12-05，政治课 265696927，11.3 推进新时代党的自我革命）】
 *   09:01:38.006 [WAIT_LOAD] 新节视频已就绪 {duration:119.9, retries:2}
 *   09:01:38.082 [ADVANCE]   页内绿标与目录矛盾：不跳过，继续播（D-085）
 *   09:01:38.087 [QUIZ]      章节测验：按安全策略跳过（不答题）{blockCount:12}
 *   09:01:38.087 [ADVANCE]   本节结算：本次没播过 → skipped+1 {by:chapter-quiz-skipped}
 *   09:01:38.087 [ADVANCE]   已到收尾点，停机 {reason:toc_end_reached}
 *
 *   119.9 秒的视频已经加载好、5 毫秒前刚被判「继续播」，**一帧都没播**就整轮停机，
 *   而且结算成 skipped + 正常收尾。平台侧核对：41 小节里 40 个完成，只有 11.3 挂着
 *   2 个未完成任务点（1 个视频 + 1 个策略跳过的章节测验）。
 *
 * 【病根】
 *   `handleQuiz()` 的「按策略跳过章节测验」出口直接 `advanceSection()`，
 *   **绕过了 D-088 的整节闸门**（正常出口 L1454 / L3153 都要先问 `_sectionTaskDone`）。
 *   于是「视频还欠着」被测验跳过顺手判成了「本节结束」。
 *
 * 【这组测试锁什么】
 *   1. 本节还有未完成的视频/文档任务点 → 跳过测验后**不切节、不记账、不停机**
 *   2. 本节任务点都做完了 → 才允许 `by:'chapter-quiz-skipped'` 切节
 *   3. 读不到任务点清单 → 不猜，但**必须留痕**（可证伪，不许静默）
 *   4. 最后一节被跳过且仍有未完成任务点 → 不许报 `toc_end_reached`（要报还有活儿）
 *   5. 报告口径：`_resumeInfo()` 不把章标题算成小节
 *
 * 【为什么不能把 quiz 塞进 AUTO_KINDS】
 *   D-088 已写明那会造出 D-074 的「永远差一个」死循环：
 *   测验是「策略性留空」，视频/文档是「必须做完」，两者不能同一口径。
 * ==========================================================================*/
'use strict';

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

/* ★★ D-118：`CX_STATE_DIR` 必须在**任何引擎模块被 require 之前**设好。
   病根：`engine/state-bus.js` 是模块加载时就把 `STATE_ROOT` 定死的
   （`const STATE_ROOT = process.env.CX_STATE_DIR ? ... : ROOT`）。
   本文件原来把 `process.env.CX_STATE_DIR = mkdtemp(...)` 写在
   `require(machine.js)` **之后**，于是 state-bus 早就锁定了生产目录，
   这些用例的 `stop()` / `advanceSection()` 把假数据写进了
   `engine/.state/learn.json` 与 `events.ndjson`（现场留下
   `outcomes[0].note = "test"`、`resume.total = 1`、三条 3 毫秒内的 stop 事件）。
   和 D-116 是同一类错误：**测试碰了生产目录**。--- */
const PROD_LEARN = path.join(__dirname, '.state', 'learn.json');
const PROD_EVENTS = path.join(__dirname, '.state', 'events.ndjson');
const statOr = (p) => { try { const s = fs.statSync(p); return s.size + '@' + s.mtimeMs; } catch (_) { return 'absent'; } };
const PROD_BEFORE = { learn: statOr(PROD_LEARN), events: statOr(PROD_EVENTS) };
process.env.CX_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d115-'));

const ROOT = path.join(__dirname, '..');
const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

const CID = '1204559824';
const CARDS = 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?knowledgeid=' + CID;
const t = (kind, finished, oid) => ({ kind, finished, objectid: oid || '', frameUrl: CARDS });

const ENV_KEYS = ['CX_LLM_ASK_URL', 'CX_LLM_MODEL', 'CX_QUIZ_MODE'];
const BK = {}; for (const k of ENV_KEYS) BK[k] = process.env[k];
const setEnv = (o) => { for (const k of ENV_KEYS) delete process.env[k]; for (const k of Object.keys(o || {})) process.env[k] = o[k]; };

(async () => {
  const { LearnMachine } = require(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'));
  const { CONFIG, mergeConfig } = require(path.join(ROOT, 'engine', 'src', 'core', 'config.js'));
  const { humanize } = require(path.join(ROOT, 'engine', 'src', 'core', 'logging.js'));

  /* 状态目录已在文件顶部隔离（D-118），这里只做一次自证 */
  ok(String(process.env.CX_STATE_DIR).indexOf(os.tmpdir()) === 0,
    '★ 状态目录是临时目录（' + process.env.CX_STATE_DIR + '）');

  function mk(over) {
    const cfg = mergeConfig(CONFIG, Object.assign({
      ai: { enabled: false },
      humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseMs: [1, 1], pollMs: [10, 20] },
      safety: { quizIgnoreMax: 3, chapterQuizSubmitMode: 'skip' },
      mode: 'all',
      maxSections: 999,
    }, over || {}));
    humanize.configure(cfg.humanize);
    const adapter = {
      async evalInFrame(f, e) {
        const m = String(e).match(/__cx\.find\(("[^"]*")/);
        if (m) return { ok: true, layer: 1, note: 'mock', rect: { x: 1, y: 1, w: 1, h: 1 } };
        return null;
      },
      async click() { return { ok: true }; },
      async jsClick() { return { ok: false, reason: 'no' }; },
      async getFrameDocuments() { return []; },
      async getCurrentUrl() { return CARDS; },
    };
    const m = new LearnMachine(adapter, cfg);
    m._chapterQuizMode = () => 'skip';
    m._currentTitle = '11.3 推进新时代党的自我革命';
    m.captureQuizBlock = async () => '';
    m.emitDetectedQuestions = () => [];
    m.clickFound = async () => ({ ok: true, note: 'fake' });
    m.waitLoad = async () => true;
    m.gatherState = async () => ({ quiz: { present: false }, frames: [] });
    return m;
  }

  /* 目录：一节，还没完成（unfinish=2 = 视频 + 章节测验） */
  function tocOne(over) {
    return {
      found: true, layer: 2, sel: '.posCatalog_select', frameId: 'top',
      items: [Object.assign({
        i: 0, title: '11.3 推进新时代党的自我革命', done: false, current: true,
        chapterId: CID, unfinish: 2, taskTotal: 2, chapterHeader: false,
      }, over || {})],
    };
  }
  /* 页面上的章节测验（.TiMu × 2） */
  function workState(toc) {
    return {
      topUrl: CARDS, frames: [], toc: toc || tocOne(),
      quiz: {
        present: true, kind: 'chapter_work', parseable: true, frameId: 'top', layer: 1,
        question: '题', options: [{ letter: 'A' }, { letter: 'B' }],
        blocks: [
          { i: 0, kind: 'single', question: '题1', options: [{ letter: 'A' }, { letter: 'B' }] },
          { i: 1, kind: 'single', question: '题2', options: [{ letter: 'A' }, { letter: 'B' }] },
        ],
      },
    };
  }

  /* ================================================================ G1 */
  console.log('== G1 真机形状：视频还没播 + 章节测验 → 跳过测验**不许**判本节结束 ==');
  {
    setEnv({});
    const m = mk();
    /* 任务点：视频「页内绿标」但其实没播（进度 1.9%），目录说本节还有 2 个未完成 */
    m._lastInventory = { tasks: [t('video', true, 'v1'), t('quiz', false, 'q1')] };
    const st = workState();
    st.video = { found: true, duration: 119.9, progress: 1.9, ended: false };

    const r = await m.handleQuiz(st);
    eq(r, null, '★★ 返回 null（本拍不接管），不是任何 outcome');
    eq((m.outcomes || []).length, 0, '★★ 不许记账（11.3 当时被记成 skipped 了）');
    eq(m.stopReason, null, '★★ 不许停机（当时直接 toc_end_reached）');
    eq(m.counters.sectionsSkipped, 0, '★ 不许算成 skipped');
    eq(m.counters.quizzesSkipped || 0, 0, '★ 也不许算成「测验已跳过」——什么都没做');
    eq(m._videoSeenThisSection, false, '★ 不许置「本节视频已见过」（视频一帧没播，别让后续轮次不再回来）');
  }

  /* ================================================================ G2 */
  console.log('\n== G2 视频真播完了、文档也做完了 → 才允许按策略跳过测验并切节 ==');
  {
    setEnv({});
    const m = mk();
    m._lastInventory = { tasks: [t('video', true, 'v1'), t('ppt', true, 'p1'), t('quiz', false, 'q1')] };
    const st = workState(tocOne({ done: false, unfinish: 1 }));
    st.video = { found: true, duration: 119.9, progress: 100, ended: true };
    /* 目录「整节完成」= done 且没有待办数（_currentSectionDone 的判据） */
    st.toc = tocOne({ done: true, unfinish: 0 });

    const r = await m.handleQuiz(st);
    ok(r && r.outcome === 'ALL_DONE', '切节走到收尾（唯一一节），实际 ' + JSON.stringify(r && r.outcome));
    eq((m.outcomes || []).length, 1, '★ 落了 1 条账（D-101：切节必须记账）');
    eq(m.outcomes && m.outcomes[0].by, 'chapter-quiz-skipped', '来源是 chapter-quiz-skipped');
    eq(m.stopReason, 'toc_end_reached', '本节确实做完了 → 收尾理由照旧');
  }

  /* ================================================================ G3 */
  console.log('\n== G3 目录没标完成，但任务点全绿 → 也算做完（不靠目录标记） ==');
  {
    setEnv({});
    const m = mk();
    m._lastInventory = { tasks: [t('video', true, 'v1'), t('quiz', false, 'q1')] };
    const st = workState(tocOne({ done: false, unfinish: 1 }));
    st.video = { found: true, duration: 119.9, progress: 100, ended: true };

    const r = await m.handleQuiz(st);
    eq(m.outcomes && m.outcomes[0] && m.outcomes[0].by, 'chapter-quiz-skipped',
      '★ 任务点全绿（测验不算欠账）→ 允许切节');
    ok(!!r, '有返回 outcome（不是 null）');
  }

  /* ================================================================ G4 */
  console.log('\n== G4 还有没做的 PPT → 不许切节（D-088 的口径不许被绕过） ==');
  {
    setEnv({});
    const m = mk();
    m._lastInventory = { tasks: [t('video', true, 'v1'), t('ppt', false, 'p1'), t('quiz', false, 'q1')] };
    const st = workState(tocOne({ done: false, unfinish: 1 }));
    st.video = { found: true, duration: 119.9, progress: 100, ended: true };

    const r = await m.handleQuiz(st);
    eq(r, null, '★ 文档欠账也算「本节没做完」→ 不接管');
    eq((m.outcomes || []).length, 0, '不记账');
    eq(m.counters.sectionsSkipped, 0, '不算跳过');
  }

  /* ================================================================ G5 */
  console.log('\n== G5 读不到任务点清单 → 不猜，但必须留痕（可证伪） ==');
  {
    setEnv({});
    const m = mk();
    m._lastInventory = null;                        /* 探针没跑成 */
    const st = workState();
    const r = await m.handleQuiz(st);
    ok(!!r, '★ 仍然接管（沿用旧行为，不让整轮卡死在这里）');
    eq(m.outcomes && m.outcomes[0] && m.outcomes[0].by, 'chapter-quiz-skipped', '照旧记账');
    const tail = JSON.stringify(require(path.join(ROOT, 'engine', 'src', 'core', 'logging.js')).logger.tail(80));
    ok(/D-115：本节任务点清单读不到/.test(tail), '★★ 打了「读不到」的痕 —— 静默跳过是不可接受的');
  }

  /* ================================================================ G6 */
  console.log('\n== G6 闸门本身出错不许把整轮卡死（fail-open，但留痕） ==');
  {
    setEnv({});
    const m = mk();
    m._sectionTaskDone = () => { throw new Error('boom'); };
    const st = workState();
    const r = await m.handleQuiz(st);
    ok(!!r, '★ 闸门抛错 → 按旧行为放行（宁可多跑一节，不要整轮死在这里）');
    eq(m.outcomes && m.outcomes[0] && m.outcomes[0].by, 'chapter-quiz-skipped', '照旧记账');
  }

  /* ================================================================ G7 */
  console.log('\n== G7 最后一节仍有未完成任务点 → 不许报 toc_end_reached ==');
  {
    setEnv({});
    const m = mk();
    m._lastInventory = { tasks: [t('video', false, 'v1'), t('quiz', false, 'q1')] };
    const st = workState(tocOne({ done: false, unfinish: 2 }));
    st.video = { found: true, duration: 119.9, progress: 1.9, ended: false };
    m._lastState = st;
    m._lastCurIdx = 0;

    const r = await m.advanceSection(st, { by: 'chapter-quiz-skipped', note: 'test' });
    eq(m.stopReason, 'toc_end_unfinished', '★★ 报「还有活儿没干」，不是「正常收尾」');
    eq(m.stoppedNormally, false, '★ 这不是正常收尾（NORMAL_STOP 不含它）');
    ok(!!r, '有返回');
    const tail = JSON.stringify(require(path.join(ROOT, 'engine', 'src', 'core', 'logging.js')).logger.tail(80));
    ok(/D-115：已到收尾点，但本节还有未完成的任务点/.test(tail), '★ 错误日志点明 pendingKinds 可核对');
  }

  /* ================================================================ G8 */
  console.log('\n== G8 最后一节真做完了 → toc_end_reached 照旧（别把正常收尾也改了） ==');
  {
    setEnv({});
    const m = mk();
    m._lastInventory = { tasks: [t('video', true, 'v1'), t('quiz', false, 'q1')] };
    const st = workState(tocOne({ done: true, unfinish: 0 }));
    st.video = { found: true, duration: 119.9, progress: 100, ended: true };
    m._lastState = st;
    m._lastCurIdx = 0;
    /* 让本节按「真播过」记账：否则收尾会因为「一节都没真播」被打成可疑（D-086），
       那是另一条规则，不该混进这条断言里。 */
    m._maxProgressThisSection = 100;
    m._maxAdvanceThisSection = 120;

    await m.advanceSection(st, { by: 'chapter-quiz-skipped', note: 'test' });
    eq(m.stopReason, 'toc_end_reached', '★ 真做完了就是正常收尾');
    eq(m.stoppedNormally, true, '★ 仍然是正常收尾');
  }

  /* ================================================================ G9 */
  console.log('\n== G9 报告口径：章标题不是小节（resume.total / tocDone） ==');
  {
    setEnv({});
    const m = mk();
    const items = [];
    /* 2 个章头 + 3 个小节，模拟真机「41 小节 + 11 个章头 = 52 项」的形状 */
    items.push({ i: 0, title: '第一章', done: false, current: false, chapterHeader: true, chapterId: '1' });
    items.push({ i: 1, title: '1.1', done: true, current: false, chapterHeader: false, chapterId: '11' });
    items.push({ i: 2, title: '1.2', done: true, current: false, chapterHeader: false, chapterId: '12' });
    items.push({ i: 3, title: '第二章', done: false, current: false, chapterHeader: true, chapterId: '2' });
    items.push({ i: 4, title: '2.1', done: false, current: true, chapterHeader: false, chapterId: '21' });
    m._lastState = { toc: { found: true, items } };
    m._lastCurIdx = 4;

    const r = m._resumeInfo();
    eq(r.total, 3, '★★ total 只数小节（3），不数章头（旧口径会给 5）');
    eq(r.tocDone, 2, 'tocDone=2（章头不算完成）');
    eq(r.tocRemaining, 1, '★ tocRemaining=1（旧口径会给 3）');
    eq(r.tocChapterHeaders, 2, '章头单独报，总数对不上时不用人去数');
    eq(r.index, 3, '★ index 是「第几节」（1-based），不是第几项');
    eq(r.section, '11.3 推进新时代党的自我革命', 'section 仍取当前节标题');
  }

  /* ★★ D-118 反向保护：本文件跑完，生产状态必须一个字节都没动。
     这条断言不是为了证明"今天对"，而是谁哪天又把状态目录指回生产（或把
     CX_STATE_DIR 挪到 require 之后），这里当场红 —— D-116 和本条的教训一样：
     测试的隔离边界要按**可写资源**数，不按"我记得设了环境变量"数。 */
  const prodNow = { learn: statOr(PROD_LEARN), events: statOr(PROD_EVENTS) };
  ok(prodNow.learn === PROD_BEFORE.learn,
    '★★ 生产 learn.json 未被本测试改写（' + PROD_BEFORE.learn + '）');
  ok(prodNow.events === PROD_BEFORE.events,
    '★★ 生产 events.ndjson 未被追加（' + PROD_BEFORE.events + '）');

  console.log('');
  if (fails.length) {
    console.log('== 失败 ' + fails.length + ' 项 / 通过 ' + pass.length + ' 项 ==');
    fails.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  console.log('== 全部通过（' + pass.length + ' 项）==');
})().catch((e) => {
  console.error('FATAL: ' + ((e && e.stack) || e));
  process.exit(1);
}).finally(() => {
  for (const k of ENV_KEYS) { if (BK[k] === undefined) delete process.env[k]; else process.env[k] = BK[k]; }
});
