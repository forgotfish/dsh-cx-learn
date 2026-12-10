#!/usr/bin/env node
/* ============================================================================
 * d119-quiz-only-remainder.test.cjs —— D-119：只剩章节测验，不许算到文档头上
 * ============================================================================
 *
 * 【来源】2026-12-05 真机 11.3（这门课的**测验计入**必做任务点，与历史样本不同）：
 *   · 目录 jobUnfinishCount = 1，那一项是章节测验
 *   · 但 `sectionTaskDone()` 只统计 AUTO_KINDS（不含 quiz）→ done:false
 *   · pendingKinds 里永远看不到 quiz → 引擎把账算到两份 PPT 头上
 *   · 空转 5 轮（≈70s）后以 `doc_task_unfinished` 把**整门课**停掉
 *   · 而主人早就知道：PPT 是完成的，欠的是测验
 *
 * 【这组测试锁什么】
 *   1. 目录剩余能被「带 任务点未完成 标签的测验」解释完 → 判 quiz-only
 *   2. 只要有非测验任务点被服务端标了「未完成」→ **不许**判 quiz-only（不许被顶包）
 *   3. 目录说 unfinish > 测验数 → 不判 quiz-only（说明还有别的东西欠着）
 *   4. quiz-only 时：文档循环不再空转、收尾闸门放行、停机原因报
 *      `toc_end_quiz_skipped`（不是 toc_end_reached，也不是 doc_task_unfinished）
 *   5. 没有 unfinish 数 / 没有清单 → 不猜（only:false）
 *
 * 用法：node scripts/run-all-tests.cjs --only=d119
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/* ★ D-118：隔离目录必须在 require 引擎之前设 */
const PROD_LEARN = path.join(__dirname, '.state', 'learn.json');
const PROD_EVENTS = path.join(__dirname, '.state', 'events.ndjson');
const statOr = (p) => { try { const s = fs.statSync(p); return s.size + '@' + s.mtimeMs; } catch (_) { return 'absent'; } };
const PROD_BEFORE = { learn: statOr(PROD_LEARN), events: statOr(PROD_EVENTS) };
process.env.CX_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d119-'));
process.env.CX_QUIZ_MODE = 'skip';

const ROOT = path.join(__dirname, '..');
const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

/* 任务点的 knowledgeid 必须与当前节的 chapterId 一致，
   否则 scopeTasksToSection 会判成「别节清单」→ sec.ok=false → 闸门走 no-inventory 分支 */
const CID = '1204559796';
const CARDS = 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?knowledgeid=' + CID;
/* 任务点夹具：iconLabel 是**服务端**给的标签，finished 是页内 class（会滞后） */
const TP = (kind, finished, iconLabel, oid) => ({ kind, finished, iconLabel: iconLabel || '', objectid: oid || '', frameUrl: CARDS });

(async () => {
  const { LearnMachine } = require(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'));
  const { CONFIG, mergeConfig } = require(path.join(ROOT, 'engine', 'src', 'core', 'config.js'));

  function mk(over) {
    const cfg = mergeConfig(CONFIG, Object.assign({
      ai: { enabled: false },
      humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseMs: [1, 1], pollMs: [1, 1] },
      safety: { quizIgnoreMax: 3, chapterQuizSubmitMode: 'skip', docTaskMaxTries: 5, docTaskRetryGapMs: 1 },
      mode: 'all',
      maxSections: 999,
    }, over || {}));
    const adapter = {
      getFrameDocuments: async () => [], evalInFrame: async () => null,
      click: async () => ({ ok: true }), jsClick: async () => ({ ok: true }),
      getText: async () => '', navigate: async () => {}, screenshot: async () => ({}),
    };
    const m = new LearnMachine(adapter, cfg);
    m._currentTitle = '11.3 推进新时代的自我革命';
    m._currentChapterIdValue = '1204559796';
    return m;
  }

  /* 摆一个「本节 = 2 视频 + 2 PPT + 1 测验」的现场，并让当前节是 11.3 */
  /* 返回一个"本节状态"对象；`_currentTocItem(st)` 读的是 st.toc.items，
     所以夹具必须把 toc 放进**传进去的那个 st**，放进 _lastState 是无效的。 */
  function scene(m, tasks, tocUnfinish) {
    m._lastInventory = { ok: true, tasks: tasks };
    const items = [
      { i: 0, title: '11.2 上一节', done: true, current: false, chapterHeader: false, chapterId: '1204559795', unfinish: 0 },
      { i: 1, title: '11.3 推进新时代的自我革命', done: false, current: true, chapterHeader: false, chapterId: '1204559796', unfinish: tocUnfinish },
    ];
    const st = { toc: { found: true, items: items } };
    m._lastState = st;
    m._lastCurIdx = 1;
    m._currentChapterIdValue = '1204559796';
    return st;
  }

  const VIDEOS = [TP('video', true, '', 'vid1'), TP('video', true, '', 'vid2')];

  /* ================================================================ G1 */
  console.log('== G1. 只剩测验（真机 11.3 现场）→ 判 quiz-only ==');
  {
    const m = mk();
    /* 关键：两份 PPT 的页内 class 说"没完成"（滞后），但服务端只报 1 项未完成，就是测验 */
    const st1 = scene(m, VIDEOS.concat([
      TP('ppt', false, '', 'aaaa1111'), TP('ppt', false, '', 'bbbb2222'),
      TP('quiz', false, '任务点未完成', 'quiz1'),
    ]), 1);
    const r = m._quizOnlyRemainder(st1);
    ok(r.only === true, '★★ 判为「只剩测验」（真机 11.3 就是这个形状）', JSON.stringify(r));
    eq(r.unfinish, 1, '  unfinish=1（服务端口径）');
    eq(r.quizLabeled, 1, '  带「任务点未完成」标签的测验 1 个');

    const gate = m._sectionExitGate(m._lastState);
    ok(gate.ok === true, '★★ 收尾闸门放行（否则整门课会被停掉）');
    eq(gate.by, 'chapter-quiz-policy', '★ 放行理由是 chapter-quiz-policy（不是 all-taskpoints-finished）');
  }

  /* ================================================================ G2 */
  console.log('== G2. 有一份文档被服务端标了「未完成」→ 不许被测验顶包 ==');
  {
    const m = mk();
    const st1 = scene(m, VIDEOS.concat([
      TP('ppt', false, '任务点未完成', 'aaaa1111'),
      TP('ppt', false, '', 'bbbb2222'),
      TP('quiz', false, '任务点未完成', 'quiz1'),
    ]), 1);
    const r = m._quizOnlyRemainder(m._lastState);
    ok(r.only === false, '★★ 不判 quiz-only（服务端明说 PPT 没读完）', JSON.stringify(r));
    eq(r.blockedBy, 'labeled-non-quiz-pending', '  拦下来的原因写清楚');
    const gate = m._sectionExitGate(m._lastState);
    ok(gate.ok === false, '★ 闸门仍然拦住（不许放过真欠账）');
  }

  /* ================================================================ G3 */
  console.log('== G3. 目录 unfinish 比测验数大 → 说明还欠别的 ==');
  {
    /* G3a：只有 1 个测验带标签，服务端却报 2 —— 标签数与剩余数不符，一律不判 */
    const m = mk();
    const st1 = scene(m, VIDEOS.concat([TP('quiz', false, '任务点未完成', 'quiz1')]), 2);
    const r = m._quizOnlyRemainder(m._lastState);
    ok(r.only === false, '★ 不判 quiz-only（1 个带标签的项解释不了 2 个欠账）', JSON.stringify(r));
    eq(r.blockedBy, 'unfinish-mismatch-labeled', '  原因=unfinish-mismatch-labeled（标签数与剩余数不等）');

    /* G3b：标签数对上（2 个都标了未完成，其中一份是文档）→ 走「被文档顶包」那条拦 */
    const m2 = mk();
    scene(m2, VIDEOS.concat([
      TP('ppt', false, '任务点未完成', 'aaaa1111'),
      TP('quiz', false, '任务点未完成', 'quiz1'),
    ]), 2);
    const r2 = m2._quizOnlyRemainder(m2._lastState);
    ok(r2.only === false, '★★ 不判 quiz-only（剩余里有一份文档）', JSON.stringify(r2));
    eq(r2.blockedBy, 'labeled-non-quiz-pending', '  原因=labeled-non-quiz-pending');

    /* G3c：测验 2 个带标签，剩余 3 → 标签数与剩余数不等 */
    const m3 = mk();
    scene(m3, VIDEOS.concat([
      TP('quiz', false, '任务点未完成', 'quiz1'),
      TP('quiz', false, '任务点未完成', 'quiz2'),
    ]), 3);
    eq(m3._quizOnlyRemainder(m3._lastState).only, false, '★ 剩余数(3) > 带标签项数(2) → 不判');
  }

  /* ================================================================ G4 */
  console.log('== G4. 这门课测验不计入（历史样本）→ 行为不许变 ==');
  {
    const m = mk();
    /* 测验没有「任务点未完成」标签，unfinish=1 来自真·文档 */
    const st1 = scene(m, VIDEOS.concat([
      TP('ppt', false, '', 'aaaa1111'),
      TP('quiz', false, '', 'quiz1'),
    ]), 1);
    const r = m._quizOnlyRemainder(m._lastState);
    ok(r.only === false, '★★ 没有带标签的测验 → 不判 quiz-only（老样本行为不变）', JSON.stringify(r));
    eq(r.blockedBy, 'no-labeled-quiz', '  原因=no-labeled-quiz');
    ok(m._sectionExitGate(m._lastState).ok === false, '★ 闸门照旧拦住，走原来的文档路线');
  }

  /* ================================================================ G5 */
  console.log('== G5. 没有清单 / 没有 unfinish 数 → 不猜 ==');
  {
    const m = mk();
    m._lastInventory = null;
    scene(m, [], 1);
    m._lastInventory = null;
    eq(m._quizOnlyRemainder(m._lastState).only, false, '没有清单 → only:false');
    const m2 = mk();
    scene(m2, VIDEOS.concat([TP('quiz', false, '任务点未完成', 'q')]), undefined);
    eq(m2._quizOnlyRemainder(m2._lastState).only, false, '没有 unfinish 数 → only:false');
  }

  /* ================================================================ G6 */
  console.log('== G6. quiz-only 时文档循环不再空转（D-093 的 5 轮烧钱） ==');
  {
    const m = mk();
    const st1 = scene(m, VIDEOS.concat([
      TP('ppt', false, '', 'aaaa1111'), TP('ppt', false, '', 'bbbb2222'),
      TP('quiz', false, '任务点未完成', 'quiz1'),
    ]), 1);
    let frameCalls = 0;
    m.adapter.getFrameDocuments = async () => { frameCalls += 1; return []; };
    const step = await m._ensureDocTasksDone(m._lastState);
    eq(step, null, '★ 直接返回 null（不进文档重试）');
    eq(frameCalls, 0, '★★ 一次 frame 都没去读（旧版这里会滚 5 轮）');
    eq(m._docTries || 0, 0, '★ 尝试计数没有涨');
  }

  /* ================================================================ G7 */
  console.log('== G7. 收尾停机原因说真话（不是 toc_end_reached） ==');
  {
    const m = mk();
    const st1 = scene(m, VIDEOS.concat([
      TP('ppt', false, '', 'aaaa1111'), TP('ppt', false, '', 'bbbb2222'),
      TP('quiz', false, '任务点未完成', 'quiz1'),
    ]), 1);
    let stopped = null;
    m.stop = (r) => { stopped = r; };
    m.clickFound = async () => ({ ok: true, note: 'fake' });
    /* 目录只剩当前节 → advance 会走 stop 分支 */
    m._lastState.toc.items = m._lastState.toc.items.slice(0, 2);
    const r7 = await m.advanceSection(m._lastState, { by: 'chapter-quiz-skipped' });
    eq(stopped, 'toc_end_quiz_skipped', '★★ 停机原因 = toc_end_quiz_skipped（真话）');
    ok(r7 && r7.outcome === 'ALL_DONE', '  返回 ALL_DONE（正常收尾）');
    const src = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'), 'utf8');
    ok(/NORMAL_STOP[\s\S]{0,200}toc_end_quiz_skipped/.test(src),
      '★ 该原因已登记进 NORMAL_STOP（否则会被当成失败）');
  }

  /* ================================================================ G9 */
  console.log('== G9. 模式 × 有没有 AI：该作的题不许被吞，不该作的题不许死锁（Issue #2 / D-120） ==');
  {
    /* Issue #2（xlx924 2026-12-04）：`chapterQuiz:"submit"` + AI 开着跑两轮，
       章节测验一次没被处理。如果 D-119 的出口在这种情形下也放行，
       就等于把"本就该作答的测验"当成"策略跳过"吞掉 —— 让 #2 更严重。

       ★ D-120 把判据从「模式」换成「模式 **且** 配了 AI」（`_quizAnswering()`），
       因为 handleQuiz 里有一条更靠前的规则（D-038 主人原话「没配 AI 通道时…直接不答」）：
       没配 AI 的 save/submit 在作答层等价于 skip。旧判据只看模式，会造出死锁：
       闸门永远不放行，而测验又永远不会被答 —— 这一节永远结不了论。
       所以两种情形要**分开钉住**：

         有 AI → 闸门拦住（不许吞掉），并且文档循环也要短路（滚 PDF 是白烧）
         无 AI → 等价 skip：闸门放行（strategy=policy），文档循环同样短路，
                 绝不允许「拦住但不答」造成空转 */
    const AI_KEYS = ['CX_LLM_ASK_URL', 'CX_LLM_MODEL'];
    const savedAi = AI_KEYS.map((k) => process.env[k]);

    for (const withAi of [true, false]) {
      for (const mode of ['save', 'submit', 'none']) {
        process.env.CX_QUIZ_MODE = mode;
        if (withAi) process.env.CX_LLM_ASK_URL = 'http://127.0.0.1:1/api/cx-learn/llm-ask';
        else AI_KEYS.forEach((k) => { delete process.env[k]; });

        const m = mk();
        scene(m, VIDEOS.concat([
          TP('ppt', false, '', 'aaaa1111'), TP('ppt', false, '', 'bbbb2222'),
          TP('quiz', false, '任务点未完成', 'quiz1'),
        ]), 1);
        const tag = mode + (withAi ? '+AI' : '+无AI');
        eq(m._chapterQuizMode(), mode, '  当前策略=' + mode);
        eq(m._quizAnswering(), withAi, '  ' + tag + '：_quizAnswering()=' + withAi);

        const gate = m._sectionExitGate(m._lastState);
        if (withAi) {
          ok(gate.ok === false, '★★ ' + tag + '：闸门不放行（不许把要做的测验吞掉）', gate.by);
          eq(gate.by, 'quiz-pending-not-skipped', '  ' + tag + '：理由是 quiz-pending-not-skipped');
        } else {
          /* 没 AI = 不答（D-038）。这时若还拦住，本节永远结不了论 → 死锁，所以必须放行。 */
          ok(gate.ok === true, '★★ ' + tag + '：等价 skip → 闸门放行（否则死锁）', gate.by);
          eq(gate.by, 'chapter-quiz-policy', '  ' + tag + '：按策略留空收尾');
        }
        ok(m._quizOnlyRemainder(m._lastState).only === true,
          '  ' + tag + '：判据本身仍识别出「只剩测验」');

        /* ★ D-120：文档短路**与模式无关**。原来只在 skip 时短路，
           save/submit 下照旧滚 5 轮 ≈70s 才用 doc_task_unfinished 停整门课；
           而「只剩测验」是服务端结论，跟我们要不要答这道题无关 —— 滚 PDF 永远是白烧。 */
        const step = await m._ensureDocTasksDone(m._lastState);
        eq(step, null, '  ' + tag + '：文档循环被短路（不许白烧 5 轮）');
      }
    }
    process.env.CX_QUIZ_MODE = 'skip';
    AI_KEYS.forEach((k, i) => { if (savedAi[i] === undefined) delete process.env[k]; else process.env[k] = savedAi[i]; });
  }

  /* ================================================================ G8 */
  console.log('== G8. 生产状态未被本测试改写（D-118 反向保护） ==');
  {
    const now = { learn: statOr(PROD_LEARN), events: statOr(PROD_EVENTS) };
    ok(now.learn === PROD_BEFORE.learn, '★★ 生产 learn.json 未变（' + PROD_BEFORE.learn + '）');
    ok(now.events === PROD_BEFORE.events, '★★ 生产 events.ndjson 未追加');
  }

  console.log('');
  if (fails.length) {
    console.log('== 失败 ' + fails.length + ' 项 / 通过 ' + pass.length + ' 项 ==');
    fails.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  console.log('== 全部通过（' + pass.length + ' 项）==');
})().catch((e) => { console.error('FATAL: ' + ((e && e.stack) || e)); process.exit(1); });
