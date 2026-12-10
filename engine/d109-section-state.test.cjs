#!/usr/bin/env node
/* ============================================================================
 * d109-section-state.test.cjs — 本节状态必须是一个对象（D-109）
 * ============================================================================
 *
 * 【要解决的不是某个 bug，是「同一类 bug 的生成机制」】
 *   修复前，「换节要清零」靠两段手写赋值维持（共 38 行，还拆成两处），
 *   于是 D-105（`_startedVideoSrcs` 漏清）不是意外，而是**必然**。
 *   一个不变量散在 N 处手写，就有约 N 次被悄悄破坏的机会，而且每处单看都"写对了"。
 *
 * 【本组的核心是 X2：分类强制】
 *   机制能治"忘记清零"，治不了"新增字段根本没进 section 状态"。
 *   所以必须有门禁：machine.js 里每个可变的 `this._x` 都必须被**明确分类**——
 *   要么在本节级（SECTION_STATE），要么在运行级（RUN_SCOPED 白名单）。
 *   新字段两个都不在 → 测试红，逼你当场决定它的生命周期。
 *
 * X1  SECTION_STATE / 代理 / createSectionState 存在，且键名与真实字段逐一对得上
 * X2  ★★ 分类完备：每个可变 this._x 都在两份名单之一（新增字段不许裸露）
 * X3  代理真实生效：写 this._x 落到 sec，换 sec 后读回初值
 * X4  advanceSection 里不许再有手写的本节字段清零（回到散落状态就红）
 * X5  构造器只建一次 sec；本节字段不在构造器里单独初始化（初值只有一份定义）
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

const MACHINE_PATH = path.join(ROOT, 'engine', 'src', 'learn', 'machine.js');
const SRC = fs.readFileSync(MACHINE_PATH, 'utf8');

/* 运行级字段白名单：这些**故意**不跟换节清零，每一条都要有理由。 */
const RUN_SCOPED = {
  _quizFilledFor: '章级测验交互去重键；不作为答题完整性的证据',
  /* 运行身份与计数 */
  _startedAt: '本次运行开始时间',
  _lastState: '最近一次 gatherState 结果（每拍覆盖）',
  _lastCurIdx: '当前在目录里的下标（跨节前进）',
  _currentTitle: '当前节标题（跨节前进）',
  _lastVideos: '各 frame 的 <video> 清单（每拍整体覆盖，不是累加）',
  _lastCardDom: '卡片 DOM 摘要（诊断用）',
  _cardSnapKeys: '已落结构快照的 cardid（按卡去重，跨节保留）',
  _livePlayer: '直播播放器标签页句柄',
  _liveCtx: 'liveinfo 上下文缓存',
  _liveWait: '直播长等待的计时器（一场直播可跨多节）',
  _quizTabChapter: '测验标签缓存属于哪一章（章内多节共享）',
  _videoQuizAiForKey: '这道随堂题已问过 AI（按 objectid，稳定）',
  /* 卡片扫描（按 cardid / secKey 自我失效，且是本节集合的累积视图） */
  _cardScan: '卡片扫描账本：按 cardid 索引，跨节累积便于统计；卡 id 全局唯一，无冲突',
  _cardAwait: '刚点过的卡在等采集：带 since 时间戳自行超时，跨节残留会被下一轮立刻清掉',
  _cardClickTries: '每张卡点了几次：按 cardid 索引，卡 id 唯一',
  _cardCollect: '当前卡片集合：带 key（secKey）自我失效，换节自动重建',
  _cardSwitchCount: '换卡次数累计（只写不读的统计量）',
  /* 文档任务（按 objectid / docKey 索引） */
  _docKey: '当前文档任务身份（objectid 派生，全局唯一）',
  _docTries: '当前文档拉了几次（按 docKey 判归属）',
  _docAt: '当前文档操作时间戳',
  _docProgress: '当前文档的滚动进度',
  _docProgressKey: '上一拍文档进度对应的 docKey',
  /* 非媒体任务点（按 key 索引） */
  _nonMediaKey: '当前非媒体任务身份',
  _nonMediaAt: '非媒体操作时间戳',
  _nonMediaTries: '非媒体尝试次数（按 key 判归属）',
  /* 视频随堂题（按 objectid 索引） */
  _videoQuizKey: '当前随堂题身份',
  _videoQuizTried: '这道随堂题试过几次',
  _videoQuizObserveTicks: '随堂题观察拍数',
  /* 其它 */
  _greenVetoKey: '下一页绿标否决的节键（跨节比较用）',
  _followCount: '目录自愈跟随次数（整轮上限）',
  _unconfirmedStreak: '连续「播完未确认」次数（跨节累计，到阈值才停）',
  _unconfirmedTitle: '上述连击对应的节标题',
  _detectRetry: '检测重试计数',
  _lastInventory: '任务点清单（每拍 gatherState 整体覆盖，不是累加状态）',
  _quizDecision: '最近一次测验决策的载荷缓存（供调用方读回，非本节累加量）',
};

console.log('== X1 SECTION_STATE / 代理 / 工厂 存在且自洽 ==');
let SECTION_STATE = null;
{
  const m = SRC.match(/const SECTION_STATE = \{([\s\S]*?)\n\};/);
  ok(!!m, '★ machine.js 里有 SECTION_STATE 定义');
  const keys = [];
  if (m) {
    for (const line of m[1].split('\n')) {
      const km = line.match(/^\s{2}([A-Za-z0-9_]+):\s*\(\)\s*=>/);
      if (km) keys.push(km[1]);
    }
  }
  ok(keys.length >= 30, '★ 本节级字段数量合理（≥30）', keys.length);
  SECTION_STATE = keys;
  ok(/function createSectionState\(\)/.test(SRC), '★ 有 createSectionState() 工厂');
  ok(/function installSectionStateProxies\(Klass\)/.test(SRC), '★ 有代理安装函数');
  ok(/installSectionStateProxies\(LearnMachine\);/.test(SRC), '★★ 代理真的被安装（不是定义了没调用）');
  /* 每个 section 键必须真的被用成 this._key —— 否则说明键名写错（D-109 实现时踩过两个） */
  const unused = keys.filter((k) => SRC.indexOf('this._' + k) < 0);
  ok(unused.length === 0, '★★ 每个 SECTION_STATE 键都对应真实的 this._字段（防键名写错）', unused.join(','));
}

console.log('\n== X2 分类完备：每个 this._x 都必须被明确分类 ==');
{
  /* ★★ 第一版只看「赋值」（this._x = ...），于是漏掉一类字段：
     Set/Map 只用方法改（this._startedVideoSrcs.add(src)），从不重新赋值。
     把它从 SECTION_STATE 摘掉后，它就变成读普通属性 → undefined，而 X2 仍绿。
     变异测试 M86 当场把这个洞抓了出来。
     现在改扫**所有** this._x 引用（排除方法调用 this._foo( )），
     任何一个不在两份名单里的都必须红。 */
  const referenced = new Set();
  /* 先剥掉注释：注释里出现 `this._x` 的举例（包括本文件在 machine.js 里留的说明）
     会被当成真字段 → 误报。剥注释比"加白名单"更正确：白名单会掩盖真字段。 */
  const CODE = SRC
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  /* 方法名要排除：它们可能被当回调引用（`const f = this._cardsFrameInfo;`），
     不是状态字段。判据：类体里有 `  _name(` 或 `  async _name(` 定义。 */
  const methods = new Set(
    [...CODE.matchAll(/^\s{2}(?:async\s+)?(_[A-Za-z0-9_]+)\s*\(/gm)].map((m) => m[1])
  );
  for (const m of CODE.matchAll(/this\.(_[A-Za-z0-9_]+)\b(?!\s*\()/g)) {
    if (!methods.has(m[1])) referenced.add(m[1]);
  }
  ok(referenced.size > 50, '扫到足够的实例字段引用', referenced.size);
  const sectionSet = new Set((SECTION_STATE || []).map((k) => '_' + k));
  const runSet = new Set(Object.keys(RUN_SCOPED));
  const unclassified = [...referenced].filter((f) => !sectionSet.has(f) && !runSet.has(f));
  ok(unclassified.length === 0,
    '★★ 没有「既不是本节级、也没声明运行级」的字段（新增字段必须当场分类）',
    unclassified.join(','));
  /* 两份名单不许重叠：重叠说明没人想清楚它到底属于谁 */
  const both = [...sectionSet].filter((f) => runSet.has(f));
  ok(both.length === 0, '★★ 两份名单不重叠（一个字段只能有一种生命周期）', both.join(','));
  /* 运行级白名单每条都要有理由 */
  const noReason = Object.entries(RUN_SCOPED).filter(([, why]) => !why || String(why).length < 4);
  ok(noReason.length === 0, '★ 运行级字段每条都写了理由（不是"先放进来再说"）', noReason.map(([k]) => k).join(','));
  /* 名单里不许有幽灵：声明了却不存在于源码（改名/删除后忘了同步） */
  const ghostRun = [...runSet].filter((f) => !referenced.has(f));
  ok(ghostRun.length === 0, '★ 运行级名单没有幽灵字段（改了名要同步）', ghostRun.join(','));
  const ghostSection = [...sectionSet].filter((f) => !referenced.has(f));
  ok(ghostSection.length === 0, '★ 本节级名单没有幽灵字段', ghostSection.join(','));
}

console.log('\n== X3 代理真实生效 ==');
(async () => {
  const E = require(path.join(ROOT, 'engine', 'chaoxing-autolearn.js'));
  const cfg = E.mergeConfig(E.CONFIG, {});
  const m = new E.LearnMachine(E.createMockAdapter(), cfg);
  ok(!!m.sec && typeof m.sec === 'object', '★ 构造后有 this.sec');
  eq(Object.keys(m.sec).length, (SECTION_STATE || []).length, '★ sec 字段数与 SECTION_STATE 一致');
  /* 写 this._x → 落到 sec.x */
  m._startedVideoIds.add('OID-1');
  ok(m.sec.startedVideoIds.has('OID-1'), '★★ 写 this._x 落到 this.sec（代理生效）');
  m._videoSeenThisSection = true;
  eq(m.sec.videoSeenThisSection, true, '★ 布尔字段同样代理（键名必须精确匹配）');
  /* 换 sec（等价于换节）→ 读回初值 */
  m.sec = E.__createSectionStateForTest ? E.__createSectionStateForTest() : null;
  if (!m.sec) {
    /* 没导出工厂时，用「惰性重建」路径验证：置 null 后读一次会重建 */
    m.sec = null;
    const v = m._startedVideoIds;
    ok(v instanceof Set && v.size === 0, '★★ 新的一节：视频账本自动为空（不再依赖手写清零）');
    eq(m._videoSeenThisSection, false, '★★ 新的一节：seenVideo 回到 false');
  } else {
    ok(m._startedVideoIds instanceof Set && m._startedVideoIds.size === 0, '★★ 新的一节：视频账本自动为空');
    eq(m._videoSeenThisSection, false, '★★ 新的一节：seenVideo 回到 false');
  }
  /* 类型必须对：Map 字段不能退化成 {} */
  ok(m._videoEntryDone instanceof Map, '★ Map 字段初值仍是 Map');
  ok(m._throttleAt instanceof Map, '★ 限流表初值仍是 Map');
  ok(m._waitTarget === null, '★ waitTarget 初值是 null');
  eq(typeof m._lastVideoCurrentTime, 'undefined', '★ undefined 语义字段保持 undefined（不是 0）');

  console.log('\n== X4 advanceSection 里不许再手写本节字段清零 ==');
  {
    const iAdv = SRC.indexOf('  async advanceSection(');
    ok(iAdv > 0, '能定位 advanceSection');
    const iNext = SRC.indexOf('\n  async ', iAdv + 10) > 0 ? SRC.indexOf('\n  async ', iAdv + 10) : SRC.indexOf('\n  _loadedKnowledgeId', iAdv);
    const body = SRC.slice(iAdv, iNext > iAdv ? iNext : iAdv + 9000);
    ok(/this\.sec = createSectionState\(\);/.test(body), '★★ 换节处用「整体替换对象」清零');
    /* 本节级字段不许再出现"赋值成初值"的写法 */
    const sectionSet = new Set((SECTION_STATE || []).map((k) => '_' + k));
    const handReset = [...body.matchAll(/this\.(_[A-Za-z0-9_]+)\s*=\s*(?:0|''|false|null|undefined|new (?:Set|Map)\(\))\s*;/g)]
      .map((mm) => mm[1])
      .filter((f) => sectionSet.has(f));
    ok(handReset.length === 0,
      '★★ 换节函数里没有残留的手写本节字段清零（回到散落状态就红）',
      handReset.join(','));
  }

  console.log('\n== X5 初值只有一份定义 ==');
  {
    const iCtor = SRC.indexOf('  constructor(adapter, cfg) {');
    const iEnd = SRC.indexOf('\n  async captureProblemSnapshot', iCtor);
    const ctor = SRC.slice(iCtor, iEnd);
    ok(/this\.sec = createSectionState\(\);/.test(ctor), '★ 构造器建一次 sec');
    const sectionSet = new Set((SECTION_STATE || []).map((k) => '_' + k));
    const inCtor = [...ctor.matchAll(/this\.(_[A-Za-z0-9_]+)\s*=/g)]
      .map((mm) => mm[1])
      .filter((f) => sectionSet.has(f));
    ok(inCtor.length === 0,
      '★★ 本节字段不在构造器里单独初始化（初值只许在 SECTION_STATE 定义一次）',
      inCtor.join(','));
  }

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('测试自身异常:', (e && e.stack) || e); process.exit(1); });
