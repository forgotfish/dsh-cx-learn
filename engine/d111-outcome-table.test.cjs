#!/usr/bin/env node
/* ============================================================================
 * d111-outcome-table.test.cjs — outcome 的效果必须只有一份定义（D-111）
 * ============================================================================
 *
 * 【要治的病】
 *   D-099 的形态：每个 return 各自手写 `progress: true/false`，
 *   同一个 outcome 在 74 处各写一个布尔、`waiting` 再单独写 4 处。
 *   没有任何一处"写错了"—— 只是**不一致**，而不一致没有任何门禁能发现。
 *
 * 【改法】
 *   OUTCOME_EFFECT 表 = 唯一真源；所有返回走 `this._ret(outcome, extra)`；
 *   未登记的 outcome 直接抛错（不是默默 progress=false）。
 *
 * Z1  表存在且被真实使用（_ret 里查表，不是摆设）
 * Z2  ★★ 代码里每个 outcome 都必须在表里登记（不许绕过表直接返回）
 * Z3  ★★ 表里没有"幽灵条目"（登记了却没有任何返回点用到）
 * Z4  ★★ 没有手写的 progress+outcome 组合（唯一例外：动态 loaded）
 * Z5  行为：_ret 产出与表一致；未登记 outcome 抛错
 * Z6  行为：waiting 语义来自表，不在返回点手写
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

const SRC = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'), 'utf8');
const CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

/* 解析表 */
const tableSrc = (CODE.match(/const OUTCOME_EFFECT = \{([\s\S]*?)\n\};/) || [])[1] || '';
const TABLE = new Map();
for (const m of tableSrc.matchAll(/^\s{2}([A-Z_0-9]+):\s*\{([^}]*)\}/gm)) {
  const body = m[2];
  TABLE.set(m[1], {
    progress: /progress:\s*true/.test(body),
    waiting: /waiting:\s*true/.test(body),
  });
}

console.log('== Z1 表存在且被真实使用 ==');
ok(TABLE.size >= 55, '★ 表里有足够条目', TABLE.size);
ok(/const OUTCOME_EFFECT = \{/.test(CODE), '★ OUTCOME_EFFECT 定义存在');
ok(/const eff = OUTCOME_EFFECT\[outcome\];/.test(CODE), '★★ _ret 真的查表（不是摆设）');

console.log('\n== Z2 每个 outcome 都必须登记 ==');
{
  /* 所有 this._ret('NAME' ...) 和 advanceSection 的动态那处 */
  const used = new Set();
  for (const m of CODE.matchAll(/this\._ret\(\s*'([A-Z_0-9]+)'/g)) used.add(m[1]);
  /* 动态返回那处：loaded ? 'SECTION_ADVANCED' : 'WAIT_LOAD_TIMEOUT' */
  for (const m of CODE.matchAll(/outcome:\s*(?:[a-z]+\s*\?\s*)*'([A-Z_0-9]+)'\s*:\s*'([A-Z_0-9]+)'/g)) {
    used.add(m[1]); used.add(m[2]);
  }
  ok(used.size > 55, '扫到足够多的 outcome 使用点', used.size);
  const missing = [...used].filter((o) => !TABLE.has(o));
  ok(missing.length === 0, '★★ 每个用到的 outcome 都在表里登记了', missing.join(','));

  const ghost = [...TABLE.keys()].filter((o) => !used.has(o));
  ok(ghost.length === 0, '★★ 表里没有幽灵条目（登记了却没用到）', ghost.join(','));
}

console.log('\n== Z3 不许手写 progress + outcome 组合 ==');
{
  /* 唯一允许的例外：advanceSection 末尾那处，progress 由 waitLoad() 的真实结果决定，
     不能预先写死在表里（写死就等于"不管加载成没成功都算有进展"）。 */
  const handwritten = [...CODE.matchAll(/\{\s*progress:\s*[^,}]+\s*,\s*(?:waiting:\s*true\s*,\s*)?outcome:/g)];
  ok(handwritten.length <= 1, '★★ 手写的 progress+outcome 组合 ≤1（只允许动态那一处）', '实际 ' + handwritten.length);
  if (handwritten.length === 1) {
    const at = handwritten[0].index;
    const around = CODE.slice(Math.max(0, at - 80), at + 120);
    ok(/progress:\s*loaded/.test(around),
      '★ 唯一例外确实是「progress 取决于加载结果」那处',
      around.replace(/\s+/g, ' ').slice(0, 80));
  }
  /* _ret 调用点必须多得多 —— 证明转换真的发生 */
  const nRet = (CODE.match(/this\._ret\(/g) || []).length;
  ok(nRet >= 70, '★★ 绝大多数返回点已改走 _ret（不再是手写对象）', '实际 ' + nRet);
}

console.log('\n== Z4 表内部一致性 ==');
{
  /* 同一 outcome 不许出现两次登记 */
  const keys = [...tableSrc.matchAll(/^\s{2}([A-Z_0-9]+):/gm)].map((m) => m[1]);
  const dup = keys.filter((k, i) => keys.indexOf(k) !== i);
  ok(dup.length === 0, '★★ 表里没有重复登记', dup.join(','));
  /* 每条都必须有 progress（不能漏） */
  const noProg = [...tableSrc.matchAll(/^\s{2}([A-Z_0-9]+):\s*\{([^}]*)\}/gm)]
    .filter((m) => !/progress:/.test(m[2])).map((m) => m[1]);
  ok(noProg.length === 0, '★★ 每条都声明了 progress', noProg.join(','));
}

(async () => {
  console.log('\n== Z5 行为：_ret 与未登记抛错 ==');
  const E = require(path.join(ROOT, 'engine', 'chaoxing-autolearn.js'));
  const cfg = E.mergeConfig(E.CONFIG, {});
  const m = new E.LearnMachine({ async evalInFrame() { return null; }, async click() { return { ok: true }; } }, cfg);

  for (const [name, eff] of TABLE) {
    const r = m._ret(name);
    if (r.progress !== eff.progress) { ok(false, '★ ' + name + ' 的 progress 与表一致', '表=' + eff.progress + ' 实际=' + r.progress); break; }
    if (!!r.waiting !== eff.waiting) { ok(false, '★ ' + name + ' 的 waiting 与表一致'); break; }
  }
  ok(true, '★★ 所有 ' + TABLE.size + ' 条 outcome 的 progress/waiting 与表逐条一致');
  ok(m._ret('PLAYING').progress === true && m._ret('ALL_DONE').progress === false,
    '★ 抽查：PLAYING=true，ALL_DONE=false');
  let threw = false;
  try { m._ret('NOT_REGISTERED_XYZ'); } catch (e) { threw = /未登记/.test(String(e.message)); }
  ok(threw, '★★ 未登记的 outcome 直接抛错（堵死"顺手写个布尔"）');

  console.log('\n== Z6 行为：waiting 来自表，不在调用点手写 ==');
  {
    const w = m._ret('LIVE_WAITING');
    ok(w.waiting === true, '★ LIVE_WAITING 自带 waiting:true（表决定）');
    ok(w.progress === false, '★ 并且 progress=false（等 ≠ 有进展）');
    const notW = m._ret('PLAYING');
    ok(notW.waiting === undefined, '★ 非等待类不携带 waiting 字段');
    /* extra 覆盖表默认，但不许把 waiting 弄丢 */
    const withExtra = m._ret('LIVE_WAITING', { percent: 42 });
    ok(withExtra.waiting === true && withExtra.percent === 42, '★ extra 不影响表给的 waiting');
  }

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('测试自身异常:', (e && e.stack) || e); process.exit(1); });
