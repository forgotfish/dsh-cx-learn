#!/usr/bin/env node
/* ============================================================================
 * d087-qr-refresh.test.cjs — 二维码到期必须换码，不许让用户对着废码等（D-087）
 * ============================================================================
 *
 * 【真机事故（2026-12-03）】
 *   主人扫码两次都说「已扫描」，程序仍然一路等到 600 秒超时。日志：
 *     换码未成功 {"attempt":1..5,"detail":"未找到失效遮罩或刷新入口"}
 *   根因：换码只靠页面上「二维码已失效 / 重新获取」这两段文案。
 *         新布局**根本不渲染**它们，于是 refreshQrOnPage 永远失败，
 *         屏幕上一直是第一张码（约 2 分钟就过期），后 8 分钟全是废码。
 *
 * 【修法】
 *   文案只是「加速信号」，不是唯一依据。页内换码失败 → 整页重载登录页，
 *   必然拿到新 uuid。这条不依赖任何 DOM 文案。
 *
 * 【这组测试锁什么】
 *   1. 页内换码失败时，必须调用 reloadLoginPage
 *   2. 重载成功要**校准计时起点**（否则每轮都重载，把页面刷成幻灯片）
 *   3. 没有 reloadLoginPage 注入时不许崩（老宿主兼容）
 *   4. 重载失败不许抛，要记下来继续等
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const L = require('./login-flow.js');

const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}

const SHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d087-'));

/** 造一个「登录页永远不会成功」的适配器；getFrameDocuments 给空 → 页内换码必然失败 */
function makeAdapter(extra) {
  const calls = { navigate: 0, screenshot: 0, eval: 0 };
  const adapter = {
    calls,
    async getCurrentUrl() { return 'https://passport2.chaoxing.com/login?fid=&newversion=true'; },
    async getFrameDocuments() { return []; },
    async screenshot() { calls.screenshot += 1; return { ok: true }; },
    async navigate(u) { calls.navigate += 1; adapter.lastUrl = u; return { ok: true }; },
    async clearExtraHeaders() { return { ok: true }; },
    async evalInFrame() { calls.eval += 1; return null; },
    ...(extra || {}),
  };
  return adapter;
}

function makeLogger() {
  const lines = [];
  /* ★ 引擎里的 logger 签名是 log(scope, level, msg, meta)。
     我第一版按 log(level, msg, meta) 写，导致所有匹配落到 'INFO' 上、
     5 条与日志相关的断言全红 —— 测试自己的 bug，不是被测代码的问题。 */
  const rec = (args) => {
    const a = Array.from(args);
    let scope = '';
    let level = '';
    if (typeof a[0] === 'string' && /^[A-Z_]+$/.test(a[0]) && typeof a[1] === 'string' && /^(INFO|WARN|ERROR|DEBUG)$/.test(a[1])) {
      scope = a[0];
      level = a[1];
      a.splice(0, 2);
    } else if (typeof a[0] === 'string' && /^(INFO|WARN|ERROR|DEBUG)$/.test(a[0])) {
      level = a[0];
      a.splice(0, 1);
    }
    lines.push({ scope, level, msg: String(a[0] === undefined ? '' : a[0]), meta: a[1] });
  };
  return {
    lines,
    log: function () { rec(arguments); },
    info: function () { rec(arguments); },
    warn: function () { rec(arguments); },
    error: function () { rec(arguments); },
    debug: function () { rec(arguments); },
  };
}

(async () => {
  console.log('\n== R1 页内换码失败 → 必须整页重载（D-087 的核心） ==');
  {
    const adapter = makeAdapter();
    const logger = makeLogger();
    let reloads = 0;
    const r = await L.waitForLoginByUrl({
      adapter,
      cfg: { login: {} },
      logger,
      shotDir: SHOT_DIR,
      timeoutMs: 1200,
      pollMs: 40,
      refreshEveryMs: 200,
      reloadLoginPage: async () => {
        reloads += 1;
        return { ok: true, qrBornAt: Date.now() };
      },
    });
    ok(r.ok === false, '没登录成功 → 返回 ok:false');
    ok(r.reason === 'timeout', '原因是超时', r.reason);
    ok(reloads >= 1, '★ 页内换码失败后确实重载了登录页（' + reloads + ' 次）');
    const refreshed = logger.lines.filter((l) => /已换新码|整页重载/.test(String(l.msg)));
    ok(refreshed.length >= 1, '★ 日志里能看出「换了新码」（不能静默）',
      refreshed.map((l) => l.msg).join(' | ').slice(0, 120));
    const warn = logger.lines.filter((l) => /整页重载登录页/.test(String(l.msg)));
    ok(warn.length >= 1, '记录了「页内换码失败」这个事实（可排查）');
  }

  console.log('\n== R2 重载成功要校准计时起点（否则每 200ms 重载一次） ==');
  {
    /* ★ 第一版这里只数次数（<=10 算过），结果变异 M58（删掉校准）照样绿 —— 漏测。
       真正要锁的是**两次重载之间的间隔**：
         · 校准后：间隔 ≈ refreshEveryMs（从新码出生时刻算）
         · 不校准：间隔 ≈ refreshEveryMs − 重载耗时（因为计时起点在重载之前）
       所以让重载故意慢 150ms，间隔差就量得出来。 */
    const adapter = makeAdapter();
    const logger = makeLogger();
    const born = [];
    await L.waitForLoginByUrl({
      adapter,
      cfg: { login: {} },
      logger,
      shotDir: SHOT_DIR,
      timeoutMs: 1600,
      pollMs: 20,
      refreshEveryMs: 300,
      reloadLoginPage: async () => {
        await new Promise((r) => setTimeout(r, 150));   /* 模拟真实导航耗时 */
        born.push(Date.now());
        return { ok: true, qrBornAt: Date.now() };
      },
    });
    ok(born.length >= 2, '至少重载 2 次才好量间隔（实际 ' + born.length + ' 次）');
    const gaps = born.slice(1).map((t, i) => t - born[i]);
    const minGap = gaps.length ? Math.min(...gaps) : 0;
    /* 阈值 400 = refreshEveryMs(300) + 重载耗时(150) 的下界：
       校准后出生间隔 ≈ 300+150=450；不校准 ≈ 300。 */
    ok(minGap >= 400, '★ 重载间隔从新码出生时刻算起（实际最小 ' + minGap + ' ms，阈值 400）');
  }

  console.log('\n== R3 没有注入 reloadLoginPage → 不许崩（老宿主兼容） ==');
  {
    const adapter = makeAdapter();
    const logger = makeLogger();
    let threw = null;
    let r = null;
    try {
      r = await L.waitForLoginByUrl({
        adapter, cfg: { login: {} }, logger, shotDir: SHOT_DIR,
        timeoutMs: 700, pollMs: 40, refreshEveryMs: 200,
      });
    } catch (e) { threw = e; }
    ok(threw === null, '不抛异常', threw && threw.message);
    ok(r && r.reason === 'timeout', '正常超时返回');
    const failed = logger.lines.filter((l) => /换码未成功/.test(String(l.msg)));
    ok(failed.length >= 1, '仍然如实记录「换码未成功」');
  }

  console.log('\n== R4 重载失败不许抛，要记下来继续等 ==');
  {
    const adapter = makeAdapter();
    const logger = makeLogger();
    let reloads = 0;
    let threw = null;
    let r = null;
    try {
      r = await L.waitForLoginByUrl({
        adapter, cfg: { login: {} }, logger, shotDir: SHOT_DIR,
        timeoutMs: 700, pollMs: 40, refreshEveryMs: 200,
        reloadLoginPage: async () => { reloads += 1; throw new Error('导航失败'); },
      });
    } catch (e) { threw = e; }
    ok(threw === null, 'reloadLoginPage 抛错也不许把整个登录流程搞崩', threw && threw.message);
    ok(reloads >= 1, '确实尝试过重载');
    ok(r && r.reason === 'timeout', '最终按超时收场（不假装成功）');
    ok(logger.lines.some((l) => /换码未成功/.test(String(l.msg))), '失败被记录');
  }

  console.log('\n== R5 页内换码成功时，不该额外重载（避免刷成幻灯片） ==');
  {
    const adapter = makeAdapter({
      /* 给一个能点到的「重新获取」按钮 → 页内换码成功 */
      async getFrameDocuments() { return [{ frameId: 'f1' }]; },
      async evalInFrame(frameId, expr) {
        if (String(expr).includes('二维码已失效')) {
          return JSON.stringify({ expired: true, found: true, text: '重新获取', rect: { x: 10, y: 10, w: 40, h: 20 } });
        }
        return null;
      },
      async click() { return { ok: true }; },
      async jsClick() { return { ok: true }; },
    });
    const logger = makeLogger();
    let reloads = 0;
    await L.waitForLoginByUrl({
      adapter, cfg: { login: {} }, logger, shotDir: SHOT_DIR,
      timeoutMs: 800, pollMs: 40, refreshEveryMs: 200,
      reloadLoginPage: async () => { reloads += 1; return { ok: true, qrBornAt: Date.now() }; },
    });
    ok(reloads === 0, '★ 页内换码成功时不该整页重载（实际 ' + reloads + ' 次）');
    ok(logger.lines.some((l) => /已换新码/.test(String(l.msg))), '页内换码成功也有日志');
  }

  console.log('\n== R6 重载「返回 ok:false」不许被当成换码成功（withTimeout 包装陷阱） ==');
  {
    /* 写 R2 时抓到的真 bug：withTimeout 返回 {ok,value} 包装，
       第一版把包装当成结果用 —— rr.ok 只代表「没超时」，
       于是**重载自己失败（value.ok=false）也被记成「已换新码」**。 */
    const adapter = makeAdapter();
    const logger = makeLogger();
    let reloads = 0;
    await L.waitForLoginByUrl({
      adapter, cfg: { login: {} }, logger, shotDir: SHOT_DIR,
      timeoutMs: 700, pollMs: 40, refreshEveryMs: 200,
      reloadLoginPage: async () => { reloads += 1; return { ok: false, detail: '导航失败' }; },
    });
    ok(reloads >= 1, '尝试过重载');
    const success = logger.lines.filter((l) => /已换新码/.test(String(l.msg)));
    ok(success.length === 0, '★ 重载返回失败时，绝不许记「已换新码」（实际 ' + success.length + ' 条）');
    ok(logger.lines.some((l) => /换码未成功/.test(String(l.msg))), '如实记「换码未成功」');
  }

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.log('== 测试自身崩了 =='); console.log(e && e.stack); process.exit(2); });
