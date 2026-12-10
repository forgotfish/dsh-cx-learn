#!/usr/bin/env node
/* ============================================================================
 * d120-chapter-quiz-reachability.test.cjs —— D-120：章节测验必须真的走得到
 * ============================================================================
 *
 * 【来源】GitHub Issue #2（xlx924 2026-12-04 19:31，0.3.14 实跑两轮 22 节）
 *   `chapterQuiz:"submit"` + `ai.enabled:true`，章节测验**一次都没被处理**：
 *   `[QUIZTAB]` 0 行、`quizzesAnswered/Saved/skippedQuizUnsupported` 全 0。
 *   不是配置没生效 —— 是代码路径结构上走不到。issue 自己给了三条：
 *     1. 并集出口绕过 `greenEarly`（视频只播到 88% 就切节）
 *     2. 并集不看测验（测验卡 media=0/finished=0 → 天然放行）
 *     3. 测验处理只有一个入口，在 `playedEnough` 里 → 没播到判定线的节永远走不到
 *
 * 【这组测试锁什么】
 *   G1  真机 11.3 形状（视频绿 + 只剩测验，submit+AI）→ 并集**不许**判全绿
 *   G2  同一现场 → `_chapterQuizStep` **必须**去开测验（不再等 98.5%）
 *   G3  skip 策略 → 并集照旧放行、触发点不动手（D-088/D-119 的结论不许被我改坏）
 *   G4  save/submit 但**没配 AI** → 等价 skip（D-038），
 *      **不许**出现「并集拦住 + 测验不答」的死锁
 *   G5  greenEarly：平台 88% 就绿、还没到 98.5% → 并集出口不许结算（要先播完）
 *   G6  本章测验已处理过 → 不再重复打开（章级任务，同章多节共用）
 *   G7  还有视频没播完 → **视频优先**，触发点让路（D-115 的教训反向保护）
 *   G8  还有真文档欠账（服务端说没读完）→ 先去文档，不被测验抢道
 *   G9  清单读不到 → 不猜：不拦并集、不动手
 *   G10 生产状态未被本测试改写（D-118 反向保护）
 *
 * 用法：node scripts/run-all-tests.cjs --only=d120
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
process.env.CX_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d120-'));
process.env.CX_QUIZ_MODE = 'skip';

const ROOT = path.join(__dirname, '..');
const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

/* 任务点的 knowledgeid 必须与当前节 chapterId 一致，
   否则 scopeTasksToSection 会判成「别节清单」→ 判据全部走「不猜」分支 */
const CID = '1204559796';
const CARDS = 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?knowledgeid=' + CID;
/* label 是**服务端**给的标签；finished 是页内 class（会滞后）—— 两者故意分开 */
const TP = (kind, finished, label, oid) => ({ kind, finished, label: label || '', objectid: oid || '', frameUrl: CARDS });

const AI_KEY = 'CX_LLM_ASK_URL';
const AI_VAL = 'http://127.0.0.1:1/api/cx-learn/llm-ask';

(async () => {
  const { LearnMachine } = require(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'));
  const { CONFIG, mergeConfig } = require(path.join(ROOT, 'engine', 'src', 'core', 'config.js'));

  function mk(over, opts) {
    const o = opts || {};
    process.env.CX_QUIZ_MODE = o.quizMode || 'skip';
    if (o.ai) process.env[AI_KEY] = AI_VAL; else delete process.env[AI_KEY];
    if (o.aiModel) process.env.CX_LLM_MODEL = o.aiModel; else delete process.env.CX_LLM_MODEL;

    const cfg = mergeConfig(CONFIG, Object.assign({
      ai: { enabled: !!o.ai },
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
    m._currentChapterIdValue = CID;
    /* 桩：切卡/点击一律成功，避免测试依赖真实 DOM */
    m.clickFound = async () => ({ ok: true, layer: 2, text: '章节测验' });
    return m;
  }

  /* 摆现场：本节 = 2 视频（服务端说完成）+ 2 PPT（页内 class 滞后）+ 1 测验（服务端说未完成） */
  function scene(m, tasks, tocUnfinish, over) {
    m._lastInventory = { ok: true, tasks: tasks };
    const it = Object.assign({
      i: 2, title: '11.3 推进新时代的自我革命', done: false, current: true,
      chapterHeader: false, chapterId: CID, unfinish: tocUnfinish,
    }, over || {});
    const items = [
      /* 章头：currentChapterTitle() 取最近一个 chapterHeader 的 title 作为「章」——
         章节测验是**章级**任务（同章多节共用一次），所以夹具必须有章头，
         否则章键会退化成 '§1'，与真机「11.3 只认自己那一章」的行为对不上。 */
      { i: 0, title: '第十一章 新时代', done: false, current: false, chapterHeader: true, chapterId: '', unfinish: 0 },
      { i: 1, title: '11.2 上一节', done: true, current: false, chapterHeader: false, chapterId: '1204559795', unfinish: 0 },
      it,
    ];
    const st = { toc: { found: true, items: items } };
    m._lastState = st;
    m._lastCurIdx = 2;
    m._currentChapterIdValue = CID;
    return st;
  }

  /* 真机 11.3 的任务点形状（缺省） */
  const REAL = () => [
    TP('video', true, '', 'vid1'),
    TP('video', true, '', 'vid2'),
    TP('ppt', false, '', 'aaaa1111'),   /* 页内 class 滞后：服务端没标未完成 */
    TP('ppt', false, '', 'bbbb2222'),
    TP('quiz', false, '任务点未完成', 'quiz1'),  /* ★ 服务端唯一认的欠账 */
  ];
  const withQuizTab = (st) => Object.assign(st, {
    quizTab: { present: true, title: '章节测验', frameId: 'f-quiz' },
  });

  /* ================================================================ G1 */
  console.log('== G1. 真机 11.3 形状（视频绿 + 只剩测验，submit+AI）→ 并集不许判全绿 ==');
  {
    const m = mk(null, { quizMode: 'submit', ai: true });
    const st = withQuizTab(scene(m, REAL(), 1));
    /* 本节 2 张卡都「采过了」：视频卡全绿，测验卡 0/0 */
    m._cardCollect = { key: CID, state: 'multi', total: 2, cards: [
      { cardid: 'c-video', num: 0, title: '视频' },
      { cardid: 'c-quiz', num: 1, title: '章节测验' },
    ], title: '11.3' };
    m._cardScan = new Map([['c-video', { media: 2, finished: 2 }], ['c-quiz', { media: 0, finished: 0 }]]);

    eq(m._quizAnswering(), true, '  submit + AI → 会作答');
    ok(m._cardsUnionDone(st) === false, '★★ 并集不判全绿（测验没做，media/finished 都是 0 的新账不许放行）');
    const settled = await m._trySettleByUnion(st, 'all-cards-collected');
    eq(settled, null, '★ 并集出口不结算（不切节）');
  }

  /* ================================================================ G2 */
  console.log('== G2. 同一现场 → 触发点必须去开测验（不再等播到 98.5%） ==');
  {
    const m = mk(null, { quizMode: 'submit', ai: true });
    const st = withQuizTab(scene(m, REAL(), 1));
    m._cardCollect = { key: CID, state: 'multi', total: 2, cards: [
      { cardid: 'c-video', num: 0, title: '视频' }, { cardid: 'c-quiz', num: 1, title: '章节测验' },
    ], title: '11.3' };
    m._cardScan = new Map([['c-video', { media: 2, finished: 2 }], ['c-quiz', { media: 0, finished: 0 }]]);

    ok(m._pendingQuizTasks(st) && m._pendingQuizTasks(st).pending.length === 1, '  前置：认出 1 个未完成测验');
    const step = await m._chapterQuizStep(st);
    ok(step !== null, '★★ 触发点动手了（Issue #2 的核心：这条以前根本不存在）', step && step.outcome);
    eq(step && step.outcome, 'CHAPTER_QUIZ_OPENED', '★ outcome 是 CHAPTER_QUIZ_OPENED');
    eq(step && step.progress, true, '  记为进展（否则会被「无进展」防呆误杀）');
    eq(m._quizTabOpened, true, '★ 已置 quizTabOpened（下一拍交给 continueChapterQuiz）');
    eq(m._quizTabChapter, m.currentChapterTitle(st), '  记下了是哪一章（章级任务键）');
  }

  /* ================================================================ G3 */
  console.log('== G3. skip 策略 → 并集照旧放行、触发点不动手（不许改坏 D-088/D-119） ==');
  {
    const m = mk(null, { quizMode: 'skip', ai: true });
    const st = withQuizTab(scene(m, REAL(), 1));
    m._cardCollect = { key: CID, state: 'multi', total: 2, cards: [
      { cardid: 'c-video', num: 0, title: '视频' }, { cardid: 'c-quiz', num: 1, title: '章节测验' },
    ], title: '11.3' };
    m._cardScan = new Map([['c-video', { media: 2, finished: 2 }], ['c-quiz', { media: 0, finished: 0 }]]);

    eq(m._quizAnswering(), false, '  skip → 不作答');
    ok(m._cardsUnionDone(st) === true, '★★ 并集照旧放行（策略性留空，不参与阻塞）');
    eq(await m._chapterQuizStep(st), null, '★ 触发点不动手（绝不替主人答记分题）');
    eq(m._quizTabOpened, false, '  没有打开测验标签');
  }

  /* ================================================================ G4 */
  console.log('== G4. save/submit 但没配 AI → 等价 skip（D-038），不许死锁 ==');
  {
    for (const mode of ['save', 'submit', 'none']) {
      const m = mk(null, { quizMode: mode, ai: false });
      const st = withQuizTab(scene(m, REAL(), 1));
      m._cardCollect = { key: CID, state: 'multi', total: 2, cards: [
        { cardid: 'c-video', num: 0, title: '视频' }, { cardid: 'c-quiz', num: 1, title: '章节测验' },
      ], title: '11.3' };
      m._cardScan = new Map([['c-video', { media: 2, finished: 2 }], ['c-quiz', { media: 0, finished: 0 }]]);

      eq(m._chapterQuizMode(), mode, '  [' + mode + '] 模式读到了');
      eq(m._quizAnswering(), false, '  [' + mode + '] 没 AI → 不作答（D-038）');
      /* 关键：不答又拦住 = 本节永远结不了论 = 死锁。所以必须放行。 */
      ok(m._cardsUnionDone(st) === true, '★★ [' + mode + '] 并集放行（不答的题不许阻塞，否则死锁）');
      eq(await m._chapterQuizStep(st), null, '  [' + mode + '] 触发点不动手');
      const gate = m._sectionExitGate(st);
      ok(gate.ok === true, '★★ [' + mode + '] 收尾闸门放行（旧版这里会拦住 → 空转到死）', gate.by);
    }
  }

  /* ================================================================ G5 */
  console.log('== G5. greenEarly：平台 88% 就绿、没到 98.5% → 并集出口不许结算 ==');
  {
    /* Issue #2 最容易看懂的那条日志：视频 412.1 秒只播 362.6 秒（88%）就切节。
       复现：doneNow.ok（平台绿）但本次已起播且没到判定线 → greenEarly 为真。 */
    const m = mk(null, { quizMode: 'skip', ai: false });
    const st = scene(m, REAL(), 1);
    st.video = { found: true, frameId: 'f-vid', objectid: 'vid1', progress: 88, currentTime: 362.6, duration: 412.1, ended: false };
    /* 模拟「本次已起播」+「进节时平台还没绿」→ greenEarly 必须为真 */
    m._markVideoStarted(st.video);
    m._videoEntryDone.set('vid1', false);
    m._videoEntryPct.set('vid1', 0);

    m._cardCollect = { key: CID, state: 'multi', total: 2, cards: [
      { cardid: 'c-video', num: 0, title: '视频' }, { cardid: 'c-quiz', num: 1, title: '章节测验' },
    ], title: '11.3' };
    m._cardScan = new Map([['c-video', { media: 2, finished: 2 }], ['c-quiz', { media: 0, finished: 0 }]]);

    ok(m._videoGreenEarly(st) === true, '★★ 前置：greenEarly 判为真（平台绿但没到判定线）');
    const settled = await m._trySettleByUnion(st, 'all-cards-collected');
    eq(settled, null, '★★ 并集出口不结算（这是 Issue #2 第 1 条：原来它排在 greenEarly 之前）');
  }

  /* ================================================================ G6 */
  console.log('== G6. 本章测验已处理过 → 不重复打开 ==');
  {
    const m = mk(null, { quizMode: 'submit', ai: true });
    const st = withQuizTab(scene(m, REAL(), 1));
    m._cardCollect = { key: CID, state: 'multi', total: 2, cards: [
      { cardid: 'c-video', num: 0, title: '视频' }, { cardid: 'c-quiz', num: 1, title: '章节测验' },
    ], title: '11.3' };
    m._cardScan = new Map([['c-video', { media: 2, finished: 2 }], ['c-quiz', { media: 0, finished: 0 }]]);
    /* 章键由章头决定 —— 用被测代码自己的口径，避免夹具与实现各写一份 */
    m._quizTabDoneFor = m.currentChapterTitle(st);
    eq(m._quizTabDoneFor, '第十一章 新时代', '  前置：章键取自章头');

    ok(m._cardsUnionDone(st) === true, '  已处理过 → 并集放行（本章任务已完成，别卡住别的节）');
    eq(await m._chapterQuizStep(st), null, '  触发点不再重复打开');
  }

  /* ================================================================ G7 */
  console.log('== G7. 还有视频没播完 → 视频优先，触发点让路（D-115 反向保护） ==');
  {
    const m = mk(null, { quizMode: 'submit', ai: true });
    /* ★ 现场必须**没有**文档欠账，否则「视频优先」那条守卫会被 G8 的文档守卫掩盖
       （变异 M105 第一次就没被抓到：文档分支先 return null，把视频守卫的缺失遮住了）。 */
    const st = withQuizTab(scene(m, [
      TP('video', false, '', 'vid1'), TP('video', false, '', 'vid2'),
      TP('quiz', false, '任务点未完成', 'quiz1'),
    ], 2));
    eq(await m._chapterQuizStep(st), null, '★★ 有未播视频 → 不去开测验（否则又是 D-115「抢走视频」）');
    eq(m._quizTabOpened, false, '  没有打开测验标签');
  }

  /* ================================================================ G8 */
  console.log('== G8. 还有真文档欠账（服务端说没读完）→ 先去文档 ==');
  {
    const m = mk(null, { quizMode: 'submit', ai: true });
    /* 服务端明确给那份 PPT 打了「任务点未完成」→ 不许被测验顶包 */
    const tasks = REAL().map((t) => (t.objectid === 'aaaa1111' ? TP('ppt', false, '任务点未完成', 'aaaa1111') : t));
    const st = withQuizTab(scene(m, tasks, 2));
    eq(m._quizOnlyRemainder(m._lastState).only, false, '  前置：不判 quiz-only（服务端说 PPT 没读完）');
    eq(await m._chapterQuizStep(st), null, '★ 不去抢文档的活（文档是必须做完的）');
  }

  /* ================================================================ G9 */
  console.log('== G9. 清单读不到 → 不猜（不拦并集、不动手） ==');
  {
    const m = mk(null, { quizMode: 'submit', ai: true });
    const st = withQuizTab(scene(m, [], 1));
    /* ★ 必须同时摆好卡片表：_cardsUnionDone 先查「本节采集记录是否属于本节」，
       没有记录时会 fail-closed 返回 false —— 那是卡片归属的守卫，不是测验的账。 */
    m._cardCollect = { key: CID, state: 'multi', total: 2, cards: [
      { cardid: 'c-video', num: 0, title: '视频' }, { cardid: 'c-quiz', num: 1, title: '章节测验' },
    ], title: '11.3' };
    m._cardScan = new Map([['c-video', { media: 2, finished: 2 }], ['c-quiz', { media: 0, finished: 0 }]]);
    m._lastInventory = null;
    eq(m._pendingQuizTasks(st), null, '  没有清单 → _pendingQuizTasks 返回 null（不猜）');
    eq(m._cardsUnionDone(st), true, '★ 并集不被「猜出来的测验」阻塞（读不到就不猜）');
    eq(await m._chapterQuizStep(st), null, '★ 触发点不动手（没有证据就不点页面）');
  }

  /* ================================================================ G11 */
  console.log('== G11 D-121：测验没有页面入口 → 不许无限重播（真机 11.3 现场） ==');
  {
    /* 2026-12-07 16:46 真机（政治课 265696927 / 11.3）：
         TOC unfinish=1，服务端清单那 1 个是 quiz（label「任务点未完成」，objectid 空）
         页内：没有「章节测验」标签（tabPresent:false），cardCollect 只有 1 张卡且已采完
         旧行为：D-085「页内绿 vs 目录未完成」→ 反复重播一个早已播完的视频
       这里钉三件事：① 不拦并集 ② 理由写成 chapter-quiz-unreachable ③ 不是 unverified */
    const m = mk(null, { quizMode: 'save', ai: true });
    const st = scene(m, REAL(), 1);                 /* ★ 故意**不**调用 withQuizTab */
    /* 必须用 multi：state='single' 会走「老页面/单卡 → 交回旧逻辑 null」那条早退，
       根本到不了测验判据（第一次写 G11 就栽在这，测试当场把我拦住了）。 */
    m._cardCollect = { key: CID, state: 'multi', total: 1, cards: [{ cardid: 'c1', num: 0, title: '视频' }], title: '11.3' };
    m._cardScan = new Map([['c1', { media: 2, finished: 2 }]]);

    eq(st.quizTab, undefined, '  前置：页面上没有测验标签');
    eq(m._quizReachable(st), false, '★★ _quizReachable=false（没标签、没别的卡可切）');
    ok(m._cardsUnionDone(st) === true, '★★ 并集不拦（拦了换不来动作 → 只会把空转变成死循环）');
    eq(m._pendingQuizTasks(st).pending.length, 1, '  但测验确实还没做（不许假装做过）');

    const ev = require(path.join(ROOT, 'engine', 'src', 'learn', 'evidence.js'));
    eq(ev.classifyOutcome({ by: 'chapter-quiz-unreachable', played: true }), 'played', '  played 优先（真播过就该记 played）');
    eq(ev.classifyOutcome({ by: 'chapter-quiz-unreachable', played: false }), 'skippedUnsupported',
      '★★ 记为已知边界，不是 unverified（否则整门课收尾都判「可疑」，真问题被淹）');
    ok(ev.classifyOutcome({ by: 'page-video-task-finished', played: false }) !== 'skippedUnsupported',
      '  对照：page-video-task-finished 不会被误归到这一类');
  }

  /* ================================================================ G12 */
  console.log('== G12 D-121：有标签时仍要拦（G11 的放行不许变成普遍放行） ==');
  {
    const m = mk(null, { quizMode: 'save', ai: true });
    const st = withQuizTab(scene(m, REAL(), 1));
    m._cardCollect = { key: CID, state: 'multi', total: 1, cards: [{ cardid: 'c1', num: 0, title: '视频' }], title: '11.3' };
    m._cardScan = new Map([['c1', { media: 2, finished: 2 }]]);
    eq(m._quizReachable(st), true, '  有标签 → 够得着');
    ok(m._cardsUnionDone(st) === false, '★★ 并集必须拦住（能答就先去答）');
  }

  /* ================================================================ G10 */
  console.log('== G10. 生产状态未被本测试改写（D-118 反向保护） ==');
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
