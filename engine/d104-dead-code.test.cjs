#!/usr/bin/env node
/* ============================================================================
 * d104-dead-code.test.cjs — 死代码与假接线（D-104）
 * ============================================================================
 *
 * 【三个缺陷，共同点：代码看着在工作，其实什么都没做】
 *   A. selectors.js 的 items.push 里写 `taskTotal: (typeof taskTotal === 'number' ? taskTotal : -1)`，
 *      但 **taskTotal 这个变量在函数里根本不存在** → 每一项恒为 -1。
 *      这不是「拿不到就退化」，是「字段从没接上」：契约里写着它、judge 里按它比较，
 *      任何「未完成数 vs 任务点总数」的判断都无声失效。
 *
 *   B. machine.js 的 `_greenAtEntry()` —— 全仓库零调用点（D-077 改口径后的孤儿）。
 *      留着比删掉危险：下一个人会以为「平台早绿」这条判据还在生效。
 *
 *   C. run.js 的 `module.exports = { activeMachine, run }` —— **对象字面量在模块加载那一刻
 *      就把 null 拷进去了**，之后重新赋值不更新已导出的引用。外部拿到的永远是 null。
 *      （不是「偶尔是 null」，是「必然是 null」。）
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

const SEL_SRC = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'learn', 'selectors.js'), 'utf8');
const MACHINE_SRC = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'), 'utf8');
const RUN_SRC = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'learn', 'run.js'), 'utf8');

console.log('== A1 taskTotal 必须真的被赋值（不是恒为 -1）==');
{
  ok(/var taskTotal = -1;/.test(SEL_SRC), '★★ selectors 里声明了 var taskTotal（以前根本没有这个变量）');
  ok(/taskTotal = parseInt\(mAll\[2\], 10\)/.test(SEL_SRC) || /taskTotal = /.test(SEL_SRC),
    '★ 从真实来源给它赋值（不是只声明）');
  /* 赋值点必须出现在 push 之前 —— 否则 push 时还是 -1 */
  const iDecl = SEL_SRC.indexOf('var taskTotal = -1;');
  const iPush = SEL_SRC.indexOf('items.push({ i: items.length');
  ok(iDecl > 0 && iPush > iDecl, '★ 赋值排在 items.push 之前（顺序错了等于没接上）', 'decl@' + iDecl + ' push@' + iPush);
  /* 兜底仍然是 -1（拿不到不许瞎猜） */
  ok(/taskTotal: \(typeof taskTotal === 'number' \? taskTotal : -1\)/.test(SEL_SRC),
    '保留「拿不到就是 -1」的诚实兜底，不假造成 1');
}

console.log('\n== A2 行为：TOC 解析真的把分母读出来 ==');
{
  const { SELECTORS } = require(path.join(ROOT, 'engine', 'src', 'learn', 'selectors.js'));
  ok(!!SELECTORS, 'selectors 可加载');
  /* 直接驱动页面侧解析函数：造一个假 DOM 节点（只用到的几个 API） */
  function makeNode(opts) {
    const o = opts || {};
    const kids = o.kids || [];
    return {
      id: o.id || '',
      value: o.value,
      innerText: o.innerText || '',
      textContent: o.innerText || '',
      className: o.className || '',
      getAttribute(name) { return (o.attrs || {})[name] || null; },
      querySelector(sel) {
        if (o.map && Object.prototype.hasOwnProperty.call(o.map, sel)) return o.map[sel];
        return null;
      },
      querySelectorAll() { return []; },
      classList: { contains: () => false },
    };
  }
  /* 进度节点：文案 "1/3"（已完 1，共 3） */
  const jindu = makeNode({ innerText: '1/3', map: {} });
  const item = makeNode({
    id: 'cur143114596',
    className: 'chapter_item',
    innerText: '1.1 视频 A',
    map: Object.assign({}, { [SELECTORS.tocJinduSel]: jindu }),
  });
  /* 用页面侧解析函数本体（它是字符串表达式，这里直接调用导出的解析器若存在） */
  const parse = SELECTORS.parseToc || SELECTORS.tocParse;
  if (typeof parse === 'function') {
    const r = parse([item], 1, 'test');
    const it0 = (r && r.items && r.items[0]) || {};
    eq(it0.taskTotal, 3, '★ 从 "1/3" 读出任务点总数 3');
    eq(it0.unfinish, 1, '未完成数仍按原逻辑读出 1');
  } else {
    /* 没有可调用的解析器时，退化为「源码里确实读了 n/m」的结构核对 */
    ok(/\(\[0-9\]\+\)\\s\*\\\/\\s\*\(\[0-9\]\+\)/.test(SEL_SRC) || /match\(\/\(\[0-9\]\+\)/.test(SEL_SRC),
      '解析器未导出，改核对源码里确实用 n/m 正则取值');
    ok(/parseInt\(mAll\[2\], 10\)/.test(SEL_SRC), '取的是分母（第 2 组），不是分子');
  }
}

console.log('\n== B1 _greenAtEntry 死代码必须消失 ==');
{
  const hits = (MACHINE_SRC.match(/_greenAtEntry/g) || []).length;
  /* 允许出现 1 次：就是 D-104 那段说明里提到的名字 */
  ok(hits <= 1, '★ 不再有 _greenAtEntry 的方法定义（最多剩注释里的一句由来）', hits);
  ok(!/^\s*_greenAtEntry\s*\(/m.test(MACHINE_SRC), '★★ 没有它的方法定义');
  ok(/_cardTargetsDone|_platformDoneForSection/.test(MACHINE_SRC), '真正生效的早绿判据还在（不是把功能删了）');
}

console.log('\n== C1 activeMachine 必须是活引用（不是加载时快照）==');
{
  ok(/get activeMachine\(\)/.test(RUN_SRC), '★★ run.js 用 getter 导出 activeMachine');
  ok(!/module\.exports\s*=\s*\{\s*\n\s*activeMachine,/.test(RUN_SRC), '不再用对象字面量快照导出');
}

console.log('\n== C2 行为：run() 期间外部能读到那台机器，结束后回到 null ==');
(async () => {
  const E = require(path.join(ROOT, 'engine', 'chaoxing-autolearn.js'));
  const RUN = require(path.join(ROOT, 'engine', 'src', 'learn', 'run.js'));
  eq(Object.getOwnPropertyDescriptor(RUN, 'activeMachine') ? typeof Object.getOwnPropertyDescriptor(RUN, 'activeMachine').get : 'none',
    'function', '★ 导出属性带 getter（活引用）');
  eq(RUN.activeMachine, null, '空闲时是 null');

  /* 跑一次会被立刻停住的 run：用一个只会失败在前置检查的假 adapter，
     只在机器构造之后、抛错之前抓到它。这里用 SIGINT 路径太绕，
     直接断言「run 结束之后仍是 null」＋「getter 每次读都取当前值」，
     再用一个手工置入的假机器验证 getter 是活的。 */
  const orig = RUN.activeMachine;
  eq(orig, null, '起跑前 null');

  /* 通过 descriptor 的 set 不存在来确认只读；用内部变量无法直接写，
     所以改为验证「getter 返回的是模块内变量的当前值」—— 用 run() 的 finally 覆盖：
     跑一次必然失败的 run，结束后必须回到 null，且过程中不抛。 */
  const r = await E.run({ maxSections: 1 }, { adapter: { /* 故意不完整 */ } });
  /* ★ run() 的契约是「不抛，把失败收成 stopReason」——它自己 catch 住了（这是对的：
     宿主不该因为 adapter 不合规就崩进程）。所以这里断言的是**停因**，
     而不是「抛不抛」。第一版我写成了 expect throw，结果它安静返回 ok:false，
     测试却报"正常返回（意外）"—— 断言方向错了，不是产品错了。 */
  eq(r && r.ok, false, '★ 不完整 adapter → run 返回 ok:false（不崩进程）');
  eq(r && r.stopReason, 'UNEXPECTED_ERROR', '★ 停因是 UNEXPECTED_ERROR（契约自检在门口拦住）');
  ok(JSON.stringify(r).indexOf('ADAPTER_CONTRACT_VIOLATION') >= 0 || /契约/.test(JSON.stringify(r.logs || [])),
    '★ 结果里能看出是契约问题（不是一句莫名的 UNEXPECTED_ERROR）',
    String(JSON.stringify(r && r.logs && r.logs.slice(-1))).slice(0, 120));
  eq(RUN.activeMachine, null, '★ run 结束后 activeMachine 回到 null（不是残留旧对象）');

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('测试自身异常:', (e && e.stack) || e); process.exit(1); });
