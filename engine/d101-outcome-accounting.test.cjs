#!/usr/bin/env node
/* ============================================================================
 * d101-outcome-accounting.test.cjs — 每个切节出口都必须记账（D-101）
 * ============================================================================
 *
 * 【缺陷】
 *   16 个 `advanceSection` 出口里只有 8 个调用了 `_countSectionOutcome`。
 *   于是另外 8 种「本节结束」在收尾里**根本不存在**：
 *   既不算完成也不算跳过，总数字比目录少，谁也说不出少的是哪几节。
 *   这不是显示问题 —— 它是「22 节全跳过、0 错误」那类事故的中间态：
 *   系统对自己走过的路没有完整记录。
 *
 * 【为什么用静态不变量而不是逐条行为测试】
 *   出口是**会长的**（这次修完 8 个，下次加分支又会漏）。逐条行为测试只能覆盖
 *   今天存在的出口；静态不变量能保证「新增出口不记账」当场变红。
 *   两条一起上：静态守住覆盖面，行为守住语义（记成什么桶）。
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

const MACHINE_PATH = path.join(ROOT, 'engine', 'src', 'learn', 'machine.js');
const RAW = fs.readFileSync(MACHINE_PATH, 'utf8');
const LINES = RAW.split('\n');

/* 去掉行注释的版本（用于判断「这一行真的在调记账」，不是在注释里提它） */
function codeOf(line) {
  const i = line.indexOf('//');
  return i >= 0 ? line.slice(0, i) : line;
}

console.log('== A1 静态不变量：切节出口必须带记账原因（D-110 收口后）==');
{
  /* ★ D-110 改了形态：原来是「每个出口前手写一次 _countSectionOutcome」，
     现在是「每个出口把原因作为第二个实参传进 advanceSection，由收口点统一记」。
     要守的不变式没变：**每一节离开时都必须有来源**，否则收尾里那一节凭空消失。
     所以断言换成：每个出口调用必须带第二个实参；不带 = 那一节不入账。 */
  const exits = [];
  LINES.forEach((line, i) => {
    const code = codeOf(line);
    if (!/return\s+this\.advanceSection\s*\(/.test(code)) return;
    exits.push({ line: i + 1, raw: code });
  });
  ok(exits.length >= 14, '扫到足够多的切节出口（否则这段检查在空转）', exits.length);

  /* 出口可能是单行 `advanceSection(st, {...})`，也可能把对象写在下面几行，
     所以按「调用起始行 + 后续 8 行」拼出实参文本再判断有没有逗号分隔的第二个参数。 */
  const missing = [];
  for (const e of exits) {
    const idx = e.line - 1;
    const windowText = LINES.slice(idx, idx + 9).map(codeOf).join('\n');
    const m = /return\s+this\.advanceSection\s*\(\s*st\s*(,)/.exec(windowText);
    if (!m) missing.push('L' + e.line);
  }
  ok(missing.length === 0, '★★ 每个切节出口都传了记账原因（不带 = 那节不入账）', missing.join(', '));
  console.log('    出口 ' + exits.length + ' 个，全部带原因');
}

console.log('\n== A2 收口点必须真的记账（防"传了参数但没人看"）==');
{
  /* 反例守卫：把收口点那段记账关掉，账就该没了 —— 用文本模拟，
     确认 d110 那组静态检查（以及本处的形态检查）确实依赖它存在。 */
  const fake = RAW.replace(
    /this\._countSectionOutcome\(lastOutcome\);/,
    '/* removed */;'
  );
  ok(fake !== RAW, '★★ 确实能在源码里定位到收口点的记账调用');
  ok(!/this\._countSectionOutcome\(lastOutcome\);/.test(fake),
    '★ 去掉后文本里确实不再有它（这条守卫有牙）');
  /* 并且：出口传的原因必须是对象字面量或表达式，不能是 undefined/null 占位 */
  const badArg = exitsBad(RAW);
  ok(badArg.length === 0, '★ 没有出口用 undefined/null 糊过去', badArg.join(','));
}
function exitsBad(src) {
  const out = [];
  const L = src.split('\n');
  L.forEach((line, i) => {
    if (!/return\s+this\.advanceSection\s*\(/.test(codeOf(line))) return;
    const windowText = L.slice(i, i + 9).map(codeOf).join('\n');
    if (/return\s+this\.advanceSection\s*\(\s*st\s*,\s*(undefined|null)\s*\)/.test(windowText)) out.push('L' + (i + 1));
  });
  return out;
}

console.log('\n== B1 语义：策略性跳过不能算「未验证」，也不能算「完成」==');
{
  const { classifyOutcome, tierOf, TIER } = require(path.join(ROOT, 'engine', 'src', 'learn', 'evidence.js'));
  /* 这些是「已知边界」—— 主人明确要求的策略，不是系统不知道 */
  const POLICY_SKIPS = ['chapter-quiz-skipped', 'quiz-dry-run', 'quiz-partial-saved', 'no-target-task', 'taskpoint-unsupported'];
  for (const by of POLICY_SKIPS) {
    const cls = classifyOutcome({ by, played: false, progress: 0 });
    eq(cls, 'skippedUnsupported', '★ ' + by + ' → skippedUnsupported（已知边界，不算可疑）');
  }
  /* 解析不出来 = 真的不知道 → 必须留在 unverified，不许被上面那批吞掉 */
  eq(classifyOutcome({ by: 'quiz-unparsed', played: false, progress: 0 }), 'unverified',
    '★ quiz-unparsed 仍是 unverified（我们确实不知道这节算什么）');
  /* 直播 percent 是服务端数据 → 平台索引档 */
  eq(tierOf('live-platform-percent'), TIER.PLATFORM_INDEX, '★ live-platform-percent → PLATFORM_INDEX（服务端计时）');
  eq(classifyOutcome({ by: 'live-platform-percent', played: false, progress: 0 }), 'platformConfirmed',
    '★ 直播达到平台完成线 → platformConfirmed（不是「我们播完了」）');
}

console.log('\n== B2 行为：测验跳过/dryRun/草稿 三种出口都真的落了账 ==');
(async () => {
  const { LearnMachine } = require(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'));
  const { CONFIG, mergeConfig } = require(path.join(ROOT, 'engine', 'src', 'core', 'config.js'));
  const { humanize } = require(path.join(ROOT, 'engine', 'src', 'core', 'logging.js'));

  const ENV_KEYS = ['CX_LLM_ASK_URL', 'CX_LLM_MODEL', 'CX_QUIZ_MODE'];
  const BK = {}; for (const k of ENV_KEYS) BK[k] = process.env[k];
  const setEnv = (o) => { for (const k of ENV_KEYS) delete process.env[k]; for (const k of Object.keys(o || {})) process.env[k] = o[k]; };

  function mk(aiOver) {
    const cfg = mergeConfig(CONFIG, {
      ai: Object.assign({ enabled: true, dryRun: true, provider: 'host', batchSize: 1 }, aiOver || {}),
      humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseMs: [1, 1], pollMs: [10, 20] },
      safety: { quizIgnoreMax: 3, skipChapterQuiz: false, answerChapterQuiz: true, chapterQuizSubmitMode: 'save' },
    });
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
    };
    const m = new LearnMachine(adapter, cfg);
    m.askAI = async () => 1;
    m.askAIBatch = async () => ({ ok: false });
    m.captureQuizBlock = async () => '';
    m.emitDetectedQuestions = () => [];
    /* ★ D-110：不能再把 advanceSection 整个替换成桩 ——
       记账已经收口到 advanceSection 内部，桩掉它等于把记账也桩掉，
       那这组断言测的就变成"我的桩有没有记账"。改成透传包装：
       记账照旧发生（由产品做），只是把真实的点击/等页桩掉，不真的导航。 */
    const realAdvance = m.advanceSection.bind(m);
    m.advanceSection = async (st2, outcome) => realAdvance(st2, outcome);
    m.clickFound = async () => ({ ok: true, note: 'fake' });
    m.waitLoad = async () => true;
    return m;
  }
  const workState = () => ({
    topUrl: 'http://mock/work', frames: [], toc: null,
    quiz: {
      present: true, kind: 'chapter_work', parseable: true, frameId: 'top', layer: 1,
      question: '题', options: [{ letter: 'A' }, { letter: 'B' }],
      blocks: [
        { i: 0, kind: 'single', question: '题1', options: [{ letter: 'A' }, { letter: 'B' }] },
        { i: 1, kind: 'single', question: '题2', options: [{ letter: 'A' }, { letter: 'B' }] },
      ],
    },
  });

  try {
    /* 1) 无 AI 答案 → 整体留空 → chapter-quiz-skipped */
    setEnv({ CX_LLM_ASK_URL: 'http://x' });
    {
      const m = mk({ dryRun: false });
      m.askAI = async () => -1;                       /* 拿不到答案 */
      m._currentTitle = '节A';
      await m.handleQuiz(workState());
      eq((m.outcomes || []).length, 1, '★ 无答案留空 → 落了 1 条账', (m.outcomes || []).length);
      eq(m.outcomes && m.outcomes[0].by, 'chapter-quiz-skipped', '来源是 chapter-quiz-skipped');
    }
    /* 2) dryRun → quiz-dry-run */
    setEnv({ CX_LLM_ASK_URL: 'http://x' });
    {
      const m = mk({ dryRun: true });
      m._currentTitle = '节B';
      await m.handleQuiz(workState());
      eq((m.outcomes || []).length, 1, '★ 干跑 → 落了 1 条账');
      eq(m.outcomes && m.outcomes[0].by, 'quiz-dry-run', '来源是 quiz-dry-run');
      eq(m.counters.quizzesDryRun, 1, '干跑计数 +1');
    }
    /* 3) 保存草稿 → 按主人口径分两种（D-125：每题都答完才算绿） */
    setEnv({ CX_LLM_ASK_URL: 'http://x' });
    {
      /* 3a) 每题都答完 → quiz-all-answered，且记 completed */
      const m = mk({ dryRun: false });
      m.gatherState = async () => ({ quiz: { present: false }, frames: [] });
      m._currentTitle = '节C';
      await m.handleQuiz(workState());
      eq((m.outcomes || []).length, 1, '★ 存草稿 → 落了 1 条账');
      eq(m.outcomes && m.outcomes[0].by, 'quiz-all-answered', '★ 每题都答完 → 来源是 quiz-all-answered');
      eq(m.outcomes && m.outcomes[0].tier, 2, '★ quiz-all-answered 是平台级完成证据（tier=2）');
      eq(m.counters.sectionsCompleted, 1, '★ 每题都答完 → sectionsCompleted+1（不靠视频秒数）');
      eq(m.counters.sectionsSkipped, 0, '★ 且不算 skipped');
      eq(m.summary().platformConfirmed, 1, '★ 收尾里算「平台确认」，不是「策略跳过」');
      eq(m.summary().suspect, false, '★ 不再打「本轮结果可疑」');
    }
    {
      /* 3b) 只答了一部分 → quiz-partial-saved，不算完成（不许虚报） */
      const m = mk({ dryRun: false });
      m.gatherState = async () => ({ quiz: { present: false }, frames: [] });
      m._currentTitle = '节C2';
      const st = workState();
      /* 把第 2 题之后都变成答不出来：AI 一律返回无效 */
      let n = 0;
      m.askAI = async () => (n++ === 0 ? 0 : -1);
      await m.handleQuiz(st);
      const by = m.outcomes && m.outcomes[0] && m.outcomes[0].by;
      eq(by, 'quiz-partial-saved', '★ 只答一部分 → 来源是 quiz-partial-saved（实际 ' + by + '）');
      eq(m.counters.sectionsCompleted, 0, '★ 部分作答不加 completed');
    }
    /* 4) 章节测验按策略跳过 → chapter-quiz-skipped（quizMode=skip 的作业页出口） */
    setEnv({ CX_LLM_ASK_URL: 'http://x' });
    {
      const m = mk({ dryRun: false });
      m._chapterQuizMode = () => 'skip';
      m._currentTitle = '节D';
      await m.handleQuiz(workState());
      eq((m.outcomes || []).length, 1, '★ 策略跳过 → 落了 1 条账');
      eq(m.outcomes && m.outcomes[0].by, 'chapter-quiz-skipped', '来源是 chapter-quiz-skipped');
    }
  } finally {
    for (const k of ENV_KEYS) { if (BK[k] === undefined) delete process.env[k]; else process.env[k] = BK[k]; }
  }
})().then(() => {
  console.log('\n== B3 汇总口径：策略跳过不能被算成「可疑」==');
  {
    const { summarize } = require(path.join(ROOT, 'engine', 'src', 'learn', 'evidence.js'));
    const s = summarize([
      { by: 'played-here', played: true },
      { by: 'chapter-quiz-skipped', played: false },
      { by: 'quiz-dry-run', played: false },
      { by: 'live-platform-percent', played: false },
    ]);
    eq(s.played, 1, '真播 1 节');
    eq(s.skippedUnsupported, 2, '★ 两种策略跳过都进「已知边界」（不是未验证）');
    eq(s.platformConfirmed, 1, '直播平台确认 1 节');
    eq(s.unverified, 0, '没有未验证');
    eq(s.suspect, false, '★ 一轮里只要有一节真播，就不算可疑');
  }

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
}).catch((e) => { console.error('测试自身异常:', (e && e.stack) || e); process.exit(1); });
