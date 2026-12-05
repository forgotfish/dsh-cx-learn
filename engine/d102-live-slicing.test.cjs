#!/usr/bin/env node
/* ============================================================================
 * d102-live-slicing.test.cjs — 直播等待必须切片，不能一拍拍 150 分钟（D-102）
 * ============================================================================
 *
 * 【缺陷】
 *   handleLiveTask 内部原来是
 *     while (Date.now() < deadline) { await sleep(pollMs); … }     // deadline = 150 分钟
 *   整段都在**同一个 tick** 里跑。于是这一拍期间：
 *     · run.js 的 maxRuntimeMs 兜底不检查（循环不出来）
 *     · 无进展计数收不到任何 tick 返回（永远不增长）
 *     · 用户点「停止」也进不来（回不到主循环看 stopReason）
 *   真机表现：点了停止，界面还在「看直播」；一个直播节能把整轮拖住 150 分钟。
 *
 * 【这组测试锁什么】
 *   L1 一拍只等一个 poll 周期就返回（绝不在 tick 内部死循环）
 *   L2 返回的是 waiting（不是 progress）—— 等待不是进展
 *   L3 等待状态挂在实例上，跨拍累计（startedAt 不重置）
 *   L4 超过 maxMs 必须如实收口 LIVE_TIMEOUT，且**不关播放器**（下一拍可续）
 *   L5 达到平台完成线 → 记账 + 切节（走 D-101 的 live-platform-percent）
 *   L6 播放器反复掉线 → 明确收口 LIVE_PLAYER_LOST，不无限重试
 *   L7 源码里不再有「在 handleLiveTask 内 while + deadline」的写法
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
const SRC = fs.readFileSync(MACHINE_PATH, 'utf8');
const { LearnMachine } = require(MACHINE_PATH);
const { CONFIG, mergeConfig } = require(path.join(ROOT, 'engine', 'src', 'core', 'config.js'));
const { humanize } = require(path.join(ROOT, 'engine', 'src', 'core', 'logging.js'));

function mkMachine(over) {
  const cfg = mergeConfig(CONFIG, Object.assign({
    humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseMs: [1, 1], pollMs: [1, 2] },
    live: { pollMs: 1, donePercent: 90, maxMs: 60000, startTimeoutMs: 10 },
  }, over || {}));
  humanize.configure(cfg.humanize);
  const adapter = {
    async getFrameDocuments() { return []; },
    async evalInFrame() { return null; },
    async click() { return { ok: true }; },
    async jsClick() { return { ok: false }; },
    async attachTarget() { return true; },
    async closeTarget() { return true; },
    async getTargetId() { return 'study'; },
  };
  const m = new LearnMachine(adapter, cfg);
  m._currentTitle = '直播节';
  m._currentChapterIdValue = 'CID';
  /* ★ D-110：记账已收口到 advanceSection 内部，桩掉它就等于桩掉记账。
     改成透传：真实记账照旧发生，只把点击/等页桩掉不真导航。 */
  const realAdvance = m.advanceSection.bind(m);
  m.advanceSection = async (st2, outcome) => realAdvance(st2, outcome);
  m.clickFound = async () => ({ ok: true, note: 'fake' });
  m.waitLoad = async () => true;
  return m;
}

/** 把直播的内部依赖全部替换成可控桩（不发网络、不开标签页） */
function stubLive(m, opts) {
  const o = opts || {};
  let percent = Number(o.startPercent) || 0;
  const calls = { info: 0, ensure: 0, attached: 0 };
  m._currentTask = () => ({ kind: 'live', liveId: 'LIVE-1' });
  m._currentTocItem = () => ({ chapterId: 'CID' });
  m._liveCtxOf = async () => ({ userid: 'u', clazzid: 'c', courseid: 'k' });
  m._liveInfo = async () => {
    calls.info += 1;
    if (o.infoFail) return { ok: false, error: 'mock-fail' };
    return { ok: true, percent: percent, duration: 3600, timeLong: percent * 360 };
  };
  /* 起播检查与轮询保活是**两次不同参数的调用**：
     handleLiveTask 开头 _liveEnsurePlaying(startTimeoutMs)，轮询里 _liveEnsurePlaying(8000)。
     所以「轮询期掉线」要用参数区分，否则会把起播检查也判失败，直接走 LIVE_START_FAIL，
     永远测不到 reviveAttempts 累积 —— 第一版就是这么错的。 */
  m._liveEnsurePlaying = async (ms) => {
    calls.ensure += 1;
    const isPoll = Number(ms) === 8000;
    if (o.dropDuringPoll && isPoll) return { ok: false, error: 'mock-drop' };
    if (o.dropAlways) return { ok: false, error: 'mock-drop' };
    return { ok: true };
  };
  /* 播放器标签页：直接给一个 id，跳过 openTarget */
  m.adapter.openTarget = async () => ({ id: 'player-1' });
  m.adapter.attachTarget = async () => { calls.attached += 1; return true; };
  m.adapter.closeTarget = async () => { calls.closed = (calls.closed || 0) + 1; return true; };
  return { calls, setPercent: (v) => { percent = v; }, getPercent: () => percent };
}

(async () => {
  console.log('== L1/L2 一拍只等一个 poll 周期，且返回 waiting（不是 progress）==');
  {
    const m = mkMachine();
    const s = stubLive(m, { startPercent: 10 });
    m._liveEnsurePlaying = async () => ({ ok: true });
    const t0 = Date.now();
    const r = await m.handleLiveTask({});
    const dt = Date.now() - t0;
    ok(dt < 2000, '★ 一拍很快返回（不是死等到 60 秒 / 150 分钟）', dt + 'ms');
    eq(r && r.outcome, 'LIVE_WAITING', '★ 返回 LIVE_WAITING');
    eq(!!(r && r.waiting), true, '★ 带 waiting 标记（run.js 走有意等待分支）');
    eq(!!(r && r.progress), false, '★★ 不声称 progress（等待不是进展）');
    eq(s.calls.info >= 1, true, '至少读了一次服务端进度', s.calls.info);
  }

  console.log('\n== L3 等待状态跨拍累计（startedAt 不重置）==');
  {
    const m = mkMachine();
    const s = stubLive(m, { startPercent: 10 });
    m._liveEnsurePlaying = async () => ({ ok: true });
    await m.handleLiveTask({});
    const first = m._liveWait && m._liveWait.startedAt;
    ok(first > 0, '第一拍建立了等待状态');
    await new Promise((r) => setTimeout(r, 30));
    await m.handleLiveTask({});
    eq(m._liveWait && m._liveWait.startedAt, first, '★ startedAt 保持第一次的值（跨拍累计，不是每拍重置）');
    eq(m._liveWait && m._liveWait.liveId, 'LIVE-1', '等待状态绑在同一场直播上');
    s.setPercent(95);
  }

  console.log('\n== L4 超过 maxMs 如实收口 LIVE_TIMEOUT，且不关播放器 ==');
  {
    const m = mkMachine({ live: { pollMs: 1, donePercent: 99, maxMs: 1, startTimeoutMs: 10 } });
    stubLive(m, { startPercent: 10 });
    m._liveEnsurePlaying = async () => ({ ok: true });
    await m.handleLiveTask({});                      /* 建立 _liveWait（maxMs=1，下一拍即超时）*/
    await new Promise((r) => setTimeout(r, 20));
    const r = await m.handleLiveTask({});
    eq(r && r.outcome, 'LIVE_TIMEOUT', '★ 超时收口 LIVE_TIMEOUT（不是静默返回）', r && r.outcome);
    ok(!!(m._livePlayer && m._livePlayer.liveId === 'LIVE-1'), '★ 超时**保留**播放器标签页（下一拍续看，不重开）',
      JSON.stringify(m._livePlayer));
    ok(!!m._liveWait, '★★ 超时**不清**等待状态（清了时钟归零 → 又能等满一轮，等于无限等）');
    eq(m.failures, 1, '超时记 1 次失败（继续超时会持续累积，由主循环收口）');
    const r2 = await m.handleLiveTask({});
    eq(r2 && r2.outcome, 'LIVE_TIMEOUT', '★ 下一拍仍立刻超时（不会重新等满一轮）');
    eq(m.failures, 2, '失败继续累积');
  }

  console.log('\n== L5 达到平台完成线 → 记账 + 切节 ==');
  {
    const m = mkMachine({ live: { pollMs: 1, donePercent: 90, maxMs: 60000 } });
    const s = stubLive(m, { startPercent: 10 });
    m._liveEnsurePlaying = async () => ({ ok: true });
    await m.handleLiveTask({});
    s.setPercent(95);                                /* 服务端说到 95% */
    const r = await m.handleLiveTask({});
    /* ★ D-110：这条以前断言的 'ADVANCED' 是**桩函数的返回值**，不是产品行为。
       真实 advanceSection 在这个夹具下没有目录 → TOC_MISSING。
       要验的是「达标后真的去切节，且本节结论已入账」—— 记账在入口完成。 */
    ok(r && typeof r.outcome === 'string', '达标 → 真的调用了 advanceSection（outcome=' + (r && r.outcome) + '）');
    eq((m.outcomes || []).length, 1, '★ 达标 → 本节结论记了 1 条账（D-101/D-110）');
    eq((m.outcomes || []).length, 1, '★ 落了 1 条账（D-101）');
    eq(m.outcomes && m.outcomes[0].by, 'live-platform-percent', '来源是 live-platform-percent（服务端计时）');
    eq(m._liveWait, null, '结束后清掉等待状态');
    eq(m._livePlayer, null, '结束后清掉播放器复用记录');
  }

  console.log('\n== L6 播放器反复掉线 → 明确收口 LIVE_PLAYER_LOST ==');
  {
    const m = mkMachine({ live: { pollMs: 1, donePercent: 99, maxMs: 60000 } });
    stubLive(m, { startPercent: 10, dropDuringPoll: true });
    let outcome = '';
    for (let i = 0; i < 12 && outcome !== 'LIVE_PLAYER_LOST'; i += 1) {
      const r = await m.handleLiveTask({});
      if (r && r.outcome === 'LIVE_PLAYER_LOST') outcome = r.outcome;
      if (r && r.outcome === 'ADVANCED') break;
    }
    eq(outcome, 'LIVE_PLAYER_LOST', '★ 掉线超过阈值 → LIVE_PLAYER_LOST（有上限，不无限重试）');
    eq(m._liveWait, null, '放弃后清掉等待状态');
  }

  console.log('\n== L7 源码：handleLiveTask 里不许再有「while + deadline」死等 ==');
  {
    const start = SRC.indexOf('async handleLiveTask(');
    const end = SRC.indexOf('async playSectionVideo(');
    ok(start > 0 && end > start, '能定位到 handleLiveTask 源码区');
    /* ★ 先把注释剥掉再查：我自己的说明里就写着 `while (Date.now() < deadline)`，
       不剥的话这条检查会被自己的注释绊倒（第一次跑正是如此）。 */
    const body = SRC.slice(start, end)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    ok(!/while\s*\(\s*Date\.now\(\)\s*<\s*deadline/.test(body), '★★ 不再有 while (Date.now() < deadline) 的死等循环');
    ok(!/const deadline\s*=\s*Date\.now\(\)/.test(body), '★ 不再有 deadline 变量（改成一拍一片）');
    ok(/LIVE_WAITING/.test(body), '★ 有 LIVE_WAITING 这个「交给主循环」的出口');
    ok(/this\._liveWait/.test(body), '★ 等待状态挂在实例上（跨拍累计）');
    ok(/LIVE_TIMEOUT/.test(body), '★ 超时有明确出口');
    ok(/LIVE_PLAYER_LOST/.test(body), '★ 掉线有明确出口');
    /* 关键：每拍只能 sleep 一次 poll 周期（不是循环里 sleep N 次） */
    const sleeps = (body.match(/await sleep\(pollMs\)/g) || []).length;
    eq(sleeps, 1, '★ 整个 handleLiveTask 里 await sleep(pollMs) 只出现 1 次（一拍一格）');
  }

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('测试自身异常:', (e && e.stack) || e); process.exit(1); });
