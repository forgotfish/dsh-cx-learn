#!/usr/bin/env node
/* ============================================================================
 * topup.test.cjs —— D-132：补时长 / 补次数 两个独立模式
 * ============================================================================
 *
 * 【能测到什么程度】
 *   · 纯函数（pickSections / pickVideo）全测；
 *   · 目标校验在**创建 machine 之前**就抛，所以传 null adapter 也能测；
 *   · 导出形状。
 *
 * 【测不到、必须真机验证的】
 *   两个模式的**循环本身**（真实播放 / 真实访问）需要完整 adapter 才能跑，
 *   这里不搭那套 mock —— 宁可少测，也不做一个「绿灯但没验证过行为」的测试。
 *   已知未验证点见 topup.js 顶部注释与 docs/DECISIONS.md。
 *
 * 运行：node engine/topup.test.cjs
 * ==========================================================================*/
'use strict';

const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

/* 隔离状态目录，别碰生产 learn.json */
process.env.CX_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-topup-'));

const T = require('./src/learn/topup.js');
const M = require('./src/learn/machine.js');

const fails = [];
function ok(cond, name, extra) {
  if (cond) console.log('  ✓ ' + name);
  else { console.log('  ✗ ' + name + (extra === undefined ? '' : '  ← ' + extra)); fails.push(name); }
}
async function throwsCode(fn, code, name) {
  try { await fn(); ok(false, name, '没抛'); }
  catch (e) { ok(e && e.code === code, name, '实际 code=' + (e && e.code)); }
}

(async () => {
  console.log('== 1. 导出形状 ==');
  {
    ok(typeof T.addDuration === 'function', 'addDuration 是函数');
    ok(typeof T.addCount === 'function', 'addCount 是函数');
    ok(typeof T.pickSections === 'function', 'pickSections 是函数');
    ok(typeof T.pickVideo === 'function', 'pickVideo 是函数');
    ok(typeof T.TopupFatal === 'function', 'TopupFatal 是函数');
    ok(typeof T.dwellPure === 'function', '★ dwellPure 是函数（纯停留对照实验）');
    ok(typeof M.createSectionState === 'function',
      '★ machine 导出 createSectionState（topup 换节要用）');
  }

  console.log('== 2. pickSections：只留可点的小节 ==');
  {
    const items = [
      { i: 0, title: '第一章', chapterHeader: true, chapterId: '' },
      { i: 1, title: '1.1 绪论', chapterId: 'K1' },
      { i: 2, title: '1.2 基础', chapterId: 'K2' },
      { i: 3, title: '无 id 的行', chapterId: '' },
      { i: 4, title: '章头但带 id', chapterHeader: true, chapterId: 'K9' },
      null,
    ];
    const picked = T.pickSections(items);
    ok(picked.length === 2, '★ 6 行里选出 2 节（实际 ' + picked.length + '）');
    ok(picked.map((x) => x.title).join(',') === '1.1 绪论,1.2 基础', '★ 只留有 chapterId 的非章头（实际 ' + picked.map((x) => x.title).join(',') + '）');
    ok(T.pickSections([]).length === 0, '空数组 → 空');
    ok(T.pickSections(null).length === 0, 'null → 空（不崩）');
  }

  console.log('== 3. pickVideo：st.video 优先，st.videos 兜底 ==');
  {
    ok(T.pickVideo({ video: { found: true, frameId: 'f1' } }).frameId === 'f1', 'st.video 优先');
    ok(T.pickVideo({ video: { found: false }, videos: [{ found: true, frameId: 'f2' }] }).frameId === 'f2',
      '★ st.video 没 found 时落到 st.videos');
    ok(T.pickVideo({ video: null, videos: [{ found: false }, { found: true, frameId: 'f3' }] }).frameId === 'f3',
      'videos 里跳过 found:false');
    ok(T.pickVideo({}) === null, '什么都没有 → null');
    ok(T.pickVideo(null) === null, 'null → null（不崩）');
  }

  console.log('== 4. 目标校验（在创建 machine 之前抛，不碰浏览器）==');
  {
    for (const bad of [0, -1, NaN, 'abc', null, undefined]) {
      await throwsCode(() => T.addDuration(null, null, { targetMinutes: bad }), 'BAD_TARGET',
        'addDuration 拒绝 ' + JSON.stringify(bad));
    }
    for (const bad of [0, -1, NaN, 'abc', null, undefined]) {
      await throwsCode(() => T.addCount(null, null, { targetCount: bad }), 'BAD_TARGET',
        'addCount 拒绝 ' + JSON.stringify(bad));
    }
    for (const bad of [0, -1, NaN, 'abc', null, undefined]) {
      await throwsCode(() => T.dwellPure(null, null, { targetMinutes: bad }), 'BAD_TARGET',
        'dwellPure 拒绝 ' + JSON.stringify(bad));
    }
    /* 合法目标不该在校验阶段抛 —— 它会往下走去建 machine（这里 adapter 是 null，
       所以后面必然以别的错误失败；我们只断言「不是 BAD_TARGET」）。 */
    try {
      await T.addCount(null, null, { targetCount: 5 });
      ok(false, '合法目标不该在预检前抛（实际没抛，意外）');
    } catch (e) {
      ok(e && e.code !== 'BAD_TARGET', '★ 合法目标过了目标校验（实际 code=' + (e && e.code) + '）');
    }
  }

  console.log('== 5. TopupFatal 形状 ==');
  {
    const e = new T.TopupFatal('X_CODE', '消息', { a: 1 });
    ok(e instanceof Error, '是 Error');
    ok(e.name === 'TopupFatal', 'name=TopupFatal');
    ok(e.code === 'X_CODE', 'code 保留');
    ok(e.message === '消息', 'message 保留');
    ok(e.meta && e.meta.a === 1, 'meta 保留');
  }

  console.log('');
  if (fails.length) {
    console.log('== 失败 ' + fails.length + ' 项 ==');
    fails.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  console.log('== 全部通过 ==');
})().catch((e) => {
  console.error('FATAL ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
