'use strict';

// Run through tick(), the real handlers, advanceSection(), and stop().
// Substitute browser observations, browser I/O and model answers at their boundaries.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

process.env.CX_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-chapter-flow-'));
const { LearnMachine } = require('./src/learn/machine.js');
const { CONFIG } = require('./src/core/config.js');
const { humanize, logger } = require('./src/core/logging.js');
const { scenarios: allScenarios } = require('./fixtures/chapter-flow/incident-scenarios.json');
const requested = process.env.CX_CHAPTER_SCENARIOS;
const scenarioFilter = requested ? new Set(requested.split(',').map((item) => item.trim()).filter(Boolean)) : null;
const scenarios = scenarioFilter ? allScenarios.filter((scene) => scenarioFilter.has(scene.id)) : allScenarios;
if (scenarioFilter && scenarios.length !== scenarioFilter.size) throw new Error('章节场景 ID 未找到');
const cid = '101';
const cardsUrl = 'https://fixture.invalid/knowledge/cards?knowledgeid=' + cid + '&num=0';

function quizState(count) {
  if (!count) return { present: false };
  const options = [{ letter: 'A', label: '选项 A' }, { letter: 'B', label: '选项 B' }];
  return {
    present: true, parseable: true, kind: 'chapter_work', frameId: 'work', options,
    blocks: Array.from({ length: count }, (_, i) => ({ i, kind: 'single', question: '样例题 ' + i, options })),
  };
}

async function flush(t, promise) {
  let done = false;
  let result;
  let error;
  promise.then((value) => { done = true; result = value; }, (err) => { done = true; error = err; });
  for (let i = 0; !done && i < 30; i++) {
    await new Promise(setImmediate);
    if (!done) t.mock.timers.tick(1500);
  }
  assert.ok(done, '决策未在测试时钟预算内返回');
  if (error) throw error;
  return result;
}

for (const scene of scenarios) test(scene.id, async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 0, 1) });
  t.mock.method(humanize, 'quizThink', async () => {});
  t.mock.method(humanize, 'pollDelay', async () => {});
  const messages = [];
  t.mock.method(logger, 'log', (tag, level, message, facts) => messages.push({ tag, level, message, facts }));
  const env = { CX_QUIZ_MODE: scene.policy.quiz, CX_LLM_ASK_URL: '', CX_LLM_MODEL: scene.policy.ai ? 'offline-fixture' : '' };
  const original = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const cfg = {
    ...CONFIG, mode: 'all', maxSections: scene.maxSections || 9,
    safety: { ...CONFIG.safety, quizReachableGraceMs: scene.quizReachableGraceMs || 45000, snapshotOnProblem: false },
    ai: { ...CONFIG.ai, batchSize: 1, dryRun: !!scene.policy.dryRun },
  };
  const clicks = [];
  const documentActions = [];
  const m = new LearnMachine({
    getFrameDocuments: async () => (step.readers || []).map((id) => ({ frameId: id, url: 'https://fixture.invalid/screen/v2/file_' + id })),
    async evalInFrame(frameId, expression) {
      if (frameId === 'cards' && expression === 'document.querySelectorAll(".ans-attach-ct").length') {
        return step.tasks.length;
      }
      if (frameId === 'cards' && expression.includes('var oid = ')) {
        documentActions.push('open');
        return { ok: true };
      }
      if ((step.readers || []).includes(frameId)) {
        if (expression.includes('var acted = 0;')) {
          documentActions.push('read:' + frameId);
          return 1;
        }
        documentActions.push('scroll:' + frameId);
        return { acted: ['html'], atBottom: true };
      }
      return null;
    },
  }, cfg);
  let step;
  let choices;
  let navAttempts = 0;
  const clip = (raw) => raw && { frameId: 'video', found: true, objectid: 'v1', duration: 100, paused: false, readyState: 4, currentTime: raw.progress, ...raw };
  m._currentChapterIdValue = cid;
  m._currentTitle = '样例小节';
  m.gatherState = async () => {
    const video = clip(step.video);
    const st = {
      frames: [{ frameId: 'top', isTop: true }, { frameId: 'cards', url: cardsUrl }],
      human: [], dialogs: [], loginEvidence: [],
      video, quiz: quizState(step.questions),
      quizTab: step.quizTab ? { present: true, frameId: 'top', title: '章节测验' } : { present: false },
      toc: { found: true, frameId: 'top', items: [
        { i: 0, chapterId: cid, current: true, done: step.tocDone ?? step.unfinish === 0, unfinish: step.unfinish, title: '样例小节' },
        ...(scene.next ? [{ i: 1, chapterId: '102', current: false, done: false, unfinish: 1, title: '下一小节' }] : []),
      ] },
    };
    m._lastState = st;
    m._lastInventory = {
      ok: true,
      tasks: step.tasks.map(([kind, finished, label = '', objectid = '', chapterId = cid]) => ({
        kind, finished, label, objectid, frameUrl: 'https://fixture.invalid/knowledge/cards?knowledgeid=' + chapterId + '&num=0',
      })),
    };
    return st;
  };
  m._readCardsInfo = async () => ({ ok: true, cards: scene.multi ? [{ cardid: 'c0', num: 0 }, { cardid: 'c1', num: 1 }] : [] });
  m.clickFound = async (_, action) => {
    clicks.push(action);
    if (action === 'tocItem' && navAttempts++ < (scene.navFailures || 0)) return { ok: false, reason: 'fixture' };
    return { ok: true, text: 'fixture' };
  };
  m.waitLoad = async () => true;
  m.captureQuizBlock = async () => '';
  m.askAI = async () => { assert.ok(choices.length, '夹具缺少一个模型结果'); return choices.shift(); };

  for (const [i, input] of scene.steps.entries()) {
    step = input;
    choices = [...(step.answers || [])];
    if (input.advanceMs) t.mock.timers.tick(input.advanceMs);
    if (input.waitTicks != null) m._waitTicks = input.waitTicks;
    if (input.seedOtherCard) {
      const state = await m.gatherState();
      m._cardCollect = { key: cid, state: 'multi', cards: (await m._readCardsInfo(state)).cards };
      m._cardScan = new Map([['c1', { media: 0, finished: 0 }]]);
    }
    if (input.startVideo) {
      m._markVideoStarted(clip(input.video));
      m._videoEntryDone.set('v1', false);
      m._videoEntryTime.set('v1', 0);
      m._videoEntryPct.set('v1', 0);
    }
    const result = await flush(t, m.tick());
    const actual = {
      outcome: result.outcome,
      /* ★ D-126：waiting 必须一起断言。它是「有意等待」的唯一标记 ——
         run.js 靠它走 maxWaitTicks，而不是 maxConsecutiveFailures*3 的防呆停机。
         少了这条断言，把 WAIT_QUIZ_MOUNT 降级成普通无进展可以一路绿灯，
         真机上却会先被防呆掐死，宽限期根本走不到（M121 就是这么漏的）。 */
      waiting: result.waiting === true,
      stop: m.stopReason,
      completed: m.counters.sectionsCompleted,
      skipped: m.counters.sectionsSkipped,
      by: m.outcomes.at(-1)?.by || null,
      records: m.outcomes.length,
      clicks: clicks.splice(0),
      documentActions: documentActions.splice(0),
      reportedAllAnswered: messages.some(({ message }) => message.includes('测验本轮已全部答完')),
    };
    const details = `场景 ${scene.id}，第 ${i + 1} 拍，输入 ${JSON.stringify(input)}，实际 ${JSON.stringify(actual)}，最近日志 ${JSON.stringify(messages.slice(-6))}`;
    if (process.env.CX_CHAPTER_TRACE === '1') t.diagnostic(details);
    for (const [field, value] of Object.entries(input.expect)) assert.deepEqual(actual[field], value, `${details}，字段 ${field}`);
    messages.length = 0;
  }
});
