#!/usr/bin/env node
/* ============================================================================
 * d089-doc-taskpoint.test.cjs — 文档类任务点：点进去 + 拉到底（D-089）
 * ============================================================================
 *
 * 【主人给的规则（2026-12-03，手机端截图 + 一句话）】
 *   "pdf 只要点进去全部拉到底就算完成"
 *
 * 【现场事实】
 *   8.1 新时代中国特色社会主义生态文明建设理论与制度：
 *     · 视频任务点已绿（progress 100）
 *     · PDF 任务点 07-1….pdf 挂着橙点，从来没被点开
 *     · 目录 unfinish = 1
 *   旧代码「视频绿了就直接切节」→ PDF 永远没人碰 → 这一节永远结不掉。
 *   这就是「视频确实看完了、任务点却没消失」的真正原因。
 *
 * 【这组测试锁什么】
 *   1. 视频完成 ≠ 允许切节；还有文档任务点没做 → 必须先去点开
 *   2. 只根据真实类名（ans-job-finished）判完成，不认那句固定文案
 *   3. 文档类任务点反复做不掉 → 明确停机并说清，不许静默跳过
 *   4. 节流与次数上限存在，不会把页面点乱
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

const CID = '1204559784';
const CARDS = 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?knowledgeid=' + CID;
const t = (kind, finished, oid) => ({ kind, finished, objectid: oid || '', frameUrl: CARDS });

console.log('\n== D1 8.1 真机形状：视频绿了、PDF 没点 → 不许切节 ==');
{
  const tasks = [t('ppt', false, 'd942ca9ac4bafdd4fe6916115f830b9a'), t('video', true, '310853208b1abd4a2653fdbabd8edbaf')];
  const r = J.sectionTaskDone(tasks, CID);
  eq(r.done, false, '★ 视频完成 ≠ 本节完成');
  eq(r.pendingKinds.join(','), 'ppt', '★ 明确指出欠的是 PDF/PPT');
  eq(r.pendingObjectIds.length, 1, '带出要点的那个任务点');
  eq(r.pendingObjectIds[0], 'd942ca9ac4bafdd4fe6916115f830b9a', 'objectid 可用于定位到具体文件');

  /* 同一份数据，媒体判据必须仍然说「视频完成了」——否则会推着重播 */
  const media = J.isVideoTaskDone({ tasks, currentChapterId: CID, tocItem: { unfinish: 1 }, video: { found: true, ended: true, progress: 100 } });
  eq(media.done, true, '视频这块确实完成（决定不重播）');
}

console.log('\n== D2 PDF 拉到底之后 → 本节完成 ==');
{
  const after = [t('ppt', true, 'd942ca9ac4bafdd4fe6916115f830b9a'), t('video', true, '310853208b1abd4a2653fdbabd8edbaf')];
  const r = J.sectionTaskDone(after, CID);
  eq(r.done, true, '★ 两个任务点都绿了才算本节完成');
  eq(r.by, 'all-taskpoints-finished', '结论来源');
  eq(r.pendingKinds.length, 0, '没有欠账');
}

console.log('\n== D3 书籍同样适用「点进去拉到底」==');
{
  const r = J.sectionTaskDone([t('book', false, 'b9'), t('video', true, 'v9')], CID);
  eq(r.done, false, '书籍没读到底 → 没完成');
  eq(r.pendingKinds.join(','), 'book', '指出是书籍');

  const r2 = J.sectionTaskDone([t('book', true, 'b9'), t('video', true, 'v9')], CID);
  eq(r2.done, true, '书籍做完了 → 完成');
}

console.log('\n== D4 纯文档节（没有视频）也能结 ==');
{
  const only = [t('ppt', false, 'p1')];
  eq(J.sectionTaskDone(only, CID).done, false, '没做 → 没完成');
  eq(J.sectionTaskDone([t('ppt', true, 'p1')], CID).done, true, '★ 做完就能结，不需要有视频');
}

console.log('\n== D5 不能再用「那句固定文案」判完成 ==');
{
  /* 探针现在只把类名当真凭据；label 单独留档供取证。
     这里锁「finished 只由类名决定」这条契约：finishedByLabel=true 但类名没有 → 不算完成。 */
  const probeSrc = require('node:fs').readFileSync(path.join(__dirname, 'src', 'learn', 'selectors.js'), 'utf8');
  ok(/finished:\s*finishedByClass\s*,/.test(probeSrc), '★ 探针的 finished 只认 finishedByClass');
  ok(!/finished:\s*finishedByClass\s*\|\|/.test(probeSrc), '★ 不再把 finishedByLabel 取或进来');
  ok(/finishedByLabel:\s*finishedByLabel/.test(probeSrc), 'label 仍单独留档（只供取证，不参与判定）');
}

console.log('\n== D6 文档任务点反复做不掉 → 必须停机并说清，不许静默跳过 ==');
{
  const mSrc = require('node:fs').readFileSync(path.join(__dirname, 'src', 'learn', 'machine.js'), 'utf8');
  ok(/_ensureDocTasksDone/.test(mSrc), '★ 切节前有专门的文档任务点处理');
  ok(/this\.stop\('doc_task_unfinished'\)/.test(mSrc), '★ 做不掉时明确停机（doc_task_unfinished）');
  ok(/docTaskMaxTries/.test(mSrc), '有次数上限，不会把页面点乱');
  ok(/docTaskRetryGapMs/.test(mSrc), '有节流间隔，等平台记账');

  /* 关键顺序：文档检查必须在 advanceSection 之前 */
  const idxDoc = mSrc.indexOf('const docStep = await this._ensureDocTasksDone(st);');
  const idxAdv = mSrc.indexOf('本节视频任务已完成（测验按策略跳过），直接切下一节');
  ok(idxDoc > 0 && idxAdv > 0, '两处代码都存在');
  ok(idxDoc < idxAdv, '★ 文档检查在切节之前（顺序反了就等于没做）');
}

console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
process.exit(0);
