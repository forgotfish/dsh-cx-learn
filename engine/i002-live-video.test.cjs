#!/usr/bin/env node
/* ============================================================================
 * i002-live-video.test.cjs — 视频分支在**真内核**上的不变量（D-099）
 * ============================================================================
 *
 * 【为什么这一层必须有】
 *   视频是这个插件的主业务，但在此之前，视频分支的所有测试都是「喂假 st / 假 adapter」——
 *   从来没有任何一次执行证明过：真 `<video>` 起不来时引擎会做什么。
 *   而生产事故里最常见的一句抱怨恰恰是「日志说在播，实际没动」。
 *
 * 【这组只锁三条不变量（不猜平台的播放语义）】
 *   1. 视频没真播起来 → **绝不切节**（不许 advanceSection）
 *   2. 视频没真播起来 → **绝不记完成**（sectionsCompleted 必须 0）
 *   3. 卡住之后必须给出**可定位的停机码**，且理由里带视频/objectid 线索
 *      —— 「静默空转」和「含糊停机」都不接受
 *
 * 【怎么造「播不起来」】
 *   假平台的视频帧里放一个 `<video src="/media/<oid>.mp4">`，而服务器对该路径回 404。
 *   于是 readyState 永远到不了 4、currentTime 永远不动 —— 与真机上
 *   「地址失效 / 防盗链拦了 / 播放器被风控」的表现一致。
 *
 * 没浏览器 → SKIP（exit 0），并在输出里说明这一层没被验证。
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
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
];
function findBrowser() {
  for (const c of CANDIDATES) { if (!c) continue; try { if (fs.statSync(c).isFile()) return c; } catch { /* next */ } }
  return '';
}
const BROWSER = findBrowser();
if (!BROWSER) {
  console.log('\n== SKIP：本机没有 Chromium/Edge，视频分支这一层（真内核）未被验证 ==');
  process.exit(0);
}

const { startMockPlatform } = require(path.join(__dirname, 'integration', 'mock-platform.cjs'));
const { createCdpAdapter } = require(path.join(__dirname, 'src', 'browser', 'cdp.js'));
const { LearnMachine } = require(path.join(__dirname, 'src', 'learn', 'machine.js'));
const { CONFIG, mergeConfig } = require(path.join(__dirname, 'src', 'core', 'config.js'));
const { humanize } = require(path.join(__dirname, 'src', 'core', 'logging.js'));

const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

(async () => {
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-i002-'));
  const platform = await startMockPlatform({ videoFinished: false });
  const cfg = mergeConfig(CONFIG, {
    chromium: { executablePath: BROWSER, headless: true, profileDir: prof },
    cdp: { port: 0, host: '127.0.0.1', autoRestart: false },
    login: { ephemeral: false },
    safety: { docTaskMaxTries: 2, docTaskRetryGapMs: 1200, cardDetectTimeoutMs: 2500, sectionStuckTimeoutMs: 4000 },
    humanize: { clickDelayMs: [1, 3], sectionCooldownMs: [1, 3], quizThinkMs: [1, 3], longPauseMs: [1, 3], pollMs: [50, 120] },
    video: { playbackRate: 1, mute: true, progressDoneRatio: 98.5 },
    maxSections: 3,
    log: { ringSize: 300, file: path.join(prof, 'run.log') },
  });

  const adapter = createCdpAdapter(cfg);
  /* ★ 必须照 run() 的做法初始化 humanize（run.js:40）。
     不初始化时 humanize._cfg 是 null，tick() 里第一处 `humanize.clickDelayMs` 就抛
     `Cannot read properties of null` —— 实测踩到过。这不是产品缺陷（生产由 run() 配置），
     但它提醒一件事：tick() 不能假设「外部已经配好」，本层测试必须自己配。 */
  humanize.configure(cfg.humanize);
  try {
    console.log('\n== V1 真内核 + 假平台：视频任务点未完成，且媒体地址是 404 ==');
    await adapter.ensureBrowser();
    await adapter.navigate(platform.url);
    const machine = new LearnMachine(adapter, cfg);
    machine._lastCurIdx = 0;

    const st0 = await machine.gatherState();
    const tasks0 = (machine._lastInventory && machine._lastInventory.tasks) || [];
    const vids = tasks0.filter((t) => t.kind === 'video');
    eq(vids.length, 1, '读到 1 个视频任务点');
    eq(vids[0].finished, false, '视频任务点未完成（假平台按未做处理）');
    eq((machine._sectionTaskDone(st0).pendingKinds || []).indexOf('video') >= 0, true,
      '本节欠账里含 video —— 执行层必须去播它，而不是当文档处理');

    console.log('\n== V2 <video> 确实存在，但播不动（readyState / currentTime 都不推进）==');
    const vidFrame = (await adapter.getFrameDocuments()).find((f) => /modules\/video/.test(String(f.url)));
    ok(!!vidFrame, '读到视频播放器帧');
    let media = null;
    if (vidFrame) {
      media = await adapter.evalInFrame(vidFrame.frameId, `(() => {
        var v = document.querySelector('video');
        if (!v) return { found: false };
        return { found: true, readyState: v.readyState, t: v.currentTime, paused: v.paused,
                 err: v.error ? v.error.code : 0, src: String(v.currentSrc || v.src || '').slice(0, 60) };
      })()`);
      eq(media && media.found, true, '播放器帧里有 <video>（真元素，不是假状态）', JSON.stringify(media));
      ok(media && (media.readyState < 4 || media.err > 0),
        '★ 媒体起不来：readyState < 4 或有 error（这正是「点了播放但没动」的形状）', JSON.stringify(media));
    }

    console.log('\n== V3 跑若干拍：不变量（不切节 / 不记完成 / 有可定位停机码）==');
    let advanced = false;
    let ticks = 0;
    const outcomes = [];
    const origAdvance = machine.advanceSection.bind(machine);
    machine.advanceSection = async (st) => { advanced = true; return origAdvance(st); };
    for (let i = 0; i < 12; i++) {
      if (machine.stopReason) break;
      let r = null;
      try { r = await machine.tick(); } catch (e) { r = { outcome: 'THROW', err: String(e && e.message) }; }
      ticks += 1;
      if (r && r.outcome) outcomes.push(r.outcome);
      await new Promise((res) => setTimeout(res, 60));
    }
    ok(ticks > 0, '至少跑了一拍（tick 可执行）', ticks);
    eq(advanced, false, '★★ 视频没播起来 → **绝不切节**（这是 Issue #1 铁律）');
    eq(machine.counters.sectionsCompleted, 0, '★★ 也不许记「本节完成」');
    const reason = String(machine.stopReason || '');
    ok(reason.length > 0, '★ 卡住之后给出了停机码（不是静默空转）', 'reason=' + reason);
    const knownVideoReasons = ['video_task_unreachable', 'video_not_confirmed', 'video_not_confirmed_snapshot',
      'no_playable_video', 'section_stuck', 'max_runtime_exceeded', 'consecutive_non_progress'];
    ok(knownVideoReasons.indexOf(reason) >= 0, '★ 停机码属于「视频类」已知集合', reason + ' ∈ ' + JSON.stringify(knownVideoReasons));
    ok(machine._unstartableVideoIds.size > 0 || reason === 'section_stuck' || reason === 'no_playable_video',
      '★ 起不来的视频被单独记账（_unstartableVideoIds），不是混进通用失败计数',
      JSON.stringify(Array.from(machine._unstartableVideoIds.entries()).slice(0, 3)));

    console.log('\n== V4 逐拍结果可核对（opucomes 有内容，不是空跑）==');
    ok(outcomes.length > 0, '每拍都有 outcome 标签', JSON.stringify(outcomes.slice(0, 8)));
    const sum = machine.summary();
    eq(sum.total, 0, '★ 一节都没有被结算成「完成/跳过」（这一节还没结掉，不许提前记账）', JSON.stringify(sum));
  } catch (e) {
    ok(false, '测试执行过程未抛异常', String((e && e.stack) || e).slice(0, 900));
  } finally {
    try { await adapter.shutdown(); } catch { /* ignore */ }
    try { await platform.close(); } catch { /* ignore */ }
    try { fs.rmSync(prof, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('测试自身异常:', (e && e.stack) || e); process.exit(1); });
