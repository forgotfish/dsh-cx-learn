#!/usr/bin/env node
/* ============================================================================
 * d092-nonmedia-waiting.test.cjs — 「等待」不许被读成「没事」（D-092）
 * ============================================================================
 *
 * 【真问题】
 *   _tryFinishNonMediaTasks 原来返回裸 boolean：
 *     节流窗口内 → false   （其实是在等平台记账）
 *     次数用尽   → false   （才是真的做不动）
 *   调用方两者分不出来，一律当「这一拍没动作」→ 直接走 _noteSectionWait() →
 *   到点 stop('section_stuck_non_media')。于是「还在等」被当成「卡死」提前停机。
 *   同一个坑 D-089 在文档闸门上踩过一次（节流窗口 return null 被读成「没有文档要处理」
 *   → 照样切节，日志 15:31:06 说不切、15:31:12 照样切），这次把另一半补齐。
 *
 * 【这次的口径：三态】
 *   { acted:true }                 本轮真做了动作
 *   { acted:false, waiting:true }  在节流窗口内 —— 本拍不许判停机
 *   { acted:false, exhausted:true} 次数用尽 —— 才允许往下停机
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { LearnMachine } = require(path.join(__dirname, 'src', 'learn', 'machine.js'));
const { CONFIG, mergeConfig } = require(path.join(__dirname, 'src', 'core', 'config.js'));

const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

const SEC = { ok: true, done: false, pendingKinds: ['ppt'], pendingObjectIds: ['oid-ppt-1'], total: 1, finishedCount: 0 };

function makeMachine(adapterOverride) {
  const cfg = mergeConfig(CONFIG, {});
  const adapter = adapterOverride || {
    engine: 'fake',
    async getFrameDocuments() { return [{ frameId: 'f1', url: 'https://x/chaoxing.com/a' }]; },
    async evalInFrame() { return 3; },
  };
  const m = new LearnMachine(adapter, cfg);
  m._currentTitle = '10.2 只有课件的节';
  m._currentChapterIdValue = '8888';
  return m;
}

(async () => {
  console.log('\n== W1 第一次调用：真做了动作 ==');
  {
    const m = makeMachine();
    const r = await m._tryFinishNonMediaTasks({}, SEC);
    eq(r.acted, true, '★ 第一次 → acted=true');
    eq(r.waiting, false, '不是等待态');
    eq(r.exhausted, false, '不是用尽态');
    eq(r.tries, 1, '尝试次数 1');
    eq(r.max, 4, '上限 4');
  }

  console.log('\n== W2 紧接第二次：在节流窗口内 → waiting（不许判停机）==');
  {
    const m = makeMachine();
    await m._tryFinishNonMediaTasks({}, SEC);
    const r = await m._tryFinishNonMediaTasks({}, SEC);
    eq(r.acted, false, '节流窗口内没有动作');
    eq(r.waiting, true, '★ 但必须明确是「还在等」，不是「没事」');
    eq(r.exhausted, false, '★ 不许报「次数用尽」——修复前这里会一路走到停机');
    eq(r.tries, 1, '次数没白涨');
    /* 反例守卫：这个返回值绝不能同时是 exhausted，否则等于把等待算成失败 */
    ok(!(r.waiting && r.exhausted), '反例：waiting 与 exhausted 互斥');
  }

  console.log('\n== W3 次数用尽：才允许 exhausted ==');
  {
    const m = makeMachine();
    m._nonMediaKey = 'oid-ppt-1';
    m._nonMediaTries = 4;
    m._nonMediaAt = 0;
    const r = await m._tryFinishNonMediaTasks({}, SEC);
    eq(r.acted, false, '用尽后没有动作');
    eq(r.waiting, false, '不是等待态');
    eq(r.exhausted, true, '★ 次数用尽 → exhausted=true（这时才允许停机）');
    eq(r.tries, 4, '报告已用次数');
  }

  console.log('\n== W4 换节（pending 变化）→ 计数清零重来 ==');
  {
    const m = makeMachine();
    await m._tryFinishNonMediaTasks({}, SEC);
    await m._tryFinishNonMediaTasks({}, SEC);           /* 进节流 */
    const other = Object.assign({}, SEC, { pendingObjectIds: ['oid-ppt-2'] });
    const r = await m._tryFinishNonMediaTasks({}, other);
    eq(r.acted, true, '★ 换了一份欠账 → 立刻重新动手（不受上一份的节流拖累）');
    eq(r.tries, 1, '计数从头开始');
  }

  console.log('\n== W5 读取页面异常：算「还在试」，不算「没事」 ==');
  {
    const m = makeMachine({
      engine: 'fake',
      async getFrameDocuments() { throw new Error('CDP detached'); },
      async evalInFrame() { throw new Error('no ctx'); },
    });
    const r = await m._tryFinishNonMediaTasks({}, SEC);
    eq(r.acted, false, '异常时没有动作');
    eq(r.waiting, true, '★ 异常归到「还在试」，不许把偶发异常判成停机');
    eq(r.exhausted, false, '不许判用尽');
  }

  console.log('\n== W6 调用点接线：NON_MEDIA_WAITING 必须存在且挡在停机之前 ==');
  {
    const src = fs.readFileSync(path.join(__dirname, 'src', 'learn', 'machine.js'), 'utf8');
    /* ★ D-111：返回形态从「手写 { outcome: 'X' }」改成「this._ret('X')」。
     断言语义不变：这个 outcome 必须存在（两种形态都算数）。 */
  ok(/outcome:\s*'NON_MEDIA_WAITING'/.test(src) || /_ret\(\s*'NON_MEDIA_WAITING'/.test(src),
    '★ 有 NON_MEDIA_WAITING 这个 outcome');
    ok(/if \(nonMedia\.waiting\)/.test(src), '★ 调用点检查 waiting');
    ok(/if \(nonMedia\.acted\)/.test(src), '调用点检查 acted');
    const iWaiting = src.indexOf("if (nonMedia.waiting)");
    const iNote = src.indexOf('if (this._noteSectionWait()) {');
    ok(iWaiting > 0 && iNote > 0, '两处代码都存在');
    ok(iWaiting < iNote, '★ 等待分支在「判停机」之前（顺序反了等于没修）');
    ok(!/const acted = await this\._tryFinishNonMediaTasks/.test(src), '不再按裸 boolean 消费返回值');
  }

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('测试自身异常:', e && e.message); process.exit(1); });
