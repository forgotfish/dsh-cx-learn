#!/usr/bin/env node
/* ============================================================================
 * d131-cdp-classify.test.cjs — D-131：「CDP 通道坏」与「页面不认识」必须分得开
 * ============================================================================
 *
 * 【为什么】
 *   issue #2 收尾（xlx924 真机）：切到 7.3 之后浏览器失联，
 *     04:44:28 tick 异常，计入连续失败 1/3 {"err":"CDP 调用超时: Page.getFrameTree"}
 *     04:45:14 tick 异常，计入连续失败 2/3
 *     04:46:00 tick 异常，计入连续失败 3/3
 *     04:46:00 FATAL: UNRECOGNIZED_PAGE
 *   诊断里 topUrl 是对的、tocFound:true、frames 都在 —— **页面没坏，坏的是通道**。
 *   报成 UNRECOGNIZED_PAGE 会把人引向「换选择器 / 页面改版」这个完全错误的方向。
 *
 * 【本文件钉住】
 *   · 传输层特征词 → true（该重连、该报 CDP_TIMEOUT）
 *   · 业务/选择器报错 → false（该看 DOM，该报 UNRECOGNIZED_PAGE）
 *   · 空串 / null / undefined → false（不猜）
 *
 * 运行：node engine/d131-cdp-classify.test.cjs
 * ==========================================================================*/
'use strict';

const { isCdpTransportError } = require('./src/learn/run.js');

const fails = [];
function ok(cond, name, extra) {
  if (cond) console.log('  ✓ ' + name);
  else { console.log('  ✗ ' + name + (extra ? '  ← ' + extra : '')); fails.push(name); }
}

/** 必须是 true：这些是传输层故障 */
const TRANSPORT = [
  'CDP 调用超时: Page.getFrameTree',       // ★ issue #2 现场原句
  'CDP 调用超时: Runtime.evaluate',
  'CDP 调用超时: Page.captureScreenshot',
  'WebSocket is not open: readyState 3 (CLOSED)',
  'websocket closed',
  '连接已关闭',
  '连接被关闭',
  '连接中断',
  'Connection closed',
  'Connection reset by peer',
  'Connection refused',
  'Target closed',
  'Target detached',
  'Target crashed',
  'Session closed',
  'Session detached',
  'write EPIPE',
  'read ECONNRESET',
  'connect ECONNREFUSED 127.0.0.1:9222',
  'socket hang up',
  '浏览器已断开',
];

/** 必须是 false：这些是「页面不认识」，不能被当成通道问题而跳过诊断 */
const NOT_TRANSPORT = [
  '找不到视频播放器',
  '未识别到章节目录',
  '选择器 .ans-job-finished 未命中',
  '题目截图失败',
  'frame 执行上下文未就绪: 4C3856AEF3376BB8F093A0423D20726F',
  '页面执行异常: TypeError: Cannot read properties of null',
  'HTTP 503 {"ok":false,"code":"LLM_ERROR"}',
  'ALL_PROVIDERS_FAILED [host: HTTP 503]',
  '需要人工验证',
  '登录态失效',
  '',
  null,
  undefined,
];

console.log('== 1. 传输层故障 → true ==');
for (const s of TRANSPORT) {
  ok(isCdpTransportError(s) === true, '★ ' + JSON.stringify(s));
}

console.log('== 2. 页面/业务报错 → false（不许误判成通道问题）==');
for (const s of NOT_TRANSPORT) {
  ok(isCdpTransportError(s) === false, '★ ' + JSON.stringify(s));
}

console.log('== 3. 关键边界 ==');
{
  /* 报告里两条最容易混的 */
  ok(isCdpTransportError('CDP 调用超时: Page.getFrameTree') === true, '★ 真机现场那句必须是 true');
  ok(isCdpTransportError('frame 执行上下文未就绪: 4C38') === false,
    '★ frame 上下文未就绪是**帧**的问题（截图重试那条路），不是通道断');
  /* 数字/对象等非字符串不抛 */
  ok(isCdpTransportError(0) === false, '数字 0 不抛且为 false');
  ok(isCdpTransportError({}) === false, '对象不抛且为 false');
  ok(isCdpTransportError([]) === false, '数组不抛且为 false');
}

console.log('');
if (fails.length) {
  console.log('== 失败 ' + fails.length + ' 项 ==');
  fails.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
console.log('== 全部通过 ==');
