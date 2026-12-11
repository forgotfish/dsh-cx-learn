#!/usr/bin/env node
/* ============================================================================
 * d131-green-veto.test.cjs — D-131：**不许再削弱 D-085 的否决**（反向守卫）
 * ============================================================================
 *
 * 【这个文件为什么存在】
 *   issue #2 第 7 节里，xlx924 报告 D-085 与 D-120 互相抵消、7 节视频一帧没播，
 *   并「倾向认为」D-085 判错了（unfinish=1 指的其实是测验，不是视频）。
 *
 *   我据此试过一版修法：label 读不到时，用清单里结构化的 `kind` + `finished`
 *   再问一次 —— 「未完成的非媒体任务点数 ≥ 目录 unfinish」就认为媒体被冤枉、不否决。
 *
 *   **全量测试当场撞红 `engine/d085-green-veto.test.cjs` 5 项**，于是撤销。
 *   原因（也是本文件要钉住的东西）：
 *     D-085 的真机事故原型是
 *       tasks=[video finished:true, document finished:false], unfinish=1, 进度 3.4%
 *     它与 xlx924 现场的数据形状**完全一样** —— 一个非媒体任务未完成 + unfinish=1
 *     + 视频页内绿 + 进度低。也就是说这条规则**分不开**「账记在测验上」和
 *     「账记在视频上」，只会把 D-085 用一次真机事故换来的保护整个撤掉
 *     （2026-12-02：22 节全跳过、还报 0 错误）。
 *
 *   而「unfinish=1 指的是测验」是复测者的**推断**，不是证据。
 *   不能用一个推断去换掉一个有真机证据的保护。
 *
 * 【本文件钉住】
 *   1. 事故原型**必须继续被否决**（无论有没有结构化信号传进来）；
 *   2. 判据**不读** `pendingNonMediaCount` / `mediaExplicitlyUnfinished` 这类
 *      后来加过的字段 —— 传了也当没有（防止有人半路把它接回去）；
 *   3. D-121 原有的 label 归属一条都不能回归。
 *
 * 运行：node engine/d131-green-veto.test.cjs
 * ==========================================================================*/
'use strict';

const J = require('./src/learn/judge.js');

const fails = [];
function ok(cond, name, extra) {
  if (cond) console.log('  ✓ ' + name);
  else { console.log('  ✗ ' + name + (extra ? '  ← ' + extra : '')); fails.push(name); }
}

/** D-085 真机事故原型（某政治课，2.1~6.5 共 22 节；课程 ID 不写入公开文件）。 */
function incident(over) {
  return Object.assign({
    targetKinds: ['video', 'audio'],
    tasks: [
      { kind: 'video', finished: true, objectid: 'v21', frameUrl: 'https://x/cards?knowledgeid=555' },
      { kind: 'document', finished: false, objectid: 'd21', frameUrl: 'https://x/cards?knowledgeid=555' },
    ],
    currentChapterId: '555',
    tocItem: { chapterId: '555', unfinish: 1, taskTotal: 2 },
    video: { found: true, ended: false, progress: 3.4 },
    progressDoneRatio: 98.5,
    greenVetoMinProgress: 30,
  }, over || {});
}

console.log('== 1. D-085 事故原型必须继续被否决 ==');
{
  const r = J.isVideoTaskDone(incident());
  ok(r.done === false, '★ 不得判完成（实际 done=' + r.done + '）');
  ok(r.by === 'page-done-vetoed-by-toc', '★ by=page-done-vetoed-by-toc（实际 ' + r.by + '）');
}

console.log('== 2. 撤销的规则不得被接回去：结构化字段传了也当没有 ==');
{
  /* 这两个字段是已撤销那版引入的。判据**必须无视**它们 ——
     传「足以解释 unfinish」的值进来，结论也必须和没传时一模一样。 */
  const base = J.isVideoTaskDone(incident());

  const withCount = J.isVideoTaskDone(incident({ pendingNonMediaCount: 1 }));
  ok(withCount.done === base.done && withCount.by === base.by,
    '★ 传 pendingNonMediaCount=1 不得改变结论（实际 by=' + withCount.by + '）');

  const withBig = J.isVideoTaskDone(incident({ pendingNonMediaCount: 99 }));
  ok(withBig.done === base.done && withBig.by === base.by,
    '★ 传 pendingNonMediaCount=99 也不得改变结论（实际 by=' + withBig.by + '）');

  const withFlag = J.isVideoTaskDone(incident({
    pendingNonMediaCount: 1,
    mediaExplicitlyUnfinished: false,
  }));
  ok(withFlag.done === base.done && withFlag.by === base.by,
    '★ 传 mediaExplicitlyUnfinished=false 也不得改变结论（实际 by=' + withFlag.by + '）');
}

console.log('== 3. 测验形态同样保守否决（与 xlx924 现场同形状）==');
{
  /* xlx924 现场：video 页内绿 + 一个未完成测验 + unfinish=1 + 进度低。
     数据上与事故原型同构，**无法区分**账记在谁头上 → 必须保持 D-085 的保守否决。 */
  const r = J.isVideoTaskDone(incident({
    tasks: [
      { kind: 'video', finished: true, objectid: 'v', frameUrl: 'https://x/cards?knowledgeid=555' },
      { kind: 'quiz', finished: false, objectid: '', frameUrl: 'https://x/cards?knowledgeid=555' },
    ],
    video: { found: true, ended: false, progress: 0.1 },
  }));
  ok(r.done === false && r.by === 'page-done-vetoed-by-toc',
    '★ 保守否决（宁可多播一次）（实际 by=' + r.by + '）');
}

console.log('== 4. D-121 原有的 label 归属不回归 ==');
{
  const video = [{ kind: 'video', finished: true, label: '' }];
  const quiz = [{ kind: 'quiz', finished: false, label: '任务点未完成' }];

  /* 标签明确落在非媒体上 → D-121 判「媒体被冤枉」，不否决 */
  const a = J.isVideoTaskDone(incident({
    tasks: [
      { kind: 'video', finished: true, label: '', frameUrl: 'https://x/cards?knowledgeid=555' },
      { kind: 'ppt', finished: true, label: '', frameUrl: 'https://x/cards?knowledgeid=555' },
      { kind: 'quiz', finished: false, label: '任务点未完成', objectid: '', frameUrl: 'https://x/cards?knowledgeid=555' },
    ],
  }));
  ok(a.done === true, '★ D-121 真机 11.3 形状：标签在非媒体上 → 不否决（实际 done=' + a.done + '）');

  ok(J.mediaUnfinishedByServer(video.concat(quiz), video) === false, '标签在非媒体 → false');
  ok(J.mediaUnfinishedByServer(video, video) === true, '★ 一个标签都没有 → true（保守）');
  const v2 = [{ kind: 'video', finished: true, label: '任务点未完成' }];
  ok(J.mediaUnfinishedByServer(v2, v2) === true, '标签在媒体上 → true');
}

console.log('== 5. 否决的其它前提不受影响 ==');
{
  const a = J.isVideoTaskDone(incident({ video: { found: true, ended: false, progress: 85.9 } }));
  ok(a.done === true, '★ 进度 85.9% → 放行（D-073）（实际 done=' + a.done + '）');

  const b = J.isVideoTaskDone(incident({ tocItem: { chapterId: '555', unfinish: 0, taskTotal: 2 } }));
  ok(b.done === true && b.by === 'toc-unfinish-zero', '★ unfinish=0 → toc-unfinish-zero（实际 ' + b.by + '）');

  const c = J.isVideoTaskDone(incident({ video: { found: true, ended: true, progress: 3.4 } }));
  ok(c.done === true, '★ ended=true → 绿标可信（实际 done=' + c.done + '）');

  const d = J.isVideoTaskDone(incident({ video: null }));
  ok(d.done === true, '★ 读不到播放器 → 不否决（实际 done=' + d.done + '）');
}

console.log('');
if (fails.length) {
  console.log('== 失败 ' + fails.length + ' 项 ==');
  fails.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
console.log('== 全部通过 ==');
