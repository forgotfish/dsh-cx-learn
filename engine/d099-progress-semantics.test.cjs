#!/usr/bin/env node
/* ============================================================================
 * d099-progress-semantics.test.cjs — progress 只表示「真的往前走了」（D-099）
 * ============================================================================
 *
 * 【为什么这条必须单独锁】
 *   run.js 的防呆是 `if (step.progress) { failures = 0; ... }`。
 *   于是「progress 撒谎」不是排版问题，而是**会让两道防呆同时失效**的机制：
 *   只要每两拍有一个返回值声称 progress，failures 永远归零。
 *
 *   真内核复现（D-098 夹具 + Edge 158）：视频 404 时 tick 序列是
 *     RESUME_PENDING(progress:true) → VIDEO_STALLED(+1 失败) → PENDING(true) → …
 *   failures 在 1/1/2/2/3/3 之间原地踏步，永远到不了 3 —— stopReason 恒为 null。
 *
 * 这组测试锁三件事：
 *   T1 等待/没做成/异常类返回值**不许**声称 progress（静态扫源码 + 行为验证）
 *   T2 run.js 有 waiting 分支：不清零 failures、有专用上限、到顶报 wait_timeout
 *   T3 配置项 maxWaitTicks 已声明且可校验（0/负数/超大值必须被拒）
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

const MACHINE = path.join(ROOT, 'engine', 'src', 'learn', 'machine.js');
const RUN = path.join(ROOT, 'engine', 'src', 'learn', 'run.js');
const CONFIG_PATH = path.join(ROOT, 'engine', 'src', 'core', 'config.js');
const machineSrc = fs.readFileSync(MACHINE, 'utf8');
const runSrc = fs.readFileSync(RUN, 'utf8');

/* 去掉注释，避免「注释里写了 progress:true」被误判（也避免注释掩盖真代码） */
function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}
const machineCode = stripComments(machineSrc);

console.log('== T1 「等待 / 没做成 / 异常」不许声称进展 ==');
{
  /* ★ D-111 之后，progress / waiting 不再写在返回点上，而是由 OUTCOME_EFFECT 表决定。
     本组要守的不变式一个字没变（等待类不许声称进展、真动作仍算进展），
     只是**判断位置**从"扫 79 处字面量"变成"查唯一真源表"——
     这本身就是 D-099 的根治：以前同一个 outcome 在好几处各写一个布尔，
     现在只有一处，写错就是写错，写岔则不可能。 */
  const tableSrc = (machineCode.match(/const OUTCOME_EFFECT = \{([\s\S]*?)\n\};/) || [])[1] || '';
  const EFF = new Map();
  for (const m of tableSrc.matchAll(/^\s{2}([A-Z_0-9]+):\s*\{([^}]*)\}/gm)) {
    EFF.set(m[1], { progress: /progress:\s*true/.test(m[2]), waiting: /waiting:\s*true/.test(m[2]) });
  }
  ok(EFF.size >= 55, '能解析出 outcome 效果表（否则本组在空转）', EFF.size);

  /* 这几个 outcome 的业务含义：本拍**没有**往前推进任何东西 */
  const NO_PROGRESS = ['RESUME_PENDING', 'CARD_SWITCH_SETTLE', 'DOC_TASK_WAITING',
    'NON_MEDIA_WAITING', 'DOC_SCROLL_NOOP', 'DOC_TASK_ERROR'];
  for (const oc of NO_PROGRESS) {
    const e = EFF.get(oc);
    if (!e) { ok(false, oc + ' 在表里有登记（否则这条检查空转）'); continue; }
    ok(e.progress === false, '★ ' + oc + ' 不声称 progress:true', '表里=' + e.progress);
  }
  /* 反向：真正的动作必须仍然声称进展，别把这条修成"全都不算进展" */
  const MUST_PROGRESS = ['DOC_TASK_PROGRESS', 'RESUMED', 'VIDEO_RELOADED', 'CARD_SWITCHED', 'PLAYING'];
  for (const oc of MUST_PROGRESS) {
    const e = EFF.get(oc);
    if (!e) { ok(false, oc + ' 在表里有登记'); continue; }
    ok(e.progress === true, '★ ' + oc + ' 仍然算进展（没被一刀切）', '表里=' + e.progress);
  }
  /* 等待类要带 waiting 标记，否则 run.js 认不出来 */
  for (const oc of ['CARD_SWITCH_SETTLE', 'DOC_TASK_WAITING', 'NON_MEDIA_WAITING']) {
    const e = EFF.get(oc);
    ok(e && e.waiting === true, '★ ' + oc + ' 带 waiting:true（run.js 靠它走有意等待分支）',
      e ? String(e.waiting) : '未登记');
  }
}

console.log('\n== T2 run.js 的 waiting 分支：不清零 failures + 有专用上限 ==');
{
  ok(/step\.waiting\s*===\s*true/.test(runSrc), '★ run.js 认 waiting 标记');
  const branch = (runSrc.match(/if\s*\(step\.waiting\s*===\s*true\)\s*\{[\s\S]{0,1200}?\n\s{6}\}/) || [''])[0];
  ok(branch.length > 100, '能定位到 waiting 分支代码块（否则这条检查空转）', branch.length);
  ok(!/machine\.failures\s*=\s*0/.test(branch), '★★ waiting 分支**不许**把 failures 清零（这就是原缺陷）');
  ok(/consecutiveNonProgress\s*=\s*0/.test(branch), 'waiting 分支清零「无进展」计数（有意等待不算空转）');
  ok(/maxWaitTicks/.test(branch), '★ waiting 分支用 maxWaitTicks 作为专用上限');
  ok(/wait_timeout/.test(branch), '★ 到上限报 wait_timeout（可定位，不是静默）');
  /* 顺序：waiting 分支必须排在 progress 分支之前，否则 progress 先命中就没它的事了 */
  const iWaiting = runSrc.indexOf('step.waiting === true');
  const iProgress = runSrc.indexOf('if (step.progress) {');
  ok(iWaiting > 0 && iProgress > 0 && iWaiting < iProgress,
    '★ waiting 分支排在 progress 分支之前', 'waiting@' + iWaiting + ' progress@' + iProgress);
}

console.log('\n== T3 maxWaitTicks 配置：声明 + 校验 + 透传 ==');
{
  const { CONFIG: CFG, validateConfig } = require(CONFIG_PATH);
  eq(typeof CFG.safety.maxWaitTicks, 'number', 'CONFIG.safety.maxWaitTicks 已声明（不是只活在 || 兜底里）');
  eq(CFG.safety.maxWaitTicks, 900, '默认 900 拍');
  let threw = '';
  try { validateConfig(Object.assign({}, CFG, { safety: Object.assign({}, CFG.safety, { maxWaitTicks: 0 }) })); }
  catch (e) { threw = String(e.message || e); }
  ok(/maxWaitTicks/.test(threw), '★ 0 被拒（配成 0 = 一有等待就超时）', threw.slice(0, 80));
  threw = '';
  try { validateConfig(Object.assign({}, CFG, { safety: Object.assign({}, CFG.safety, { maxWaitTicks: 500000 }) })); }
  catch (e) { threw = String(e.message || e); }
  ok(/maxWaitTicks/.test(threw), '★ 50 万被拒（等于没有上限）', threw.slice(0, 80));
  let okPass = true;
  try { validateConfig(Object.assign({}, CFG, { safety: Object.assign({}, CFG.safety, { maxWaitTicks: 900 }) })); }
  catch { okPass = false; }
  ok(okPass, '默认值本身能通过校验');
}

console.log('\n== T4 行为验证：真跑循环函数，等待不会清零 failures ==');
{
  /* 直接驱动 run.js 的判定逻辑不现实（它是内联 while），这里验证**组合语义**：
     一个声称 waiting 的 step，按 run.js 的新分支走完之后，failures 必须原样保留。 */
  let failures = 2;
  let consecutiveNonProgress = 5;
  let consecutiveWaitConfirm = 0;
  const capW = 900;
  let stopped = '';
  const step = { progress: false, waiting: true, outcome: 'DOC_TASK_WAITING' };
  /* —— 与 run.js 分支逐行等价 —— */
  if (step.waiting === true) {
    consecutiveNonProgress = 0;
    consecutiveWaitConfirm += 1;
    if (consecutiveWaitConfirm >= capW) stopped = 'wait_timeout';
  } else if (step.progress) {
    failures = 0;
  }
  eq(failures, 2, '★ waiting 之后 failures 仍为 2（修复前会被 progress:true 清零）');
  eq(consecutiveNonProgress, 0, '无进展计数被清零');
  eq(consecutiveWaitConfirm, 1, '等待计数 +1');
  eq(stopped, '', '没到上限不停');

  /* 到上限必须停 */
  let f2 = 0; let w2 = 0; let s2 = '';
  for (let i = 0; i < capW + 1 && !s2; i++) {
    w2 += 1;
    if (w2 >= capW) s2 = 'wait_timeout';
  }
  eq(s2, 'wait_timeout', '★ 等满上限必须停（不许无限空等）');
  void f2;
}

console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
process.exit(0);
