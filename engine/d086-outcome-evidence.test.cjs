#!/usr/bin/env node
/* ============================================================================
 * d086-outcome-evidence.test.cjs — 跳过必须带证据 / 收尾必须语义化（D-086 A+B）
 * ============================================================================
 *
 * 【这组测试挡住什么】
 *   2026-12-02 真机：政治课 22 节一节没播，收尾输出「0 错误、0 FATAL」。
 *   用户读成「刷完了」，实际是「没刷成」。技术正确、语义撒谎。
 *
 *   旧的数据模型只有两块钱：completed / skipped。
 *   「为什么跳过」「凭什么说完成」全都丢了，所以收尾**没有能力**说真话。
 *
 * 【这组测试锁三件事】
 *   1. 每一节都必须留下 by + tier + bucket（不能只有计数）
 *   2. 证据分级：浏览器事实 > 平台索引 > 前端 DOM > 装饰文案
 *   3. 一节没真播且没有可信证据 → suspect=true，且**不再算正常结束**
 *
 * 【能失败证明】
 *   scripts/mutation-test.cjs scope=d086（M51~M56）逐条注入，全部应变红。
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.CX_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d086-'));
process.env.CX_PURGE_RETRY_DELAYS = '1,1,1';

const E = require(path.join(__dirname, 'chaoxing-autolearn.js'));
const Ev = require(path.join(__dirname, 'src', 'learn', 'evidence.js'));

const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

console.log('\n== E1 证据分级：可信度顺序必须写死在代码里，不能只写在注释里 ==');
{
  eq(Ev.TIER.BROWSER, 3, '浏览器内核事实最高');
  eq(Ev.TIER.PLATFORM_INDEX, 2, '平台服务端索引次之');
  eq(Ev.TIER.PLATFORM_DOM, 1, '前端 DOM 标记再次');
  eq(Ev.TIER.DECORATION, 0, '装饰文案最低');
  ok(Ev.tierOf('video-ended') === Ev.TIER.BROWSER, 'ended → BROWSER');
  ok(Ev.tierOf('toc-unfinish-zero') === Ev.TIER.PLATFORM_INDEX, '目录计数 → PLATFORM_INDEX');
  ok(Ev.tierOf('page-video-task-finished') === Ev.TIER.PLATFORM_DOM, 'ans-job-finished → PLATFORM_DOM');
  ok(Ev.tierOf('aria-label-已完成') === Ev.TIER.DECORATION, '未知/文案来源 → DECORATION');
  ok(Ev.tierOf('') === Ev.TIER.DECORATION, '空来源 → DECORATION（不许当可信）');
}

console.log('\n== E2 仲裁：高 tier 可以否决低 tier ==');
{
  const r = Ev.resolve([
    { source: 'page-video-task-finished', says: 'done' },
    { source: 'toc-unfinish-zero', says: 'not-done' },   /* 反例：目录说没完成（用 not-done 表达） */
  ]);
  eq(r.verdict, 'not-done', '目录(tier2) 压过 页面类名(tier1)');
  eq(r.tier, 2, '胜者等级');
  const c = r.conflicts.find((x) => x.by === 'page-video-task-finished');
  ok(!!c, '被压过的低 tier 主张必须留痕（这就是「矛盾可见」）');
  eq(c.overriddenBy, 'toc-unfinish-zero', '记录被谁压的');
}

console.log('\n== E3 仲裁：同级冲突 → unknown，不许猜 ==');
{
  const r = Ev.resolve([
    { source: 'toc-section-done', says: 'done' },
    { source: 'toc-unfinish-zero', says: 'not-done' },
  ]);
  eq(r.verdict, 'unknown', '同级打架 → 不知道');
  ok(r.conflicts.some((c) => c.sameTierConflict), '标记为同级冲突');
}

console.log('\n== E4 仲裁：unknown 不压制别人 ==');
{
  const r = Ev.resolve([
    { source: 'video-ended', says: 'done' },
    { source: 'toc-unfinish-zero', says: 'unknown' },
  ]);
  eq(r.verdict, 'done', 'unknown 不参与比较');
  const empty = Ev.resolve([]);
  eq(empty.verdict, 'unknown', '空主张 → unknown（不许默认成功）');
}

console.log('\n== E5 分桶：真播过就是 played，最高优先 ==');
{
  eq(Ev.classifyOutcome({ played: true, by: 'page-video-task-finished' }), 'played', 'played 优先于一切');
}

console.log('\n== E6 分桶：前端 DOM 说完成但没有任何旁证 → 必须落「未验证」 ==');
{
  /* 这正是 2026-12-02 的形状：类名说完成、进度 3.4%、目录说未完成 */
  eq(Ev.classifyOutcome({ played: false, by: 'page-video-task-finished', progress: 3.4 }), 'unverified',
    '进度 3.4% + 只有类名 → 未验证');
  eq(Ev.classifyOutcome({ played: false, by: 'page-video-task-finished', progress: 0 }), 'unverified',
    '进度 0 → 未验证');
  /* 有旁证才认 */
  eq(Ev.classifyOutcome({ played: false, by: 'page-video-task-finished', progress: 99 }), 'platformConfirmed',
    '进度 99% → 平台确认');
  eq(Ev.classifyOutcome({ played: false, by: 'page-video-task-finished', progress: 3, ended: true }), 'platformConfirmed',
    'ended=true → 平台确认（浏览器事实当旁证）');
}

console.log('\n== E7 分桶：平台索引说完成 → 直接算确认 ==');
{
  eq(Ev.classifyOutcome({ played: false, by: 'toc-section-done' }), 'platformConfirmed', '目录整节完成');
  eq(Ev.classifyOutcome({ played: false, by: 'toc-unfinish-zero' }), 'platformConfirmed', '目录待办归零');
}

console.log('\n== E8 分桶：已知不支持的任务类型不算可疑 ==');
{
  eq(Ev.classifyOutcome({ played: false, by: 'taskpoint-unsupported' }), 'skippedUnsupported', '文档/讨论等');
  eq(Ev.classifyOutcome({ played: false, by: 'unknown' }), 'unverified', '来源不明 → 未验证（从宽不算已知）');
}

console.log('\n== E9 汇总：22 节全跳过的真机形状 → suspect=true ==');
{
  const list = [];
  for (let i = 0; i < 22; i += 1) {
    list.push({ section: '第 ' + i + ' 节', played: false, by: 'page-video-task-finished', progress: 0.3 + i });
  }
  const s = Ev.summarize(list);
  eq(s.total, 22, '总节数');
  eq(s.played, 0, '一节没播');
  eq(s.platformConfirmed, 0, '也没有可信的「早就完成」');
  eq(s.unverified, 22, '22 节全是未验证');
  eq(s.suspect, true, '★ 必须标记可疑 —— 这正是旧版报「0 错误」的那一轮');
  eq(s.unverifiedSections.length, 20, '样本最多留 20 条（不无限膨胀）');
  const text = Ev.describe(s);
  ok(/未验证 22 节/.test(text), '结论里必须出现「未验证」');
  ok(/不可当作刷课成功/.test(text), '结论必须直说不算成功');
}

console.log('\n== E10 汇总：正常轮次不误报可疑 ==');
{
  const s = Ev.summarize([
    { played: true, by: 'played-here' },
    { played: false, by: 'toc-section-done' },
    { played: false, by: 'taskpoint-unsupported' },
  ]);
  eq(s.played, 1, '真播 1');
  eq(s.platformConfirmed, 1, '平台确认 1');
  eq(s.skippedUnsupported, 1, '不支持 1');
  eq(s.unverified, 0, '无未验证');
  eq(s.suspect, false, '正常轮次不该可疑');
}

console.log('\n== E11 汇总：全是不支持类型 → 不算可疑（已知边界） ==');
{
  const s = Ev.summarize([
    { played: false, by: 'taskpoint-unsupported' },
    { played: false, by: 'taskpoint-unsupported' },
  ]);
  eq(s.suspect, true, '★ 但仍要警惕：一个视频都没播的轮次，即使全是文档，也值得看一眼');
}

console.log('\n== E12 空输入不得炸 ==');
{
  const s = Ev.summarize([]);
  eq(s.total, 0, '空 → 0');
  eq(s.suspect, false, '空轮次不判可疑（还没开始）');
  ok(typeof Ev.describe(null) === 'string', 'describe(null) 返回字符串');
  ok(typeof Ev.describe({}) === 'string', 'describe({}) 返回字符串');
}

console.log('\n== E13 接线：machine 必须真的逐节记账（不能只改纯函数） ==');
{
  const cfg = E.mergeConfig(E.CONFIG, {
    humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseEveryOps: [99, 99], longPauseMs: [1, 1], pollMs: [1, 1] },
  });
  E.humanize.configure(cfg.humanize);
  const adapter = {
    engine: 'fake', url: 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1',
    async navigate() {}, async getCurrentUrl() { return this.url }, async ensureBrowser() { return {} },
    async getFrameDocuments() { return [] }, async evalInFrame() { return null }, async click() { return { mode: 'fake' } },
    async jsClick() { return { ok: true } }, async getText() { return '' }, async getAllCookies() { return null },
    async screenshot() { return '' }, async screenshotClip() { return '' },
  };
  const m = new E.LearnMachine(adapter, cfg);
  eq(Array.isArray(m.outcomes), true, 'machine 初始化就有 outcomes 数组');
  m._currentTitle = '2.1 测试节';
  m._currentChapterIdValue = '555';
  m._maxAdvanceThisSection = 0;
  m._maxProgressThisSection = 0.3;
  m._countSectionOutcome({ by: 'page-video-task-finished', note: '假绿' });
  eq(m.outcomes.length, 1, '记了一条');
  eq(m.outcomes[0].by, 'page-video-task-finished', '带出依据');
  eq(m.outcomes[0].tier, Ev.TIER.PLATFORM_DOM, '带出证据等级');
  eq(m.counters.sectionsSkipped, 1, '计数没被破坏（向后兼容）');

  const sum = m.summary();
  eq(sum.suspect, true, '单节假绿 → 可疑');
  eq(sum.unverified, 1, '算未验证');
}

console.log('\n== E14 接线：正常停止但结果可疑 → 不许再算「正常结束」 ==');
{
  const cfg = E.mergeConfig(E.CONFIG, { humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseEveryOps: [99, 99], longPauseMs: [1, 1], pollMs: [1, 1] } });
  E.humanize.configure(cfg.humanize);
  const adapter = {
    engine: 'fake', url: 'x', async navigate() {}, async getCurrentUrl() { return this.url }, async ensureBrowser() { return {} },
    async getFrameDocuments() { return [] }, async evalInFrame() { return null }, async click() { return { mode: 'fake' } },
    async jsClick() { return { ok: true } }, async getText() { return '' }, async getAllCookies() { return null },
    async screenshot() { return '' }, async screenshotClip() { return '' },
  };
  const m = new E.LearnMachine(adapter, cfg);
  m.outcomes = [{ section: 's', played: false, by: 'page-video-task-finished', progress: 1 }];
  m.stop('toc_end_reached');
  eq(m.suspectResult, true, '打上 suspectResult');
  eq(m.stoppedNormally, false, '★ 不再算正常结束（这是「不许报成功」的硬闸）');
}

console.log('\n== E15 接线：真的播完了 → 正常结束，不受影响 ==');
{
  const cfg = E.mergeConfig(E.CONFIG, { humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseEveryOps: [99, 99], longPauseMs: [1, 1], pollMs: [1, 1] } });
  E.humanize.configure(cfg.humanize);
  const adapter = {
    engine: 'fake', url: 'x', async navigate() {}, async getCurrentUrl() { return this.url }, async ensureBrowser() { return {} },
    async getFrameDocuments() { return [] }, async evalInFrame() { return null }, async click() { return { mode: 'fake' } },
    async jsClick() { return { ok: true } }, async getText() { return '' }, async getAllCookies() { return null },
    async screenshot() { return '' }, async screenshotClip() { return '' },
  };
  const m = new E.LearnMachine(adapter, cfg);
  m.outcomes = [{ section: 's', played: true, by: 'played-here' }];
  m.stop('toc_end_reached');
  eq(m.suspectResult, undefined, '不标记可疑');
  eq(m.stoppedNormally, true, '仍是正常结束');
}

console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
process.exit(0);
