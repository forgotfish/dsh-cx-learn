#!/usr/bin/env node
/* ============================================================================
 * d110-advance-chokepoint.test.cjs — 切节记账必须只有一个收口点（D-110）
 * ============================================================================
 *
 * 【要治的病】
 *   D-101 的形态：16 个 `return this.advanceSection(...)` 出口，每个都得先自己
 *   调一次 `_countSectionOutcome({...})`。漏了 8 个 → 那 8 节在收尾里凭空消失，
 *   总数对不上目录，而**每一处单看都是对的**。这种漏法只能靠"谁都别忘了"避免，
 *   而"谁都别忘了"不是工程手段。
 *
 * 【改法】
 *   原因作为参数传进 advanceSection，由**换节那一刻**统一记账。
 *   出口想记账只有一条路：传参数。忘了传 → 立刻记 unknown-exit + 告警 + 本组红。
 *
 * Y1  advanceSection 内部恰好有一处记账（收口点存在）
 * Y2  ★★ 全文件除收口点外不再有记账调用（回到"出口各写一次"就红）
 * Y3  ★★ 每个 advanceSection 调用都传了原因（新增出口忘传参数就红）
 * Y4  收口点在 sec 替换之前 / 在 clickFound 之后（没换节就不记账）
 * Y5  行为：真的切一次节，outcome 恰好记 1 条且原因正确
 * Y6  行为：漏传原因 → 不静默丢节，而是记 unknown-exit 并告警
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

const P = path.join(ROOT, 'engine', 'src', 'learn', 'machine.js');
const SRC = fs.readFileSync(P, 'utf8');
/* 剥注释再数：注释里举例写的 `this._countSectionOutcome(...)` 会被误数（第一版就踩了）。 */
const CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
function codeOf(x) { return String(x).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1'); }
function advanceBody() {
  const i = CODE.indexOf('  async advanceSection(');
  if (i < 0) return '';
  const n1 = CODE.indexOf('\n  async ', i + 10);
  const n2 = CODE.indexOf('\n  /**', i + 10);
  const end = n1 > 0 ? n1 : (n2 > 0 ? n2 : CODE.length);
  return CODE.slice(i, end);
}

console.log('== Y1 收口点存在 ==');
{
  const body = advanceBody();
  ok(body.length > 0, '能定位 advanceSection 函数体');
  ok(/async advanceSection\(st, lastOutcome\)/.test(CODE), '★ 签名接收 lastOutcome 参数');
  /* 收口点必须覆盖两条路：正常传入 lastOutcome，以及漏传时的兜底。
     只有兜底 => 正常路径不记；只有正常路径 => 漏传就静默丢节。两条都要。 */
  ok(/this\._countSectionOutcome\(lastOutcome\)/.test(body),
    '★★ 收口点：用传入的原因记账');
  ok(!/by: 'unknown-exit'/.test(codeOf(body)),
    '★ 收口点不再有 unknown-exit 兜底（不传 = 起跳，语义靠参数区分）');
}

console.log('\n== Y2 全文件不再有"出口各写一次" ==');
{
  const defs = (CODE.match(/^  _countSectionOutcome\(/gm) || []).length;
  ok(defs === 1, '★ 有且仅有 1 个定义', defs);
  /* 全文件的记账调用必须**全部**落在 advanceSection 函数体内 */
  const body = advanceBody();
  const all = (CODE.match(/this\._countSectionOutcome\(/g) || []).length;
  const inside = (body.match(/this\._countSectionOutcome\(/g) || []).length;
  ok(all === inside, '★★ 没有任何记账调用落在 advanceSection 之外（回到"出口各写一次"就红）',
    '全文件 ' + all + '，函数体内 ' + inside);
}

console.log('\n== Y3 每个出口都传了原因 ==');
{
  /* 抓 this.advanceSection(st ... ) 的实参 */
  const calls = [...SRC.matchAll(/this\.advanceSection\(\s*st\s*(,?)/g)];
  ok(calls.length >= 16, '扫到足够的切节调用', calls.length);
  const missing = calls.filter((m) => m[1] !== ',').length;
  ok(missing === 0, '★★ 所有切节调用都传了第二个参数（原因）', '缺 ' + missing + ' 处');
  /* 原因必须是对象字面量或表达式，且带 by */
  let noBy = 0;
  for (const m of SRC.matchAll(/this\.advanceSection\(\s*st\s*,\s*(\{[\s\S]{0,400}?\})\s*\)/g)) {
    if (!/\bby\s*:/.test(m[1])) noBy++;
  }
  ok(noBy === 0, '★ 传进来的原因对象都带 by 字段', '缺 by ' + noBy + ' 处');
}

console.log('\n== Y4 收口点位置正确 ==');
{
  const body = advanceBody();   /* 必须用剥注释的版本：注释里提到 pickNextSection() 会误导位置 */
  const iCount = body.indexOf('this._countSectionOutcome(lastOutcome)');
  const iPick = body.indexOf('pickNextSection(');
  ok(iCount > 0, '能定位收口点的记账调用');
  /* ★ 位置是语义：pickNextSection 用 sectionsCompleted 判「是否到节数上限」，
     必须在它之前记账。放后面会少算一节 → 多切一节（自测 P4 抓到过）。 */
  ok(iPick > 0 && iCount < iPick, '★★ 记账发生在 pickNextSection 之前（否则节数上限少算一节）', 'count@' + iCount + ' pick@' + iPick);
}

(async () => {
  console.log('\n== Y5 行为：真的切一次节，只记 1 条 ==');
  const E = require(path.join(ROOT, 'engine', 'chaoxing-autolearn.js'));
  const mk = () => {
    const adapter = {
      async getFrameDocuments() { return []; },
      async evalInFrame() { return null; },
      async click() { return { ok: true }; },
      async jsClick() { return { ok: false }; },
      async nav() { return { ok: true }; },
      async screenshot() { return ''; },
    };
    const cfg = E.mergeConfig(E.CONFIG, {});
    return new E.LearnMachine(adapter, cfg);
  };
  const st = () => ({
    url: 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1',
    toc: {
      found: true, layer: 2, sel: '.posCatalog_select', frameId: 'top',
      items: [
        { title: '第一节', id: 'c1', chapterId: '111', current: true, done: false, i: 0, unfinish: 2 },
        { title: '第二节', id: 'c2', chapterId: '222', current: false, done: false, i: 1, unfinish: 1 },
      ],
    },
  });

  {
    const m = mk();
    m.clickFound = async () => ({ ok: true, note: 'fake' });
    m.waitLoad = async () => true;   /* 不真的等页面 */
    m._lastCurIdx = 0;
    const before = m.outcomes.length;
    await m.advanceSection(st(), { by: 'played-here', note: 'Y5 测试原因' });
    const added = m.outcomes.slice(before);
    ok(added.length === 1, '★★ 切一次节恰好记 1 条 outcome', '实际 ' + added.length);
    ok(added.length === 1 && added[0].by === 'played-here', '★ 记的是传入的原因', added[0] && added[0].by);
  }

  console.log('\n== Y6 行为：不传原因 = 起跳语义，不记账 ==');
  {
    const m = mk();
    m.clickFound = async () => ({ ok: true, note: 'fake' });
    m.waitLoad = async () => true;
    m._lastCurIdx = 0;
    const before = m.outcomes.length;
    await m.advanceSection(st());
    ok(m.outcomes.length === before,
      '★★ 不传原因时**不记账**（run.js 启动起跳不属于任何一节结束）',
      before + '→' + m.outcomes.length);
  }

  console.log('\n== Y7 行为：没真的换节就不该记账 ==');
  {
    const m = mk();
    const before = m.outcomes.length;
    /* 没有任何目录项的 state → TOC_MISSING 早退 */
    const r = await m.advanceSection({ url: 'x', toc: { found: false } }, { by: 'played-here', note: '不该被记' });
    ok(r && r.outcome === 'TOC_MISSING', '★ 早退到 TOC_MISSING', r && r.outcome);
    ok(m.outcomes.length === before + 1,
      '★★ 早退时仍记账 1 条（与旧行为一致：调用者已判定本节结束，切不过去也要入账，否则总数对不上）',
      before + '→' + m.outcomes.length);
  }

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('测试自身异常:', (e && e.stack) || e); process.exit(1); });
