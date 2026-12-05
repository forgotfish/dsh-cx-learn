#!/usr/bin/env node
/* ============================================================================
 * d096-scope-and-config.test.cjs — 归属过滤一律 fail-closed + 配置项必须声明（D-096）
 * ============================================================================
 *
 * 【两件事，同一类病：出问题时不吭声】
 *
 * 1. `_currentTasks()` 原来是 `return matched.length ? matched : all`
 *    匹配不到就把**全部**任务点交回去。切节瞬间旧 frame 还在、探针读到上一节残留时，
 *    「本节已完成」的判定会拿上一节的证据说话。而同一个仓库里
 *    judge.scopeTasksToSection() 是 fail-closed（判 stale、拒绝下结论）——
 *    同一条数据两套口径，必然对不上。
 *
 * 2. `docTaskMaxTries` / `docTaskRetryGapMs` 只活在 machine.js 的 `|| 默认值` 里，
 *    CONFIG 里根本没有这两个键：界面改不到、填错不报、validateConfig 也查不出来。
 *    「配置里不存在但代码里在用」= 静默 fallback，最难查的那种。
 * ==========================================================================*/
'use strict';

const path = require('node:path');
const { LearnMachine } = require(path.join(__dirname, 'src', 'learn', 'machine.js'));
const { CONFIG, mergeConfig, validateConfig } = require(path.join(__dirname, 'src', 'core', 'config.js'));

const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

const CID = '1204559784';
const OTHER = '999999';
const cards = (id) => 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?knowledgeid=' + id;

function makeMachine() {
  const cfg = mergeConfig(CONFIG, {});
  const adapter = { engine: 'fake', async getFrameDocuments() { return []; }, async evalInFrame() { return null; } };
  const m = new LearnMachine(adapter, cfg);
  m._lastCurIdx = 0;
  return m;
}
const st = { toc: { items: [{ chapterId: CID, current: true }] }, frames: [] };

(async () => {
  console.log('\n== C1 归属匹配：本节的任务点 → 只给本节的 ==');
  {
    const m = makeMachine();
    m._lastInventory = { tasks: [
      { kind: 'video', objectid: 'v1', frameUrl: cards(CID) },
      { kind: 'ppt', objectid: 'p1', frameUrl: cards(CID) },
      { kind: 'video', objectid: 'x1', frameUrl: cards(OTHER) },
    ] };
    const r = m._currentTasks(st);
    eq(r.length, 2, '★ 只返回本节的 2 个');
    ok(r.every((t) => t.frameUrl.indexOf(CID) >= 0), '没有别的节的混进来');
  }

  console.log('\n== C2 全部来自别的节 → 返回空（fail-closed），绝不 fail-open ==');
  {
    const m = makeMachine();
    m._lastInventory = { tasks: [
      { kind: 'video', objectid: 'x1', frameUrl: cards(OTHER) },
      { kind: 'ppt', objectid: 'x2', frameUrl: cards('123') },
    ] };
    const r = m._currentTasks(st);
    eq(r.length, 0, '★ 匹配不到就返回空（修复前会把这两个别的节的任务点全交回去）');
    /* 后果校验：没有任何本节任务点 → 上层不能判「本节完成」 */
    const done = m._sectionTaskDone(st);
    eq(done.ok, false, '★ 拿不到本节任务点 → ok=false（不猜）');
  }

  console.log('\n== C3 整体没有 knowledgeid → 沿用旧行为（无法判断归属 ≠ 属于别的节）==');
  {
    const m = makeMachine();
    m._lastInventory = { tasks: [
      { kind: 'video', objectid: 'v1', frameUrl: '' },
      { kind: 'ppt', objectid: 'p1', frameUrl: 'https://x/y' },
    ] };
    const r = m._currentTasks(st);
    eq(r.length, 2, '全部给（老数据兼容，并在日志里记 warning）');
  }

  console.log('\n== C4 混合：本节有、别的节也有 → 只给本节的（默认情况）==');
  {
    const m = makeMachine();
    m._lastInventory = { tasks: [
      { kind: 'video', objectid: 'v1', frameUrl: cards(CID) },
      { kind: 'video', objectid: 'x1', frameUrl: cards(OTHER) },
      { kind: 'video', objectid: 'x9', frameUrl: cards(OTHER) },
    ] };
    eq(m._currentTasks(st).length, 1, '★ 只 1 个属于本节');
  }

  console.log('\n== C5 没有当前节（目录读不到）→ 不筛，但这是「没法判」不是「都是本节的」==');
  {
    const m = makeMachine();
    m._lastInventory = { tasks: [{ kind: 'video', objectid: 'v1', frameUrl: cards(OTHER) }] };
    const r = m._currentTasks({ toc: { items: [] }, frames: [] });
    eq(r.length, 1, 'wantId 为空时不筛选（上层另有 fail-closed 兜底）');
  }

  console.log('\n== C6 配置项必须真的声明在 CONFIG 里（不是靠代码里的 || 兜底）==');
  {
    ok(Object.prototype.hasOwnProperty.call(CONFIG.safety, 'docTaskMaxTries'), '★ CONFIG.safety.docTaskMaxTries 已声明');
    ok(Object.prototype.hasOwnProperty.call(CONFIG.safety, 'docTaskRetryGapMs'), '★ CONFIG.safety.docTaskRetryGapMs 已声明');
    eq(CONFIG.safety.docTaskMaxTries, 5, '默认 5 次（与旧硬编码一致，不改变行为）');
    eq(CONFIG.safety.docTaskRetryGapMs, 12000, '默认 12 秒（大于平台记账延迟）');

    validateConfig(mergeConfig(CONFIG, {}));
    ok(true, '默认配置能通过校验');

    let threw = '';
    try { validateConfig(mergeConfig(CONFIG, { safety: { docTaskMaxTries: 0 } })); } catch (e) { threw = String(e.message || e); }
    ok(/docTaskMaxTries/.test(threw), '★ 0 次 → 校验直接报错（修复前静默变成 5 次）');

    threw = '';
    try { validateConfig(mergeConfig(CONFIG, { safety: { docTaskRetryGapMs: 10 } })); } catch (e) { threw = String(e.message || e); }
    ok(/docTaskRetryGapMs/.test(threw), '★ 间隔 10ms → 校验直接报错（比记账还快的点法必然白点）');

    validateConfig(mergeConfig(CONFIG, { safety: { docTaskMaxTries: 20, docTaskRetryGapMs: 600000 } }));
    ok(true, '边界值 20 / 600000 允许');
  }

  console.log('\n== C7 机器实际用配置值，不是硬编码 ==');
  {
    const cfg = mergeConfig(CONFIG, { safety: { docTaskMaxTries: 3, docTaskRetryGapMs: 5000 } });
    const adapter = { engine: 'fake', async getFrameDocuments() { return []; }, async evalInFrame() { return null; } };
    const m = new LearnMachine(adapter, cfg);
    ok(/docTaskMaxTries/.test(require('node:fs').readFileSync(path.join(__dirname, 'src', 'learn', 'machine.js'), 'utf8')),
      'machine 读 docTaskMaxTries（不是写死 5）');
    eq(m.cfg.safety.docTaskMaxTries, 3, '配置值透传到机器');
    eq(m.cfg.safety.docTaskRetryGapMs, 5000, '节流值透传到机器');
  }

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('测试自身异常:', (e && e.stack) || e); process.exit(1); });
