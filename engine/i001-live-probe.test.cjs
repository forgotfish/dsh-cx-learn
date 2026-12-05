#!/usr/bin/env node
/* ============================================================================
 * i001-live-probe.test.cjs — 探针 + 文档任务点：在**真内核 + 真 DOM** 上跑（D-098）
 * ============================================================================
 *
 * 【为什么必须有这一层】
 *   在此之前，探针（SELECTORS v19 / PAGE_PROBE_SRC）只被**静态检查**过：
 *   check-selectors 看「有没有裸选择器」，lessons-check 看「版本有没有 bump」。
 *   但没有任何一次执行证明过：
 *     · installProbeExpression 装进真 DOM 不报语法错 / 不撞名 / 幂等
 *     · probeAll() 在真 frame 树上能把 .ans-attach-ct 分类成 ppt / video
 *     · 阅读器滚 <html> 真的会改变 scrollTop（D-089 的核心假设）
 *     · `_docReaderFrames` 的 `file_<oid>` 配对在真 iframe 上成立
 *   这些全是「静态检查绿、真机才炸」的典型区域。
 *
 * 【怎么做（离线、可重复、不需要登录）】
 *   engine/integration/mock-platform.cjs 起一个本地假平台，按真机形状搭：
 *     studentstudy → cards（任务点 + 阅读器 iframe）→ screen/v2/file_<oid>
 *   假平台**遵守真平台的记账规则**：阅读器滚到底（≥98%）才由父页写下
 *   `ans-job-finished`；滚了但没到底不变绿。
 *   然后用**真的** createCdpAdapter 起真 Chromium（本机 Edge 158），跑真 LearnMachine。
 *
 * 【没浏览器时】
 *   打印一行 SKIP 并 exit 0（CI ubuntu 上没有 Edge，不能因此把闸门判红）。
 *   但会在输出里明确写「本机没找到内核 → 这一层没被验证」，不让它静默跳过。
 *
 * 浏览器探测顺序：CX_TEST_BROWSER → msedge → chrome → chromium → chromium-browser
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CANDIDATES = [
  process.env.CX_TEST_BROWSER,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
];

function findBrowser() {
  for (const c of CANDIDATES) {
    if (!c) continue;
    try { if (fs.statSync(c).isFile()) return c; } catch { /* keep looking */ }
  }
  return '';
}

const BROWSER = findBrowser();
if (!BROWSER) {
  console.log('\n== SKIP：本机没有 Chromium/Edge，这一层（真内核 + 真探针）未被验证 ==');
  console.log('   （CI/容器环境正常；要验证请设置 CX_TEST_BROWSER=<可执行文件路径>）');
  process.exit(0);
}

const { startMockPlatform } = require(path.join(__dirname, 'integration', 'mock-platform.cjs'));
const { createCdpAdapter } = require(path.join(__dirname, 'src', 'browser', 'cdp.js'));
const { LearnMachine } = require(path.join(__dirname, 'src', 'learn', 'machine.js'));
const { CONFIG, mergeConfig } = require(path.join(__dirname, 'src', 'core', 'config.js'));
const { SELECTORS } = require(path.join(__dirname, 'src', 'learn', 'selectors.js'));

const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

(async () => {
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-i001-'));
  const platform = await startMockPlatform();
  const cfg = mergeConfig(CONFIG, {
    chromium: { executablePath: BROWSER, headless: true, profileDir: prof },
    cdp: { port: 0, host: '127.0.0.1', autoRestart: false },
    login: { ephemeral: false },
    safety: { docTaskMaxTries: 6, docTaskRetryGapMs: 1200 },
    humanize: { clickDelayMs: [1, 3], sectionCooldownMs: [1, 3], quizThinkMs: [1, 3], longPauseMs: [1, 3], pollMs: [50, 120] },
    log: { ringSize: 200, file: path.join(prof, 'run.log') },
  });

  const adapter = createCdpAdapter(cfg);
  let machine = null;
  try {
    console.log('\n== L1 真内核能起来，并且是「我们自己拉起的」==');
    await adapter.ensureBrowser();
    const url0 = await adapter.getCurrentUrl();
    ok(typeof url0 === 'string', 'CDP 已连上（getCurrentUrl 可用）', url0);

    console.log('\n== L2 探针真的能装进真 DOM（静态检查给不了这条）==');
    await adapter.navigate(platform.url);
    const frames = await adapter.getFrameDocuments();
    ok(frames.length >= 2, '真 frame 树读到多个 frame（顶层 + cards）', frames.length);
    const topFrame = frames.find((f) => f.isTop) || frames[0];
    const cardsFrame = frames.find((f) => /knowledge\/cards/.test(String(f.url)));

    const { installProbeExpression } = require(path.join(__dirname, 'src', 'learn', 'selectors.js'));
    const inst = installProbeExpression(cfg);
    /* 探针的返回契约是**字符串**：'installed' | 'already'（见 selectors.js:206 / 1591）。
       这一条最初我按 boolean true 断言，真机上立刻红 —— 正好说明静态读代码有多不可靠。 */
    const instRes = await adapter.evalInFrame(topFrame.frameId, inst);
    eq(String(instRes), 'installed', '★ installProbeExpression 在真页面里首次注入返回 installed', JSON.stringify(instRes));
    const instAgain = await adapter.evalInFrame(topFrame.frameId, inst);
    eq(String(instAgain), 'already', '★ 幂等：同版本再装一次返回 already（不重复注入）');
    const ver = await adapter.evalInFrame(topFrame.frameId, 'String(window.__cx && window.__cx.__v || "")');
    eq(String(ver), String(SELECTORS.version), '★ 页面里的探针版本 = SELECTORS.version(' + SELECTORS.version + ')');
    /* 卡片页里的探针也要装得上：任务点都在这一帧 */
    ok(!!cardsFrame, 'frame 树里有知识卡片（任务点所在的帧）');
    if (cardsFrame) {
      const r2 = await adapter.evalInFrame(cardsFrame.frameId, inst);
      eq(String(r2), 'installed', '★ 卡片帧里也装成功（任务点读取的前提）');
      const n = await adapter.evalInFrame(cardsFrame.frameId, 'document.querySelectorAll(".ans-attach-ct").length');
      eq(Number(n), 3, '卡片帧里读到 3 个 .ans-attach-ct', Number(n));
    }

    console.log('\n== L3 gatherState 在真 frame 树上读出任务点（分类必须对）==');
    machine = new LearnMachine(adapter, cfg);
    machine._lastCurIdx = 0;
    const st = await machine.gatherState();
    ok(Array.isArray(st.frames) && st.frames.length >= 2, 'state.frames 有内容', st.frames.length);
    const tasks = (machine._lastInventory && machine._lastInventory.tasks) || [];
    eq(tasks.length, 3, '★ 读到 3 个任务点（2 份 PDF + 1 个视频）', tasks.length);
    const pdfs = tasks.filter((t) => t.kind === 'ppt');
    const vids = tasks.filter((t) => t.kind === 'video');
    eq(pdfs.length, 2, '★ 两份 PDF 都被分类为 ppt（不是 document/unknown）', JSON.stringify(pdfs.map((t) => t.kind)));
    eq(vids.length, 1, '视频被分类为 video');
    eq(pdfs.filter((t) => t.finished === true).length, 0, '两份 PDF 初始都是未完成');
    eq(vids[0].finished, true, '视频任务点已绿（假平台按真机形状设为已完成）');
    ok(pdfs.every((t) => /^[0-9a-f]{32}$/.test(String(t.objectid || ''))), '每个 PDF 任务点都带合法 objectid（配对的前提）');
    ok(pdfs.every((t) => t.finishedByLabel === false), 'aria-label 是「任务点」不含「已完成」→ finishedByLabel=false');

    console.log('\n== L4 本节判定：视频绿了但 PDF 没做 → 不许算完成 ==');
    const sec0 = machine._sectionTaskDone(st);
    eq(sec0.done, false, '★ 视频完成 ≠ 本节完成');
    eq((sec0.pendingKinds || []).join(','), 'ppt', '指出欠的是 PPT/PDF');
    eq((sec0.pendingObjectIds || []).length, 2, '★ 带出**两个**欠账 objectid（修复前只会带第一个给执行层用）');

    console.log('\n== L5 真滚动：滚的是 <html>，而且真的会动（D-089 核心假设）==');
    /* 先直接验证 D-089 那条实测结论，别等整个流程 */
    const readerFrames = (await adapter.getFrameDocuments()).filter((f) => /file_/.test(String(f.url)));
    ok(readerFrames.length >= 1, '读到阅读器 frame', readerFrames.length);
    const before = await adapter.evalInFrame(readerFrames[0].frameId,
      '({top: document.documentElement.scrollTop, h: document.documentElement.scrollHeight, c: document.documentElement.clientHeight})');
    ok(before && before.h > before.c, '★ 阅读器内容高于视口（scrollHeight > clientHeight）', JSON.stringify(before));
    const scrolled = await adapter.evalInFrame(readerFrames[0].frameId,
      '(() => { const el = document.documentElement; el.scrollTop = el.scrollHeight; return {top: el.scrollTop, h: el.scrollHeight, c: el.clientHeight}; })()');
    ok(scrolled && scrolled.top > (before.top || 0), '★ 滚 documentElement 真的改变了 scrollTop（不是 scroll:0）', JSON.stringify(scrolled));

    console.log('\n== L6 执行层：两份 PDF 各点各滚，平台记账后本节完成 ==');
    /* 重新 gather 一次拿干净状态（上一步手动滚动会让第一份变绿） */
    await adapter.navigate(platform.url);
    await new Promise((r) => setTimeout(r, 400));
    machine = new LearnMachine(adapter, cfg);
    machine._lastCurIdx = 0;
    let st2 = await machine.gatherState();

    const clickedOids = new Set();
    let docSteps = 0;
    let outcome = null;
    for (let i = 0; i < 10; i++) {
      st2 = await machine.gatherState();
      const sec = machine._sectionTaskDone(st2);
      if (sec.done === true) break;
      const step = await machine._ensureDocTasksDone(st2);
      if (!step) break;
      docSteps += 1;
      outcome = step.outcome;
      machine._docAt = 0;                       /* 测试不等 12s 节流 */
      if (docSteps > 8) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    eq(docSteps > 0, true, '文档闸门确实动手了', docSteps);
    ok(['DOC_TASK_PROGRESS', 'DOC_SCROLL_NOOP'].indexOf(String(outcome)) >= 0, '本拍动作有明确 outcome', outcome);

    const finalTasks = (machine._lastInventory && machine._lastInventory.tasks) || [];
    const finalPdfs = finalTasks.filter((t) => t.kind === 'ppt');
    eq(finalPdfs.length, 2, '仍是两份 PDF');
    eq(finalPdfs.filter((t) => t.finished === true).length, 2,
      '★★ 两份 PDF 都被做成（D-093 的唯一验收点：修复前永远只有第一份绿）',
      JSON.stringify(finalPdfs.map((t) => ({ oid: String(t.objectid).slice(0, 8), f: t.finished }))));

    const sec1 = machine._sectionTaskDone(st2);
    eq(sec1.done, true, '★ 两份都绿 → 本节完成');
    eq(machine._sectionOutcomeSource(sec1), 'all-taskpoints-finished', '含视频 → 按 DOM 档记账（D-091 口径）');

    const clicks = await (async () => {
      const cards = (await adapter.getFrameDocuments()).find((f) => /knowledge\/cards/.test(String(f.url)));
      if (!cards) return [];
      return await adapter.evalInFrame(cards.frameId, 'JSON.stringify(window.__MOCK_CLICKS || [])');
    })();
    const clickList = Array.isArray(clicks) ? clicks : JSON.parse(clicks || '[]');
    eq(clickList.length, 2, '★ 父页收到 2 次「点开任务点」（两份各一次，不是只点第一份）', JSON.stringify(clickList));
    ok(new Set(clickList).size === 2, '★ 点的是两个不同的 objectid', JSON.stringify(clickList));

    console.log('\n== L7 结算语义：这一节该记成什么 ==');
    machine._currentTitle = '2.3 假平台节';
    machine._currentChapterIdValue = platform.knowledgeId;
    machine._maxAdvanceThisSection = 0;
    machine._maxProgressThisSection = 0;
    machine._countSectionOutcome({ by: machine._sectionOutcomeSource(sec1), note: 'D-098 集成' });
    const sum = machine.summary();
    /* 这一节的形状是「视频被平台标绿、但我们自己一帧都没播，只做了两份文档」。
       按 D-086/D-091 的口径：DOM 档必须有 ended/progress 旁证才升级 → 记「未验证」是对的。
       这条断言的用途是**锁住口径**：它不许悄悄变成 platformConfirmed。 */
    eq(sum.unverified, 1, '★ 含媒体的 DOM 绿标但本轮没播 → 记未验证（不放开 D-085 的保护）', JSON.stringify(sum));
    eq(sum.platformConfirmed, 0, '没有被算成「平台确认已完成」');
    eq(sum.suspect, true, '★ 于是整轮仍标可疑 —— 这就是「知道自己不知道」');

    /* 反过来：纯文档节（没有媒体）就该被算成平台确认已完成（D-091 的修复点） */
    const pureDoc = machine._sectionOutcomeSource({ kinds: ['ppt', 'book'] });
    machine._countSectionOutcome({ by: pureDoc, note: 'D-098 纯文档对照' });
    const sum2 = machine.summary();
    eq(sum2.platformConfirmed, 1, '★★ 纯文档节 → platformConfirmed（D-091：健康路径不再被判失败）');
    eq(sum2.unverified, 1, '前面那条含媒体的仍是未验证（两条口径并存，没有互相污染）');
  } catch (e) {
    ok(false, '测试执行过程未抛异常', (e && e.stack || e).toString().slice(0, 800));
  } finally {
    console.log('\n== L8 收尾：shutdown 之后内核必须真的不在 ==');
    const before = adapter._debugKernelPidForTest ? adapter._debugKernelPidForTest() : null;
    try { await adapter.shutdown(); } catch (e) { ok(false, 'shutdown 未抛异常', String(e && e.message)); }
    await new Promise((r) => setTimeout(r, 1200));
    let alive = null;
    if (before) {
      try { process.kill(before, 0); alive = true; } catch { alive = false; }
    }
    ok(alive !== true, '★ shutdown 后内核进程已退出（pid ' + String(before) + '）', 'alive=' + String(alive));
    await platform.close();
    try { fs.rmSync(prof, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('测试自身异常:', (e && e.stack) || e); process.exit(1); });
