/* ============================================================================
 * engine/src/browser/exit-guard.js — 进程退出守卫：任何退出路径都收掉浏览器，避免占着调试端口
 * ----------------------------------------------------------------------------
 * 由 engine/chaoxing-autolearn.js 按职责拆出（scripts/split-engine.cjs）。
 * 拆分只做搬运，逻辑与原文件等价；要改行为在本文件内改，并补对应测试。
 *
 * ★ D-094（2026-12-04）：两个真问题在这里修掉
 *   1. **300ms 收不住 shutdown**：shutdown 内部是「Browser.close（≤3s）+ 等端口释放（≤8s）
 *      + cookie 落盘（≤8s）」，而原来 setTimeout(process.exit, 300) 到点就砍 ——
 *      Browser.close 的往返还没回来进程就没了，内核照旧活着。
 *      现在改成「等 Promise，最多等 GRACE，到点再砍」：detach 是毫秒级（立即返回），
 *      shutdown 至少能等到 close 请求发出去、内核开始退出的那一刻。
 *   2. **看课进程从来不登记 adapter**：唯一的 setActiveAdapter 在 login/index.js。
 *      `run()`（看课）被 SIGTERM 时 _activeAdapter 是 null → 什么都不做。
 *      已在 run.js 的 adapter 创建处补上登记，这里只保证语义正确。
 * ==========================================================================*/
'use strict';

let _guardInstalled = false;
let _activeAdapter = null;
/** 由登录/看课流程登记当前 adapter，供退出守卫在进程结束时收掉浏览器。 */
function setActiveAdapter(a) { _activeAdapter = a; }
function getActiveAdapter() { return _activeAdapter; }

/**
 * 退出前给收尾动作的宽限时间（毫秒）。
 * 300ms 是实测不够的（见文件头）；3000ms 足够走完 Browser.close 往返，
 * 又不会让「点停止」这件事在界面上卡住。可用 CX_EXIT_GRACE_MS 覆盖。
 */
function exitGraceMs(env) {
  const n = Number(String((env || process.env || {}).CX_EXIT_GRACE_MS || '').trim());
  return Number.isFinite(n) && n > 0 ? n : 3000;
}

/**
 * 收尾（纯逻辑，便于测试）：决定用 detach 还是 shutdown。
 *   CX_KEEP_BROWSER=1 → detach（只断连接，会话留着，符合「停止≠关会话」）
 *   其它            → shutdown（一次性登录的老语义）
 */
function pickTeardown(adapter, env) {
  const a = adapter || null;
  if (!a) return { fn: null, kind: 'none' };
  const keep = String((env || process.env || {}).CX_KEEP_BROWSER || '') === '1';
  if (keep && typeof a.detach === 'function') return { fn: a.detach, kind: 'detach' };
  if (typeof a.shutdown === 'function') return { fn: a.shutdown, kind: 'shutdown' };
  if (typeof a.detach === 'function') return { fn: a.detach, kind: 'detach' };
  return { fn: null, kind: 'none' };
}

/**
 * 执行收尾并保证在 grace 内结束进程。
 * @returns {Promise<{kind:string, ran:boolean, timedOut:boolean}>}
 */
function teardownAndExit(code, opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const exit = typeof o.exit === 'function' ? o.exit : (c) => process.exit(c);
  const grace = Number.isFinite(o.graceMs) ? Number(o.graceMs) : exitGraceMs(env);
  const adapter = o.adapter !== undefined ? o.adapter : _activeAdapter;
  const { fn, kind } = pickTeardown(adapter, env);

  return new Promise((resolve) => {
    let settled = false;
    const done = (timedOut) => {
      if (settled) return;
      settled = true;
      try { exit(code); } catch (_) { /* ignore */ }
      resolve({ kind, ran: kind !== 'none', timedOut: !!timedOut });
    };
    const timer = setTimeout(() => done(true), grace);
    /* ★ 不许 unref：这个定时器是「收尾挂住时的唯一出路」。
       unref 掉的话，若收尾 promise 永不 resolve，事件循环会被抽空 —— 进程静默退出、
       后面的代码一行都不跑，比挂住更危险（测试里实测过：断言被整段跳过）。 */

    if (!fn) { done(false); return; }
    try {
      /* 显式 .call 绑定，避免解构后 this 丢失 */
      Promise.resolve(fn.call(adapter)).then(() => done(false)).catch(() => done(false));
    } catch (_) { done(false); }
  });
}

function installExitGuard(opts) {
  if (_guardInstalled) return;
  _guardInstalled = true;
  const o = opts || {};
  const bye = (code) => {
    /* 不 await：进程即将退出，teardownAndExit 内部自己有 grace 上限 */
    teardownAndExit(code, o);
  };
  process.on('SIGTERM', () => bye(143));
  process.on('SIGINT', () => bye(130));
  /* D-094：关终端/断 SSH 会发 SIGHUP，原来没人接 → 直接按默认行为死掉，内核留下 */
  try { process.on('SIGHUP', () => bye(129)); } catch (_) { /* Windows 无 SIGHUP 也不报错 */ }
}

module.exports = {
  _guardInstalled,
  _activeAdapter,
  setActiveAdapter,
  getActiveAdapter,
  pickTeardown,
  teardownAndExit,
  exitGraceMs,
  installExitGuard
};
