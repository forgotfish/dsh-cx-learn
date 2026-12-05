#!/usr/bin/env node
/* ============================================================================
 * d084-capture-points.test.cjs —— D-084：把两个「结构上不可能触发」的观测点接上
 * ============================================================================
 * 来源（Issue #1，2026-11-30 21:40 复测）：
 *   §3 `document_card_seen` 一张都没落。真机日志证明是**结构性**的：
 *        14:13:51 已切换到知识卡片 {"title":"2"}
 *        14:13:58 本节在目录里已标记完成，直接切下一节（跳过逐卡采集与并集判定）
 *      平台把整节标完成 → D-081 早退抢先 → `_ensureCardsScanned` 不再跑 →
 *      D-083 挂在 `noTarget` 上的采集点永远不出现。
 *   §4 `QUIZTAB` 0 行：决策日志挂在「视频播完」分支里，而 skip 档在更早处 short-circuit。
 *
 * 本测试四段：
 *   C1 卡片一挂载就采（含「0 个目标类任务点」这种最需要样本的卡）
 *   C2 按 cardid 去重；换卡要另落一张
 *   C3 「本节已完成」早退路径确实会采（行为 + 接线）
 *   C4 QUIZTAB 在 skip 档也打（tick 第一拍，与分支无关）
 *   R1 resume 字段拆成引擎视角 / 平台视角，且旧字段不再出现
 *   P1 引擎侧 cleanup：失败时落 purge-pending.json（有标记就不会「带旧 cookie 启动」）
 *
 * 用法：node engine/d084-capture-points.test.cjs
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.CX_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d084-'));
/* ★★ D-115：**测试绝不许碰生产的临时 profile 目录**。
   P1 会调 `ensureEphemeralProfile()` / `cleanupEphemeralProfile()`，而它们操作的是
   `$TMPDIR/cx-learn-ephemeral/session` —— 那正是「扫码登录 + 看课」共用的**登录态目录**。
   2026-12-05 实测：跑一次全量测试，内核被带走、profile 被清空，主人必须重新扫码。
   平时还看不出来：内核活着时 rm 撞 EPERM，测试报一条「删除失败」的假红，
   反而掩盖了「这个测试本来就不该碰生产目录」。
   现在把根目录指到自己的临时目录，并且下面多一条断言：生产目录必须没被创建/改动。 */
const PROD_EPHEMERAL = path.join(os.tmpdir(), 'cx-learn-ephemeral');
process.env.CX_EPHEMERAL_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d084-ephemeral-'));

const E = require(path.join(__dirname, 'chaoxing-autolearn.js'));

let pass = 0;
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass += 1; console.log('  \u2713 ' + name); }
  else { fails.push(name); console.log('  \u2717 ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}

const cfg = E.mergeConfig(E.CONFIG, {
  humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseEveryOps: [99, 99], longPauseMs: [1, 1], pollMs: [1, 1] },
});
/* humanize 是全局单例，不 configure 直接调 pollDelay 会炸（_cfg 为 null）。 */
E.humanize.configure(cfg.humanize);

function fakeAdapter(over) {
  const a = {
    engine: 'fake',
    clicks: [],
    url: 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=900',
    async navigate(u) { this.url = u; },
    async getCurrentUrl() { return this.url; },
    async ensureBrowser() { return {}; },
    async getFrameDocuments() { return [{ frameId: 'top', url: this.url, isTop: true }]; },
    async evalInFrame() { return null; },
    async click(_f, rect) { this.clicks.push(rect && rect.__kind); return { mode: 'fake' }; },
    async jsClick() { return { ok: true }; },
    async getText() { return ''; },
    async getAllCookies() { return null; },
    async screenshot() { return ''; },
    async screenshotClip() { return ''; },
  };
  return Object.assign(a, over || {});
}

function state(over) {
  return Object.assign({
    url: 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=900',
    topUrl: 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=900',
    frames: [], dialogs: [], human: [], loginInvalid: false,
    video: { found: false }, videoFrameId: null, videoQuiz: null,
    quiz: { present: false }, quizTab: { present: false },
    toc: { found: true, layer: 2, sel: '.posCatalog_select', frameId: 'top', items: [] },
  }, over || {});
}

function diagFiles() {
  const dir = path.join(process.env.CX_STATE_DIR, 'diagnostics');
  try { return fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return []; }
}

/* 造一台「卡 2 已挂载、但卡里 0 个目标类任务点」的机器 —— 这就是课件/文档卡 */
function docCardMachine(over) {
  const m = new E.LearnMachine(fakeAdapter(), cfg);
  m._currentTitle = '1.1 课件和素材';
  m._currentChapterIdValue = '900';
  m._cardsFrameInfo = () => ({ frameId: 'cards', num: 2 });
  /* 关键：文档卡没有 video/audio 任务点 → _sectionPendingVideos 不 ok */
  m._sectionPendingVideos = () => ({ ok: false, reason: 'no-target-task' });
  m._lastCardDom = {
    attach: 1,
    nodes: [
      { d: 0, tag: 'div', cls: 'ans-attach-ct', mod: '' },
      { d: 1, tag: 'iframe', cls: '', mod: 'insertdoc' },
    ],
  };
  m._lastInventory = {
    at: Date.now(),
    tasks: [{ kind: 'document', finished: false, label: '', iframeSrc: '/ananas/modules/doc/index.html', module: 'insertdoc' }],
  };
  const col = { key: '900', state: 'multi', total: 2, cards: [{ num: 1, cardid: '111' }, { num: 2, cardid: '1266882041' }], title: '1.1 课件和素材' };
  Object.assign(m, over || {});
  return { m, col };
}

(async () => {
/* ---------------- C1 */
console.log('== C1. 卡片一挂载就采（含 0 个目标类任务点的文档卡）==');
{
  const { m, col } = docCardMachine();
  const before = diagFiles().length;
  m._recordCurrentCard(state(), col);
  const after = diagFiles();
  ok(after.length === before + 1, '★ 挂载即落一张快照（' + before + ' → ' + after.length + '）');

  const f = after.find((x) => x.indexOf('card_structure') >= 0);
  ok(!!f, '文件名带 card_structure 前缀（' + String(f) + '）');
  const j = JSON.parse(fs.readFileSync(path.join(process.env.CX_STATE_DIR, 'diagnostics', f), 'utf8'));
  ok(j.why === 'card_mounted', 'why=card_mounted（实际 ' + j.why + '）');
  ok(j.cardid === '1266882041', 'cardid 取的是当前挂载那张卡（实际 ' + j.cardid + '）');
  ok(!!j.cardDom && Array.isArray(j.cardDom.nodes), '★ 带 cardDom');
  ok(j.taskKinds && j.taskKinds.document === 1, '★ taskKinds 记下 document:1（判据第一手证据）', JSON.stringify(j.taskKinds));
  ok(j.cardsTotal === 2, 'cardsTotal=2');
  ok(/D-084/.test(j.note), 'note 标注 D-084');
}

/* ------------------------------------------------------------------ C2 */
console.log('== C2. 按 cardid 去重；换卡另落一张 ==');
{
  const { m, col } = docCardMachine();
  m._cardSnapKeys = new Set();
  const before = diagFiles().length;
  m._recordCurrentCard(state(), col);
  m._recordCurrentCard(state(), col);
  ok(diagFiles().length === before + 1, '★ 同一张卡重复挂载不重复落盘（+1，实际 +' + (diagFiles().length - before) + '）');

  m._cardsFrameInfo = () => ({ frameId: 'cards', num: 1 });
  m._recordCurrentCard(state(), col);
  ok(diagFiles().length === before + 2, '★ 换到另一张卡 → 再落一张（+2，实际 +' + (diagFiles().length - before) + '）');

  const names = diagFiles().filter((x) => x.indexOf('card_structure') >= 0);
  ok(names.length >= 2, '两张卡各自有快照（' + names.length + ' 张）');
}

/* ------------------------------------------------------------------ C3 */
console.log('== C3. 「本节已完成」早退也会采 ==');
{
  const { m, col } = docCardMachine();
  m._cardSnapKeys = new Set();
  m._cardCollect = col;
  m._currentSectionDone = () => true;
  m.advanceSection = async () => ({ progress: true, outcome: 'SECTION_ADVANCED' });
  /* gatherState 会重置 _lastCardDom/_lastInventory —— 这里钉住「早退这一拍页面上有什么」，
     否则断言的是「空样本也能落盘」，那测不出东西。 */
  m.gatherState = async () => state();
  m._lastCardDom = { attach: 1, nodes: [{ d: 0, tag: 'div', cls: 'ans-attach-ct', mod: '' }] };
  m._lastInventory = { at: Date.now(), tasks: [{ kind: 'document', finished: false, label: '' }] };
  const before = diagFiles().length;
  const r = await m.tick();
  ok(r.outcome === 'SECTION_ADVANCED', '走了早退分支（实际 ' + r.outcome + '）');
  const files = diagFiles();
  ok(files.length === before + 1, '★ 早退前落了一张快照（+' + (files.length - before) + '）');
  const f = files[files.length - 1];
  const j = JSON.parse(fs.readFileSync(path.join(process.env.CX_STATE_DIR, 'diagnostics', f), 'utf8'));
  ok(j.why === 'done_section_early_exit', 'why=done_section_early_exit（实际 ' + j.why + '）');

  /* 接线反例：源码里早退分支必须调用采集（防未来重构把它移走） */
  const src = fs.readFileSync(path.join(__dirname, 'src', 'learn', 'machine.js'), 'utf8');
  const idx = src.indexOf('本节在目录里已标记完成，直接切下一节');
  const slice = src.slice(idx, idx + 900);
  ok(/done_section_early_exit/.test(slice), '★ 早退分支内确实调用 _captureCardSnapshot(..., done_section_early_exit)');
}

/* ------------------------------------------------------------------ C4 */
console.log('== C4. QUIZTAB 在 skip 档也打（与分支无关）==');
{
  const m = new E.LearnMachine(fakeAdapter(), E.mergeConfig(cfg, { safety: { skipChapterQuiz: true } }));
  m._currentTitle = '1.2 有视频的节';
  m._currentChapterIdValue = '901';
  m._lastCurIdx = 0;
  const st = state({
    quizTab: { present: false },
    toc: { found: true, layer: 2, sel: '.posCatalog_select', frameId: 'top', items: [{ i: 0, title: '1.2 有视频的节', done: false, current: true, chapterId: '901' }] },
  });
  m.gatherState = async () => st;
  /* 让它走到「没有视频」那一拍就返回，不触发后续复杂流程 */
  m._currentTaskKind = () => 'unknown';

  const before = (JSON.stringify(E.logger.tail(120)).match(/章节测验决策/g) || []).length;
  await m.tick();
  const after = (JSON.stringify(E.logger.tail(120)).match(/章节测验决策/g) || []).length;
  ok(after > before, '★ tick 第一拍就打决策日志（' + before + ' → ' + after + '）');

  const tail = JSON.stringify(E.logger.tail(60));
  ok(/skip-by-mode/.test(tail), '★ skip 档明确写 decision=skip-by-mode（不再是「零行」）');
  ok(/"chapterQuiz":"skip"/.test(tail), '字段里带 chapterQuiz=skip');

  /* 反例：同一节第二拍不得重复刷 */
  const mid = (JSON.stringify(E.logger.tail(120)).match(/章节测验决策/g) || []).length;
  await m.tick();
  const end = (JSON.stringify(E.logger.tail(120)).match(/章节测验决策/g) || []).length;
  ok(end === mid, '★ 同一节不重复打（' + mid + ' → ' + end + '）');
}

/* ------------------------------------------------------------------ R1 */
console.log('== R1. resume 拆成两个视角 ==');
{
  const m = new E.LearnMachine(fakeAdapter(), cfg);
  m._currentTitle = '5.1 课件和素材';
  m._lastCurIdx = 11;
  m.counters.sectionsCompleted = 5;
  m.counters.sectionsSkipped = 2;
  m._lastState = state({
    toc: {
      found: true, layer: 2, sel: '.posCatalog_select', frameId: 'top',
      items: Array.from({ length: 20 }, (_, i) => ({ i, title: 't' + i, done: i < 3, current: i === 11, chapterId: String(800 + i) })),
    },
  });
  const r = m._resumeInfo();
  ok(r.tocDone === 3, '★ tocDone 是平台视角（3，实际 ' + r.tocDone + '）');
  ok(r.tocRemaining === 17, 'tocRemaining=17（实际 ' + r.tocRemaining + '）');
  ok(r.engineCompleted === 5, '★ engineCompleted 是引擎视角（5，实际 ' + r.engineCompleted + '）');
  ok(r.engineSkipped === 2, 'engineSkipped=2');
  ok(r.tocMayLag === true, '★ tocMayLag=true（明确告诉读者这个数会滞后）');
  ok(r.done === undefined && r.remaining === undefined && r.completed === undefined,
    '★ 旧的含糊字段 done/remaining/completed 已移除');
}

/* ------------------------------------------------------------------ P1 */
console.log('== P1. 引擎侧 cleanup 失败会落 purge-pending.json ==');
{
  const markerPath = path.join(process.env.CX_STATE_DIR, 'purge-pending.json');
  ok(typeof E.cleanupEphemeralProfile === 'function', 'cleanupEphemeralProfile 已导出（可测）');

  /* 正常路径：能删就删，并且顺手清掉旧标记 */
  fs.mkdirSync(path.dirname(markerPath), { recursive: true });
  fs.writeFileSync(markerPath, '{"stale":true}', 'utf8');
  E.ensureEphemeralProfile();
  const r1 = E.cleanupEphemeralProfile();
  ok(r1 === true, '★ 正常删除返回 true（实际 ' + String(r1) + '）');
  ok(!fs.existsSync(markerPath), '★ 删除成功后顺手清掉旧标记');

  /* 源码接线：失败分支必须写标记（跨平台造 EPERM 不可靠，用接线断言兜住） */
  const src = fs.readFileSync(path.join(__dirname, 'src', 'login', 'index.js'), 'utf8');
  ok(/purge-pending\.json/.test(src), '★ 引擎侧写了 purge-pending.json');
  ok(/return \[200, 400, 800, 1600, 3200, 5000, 5000, 5000\];/.test(src), '★ 退避序列与宿主侧一致（不再是单次 rm）');
  ok(!/请手动清理', \{/.test(src), '★ 不再把「请手动清理」当结论丢给用户（只剩注释里的历史说明）');

  /* ★★ D-115：本测试操作的必须是自己的临时目录，不是生产登录态目录。
     这条断言是「反向保护」：上面那两次调用如果哪天又被指回生产目录，这里立刻红。 */
  const EPH = require(path.join(__dirname, 'src', 'login', 'index.js')).EPHEMERAL_DIR;
  ok(String(EPH).indexOf(process.env.CX_EPHEMERAL_ROOT) === 0,
    '★★ 操作的是测试自己的临时 profile 目录（' + EPH + '）');
  ok(String(EPH) !== path.join(PROD_EPHEMERAL, 'session'),
    '★★ 不是生产登录态目录 —— 跑测试不许删掉主人的登录会话');
  ok(/CX_EPHEMERAL_ROOT/.test(src),
    '★ 生产目录可被 CX_EPHEMERAL_ROOT 指走（否则测试只能碰生产目录）');
}

console.log('');
if (fails.length) {
  console.log('== 失败 ' + fails.length + ' 项 / 通过 ' + pass + ' 项 ==');
  fails.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
console.log('== 全部通过（' + pass + ' 项）==');
})().catch((e) => { console.error('FATAL: ' + ((e && e.stack) || e)); process.exit(1); });
