#!/usr/bin/env node
/* ============================================================================
 * d131-follow-fallback.test.cjs — D-131：`sessionController.wait` 缺失时的 follow 回退
 * ============================================================================
 * 背景（issue #2 真机复测，xlx924，DSH 0.2.1-rc.5）：
 *   `sc.wait` 不存在 → `TypeError: sc.wait is not a function` → 503 → 引擎记
 *   AI_TRANSPORT_ERROR。**32 次调用 32 次失败、整轮 0 完成**，而 `model:""`
 *   让人误判成空配置问题。
 *
 * 本文件钉住：
 *   · 有 wait 时**仍走 wait**（不改变 0.2.2+ 的既有行为）
 *   · 无 wait 有 follow 时走 follow，且能拿到文本
 *   · opening 快照 / 单条事件帧 / events 数组 / 裸事件帧 四种形状都能抠出事件
 *   · afterSeq 过滤（不重读旧回复）
 *   · 无 assistant 回复 → LLM_TIMEOUT；空文本 → LLM_EMPTY
 *   · wait 与 follow 都没有 → SESSION_API_UNSUPPORTED（可读，不是裸 TypeError）
 *   · 没有 prompt → SESSION_API_UNSUPPORTED
 *
 * 用法：node scripts/d131-follow-fallback.test.cjs
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d131-'));
process.env.DSH_HOME = TMP;

const fails = [];
function ok(cond, name, extra) {
  if (cond) console.log('  ✓ ' + name);
  else { console.log('  ✗ ' + name + (extra ? '  ← ' + extra : '')); fails.push(name); }
}

const rec = (type, seq, content) => ({ event: { type, seq, data: { message: { content } } } });
const asst = (seq, text) => rec('assistant/message', seq, [{ type: 'text', text }]);

/** 造一个「有 follow、没有 wait」的 sessionController（0.2.1-rc.5 形状）。 */
function ctxWithFollow(frames, opts) {
  const o = opts || {};
  const calls = { creates: 0, prompts: 0, follows: [] };
  return {
    calls,
    ctx: {
      sessionController: {
        create: async () => { calls.creates++; return { sessionId: o.sessionId || 'sess-f' }; },
        prompt: async () => { calls.prompts++; },
        /* 注意：**没有 wait** —— 这正是 0.2.1-rc.5 */
        follow: (request, signal) => {
          calls.follows.push(request);
          return (async function* () {
            for (const f of frames) {
              if (o.frameDelayMs) await new Promise((r) => setTimeout(r, o.frameDelayMs));
              if (signal && signal.aborted) return;
              yield f;
            }
            /* 流结束：挂住不返回，模拟真实 follow 一直跟随 */
            if (o.hangAfterFrames !== false) await new Promise(() => {});
          })();
        },
      },
    },
  };
}

(async () => {
  const mod = await import(pathToFileURL(path.join(__dirname, '..', 'index.js')).href);
  const { askViaSession, resetQaSession, probeSessionApi, waitViaFollow } = mod;

  console.log('== 0. 导出存在 ==');
  ok(typeof probeSessionApi === 'function', '导出了 probeSessionApi');
  ok(typeof waitViaFollow === 'function', '导出了 waitViaFollow');

  console.log('== 1. probeSessionApi 能分清版本差异 ==');
  {
    const p1 = probeSessionApi({ create() {}, prompt() {}, follow() {} });
    ok(p1.hasPrompt && !p1.hasWait && p1.hasFollow, '★ 0.2.1-rc.5 形状：有 prompt/follow，无 wait');
    const p2 = probeSessionApi({ create() {}, prompt() {}, wait() {}, follow() {} });
    ok(p2.hasWait && p2.hasFollow, '0.2.2 形状：wait + follow 都在');
    const p3 = probeSessionApi({ create() {}, prompt() {} });
    ok(!p3.hasWait && !p3.hasFollow, '两者都无时能识别');
    ok(p3.missing.includes('wait') && p3.missing.includes('follow'), 'missing 列出缺失方法');
    const p4 = probeSessionApi(null);
    ok(p4.available.length === 0, 'sc 为 null 不抛错');
  }

  console.log('== 2. 有 wait 时仍然走 wait（不回归）==');
  {
    resetQaSession();
    let waited = 0;
    let followed = 0;
    const ctx = {
      sessionController: {
        create: async () => ({ sessionId: 's-wait' }),
        prompt: async () => {},
        wait: async () => { waited++; return { reason: 'done', output: { records: [asst(5, '来自wait')] } }; },
        follow: () => { followed++; return (async function* () {})(); },
      },
    };
    const r = await askViaSession(ctx, { ai: {} }, { prompt: 'q', timeoutMs: 1000 });
    ok(r.text === '来自wait', '★ 走 wait 拿到文本（实际 "' + r.text + '"）');
    ok(waited === 1 && followed === 0, '★ 没有误触 follow（wait=' + waited + ' follow=' + followed + '）');
  }

  console.log('== 3. 无 wait → follow：opening 快照里就有回复 ==');
  {
    resetQaSession();
    const { ctx, calls } = ctxWithFollow([
      { type: 'snapshot', header: {}, cursor: 9, records: [asst(7, '快照里的答案')] },
    ]);
    const r = await askViaSession(ctx, { ai: {} }, { prompt: 'q', timeoutMs: 2000 });
    ok(r.text === '快照里的答案', '★ opening 快照取到文本（实际 "' + r.text + '"）');
    ok(calls.follows.length === 1, 'follow 被调用一次');
    ok(calls.follows[0].address && calls.follows[0].address.kind === 'session', '★ address 形状正确');
    ok(calls.follows[0].address.sessionId === 'sess-f', 'address 带 sessionId');
    ok(calls.follows[0].assistantStream === false, '★ 不请求 cursorless 展示帧');
  }

  console.log('== 4. 无 wait → follow：回复在增量帧里 ==');
  {
    resetQaSession();
    const { ctx } = ctxWithFollow([
      { type: 'snapshot', header: {}, cursor: 1, records: [] },
      { type: 'event', event: { type: 'user/message', seq: 2, data: { message: { content: [{ type: 'text', text: 'q' }] } } } },
      { type: 'event', event: { type: 'assistant/message', seq: 3, data: { message: { content: [{ type: 'text', text: '增量答案' }] } } } },
    ], { frameDelayMs: 5 });
    const r = await askViaSession(ctx, { ai: {} }, { prompt: 'q', timeoutMs: 2000 });
    ok(r.text === '增量答案', '★ 增量帧取到文本（实际 "' + r.text + '"）');
  }

  console.log('== 5. 帧形状兼容：events 数组 / 裸事件帧 ==');
  {
    resetQaSession();
    const { ctx } = ctxWithFollow([
      { type: 'snapshot', records: [] },
      { events: [asst(4, '数组里的答案')] },
    ]);
    const r1 = await askViaSession(ctx, { ai: {} }, { prompt: 'q', timeoutMs: 2000 });
    ok(r1.text === '数组里的答案', '★ events 数组形状（实际 "' + r1.text + '"）');

    resetQaSession();
    const { ctx: ctx2 } = ctxWithFollow([
      { type: 'snapshot', records: [] },
      { type: 'assistant/message', seq: 6, data: { message: { content: [{ type: 'text', text: '裸帧答案' }] } } },
    ]);
    const r2 = await askViaSession(ctx2, { ai: {} }, { prompt: 'q', timeoutMs: 2000 });
    ok(r2.text === '裸帧答案', '★ 裸事件帧形状（实际 "' + r2.text + '"）');
  }

  console.log('== 6. afterSeq 过滤：不重读旧回复 ==');
  {
    resetQaSession();
    let n = 0;
    const ctx = {
      sessionController: {
        create: async () => ({ sessionId: 's-seq' }),
        prompt: async () => {},
        follow: () => (async function* () {
          n++;
          yield { type: 'snapshot', records: [asst(n === 1 ? 5 : 12, n === 1 ? '第一次' : '第二次')] };
          await new Promise(() => {});
        })(),
      },
    };
    const r1 = await askViaSession(ctx, { ai: {} }, { prompt: 'q1', timeoutMs: 1500 });
    ok(r1.text === '第一次', '第一次拿到文本（实际 "' + r1.text + '"）');
    const r2 = await askViaSession(ctx, { ai: {} }, { prompt: 'q2', timeoutMs: 1500 });
    ok(r2.text === '第二次', '★ 第二次不重读旧回复（实际 "' + r2.text + '"）');
  }

  console.log('== 7. 旧回复在 afterSeq 之前 → 视作无回复 → LLM_TIMEOUT ==');
  {
    resetQaSession();
    const { ctx } = ctxWithFollow([
      { type: 'snapshot', records: [asst(1, '很旧的回复')] },
    ]);
    /* afterSeq 由 _qaLastSeq 决定；这里第一次调用 afterSeq=0，seq=1 > 0 会命中。
       所以要显式验证 waitViaFollow 的过滤：直接单测它。 */
    const sc = ctx.sessionController;
    const r = await waitViaFollow(sc, { sessionId: 'x', afterSeq: 100, timeoutMs: 400 });
    ok(r.reason === 'timeout', '★ afterSeq 之后的回复不存在 → reason=timeout（实际 ' + r.reason + '）');
    ok(r.output.records.length === 0, '★ 旧回复被过滤掉（records=' + r.output.records.length + '）');
  }

  console.log('== 8. 无 assistant 回复 → LLM_TIMEOUT（不是裸 TypeError）==');
  {
    resetQaSession();
    const { ctx } = ctxWithFollow([
      { type: 'snapshot', records: [] },
      { type: 'event', event: { type: 'user/message', seq: 1, data: { message: { content: [{ type: 'text', text: 'q' }] } } } },
    ]);
    let code = '';
    try { await askViaSession(ctx, { ai: {} }, { prompt: 'q', timeoutMs: 300 }); } catch (e) { code = e.code; }
    ok(code === 'LLM_TIMEOUT', '★ 抛 LLM_TIMEOUT（实际 "' + code + '"）');
  }

  console.log('== 9. 有 assistant 事件但文本为空 → LLM_EMPTY ==');
  {
    resetQaSession();
    const { ctx } = ctxWithFollow([
      { type: 'snapshot', records: [rec('assistant/message', 3, [{ type: 'image' }])] },
    ]);
    let code = '';
    try { await askViaSession(ctx, { ai: {} }, { prompt: 'q', timeoutMs: 800 }); } catch (e) { code = e.code; }
    ok(code === 'LLM_EMPTY', '★ 抛 LLM_EMPTY（实际 "' + code + '"）');
  }

  console.log('== 10. wait 与 follow 都没有 → 可读错误 ==');
  {
    resetQaSession();
    const ctx = {
      sessionController: {
        create: async () => ({ sessionId: 's-none' }),
        prompt: async () => {},
      },
    };
    let code = '';
    let msg = '';
    try { await askViaSession(ctx, { ai: {} }, { prompt: 'q', timeoutMs: 300 }); } catch (e) { code = e.code; msg = String(e.message || ''); }
    ok(code === 'SESSION_API_UNSUPPORTED', '★ 抛 SESSION_API_UNSUPPORTED（实际 "' + code + '"）');
    ok(msg.includes('wait') && msg.includes('follow'), '★ 错误信息点名缺失方法');
    ok(msg.includes('实际可用方法'), '★ 错误信息列出实际可用方法');
    ok(!msg.includes('is not a function'), '★ 不再是裸 TypeError');
  }

  console.log('== 11. 连 prompt 都没有 → 可读错误 ==');
  {
    resetQaSession();
    const ctx = {
      sessionController: {
        create: async () => ({ sessionId: 's-noprompt' }),
        follow: () => (async function* () {})(),
      },
    };
    let code = '';
    try { await askViaSession(ctx, { ai: {} }, { prompt: 'q', timeoutMs: 300 }); } catch (e) { code = e.code; }
    ok(code === 'SESSION_API_UNSUPPORTED', '★ 无 prompt 抛 SESSION_API_UNSUPPORTED（实际 "' + code + '"）');
  }

  console.log('== 12. follow 初始化就抛错 → 可读错误 + 会话重置（不掩盖成超时）==');
  {
    resetQaSession();
    let creates = 0;
    const ctx = {
      sessionController: {
        create: async () => { creates++; return { sessionId: 's-throw-' + creates }; },
        prompt: async () => {},
        follow: () => { throw new Error('follow 初始化就炸'); },
      },
    };
    let code = '';
    let msg = '';
    try { await askViaSession(ctx, { ai: {} }, { prompt: 'q', timeoutMs: 300 }); } catch (e) { code = e.code; msg = String(e.message || ''); }
    /* ★ 正确期望：**不是** LLM_TIMEOUT —— 那是「模型没按时答」的意思，会把排查带偏。
       能力/运行时错误必须原样带出，并且要让会话被重置（下次重建）。 */
    ok(code === 'SESSION_FOLLOW_FAILED', '★ 抛 SESSION_FOLLOW_FAILED（实际 "' + code + '"）');
    ok(code !== 'LLM_TIMEOUT', '★ 不被掩盖成 LLM_TIMEOUT');
    ok(msg.includes('follow'), '★ 错误信息点名 follow');
    ok(msg.includes('follow 初始化就炸'), '★ 保留原始原因');
    /* 再调一次：会话应已重置 → 重新 create */
    try { await askViaSession(ctx, { ai: {} }, { prompt: 'q2', timeoutMs: 300 }); } catch { /* 仍会抛，忽略 */ }
    ok(creates === 2, '★ 出错后会话被重置，下一次重新 create（creates=' + creates + '）');
  }

  console.log('== 13. follow 返回的不是异步迭代器 → 可读错误 ==');
  {
    resetQaSession();
    const ctx = {
      sessionController: {
        create: async () => ({ sessionId: 's-notiter' }),
        prompt: async () => {},
        follow: () => ({ notAnIterator: true }),
      },
    };
    let code = '';
    try { await askViaSession(ctx, { ai: {} }, { prompt: 'q', timeoutMs: 300 }); } catch (e) { code = e.code; }
    ok(code === 'SESSION_API_UNSUPPORTED', '★ 抛 SESSION_API_UNSUPPORTED（实际 "' + code + '"）');
  }

  console.log('');
  if (fails.length) {
    console.log('== 失败 ' + fails.length + ' 项 ==');
    fails.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  console.log('== 全部通过 ==');
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
})().catch((e) => {
  console.error('FATAL ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
