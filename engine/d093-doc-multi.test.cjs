#!/usr/bin/env node
/* ============================================================================
 * d093-doc-multi.test.cjs — 同一节多份 PDF：一份一对，不再只做第一份（D-093）
 * ============================================================================
 *
 * 【这一组用**真实执行**验证，不是读源码正则】
 *   造一个假 adapter，模拟真机 2.3 节的形状：
 *     · cards frame 里有 4 个任务点（2 个 pdf 外壳 + 1 个 pdf + video）
 *     · 两个阅读器：pan-yz…/file_<oid1>（sh 14099）、pan-yz…/file_<oid2>（sh 3612）
 *   然后真的调 machine._ensureDocTasksDone()，断言：
 *     · 两个 objectid **各自被点开一次**（以前只有 [0] 会被点）
 *     · 滚动落在**各自的**阅读器帧上（以前是全 frame 无差别滚，滚了也证明不了第二份被打开）
 *     · 平台只让其中一份变绿时，下一拍只处理剩下那一份（不是「全有或全无」）
 *     · 两份都绿 → 返回 null（没有文档欠账，允许切节）
 *
 * 【修复前的实测形状（交接文档记录）】
 *   idx 2: pdf finished:false  ← 永远卡在这
 *   pan-yz…/file_6b3d… sh 14099 / pan-yz…/file_81c3… sh 3612
 *   两个帧存在，但代码只滚「所有匹配 frame」，且只点 pendingObjectIds[0]
 *   → 5 次尝试后 stop('doc_task_unfinished')，后面的文档一次都没试过。
 * ==========================================================================*/
'use strict';

const path = require('node:path');
const { LearnMachine } = require(path.join(__dirname, 'src', 'learn', 'machine.js'));
const { CONFIG, mergeConfig } = require(path.join(__dirname, 'src', 'core', 'config.js'));

const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

const CID = '1204559784';
const OID1 = '6b3d29972113f66fe9726f3fc2a89821';
const OID2 = '81c382da98fd5272c0ccb0793a3e894f';
const CARDS = 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?knowledgeid=' + CID;
const READER1 = 'https://pan-yz.chaoxing.com/screen/v2/file_' + OID1;
const READER2 = 'https://pan-yz.chaoxing.com/screen/v2/file_' + OID2;
const VIDEO = '310853208b1abd4a2653fdbabd8edbaf';

/** 造一节「2 份 pdf + 1 个已完成视频」的状态与假 adapter。 */
function scene(opts) {
  const o = opts || {};
  const state = {
    frames: [
      { frameId: 'cards', url: CARDS, isTop: false },
      ...(o.noReader2 ? [{ frameId: 'reader1', url: READER1 }] : [
        { frameId: 'reader1', url: READER1 },
        { frameId: 'reader2', url: READER2 },
      ]),
    ],
    clicks: [],          /* 被点开的 objectid 顺序 */
    scrolled: [],        /* 被滚动的 frameId 顺序 */
    done: Object.assign({ [OID1]: false, [OID2]: false }, o.done || {}),
  };
  const tasks = [
    { kind: 'ppt', finished: state.done[OID1], objectid: OID1, frameUrl: CARDS },
    { kind: 'ppt', finished: state.done[OID2], objectid: OID2, frameUrl: CARDS },
    { kind: 'video', finished: true, objectid: VIDEO, frameUrl: CARDS },
  ];
  const adapter = {
    engine: 'fake',
    async getFrameDocuments() {
      /* 已完成的文档不再挂阅读器：模拟平台把该帧收掉 */
      return state.frames.filter((f) => {
        if (f.frameId === 'reader1') return state.done[OID1] !== true;
        if (f.frameId === 'reader2') return state.done[OID2] !== true;
        return true;
      });
    },
    async evalInFrame(fid, expr) {
      if (fid === 'cards') {
        const m = /var oid = "([^"]*)"/.exec(String(expr));
        const oid = m ? m[1] : '';
        state.clicks.push(oid);
        if (!oid) return { ok: false, reason: 'no-pending-doc-node' };
        return { ok: true, clicked: ['click-a'], iframeSrc: '/ananas/modules/pdf/index.html' };
      }
      state.scrolled.push(fid);
      return { acted: ['html:0->14109'], atBottom: true, scrollTop: 14109, scrollHeight: 14109 };
    },
  };
  const cfg = mergeConfig(CONFIG, { safety: { docTaskMaxTries: 5, docTaskRetryGapMs: 0 } });
  const m = new LearnMachine(adapter, cfg);
  m._currentTitle = '2.3 开创新时代中国特色社会主义新局面';
  m._currentChapterIdValue = CID;
  m._lastCurIdx = 0;
  m._lastInventory = { tasks };
  const st = { toc: { items: [{ chapterId: CID, title: m._currentTitle, current: true }] }, frames: state.frames };
  return { m, state, tasks, st, cfg };
}

/** 隔拍再调一次：把节流时间戳清零（GAP 最小 12000ms，测试不能真等 12 秒） */
async function again(m, st) { m._docAt = 0; return m._ensureDocTasksDone(st); }

(async () => {
  console.log('\n== M1 两份都没做：两份都要被点开、各自滚自己的阅读器 ==');
  {
    const { m, state, st } = scene();
    const r = await m._ensureDocTasksDone(st);
    ok(r && r.outcome === 'DOC_TASK_PROGRESS', '本拍动过手（DOC_TASK_PROGRESS）', r && r.outcome);
    eq(r.targets, 2, '★ 认出 2 份待做文档（修复前只有 1 份会被处理）');
    eq(r.openedNow, 2, '★ 两份都被点开');
    eq(state.clicks.join(','), [OID1, OID2].join(','), '★ 点开顺序 = 两份的 objectid（不是只点第一个）');
    eq(state.scrolled.join(','), 'reader1,reader2', '★ 各自滚自己的阅读器帧（配对成功）');
    eq(r.scrolled, 2, '报告滚了 2 个容器动作组');
    eq(r.atBottom, 2, '两个阅读器都到过底部');
    eq(r.unmatched, 0, '没有「找不到对应阅读器」的情况');
  }

  console.log('\n== M2 平台只认了一份：下一拍只处理剩下的那一份 ==');
  {
    const { m, state, tasks, st } = scene();
    await m._ensureDocTasksDone(st);
    /* 模拟平台把第一份记账了 */
    tasks[0].finished = true;
    state.done[OID1] = true;
    state.clicks.length = 0;
    state.scrolled.length = 0;
    const r = await again(m, st);
    ok(r && r.outcome === 'DOC_TASK_PROGRESS', '仍在推进（不是全有或全无）');
    eq(r.targets, 1, '★ 只剩 1 份欠账');
    eq(state.clicks.length, 0, '★ 两份都已打开过 → 本拍不必再点（更不会回头去点已绿的）');
    ok(state.scrolled.indexOf('reader2') >= 0, '★ 滚的是第二份的阅读器');
    ok(state.scrolled.indexOf('reader1') < 0, '不再白滚已完成的阅读器（帧也已被收掉）');
  }

  console.log('\n== M3 两份都绿了：返回 null（允许切节） ==');
  {
    const { m, tasks, state, st } = scene();
    await m._ensureDocTasksDone(st);
    tasks[0].finished = true; tasks[1].finished = true;
    state.done[OID1] = true; state.done[OID2] = true;
    const r = await m._ensureDocTasksDone(st);
    eq(r, null, '★ 没有文档欠账 → 返回 null，调用方可以切节');
  }

  console.log('\n== M4 滚动上限：同一份最多滚 2 次，不会把页面滚上千次 ==');
  {
    const { m, state, st } = scene();
    await m._ensureDocTasksDone(st);       /* 第 1 轮：打开 + 各滚 1 次 */
    const afterFirst = state.scrolled.length;
    await again(m, st);                    /* 第 2 轮：再各滚 1 次（凑满 2） */
    const afterSecond = state.scrolled.length;
    const r3 = await again(m, st);         /* 第 3 轮：已经滚满，没得滚 */
    eq(afterFirst, 2, '第 1 轮各滚 1 次');
    eq(afterSecond, 4, '第 2 轮各补 1 次');
    ok(r3 && r3.outcome === 'DOC_SCROLL_NOOP', '★ 滚满后如实报「这轮没滚动」，不假装成功', r3 && r3.outcome);
    eq(state.scrolled.length, 4, '总量封顶（不会无限滚）');
  }

  console.log('\n== M5 阅读器帧不在：如实记 unmatched，并现点现滚 ==');
  {
    const { m, state, st } = scene({ noReader2: true });
    state.frames = state.frames.filter((f) => f.frameId !== 'reader2').concat([]);
    const r = await m._ensureDocTasksDone(st);
    ok(r && r.outcome === 'DOC_TASK_PROGRESS', '仍在推进');
    ok(r.unmatched >= 1, '★ 找不到第二份的阅读器 → 记 unmatched（不静默当成做完）', r.unmatched);
    eq(state.clicks.filter((o) => o === OID1).length, 1, '第一份只点一次');
    eq(state.clicks.filter((o) => o === OID2).length, 2, '★ 第二份：开头点一次 + 帧不在时现点一次（现点现滚兜底）');
  }

  console.log('\n== M6 次数用尽 → 明确停机并说清是哪几份（不许静默跳过） ==');
  {
    const { m, st } = scene();
    m.cfg.safety.docTaskMaxTries = 2;
    await m._ensureDocTasksDone(st);
    await again(m, st);
    const r = await again(m, st);
    eq(m.stopReason, 'doc_task_unfinished', '★ 到上限后停机，停机码明确', m.stopReason);
    eq(r.outcome, 'STOPPED', '本拍返回 STOPPED');
  }

  console.log('\n== M7 上一节的任务点不许串进这一节 ==');
  {
    const { m, tasks, st } = scene();
    /* 造一个属于别的 knowledgeid 的待做 ppt —— 必须被过滤掉 */
    tasks.push({ kind: 'ppt', finished: false, objectid: 'foreign-oid-0001', frameUrl: 'https://x/chaoxing.com/knowledge/cards?knowledgeid=999' });
    const r = await m._ensureDocTasksDone(st);
    eq(r.targets, 2, '★ 只有本节的 2 份，外节那份没被处理');
    eq(m._docPendingTargets(st, m._sectionTaskDone(st)).length, 2, '清单里也只有本节的');
  }

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('测试自身异常:', (e && e.stack) || e); process.exit(1); });
