#!/usr/bin/env node
/* ============================================================================
 * d083-observability.test.cjs —— 「看得见」的回归测试（D-083）
 * ============================================================================
 * 来源（Issue #1，2026-11-29 23:09 复测）：
 *   4.1 用户开了 AI 作答，但独立测验小节被红线静默跳过 —— 日志里**看不出**
 *       是「开关没生效」还是「被红线挡了」；`QUIZTAB` 更是零行，
 *       连「没标签」和「没走到」都无法区分。
 *   4.2 长跑被平台会话上限打断后，要回答「下次从哪继续」必须翻 4 小时日志。
 *   第六节 4：D-082 的取证窗口被 D-081 的 noTarget 软放行关掉了，
 *       document 结构再没人能采到 —— 必须改成**跑课顺手就采**。
 *
 * 本测试分五段（每段都有正例 + 反例，按 INVARIANTS I7）：
 *   Q1 quiz 红线：action 恒 never，但 reason 必须说清开关状态
 *   Q2 无视频 quiz 小节：计入 skippedQuizUnsupported，且开关开着时打冲突告警
 *   Q3 测验决策日志：tabPresent=false 也给出 decision=no-quiz-tab（可证伪）
 *   Q4 document 卡片：noTarget 时自动落快照，带 cardDom；同节只落一张
 *   Q5 停机定位：_resumeInfo 给出第几项/共几项/剩几项，且写进 learn.json
 *
 * 用法：node engine/d083-observability.test.cjs
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.CX_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d083-'));

const E = require(path.join(__dirname, 'chaoxing-autolearn.js'));
const T = require(path.join(__dirname, 'src', 'learn', 'taskpoints.js'));

let pass = 0;
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass += 1; console.log('  \u2713 ' + name); }
  else { fails.push(name); console.log('  \u2717 ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}

const cfg = E.mergeConfig(E.CONFIG, {
  humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseEveryOps: [99, 99], longPauseMs: [1, 1], pollMs: [1, 1] },
  safety: { maxLoadRetries: 2, maxNoVideoWaitTicks: 0, cardNoTargetSettleMs: 1 },
});
E.humanize.configure(cfg.humanize);

function fakeAdapter(over) {
  const a = {
    engine: 'fake',
    clicks: [],
    navigations: [],
    url: 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=500',
    async navigate(u) { this.navigations.push(u); this.url = u; },
    async getCurrentUrl() { return this.url; },
    async ensureBrowser() { return {}; },
    async getFrameDocuments() { return [{ frameId: 'top', url: this.url, isTop: true }]; },
    async evalInFrame() { return null; },
    async click(_f, rect) { this.clicks.push(rect && rect.__kind); return { mode: 'fake' }; },
    async jsClick() { return { ok: true }; },
    async getText() { return ''; },
    async getAllCookies() { return null; },
    async screenshot() { return ''; },
    async screenshotClip() { return ''; },
  };
  return Object.assign(a, over || {});
}

function state(over) {
  return Object.assign({
    url: 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=500',
    topUrl: 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=500',
    frames: [], dialogs: [], human: [], loginInvalid: false,
    video: { found: false }, videoFrameId: null, videoQuiz: null,
    quiz: { present: false }, quizTab: { present: false },
    toc: {
      found: true, layer: 2, sel: '.posCatalog_select', frameId: 'top',
      items: [
        { i: 0, title: '1.1 已完成节', done: true, current: false, chapterId: '499' },
        { i: 1, title: '1.8.4 课堂小测', done: false, current: true, chapterId: '500' },
        { i: 2, title: '1.9 后面的节', done: false, current: false, chapterId: '501' },
      ],
    },
  }, over || {});
}

/* 让「当前任务点」被判成 quiz 的最小证据：一个 work iframe 的任务点 */
function quizInventory() {
  return {
    at: Date.now(),
    tasks: [{ kind: 'quiz', finished: false, label: '任务点未完成', objectid: '', iframeSrc: '/ananas/modules/work/index.html', module: 'insertwork' }],
  };
}

(async () => {
  /* ================================================================== Q1 */
  console.log('== Q1. quiz 红线：action 恒 never，reason 必须说清开关状态 ==');
  {
    const base = await T.decideTaskPoint(T.TASK_KIND.QUIZ);
    ok(base.action === 'never', '★ 无 ctx 时仍 never（实际 ' + base.action + '）');
    ok(/chapterQuiz=skip|AI 未开/.test(base.reason), '原因说明了「开关没开」（' + base.reason.slice(0, 60) + '…）');

    const on = await T.decideTaskPoint(T.TASK_KIND.QUIZ, { quizMode: 'save', aiEnabled: true });
    ok(on.action === 'never', '★ ★ 开关全开也不改变 never（红线不变）');
    ok(on.reason.indexOf('chapterQuiz=save') >= 0, '原因带上了 chapterQuiz=save', on.reason);
    ok(on.reason.indexOf('AI=on') >= 0, '原因带上了 AI=on', on.reason);
    ok(on.reason.indexOf('独立测验小节不自动作答') >= 0, '★ 明确说「独立测验小节不自动作答」', on.reason);

    const off = await T.decideTaskPoint(T.TASK_KIND.QUIZ, { quizMode: 'save', aiEnabled: false });
    ok(off.reason.indexOf('AI=off') >= 0, 'AI 关时原因写 AI=off', off.reason);

    const skipped = await T.decideTaskPoint(T.TASK_KIND.QUIZ, { quizMode: 'skip', aiEnabled: true });
    ok(skipped.reason.indexOf('chapterQuiz=skip') >= 0, 'skip 档原因写 chapterQuiz=skip', skipped.reason);

    /* 反例：红线不能外溢到别的类型 */
    const doc = await T.decideTaskPoint(T.TASK_KIND.DOCUMENT, { quizMode: 'save', aiEnabled: true });
    ok(doc.action !== 'never', '★ document 不受 quiz 红线影响（实际 ' + doc.action + '）');
  }

  /* ================================================================== Q2 */
  console.log('== Q2. 无视频 quiz 小节：单独计数 + 开关开着时打冲突告警 ==');
  {
    /* ★ 必须用独立 cfg：cfg 是共享对象，直接改 m.cfg.safety 会污染后面的用例
       （第一版就踩了这个坑：Q3 全部被判成 skip-by-mode）。 */
    const cfgOn = E.mergeConfig(cfg, { safety: { skipChapterQuiz: false, answerChapterQuiz: true, chapterQuizSubmitMode: 'save' } });
    const a = fakeAdapter();
    const m = new E.LearnMachine(a, cfgOn);
    m._lastCurIdx = 1;
    m._lastInventory = quizInventory();
    m.gatherState = async () => state();

    const before = m.counters.skippedQuizUnsupported;
    const conflictsBefore = (JSON.stringify(E.logger.tail(200)).match(/开关已开但不支持独立测验小节/g) || []).length;
    const r = await m.tick();
    ok(m.counters.skippedQuizUnsupported === before + 1,
      '★ skippedQuizUnsupported +1（' + before + ' → ' + m.counters.skippedQuizUnsupported + '）');
    ok(m.counters.sectionsSkipped >= 1, '仍然计入 skipped（语义不变）');
    /* 推进结果取决于目录点击能否成功；这里只要求「没有卡住、没有静默成功」 */
    ok(r.outcome === 'SECTION_ADVANCED' || r.outcome === 'TOC_CLICK_FAIL' || m.stopReason !== null,
      '按 skip 推进（outcome=' + r.outcome + '，stopReason=' + m.stopReason + '）');
    const conflictsAfter = (JSON.stringify(E.logger.tail(200)).match(/开关已开但不支持独立测验小节/g) || []).length;
    ok(conflictsAfter === conflictsBefore + 1, '★ 开关开着 → 新增一条「开关与红线冲突」告警（' + conflictsBefore + '→' + conflictsAfter + '）');
    const tail = JSON.stringify(E.logger.tail(80));
    ok(/"chapterQuiz":"save"/.test(tail), '告警里带 chapterQuiz=save');
    ok(a.clicks.length === 0 || a.clicks.every((x) => x !== 'quizBlockSubmit'), '★ 没有提交测验（红线仍然生效）', JSON.stringify(a.clicks));
  }

  {
    /* 反例：开关全关时不该刷「冲突」告警，但计数仍要如实 +1 */
    const cfgOff = E.mergeConfig(cfg, { safety: { skipChapterQuiz: true } });
    const a = fakeAdapter();
    const m = new E.LearnMachine(a, cfgOff);
    m._lastCurIdx = 1;
    m._lastInventory = quizInventory();
    m.gatherState = async () => state();
    delete process.env.CX_LLM_ASK_URL;
    delete process.env.CX_LLM_MODEL;
    const conflictsBefore = (JSON.stringify(E.logger.tail(200)).match(/开关已开但不支持独立测验小节/g) || []).length;
    await m.tick();
    ok(m.counters.skippedQuizUnsupported === 1, '开关全关也如实计数（=1）', String(m.counters.skippedQuizUnsupported));
    const conflictsAfter = (JSON.stringify(E.logger.tail(200)).match(/开关已开但不支持独立测验小节/g) || []).length;
    ok(conflictsAfter === conflictsBefore, '★ 开关全关时没有误报「冲突」（' + conflictsBefore + '→' + conflictsAfter + '）');
  }

  /* ================================================================== Q3 */
  console.log('== Q3. 测验决策日志：没标签也要能证伪 ==');
  {
    const cfgOn = E.mergeConfig(cfg, { safety: { skipChapterQuiz: false, answerChapterQuiz: true, chapterQuizSubmitMode: 'save' } });
    delete process.env.CX_QUIZ_MODE;
    const m = new E.LearnMachine(fakeAdapter(), cfgOn);
    m._currentTitle = '1.3 有视频的节';
    m._currentChapterIdValue = '600';
    const st = state({ quizTab: { present: false } });
    m._quizTabDoneFor = null;

    const d1 = m._noteQuizDecision(st);
    ok(d1 && d1.decision === 'no-quiz-tab', '★ tabPresent=false → decision=no-quiz-tab（实际 ' + (d1 && d1.decision) + '）');
    ok(d1.tabPresent === false, 'decision 里带 tabPresent=false');

    const d2 = m._noteQuizDecision(st);
    ok(d2 && d2.decision === 'no-quiz-tab', '同节第二次调用返回同一决策（返回值不节流）');

    m._currentTitle = '1.4 另一个节';
    const d3 = m._noteQuizDecision(state({ quizTab: { present: true, title: '章节测验' } }));
    ok(d3.decision === 'will-open-tab', '★ 有标签 → will-open-tab（实际 ' + d3.decision + '）');

    m._quizTabDoneFor = d3.chapter;
    const d4 = m._noteQuizDecision(state({ quizTab: { present: true, title: '章节测验' } }));
    ok(d4.decision === 'already-handled-this-chapter', '本章已处理 → already-handled-this-chapter（实际 ' + d4.decision + '）');

    /* 反例：mode=skip 时应优先报 skip-by-mode，不要被「没标签」掩盖 */
    const mSkip = new E.LearnMachine(fakeAdapter(), E.mergeConfig(cfg, { safety: { skipChapterQuiz: true } }));
    mSkip._currentTitle = '1.5 某节';
    const d5 = mSkip._noteQuizDecision(state({ quizTab: { present: false } }));
    ok(d5.decision === 'skip-by-mode', '★ skip 档优先报 skip-by-mode（实际 ' + d5.decision + '）');

    const tail = JSON.stringify(E.logger.tail(120));
    ok(/章节测验决策/.test(tail), '★ 决策被写进日志（QUIZTAB）');
    ok(/no-quiz-tab/.test(tail), '日志里能搜到 no-quiz-tab —— 复测可据此区分「没标签」与「没走到」');
  }

  /* ================================================================== Q4 */
  console.log('== Q4. document 卡片：noTarget 时自动落快照（带 cardDom），同节只落一张 ==');
  {
    const a = fakeAdapter();
    const m = new E.LearnMachine(a, cfg);
    m._currentTitle = '1.5 教学课件节';
    m._lastCardDom = {
      attach: 1,
      nodes: [
        { d: 0, tag: 'div', cls: 'ans-attach-ct videoContainer', mod: '' },
        { d: 1, tag: 'iframe', cls: '', mod: 'insertpdf' },
        { d: 2, tag: 'span', cls: 'ans-doc-title', mod: '' },
      ],
    };
    m._lastInventory = { at: Date.now(), tasks: [{ kind: 'document', finished: false, label: '' }] };

    const p1 = await m._captureDocumentCardSnapshot(state(), { title: '教学课件' }, 'card-abc');
    ok(!!p1 && fs.existsSync(p1), '★ 快照文件已落盘（' + String(p1) + '）');
    const j = JSON.parse(fs.readFileSync(p1, 'utf8'));
    ok(j.reason === 'document_card_seen', 'reason=document_card_seen');
    ok(!!j.cardDom && Array.isArray(j.cardDom.nodes), '★ 快照里带 cardDom（复现包可直接用）', JSON.stringify(j.cardDom && j.cardDom.nodes.length));
    ok(j.cardDom.nodes.length === 3, 'cardDom 节点数与现场一致（3）');
    ok(j.tasks.length === 1 && j.tasks[0].kind === 'document', '任务点类型保留 document');
    ok(typeof j.counters === 'object' && j.counters !== null, '带 counters（便于对照）');

    const p2 = await m._captureDocumentCardSnapshot(state(), { title: '教学课件' }, 'card-abc');
    ok(p2 === '', '★ 同一节第二次调用不再落盘（防刷盘）');

    m._docSnapDone = false;
    const p3 = await m._captureDocumentCardSnapshot(state(), { title: '教学课件' }, 'card-xyz');
    ok(!!p3 && p3 !== p1, '换节后可再落一张');

    ok(!!m._cardDomSummary(), '★ _cardDomSummary 有输出');
    const sum = m._cardDomSummary();
    ok(sum.iframes === 1, '摘要统计出 1 个 iframe（实际 ' + sum.iframes + '）');
    ok(/iframe/.test(sum.tags), '摘要 tags 含 iframe（' + sum.tags + '）');
  }

  /* ================================================================== Q5 */
  console.log('== Q5. 停机定位：_resumeInfo + 写进 learn.json ==');
  {
    const m = new E.LearnMachine(fakeAdapter(), cfg);
    m._currentTitle = '1.11.3 变化之巨';
    m._lastCurIdx = 20;
    m._lastState = state({
      toc: {
        found: true, layer: 2, sel: '.posCatalog_select', frameId: 'top',
        items: Array.from({ length: 25 }, (_, i) => ({
          i, title: 't' + i, done: i < 18, current: i === 20, chapterId: String(700 + i),
        })),
      },
    });
    const r = m._resumeInfo();
    ok(r.section === '1.11.3 变化之巨', 'section 正确');
    ok(r.index === 21, '★ index 是 1-based（20 → 21，实际 ' + r.index + '）');
    ok(r.total === 25, 'total=25（实际 ' + r.total + '）');
    ok(r.done === 18, 'done=18（实际 ' + r.done + '）');
    ok(r.remaining === 7, 'remaining=7（实际 ' + r.remaining + '）');
    ok(typeof r.elapsedMs === 'number', 'elapsedMs 是数字');

    /* 反例：目录读不到时不能炸 */
    const m2 = new E.LearnMachine(fakeAdapter(), cfg);
    m2._lastState = null;
    const r2 = m2._resumeInfo();
    ok(r2 && r2.total === 0 && r2.index === 0, '没目录时给 0 而不是抛错', JSON.stringify(r2));

    /* 真落盘：stop() 必须把 resume 写进 learn.json（宿主再合并到 state.json） */
    const m3 = new E.LearnMachine(fakeAdapter(), cfg);
    m3._currentTitle = '1.11.3 变化之巨';
    m3._lastCurIdx = 20;
    m3._lastState = m._lastState;
    m3.fatalStop('LOGIN_REQUIRED', '登录态失效（top:passport2.chaoxing.com pwField=true）');
    /* state-bus 把 FILES.learn（'engine/.state/learn.json'）解析到 STATE_ROOT 下 */
    const learnPath = path.join(process.env.CX_STATE_DIR, 'engine', '.state', 'learn.json');
    ok(fs.existsSync(learnPath), 'learn.json 已写入（' + learnPath + '）');
    const learn = JSON.parse(fs.readFileSync(learnPath, 'utf8'));
    ok(!!learn.resume, '★ learn.json 里有 resume 段');
    ok(learn.resume.index === 21 && learn.resume.remaining === 7,
      'resume 内容正确（index=' + (learn.resume && learn.resume.index) + ' remaining=' + (learn.resume && learn.resume.remaining) + '）');
    ok(learn.stopReason === 'LOGIN_REQUIRED', 'stopReason 一并落盘');

    const tail = JSON.stringify(E.logger.tail(40));
    ok(/下次登录后从该节继续/.test(tail), '★ LOGIN_REQUIRED 时给出「从该节继续」的提示');
  }

  console.log('');
  if (fails.length) {
    console.log('== 失败 ' + fails.length + ' 项 / 通过 ' + pass + ' 项 ==');
    fails.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  console.log('== 全部通过（' + pass + ' 项）==');
})().catch((e) => {
  console.error('FATAL: ' + ((e && e.stack) || e));
  process.exit(1);
});
