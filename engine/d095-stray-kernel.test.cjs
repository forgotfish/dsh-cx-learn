#!/usr/bin/env node
/* ============================================================================
 * d095-stray-kernel.test.cjs — 残留内核回收：那段「看着有、其实永远不执行」的代码（D-095）
 * ============================================================================
 *
 * 【真问题（一处 typeof 骗了所有人）】
 *   自动重启路径里写着：
 *     if (typeof killStrayBrowser === 'function') { try { killStrayBrowser() } catch (_) {} }
 *   `killStrayBrowser` 在整个仓库里**只有这一处出现**，从来没有定义过。
 *   JS 里 `typeof 未定义标识符` 不抛错、返回 'undefined'，于是这段代码
 *   永远不执行，也永远不报错 —— 读代码的人会以为「崩溃后有兜底回收」。
 *   实际后果与 args.js 里专门为 exit 21 写的归因一致：
 *   旧内核占着 profile 与单实例锁 → 新内核 exit 21 → 重试到上限 → BROWSER_CRASHED。
 *
 * 【这组测试锁什么】
 *   1. reclaimStrayKernel 的三种边界：无端口 / 端口没人听 / 参数非法 —— 都不许抛异常
 *   2. 端口真的有 DevTools 时，能通过 Browser.close 收掉；收不掉时如实报 still-alive
 *      （这一条用本机临时 server 模拟；不依赖真 Chrome）
 *   3. 重启路径**不再**出现 `typeof killStrayBrowser` 这种空转代码
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { reclaimStrayKernel } = require(path.join(__dirname, 'src', 'browser', 'cdp.js'));

const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

/** 找一个当前没人听的端口 */
function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

/** 起一个假的 DevTools HTTP 端点 */
function fakeDevtools(port) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.url === '/json/version') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ Browser: 'Fake/1.0', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/browser/fake' }));
      } else { res.writeHead(404); res.end(''); }
    });
    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });
}

(async () => {
  console.log('\n== R1 边界：参数不对时不许抛 ==');
  {
    eq((await reclaimStrayKernel(0)).reason, 'no-port', '端口 0 → no-port');
    eq((await reclaimStrayKernel(null)).reason, 'no-port', 'null → no-port');
    eq((await reclaimStrayKernel('abc')).reason, 'no-port', '非数字 → no-port');
    eq((await reclaimStrayKernel(-1)).reason, 'no-port', '负数 → no-port');
  }

  console.log('\n== R2 端口没人听：直接说没有残留，不空等 ==');
  {
    const p = await freePort();
    const t0 = Date.now();
    const r = await reclaimStrayKernel(p, { waitMs: 4000 });
    const ms = Date.now() - t0;
    eq(r.reclaimed, false, '没有残留');
    eq(r.reason, 'no-devtools', '★ 原因明确：端口没人听（不是「回收成功」）');
    ok(ms < 3000, '不空等满 waitMs（实测 ' + ms + 'ms）');
  }

  console.log('\n== R3 有 DevTools 但 WS 连不上：如实报 still-alive，不谎报成功 ==');
  {
    const p = await freePort();
    const srv = await fakeDevtools(p);
    const r = await reclaimStrayKernel(p, { waitMs: 800 });
    eq(r.reclaimed, false, '★ 收不掉就不许说收掉了');
    eq(r.reason, 'still-alive', '★ 报 still-alive（调用方据此决定要不要 kill pid / 继续报错）');
    ok(String(r.port) === String(p), '报出端口，便于排查');
    await new Promise((res) => srv.close(res));
  }

  console.log('\n== R4 有 DevTools 且端点会自己消失：判为回收成功 ==');
  {
    const p = await freePort();
    let srv = await fakeDevtools(p);
    /* 模拟「Browser.close 生效」：200ms 后把服务关掉，端口随即不响应 */
    setTimeout(() => { try { srv.close(); } catch (_) { /* ignore */ } }, 200);
    const r = await reclaimStrayKernel(p, { waitMs: 3000 });
    eq(r.reclaimed, true, '★ 端口消失 → reclaimed=true');
    eq(r.reason, 'closed', '原因 closed');
  }

  console.log('\n== R5 空转代码已删除（这才是这次事故的根）==');
  {
    const raw = fs.readFileSync(path.join(__dirname, 'src', 'browser', 'cdp.js'), 'utf8');
    /* 注释里保留历史说明是好事，判代码要看「剥掉注释后的真实代码」 */
    const code = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^[ \t]*\/\/.*$/gm, '');
    ok(!/typeof killStrayBrowser/.test(code), '★ 不再有「typeof 一个不存在的函数名」这种空转判断');
    ok(!/killStrayBrowser/.test(code), '代码里不再出现 killStrayBrowser 这个幽灵标识符（注释里的历史说明保留）');
    ok(/killStrayBrowser/.test(raw), '注释里留了这段历史，后来人不会再犯（有据可查）');
    ok(/reclaimStrayKernel\(deadPort/.test(raw), '★ 重启路径真的调用回收器（传的是死掉的端口）');
    ok(/const deadPort = _activePort/.test(raw), '★ 端口在重置前先记下来（否则传进去是 undefined）');
    const iDead = raw.indexOf('const deadPort = _activePort');
    const iReset = raw.indexOf('_conn = null; _targetId = null; _activePort = cfg.cdp.port');
    const iCall = raw.indexOf('reclaimStrayKernel(deadPort');
    ok(iDead > 0 && iReset > 0 && iCall > 0, '三处代码都存在');
    ok(iDead < iReset && iReset < iCall, '★ 顺序：先记端口 → 再重置 → 再回收（顺序错就回收了个空端口）');
  }

  console.log('\n== R6 回收器不碰别人的浏览器：只认端口，且只杀指定 pid ==');
  {
    const src = fs.readFileSync(path.join(__dirname, 'src', 'browser', 'cdp.js'), 'utf8');
    ok(/if \(Number\.isFinite\(pid\) && pid > 0 && o\.killPid !== false\)/.test(src), '杀进程需要显式 pid');
    ok(/o\.killPid !== false/.test(src), '可用 killPid:false 关掉杀进程（只关不杀）');
    /* 只检查回收器自身的函数体：不许内部去猜 9223 之类的固定端口 */
    const iFn = src.indexOf('async function reclaimStrayKernel');
    const iEnd = src.indexOf('\n}', iFn);
    const body = iFn >= 0 && iEnd > iFn ? src.slice(iFn, iEnd) : '';
    ok(body.length > 200, '取到回收器函数体');
    ok(!/9223/.test(body), '★ 回收器里不出现写死的 9223（写死端口会连到别人的浏览器）');
    ok(/const p = Number\(port\)/.test(body), '端口只来自参数');
  }

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('测试自身异常:', (e && e.stack) || e); process.exit(1); });
