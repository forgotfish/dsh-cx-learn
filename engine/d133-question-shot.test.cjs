#!/usr/bin/env node
/* ============================================================================
 * d133-question-shot.test.cjs —— D-133：待处理题目要展示「明文」（题面截图）
 *
 * 背景：超星章节测验的 DOM 文本是 font-cxsecret 加密字体的**密文**，只有截图
 * 才是明文（也是 AI 直接看到的那张画面）。「待处理题目」面板过去直接显示
 * DOM 文本 → 使用者看到乱码，没法核对。
 *
 * 本测试锁：
 *   1) 传了 shots（base64 PNG）→ 事件记录带 shot 文件名，文件落在
 *      <dirname(CX_QUESTION_FILE)>/question-shots/<id>.png，内容与输入一致；
 *   2) 事件 id 与 questionEventId(kind, question, options) 一致（面板按 id 取图）；
 *   3) 没传截图（旧记录/截图失败）→ 不写 shot 字段、不抛错；
 *   4) 空截图数组 → 不写文件。
 *
 * 用法：node engine/d133-question-shot.test.cjs
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d133-'));
process.env.CX_STATE_DIR = TMP;
process.env.CX_QUESTION_FILE = path.join(TMP, 'questions.jsonl');

const { LearnMachine } = require('./src/learn/machine.js');
const { questionEventId } = require('./src/core/questions.js');

const fails = [];
function ok(cond, name, extra) {
  if (cond) console.log('  \u2713 ' + name);
  else { console.log('  \u2717 ' + name + (extra === undefined ? '' : '  \u2190 ' + extra)); fails.push(name); }
}
function lines() {
  return fs.existsSync(process.env.CX_QUESTION_FILE)
    ? fs.readFileSync(process.env.CX_QUESTION_FILE, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
}

const fake = { _currentTitle: '1.1 测试节', _lastState: { topUrl: 'https://example.invalid/x' } };
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const b64 = png.toString('base64');

(async () => {
  console.log('== 1. 有截图：事件带 shot，文件落盘，id 对得上 ==');
  const shotDir = path.join(TMP, 'question-shots');
  const q1 = {
    present: true, frameId: 'f1', kind: 'chapter_work',
    blocks: [
      { question: '中惻特色', options: [{ i: 0, letter: 'A', label: '甲' }, { i: 1, letter: 'B', label: '乙' }], kind: 'single' },
      { question: '第二题', options: [{ i: 0, letter: 'A', label: '丙' }, { i: 1, letter: 'B', label: '丁' }], kind: 'single' },
    ],
  };
  const ids1 = LearnMachine.prototype.emitDetectedQuestions.call(fake, q1, {
    kind: 'chapter_work', source: 'chapter_work', shots: [b64, ''],
  });
  ok(ids1.length === 2, '两个题块都产出事件 id', ids1.length);
  const recs1 = lines();
  ok(recs1.length === 2, 'JSONL 写了 2 条 question_detected', recs1.length);
  ok(recs1[0].shot === ids1[0] + '.png', '第 1 条带 shot=<id>.png', recs1[0].shot);
  ok(recs1[1].shot === undefined, '没截图的第 2 条不带 shot 字段', JSON.stringify(recs1[1].shot));
  const shotFile = path.join(shotDir, recs1[0].shot || 'missing');
  ok(fs.existsSync(shotFile), '截图文件在 question-shots/ 下', shotFile);
  ok(fs.existsSync(shotFile) && Buffer.compare(fs.readFileSync(shotFile), png) === 0, '文件字节与输入 base64 一致');
  const expectId = questionEventId('chapter_work', '中惻特色', [
    { i: 0, letter: 'A', label: '甲' }, { i: 1, letter: 'B', label: '乙' },
  ]);
  ok(ids1[0] === expectId, '事件 id 与面板取图用的 id 同源（questionEventId）', ids1[0] + ' vs ' + expectId);

  console.log('== 2. 无截图：不写 shot、不抛错 ==');
  const q2 = {
    present: true, frameId: 'f2', kind: 'video_embedded_quiz',
    question: '随堂题题干', options: [{ i: 0, letter: 'A', label: '对' }, { i: 1, letter: 'B', label: '错' }],
  };
  const ids2 = LearnMachine.prototype.emitDetectedQuestions.call(fake, q2, { kind: 'video_embedded_quiz', source: 'video' });
  ok(ids2.length === 1, '无截图也正常产出事件', ids2.length);
  const recs2 = lines();
  ok(recs2.length === 3 && recs2[2].shot === undefined, '无截图的事件不带 shot', JSON.stringify(recs2[2] && recs2[2].shot));

  console.log('== 3. 截图数组为空串：不写文件 ==');
  const q3 = {
    present: true, frameId: 'f3', kind: 'chapter_work',
    blocks: [{ question: '第三题', options: [{ i: 0, letter: 'A', label: 'X' }, { i: 1, letter: 'B', label: 'Y' }], kind: 'single' }],
  };
  const ids3 = LearnMachine.prototype.emitDetectedQuestions.call(fake, q3, { kind: 'chapter_work', source: 'chapter_work', shots: [''] });
  ok(ids3.length === 1, '空串截图也产出事件', ids3.length);
  ok(!fs.existsSync(path.join(shotDir, ids3[0] + '.png')), '空串截图不写 PNG 文件');

  console.log('');
  if (fails.length) {
    console.log('== 失败 ' + fails.length + ' 项 ==');
    fails.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  console.log('== 全部通过 ==');
})().catch((e) => {
  console.error('FATAL ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
