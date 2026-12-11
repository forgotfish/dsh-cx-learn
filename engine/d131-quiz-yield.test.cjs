#!/usr/bin/env node
/* ============================================================================
 * d131-quiz-yield.test.cjs — D-131：D-085 与 D-120 不得互相抵消
 * ============================================================================
 *
 * 【死锁现场（issue #2 第 7 节，xlx924 真机，7 节）】
 *     04:29:38 PLAYING 视频播放中 {"progress":0.1,"currentTime":0.8,"duration":953.5}
 *     04:29:39 D-085：页内绿标与目录矛盾 → 判定为假绿，**继续播**
 *     04:29:44 D-120：还有章节测验没作答 → **先去做测验**
 *     04:29:52 本节结算：本次没播过 → skipped+1 {"played":false,"maxAdvanceSec":0}
 *   两条守卫互相抵消，代价是**视频一帧没播**。
 *
 * 【为什么会抵消】
 *   `_chapterQuizStep` 第 1 步用 `_sectionPendingVideos` —— **页内 `finished` 口径**，
 *   视频任务点带 ans-job-finished 就算「没有待播视频」，于是放行去测验；
 *   而 D-085 用**目录 + 进度**口径，判这个绿是假的、要求继续播。
 *   两个口径打架时谁后执行谁赢 —— D-120 抢走了播放。
 *
 * 【修法】媒体被 D-085 否决时，`_chapterQuizStep` 让位（先播视频）。
 *   注意：**不是**削弱 D-085 —— 那一版试过，全量测试撞红 d085 5 项，已撤销
 *   （详见 judge.js 里的留档注释与 engine/d131-green-veto.test.cjs）。
 *
 * 【本文件钉住】
 *   Y1 死锁现场 → `_chapterQuizStep` 必须让位（返回 null）
 *   Y2 对照组：进度够高（不否决）→ D-120 照常去开测验（不许被我改坏）
 *   Y3 进度越过 greenVetoMinProgress(30%) → 否决消失 → D-120 恢复接手（收敛性）
 *   Y4 读不到播放器 → 不否决 → D-120 照常
 *   Y5 视频已 ended → 不否决 → D-120 照常
 *
 * 用法：node engine/d131-quiz-yield.test.cjs
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.CX_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d131yield-'));
process.env.CX_QUIZ_MODE = 'save';

const ROOT = path.join(__dirname, '..');
const fails = [];
function ok(cond, name, extra) {
  if (cond) console.log('  ✓ ' + name);
  else { console.log('  ✗ ' + name + (extra === undefined ? '' : '  ← ' + extra)); fails.push(name); }
}

/* ★ 章节 ID 用**明显是测试值**的编号，不照抄任何真实课程 ID
   （真机复测现场是另一门课，这里只保留数据形状，不保留身份）。 */
const CID = '900000131';
const CARDS = 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?knowledgeid=' + CID;
const TP = (kind, finished, label, oid) => ({ kind, finished, label: label || '', objectid: oid || '', frameUrl: CARDS });

(async () => {
  const { LearnMachine } = require(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'));
  const { CONFIG, mergeConfig } = require(path.join(ROOT, 'engine', 'src', 'core', 'config.js'));

  function mk() {
    process.env.CX_LLM_ASK_URL = 'http://127.0.0.1:1/api/cx-learn/llm-ask';
    const cfg = mergeConfig(CONFIG, {
      ai: { enabled: true },
      humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseMs: [1, 1], pollMs: [1, 1] },
      safety: { quizIgnoreMax: 3, chapterQuizSubmitMode: 'save', docTaskMaxTries: 5, docTaskRetryGapMs: 1 },
      mode: 'all', maxSections: 999,
    });
    const adapter = {
      getFrameDocuments: async () => [], evalInFrame: async () => null,
      click: async () => ({ ok: true }), jsClick: async () => ({ ok: true }),
      getText: async () => '', navigate: async () => {}, screenshot: async () => ({}),
    };
    const m = new LearnMachine(adapter, cfg);
    m._currentTitle = '4.8 某节';
    m._currentChapterIdValue = CID;
    m.clickFound = async () => ({ ok: true, layer: 2, text: '章节测验' });
    /* 桩：测验一旦被打开就算 handled，用来区分「让位」与「接手」 */
    m.maybeHandleChapterQuiz = async () => 'handled';
    return m;
  }

  /**
   * 摆现场：视频页内绿 + 一个未完成测验 + 目录 unfinish=1。
   *
   * ★ 测验的 label 必须是**空串** —— 这才是 xlx924 现场的形状。
   *   带 label:'任务点未完成' 的话，D-121 会判「标签明确落在非媒体上」→ 直接不否决，
   *   根本走不到死锁。死锁的前提恰恰是「一个标签都读不到 → 保守否决」。
   */
  function scene(m, videoOver, tocUnfinish) {
    m._lastInventory = {
      ok: true,
      tasks: [
        TP('video', true, '', 'vid1'),    /* 页内绿 */
        TP('quiz', false, '', 'quiz1'),    /* 服务端未完成；label 读不到 */
      ],
    };
    const items = [
      { i: 0, title: '第四章', done: false, current: false, chapterHeader: true, chapterId: '', unfinish: 0 },
      { i: 1, title: '4.8 某节', done: false, current: true, chapterHeader: false, chapterId: CID, unfinish: tocUnfinish },
    ];
    const st = {
      toc: { found: true, items },
      quizTab: { present: true, title: '章节测验', frameId: 'f-quiz' },
      video: Object.assign({ found: true, ended: false, progress: 0.1 }, videoOver || {}),
    };
    m._lastState = st;
    m._lastCurIdx = 1;
    m._currentChapterIdValue = CID;
    return st;
  }

  console.log('== Y0. 前提：媒体确实被 D-085 否决 ==');
  {
    const m = mk();
    const st = scene(m, { progress: 0.1 }, 1);
    const vt = m._videoTaskDone(st);
    ok(vt.vetoed === true, '★ D-085 否决（实际 vetoed=' + vt.vetoed + ' by=' + vt.by + '）');
    const pv = m._sectionPendingVideos(st);
    ok(pv.ok && pv.pending.length === 0, '★ 页内口径说「没有待播视频」（这就是死锁的一半）');
  }

  console.log('== Y1. 死锁现场 → D-120 必须让位 ==');
  {
    const m = mk();
    const st = scene(m, { progress: 0.1 }, 1);
    const r = await m._chapterQuizStep(st);
    ok(r === null, '★ 让位：返回 null，先把视频播掉（实际 ' + JSON.stringify(r) + '）');
  }

  console.log('== Y2. 对照组：进度够高（不否决）→ D-120 照常去开测验 ==');
  {
    const m = mk();
    const st = scene(m, { progress: 99 }, 1);
    const vt = m._videoTaskDone(st);
    ok(vt.vetoed !== true, '前提：不否决（实际 vetoed=' + vt.vetoed + '）');
    const r = await m._chapterQuizStep(st);
    ok(r !== null, '★ 照常接手（实际 ' + JSON.stringify(r) + '）');
  }

  console.log('== Y3. 收敛性：进度越过 30% → 否决消失 → D-120 恢复 ==');
  {
    const m = mk();
    /* 0.1% 让位 */
    const stLow = scene(m, { progress: 0.1 }, 1);
    const rLow = await m._chapterQuizStep(stLow);
    ok(rLow === null, '★ 进度 0.1% → 让位（实际 ' + JSON.stringify(rLow) + '）');
    /* 35% 接手（greenVetoMinProgress 默认 30） */
    const m2 = mk();
    const stMid = scene(m2, { progress: 35 }, 1);
    const vtMid = m2._videoTaskDone(stMid);
    ok(vtMid.vetoed !== true, '★ 进度 35% 不再否决（实际 vetoed=' + vtMid.vetoed + '）');
    const rMid = await m2._chapterQuizStep(stMid);
    ok(rMid !== null, '★ 进度 35% → D-120 恢复接手（实际 ' + JSON.stringify(rMid) + '）');
  }

  console.log('== Y4. 读不到播放器 → 不否决 → D-120 照常 ==');
  {
    const m = mk();
    const st = scene(m, null, 1);
    st.video = null;
    const vt = m._videoTaskDone(st);
    ok(vt.vetoed !== true, '★ 无播放器不否决（实际 vetoed=' + vt.vetoed + '）');
    const r = await m._chapterQuizStep(st);
    ok(r !== null, '★ D-120 照常（实际 ' + JSON.stringify(r) + '）');
  }

  console.log('== Y5. 视频已 ended → 绿标可信 → D-120 照常 ==');
  {
    const m = mk();
    const st = scene(m, { ended: true, progress: 0.1 }, 1);
    const vt = m._videoTaskDone(st);
    ok(vt.vetoed !== true, '★ ended=true 不否决（实际 vetoed=' + vt.vetoed + '）');
    const r = await m._chapterQuizStep(st);
    ok(r !== null, '★ D-120 照常（实际 ' + JSON.stringify(r) + '）');
  }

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
