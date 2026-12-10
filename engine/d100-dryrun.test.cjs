#!/usr/bin/env node
/* ============================================================================
 * d100-dryrun.test.cjs — dryRun 必须真的拦住点击（D-100）
 * ============================================================================
 *
 * 【缺陷】
 *   CONFIG 注释写着「只判定不点选」，UI 上标「仅判定」，但 machine 里判
 *   「用不用 AI」只看 process.env.CX_LLM_ASK_URL / CX_LLM_MODEL，
 *   **没有任何一处读 cfg.ai.dryRun**。于是 dryRun 只是一个写进审计日志的字段：
 *   记分题照样被 AI 点选，保存/提交照样点。
 *
 * 【这组测试锁的口径】
 *   R1 dryRun=true + 记分页 → 一次点击都没有、不保存、不提交
 *   R2 dryRun=true + 记分页 → 仍然问 AI（干跑要能记录「本来会选什么」）
 *   R3 dryRun=true + 非记分弹层 → 仍按老语义点首个（否则弹层挡住播放器）
 *   R4 dryRun=false → 行为不变（该点就点）
 *   R5 接线与默认值：引擎真的读 cfg.ai.dryRun；闸门在点击之前；默认 dryRun=true
 *
 * 【两个坑（都踩过，写在这里省下一次）】
 *   1. 必须调 handleQuiz(st)，不能调 maybeHandleChapterQuiz —— 后者只点标签就 return 'pending'。
 *   2. 「记点击」必须挂在 adapter.click 上。LearnMachine.clickFound 的流程是
 *        adapter.evalInFrame('__cx.find(kind,arg)') → ok → adapter.click(frameId, rect)
 *      machine 有自己的 clickFound，永远不会调适配器的同名方法；
 *      在适配器上写 clickFound 记不到任何东西（第一版 clicks 恒为空）。
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

const MACHINE_SRC = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'), 'utf8');
const CFG_SRC = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'core', 'config.js'), 'utf8');
const CFG_PATH = path.join(ROOT, 'engine', 'src', 'core', 'config.js');

const { LearnMachine } = require(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'));
const { CONFIG, mergeConfig } = require(CFG_PATH);
const { humanize } = require(path.join(ROOT, 'engine', 'src', 'core', 'logging.js'));

/* —— 环境：AI 通道必须「可用」，否则记分页直接按 skip 处理，压根到不了 dryRun 闸门 —— */
const ENV_KEYS = ['CX_LLM_ASK_URL', 'CX_LLM_MODEL', 'CX_QUIZ_MODE'];
const ENV_BACKUP = {};
for (const k of ENV_KEYS) ENV_BACKUP[k] = process.env[k];
function setEnv(o) {
  for (const k of ENV_KEYS) delete process.env[k];
  for (const k of Object.keys(o || {})) process.env[k] = o[k];
}

function makeFakeAdapter() {
  const clicks = [];
  const finds = [];
  return {
    clicks, finds,
    async ensureBrowser() { return true; },
    async getCurrentUrl() { return 'http://mock/knowledge/cards?knowledgeid=1'; },
    async getFrameDocuments() { return [{ frameId: 'top', url: 'http://mock/x', isTop: true }]; },
    async evalInFrame(frameId, expr) {
      const s = String(expr);
      const m = s.match(/__cx\.find\(("[^"]*")/);
      if (m) {
        const kind = JSON.parse(m[1]);
        finds.push({ kind });
        return { ok: true, layer: 1, note: 'mock-find', rect: { x: 10, y: 20, w: 100, h: 24 } };
      }
      return null;
    },
    async click(frameId, rect) { clicks.push({ frameId, rect }); return { ok: true }; },
    async jsClick() { return { ok: false, reason: 'test-no-jsclick' }; },
    async navigate() { return true; },
    async shutdown() { return true; },
  };
}

function mkMachine(adapter, aiOver) {
  const cfg = mergeConfig(CONFIG, {
    ai: Object.assign({ enabled: true, dryRun: true, provider: 'host', batchSize: 1 }, aiOver || {}),
    humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseMs: [1, 1], pollMs: [10, 20] },
    safety: { quizIgnoreMax: 3, skipChapterQuiz: false, answerChapterQuiz: true, chapterQuizSubmitMode: 'save' },
  });
  humanize.configure(cfg.humanize);
  const m = new LearnMachine(adapter, cfg);
  m.askAI = async () => 1;                                  /* 永远选 B */
  m.askAIBatch = async () => ({ ok: false, code: 'TEST_NO_BATCH' });
  m.captureQuizBlock = async () => '';
  m.emitDetectedQuestions = () => [];
  m.advanceSection = async () => ({ progress: true, outcome: 'ADVANCED' });
  return m;
}

/** 记分作业页（2 道单选，有 blocks ⇒ isWorkPage=true） */
function workState() {
  return {
    topUrl: 'http://mock/work/doHomeWorkNew?courseId=1',
    frames: [], toc: null,
    quiz: {
      present: true, kind: 'chapter_work', parseable: true, frameId: 'top', layer: 1,
      question: '题', options: [{ letter: 'A', label: '选项A' }, { letter: 'B', label: '选项B' }],
      blocks: [
        { i: 0, kind: 'single', question: '题1', options: [{ letter: 'A' }, { letter: 'B' }] },
        { i: 1, kind: 'single', question: '题2', options: [{ letter: 'A' }, { letter: 'B' }] },
      ],
    },
  };
}

/** 非记分随堂弹层（无 blocks ⇒ isWorkPage=false） */
function popupState() {
  return {
    topUrl: 'http://mock/knowledge/cards?knowledgeid=1',
    frames: [], toc: null,
    quiz: {
      present: true, kind: 'popup_quiz', parseable: true, frameId: 'top', layer: 1,
      question: '随堂题', options: [{ letter: 'A', label: 'A' }, { letter: 'B', label: 'B' }],
      blocks: [],
    },
  };
}

(async () => {
  try {
    console.log('== R1 dryRun=true + 记分页：一次点击都没有 ==');
    {
      setEnv({ CX_LLM_ASK_URL: 'http://127.0.0.1:1/ask' });
      const ad = makeFakeAdapter();
      const m = mkMachine(ad, { dryRun: true });
      const r = await m.handleQuiz(workState());
      eq(ad.clicks.length, 0, '★★ 记分页上一次物理点击都没有（选项/保存/提交都没有）',
        'find 过的元素：' + JSON.stringify(ad.finds.map((f) => f.kind)) + ' 点击：' + JSON.stringify(ad.clicks));
      eq(r && r.outcome, 'ADVANCED', '流程仍然往前走（切下一节），不卡在测验页', r && r.outcome);
      eq(m.counters.quizzesDryRun, 1, '★ 计入 quizzesDryRun（可观测，不是静默不做事）');
      eq(m.counters.quizzesAnswered, 0, '没有交卷');
      eq(m.counters.quizzesSaved, 0, '没有保存草稿');
      eq(m._quizFilledFor, m.currentChapterTitle(workState()), '标记本节已处理（防重复进同一节）');
    }

    console.log('\n== R2 dryRun=true 仍然问 AI（干跑要能记录「本来会选什么」）==');
    {
      setEnv({ CX_LLM_ASK_URL: 'http://127.0.0.1:1/ask' });
      const ad = makeFakeAdapter();
      const m = mkMachine(ad, { dryRun: true });
      let asked = 0;
      m.askAI = async () => { asked += 1; return 1; };
      await m.handleQuiz(workState());
      eq(asked, 2, '★ 两道题都问了 AI（不是「干脆不跑 AI」）', asked);
      eq(ad.clicks.length, 0, '问归问，仍然一下都没点');
    }

    console.log('\n== R3 dryRun=true + 非记分弹层：仍点首个（否则弹层挡住播放器）==');
    {
      /* 非记分弹层只在 CX_QUIZ_MODE=ai 时才走作答（老语义），否则直接忽略 */
      setEnv({ CX_LLM_ASK_URL: 'http://127.0.0.1:1/ask', CX_QUIZ_MODE: 'ai' });
      const ad = makeFakeAdapter();
      const m = mkMachine(ad, { dryRun: true });
      const r = await m.handleQuiz(popupState());
      ok(ad.clicks.length > 0, '★ 非记分弹层仍会点击（dryRun 的作用域只限记分页）',
        JSON.stringify(ad.finds.map((f) => f.kind)));
      ok(!!(r && ['QUIZ_ANSWERED', 'QUIZ_FILLED_ONLY', 'QUIZ_SUBMIT_SKIPPED_INCOMPLETE', 'ADVANCED', 'QUIZ_SAVED_NO_BUTTON'].indexOf(String(r.outcome)) >= 0),
        '流程有明确 outcome', r && r.outcome);
    }

    console.log('\n== R4 dryRun=false：行为不变（该点就点）==');
    {
      setEnv({ CX_LLM_ASK_URL: 'http://127.0.0.1:1/ask' });
      const ad = makeFakeAdapter();
      const m = mkMachine(ad, { dryRun: false });
      await m.handleQuiz(workState());
      ok(ad.clicks.length >= 2, '★ 关掉 dryRun 后照常点选项（至少 2 题）',
        'find: ' + JSON.stringify(ad.finds.map((f) => f.kind)) + ' 点击数：' + ad.clicks.length);
      eq(m.counters.quizzesDryRun || 0, 0, '不计入 dryRun');
    }

    console.log('\n== R5 接线与默认值 ==');
    {
      const code = MACHINE_SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      /* 真实写法是 `!!((this.cfg && this.cfg.ai && this.cfg.ai.dryRun) === true) && isWorkPage`，
         所以别用 /\.dryRun\s*===\s*true/ 这种严格相邻的正则（第一版就是这么错的）。 */
      ok(/dryRun\s*\)\s*===\s*true|dryRun\s*===\s*true/.test(code) && /cfg\.ai/.test(code),
        '★ machine 里真的读了 cfg.ai.dryRun（不是只写注释）',
        (code.match(/.{0,60}dryRun.{0,20}/) || [''])[0].trim());
      ok(/quizzesDryRun/.test(code), '★ 有 quizzesDryRun 计数');
      /* 闸门必须落在「点击之前」：先看它出现在第一个 quiz 点击调用之前 */
      const iGate = code.indexOf('if (dryRun)');
      const iOptionClick = code.indexOf("'quizBlockOption'");
      const iSaveClick = code.indexOf("'quizBlockSave'");
      ok(iGate > 0 && iOptionClick > 0 && iGate < iOptionClick,
        '★ dryRun 闸门排在选项点击之前', 'gate@' + iGate + ' option@' + iOptionClick);
      const iGate2 = code.indexOf('if (dryRun)', iGate + 1);
      ok(iGate2 > 0 && iSaveClick > 0 && iGate2 < iSaveClick,
        '★ 还有第二个 dryRun 闸门排在「保存」之前', 'gate2@' + iGate2 + ' save@' + iSaveClick);
      const cfgComment = CFG_SRC.slice(CFG_SRC.indexOf('AI 答题策略'), CFG_SRC.indexOf('AI 答题策略') + 700);
      ok(!/点选仍走原盲试/.test(cfgComment), '★ 旧注释「点选仍走原盲试」已改（不再描述错误行为）');
      ok(/记分页一个选项都不点/.test(cfgComment), '新注释写明真实语义');
      /* ★ D-124：原来这条断言用正则匹配源码里「dryRun: true」这几个字 ——
         那测的是代码长什么样，不是行为。dryRun 现在可以由 CX_AI_DRYRUN 覆盖
         （插件一直在注入该变量，引擎之前却从不读），所以改成**行为断言**：
         不设环境变量时，默认必须是 true（安全默认：先只判定）。 */
      {
        const saved = process.env.CX_AI_DRYRUN
        delete process.env.CX_AI_DRYRUN
        const cfgPath = require.resolve(path.join(ROOT, 'engine', 'src', 'core', 'config.js'))
        delete require.cache[cfgPath]
        const fresh = require(cfgPath)
        ok(fresh.CONFIG.ai.dryRun === true, '★ 默认 dryRun=true（安全默认：先只判定）')
        process.env.CX_AI_DRYRUN = '0'
        delete require.cache[cfgPath]
        const forced = require(cfgPath)
        ok(forced.CONFIG.ai.dryRun === false, '★ CX_AI_DRYRUN=0 能放开干跑（插件注入的变量引擎必须读）')
        delete require.cache[cfgPath]
        if (saved === undefined) delete process.env.CX_AI_DRYRUN
        else process.env.CX_AI_DRYRUN = saved
        require(cfgPath)
      }
    }
  } finally {
    for (const k of ENV_KEYS) {
      if (ENV_BACKUP[k] === undefined) delete process.env[k];
      else process.env[k] = ENV_BACKUP[k];
    }
  }

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('测试自身异常:', (e && e.stack) || e); process.exit(1); });
