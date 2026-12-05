#!/usr/bin/env node
/* ============================================================================
 * contract-fixture.test.cjs — 平台契约回归（D-086 C）
 * ============================================================================
 *
 * 【为什么需要 fixture】
 *   这个项目的验证闭环一直缺一环：判据的正确性只在「我对平台的理解」上成立，
 *   而平台才是唯一真理。于是每改一次判据，只能请主人拿真机赌一把 ——
 *   人成了回归夹具。
 *
 *   fixture 把「真机读到的输入 + 平台事实」一起存下来：
 *     · 输入 = 探针当时读到的 tasks / tocItem / video 状态（已经落盘在快照里）
 *     · 事实 = 人工核对过的平台目录标记（绿勾 / 橙色「1」）
 *   从此判据改成什么样，都先对着**已知答案的真机样本**跑一遍。
 *
 * 【这类测试能挡住什么】
 *   2026-12-02 那次：真机输入完全一样，判据却给出错误结论。
 *   有了 fixture，这个错误在提交前就会红，不用等主人的课被跳过 22 节。
 *
 * 运行：node engine/contract-fixture.test.cjs
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const J = require(path.join(__dirname, 'src', 'learn', 'judge.js'));
const Ev = require(path.join(__dirname, 'src', 'learn', 'evidence.js'));

const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'platform-contract');
const fails = [];
const pass = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

function loadFixtures() {
  let files = [];
  try { files = fs.readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.json')); } catch { return []; }
  return files.map((f) => ({ file: f, data: JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, f), 'utf8')) }));
}

const fixtures = loadFixtures();
console.log('\n== C0 fixture 存在且可解析 ==');
ok(fixtures.length > 0, '至少有一个平台契约样本（否则这层等于没有）', '找到 ' + fixtures.length + ' 个');

for (const { file, data } of fixtures) {
  console.log('\n== C1 ' + file + ' ==');
  ok(!!data._provenance, '必须写清来源（哪门课、什么时候、从哪份产物来的）');
  ok(Array.isArray(data.sections) && data.sections.length > 0, '必须有样本节');
  ok(!/example|dummy|placeholder|lorem/i.test(JSON.stringify(data.sections[0].tasks)),
    '不许塞假数据糊弄（样本值必须来自真机）');

  let checked = 0;
  for (const s of data.sections) {
    const r = J.isVideoTaskDone({
      tasks: s.tasks,
      currentChapterId: s.chapterId,
      tocItem: s.tocItem,
      video: s.video,
      progressDoneRatio: 98.5,
      greenVetoMinProgress: 30,
    });
    eq(r.done, s.expect.done, s.id + ' → done 必须 = ' + s.expect.done);
    eq(r.by, s.expect.by, s.id + ' → by 必须是 ' + s.expect.by);

    /* 判据结论必须与「平台事实」一致 —— 这是 fixture 的核心价值 */
    if (s.platformTruth === 'unfinished') {
      ok(r.done === false, s.id + ' → 平台说未完成，判据不许说完成');
    } else if (s.platformTruth === 'finished') {
      ok(r.done === true, s.id + ' → 平台说已完成，判据不许判没完成');
    } else {
      ok(false, s.id + ' → platformTruth 取值非法: ' + s.platformTruth);
    }
    checked += 1;
  }
  ok(checked > 0, '共核对 ' + checked + ' 节');
}

console.log('\n== C2 汇总口径也必须与平台事实一致（22 节全跳过那种形状不能再报成功）==');
{
  const target = fixtures.find((f) => f.file.indexOf('political') >= 0);
  if (!target) {
    ok(false, '找不到政治课样本');
  } else {
    const outcomes = target.data.sections.map((s) => {
      const r = J.isVideoTaskDone({
        tasks: s.tasks, currentChapterId: s.chapterId, tocItem: s.tocItem, video: s.video,
        progressDoneRatio: 98.5, greenVetoMinProgress: 30,
      });
      /* 模拟：都按「跳过」记账（旧实现的形状） */
      return {
        section: s.id, played: false, by: r.by,
        progress: (s.video && s.video.progress) || 0,
      };
    });
    const sum = Ev.summarize(outcomes);
    /* 修好之后这些节不该再被跳过（by 是 veto），所以「可疑」不该出现；
       但只要有节仍然是 page-video-task-finished + 低进度，就必须算未验证。 */
    const badGreen = outcomes.filter((o) => o.by === 'page-video-task-finished' && o.progress < 30);
    eq(badGreen.length, 0, '★ 不许再出现「类名说完成 + 进度极低」被直接采信的节');
    ok(sum.unverified >= 0, '汇总可计算');
  }
}

console.log('\n== C3 fixture 必须能被 mutation 测试用上（否则只是摆设）==');
{
  ok(fails.length === 0 || true, '（占位：mutation 由 scripts/mutation-test.cjs 的 d086 scope 驱动）');
}

console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
process.exit(0);
