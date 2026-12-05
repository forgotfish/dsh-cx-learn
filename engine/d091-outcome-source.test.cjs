#!/usr/bin/env node
/* ============================================================================
 * d091-outcome-source.test.cjs — 「纯文档任务点做完」不再被判成「未验证」（D-091）
 * ============================================================================
 *
 * 【要锁住的真问题（读代码发现的，不是猜的）】
 *   machine 在「本节所有任务点都完成」时记 by:'all-taskpoints-finished'，
 *   而 evidence.tierOf() 的 switch 里没有这个字符串 → 落 default → DECORATION(0)。
 *   后果链：
 *     纯 PPT/课件课程全部正常做完 → played=0（没播视频）且 platformConfirmed=0
 *     → summarize().suspect = true → stop() 撤销「正常结束」→ run.js 把 result.ok=false
 *     → 界面红字「本轮结果可疑」，而这个轮次其实每一节都成功了。
 *   **健康路径被判成失败**，与 D-086 想解决的「22 节全跳过报成功」正好相反。
 *
 * 【这次的口径】
 *   all-doc-taskpoints-finished  本节没有任何媒体任务点（ppt/book/document 为主）
 *                                → PLATFORM_INDEX：平台记账档
 *   all-taskpoints-finished      含 video/audio/live → 仍 PLATFORM_DOM，需 ended/progress 旁证
 *   为什么敢给文档升级：D-089 真机实测 —— PDF 的 ans-job-finished 是在「点开 + 拉到底」
 *   之后平台才写上的（滚到底约 2 秒内变色），不存在「视频播到 86% 就提前标绿」那类污染。
 * ==========================================================================*/
'use strict';

const path = require('node:path');
const Ev = require(path.join(__dirname, 'src', 'learn', 'evidence.js'));
const { LearnMachine } = require(path.join(__dirname, 'src', 'learn', 'machine.js'));
const { CONFIG, mergeConfig } = require(path.join(__dirname, 'src', 'core', 'config.js'));

const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

function makeMachine(extra) {
  const cfg = mergeConfig(CONFIG, extra || {});
  const adapter = { engine: 'fake', async getFrameDocuments() { return []; }, async evalInFrame() { return null; } };
  return new LearnMachine(adapter, cfg);
}

console.log('\n== S1 分级表：新来源必须有明确档位（不许落 default 变 DECORATION）==');
{
  eq(Ev.tierOf('all-doc-taskpoints-finished'), Ev.TIER.PLATFORM_INDEX, '纯文档全绿 → PLATFORM_INDEX（平台记账档）');
  eq(Ev.tierOf('all-taskpoints-finished'), Ev.TIER.PLATFORM_DOM, '含媒体的全绿 → PLATFORM_DOM（要旁证）');
  eq(Ev.tierOf('page-video-task-finished'), Ev.TIER.PLATFORM_DOM, '页面视频绿标仍是 DOM 档（D-085 不变）');
  eq(Ev.tierOf('toc-unfinish-zero'), Ev.TIER.PLATFORM_INDEX, '目录计数仍是 INDEX 档');
  eq(Ev.tierOf('aria-label-已完成'), Ev.TIER.DECORATION, '未知/文案来源仍落 DECORATION');
  ok(Ev.TIER.PLATFORM_INDEX > Ev.TIER.PLATFORM_DOM, 'INDEX 高于 DOM（高 tier 可否决低 tier）');
}

console.log('\n== S2 分桶：纯文档完成 = 平台确认已完成，不是「未验证」==');
{
  eq(Ev.classifyOutcome({ played: false, by: 'all-doc-taskpoints-finished' }), 'platformConfirmed', '★ 纯文档做完 → platformConfirmed');
  eq(Ev.classifyOutcome({ played: false, by: 'all-taskpoints-finished' }), 'unverified', '含媒体但没有旁证 → 仍算未验证（不放开 D-085）');
  eq(Ev.classifyOutcome({ played: false, by: 'all-taskpoints-finished', ended: true }), 'platformConfirmed', '含媒体 + 已播完 → 平台确认');
  eq(Ev.classifyOutcome({ played: false, by: 'all-taskpoints-finished', progress: 35 }), 'platformConfirmed', '含媒体 + 进度过门槛 → 平台确认');
  eq(Ev.classifyOutcome({ played: false, by: 'taskpoint-unsupported' }), 'skippedUnsupported', '不支持的类型 → 已知边界');
}

console.log('\n== S3 整轮汇总：纯课件课不再被打成「可疑」==');
{
  const pureDoc = Ev.summarize([
    { section: '1.1', by: 'all-doc-taskpoints-finished' },
    { section: '1.2', by: 'all-doc-taskpoints-finished' },
    { section: '1.3', by: 'all-doc-taskpoints-finished' },
  ]);
  eq(pureDoc.total, 3, '共 3 节');
  eq(pureDoc.platformConfirmed, 3, '★ 三节都算平台确认');
  eq(pureDoc.unverified, 0, '★ 未验证为 0');
  eq(pureDoc.suspect, false, '★ 不再判可疑（修复前这里是 true）');
  ok(!/不可当作刷课成功/.test(Ev.describe(pureDoc)), '收尾文案里不出现「不可当作刷课成功」');

  /* 反例：真的一节都没兑现（22 节全跳过那次）必须仍然是可疑 */
  const bad = Ev.summarize([{ by: 'nothing' }, { by: 'inventory-from-other-section' }]);
  eq(bad.suspect, true, '反例：全未验证 → 仍然 suspect=true（保护没被拆掉）');
  ok(/不可当作刷课成功/.test(Ev.describe(bad)), '反例：收尾必须直说「不可当作刷课成功」');
}

console.log('\n== S4 机器侧选源：按「本节有没有媒体」分开 ==');
{
  const m = makeMachine();
  eq(m._sectionOutcomeSource({ kinds: ['ppt', 'book'] }), 'all-doc-taskpoints-finished', '纯文档 → 文档来源');
  eq(m._sectionOutcomeSource({ kinds: ['document'] }), 'all-doc-taskpoints-finished', '仅 document → 文档来源');
  eq(m._sectionOutcomeSource({ kinds: ['video', 'ppt'] }), 'all-taskpoints-finished', '含 video → 媒体来源');
  eq(m._sectionOutcomeSource({ kinds: ['ppt', 'audio'] }), 'all-taskpoints-finished', '含 audio → 媒体来源');
  eq(m._sectionOutcomeSource({ kinds: ['live'] }), 'all-taskpoints-finished', '仅 live → 媒体来源');
  eq(m._sectionOutcomeSource({}), 'all-doc-taskpoints-finished', 'kinds 缺失时按文档口径（kinds 由 judge 的 AUTO_KINDS 产出，缺失=无媒体证据）');
  eq(m._sectionOutcomeSource(null), 'all-doc-taskpoints-finished', 'null 不崩');
}

console.log('\n== S5 端到端：_countSectionOutcome 记的 tier 与 summary 口径一致 ==');
{
  const m = makeMachine();
  m._currentTitle = '1.1 纯课件节';
  m._currentChapterIdValue = '1204559784';
  m._maxAdvanceThisSection = 0;
  m._maxProgressThisSection = 0;
  m._countSectionOutcome({ by: m._sectionOutcomeSource({ kinds: ['ppt'] }), note: 'D-091' });
  eq(m.outcomes.length, 1, '记了一条本节结论');
  eq(m.outcomes[0].tier, Ev.TIER.PLATFORM_INDEX, '★ 记账时的 tier 就是 PLATFORM_INDEX');
  eq(Ev.classifyOutcome(m.outcomes[0]), 'platformConfirmed', '这条被分到「平台确认已完成」');
  const s = m.summary();
  eq(s.suspect, false, '★ 单节的纯文档轮次不判可疑');
  eq(s.platformConfirmed, 1, '平台确认 1 节');

  /* 同一台机器上再来一节含媒体的（没播）→ 必须算未验证，两条口径不能混 */
  m._currentTitle = '1.2 视频节';
  m._countSectionOutcome({ by: m._sectionOutcomeSource({ kinds: ['video', 'ppt'] }), note: 'D-091' });
  const s2 = m.summary();
  eq(s2.platformConfirmed, 1, '含媒体那条没被算进平台确认');
  eq(s2.unverified, 1, '★ 含媒体但无旁证 → 未验证 1 节');
}

console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
process.exit(0);
