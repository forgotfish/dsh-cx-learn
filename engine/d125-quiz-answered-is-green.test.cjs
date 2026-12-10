#!/usr/bin/env node
/* ============================================================================
 * d125-quiz-answered-is-green.test.cjs — 「每题都答完」= 绿（主人口径）
 * ----------------------------------------------------------------------------
 * 主人 2026-12-09 原话（逐字）：
 *   「绿的条件是每个题都答完了，不是以提交成功小节任务完成为成功」
 *
 * 也就是：判据是**题目覆盖度**，不是「交卷成功」，也不是「平台任务点变绿」。
 *
 * 修复前（真机 11.3 实测 04:28:20）：
 *   18 题全部作答 + 点「暂时保存」→ 结算 by:"quiz-saved-draft"
 *   → bucket:"skippedUnsupported"、sectionsCompleted:0、sectionsSkipped:1
 *   → 收尾「⚠ 本轮结果可疑：一节都没真播」→ 报告读成「没刷成」
 *   可那 18 道题一道不少全答了 —— 报告才是错的那一方。
 *
 * 本测试锁：
 *   G1 每题都答完 → by=quiz-all-answered，completed+1，不算 skipped
 *   G2 evidence：quiz-all-answered → PLATFORM_INDEX → platformConfirmed，suspect=false
 *   G3 只答一部分 → 绝不算完成（不许虚报）
 *   G4 D-119/D-115 的「欠账」守卫：本章本轮已答完 → 不再报 quiz-pending-not-skipped
 *   G5 交卷路径仍然独立存在（save 模式下不可达提交）
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d125-'));
process.env.CX_STATE_DIR = TMP;
process.env.CX_QUIZ_MODE = 'save';
process.env.CX_LLM_MODEL = 'test-model';
process.env.CX_LLM_BASE = 'http://127.0.0.1:1/v1';
process.env.CX_LLM_KEY = 'test-key';
delete process.env.CX_LLM_ASK_URL;
process.env.CX_AI_DRYRUN = '0';

const ROOT = path.join(__dirname, '..');
const { LearnMachine } = require(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'));
const { CONFIG, mergeConfig } = require(path.join(ROOT, 'engine', 'src', 'core', 'config.js'));
const Evidence = require(path.join(ROOT, 'engine', 'src', 'learn', 'evidence.js'));
const { humanize } = require(path.join(ROOT, 'engine', 'src', 'core', 'logging.js'));

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass += 1; return; }
  fail += 1; fails.push(name + (extra ? ' — ' + extra : ''));
  console.log('  ✗ ' + name + (extra ? ' — ' + extra : ''));
}
const eq = (a, b, name) => ok(name, a === b, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b));

/* —— 18 题：6 单选 + 6 多选 + 6 判断（真机同构） —— */
function makeBlocks() {
  const out = [];
  for (let i = 0; i < 18; i++) {
    const kind = i < 6 ? 'single' : (i < 12 ? 'multi' : 'judge');
    out.push({
      i, qid: 'q' + i, kind,
      question: (i + 1) + (kind === 'multi' ? '【多选题】' : (kind === 'judge' ? '【判断题】' : '【单选题】')) + ' 题干',
      options: [
        { i: 0, letter: 'A', label: 'A 选项' },
        { i: 1, letter: 'B', label: 'B 选项' },
        { i: 2, letter: 'C', label: 'C 选项' },
        { i: 3, letter: 'D', label: 'D 选项' },
      ],
    });
  }
  return out;
}
function workState(blocks) {
  const bs = blocks || makeBlocks();
  return {
    quiz: {
      present: true, parseable: true, kind: 'chapter_work', blocks: bs,
      options: bs[0].options, question: bs[0].question, frameId: 'F3',
      frameUrl: 'https://mooc1.chaoxing.com/mooc-ans/work/doHomeWorkNew',
    },
    quizTab: null, frames: [], toc: null, video: null,
  };
}

function mk(patch) {
  const cfg = mergeConfig(CONFIG, Object.assign({
    safety: { skipChapterQuiz: false, quizReachableGraceMs: 45000 },
    humanize: { quizThinkMs: [1, 1], clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], longPauseMs: [1, 1], pollMs: [1, 1] },
  }, patch || {}));
  const m = new LearnMachine({},
    { ensureBrowser: async () => ({}), getFrameDocuments: async () => [], evalInFrame: async () => null },
    cfg);
  /* 点击一律成功；保存 / 提交分别记录，防止混淆 */
  m._clickLog = [];
  m.clickFound = async (fid, kind, arg) => {
    m._clickLog.push({ kind, arg });
    if (kind === 'quizBlockSave') return { ok: true, text: '暂时保存', layer: 2 };
    if (kind === 'quizBlockSubmit') return { ok: true, text: '提交', layer: 2 };
    return { ok: true, layer: 2 };
  };
  m.click = async () => ({ ok: true });
  m.gatherState = async () => ({ quiz: { present: false }, frames: [] });
  /* 每题都给一个合法答案：单选 0，多选 [0,1]，判断 1 */
  m.askAI = async (q, opts, img, kind) => 0;
  /* ★ 返回结构必须跟 ai.js 的 decideBatch 一致：{ok, answers:[{id, letters, index, indexList}]}。
     我第一版写成了 {items:[...]}，于是多选题全部拿不到答案，
     夹具里 18 题只答上 12 题 —— 那看起来像「代码坏了」，其实是夹具造假。 */
  m.askAIBatch = async (items) => ({
    ok: true,
    answers: (items || []).map((it) => (it.type === 'multi'
      ? { id: it.id, letters: 'AB', indexList: [0, 1] }
      : { id: it.id, letter: 'A', index: 0, indexList: [0] })),
  });
  m.advanceSection = async (st, o) => { m._lastAdvance = o || {}; m._countSectionOutcome(o); return m._ret('SECTION_ADVANCED'); };
  m.currentChapterTitle = () => '11 章';
  m._currentTitle = '11.3 推进新时代党的自我革命';
  m._currentChapterIdValue = '1204559796';
  return m;
}

(async () => {
  humanize.configure(CONFIG);

  /* =====================================================================
   * G1 · 每题都答完 → completed
   * ===================================================================*/
  {
    const m = mk();
    await m.handleQuiz(workState());
    eq(m._lastAdvance && m._lastAdvance.by, 'quiz-all-answered', 'G1.1 来源是 quiz-all-answered');
    eq(m.counters.sectionsCompleted, 1, 'G1.2 每题都答完 → sectionsCompleted+1');
    eq(m.counters.sectionsSkipped, 0, 'G1.3 且不算 skipped');
    eq(m.counters.quizzesAnswered, 1, 'G1.4 答卷计数 +1');
    const saved = m._clickLog.filter((c) => c.kind === 'quizBlockSave');
    const sub = m._clickLog.filter((c) => c.kind === 'quizBlockSubmit');
    eq(saved.length, 1, 'G1.5 只点了 1 次「保存」');
    eq(sub.length, 0, 'G1.6 save 模式下提交按钮一次都没点（红线）');
    eq(m._lastAdvance && m._lastAdvance.blocks, 18, 'G1.7 记账里带 18 题这个事实');
  }

  /* =====================================================================
   * G2 · evidence 分级：算「平台确认」，不算「策略跳过」，不打可疑
   * ===================================================================*/
  {
    eq(Evidence.tierOf('quiz-all-answered'), Evidence.TIER.PLATFORM_INDEX, 'G2.1 tier = PLATFORM_INDEX');
    eq(Evidence.classifyOutcome({ by: 'quiz-all-answered', played: false, progress: 0 }), 'platformConfirmed',
      'G2.2 归到 platformConfirmed（不是 skippedUnsupported）');
    const s = Evidence.summarize([{ by: 'quiz-all-answered', played: false, progress: 0, section: '11.3' }]);
    eq(s.platformConfirmed, 1, 'G2.3 收尾统计 platformConfirmed=1');
    eq(s.skippedUnsupported, 0, 'G2.4 不算「不支持」');
    eq(s.suspect, false, 'G2.5 不打「本轮结果可疑」');
    eq(Evidence.classifyOutcome({ by: 'quiz-partial-saved', played: false, progress: 0 }), 'skippedUnsupported',
      'G2.6 部分作答仍是已知边界（不算完成）');
  }

  /* =====================================================================
   * G3 · 只答一部分 → 绝不算完成
   * ===================================================================*/
  {
    const m = mk();
    let n = 0;
    m.askAI = async () => (n++ < 6 ? 0 : -1);           /* 只有前 6 题答得出 */
    m.askAIBatch = async () => ({ ok: false, code: 'AI_TRANSPORT_ERROR' });
    await m.handleQuiz(workState());
    eq(m._lastAdvance && m._lastAdvance.by, 'quiz-partial-saved', 'G3.1 来源是 quiz-partial-saved');
    eq(m.counters.sectionsCompleted, 0, 'G3.2 部分作答不加 completed（不许虚报）');
    eq(m.counters.sectionsSkipped, 1, 'G3.3 记 skipped');
    eq(m._clickLog.filter((c) => c.kind === 'quizBlockSubmit').length, 0, 'G3.4 仍然绝不提交');
  }

  /* =====================================================================
   * G4 · 防重复标记不是完成证据；真实完成结果才允许结算
   * ===================================================================*/
  {
    const m = mk();
    m._quizFilledFor = '11 章';
    m._quizResult = { status: 'quiz-partial-saved', answered: 12, total: 18 };
    const toc = { toc: { found: true, items: [{ i: 0, title: '11.3', current: true, done: false, chapterId: '1204559796', unfinish: 1 }] } };
    m._currentChapterIdValue = '1204559796';
    m._currentTitle = '11.3';
    m.currentChapterTitle = () => '11 章';
    m._lastInventory = { ok: true, tasks: [
      { kind: 'ppt', finished: false, frameUrl: 'https://x/knowledge/cards?knowledgeid=1204559796' },
      { kind: 'quiz', finished: false, label: '任务点未完成', frameUrl: 'https://x/knowledge/cards?knowledgeid=1204559796' },
    ] };
    m._quizAnswering = () => true;
    eq(m._sectionExitGate(toc).by, 'quiz-pending-not-skipped', 'G4.1 去重标记不能把部分答题升级为完成');
    m._quizResult = { status: 'quiz-all-answered', answered: 18, total: 18 };
    eq(m._sectionExitGate(toc).by, 'quiz-all-answered', 'G4.2 全部答完的结果允许结算');
    eq(m._ret('WAIT_QUIZ_MOUNT').waiting, true, 'G4.3 卷子挂载宽限期走显式等待计时');
    eq(m._ret('WAIT_QUIZ_MOUNT').progress, false, 'G4.4 等待不伪报进展');
  }

  /* =====================================================================
   * G5 · 交卷路径独立存在，但在 save 模式下不可达
   * ===================================================================*/
  {
    const m = mk();
    await m.handleQuiz(workState());
    eq(m._clickLog.filter((c) => c.kind === 'quizBlockSubmit').length, 0, 'G5.1 save 模式绝不走提交');
    /* 显式 submit 模式才走提交（红线：必须显式配置） */
    const m2 = mk({ safety: { skipChapterQuiz: false, chapterQuizSubmitMode: 'submit' } });
    m2._chapterQuizMode = () => 'submit';
    await m2.handleQuiz(workState());
    eq(m2._clickLog.filter((c) => c.kind === 'quizBlockSubmit').length, 1, 'G5.2 显式 submit 才会点提交');
  }

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\n' + '='.repeat(70));
  console.log('D-125「每题答完 = 绿」：' + (fail === 0 ? '全部通过' : '有失败') + '  ' + pass + ' 通过 / ' + fail + ' 失败');
  if (fail) { console.log('失败项：'); fails.forEach((f) => console.log('  · ' + f)); }
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL ' + ((e && e.stack) || e)); process.exit(1); });
