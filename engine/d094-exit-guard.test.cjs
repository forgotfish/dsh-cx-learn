#!/usr/bin/env node
/* ============================================================================
 * d094-exit-guard.test.cjs — 退出守卫：收尾要真的收，且不许无限等（D-094）
 * ============================================================================
 *
 * 【真问题（读代码 + 实测）】
 *   1. 原实现 `setTimeout(() => process.exit(code), 300)`：300ms 到点硬退。
 *      而 shutdown 内部是 Browser.close（≤3s）+ 等端口释放（≤8s）+ cookie 落盘（≤8s）。
 *      结果：Browser.close 的往返还没回来进程就没了 → 内核照旧活着、端口照旧占着。
 *   2. CX_KEEP_BROWSER=1 时必须走 detach（只断连接、会话留着）；
 *      没登记 adapter 时什么都不做 —— 而**看课进程原来从不登记**（唯一登记点在 login）。
 *
 * 【这组测试用的是可注入的 exit / adapter，不真的杀进程】
 * ==========================================================================*/
'use strict';

const path = require('node:path');
const G = require(path.join(__dirname, 'src', 'browser', 'exit-guard.js'));

const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

(async () => {
  console.log('\n== E1 宽限时间的口径 ==');
  {
    eq(G.exitGraceMs({}), 3000, '★ 默认 3000ms（原来 300ms，实测不够 Browser.close 往返）');
    eq(G.exitGraceMs({ CX_EXIT_GRACE_MS: '500' }), 500, '可用 CX_EXIT_GRACE_MS 覆盖');
    eq(G.exitGraceMs({ CX_EXIT_GRACE_MS: 'abc' }), 3000, '非法值回默认，不返回 NaN');
    eq(G.exitGraceMs({ CX_EXIT_GRACE_MS: '0' }), 3000, '0 也回默认（不许等于立即退）');
    ok(G.exitGraceMs({}) >= 1000, '★ 至少 1 秒（比 300ms 那次事故的意义就在这里）');
  }

  console.log('\n== E2 选哪种收尾 ==');
  {
    const both = { detach() {}, shutdown() {} };
    eq(G.pickTeardown(both, {}).kind, 'shutdown', '默认 shutdown（一次性登录的老语义）');
    eq(G.pickTeardown(both, { CX_KEEP_BROWSER: '1' }).kind, 'detach', '★ 会话期间（CX_KEEP_BROWSER=1）→ detach，不关内核');
    eq(G.pickTeardown({ detach() {} }, {}).kind, 'detach', '只有 detach 时退回 detach');
    eq(G.pickTeardown({ shutdown() {} }, { CX_KEEP_BROWSER: '1' }).kind, 'shutdown', '要保留会话但没有 detach → 只能 shutdown');
    eq(G.pickTeardown(null, {}).kind, 'none', '没有 adapter → none');
    ok(G.pickTeardown(both, {}).fn === both.shutdown, '返回的是绑定前的原函数（调用时要 .call）');
  }

  console.log('\n== E3 正常收尾：先等收尾动作完成，再退出 ==');
  {
    let exited = null;
    let called = 0;
    const adapter = { async shutdown() { called += 1; } };
    const r = await G.teardownAndExit(143, { adapter, exit: (c) => { exited = c }, graceMs: 2000 });
    eq(called, 1, 'shutdown 被调用一次');
    eq(exited, 143, '退出码透传（143 = SIGTERM）');
    eq(r.ran, true, '报告「确实执行了收尾」');
    eq(r.timedOut, false, '没有超时');
  }

  console.log('\n== E4 收尾抛异常/拒绝：也要退出，不许卡住 ==');
  {
    let exited = null;
    const throwing = { async shutdown() { throw new Error('CDP socket gone'); } };
    const r = await G.teardownAndExit(143, { adapter: throwing, exit: (c) => { exited = c }, graceMs: 2000 });
    eq(exited, 143, '★ 收尾失败仍然退出（不能因为关不掉浏览器就挂住）');
    eq(r.timedOut, false, '不算超时（是失败不是挂住）');

    let exited2 = null;
    const syncThrow = { shutdown() { throw new Error('sync boom'); } };
    await G.teardownAndExit(130, { adapter: syncThrow, exit: (c) => { exited2 = c }, graceMs: 2000 });
    eq(exited2, 130, '同步抛也照样退出');
  }

  console.log('\n== E5 收尾挂住：到宽限期必须硬退（不许无限等）==');
  {
    let exited = null;
    const hang = { shutdown() { return new Promise(() => { /* 永不 resolve */ }); } };
    const t0 = Date.now();
    const r = await G.teardownAndExit(143, { adapter: hang, exit: (c) => { exited = c }, graceMs: 120 });
    const ms = Date.now() - t0;
    eq(exited, 143, '★ 挂住也退出');
    eq(r.timedOut, true, '并如实报告 timedOut');
    ok(ms >= 100 && ms < 1500, '★ 在宽限期附近退出（实测 ' + ms + 'ms）');
  }

  console.log('\n== E6 KEEP_BROWSER=1 时走 detach（会话不死）==');
  {
    const seen = [];
    const adapter = {
      async detach() { seen.push('detach'); },
      async shutdown() { seen.push('shutdown'); },
    };
    const env = Object.assign({}, process.env, { CX_KEEP_BROWSER: '1' });
    await G.teardownAndExit(143, { adapter, env, exit: () => {}, graceMs: 2000 });
    eq(seen.join(','), 'detach', '★ 只 detach，绝不 shutdown（关了内核就要重新扫码）');
  }

  console.log('\n== E7 没有 adapter：不报错、立即退出 ==');
  {
    let exited = null;
    const r = await G.teardownAndExit(0, { adapter: null, exit: (c) => { exited = c }, graceMs: 1000 });
    eq(exited, 0, '立即退出');
    eq(r.kind, 'none', 'kind=none');
    eq(r.ran, false, '没有收尾动作');
  }

  console.log('\n== E8 登记接口 + 接线（看课流程必须登记）==');
  {
    ok(typeof G.setActiveAdapter === 'function', '有 setActiveAdapter');
    ok(typeof G.getActiveAdapter === 'function', '有 getActiveAdapter（测试/诊断可读）');
    const fake = { async shutdown() {} };
    G.setActiveAdapter(fake);
    ok(G.getActiveAdapter() === fake, '登记后能读回同一个对象');

    const runSrc = require('node:fs').readFileSync(path.join(__dirname, 'src', 'learn', 'run.js'), 'utf8');
    ok(/exit-guard\.js/.test(runSrc), '★ 看课流程 run.js 引用了退出守卫');
    ok(/setActiveAdapter\(adapter\)/.test(runSrc), '★ run.js 创建 adapter 后立即登记');
    const iRun = runSrc.indexOf('createCdpAdapter(cfg)');
    const iSet = runSrc.indexOf('setActiveAdapter(adapter)');
    ok(iRun > 0 && iSet > 0 && iSet > iRun, '★ 登记发生在 adapter 创建之后（顺序反了就登记了个 undefined）');

    const guardSrc = require('node:fs').readFileSync(path.join(__dirname, 'src', 'browser', 'exit-guard.js'), 'utf8');
    ok(/SIGHUP/.test(guardSrc), 'SIGHUP 也接（关终端/断 SSH 时内核不许留下）');
    ok(!/process\.exit\(code\), 300\)/.test(guardSrc), '★ 那个 300ms 硬退已经删掉');
  }

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('测试自身异常:', (e && e.stack) || e); process.exit(1); });
