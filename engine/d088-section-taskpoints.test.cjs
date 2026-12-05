#!/usr/bin/env node
/* ============================================================================
 * d088-section-taskpoints.test.cjs — 本节算不算完成，要逐个任务点看（D-088）
 * ============================================================================
 *
 * 【真机来源（2026-12-03，政治课 265696927）】
 *   10.2「推动构建新型国际关系」整节**没有视频**，只有课件类任务点。
 *   旧代码的世界里只有视频 → 一路等到 182,949ms，判 section_stuck 停机，
 *   日志只说「本节长时间结不了论」，看不出是卡在 PPT 上。
 *
 *   另一节反过来：视频带 ans-job-finished、PPT 没带、平台账本 jobUnfinishCount=1。
 *   旧代码「视频绿了 = 整节完成」→ 把没做的 PPT 一起跳过。
 *
 * 【这组测试锁什么】
 *   1. 视频完成 ≠ 本节完成；PPT/书籍没做，本节就是没完成
 *   2. 所有任务点都完成才算完成
 *   3. 说清楚「还差哪几类」（pendingKinds），别只说「没完成」
 *   4. 测验/讨论不算进「必须完成」——否则 D-074 的「永远差一个」死循环会回来
 *   5. 数据不属于本节 / 读不到 → ok:false，不猜
 *
 * 【和 isVideoTaskDone 的分工】
 *   isVideoTaskDone 答「视频还要不要继续播」（D-073：真看过就别重播）
 *   sectionTaskDone 答「能不能切下一节」
 *   两个函数各自独立，不许互相代替（第一版混在一起，撞红了 16 条老测试）。
 * ==========================================================================*/
'use strict';

const path = require('node:path');
const J = require(path.join(__dirname, 'src', 'learn', 'judge.js'));

const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

const CID = '1204559824';
const CARDS = 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?knowledgeid=' + CID;
const t = (kind, finished, oid) => ({ kind, finished, objectid: oid || '', frameUrl: CARDS });

console.log('\n== S1 真机形状：视频做完、PPT 没做 → 本节没完成 ==');
{
  const tasks = [t('video', true, 'v1'), t('ppt', false, 'p1')];
  const r = J.sectionTaskDone(tasks, CID);
  eq(r.ok, true, '数据可信');
  eq(r.done, false, '★ 视频绿了也不等于本节完成');
  eq(r.by, 'taskpoint-unfinished', '结论标明是「任务点没做完」');
  eq(r.total, 2, '两个任务点');
  eq(r.finishedCount, 1, '完成一个');
  eq(r.pendingKinds.join(','), 'ppt', '★ 明确指出差的是 ppt');
  eq(r.pendingObjectIds.join(','), 'p1', '带上没做完任务点的 objectid，执行层才能定位');
}

console.log('\n== S2 三类都完成 → 本节完成 ==');
{
  const r = J.sectionTaskDone([t('video', true, 'v'), t('ppt', true, 'p'), t('book', true, 'b')], CID);
  eq(r.ok, true, '数据可信');
  eq(r.done, true, '★ 全部完成才算完成');
  eq(r.by, 'all-taskpoints-finished', '结论来源');
  eq(r.total, 3, '三类都计入');
  eq(r.pendingKinds.length, 0, '没有欠账');
}

console.log('\n== S3 书籍没读完 → 没完成，且能指出是 book ==');
{
  const r = J.sectionTaskDone([t('video', true, 'v'), t('book', false, 'b1')], CID);
  eq(r.done, false, '★ 书籍也是任务点');
  eq(r.pendingKinds.join(','), 'book', '指出差的是书籍');
}

console.log('\n== S4 只有课件、没有视频（10.2 那种节）→ 仍然能判 ==');
{
  const only = [t('ppt', false, 'p2')];
  const r = J.sectionTaskDone(only, CID);
  eq(r.ok, true, '这是「没有视频」，不是「没有数据」');
  eq(r.done, false, '课件没做 → 本节没完成');
  eq(r.pendingKinds.join(','), 'ppt', '指出是课件');

  const doneAll = J.sectionTaskDone([t('ppt', true, 'p2')], CID);
  eq(doneAll.done, true, '课件做完了 → 本节完成（没视频也能结）');
}

console.log('\n== S5 测验/讨论不参与「必须完成」，避免 D-074 死循环 ==');
{
  const r = J.sectionTaskDone([t('video', true, 'v'), t('quiz', false, 'q'), t('discussion', false, 'd')], CID);
  eq(r.done, true, '★ 视频做完、测验没做 → 本节仍算完成（测验另有流程）');
  eq(r.total, 1, '测验/讨论不计入总数');

  const mixed = J.sectionTaskDone([t('video', true, 'v'), t('ppt', false, 'p'), t('quiz', false, 'q')], CID);
  eq(mixed.done, false, '但 PPT 没做还是要拦');
  eq(mixed.pendingKinds.join(','), 'ppt', '只报 ppt，不把测验算成欠账');
}

console.log('\n== S6 数据不可信时不许猜 ==');
{
  const otherSection = [{ kind: 'video', finished: true, frameUrl: 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?knowledgeid=999999' }];
  const r1 = J.sectionTaskDone(otherSection, CID);
  eq(r1.ok, false, '★ 任务点来自别的节 → 不可用');
  eq(r1.done, false, '不许判完成');
  eq(r1.by, 'inventory-from-other-section', '结论来源明确');

  const r2 = J.sectionTaskDone([], CID);
  eq(r2.ok, false, '没有任务点数据 → 不可用');
  eq(r2.done, false, '不许当成完成');

  const r3 = J.sectionTaskDone(null, CID);
  eq(r3.ok, false, 'null 不崩');
}

console.log('\n== S7 和 isVideoTaskDone 分工不许混 ==');
{
  /* 同一份数据：视频完成 + PPT 没做 */
  const tasks = [t('video', true, 'v1'), t('ppt', false, 'p1')];
  const media = J.isVideoTaskDone({ tasks, currentChapterId: CID, tocItem: { unfinish: 1 }, video: { found: true, ended: true, progress: 100 } });
  eq(media.done, true, '★ 视频这块确实完成了（决定「还要不要播」）');
  eq(media.by, 'page-video-task-finished', '语义仍是媒体完成');

  const sec = J.sectionTaskDone(tasks, CID);
  eq(sec.done, false, '★ 但整节没完成（决定「能不能切节」）');

  /* 反方向：视频真看过（高进度）但同节 PPT 没做 —— 不许把视频判成没完成 */
  const d073 = J.isVideoTaskDone({
    tasks, currentChapterId: CID, tocItem: { unfinish: 1 },
    video: { found: true, ended: false, progress: 85.9 }, progressDoneRatio: 98.5, greenVetoMinProgress: 30,
  });
  eq(d073.done, true, '★ D-073：进节就 85.9% 是真看过，不许被判成没完成');
}

console.log('\n== S8 缺 finished 字段一律按「没完成」处理（fail-closed）==');
{
  const r = J.sectionTaskDone([{ kind: 'ppt', frameUrl: CARDS }], CID);
  eq(r.done, false, '字段缺失 = 没完成，不能默认成功');
  eq(r.pendingKinds.join(','), 'ppt', '仍然指出类型');

  const r2 = J.sectionTaskDone([{ kind: 'ppt', finished: 'true', frameUrl: CARDS }], CID);
  eq(r2.done, false, '字符串 "true" 不算完成（类型必须严格）');
}

console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
process.exit(0);
