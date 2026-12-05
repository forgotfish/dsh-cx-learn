#!/usr/bin/env node
/* ============================================================================
 * d105-started-srcs-scope.test.cjs — _startedVideoSrcs 必须是本节级（D-105）
 * ============================================================================
 *
 * 【缺陷】
 *   `_startedVideoSrcs` 只在构造器里 `new Set()` 建一次，切节复位块里**没有清**它
 *   （同一块里 `_startedVideoIds` / `_attemptedVideoIds` / `_unstartableVideoIds`
 *   都清了，唯独漏了它）。所以它的真实生命周期是**运行级**。
 *
 *   它决定 `_isVideoStartedHere()` → 「能不能拿 ended 判完成」。不清的后果：
 *     · 上一节播过的 src 一直留着；
 *     · 下一节若是同一个 CDN 源（同一门课各节常是同一 streamName 模板；
 *       Mock / 内联 blob 更是全用 '__nosrc__'），
 *       新节**一次都没起播**也会被判「本次启动过」；
 *     · 于是允许直接拿 `ended` 下「看完了」的结论 → 进度跳着走。
 *
 * 【这组测试锁什么】
 *   S1 切节复位块里**确实**重置 _startedVideoSrcs（源码级不变量：复位块必须成组出现）
 *   S2 行为：本节标记过 src → 本节内 _isVideoStartedHere 为真
 *   S3 行为：切节后同一 src **不再**被认为「本次启动过」
 *   S4 行为：'__nosrc__'（无 src 播放器）同理，切节后必须失效
 *   S5 反向约束：真的在本节起播过的视频，切节前后都不能误伤（不能靠"恒 false"过关）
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

function mkMachine() {
  const cfg = mergeConfig(CONFIG, {
    humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseMs: [1, 1], pollMs: [1, 1] },
  });
  humanize.configure(cfg.humanize);
  const adapter = {
    async getFrameDocuments() { return []; },
    async evalInFrame() { return null; },
    async click() { return { ok: true }; },
    async jsClick() { return { ok: false }; },
  };
  return new LearnMachine(adapter, cfg);
}

console.log('== S1 源码不变量：本节状态必须整对象替换，且含 startedVideoSrcs ==');
{
  /* ★ D-109 之后，清零不再是手写赋值，而是「换节 = 新建本节状态对象」。
     本组要守的不变式没变：_startedVideoSrcs 必须随换节失效。
     现在它由两件事共同保证，两件都要断言（少一件就可能假绿）：
       (a) 换节处整体替换 sec；
       (b) startedVideoSrcs 定义在 SECTION_STATE 里。
     只断言 (a)，有人把字段从 SECTION_STATE 摘掉仍能过 —— 那正是 D-105 的复发路径。 */
  const iChapterAssign = SRC.indexOf("this._currentChapterIdValue = target.chapterId || '';");
  ok(iChapterAssign > 0, '能定位到「切节时给当前节赋值」那一行');
  const iReset = SRC.indexOf('this.sec = createSectionState();', iChapterAssign - 2000);
  ok(iReset > 0, '★★ 换节处整体替换本节状态（D-109）', 'reset@' + iReset);
  ok(iReset < iChapterAssign + 400, '替换发生在「给当前节赋值」同一段里', 'reset@' + iReset + ' chapter@' + iChapterAssign);
  const spec = SRC.match(/const SECTION_STATE = \{([\s\S]*?)\n\};/);
  ok(!!spec, '能定位到 SECTION_STATE');
  const specBody = spec ? spec[1] : '';
  ok(/startedVideoSrcs:\s*\(\)\s*=>\s*new Set\(\)/.test(specBody),
    '★★ startedVideoSrcs 定义在 SECTION_STATE 里（换节必失效 —— D-105 的根因已消除）');
  /* 它必须与 _startedVideoIds 同属本节级 —— 不许被挪到运行级装作清了 */
  ok(/startedVideoIds:\s*\(\)\s*=>\s*new Set\(\)/.test(specBody),
    'startedVideoIds 也在本节级（两者必须同生命周期）');
}

console.log('\n== S2 本节内：标记过的 src 判定为「本次启动过」==');
{
  const m = mkMachine();
  const v = { src: 'https://cdn.example/stream-A.m3u8', objectid: 'OID-A' };
  eq(m._isVideoStartedHere(v), false, '未标记前为 false');
  m._markVideoStarted(v);
  eq(m._isVideoStartedHere(v), true, '★ 标记后为 true');
}

console.log('\n== S3 切节后：同一 src 不再算「本次启动过」 ==');
{
  const m = mkMachine();
  const v = { src: 'https://cdn.example/stream-A.m3u8', objectid: 'OID-A' };
  m._markVideoStarted(v);
  eq(m._isVideoStartedHere(v), true, '切节前：true');
  /* 手工执行复位块里与视频有关的那几步（等价于 advanceSection 的重置段） */
  m._attemptedVideoIds = new Set();
  m._startedVideoIds = new Set();
  m._unstartableVideoIds = new Map();
  m._startedVideoSrcs = new Set();
  eq(m._isVideoStartedHere(v), false,
    '★★ 切节后同一 src 必须失效（否则新节没起播也会被允许拿 ended 判完成）');
}

console.log('\n== S4 无 src 播放器（__nosrc__）同理 ==');
{
  const m = mkMachine();
  const v = { src: '', objectid: 'OID-B' };
  m._markVideoStarted(v);
  eq(m._isVideoStartedHere(v), true, '本节内：无 src 也算起播过（Mock/内联 blob 需要这条）');
  m._startedVideoSrcs = new Set();
  eq(m._isVideoStartedHere(v), false, '★★ 切节后 __nosrc__ 必须失效（它是最大的污染源：所有无 src 共用一个键）');
}

console.log('\n== S5 反向约束：本节真起播过的不能被误伤 ==');
{
  const m = mkMachine();
  const a = { src: 'https://cdn.example/A.m3u8', objectid: 'A' };
  const b = { src: 'https://cdn.example/B.m3u8', objectid: 'B' };
  m._markVideoStarted(a);
  eq(m._isVideoStartedHere(a), true, '标记 A → A 为真');
  eq(m._isVideoStartedHere(b), false, '未标记 B → B 为假（不是恒 true）');
  /* 多视频同节：两个都标记后都真 */
  m._markVideoStarted(b);
  eq(m._isVideoStartedHere(a) && m._isVideoStartedHere(b), true, '同节两个视频都可独立判定');
  /* 不能靠"永远 false"蒙过关：_isVideoStartedHere 本身仍会返回 true */
  ok(m._isVideoStartedHere(a) === true, '★ 该函数仍具备返回 true 的能力（S1 不是靠阉掉功能通过的）');
}

console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
process.exit(0);
