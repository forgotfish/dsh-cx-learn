#!/usr/bin/env node
/* ============================================================================
 * d103-adapter-contract.test.cjs — 契约要自检、且签名不许漂移（D-103）
 * ============================================================================
 *
 * 【两个缺陷】
 *   A. `assertAdapter` 不抛错，而且两个调用点都写成
 *        try { assertAdapter(adapter) } catch (_) {}
 *      于是「契约不完整」在启动时被**安静吞掉**，真正炸的地方变成二十分钟后
 *      某行 `this.adapter.openTarget is not a function`。启动自检不响，
 *      比没有自检更坏 —— 它让人以为已经查过了。
 *
 *   B. 契约表写 `click(frameId, kind, arg)`，真实实现是 `click(frameId, rect)`。
 *      业务层（machine.clickFound）就是按 rect 调的：先 `__cx.find(kind,arg)`
 *      拿到 rect，再点 rect 中心。**文档和实现对不上** —— 新写适配器的人照文档
 *      传 kind/arg，点击会「返回成功但没反应」，这是最难查的一类 bug。
 *
 * 【这组测试锁什么】
 *   C1 缺方法 → 抛错（带 code=ADAPTER_CONTRACT_VIOLATION 和 missing 清单）
 *   C2 显式 {throwIt:false} 时只报不抛（保留给确需降级的调用方）
 *   C3 完整 adapter → 不抛，返回 {ok:true}
 *   C4 契约表里的 click 签名与真实实现一致（rect，不是 kind）
 *   C5 直播要用的四个多标签页方法在契约里（openTarget/closeTarget/attachTarget/getTargetId）
 *   C6 两个调用点不再用空 catch 吞掉自检
 *   C7 machine.clickFound 真的按「先 find 拿 rect、再点 rect」调用 adapter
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

const CONTRACT = require(path.join(ROOT, 'engine', 'adapter-contract.js'));
const RUN_SRC = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'learn', 'run.js'), 'utf8');
const LOGIN_SRC = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'login', 'index.js'), 'utf8');
const CDP_SRC = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'browser', 'cdp.js'), 'utf8');
const MACHINE_SRC = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'), 'utf8');

/** 造一个「完整实现契约」的 adapter（每个方法都是函数） */
function fullAdapter() {
  const a = {};
  for (const k of Object.keys(CONTRACT.ADAPTER_METHODS)) a[k] = async () => ({ ok: true });
  a.getTargetId = () => null;
  return a;
}

console.log('== C1 缺方法 → 抛错（不许安静吞掉）==');
{
  let threw = null;
  try { CONTRACT.assertAdapter({}, 'run'); } catch (e) { threw = e; }
  ok(!!threw, '★★ 空对象 → 抛错（启动自检要响）');
  eq(threw && threw.code, 'ADAPTER_CONTRACT_VIOLATION', '错误带 code');
  ok(!!(threw && Array.isArray(threw.missing) && threw.missing.length > 0), '错误带 missing 清单',
    threw && JSON.stringify(threw.missing && threw.missing.slice(0, 3)));
  ok(!!(threw && /engine\/adapter-contract\.js/.test(String(threw.message))), '错误信息指向契约文件（让人知道去哪改）');
}

console.log('\n== C2 显式 throwIt:false 时只报不抛 ==');
{
  const origErr = console.error;
  let logged = 0;
  console.error = () => { logged += 1; };
  let res = null;
  let threw = false;
  try { res = CONTRACT.assertAdapter({}, 'run', { throwIt: false }); } catch (_) { threw = true; }
  console.error = origErr;
  eq(threw, false, '不抛（显式要求降级时）');
  eq(res && res.ok, false, '返回 ok:false');
  ok(logged >= 1, '★ 但仍然打了 console.error（不会完全静默）');
}

console.log('\n== C3 完整 adapter → 不抛且 ok ==');
{
  let res = null;
  let threw = null;
  try { res = CONTRACT.assertAdapter(fullAdapter(), 'run'); } catch (e) { threw = e; }
  eq(threw, null, '完整实现不抛');
  eq(res && res.ok, true, '返回 ok:true');
  eq(res && res.missing.length, 0, 'missing 为空');
}

console.log('\n== C4 click 签名必须与真实实现一致（这是漂移本身）==');
{
  const decl = String(CONTRACT.ADAPTER_METHODS.click || '');
  ok(/click:\s*'async \(frameId, rect/.test('click: ' + decl) || decl.indexOf('rect') >= 0,
    '★ 契约表里 click 的第二个参数是 rect', decl.slice(0, 60));
  ok(decl.indexOf('kind') < 0 || decl.indexOf('rect') < decl.indexOf('kind'),
    '★ 契约表不再把 click 描述成 (frameId, kind, arg)');
  /* 真实实现签名 */
  const m = CDP_SRC.match(/async click\s*\(([^)]*)\)/);
  ok(!!m, '能在 cdp.js 里找到 click 实现');
  eq((m && m[1].replace(/\s/g, '')), 'frameId,rect', '★ 实现签名就是 click(frameId, rect)');
  /* 两边一致：契约描述里出现 rect */
  ok(decl.indexOf('rect') >= 0, '契约描述含 rect（与实现同形）');
}

console.log('\n== C5 直播要用的四个多标签页方法必须在契约里 ==');
{
  for (const name of ['openTarget', 'closeTarget', 'attachTarget', 'getTargetId']) {
    ok(typeof CONTRACT.ADAPTER_METHODS[name] === 'string', '★ 契约含 ' + name);
  }
  /* 它们必须真的被 handleLiveTask 用到（否则不该进契约） */
  const liveBody = MACHINE_SRC.slice(MACHINE_SRC.indexOf('async handleLiveTask('), MACHINE_SRC.indexOf('async playSectionVideo('));
  for (const name of ['openTarget', 'closeTarget', 'attachTarget']) {
    ok(liveBody.indexOf('adapter.' + name) >= 0, '直播路径确实在用 adapter.' + name);
  }
}

console.log('\n== C6 调用点不许空 catch 吞掉自检 ==');
{
  ok(!/try \{ if \(CONTRACT && CONTRACT\.assertAdapter\) CONTRACT\.assertAdapter\(adapter, 'run'\); \} catch \(_\) \{\}/.test(RUN_SRC),
    '★ run.js 不再用空 catch 包自检');
  ok(/CONTRACT\.assertAdapter\(adapter, 'run'\)/.test(RUN_SRC), 'run.js 仍然调用自检');
  ok(!/try \{ if \(CONTRACT && CONTRACT\.assertAdapter\) CONTRACT\.assertAdapter\(adapter, 'runLogin'\); \} catch \(_\) \{\}/.test(LOGIN_SRC),
    '★ login/index.js 不再用空 catch 包自检');
  ok(/CONTRACT\.assertAdapter\(adapter, 'runLogin'\)/.test(LOGIN_SRC), 'login 仍然调用自检');
}

console.log('\n== C7 clickFound 必须「先 find 拿 rect、再点 rect」（行为对账）==');
(async () => {
  const { LearnMachine } = require(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'));
  const { CONFIG, mergeConfig } = require(path.join(ROOT, 'engine', 'src', 'core', 'config.js'));
  const { humanize } = require(path.join(ROOT, 'engine', 'src', 'core', 'logging.js'));
  const cfg = mergeConfig(CONFIG, {
    humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseMs: [1, 1], pollMs: [1, 1] },
  });
  /* ★ 必须 configure：clickFound → humanize.beforeClick 读 clickDelayMs，
     没配就 null.clickDelayMs（这条坑 d099/ i002 都踩过，测试自己负责配） */
  humanize.configure(cfg.humanize);
  const seen = [];
  const adapter = {
    async evalInFrame(f, e) {
      seen.push(['eval', String(e).slice(0, 40)]);
      if (String(e).indexOf('__cx.find') >= 0) return { ok: true, layer: 2, note: 'n', rect: { x: 7, y: 9, w: 11, h: 13 } };
      return null;
    },
    async click(frameId, rect) { seen.push(['click', frameId, rect]); return { ok: true }; },
    async jsClick() { seen.push(['jsClick']); return { ok: false }; },
  };
  const m = new LearnMachine(adapter, cfg);
  const r = await m.clickFound('f1', 'btnX', { a: 1 });
  eq(r && r.ok, true, 'clickFound 成功');
  const clicks = seen.filter((s) => s[0] === 'click');
  eq(clicks.length, 1, '★ 只点了一次');
  eq(clicks[0] && clicks[0][1], 'f1', '点击的 frameId 正确');
  eq(JSON.stringify(clicks[0] && clicks[0][2]), JSON.stringify({ x: 7, y: 9, w: 11, h: 13 }),
    '★★ 第二个参数是 __cx.find 返回的 rect（不是 kind/arg）—— 契约描述的行为');
  ok(seen.some((s) => s[0] === 'eval' && s[1].indexOf('__cx.find') >= 0), '先调用了 __cx.find');

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('测试自身异常:', (e && e.stack) || e); process.exit(1); });
