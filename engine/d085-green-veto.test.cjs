#!/usr/bin/env node
/* ============================================================================
 * d085-green-veto.test.cjs — 页内绿标的反证否决（D-085）
 * ============================================================================
 *
 * 【这组测试对应什么真机事故】
 *   2026-12-02，政治课 265696927（新时代中国特色社会主义理论与实践）。
 *   平台的课程目录（它自己的账本）用橙色「1」明说：
 *     2.1 / 2.2 / 2.3 / 3.1 / 3.2 / 3.3 … 这些节**还有未完成任务点**；
 *     只有 1.1~1.4 是绿勾（真完成）。
 *   但页内任务点带着 ans-job-finished，每次进节的视频进度只有 0.3%~12%。
 *   旧判定只看类名就返回 done=true，于是：
 *     22 节一节没播 → 全部按 skipped 记账 → 收尾报「0 错误、0 FATAL」。
 *   用户看到的是「刷完了」，实际一个视频都没放。静默空跑，比报错危险得多。
 *
 * 【修法】
 *   页内绿标必须能被「反证」否决。三条同时成立才否决：
 *     ① 目录说本节还有未完成任务（tocItem.unfinish > 0）
 *     ② 读到了当前节的播放器，且没播完（found && !ended）
 *     ③ 进度停在低位（< greenVetoMinProgress，默认 30）
 *   第三条是给 D-073 让路：那个案例进节就 85.9%，是真看过的，
 *   再推着播到 98.5% 是白播 7 分 19 秒，绝不能再犯。
 *
 * 【能失败证明】
 *   把 judge.pageGreenVetoed 里 `if (!(unfinish > 0)) return null;` 改成恒 false
 *   → G1/G2/G5 变红；把 `p >= floor` 那道放行删掉 → G4 变红。
 *   已由 scripts/mutation-test.cjs 的 d085 scope 自动验证。
 *
 * 运行：node engine/d085-green-veto.test.cjs
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.CX_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d085-'));
process.env.CX_PURGE_RETRY_DELAYS = '1,1,1';

const E = require(path.join(__dirname, 'chaoxing-autolearn.js'));
const J = require(path.join(__dirname, 'src', 'learn', 'judge.js'));

const fails = [];
function ok(cond, name, extra) {
  if (cond) console.log('  ✓ ' + name);
  else { console.log('  ✗ ' + name + (extra ? '  ← ' + extra : '')); fails.push(name); }
}
function eq(actual, want, name) {
  ok(actual === want, name, '实际 ' + JSON.stringify(actual) + ' 期望 ' + JSON.stringify(want));
}

/* 真机 2.1 的形态：video 任务点带 finished，document 未完成，目录 unfinish=1 */
const tasksOf21 = [
  { kind: 'video', finished: true, objectid: 'v21', frameUrl: 'https://x/cards?knowledgeid=555' },
  { kind: 'document', finished: false, objectid: 'd21', frameUrl: 'https://x/cards?knowledgeid=555' },
];
const toc21 = { chapterId: '555', unfinish: 1, taskTotal: 2 };

console.log('\n== G1 真机事故复现：目录说未完成 + 进度 3.4% + 页内绿标 → 必须否决 ==');
{
  const r = J.isVideoTaskDone({
    tasks: tasksOf21, currentChapterId: '555', tocItem: toc21,
    video: { found: true, ended: false, progress: 3.4 },
    progressDoneRatio: 98.5, greenVetoMinProgress: 30,
  });
  eq(r.done, false, '不得判完成（旧实现这里返回 true，整门课白跑）');
  eq(r.by, 'page-done-vetoed-by-toc', 'by 标明是被目录反证否决的');
  eq(r.vetoedBy, 'page-video-task-finished', '记录原本的绿标来源，便于复盘');
  eq(r.unfinish, 1, '带出目录的未完成数');
  eq(r.progress, 3.4, '带出当时的进度');
}

console.log('\n== G2 同一形态、进度 0.3% / 12% 也必须否决 ==');
for (const p of [0, 0.3, 12, 29.9]) {
  const r = J.isVideoTaskDone({
    tasks: tasksOf21, currentChapterId: '555', tocItem: toc21,
    video: { found: true, ended: false, progress: p },
    progressDoneRatio: 98.5, greenVetoMinProgress: 30,
  });
  eq(r.done, false, '进度 ' + p + '% → 否决');
}

console.log('\n== G3 目录说已全完成（unfinish=0）→ 不否决，正常跳过（1.1~1.4 的情形）==');
{
  const r = J.isVideoTaskDone({
    tasks: tasksOf21, currentChapterId: '555', tocItem: { chapterId: '555', unfinish: 0 },
    video: { found: true, ended: false, progress: 0 },
    progressDoneRatio: 98.5, greenVetoMinProgress: 30,
  });
  eq(r.done, true, '目录绿勾 → 信它');
  /* ★ D-086 A：目录是服务端口径（tier 2），比页内类名（tier 1）可信 —— 功劳记给它 */
  eq(r.by, 'toc-unfinish-zero', 'by 记在目录（更高等级的）证据上');
}

console.log('\n== G4 D-073 保护：进度 85.9%（真看过）→ 不否决，不白播 ==');
{
  const r = J.isVideoTaskDone({
    tasks: tasksOf21, currentChapterId: '555', tocItem: toc21,
    video: { found: true, ended: false, progress: 85.9 },
    progressDoneRatio: 98.5, greenVetoMinProgress: 30,
  });
  eq(r.done, true, '中途进度按 D-073 放行');
  ok(r.by !== 'page-done-vetoed-by-toc', '不能是否决分支');
}

console.log('\n== G5 到判定线（98.5%）→ 不否决 ==');
{
  const r = J.isVideoTaskDone({
    tasks: tasksOf21, currentChapterId: '555', tocItem: toc21,
    video: { found: true, ended: false, progress: 98.6 },
    progressDoneRatio: 98.5, greenVetoMinProgress: 30,
  });
  eq(r.done, true, '进度够了就是够了');
}

console.log('\n== G6 ended=true（真播完）→ 不否决，即便目录说未完成 ==');
{
  const r = J.isVideoTaskDone({
    tasks: tasksOf21, currentChapterId: '555', tocItem: toc21,
    video: { found: true, ended: true, progress: 12 },
    progressDoneRatio: 98.5, greenVetoMinProgress: 30,
  });
  eq(r.done, true, '播放器自己说播完了，绿标可信');
}

console.log('\n== G7 读不到播放器（found=false / 缺失）→ 无能力反证，保持旧行为 ==');
for (const v of [null, undefined, { found: false, progress: 0 }]) {
  const r = J.isVideoTaskDone({
    tasks: tasksOf21, currentChapterId: '555', tocItem: toc21, video: v,
    progressDoneRatio: 98.5, greenVetoMinProgress: 30,
  });
  eq(r.done, true, 'video=' + JSON.stringify(v) + ' → 不否决');
}

console.log('\n== G8 目录没给未完成数（-1 / 缺失 / 非数字）→ 不猜，保持旧行为 ==');
for (const t of [{ chapterId: '555', unfinish: -1 }, { chapterId: '555' }, { chapterId: '555', unfinish: '1' }]) {
  const r = J.isVideoTaskDone({
    tasks: tasksOf21, currentChapterId: '555', tocItem: t,
    video: { found: true, ended: false, progress: 1 },
    progressDoneRatio: 98.5, greenVetoMinProgress: 30,
  });
  eq(r.done, true, 'tocItem=' + JSON.stringify(t) + ' → 不否决');
}

console.log('\n== G9 门槛可配：greenVetoMinProgress=0 等于关闭否决 ==');
{
  const r = J.isVideoTaskDone({
    tasks: tasksOf21, currentChapterId: '555', tocItem: toc21,
    video: { found: true, ended: false, progress: 0 },
    progressDoneRatio: 98.5, greenVetoMinProgress: 0,
  });
  eq(r.done, true, '门槛 0 → 退回 v0.3.14 行为（应急开关）');
}

console.log('\n== G10 否决后不得误伤其它判定路径 ==');
{
  /* 目录 unfinish=0 的独立路径仍然生效 */
  const a = J.isVideoTaskDone({ tasks: [], currentChapterId: '555', tocItem: { unfinish: 0 } });
  eq(a.done, true, 'toc-unfinish-zero 仍可用');
  eq(a.by, 'toc-unfinish-zero', 'by 不变');
  /* 来自别的 knowledgeid 的任务点仍优先判 stale */
  const b = J.isVideoTaskDone({
    tasks: [{ kind: 'video', finished: true, frameUrl: 'https://x/cards?knowledgeid=999' }],
    currentChapterId: '555', tocItem: toc21,
    video: { found: true, ended: false, progress: 0 },
  });
  eq(b.done, false, 'stale 仍为 false');
  eq(b.by, 'inventory-from-other-section', 'stale 优先于否决（不让矛盾掩盖数据归属问题）');
  /* 没有目标类任务点 → 不应因为否决逻辑改动而变成 done */
  const c = J.isVideoTaskDone({
    tasks: [{ kind: 'document', finished: true }], currentChapterId: '555', tocItem: toc21,
    video: { found: true, ended: false, progress: 0 },
  });
  eq(c.done, false, '只有文档任务点时不得判完成');
}

console.log('\n== G11 真机 22 节的进度分布全部落在否决区（回归护栏）==');
{
  /* 这是 2026-12-02 那 22 条日志里出现过的真实进度值 */
  const realProgress = [3.4, 0.3, 0.8, 12, 0.6, 1.2, 5, 0, 2.2, 9.1, 4.4, 0.1];
  let vetoed = 0;
  for (const p of realProgress) {
    const r = J.isVideoTaskDone({
      tasks: tasksOf21, currentChapterId: '555', tocItem: toc21,
      video: { found: true, ended: false, progress: p },
      progressDoneRatio: 98.5, greenVetoMinProgress: 30,
    });
    if (r.done === false && r.by === 'page-done-vetoed-by-toc') vetoed += 1;
  }
  eq(vetoed, realProgress.length, '全部 ' + realProgress.length + ' 个真实进度都必须被否决');
}

console.log('\n== G12 接线验证：machine 必须把播放器状态真的交给判据（否则修复是死代码）==');
{
  const cfg = E.mergeConfig(E.CONFIG, {
    humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseEveryOps: [99, 99], longPauseMs: [1, 1], pollMs: [1, 1] },
  });
  E.humanize.configure(cfg.humanize);
  const adapter = {
    engine: 'fake', url: 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=555',
    async navigate() {}, async getCurrentUrl() { return this.url }, async ensureBrowser() { return {} },
    async getFrameDocuments() { return [] }, async evalInFrame() { return null }, async click() { return { mode: 'fake' } },
    async jsClick() { return { ok: true } }, async getText() { return '' }, async getAllCookies() { return null },
    async screenshot() { return '' }, async screenshotClip() { return '' },
  };
  const m = new E.LearnMachine(adapter, cfg);
  m._currentTitle = '2.1 当代中国发展进步的根本方向';
  m._lastInventory = { at: Date.now(), tasks: tasksOf21 };
  m._currentTocItem = () => ({ chapterId: '555', unfinish: 1, taskTotal: 2, title: '2.1', done: false });

  /* ① 真机形态：进度 3.4% → 不得判完成 */
  const low = m._videoTaskDone({ video: { found: true, ended: false, progress: 3.4 } });
  eq(low.ok, false, 'machine 层也必须否决（不是只有纯函数否决）');
  eq(low.by, 'page-done-vetoed-by-toc', 'by 透传');
  ok(low.vetoed === true, '标记为否决，便于上层区分「没完成」与「被反证」');

  /* ② 进度 99% → 放行 */
  const high = m._videoTaskDone({ video: { found: true, ended: false, progress: 99 } });
  eq(high.ok, true, '进度够了就放行');

  /* ③ 进节记账必须记 false —— 否则 _doneAtEntry 仍会把假绿当「早已看完」永久放行 */
  m._videoEntryDone = new Map();
  m._videoEntryTime = new Map();
  m._videoEntryPct = new Map();
  const st = { video: { found: true, ended: false, progress: 3.4, objectid: 'v21', currentTime: 0, src: '' } };
  m._noteVideoEntry(st.video, st);
  eq(m._videoEntryDone.get('v21'), false, '进节记账必须是 false（假绿不得被记成「早已看完」）');
  eq(m._doneAtEntry(st.video), false, '_doneAtEntry 因此返回 false → greenEarly 能正常介入');
}

console.log('\n== G13 取证能力：探针必须把「任务点本体」采出来（否则下次还是查不出来）==');
{
  /* 2026-12-02 复盘时 D-084 的 150 节点骨架正好漏了 .ans-attach-ct，
     导致「finished=true 是谁给的」查不出来 → 我误判成 aria-label。
     这里锁死：probeAll 的源码里必须存在任务点本体采集块，且带可见性判据。 */
  const src = fs.readFileSync(path.join(__dirname, 'src', 'learn', 'selectors.js'), 'utf8');
  ok(/taskNodes/.test(src), '存在 taskNodes 采集块');
  ok(/finishedCls:\s*\(function \(\)/.test(src), '采集容器是否带 ans-job-finished（finishedCls）');
  ok(/iconCls:/.test(src) && /iconLabel:/.test(src), '采集图标类名与 aria-label');
  ok(/maskVisible:/.test(src), '采集「任务点已完成」遮罩的可见性（残留类名的判别关键）');
  ok(/getComputedStyle/.test(src) && /offsetParent/.test(src), '可见性判据是真实计算，不是猜');
  ok(/taskNodes: taskNodes/.test(src), 'cardDom 里确实带出 taskNodes');
  ok(/domNodes\.length \|\| taskNodes\.length/.test(src), '即便节点骨架为空，任务点证据也要落盘（不被上限吃掉）');
}

/* ==========================================================================
 * G9（D-121，2026-12-07 真机 11.3）：**未完成数不等于视频未完成**
 * --------------------------------------------------------------------------
 * 现场（政治课 265696927 / 11.3 推进新时代党的自我革命）：
 *   TOC 本节 unfinish=1，服务端清单里那个 1 是**章节测验**（label「任务点未完成」，
 *   objectid 为空、页面上根本没有入口），两个视频与两份 PDF 一个都没被标未完成。
 * 旧判据把这份账记到视频头上 → 视频被判「假绿」→ 反复重播一个早已播完的视频。
 * 主人当场在屏幕上看后台播放，就是这条造成的。
 * ======================================================================== */
console.log('\n== G9 D-121：未完成标签落在非媒体任务点上 → 不许冤枉视频 ==');
{
  const real = [
    { kind: 'video', finished: true, label: '', objectid: 'v111', frameUrl: 'https://x/cards?knowledgeid=777' },
    { kind: 'video', finished: true, label: '', objectid: 'v112', frameUrl: 'https://x/cards?knowledgeid=777' },
    { kind: 'ppt', finished: true, label: '', objectid: 'p111', frameUrl: 'https://x/cards?knowledgeid=777' },
    { kind: 'ppt', finished: false, label: '', objectid: 'p112', frameUrl: 'https://x/cards?knowledgeid=777' },
    /* ★ 这就是真机里那一条：服务端唯一认的欠账，且指向测验 */
    { kind: 'quiz', finished: false, label: '任务点未完成', objectid: '', frameUrl: 'https://x/cards?knowledgeid=777' },
  ];
  const video = { found: true, progress: 1.2, ended: false };
  const base = {
    targetKinds: ['video', 'audio'], tasks: real,
    currentChapterId: '777', tocItem: { chapterId: '777', unfinish: 1 },
    video, progressDoneRatio: 98.5, greenVetoMinProgress: 30,
  };

  const r = J.isVideoTaskDone(base);
  eq(r.done, true, '★★ 视频真做完、未完成的是测验 → 判完成（旧实现这里 false → 无限重播）');
  eq(r.by, 'page-video-task-finished', '  by 是页内绿标，没有被目录否决');
  ok(r.by !== 'page-done-vetoed-by-toc', '  不再走否决分支');

  /* 归属判据本身：三种情形分别钉住 */
  const kinds = ['video', 'audio'];
  const mediaOf = (ts) => ts.filter((t) => kinds.indexOf(String(t.kind)) >= 0);
  eq(J.mediaUnfinishedByServer(real, mediaOf(real)), false,
    '★ 标签只在测验上 → 不许否决媒体（false）');
  /* 归属是按**对象身份**比较的（同一份 scoped 数组里的同一批对象），
     所以再造数组时必须先映射、再从映射结果里取 media —— 拿原数组去比永远 false。 */
  const vidLabeled = real.map((t) => (t.kind === 'video' ? Object.assign({}, t, { label: '任务点未完成' }) : t));
  eq(J.mediaUnfinishedByServer(vidLabeled, mediaOf(vidLabeled)), true,
    '★ 标签在视频上 → 可以否决（D-085 原意保留）');
  const noLabel = real.map((t) => Object.assign({}, t, { label: '' }));
  eq(J.mediaUnfinishedByServer(noLabel, mediaOf(noLabel)), true,
    '★ 一个标签都没有（老页面/探针读不到）→ 保持旧行为否决，宁可多播一次');

  /* 反过来确认：同一现场若标签确实落在视频上，仍然必须否决 */
  const badVideo = real.map((t) => (t.kind === 'video' && t.objectid === 'v111'
    ? Object.assign({}, t, { finished: false, label: '任务点未完成' }) : t));
  const r2 = J.isVideoTaskDone(Object.assign({}, base, { tasks: badVideo }));
  eq(r2.done, false, '★ 视频被服务端标未完成 → 仍然不许判完成（D-085 没被弱化）');
  eq(r2.by, 'nothing', '  by=nothing（有媒体任务点没 green）');
}

console.log(fails.length ? '\n== 失败 ' + fails.length + ' 项 ==' : '\n== 全部通过 ==');
if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1) }
process.exit(0);
