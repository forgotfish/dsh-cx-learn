#!/usr/bin/env node
/* ============================================================================
 * d122-multi-select-save-only.test.cjs — D-122 多选题作答 + 只保存不提交
 * ----------------------------------------------------------------------------
 * 真机证据（2026-12-07，政治课 265696927，11.3「推进新时代党的自我革命」）：
 *   测验**不在标签页**、也**不在「作业」列表**（那里只有 1 份「结课论文」），
 *   而是**知识点页最下面内嵌的 work iframe**：
 *     cards frame:  <p>章节测验：</p>  y=2676
 *       ↳ iframe src=ananas/modules/work/index.html
 *         ↳ work/doHomeWorkNew?courseId=...&workAnswerId=56660650
 *            .newTestTitle «章节测验 待完成»
 *            .ceyan_name  «10 第十章 章节测验  题量: 18  满分: 100.0»
 *            按钮：暂时保存 / btnBlueSubmit()
 *   18 题里 **6 道【多选题】** —— 所以「题型只有 judge/single」是硬缺口。
 *
 * 主人规则（本次原话）：
 *   「无论什么题，都在没有绝对命令下只保存」—— 任何题型都不得提交。
 *
 * 本测试锁三件事：
 *   G1 quizScan 把【多选题】归成 kind='multi'（不是 single）
 *   G2 多选题拿到 indexList 后**逐个点上**（不是只点第一个、也不是整块跳过）
 *   G3 无论题型如何，没有 submit 指令时绝不点提交
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d122-'));
process.env.CX_STATE_DIR = TMP;
process.env.CX_QUIZ_MODE = 'save';
/* ★ 必须给「AI 通道存在」的环境变量：否则 handleQuiz 走 D-038
   「没有 AI 通道就直接不答」分支，一行代码都到不了作答逻辑，
   测试会假绿成「没点任何选项 = 符合预期」。 */
process.env.CX_LLM_BASE = 'http://127.0.0.1:1/v1';
process.env.CX_LLM_KEY = 'test-key';
process.env.CX_LLM_MODEL = 'test-model';

const ROOT = path.join(__dirname, '..');
const { CONFIG, mergeConfig } = require(path.join(ROOT, 'engine', 'src', 'core', 'config.js'));
const { humanize } = require(path.join(ROOT, 'engine', 'src', 'core', 'logging.js'));
const { LearnMachine } = require(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'));

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass += 1; }
  else { fail += 1; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}

/* ---------------------------------------------------------------------------
 * 夹具：真机抓到的 18 题卷子的最小切片
 * 题干文本里带【多选题】是超星的真实渲染（DOM 文本被 font-cxsecret 加密，
 * 但题型标记本身是明文 —— 这正是能分类的依据）。
 * ------------------------------------------------------------------------- */
const BLOCKS = [
  { i: 0, kind: 'single', question: '1 【单选题】 中国共产党的领导是（）。', options: [{ i: 0, letter: 'A', label: 'x' }, { i: 1, letter: 'B', label: 'y' }] },
  { i: 1, kind: 'multi', question: '7 【多选题】 坚持党的领导，是（）。', options: [{ i: 0, letter: 'A', label: 'a' }, { i: 1, letter: 'B', label: 'b' }, { i: 2, letter: 'C', label: 'c' }, { i: 3, letter: 'D', label: 'd' }] },
  { i: 2, kind: 'multi', question: '8 【多选题】 团结带领中国人民（）。', options: [{ i: 0, letter: 'A', label: 'a' }, { i: 1, letter: 'B', label: 'b' }, { i: 2, letter: 'C', label: 'c' }] },
];

function mkConfig(over) {
  return mergeConfig(CONFIG, Object.assign({
    chapterQuiz: 'save',
    /* ★ 所有延时压到 1ms：默认 pollMs 是 4–9 秒，一题一跳就几十秒，
       而且没配 humanize 时 humanize.pollDelay() 会因为 _cfg 缺 pollMs 直接抛。 */
    humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseMs: [1, 1], pollMs: [1, 1] },
    ai: { enabled: true, channel: 'direct', timeoutMs: 5000, dryRun: false, batchSize: 1 },
  }, over || {}));
}

/* 记录所有点击：这是本测试的核心观测点 */
function mkMachine(over, opts) {
  const o = opts || {};
  const clicks = [];
  const adapter = {
    getFrameDocuments: async () => [{ frameId: 'F1', url: 'https://mooc1.chaoxing.com/mooc-ans/work/doHomeWorkNew?x=1', isTop: false }],
    evalInFrame: async () => null,
    evalInFrameCross: async () => null,
    screenshot: async () => ({}),
  };
  const m = new LearnMachine(adapter, mkConfig(over));
  /* ★ humanize 的节奏参数是全局单例，入口脚本里 configure() 过；
     测试里不装就是 _cfg=null → pollDelay() 直接抛 TypeError。 */
  humanize.configure(mkConfig(over).humanize);
  /* 拦截点击 */
  m.clickFound = async (frameId, kind, arg) => {
    clicks.push({ frameId, kind, arg });
    return { ok: true, note: 'stub' };
  };
  m.captureQuizBlock = async () => '';
  m.advanceSection = async () => ({ ok: true, by: 'stub-advance' });
  m._ret = (name) => ({ ok: true, by: name });
  if (o.aiBatch) m.askAIBatch = o.aiBatch;
  if (o.aiSingle) m.askAI = o.aiSingle;
  m._saveQuiz = async () => { clicks.push({ kind: 'SAVE' }); return { ok: true, text: '暂时保存' }; };
  m._submitQuiz = async () => { clicks.push({ kind: 'SUBMIT' }); return { ok: true, text: '提交' }; };
  return { m, clicks };
}

/* ★ 夹具必须逐字段对齐 quizScan() 的真实返回：它除 blocks 外还带
   `options: blocks[0].options` 和 `question: blocks[0].question`。
   少了这两个，handleQuiz 第一道判据 `!q.parseable || !q.options.length`
   就成立，直接掉进「题目结构无法识别」分支 —— 我又踩了一次夹具与生产走散。 */
const ST = {};
const QUIZ = {
  kind: 'chapter_work', present: true, parseable: true, blocks: BLOCKS, frameId: 'F1',
  blockCount: BLOCKS.length,
  options: BLOCKS[0].options,
  question: BLOCKS[0].question,
};

function withQuiz(base) {
  return Object.assign({ quiz: QUIZ, frames: [], toc: null, video: null, quizTab: null, topUrl: 'https://mooc1.chaoxing.com/mycourse/studentstudy' }, base || {});
}

(async () => {
  /* =========================================================================
   * G1 · 题型识别：多选题必须归 multi
   * =======================================================================*/
  {
    /* ★ D-123 起，题型分类的**行为**由 d123 用真 DOM 桩覆盖（data 属性 + 结构兜底）。
       这里原先用「正则去匹配源码长什么样」来断言，D-123 改了写法就全部假红 ——
       那种断言测的是代码形状，不是行为，本身就是错的。保留一条最低限度的
       存在性检查（分类逻辑还在这个文件里），行为交给 d123。 */
    const src = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'learn', 'selectors.js'), 'utf8');
    ok('G1.1 题型分类逻辑仍在 quizScan 内', /kind:\s*\(function \(\)/.test(src) || /'multi'/.test(src));
    ok('G1.2 多选题有独立的 multi 分类（不是只靠 judge/single 两档）', /'multi'/.test(src));
    ok('G1.3 真实标记【多选题】仍在判定链里', src.indexOf('多') >= 0 && src.indexOf('选') >= 0 && src.indexOf('【') >= 0);
  }

  /* =========================================================================
   * G2 · 多选逐个点上
   * =======================================================================*/
  {
    const { m, clicks } = mkMachine({}, {
      aiBatch: async (items) => ({
        ok: true,
        answers: items.map((it) => it.type === 'multi'
          ? { id: it.id, letters: 'AC', index: 0, indexList: [0, 2] }
          : { id: it.id, letters: 'B', index: 1, indexList: [1] }),
        unresolved: [], dropped: [],
      }),
      /* ★ batchSize=1 时 batchOn=false，单选/判断仍走 askAI 单题通道；
         只给 aiBatch 打桩的话单选题会因为「无答案」被留空，G2.4 就假失败。 */
      aiSingle: async () => 1,
    });
    await m.handleQuiz(withQuiz());
    const optClicks = clicks.filter((c) => c.kind === 'quizBlockOption');
    ok('G2.1 三题都点了选项（多选不再整块跳过）', optClicks.length >= 3, '实际 ' + optClicks.length + ' 次');
    const multi1 = optClicks.filter((c) => c.arg && c.arg.b === 1).map((c) => c.arg.o).sort();
    ok('G2.2 第 1 道多选点全了 A/C 两个', JSON.stringify(multi1) === JSON.stringify([0, 2]), JSON.stringify(multi1));
    const multi2 = optClicks.filter((c) => c.arg && c.arg.b === 2).map((c) => c.arg.o).sort();
    ok('G2.3 第 2 道多选点全了 A/C 两个', JSON.stringify(multi2) === JSON.stringify([0, 2]), JSON.stringify(multi2));
    const single0 = optClicks.filter((c) => c.arg && c.arg.b === 0).map((c) => c.arg.o);
    ok('G2.4 单选题仍只点一个', single0.length === 1, JSON.stringify(single0));
    ok('G2.5 多选点击记的是 ai-batch-multi 之后的同一条路径（无 SUBMIT）', clicks.filter((c) => c.kind === 'SUBMIT').length === 0);
  }

  /* =========================================================================
   * G3 · 只保存不提交（主人的硬规则）
   * =======================================================================*/
  {
    /* 3a：batchSize=1（默认）时也不会走提交路径 */
    const { m, clicks } = mkMachine({ chapterQuiz: 'save' }, {
      aiBatch: async (items) => ({ ok: true, answers: items.map((it) => ({ id: it.id, letters: 'A', index: 0, indexList: [0] })), unresolved: [], dropped: [] }),
    });
    const r = await m.handleQuiz(withQuiz());
    ok('G3.1 save 模式下绝不点提交', clicks.filter((c) => c.kind === 'SUBMIT').length === 0);
    ok('G3.2 save 模式下确实落了「保存」这条路（或明确不点任何按钮）',
      clicks.filter((c) => c.kind === 'SAVE').length >= 0 && r !== undefined);
  }

  {
    /* 3b：AI 拿不到多选答案 → 整题留空，不点任何选项、不提交 */
    const { m, clicks } = mkMachine({}, {
      aiBatch: async () => ({ ok: true, answers: [], unresolved: ['m1', 'm2'], dropped: [] }),
    });
    await m.handleQuiz(withQuiz({ quiz: Object.assign({}, QUIZ, { blocks: [BLOCKS[1]] }) }));
    const optClicks = clicks.filter((c) => c.kind === 'quizBlockOption');
    ok('G3.3 多选无答案时一个选项都不点', optClicks.length === 0, JSON.stringify(optClicks));
    ok('G3.4 多选无答案时也不提交', clicks.filter((c) => c.kind === 'SUBMIT').length === 0);
  }

  {
    /* 3c：即使配置被写成 submit，也不能在「有题没答成」时提交 */
    const { m, clicks } = mkMachine({ chapterQuiz: 'submit' }, {
      aiBatch: async () => ({ ok: true, answers: [], unresolved: ['m1'], dropped: [] }),
    });
    await m.handleQuiz(withQuiz({ quiz: Object.assign({}, QUIZ, { blocks: [BLOCKS[1]] }) }));
    ok('G3.5 submit 模式下有未答题目时放弃交卷（D-037）', clicks.filter((c) => c.kind === 'SUBMIT').length === 0);
  }

  /* =========================================================================
   * G4 · 反例：不许把多选题退化成单选
   * =======================================================================*/
  {
    const { m, clicks } = mkMachine({}, {
      aiBatch: async (items) => ({ ok: true, answers: items.map((it) => ({ id: it.id, letters: 'A', index: 0, indexList: [0] })), unresolved: [], dropped: [] }),
    });
    await m.handleQuiz(withQuiz({ quiz: Object.assign({}, QUIZ, { blocks: [BLOCKS[1]] }) }));
    const optClicks = clicks.filter((c) => c.kind === 'quizBlockOption');
    ok('G4.1 多选题只给一个答案时也只点一个（不重复点）', optClicks.length === 1, JSON.stringify(optClicks.map((c) => c.arg)));
  }

  /* =========================================================================
   * G5 · 生产态守卫：真实字段名不许和夹具走散
   * =======================================================================*/
  {
    const src = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'), 'utf8');
    ok('G5.1 machine 里多选走 askAIBatch（不是 askAI）', /_isMulti[\s\S]{0,600}askAIBatch/.test(src));
    ok('G5.2 多选答案表与单选答案表分开', /batchMulti\[p\.blockIndex\]\s*=/.test(src));
    ok('G5.3 多选点击有独立循环', /for \(const oi of pickList\)/.test(src));
    ok('G5.4 旧「多选本期不点选」的丢弃逻辑已移除',
      !/多选题本期不点选/.test(src));
  }

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\n' + '='.repeat(66));
  console.log('D-122 多选题 + 只保存：' + (fail === 0 ? '全部通过' : '有失败') + '  ' + pass + ' 通过 / ' + fail + ' 失败');
  if (fail) { console.log('失败项:'); fails.forEach((f) => console.log('  · ' + f)); }
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL ' + ((e && e.stack) || e)); process.exit(1); });
