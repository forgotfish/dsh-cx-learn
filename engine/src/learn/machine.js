/* ============================================================================
 * engine/src/learn/machine.js — LearnMachine 业务状态机（P0–P4：播放/切节/弹题/跳过/上限）
 * ----------------------------------------------------------------------------
 * 由 engine/chaoxing-autolearn.js 按职责拆出（scripts/split-engine.cjs）。
 * 拆分只做搬运，逻辑与原文件等价；要改行为在本文件内改，并补对应测试。
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { BUS, busEmit, sleep } = require('../core/base.js');
const aiCore = require('../core/ai.js');
const aiProviders = require('../core/ai-providers.js');
const { humanize, logger } = require('../core/logging.js');
const { emitQuestionEvent, questionEventId } = require('../core/questions.js');
const { installProbeExpression } = require('./selectors.js');
const { decideTaskPoint, kindOf, TASK_KIND } = require('./taskpoints.js');
const { isVideoTaskDone, sectionTaskDone, pendingSectionVideos, pickNextSection, pickStart, knowledgeIdOf, scopeTasksToSection } = require('./judge.js');
/* ★ D-086：证据分级与仲裁（tier / classifyOutcome / summarize）。 */
const Evidence = require('./evidence.js');
const { decideSectionHandoff, savedQuizResult, quizOnlyRemainder } = require('./section-decision.js');
/* ★ D-106：落盘前就地脱敏（URL 里的会话票据、路径里的用户名）。
   注意这跟 repro.js 不重复：repro 是**导出时**的白名单投影，
   这里管的是**原始诊断文件本身**——它们明文躺在 .state 里，
   现实中最常见的泄露是有人直接把整个目录打包发出去。 */
const { redactDeep } = require('../core/redact.js');

const DOC_KINDS = ['ppt', 'book', 'document'];

/* ============================================================================
 * outcome → 这一拍的效果（D-111）—— 单一真源
 * ----------------------------------------------------------------------------
 * 修复前：每个 return 各自手写 `progress: true/false`，同一个 outcome 在 74 处
 * 各写一次布尔。D-099 就是这么错的 6 个：判据散在 84 个手写字面量里，
 * 没有任何一处是"错的"，只是**不一致**。
 *
 * 现在：一个 outcome 的效果只在这里声明一次。代码里所有返回都走 _ret()，
 * 找不到登记就直接抛错 —— 新 outcome 不登记就加不上去。
 *
 * 自检（d111-outcome-table.test.cjs）：
 *   · 表里每一条都必须被真实用到（不许留下没用的条目）；
 *   · 代码里每个 outcome 都必须在表里（不许绕过）；
 *   · 表里的 progress/waiting 必须与所有实际返回点一致（不许写岔）。
 * ==========================================================================*/
const OUTCOME_EFFECT = {
  /* ↓ 这两条的 progress 由 waitLoad() 的真实结果决定（调用点显式覆盖），
     表里只登记「默认不算进展」的兜底值，保证未登记即抛错的契约不被绕过。 */
  SECTION_ADVANCED:                { progress: false },
  WAIT_LOAD_TIMEOUT:               { progress: false },
  ALL_DONE:                         { progress: false },
  CARD_NO_TARGET_VIDEO:             { progress: true },
  CARD_SWITCHED:                    { progress: true },
  CARD_SWITCH_SETTLE:               { progress: false, waiting: true },
  CHAPTER_BOUNDARY:                 { progress: false },
  CHAPTER_QUIZ_HANDLED:             { progress: true },
  CHAPTER_QUIZ_OPENED:              { progress: true },
  CHAPTER_QUIZ_PENDING:             { progress: true },
  DIALOG_CLICK_FAIL:                { progress: false },
  DIALOG_DISMISSED:                 { progress: true },
  DOC_SCROLL_NOOP:                  { progress: false },
  DOC_TASK_ERROR:                   { progress: false },
  DOC_TASK_PROGRESS:                { progress: true },
  DOC_TASK_WAITING:                 { progress: false, waiting: true },
  FATAL_STOP:                       { progress: false },
  LIVE_INFO_FAIL:                   { progress: false },
  LIVE_NO_ID:                       { progress: false },
  LIVE_PLAYER_LOST:                 { progress: false },
  LIVE_START_FAIL:                  { progress: false },
  LIVE_TIMEOUT:                     { progress: false },
  LIVE_WAITING:                     { progress: false, waiting: true },
  MAX_SECTIONS:                     { progress: false },
  NEXT_VIDEO:                       { progress: true },
  NEXT_VIDEO_UNSTARTABLE:           { progress: false },
  NON_MEDIA_PROGRESS:               { progress: true },
  NON_MEDIA_WAITING:                { progress: false, waiting: true },
  PLAYING:                          { progress: true },
  QUIZ_ALREADY_HANDLED:             { progress: true },
  QUIZ_ANSWERED:                    { progress: true },
  QUIZ_FILLED_ONLY:                 { progress: true },
  QUIZ_IGNORED:                     { progress: true },
  QUIZ_NONE:                        { progress: false },
  QUIZ_PICK_FAIL:                   { progress: false },
  QUIZ_SAVED_NO_BUTTON:             { progress: true },
  QUIZ_SUBMIT_FAIL:                 { progress: false },
  QUIZ_SUBMIT_SKIPPED_INCOMPLETE:   { progress: true },
  QUIZ_UNCLASSIFIED_IGNORED:        { progress: true },
  RESUMED:                          { progress: true },
  RESUME_FAIL:                      { progress: false },
  RESUME_PENDING:                   { progress: false },
  RISK_CONTROL_RECOVERED:           { progress: true },
  RISK_CONTROL_WAIT:                { progress: false },
  SECTION_STUCK:                    { progress: false },
  SECTION_STUCK_NON_MEDIA:          { progress: false },
  STOPPED:                          { progress: false },
  TASKPOINT_WAIT:                   { progress: true },
  TOC_CLICK_FAIL:                   { progress: false },
  TOC_MISSING:                      { progress: false },
  VIDEO_GONE:                       { progress: false },
  VIDEO_QUIZ_CONTINUED:             { progress: true },
  VIDEO_QUIZ_CORRECT:               { progress: true },
  VIDEO_QUIZ_EXHAUSTED:             { progress: false },
  VIDEO_QUIZ_NONE:                  { progress: false },
  VIDEO_QUIZ_NO_ATTEMPTS:           { progress: false },
  VIDEO_QUIZ_NO_OPTIONS:            { progress: false },
  VIDEO_QUIZ_PASSED:                { progress: true },
  VIDEO_QUIZ_REVIEW_REQUIRED:       { progress: false },
  VIDEO_RELOADED:                   { progress: true },
  VIDEO_STALLED:                    { progress: false },
  VIDEO_UNREACHABLE:                { progress: false },
  WAIT_LOAD:                        { progress: false },
  WAIT_QUIZ_MOUNT:                  { progress: false, waiting: true },
  WAIT_VIDEO_CONFIRM:               { progress: false },
};

/* ============================================================================
 * 本节级状态（D-109）—— 为什么必须是一个对象
 * ----------------------------------------------------------------------------
 * 修复前：「换节要清零」这件事靠**两段手写赋值**维持，散在 advanceSection 里
 * （中间还隔着 `_waitTarget`），一共 38 个字段。这带来两个必然结果：
 *
 *   1. **忘记清零是常态**，不是意外。D-105（`_startedVideoSrcs`）就是这么来的：
 *      上一节播过的 src 留在集合里，下一节没起播也被判「本次启动过」，
 *      于是允许直接拿 `ended` 下「看完了」的结论 —— 进度跳着走。
 *   2. **没人看得全**。审计时我第一次也漏了第二段（`_waitTarget` 之后那 15 行），
 *      因为「重置」被拆成了两处。拆开的东西必然会被漏看。
 *
 * 现在：所有本节级字段**只能**存在于 `this.sec`，换节 = `this.sec = createSectionState()`。
 *   · 清不清零不再取决于谁记得写，取决于对象是不是新建的 —— 原子操作，无法漏；
 *   · 新增字段必须加进 SECTION_STATE，否则它落在 this 上（运行级），
 *     会被 `d109-section-state.test.cjs` 的分类门禁当场拦下。
 *
 * 为什么用访问器代理而不是把 248 处 `this._x` 全改成 `this.sec.x`：
 *   248 处手改的错误率高于收益，而且会让 diff 淹没真正的语义变化。
 *   代理只改「存哪儿」，不改「怎么写」，调用点一行不动。
 * ==========================================================================*/
const SECTION_STATE = {
  /* 位置与身份 */
  currentChapterIdValue: () => '',   /* 本节 chapterId（重载页面时用；课程 URL 里固定是第一节） */
  waitTarget: () => null,         /* 点在等哪一节：{tocFrameId,index,chapterId,title} */
  outcomeRecorded: () => null,    /* 首次结算保留到切节成功，供导航重试使用 */
  quizResult: () => null,         /* 本节实测答题覆盖度和保存结果 */
  /* 视频账本 */
  videoSeenThisSection: () => false,
  waitTicks: () => 0,
  attemptedVideoIds: () => new Set(),      /* 点过起播的 objectid（点击前写入，与成功解耦） */
  startedVideoIds: () => new Set(),        /* 确认真起播的 objectid */
  unstartableVideoIds: () => new Map(),    /* Map<objectid, 次数>：试过 N 次仍起不来 */
  startedVideoSrcs: () => new Set(),       /* D-105：按 src 的「本次起播过」指纹 */
  videoEntryDone: () => new Map(),         /* D-073：进节时平台是否已绿快照 */
  videoEntryTime: () => new Map(),         /* D-077：进节 currentTime */
  videoEntryPct: () => new Map(),          /* D-079：进节 progress（pct 增量用） */
  /* 播放推进量（D-077：判"这一节到底播了多久"的唯一依据） */
  maxAdvanceThisSection: () => 0,
  maxProgressThisSection: () => 0,
  lastPlayingTime: () => 0,                /* D-076 */
  lastPlayingKey: () => '',                /* D-079：上次播放的视频身份 */
  /* 停滞 / 恢复 / 加载 */
  stallTicks: () => 0,
  lastProgressTime: () => undefined,
  resumeAttempts: () => 0,
  videoProgressTicks: () => 0,
  lastVideoFrameId: () => null,
  lastVideoKey: () => '',                  /* D-080：视频身份（objectid/src） */
  lastVideoCurrentTime: () => undefined,
  lastVideoDuration: () => undefined,
  lastVideoSrc: () => '',
  staleLoadRetries: () => 0,
  mutedTried: () => false,
  /* 卡片（换卡豁免 / 结不了论计时 / 日志限流） */
  cardSwitchAt: () => 0,
  sectionStuckSince: () => 0,
  throttleAt: () => new Map(),
  /* 章节测验交互状态 */
  quizTabOpened: () => false,
  quizTabWaitTicks: () => 0,
  quizTabDoneFor: () => null,
  quizIgnoreTicks: () => 0,
  /* ★ D-124：够不着测验的等待计时。**必须是本节级** —— 换个节就是新的一次机会，
     若留在运行级，下一节会继承上一节的等待起点，宽限期直接失效（等于没加）。 */
  quizStuckAt: () => 0,
  quizDecisionKey: () => '',               /* D-083：决策日志节流键 */
  quizNoTabKey: () => '',                  /* D-083：「没有测验标签」日志节流键 */
  /* 主动诊断 */
  proactiveSnapTicks: () => 0,             /* D-078 */
  proactiveSnapDone: () => false,          /* D-078 */
};

/** 全新的一节状态。换节就调它一次，不做增量清零。 */
function createSectionState() {
  const out = {};
  for (const k of Object.keys(SECTION_STATE)) out[k] = SECTION_STATE[k]();
  return out;
}

/**
 * 把 `this._<name>` 全部代理到 `this.sec.<name>`（原型级，只装一次）。
 * 目的：调用点一个字都不用改，但存储位置从「74 个平铺字段」变成「一个对象」。
 */
function installSectionStateProxies(Klass) {
  for (const name of Object.keys(SECTION_STATE)) {
    Object.defineProperty(Klass.prototype, '_' + name, {
      get() {
        if (!this.sec) this.sec = createSectionState();
        /* 键名必须与 SECTION_STATE 完全一致。写错时不返回 undefined ——
           那会让「本节是否看过视频」这类判据静默变成 falsy，进而悄悄改变结论。
           D-109 实现时就踩过：chapterId / seenVideo 两个键名和真实字段名对不上。 */
        if (!Object.prototype.hasOwnProperty.call(this.sec, name)) {
          throw new Error('SECTION_STATE 缺少键: ' + name + '（代理名 _' + name + '）');
        }
        return this.sec[name];
      },
      set(v) {
        if (!this.sec) this.sec = createSectionState();
        if (!Object.prototype.hasOwnProperty.call(this.sec, name)) {
          throw new Error('SECTION_STATE 缺少键: ' + name + '（代理名 _' + name + '）');
        }
        this.sec[name] = v;
      },
      configurable: true,
      enumerable: false,
    });
  }
}

/* ============================================================================
 * 第 6 节 · 业务状态机
 *   PLAYING_CHECK → QUIZ_INTERRUPT → SECTION_ADVANCE → WAIT_LOAD → IDLE(轮询)
 *   任意状态 → FATAL_STOP（人工验证 / 登录失效 / 连续失败 / 防呆）
 * ==========================================================================*/
/* ★ D-119：`toc_end_quiz_skipped` 也算正常收尾 —— 它是「能跑的都跑完了，
   剩下章节测验按策略不做」，不是故障。但它**不**等于 toc_end_reached：
   收尾日志会明确写「本节只剩章节测验，需要人工决定是否作答」。 */
const NORMAL_STOP = ['all_done_or_no_target', 'toc_end_reached', 'toc_all_done', 'toc_end_quiz_skipped', 'toc_end_quiz_unreachable', 'max_sections_reached', 'chapter_boundary', 'max_runtime_exceeded', 'user_abort'];

class LearnMachine {
  constructor(adapter, cfg) {
    this.adapter = adapter;
    this.cfg = cfg;
    /* ★ D-109：本节级状态必须**先**建出来 —— 下面所有 `this._<本节字段>` 的读写
       都通过访问器代理落到这个对象里。换节时整对象替换，不做增量清零。 */
    this.sec = createSectionState();
    this._startedAt = Date.now();          /* D-083：resume.elapsedMs 用 */
    this.counters = { sectionsCompleted: 0, sectionsSkipped: 0, quizzesAnswered: 0, quizzesSaved: 0, dialogsDismissed: 0, skippedQuizUnsupported: 0 };
    /* ★ D-086（B）：逐节结果（带依据 + 证据等级）。收尾按语义分桶，不再只有一个 skipped 数。 */
    this.outcomes = [];
    this.failures = 0;
    this.stopReason = null;
    this.stoppedNormally = false;
    this._lastState = null;
    this._lastCurIdx = null;
    this._currentTitle = '当前节';
    /* 本节级的 38 个字段（视频账本 / 停滞计数 / 测验交互 / 诊断窗口 …）
       现在全部活在 `this.sec` 里，由 SECTION_STATE 统一定义初值 ——
       它们不再出现在构造器里，因为「初值」和「换节清零」必须是同一份定义，
       否则两边迟早写岔（D-105 就是只在切节块漏了一个）。 */
    /* ★ 2026-11-15（GitHub Issue #1）：本节「各 frame 里的 <video> 清单」，
       由 gatherState 每次扫描填充（带 frameId / frameUrl / objectid）。
       一节课可能有多个视频任务点、每个任务点一个独立播放器 iframe，
       只有这份清单才能把「未完成的任务点」映射到「该播哪个播放器」。
       —— 运行级：它每拍都会被 gatherState 整体覆盖，不是累加状态。 */
    this._lastVideos = [];
    /* ★ D-082：当前卡片 DOM 摘要（run 级，仅诊断快照 / 复现包用，不参与判定）。 */
    this._lastCardDom = null;
    /* ★ D-084：已落过结构快照的 cardid（run 级，按卡去重，不按节 —— 一节多卡每张都要留样本）。 */
    this._cardSnapKeys = new Set();
    /* ★ 2026-11-16（D-027）：直播回放状态。
       _livePlayer = { targetId, liveId } —— 复用同一个播放器标签页，杜绝越堆越多；
       _liveCtx = { key, userid, clazzid, courseid } —— liveinfo 需要的上下文，抓一次缓存。 */
    this._livePlayer = null;
    this._liveCtx = null;
    /* ★ D-102：直播的「长等待」必须切成**一拍一片**，不能在一个 tick 里死等 150 分钟。
       原来 handleLiveTask 内部是 while (Date.now() < deadline) { sleep(60s); … }，
       整段都发生在**同一拍**里 —— 于是那一拍期间：
         · run.js 的 maxRuntimeMs 兜底不生效（循环不出来就不检查）
         · 无进展计数不更新（期间没有任何 tick 返回 progress）
         · 用户点「停止」也进不来（没有机会回到主循环看 stopReason）
       现在把「已经等了多久 / 掉线几次」挂在实例上，每拍只 sleep **一个** poll 周期就返回，
       由主循环继续调度 —— 停止、兜底、无进展检测全部恢复有效。
       _liveWait = { liveId, startedAt, reviveAttempts, last, playerId }
       —— 运行级：一场直播可能跨多节，不能跟着换节清零。 */
    this._liveWait = null;
    this._quizTabChapter = null;
    // 随堂题：记住「这道题已经问过 AI 了」，避免同一题反复问模型（D-019）
    this._videoQuizAiForKey = null;
  }

  /**
   * 出问题时**暂停并拍快照**（2026-10-31 主人要求）。
   * 落盘内容：播放器真实字段（含 seekable/buffered/ended）+ 当前任务点
   * + 目录待办 + 整页截图。任何一步失败都吞掉，不影响主流程。
   * @returns {Promise<string>} json 路径；失败返回空串
   */
  async captureProblemSnapshot(st, reason) {
    try {
      const base = process.env.CX_STATE_DIR || path.join(__dirname, '..', '..', '.state');
      const dir = path.join(base, 'diagnostics');
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const v = (st && st.video) || {};
      let videoLive = null;
      try {
        if (v.frameId) {
          /* ★ D-079（复测指出）：**不要无条件 pause**。
             原来这里直接 v.pause() 采样，于是「主动快照」在健康路径上也会把正常播放
             停掉（实测停了 8 秒才被 P0 恢复）。现在只在确实需要定格的场景（停滞/未确认）
             才暂停，其余只读不打断。 */
          const needPause = (reason !== 'section_stuck_proactive');
          const pauseJs = needPause ? 'v.pause();' : '';
          videoLive = await this.adapter.evalInFrame(v.frameId,
            '(function(){try{var v=document.querySelector("video");if(!v)return null;' + pauseJs + 'return {currentTime:v.currentTime,duration:v.duration,ended:v.ended,paused:v.paused,muted:v.muted,readyState:v.readyState,seekable:v.seekable.length?[v.seekable.start(0),v.seekable.end(v.seekable.length-1)]:null,buffered:v.buffered.length?[v.buffered.start(0),v.buffered.end(v.buffered.length-1)]:null,src:(v.currentSrc||"").slice(0,200)}}catch(e){return {err:String(e&&e.message||e)}}})()');
        }
      } catch (e) { videoLive = { err: String((e && e.message) || e) }; }
      let targetProbe = null;
      try {
        const wt = this._waitTarget;
        if (wt && wt.tocFrameId && wt.chapterId) {
          targetProbe = await this.adapter.evalInFrame(wt.tocFrameId,
            '(function(){try{var e=document.getElementById("cur" + ' + JSON.stringify(String(wt.chapterId)) + ');if(!e)return {found:false};var r=e.getBoundingClientRect();var p=e.parentElement;return {found:true,rect:{x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)},visible:!!(e.offsetWidth||e.offsetHeight),display:getComputedStyle(e).display,parentDisplay:p?getComputedStyle(p).display:null,cls:String(e.className||""),text:(e.innerText||"").slice(0,60)}}catch(err){return {err:String(err&&err.message||err)}}})()');
        }
      } catch (_) { targetProbe = null; }
      const cur = this._currentTocItem(st);
      const payload = {
        at: new Date().toISOString(),
        reason: reason,
        section: this._currentTitle,
        video: {
          progress: v.progress, currentTime: v.currentTime, duration: v.duration,
          ended: v.ended, paused: v.paused, muted: v.muted, readyState: v.readyState,
        },
        videoLive: videoLive,
        pending: this._currentPending(st),
        tocItem: cur ? { title: cur.title, done: cur.done, unfinish: cur.unfinish, chapterId: cur.chapterId } : null,
        targetProbe: targetProbe,
        tasks: (this._lastInventory && this._lastInventory.tasks) || [],
        cardDom: this._lastCardDom || null,
        counters: this.counters,
      };
      const jsonPath = path.join(dir, stamp + '-' + reason + '.json');
      /* ★ D-106：脱敏后再落盘。诊断价值保留（knowledgeid/objectid 这些结构标识不动），
         抹掉的是会话票据与本机用户名的路径。 */
      fs.writeFileSync(jsonPath, JSON.stringify(redactDeep(payload), null, 2), 'utf8');
      let pngPath = '';
      try {
        pngPath = path.join(dir, stamp + '-' + reason + '.png');
        const b64 = await this.adapter.screenshot(pngPath);
        if (!b64) pngPath = '';
      } catch (_) { pngPath = ''; }
      logger.warn('DIAG', '已暂停播放并保存问题快照', { json: jsonPath, png: pngPath, reason: reason });
      return jsonPath;
    } catch (e) {
      logger.warn('DIAG', '问题快照保存失败（不影响主流程）', { error: String((e && e.message) || e) });
      return '';
    }
  }

  /**
   * ★ D-083（复测 4.2）：停机时把「停在哪 / 第几项 / 共几项 / 还剩几项 / 跑了多久」写进
   * learn.json（→ 宿主 state.json 的 resume 段）。
   *
   * 动机：长跑被平台会话上限打断后，要回答「下次从哪继续」必须翻 4 小时日志。
   * 这些数字在内存里本来就有，只是从没落盘 —— 属于「有数据但不可见」。
   */
  _resumeInfo() {
    try {
      const st = this._lastState || {};
      const toc = st.toc || {};
      const items = Array.isArray(toc.items) ? toc.items : [];
      /* ★★ D-115：目录里**混着章标题**（`.firstLayer` → `chapterHeader:true`），它不是小节。
         旧口径把章头也算成小节：真机 12-05 报 `total:52 / tocDone:40 / tocRemaining:12`，
         而平台真实是 **41 小节 / 40 完成 / 1 未完成**（11.3）—— 差的正好是 11 个章头。
         虚高的 12 会让人以为「还漏了一整章」，把一条真缺陷淹掉。
         章头只参与章号计算（judge.chapterNoOf），不参与「还剩几节」。 */
      const secs = items.filter((x) => x && !x.chapterHeader);
      let idx = -1;
      if (this._lastCurIdx != null && this._lastCurIdx >= 0 && this._lastCurIdx < items.length) idx = secs.indexOf(items[this._lastCurIdx]);
      else idx = secs.findIndex((x) => x && x.current);
      const done = secs.filter((x) => x && x.done).length;
      /* ★ D-084（复测 §6）：原来的 `done/remaining` 混了两个口径，复测直接指出它自相矛盾
         （轮 A `done=11/remaining=9` 却 `toc_end_reached`；轮 B `completed=5` 而 `done=3`）。
         根因：`done` 来自**平台目录标记**，平台自己会滞后；`completed` 来自**引擎计数**。
         两个数放在一起又不标来源，读的人一定会当成「可信进度」。
         现在拆成两个命名空间，名字里就带来源：
           · tocDone / tocRemaining  —— 平台视角，**可能滞后**，不能用来判断有没有漏节
           · engineCompleted / engineSkipped —— 引擎本轮实际推动/跳过的节数
         字段改名而不是加别名：两个来源并存时，含糊的名字比少一个字段更危险。 */
      return {
        section: this._currentTitle,
        index: idx >= 0 ? idx + 1 : 0,      /* 1-based，便于人读 */
        total: secs.length,
        tocDone: done,
        tocRemaining: Math.max(0, secs.length - done),
        /* 章头单独报，避免「总数对不上」又要人去数一遍（D-115） */
        tocChapterHeaders: items.length - secs.length,
        tocDoneSource: 'platform-toc',
        tocMayLag: true,
        engineCompleted: this.counters.sectionsCompleted,
        engineSkipped: this.counters.sectionsSkipped,
        elapsedMs: this._startedAt ? (Date.now() - this._startedAt) : 0,
      };
    } catch (_) { return null; }
  }

  stop(reason) {
    if (this.stopReason) return;
    this.stopReason = reason;
    this.stoppedNormally = NORMAL_STOP.indexOf(reason) >= 0;
    const resume = this._resumeInfo();
    /* ★ D-086（B）：收尾必须给**语义结论**，不能只给两个数字。
       「22 节全跳过、0 错误」在技术上正确、在语义上等于撒谎 —— 用户读成「刷完了」。
       这里把每节按证据等级分桶，并且：一节没真播、也没有可信的「早就完成」→ 打可疑标记。 */
    const sum = this.summary();
    if (sum.suspect) {
      logger.warn('LOOP', '⚠ 本轮结果可疑：一节都没真播，也没有可信的「早就完成」证据', {
        reason,
        total: sum.total,
        played: sum.played,
        platformConfirmed: sum.platformConfirmed,
        unverified: sum.unverified,
        byReason: sum.byReason,
        hint: '这不是「已刷完」，而是「没刷成」。请核对课程目录里各节的完成标记。',
        samples: sum.unverifiedSections.slice(0, 5),
      });
    }
    logger.info('LOOP', '本轮结论：' + Evidence.describe(sum), { reason, summary: sum });
    /* ★ D-086（B）：可疑结果这个标记与「怎么停的」无关。
       哪怕是 toc_end_reached 这种正常原因，只要一节没真播、也没有可信证据，就必须打上。 */
    if (sum.suspect) this.suspectResult = true;
    if (sum.suspect && this.stoppedNormally) {
      /* 正常停止但结果是空的 → 不允许再用「正常结束」这个结论。 */
      this.stoppedNormally = false;
    }
    logger.info('LOOP', '达到停止条件', { reason, counters: this.counters, resume, summary: sum });
    /* ★ 分层：把停止事实写进中间文件，插件/另一层不必解析日志 */
    try {
      if (BUS && BUS.reportLearn) {
        BUS.reportLearn({
          phase: 'stopped',
          stopReason: reason,
          section: this._currentTitle,
          counters: this.counters,
          resume,
          summary: sum,
          outcomes: (this.outcomes || []).slice(-50),
          suspectResult: !!this.suspectResult,
        });
      }
      busEmit('learn', 'stop', { reason, section: this._currentTitle });
    } catch (_) { /* ignore */ }
  }

  fatalStop(code, msg, meta) {
    if (this.stopReason) return;
    this.stopReason = code;
    this.stoppedNormally = false;
    logger.error('FATAL', code === 'HUMAN_VERIFICATION' ? msg : 'FATAL: ' + code + ' — ' + msg, meta);
    if (code === 'HUMAN_VERIFICATION') logger.error('FATAL', '按安全策略立即停止，不做任何绕过尝试');
    if (code === 'UNRECOGNIZED_PAGE') logger.error('FATAL', '诊断信息: ' + JSON.stringify(this.lastDiagnostics()).slice(0, 1200));
    /* ★ D-131：CDP_TIMEOUT 也要带诊断 —— 但重点是让人**别去改选择器**。
       issue #2 收尾就是通道断（Page.getFrameTree 卡 36s）被报成 UNRECOGNIZED_PAGE，
       诊断里 topUrl/tocFound/frames 全是好的，看的人会白去翻 DOM。 */
    if (code === 'CDP_TIMEOUT') {
      logger.error('FATAL', '诊断信息: ' + JSON.stringify(this.lastDiagnostics()).slice(0, 1200));
      logger.error('FATAL', '这是 CDP 通道故障，不是页面不认识 —— 页面结构大概率是好的。'
        + '请先查浏览器/CDP 端口/内存/连接是否还在，再考虑页面改版。');
    }
    const resume = this._resumeInfo();
    if (code === 'LOGIN_REQUIRED' && resume) {
      logger.error('FATAL', '会话被平台判失效 —— 下次登录后从该节继续即可（进度在服务端，不会丢）', {
        section: resume.section, index: resume.index, total: resume.total,
        engineCompleted: resume.engineCompleted, tocDone: resume.tocDone,
        elapsedMin: Math.round((resume.elapsedMs || 0) / 60000),
      });
    }
    try {
      if (BUS && BUS.reportLearn) {
        BUS.reportLearn({
          phase: 'fatal',
          stopReason: code,
          message: String(msg || '').slice(0, 300),
          section: this._currentTitle,
          counters: this.counters,
          resume,
        });
      }
      busEmit('learn', 'fatal', { code, section: this._currentTitle });
    } catch (_) { /* ignore */ }
  }

  lastDiagnostics() {
    const st = this._lastState || {};
    return {
      topUrl: st.topUrl || '',
      frames: (st.frames || []).map((f) => ({
        frameId: f.frameId, url: f.url, error: f.error || null,
        hasVideo: !!(f.probe && f.probe.video && f.probe.video.found),
        tocFound: !!(f.probe && f.probe.toc && f.probe.toc.found)
      })),
      counters: this.counters,
      failures: this.failures
    };
  }

  /** 逐帧注入探测代码并合并全量状态（iframe 递归遍历发生在 adapter.getFrameDocuments） */
  async gatherState() {
    const frames = await this.adapter.getFrameDocuments();
    const inst = installProbeExpression(this.cfg);
    const st = { frames: [], topUrl: '', video: null, videoFrameId: null, dialogs: [], human: [], quiz: null, quizFrameId: null, videoQuiz: null, quizTab: null, toc: null, loginInvalid: false, loginEvidence: [] };
    for (const f of frames) {
      const rec = { frameId: f.frameId, url: f.url, isTop: !!f.isTop };
      try {
        await this.adapter.evalInFrame(f.frameId, inst);
        rec.probe = await this.adapter.evalInFrame(f.frameId, '__cx.probeAll()');
      } catch (e) {
        rec.error = String((e && e.message) || e).slice(0, 120);
      }
      st.frames.push(rec);
    }
    const probes = st.frames.filter((f) => f.probe);
    const top = probes.find((f) => f.isTop) || probes[0];
    st.topUrl = (top && top.probe.url) || (frames[0] && frames[0].url) || '';
    /* ★ 2026-10-29：缓存本次扫描到的任务点清单，供 _videoTaskDone 判定「视频任务已完成」。
       probeAll 现在会返回 tasks[]（kind + finished），逐个 .ans-attach-ct 分类。
       参考 xuexitong-ai-assistant 的 pageInventory.markers 设计。

       ★ 2026-10-30 补：每条任务点带上「它来自哪个 frame 的 URL」。
       切节瞬间，knowledge/cards iframe 可能还挂着**上一节**的内容，
       只按 ans-job-finished 判会拿上一节的「已完成」去跳过这一节 —— 那是误跳。 */
    {
      const allTasks = [];
      const allVideos = [];
      for (const f of probes) {
        const ts = f.probe && f.probe.tasks;
        if (Array.isArray(ts)) {
          for (const t of ts) allTasks.push(Object.assign({ frameUrl: String(f.url || '') }, t));
        }
        /* ★ 2026-11-15（Issue #1）：同时汇总每个 frame 的 <video> 清单。
           任务点带 objectid、video 也从 src 里抽了 objectid，两者能对上，
           才能回答「本节还剩哪几个视频没播」以及「该播哪个播放器」。 */
        const vs = f.probe && f.probe.videos;
        if (Array.isArray(vs)) {
          for (const v of vs) {
            allVideos.push(Object.assign({ frameId: f.frameId, frameUrl: String(f.url || '') }, v));
          }
        }
      }
      this._lastInventory = { tasks: allTasks, at: Date.now() };
      this._lastVideos = allVideos;
      /* ★ 2026-11-21（真探针契约）：把汇总结果也挂到 state 上。
         过去只赋 _lastVideos，从没赋 st.videos —— 而验证兜底 / 诊断快照都在读
         st.videos / st2.videos，于是永远读到 undefined（诊断里 videos 恒为 []）。 */
      st.videos = allVideos;
    }
    /* ★ D-082：当前卡片 DOM 摘要（只 tag/class/层级），取节点最多的那一帧
       （通常是知识卡片 frame）。只用于诊断快照 / 复现包，**不参与任何判定**。 */
    {
      let bestCardDom = null;
      for (const f of probes) {
        const cd = f.probe && f.probe.cardDom;
        if (cd && Array.isArray(cd.nodes) && cd.nodes.length) {
          if (!bestCardDom || cd.nodes.length > bestCardDom.nodes.length) bestCardDom = cd;
        }
      }
      st.cardDom = bestCardDom || null;
      this._lastCardDom = st.cardDom;
    }
    for (const f of probes) {
      for (const d of f.probe.dialogs || []) {
        st.dialogs.push(Object.assign({}, d, { frameId: f.frameId }));
        if (d.kind === 'human') st.human.push({ evidence: d.evidence, frameId: f.frameId });
      }
      if (f.probe.human && f.probe.human.detected) st.human.push({ evidence: f.probe.human.evidence, frameId: f.frameId });
      const q = f.probe.quiz;
      if (q && q.present && (!st.quiz || (!st.quiz.parseable && q.parseable))) {
        st.quiz = Object.assign({}, q, { frameId: f.frameId });
        st.quizFrameId = f.frameId;
      }
      /* 随堂弹题（视频内嵌答题）：优先级最高，一出现就处理（它会把视频强制暂停） */
      const vq = f.probe.videoQuiz;
      if (vq && vq.present && !st.videoQuiz) st.videoQuiz = Object.assign({}, vq, { frameId: f.frameId });
      const qt = f.probe.quizTab;
      if (qt && qt.present && !st.quizTab) st.quizTab = Object.assign({}, qt, { frameId: f.frameId });
      const t = f.probe.toc;
      if (t && t.found && !st.toc) st.toc = Object.assign({}, t, { frameId: f.frameId });
    }
    /* ★★ 2026-11-15（Issue #1）：视频选择放在这里（不能再放上面那个循环里）——
       必须等 st.toc 收集完，才能算出「本节还剩哪几个视频任务点」，
       进而优先挑「未完成任务点」对应的播放器。
       旧逻辑按 progress 最大挑 ⇒ 一节多视频时永远挑回刚播完那个（progress≈98%），
       于是每轮都判「本节已播完」→ 提前切节，剩下 9 个视频一次没播。 */
    const pendingVids = this._sectionPendingVideos(st);
    for (const f of probes) {
      const v = f.probe.video;
      if (!v || !v.found) continue;
      const cand = Object.assign({}, v, { frameId: f.frameId });
      if (!st.video) {
        st.video = cand;
        st.videoFrameId = f.frameId;
        continue;
      }
      const candPending = this._videoMatchesPending(cand, pendingVids);
      const curPending = this._videoMatchesPending(st.video, pendingVids);
      if (candPending && !curPending) {
        st.video = cand;
        st.videoFrameId = f.frameId;
      } else if (candPending === curPending && (v.progress || 0) > (st.video.progress || 0)) {
        st.video = cand;
        st.videoFrameId = f.frameId;
      }
    }
    if (top) {
      const lg = top.probe.login || {};
      if (lg.hostHit && (lg.hasPwField || /passport|login/i.test(lg.href || ''))) {
        st.loginInvalid = true;
        st.loginEvidence.push('top:' + lg.host + ' pwField=' + lg.hasPwField);
      }
    }
    for (const f of probes) {
      const lg = f.probe.login || {};
      if (lg.hostHit && lg.hasPwField) { st.loginInvalid = true; st.loginEvidence.push('frame:' + lg.host); }
    }
    this._lastState = st;
    return st;
  }

  /** 点击前实时解析元素 + 拟人化延迟 + 真实输入事件；失败降级 JS click（WARN） */
  async clickFound(frameId, kind, arg) {
    const evalFind = () => this.adapter.evalInFrame(
      frameId, '__cx.find(' + JSON.stringify(kind) + ',' + JSON.stringify(arg === undefined ? null : arg) + ')'
    );
    let found;
    try {
      found = await evalFind();
    } catch (e) {
      return { ok: false, reason: 'find-eval-error: ' + String((e && e.message) || e).slice(0, 80) };
    }
    /* ★ 2026-11-22（D-048 教训复用）：滚动是**异步**的。页面探针里滚完只能立刻量一次，
       真实的滚动落位（尤其 smooth / 布局重排）常常晚一拍。这里在页面侧滚过之后，
       等 450ms 再查一次；仍失败才判失败/降级。只重查一次，不循环。 */
    if (found && !found.ok && /^(hit-test-blocked|still-outside-viewport)$/.test(String(found.reason || ''))) {
      await sleep(450);
      try {
        const again = await evalFind();
        if (again && again.ok) {
          logger.info('CLICK', '滚动后重查命中（异步滚动已落位）', {
            kind, firstReason: found.reason, note: again.note || null,
          });
          found = again;
        } else if (again) {
          found = again;
        }
      } catch (_) { /* 重查失败保持原结果 */ }
    }
    if (!found || !found.ok) {
      /* ★ D-055：videoToggle 绝不降级 el.click()。
         红线：所有点击一律真鼠标，点不中就快照+报错。且对 <video> 来说
         el.click() 根本不会触发起播（vjs 播放要真实指针事件），降级=掩盖失败。
         多视频第 2 个视频起不来那次真机事故就是这里偷偷降级造成的。 */
      if (kind === 'videoToggle') {
        return {
          ok: false,
          reason: (found && found.reason) || 'find-null',
          note: (found && found.note) || null,
          rect: (found && found.rect) || null,
        };
      }
      if (found && found.jsFallback) {
        logger.warn('CLICK', 'WARN 跨域 frame 无法计算全局坐标，降级为页内 JS click', { kind, layer: 3 });
        return this.jsClickFound(frameId, kind, arg);
      }
      /* ★ 2026-10-31：坐标命不中（被遮罩挡住 / 滚完仍在视口外）→ 降级页内 JS click，
         不再直接判失败。 */
      if (found && /^(hit-test-blocked|still-outside-viewport)$/.test(String(found.reason || ''))) {
        logger.warn('CLICK', '坐标不可用（命中检查/视口失败），降级为页内 JS click', { kind, reason: found.reason });
        return this.jsClickFound(frameId, kind, arg);
      }
      return { ok: false, reason: found ? found.reason : 'find-null' };
    }
    await humanize.beforeClick(); // 拟人化：点击前随机延迟 300–1200ms
    if (found.scrolled) logger.info('CLICK', '目标在视口外，已滚动至可视区后点击', { kind, layer: found.layer });
    try {
      const r = await this.adapter.click(frameId, found.rect);
      logger.log('CLICK', 'INFO', '点击完成（真实输入事件）', { kind, layer: found.layer, note: found.note, text: found.text, mode: r.mode });
      return { ok: true, layer: found.layer, note: found.note, text: found.text };
    } catch (e) {
      if (kind === 'videoToggle') {
        return { ok: false, reason: 'click-error: ' + String((e && e.message) || e).slice(0, 80) };
      }
      logger.warn('CLICK', 'WARN 输入事件点击失败，降级为页内 JS click', { kind, err: String((e && e.message) || e).slice(0, 80) });
      return this.jsClickFound(frameId, kind, arg);
    }
  }

  async jsClickFound(frameId, kind, arg) {
    try {
      const r = await this.adapter.jsClick(frameId, kind, arg);
      if (r && r.ok) {
        logger.log('CLICK', 'WARN', '已用降级 JS click 完成点击', { kind, layer: r.layer || 3, note: r.note || '' });
        return { ok: true, layer: r.layer || 3, degraded: true };
      }
      return { ok: false, reason: r && r.reason };
    } catch (e) {
      this.failures += 1;
      return { ok: false, reason: 'jsClick-error: ' + String((e && e.message) || e).slice(0, 80) };
    }
  }

  async muteIfPossible(frameId) {
    if (this._mutedTried || !this.cfg.video.mute) return;
    this._mutedTried = true;
    try {
      await this.adapter.evalInFrame(frameId, 'Array.prototype.forEach.call(document.querySelectorAll("video"), function (v) { v.muted = true; }); true');
      logger.info('PLAYING_CHECK', '已将视频静音（等价用户点静音；NAS 环境防外放）');
    } catch (_) { /* 静音失败不阻塞 */ }
  }

  /**
   * D-066：按 objectid 在该 frame 内**直接起播**（真鼠标点不动时的兜底）。
   * 这是属性/方法调用，不是合成点击；与 muteIfPossible 同性质。
   * ok=true 只代表 play() 调用成功，**是否真起播仍由 _verifyVideoStarted 判定**。
   */
  async _playByObjectId(frameId, oid) {
    try {
      const r = await this.adapter.evalInFrame(
        frameId,
        '__cx && __cx.playByObjectId ? __cx.playByObjectId(' + JSON.stringify(String(oid || '')) + ', 1) : {ok:false,reason:"probe-missing"}'
      );
      return (r && typeof r === 'object') ? r : { ok: false, reason: 'bad-probe-result' };
    } catch (e) {
      return { ok: false, reason: 'eval-error: ' + String((e && e.message) || e).slice(0, 60) };
    }
  }

  /**
   * D-066：应用播放倍速。**默认 1 → 直接跳过**（不改页面状态）。
   */
  async _applyPlaybackRate(frameId, oid) {
    const rate = Number((this.cfg && this.cfg.video && this.cfg.video.playbackRate) || 1);
    if (!(rate > 0) || rate === 1) return;
    try {
      /* ★ D-068：只设倍速（__cx.setRate），**不再复用 playByObjectId** ——
         后者会顺带再 play() 一次，且多视频帧里 oid 匹配不上时静默不设倍速。 */
      const r = await this.adapter.evalInFrame(
        frameId,
        '__cx && __cx.setRate ? __cx.setRate(' + JSON.stringify(String(oid || '')) + ', ' + JSON.stringify(rate) + ') : null'
      );
      if (r && r.ok) logger.info('PLAYING', '已应用播放倍速', { rate: r.rate });
      else if (r) logger.warn('PLAYING', '倍速未能应用（不阻塞播放）', { reason: r.reason, videoCount: r.videoCount });
    } catch (_) { /* 倍速失败不影响播放 */ }
  }

  /** 单步状态机。返回 { progress, outcome }；progress=true 时主循环重置失败计数。 */
  async tick() {
    const st = await this.gatherState();

    /* ★ D-084（复测 §4 / §9-2）：**测验决策日志必须每节都打一次，包括 chapterQuiz=skip**。
       上一版把它放在「视频播完」分支里，复测用 6 个视频节证明了两件事：
         (a) 那条分支在「整节已被平台标完成」时根本走不到（D-081 早退抢先）；
         (b) 即使走到，`_chapterQuizMode()==='skip'` 也会在更早处 short-circuit。
       ⇒ 结果仍然是「QUIZTAB 零行」，依然不可证伪。这里挪到 tick 的第一拍（按节节流），
       与任何分支无关；`decision` 里 skip 档会明确写 `skip-by-mode`。 */
    this._noteQuizDecision(st);

    /* ★ 2026-10-28：运行时风控检查（不只是 navigate 时）。
       实测：播放过程中超星也可能把当前页跳转到 detect.chaoxing.com，
       此时 gatherState 拿到的 frames 会异常，最终表现为 UNRECOGNIZED_PAGE。
       这里先直接看顶层 URL，命中就走「等 30 秒 → 刷新 → 重试，最多 2 次」的恢复流程。 */
    const topUrlNow = String((st && st.topUrl) || '');
    if (this.adapter && typeof this.adapter._isDetectUrl === 'function' && this.adapter._isDetectUrl(topUrlNow)) {
      const maxRetries = Number(this.cfg.detect && this.cfg.detect.maxRetries) || 2;
      this._detectRetry = (this._detectRetry || 0) + 1;
      const baseWait = Number(this.cfg.detect && this.cfg.detect.retryWaitMs) || 30000;
      const jitter = Number(this.cfg.detect && this.cfg.detect.retryJitterMs) || 5000;
      let msg = '';
      try { msg = await this.adapter._readDetectMessage(); } catch (_) { /* ignore */ }

      if (this._detectRetry <= maxRetries) {
        const waitMs = baseWait + Math.floor(Math.random() * jitter);
        logger.warn('RISK_CONTROL', '播放中命中风控页，等待后刷新重试', {
          attempt: this._detectRetry, maxRetries,
          waitSeconds: Math.round(waitMs / 1000),
          url: topUrlNow.slice(0, 160),
          message: String(msg || '').slice(0, 160),
          hint: '建议退出手机端超星 App 会话',
        });
        await sleep(waitMs);
        try {
          await this.adapter.navigate('https://i.chaoxing.com/base');
          const after = await this.adapter.getCurrentUrl().catch(() => '');
          if (!this.adapter._isDetectUrl(after)) {
            logger.info('RISK_CONTROL', '播放中风控已解除，继续', {
              attempt: this._detectRetry, url: String(after).slice(0, 140),
            });
            this.failures = 0;
            return this._ret('RISK_CONTROL_RECOVERED');
          }
        } catch (e) {
          logger.warn('RISK_CONTROL', '播放中风控刷新出错', {
            attempt: this._detectRetry, err: String((e && e.message) || e).slice(0, 120),
          });
        }
        return this._ret('RISK_CONTROL_WAIT');
      }

      logger.error('RISK_CONTROL', '播放中风控重试已达上限，停止运行', {
        attempts: this._detectRetry, maxRetries,
        url: topUrlNow.slice(0, 200),
        message: String(msg || '').slice(0, 200),
        reason: '超星判定「多终端登录 / 异常学习」。已按策略等待 30 秒并刷新重试 '
          + maxRetries + ' 次仍未解除。处理：① 手机端学习通 App 完全退出登录；'
          + '② 确认无其他终端同时登录；③ 等待 10-30 分钟后重试。',
      });
      this.fatalStop('RISK_CONTROL_DETECTED',
        '超星风控未解除（已重试 ' + maxRetries + ' 次）：多终端登录/异常学习判定。'
        + (msg ? ' 平台提示：' + String(msg).slice(0, 120) : '')
        + ' 请退出手机端学习通 App 后等待 10-30 分钟再试。');
      return this._ret('FATAL_STOP');
    }
    this._detectRetry = 0;

    if (st.video && st.video.found) {
      /* ★ D-080：**换视频的唯一判定点**。所有「视频级」计数器必须在这里复位。
         历史教训：D-076 的 section_stuck 用节级高水位线，一节两个任务点时换视频导致
         currentTime 回退、计时器永不复位 → 误杀正常播放（D-079）。
         同类单槽位还有 _resumeAttempts / _stallTicks / _lastProgressTime。 */
      const current = Number(st.video.currentTime) || 0;
      const duration = Number(st.video.duration) || 0;
      const src = String(st.video.src || '');
      const vkey = this._videoKey(st.video) || ('frame:' + st.video.frameId);
      const frameChanged = this._lastVideoFrameId !== st.video.frameId;
      const identityChanged = this._lastVideoKey !== vkey;
      const mediaChanged = !frameChanged && !identityChanged && (
        (this._lastVideoDuration > 0 && duration > 0 && Math.abs(duration - this._lastVideoDuration) > 1)
        || (this._lastVideoSrc && src && src !== this._lastVideoSrc)
      );
      if (frameChanged || identityChanged || mediaChanged) {
        this._lastVideoFrameId = st.video.frameId;
        this._lastVideoKey = vkey;
        this._lastVideoCurrentTime = current;
        this._lastVideoDuration = duration;
        this._lastVideoSrc = src;
        this._videoProgressTicks = 0;
        /* ★ 视频级计数器统一复位（不是节级！）—— 少任何一行就是下一轮的回归。
           INVARIANTS.md I1/I2：这里必须覆盖全部视频级字段，lessons-check L5 会校验。 */
        this._stallTicks = 0;
        this._lastProgressTime = undefined;
        this._resumeAttempts = 0;
        this._lastPlayingTime = current;   /* 换视频=推进，高水位线随之更新 */
        this._lastPlayingKey = vkey;       /* 与 PLAYING 分支同一身份键 */
        /* ★ 关键：节级计时器也必须在这里复位。
           否则 gatherState 先把 _lastPlayingKey 更新成新键 → PLAYING 分支的 switched 永远 false
           → 换视频时节级计时器从不复位 → 仍是 D-079 那个 bug。 */
        this._resetSectionWait();
        logger.info('PLAYING_CHECK', '检测到视频切换，视频级计数器已复位', {
          section: this._currentTitle,
          videoKey: String(vkey).slice(0, 40),
          by: frameChanged ? 'frame' : (identityChanged ? 'identity' : 'media'),
        });
      } else if (this._lastVideoCurrentTime !== undefined && current - this._lastVideoCurrentTime >= 0.5) {
        this._videoProgressTicks += 1;
        this._lastVideoCurrentTime = current;
      } else if (this._lastVideoCurrentTime === undefined) {
        this._lastVideoCurrentTime = current;
      }
    }

    /* —— 安全闸门（最高优先级，立即 FATAL）—— */
    if (st.human.length) {
      this.fatalStop('HUMAN_VERIFICATION', 'FATAL: 需要人工介入 — 检测到人脸识别/活体/验证码特征: ' + st.human.map((h) => h.evidence).join(', '), { frames: st.human.map((h) => h.frameId) });
      return this._ret('FATAL_STOP');
    }
    if (st.loginInvalid) {
      this.fatalStop('LOGIN_REQUIRED', '登录态失效（' + st.loginEvidence.join('; ') + '）。请在浏览器 profile 中人工重新登录后重跑；脚本不会自动登录。');
      return this._ret('FATAL_STOP');
    }

    /* —— P0：防挂机弹窗。非普通确认弹窗不自动处理，避免误点题目按钮 —— */
    const dlg = st.dialogs.find((d) => d.kind === 'anti-idle');
    if (dlg) {
      const r = await this.clickFound(dlg.frameId, 'dialogPrimary');
      if (r.ok) {
        this.counters.dialogsDismissed += 1;
        logger.info('DIALOG', 'P0 防挂机弹窗已关闭并尝试恢复播放', { kind: dlg.kind, text: dlg.text.slice(0, 60), layer: dlg.layer, note: dlg.note });
        return this._ret('DIALOG_DISMISSED');
      }
      logger.warn('DIALOG', 'P0 防挂机弹窗主按钮点击失败', { kind: dlg.kind });
      this.failures += 1;
      return this._ret('DIALOG_CLICK_FAIL');
    }

    // 已经结算但目录点击失败时，重试导航，避免重新处理本节任务。
    if (this._outcomeRecorded) return this.advanceSection(st, this._outcomeRecorded);

    /* ★★★ 2026-10-30 修正顺序：先判「本节视频任务已完成」，再谈题目 ★★★
       实测（FNOS run.log 11:59:17→11:59:28，章节 1.3 工程形态）：
         · 目录里 jobUnfinishCount=1（视频已完成，只剩章节测验）
         · 页面 knowledge/cards 里 <div class="ans-attach-ct videoContainer ans-job-finished">
           aria-label="任务点已完成" —— 视频任务点早就完成了
         · 但播放器把上次的 254 秒位置恢复出来，随堂题面板也跟着弹出来
       原顺序是「先处理弹题」→ 因为本轮还没产生播放进度（progressedTicks=0）
       判「证据不足」→ quiz_unclassified_needs_human 整体停机。
       一节已经看完的视频，不该因为一个遗留弹题把整轮跑废。

       安全性：_videoTaskDone 只看 video/audio 任务点，绝不看章节测验，
       也绝不点任何选项。整节完成（含测验）走 _currentSectionDone 那条。 */
    if (!this._quizTabOpened) {
      /* ★ D-081（复测 v0.3.11，必现硬停）：**整节已被平台判完成时，不做逐卡采集、
         也不许并集否决**。现场：课程做到 44/66 后起跑走 jump，落在已完成的 1.1；
         第一拍仍在 1.1 上跑逐卡采集，而「教学课件」是 document 卡（读不到任务点）
         → _cardScan 永远缺这张卡 → 并集 fail-closed 永久 false → 等 15s → 硬停。
         「整节已完成」是比「还有卡没扫」更硬的事实，它优先。 */
      if (this._currentSectionDone(st)) {
        logger.info('ADVANCE', '本节在目录里已标记完成，直接切下一节（跳过逐卡采集与并集判定）', {
          title: this._currentTitle,
          cards: this._cardScan ? this._cardScan.size : 0,
          note: 'D-081：避免 document 卡永远扫不到导致并集 fail-closed 空等到超时',
        });
        /* ★ D-084：走之前把当下这张卡的结构留下 —— 这一条早退正是 D-083 那个采集点
           永远触发不到的原因（平台标完成 → 早退 → noTarget 不出现）。 */
        this._captureCardSnapshot(st, this._cardCollect, 'done_section_early_exit');
        
        this.failures = 0;
        this._resetSectionWait();
        return this.advanceSection(st, { by: 'toc-section-done', note: 'D-081 早退：目录整节标完成' });
      }

      /* ★ D-064：先确保本节所有知识卡片都被扫描过（必要时切卡）。
         切了卡 → 本拍直接返回 progress（新卡片的任务点/播放器要等下一拍重新 gatherState）。 */
      try {
        const cardStep = await this._ensureCardsScanned(st);
        if (cardStep) return cardStep;
      } catch (e) {
        logger.warn('ADVANCE', '知识卡片扫描异常（不影响主流程）', { err: String((e && e.message) || e).slice(0, 120) });
      }
      const doneNow = this._currentSectionDone(st)
        ? { ok: true, by: 'toc-section-done' }
        : this._videoTaskDone(st);
      /* ★ D-069（复测报告第 (5) 条，真机实证）：超星大约在 86% 就把任务点标绿。
         原实现 doneNow.ok 就直接 sectionsSkipped+1 并 advanceSection，
         于是「连播 → 记账确认 → 并集闸门 → 计数」整段被跳过：
           · 每个视频的后 10~14% 从未播放
           · sectionsCompleted 恒为 0（走了 sectionsSkipped），maxSections 彻底失效
           · 多卡片节的并集闸门也轮不到执行 → 后卡漏刷
         修法：区分「本次起播后被动标绿」与「进来时本来就已经绿」：
           · 前者 → 当「还没播完」，不切节，落下去继续播到判定线
           · 后者 → 上次已看完，该跳就跳（保持旧行为，不额外耗时） */
      const greenEarly = this._videoGreenEarly(st, doneNow);
      if (greenEarly) {
        logger.info('ADVANCE', '平台已标绿但视频尚未播到判定线，继续播放（不切节）', {
          title: this._currentTitle,
          progress: (st.video && st.video.progress) || 0,
          doneAt: this.cfg.video.progressDoneRatio,
          by: doneNow.by,
        });
      }
      if (doneNow.ok && !greenEarly) {
        /* ★ D-064：本节可能是「多个知识卡片」。当前挂载那张卡片的 media 全绿
           **不等于**本节读完 —— 其余卡片还没扫/还没播。这里用「卡片并集」拦截：
             · 返回 false → 明确还有卡没播完：不许切节，继续走后面的卡片扫描/播放
             · 返回 null  → 无法判定（老页面/单卡）→ 按旧逻辑切节 */
        let unionDone = null;
        try { unionDone = this._cardsUnionDone(st); } catch (_) { unionDone = null; }
        if (unionDone === false) {
          logger.info('ADVANCE', '当前卡片已播完，但本节还有其他知识卡片未完成，先不切节', {
            title: this._currentTitle, cards: this._cardScan ? this._cardScan.size : 0,
          });
        } else {
          /* ★★ D-089（主人实测 2026-12-03）：**视频绿了不等于这一节能走**。
             现场：8.1 视频播完、目录 unfinish 还是 1、页面上那个 PDF 任务点
             （07-1 …生态文明建设理论与制度.pdf）挂着橙点，从来没被点开过。
             旧代码在这一行直接 advanceSection → PDF 被静默跳过。

             主人给的完成规则很明确：**PDF 点进去、全部拉到底，就算完成。**
             所以切节前必须问一句：「本节还有没有没做的文档类任务点？」
             有 → 先去把它点开拉到底，不许切节。 */
          return this._resolveSectionHandoff(st, 'media-ready', {
            by: doneNow.by,
            conflicts: doneNow.conflicts,
            note: 'D-073 出口：进节时平台已绿',
          });
        }
      }
    }

    /* ★★ D-120（Issue #2）：**本节只剩测验 → 在播视频那条路之前就去把它做掉。**
       位置很关键：必须在 `st.video` 分支之前。否则「视频上次就绿了、这次只剩测验」的节
       会先被 video 路径接走 —— 表现为反复点播放重播一个早就完成的视频，
       测验永远轮不到（复测 4.8/4.9/5.1 那批就是这样被 skipped 的）。 */
    {
      const quizStep = await this._chapterQuizStep(st);
      if (quizStep) return quizStep;
    }

    /* —— P2.5：视频内随堂题优先分类；不让泛化 radio 探针抢先命中 —— */
    if (st.videoQuiz && st.videoQuiz.present) {
      const r = await this.handleVideoQuiz(st);
      return r;
    }

    /* —— P2：章节作业/泛化题目只停止；绝不答题或自动切回视频 —— */
    if (st.quiz && st.quiz.present) {
      if (st.quiz.kind === 'chapter_work' || st.quiz.blocks?.length) {
        const docStep = await this._ensureDocTasksDone(st);
        if (docStep) return docStep;
      }
      const r = await this.handleQuiz(st);
      /* ★ D-115：null = 「本拍不接管」——本节还有没做完的任务点（视频/文档），
         测验只按策略留空。这时必须继续往下走视频路径，不能把 null 当成一个 outcome。 */
      if (r) return r;
    }

    /* —— 已切到「章节测验」标签：等题目加载 ——
       点开测验标签后视频区会被替换，st.video 消失；必须先把题目答完，
       否则会走「无视频→跳过」分支把这一节误判为非视频任务点。 */
    if (this._quizTabOpened) {
      const r = await this.continueChapterQuiz();
      if (r === 'pending') return this._ret('CHAPTER_QUIZ_PENDING');
      return this._ret('CHAPTER_QUIZ_HANDLED');
    }

    /* —— 视频状态（P0 / P1）—— */
    if (st.video && st.video.found) {
      this._videoSeenThisSection = true;
      /* ★ D-073：记录本节首次看到该视频时「平台是否已绿」，用于区分「早已看完」与「本次推动」 */
      this._noteVideoEntry(st.video, st);
      /* ★ D-077：累计本节实际播放推进量（completed / skipped 的判据） */
      this._noteSectionProgress(st.video);
      /* 「本节已完成 ⇒ 不重播」的判定已经在上面的统一闸门里做过（见 tick 开头），
         那里同时覆盖了「整节完成」与「视频任务点完成」两种情形，
         并且不会被遗留弹题抢先。这里不再重复。 */
      /* ★★ 2026-10-29 关键修复：只有「本次运行真正启动过」的视频，
         才允许用 ended / 进度 判定播完。
         参考 xuexitong-ai-assistant 的 startedVideos 语义：
           只有 startedVideos.has(video) 时才 return video.ended || ...，
           否则只认平台任务点（P.complete）。
         我们之前没做这个区分 ⇒ 刚点进新节、元数据还没加载时
           duration=0、ended 默认 true ⇒ 直接判成「播完」⇒ 反复空转。 */
      const startedHere = this._isVideoStartedHere(st.video);
      const playedEnough = startedHere &&
        (st.video.ended || (st.video.progress || 0) >= this.cfg.video.progressDoneRatio);
      if (!startedHere && (st.video.progress || 0) > 0.5) {
        /* 视频在走但还没登记为「本次启动」→ 补登记（正常播放中首次进入即命中） */
        this._markVideoStarted(st.video);
      }
      if (playedEnough) {
        /* ★★ 2026-11-15（GitHub Issue #1）P0：判定与动作解耦。
           播完「一个视频」≠「本节看完」。本节还有没播过的视频任务点时，
           必须接着播下一个，**绝不** advanceSection()。
           旧逻辑只要 playedEnough 就往切节走 —— 一节 12 个任务点（10 个视频）
           只播第 1 个就切走，剩下 9 个一次没播，这就是 Issue #1。 */
        const pv = this._sectionPendingVideos(st);
        /* ★ 只有「本节确实有多个 media 任务点」才启用连播逻辑；
           单视频节保持原行为（老页面/拿不到 objectid 时不至于误判）。 */
        const multiVideo = !!(pv.ok && pv.total > 1);
        const blockAdvance = multiVideo && pv.pending.length > 0;
        if (blockAdvance) {
          /* ★★ 2026-11-20（D-054，真机实证）：**多视频节的每个视频在独立子 iframe 里**。
             实测 2.2（2 个视频）frame 树：
                studentstudy → knowledge/cards → ananas/modules/video/index.html × 2
             而 cards frame 里 `document.querySelectorAll('video')` = 0 ——
             video 在下钻一层的 video 子 iframe 里。所以汇总出的 videos 为空，
             `_pickUnplayedVideo` 挑不出候选 → 直接收口 video_task_unreachable。
             修法：按 pending 的 objectid **反查 video 子 iframe** 补齐候选。 */
          await this._enrichVideosFromFrames(pv);
          const nextVid = this._pickUnplayedVideo(st, pv);
          if (nextVid) {
            logger.info('ADVANCE', '本节还有未播的视频任务点，继续播下一个（不切节）', {
              title: this._currentTitle,
              pendingVideos: pv.pending.length,
              totalVideos: pv.total,
              finishedVideos: pv.finished,
              nextObjectId: String(nextVid.objectid || '').slice(0, 32),
              nextFrame: nextVid.frameId,
            });
            const r = await this.playSectionVideo(st, nextVid);
            if (r.ok) return this._ret('NEXT_VIDEO');
            /* ★ D-039：起播失败**不再是致命错误**，也不再静默回循环头：
               本次已把该候选写进 attempted，下一拍会自动换下一个候选；
               只有「所有候选都试过/都起不来」时才收口（下面是那个分支）。 */
            logger.warn('ADVANCE', '该候选视频起播失败，下一拍换下一个候选', {
              title: this._currentTitle, reason: r.reason,
              objectid: String((nextVid && nextVid.objectid) || '').slice(0, 12),
              pendingVideos: pv.pending.length,
            });
            return this._ret('NEXT_VIDEO_UNSTARTABLE');
          }
          /* 没有可挑的候选了。要区分两种截然不同的情形：
             (a) 候选都**起播失败**过（unstartable>0）→ 独立终态：报错+快照+停机；
             (b) 候选都只是**试过并在播**、等平台记账 → 和旧语义一致，继续等，不停机。 */
          const stuck = [];
          for (const t of pv.pending) {
            const oid = String((t && t.objectid) || '');
            if (!oid) continue;
            const n = this._unstartableVideoIds.get(oid) || 0;
            if (n > 0) stuck.push({ objectid: oid, attempts: n });
          }
          if (stuck.length) {
            logger.warn('ADVANCE', '本节剩余视频任务点均无法起播，停止本轮（附快照）', {
              title: this._currentTitle,
              pendingVideos: pv.pending.length,
              attempted: this._attemptedVideoIds.size,
              unstartable: stuck,
            });
            try { this._dumpStuckVideos(st, pv, stuck); } catch (_) { /* ignore */ }
            this.stop('video_task_unreachable');
            return this._ret('STOPPED');
          }
          logger.warn('ADVANCE', '本节剩余视频任务点均已尝试过，等待平台记账，本轮不切节', {
            title: this._currentTitle, pendingVideos: pv.pending.length, totalVideos: pv.total,
          });
        }
        /* ★ 播放器走到 98.5% 不等于超星记了完成。目录里的待办数才是硬证据。
           播完后重新读一次目录：待办从 2 变 1 ⇒ 视频已被服务端记为看完。 */
        const pendingNow = await this.confirmVideoWatched(6000);
        /* ★ 判据放宽：不再要求 pending 必须降到 1。
           我们的策略是跳过章节测验，所以 pending 常常停在 1（视频完成 + 测验未做），
           3.4 这种首进拿不到时长的更会停在 2。
           只要「视频任务点已完成」（目录待办下降 或 页面 video 任务点全绿）就算数。 */
        const videoTask = this._videoTaskDone(st);
        const watched = (pendingNow === 1 || pendingNow === 0) || videoTask.ok;
        logger.info('ADVANCE', watched ? '当前节已看完（超星已确认）' : '当前节播放结束，但超星未确认视频完成', {
          title: this._currentTitle,
          completed: this.counters.sectionsCompleted,
          pending: pendingNow,
          startedHere,
          videoTask: videoTask.ok ? videoTask.by : 'not-done',
          note: watched
            ? (pendingNow === 0 ? '待办 0（整节完成）'
              : pendingNow === 1 ? '待办 1（视频已完成，剩章节测验）'
              : '按任务点判定视频已完成（待办 ' + pendingNow + '，剩章节测验）')
            : '★ 待办仍为 ' + pendingNow + '，超星未记录视频完成（进度可能未上报）',
        });
        if (!watched) {
          // 服务端没记 → 进度没上报，这一节等于白看。必须让主人知道。
          this.counters.videoNotConfirmed = (this.counters.videoNotConfirmed || 0) + 1;
          /* ★ 2026-10-31 主人要求：出问题的时候**暂停 + 拍快照**。
             先把视频按停，把播放器状态、任务点 DOM、目录待办、整页截图一起落盘，
             再决定要不要重试 —— 这样现场不会被下一步导航冲掉。 */
          if (this.cfg.safety.snapshotOnProblem !== false) {
            await this.captureProblemSnapshot(st, 'video_not_confirmed');
          }
          if (this.cfg.safety.stopOnSnapshot === true) {
            this.stop('video_not_confirmed_snapshot');
            return this._ret('STOPPED');
          }
          /* ★ 2026-10-31 真机：3.4 播完（ended，755.4/772.2s=97.8%）但任务点 not-done，
             目录 current 被页面自己拉回上一节 → 跟随 → 再点回来 → 再播完，
             约 27 秒一轮无限重载。连续多次未确认就停，别空转、也别把账号刷成异常画像。
             ★ 只对「同一节」累计：换节就归零，否则正常的多节连播也会被误停。 */
          const titleKey = String(this._currentTitle || '')
          if (this._unconfirmedTitle !== titleKey) {
            this._unconfirmedTitle = titleKey
            this._unconfirmedStreak = 0
          }
          this._unconfirmedStreak = (this._unconfirmedStreak || 0) + 1;
          const maxU = Number(this.cfg.safety.videoNotConfirmedMax) || 0;
          if (maxU > 0 && this._unconfirmedStreak >= maxU) {
            logger.warn('ADVANCE', '连续多次「播放结束但超星未确认」，停止本轮（不再空转）', {
              streak: this._unconfirmedStreak,
              title: this._currentTitle,
              pending: pendingNow,
              sectionCompleted: this.counters.sectionsCompleted,
            });
            this.stop('video_not_confirmed');
            return this._ret('STOPPED');
          }
        } else {
          this._unconfirmedStreak = 0;
          this._unconfirmedTitle = '';
        }
        /* ★ 2026-11-15（Issue #1）：本节还有未完成的视频任务点 → 不管本节「当前视频」
           判成什么，都**不允许**切节、也不许 +1 计数。绝不提前跳节。 */
        if (blockAdvance) {
          return this._ret('WAIT_VIDEO_CONFIRM');
        }
        return this._resolveSectionHandoff(st, 'played-here', {
          by: 'played-here', note: 'D-073 出口：播放结束后平台确认',
        });
      }
      if (st.video.paused) {
        /* ★ 顺序很重要：先点播放，再判断是不是真卡死。
           视频刚切过去、还没点播放时 readyState 本来就是 0（HAVE_NOTHING，
           元数据未加载），这是**正常状态**不是故障。
           早前把卡死判定放在点播放之前，结果每次切节都误判成「源 403」，
           反而从没点过播放按钮。
           实测：点播放后 readyState 0→4、buffered 出现、进度正常前进。 */
        const r = await this.clickFound(st.video.frameId, 'videoToggle');
        if (r.ok) {
          await this.muteIfPossible(st.video.frameId);
          // 点完等一轮，让播放器去拉流（要拿到元数据才会 readyState 上升）
          await sleep(4000);
          let after = null;
          try {
            const st2 = await this.gatherState();
            after = st2.video;
          } catch (_) { /* ignore */ }
          const nowPlaying = after && after.found &&
            !this._isVideoStalled(after) &&
            (after.readyState >= 2 || (Array.isArray(after.buffered) && after.buffered.length > 0));
          if (nowPlaying) {
            this._resumeAttempts = 0;
            this._stallTicks = 0;
            this._lastProgressTime = undefined;
            logger.info('PLAYING_CHECK', 'P0 视频处于暂停，已恢复播放', {
              layer: r.layer, progress: after.progress, currentTime: after.currentTime,
              readyState: after.readyState, buffered: (after.buffered || []).length,
            });
            return this._ret('RESUMED');
          }
          /* 点完还是不动：可能是 CDN 源失效（403）⇒ 重新加载页面取新签名 */
          this._resumeAttempts = (this._resumeAttempts || 0) + 1;
          logger.warn('PLAYING_CHECK', '点了播放但播放器没起来', {
            section: this._currentTitle,
            attempts: this._resumeAttempts,
            readyState: after ? after.readyState : 'unknown',
            buffered: after ? after.buffered : null,
            error: after ? after.error : null,
          });
          if (this._resumeAttempts >= 2) {
            const fixed = await this.reloadForFreshVideo();
            this._resumeAttempts = 0;
            if (fixed) return this._ret('VIDEO_RELOADED');
            this.failures += 1;
            /* ★ D-099（真机级复现：假平台 + 真内核，Edge 158）：媒体**硬错**要按 objectid 记账。
               现场：<video> 有 error=4（MEDIA_ERR_SRC_NOT_SUPPORTED，404/403 都是这个码），
               readyState 恒 0、currentTime 恒 0。旧代码只把 this.failures +1，
               于是「点了播放但没动」永远拿不到一个带 objectid 的停机码，
               只能靠通用失败计数去猜是页面坏了还是这个视频坏了。
               现在：媒体硬错 → 记到该 objectid 名下；够 3 次 → 直接 video_task_unreachable。 */
            const mediaErr = this._noteMediaError(st.video);
            if (mediaErr.attempts >= 3) {
              logger.error('PLAYING_CHECK', '同一个视频 3 次都起不来（媒体硬错），停机（video_task_unreachable）', {
                section: this._currentTitle,
                objectid: String((st.video && st.video.objectid) || '').slice(0, 12),
                error: mediaErr.error, networkState: mediaErr.networkState,
                attempts: mediaErr.attempts,
                hint: '媒体地址失效 / 防盗链拦了 / 需要重新进节取签名；不是脚本逻辑问题',
              });
              this.stop('video_task_unreachable');
              return this._ret('VIDEO_UNREACHABLE');
            }
            logger.warn('PLAYING_CHECK', '视频无法恢复播放，计入失败', {
              section: this._currentTitle, failures: this.failures,
              unstartable: mediaErr.attempts,
            });
            return this._ret('VIDEO_STALLED');
          }
          /* ★ D-099：这里原先是 `progress: true`，**这是错的，而且是致命的错**。
             run.js 看到 progress:true 就做 `machine.failures = 0`（run.js:337-340），
             于是「点播放→没起来（本拍 PENDING）→下一拍确认没动（+1 失败）」这个交替里，
             每两拍就把上一拍的失败清零 → `failures >= maxConsecutiveFailures` **永不成立**
             → `consecutiveNonProgress` 也被清零 → 两道防呆全部失效，
             表现就是「日志一直说在恢复播放，视频一直不动」，只能等 12 小时兜底。
             真机上这就是「点了播放但屏幕不动」的那类投诉。
             等待元数据不是进展：progress 必须是 false。 */
          return this._ret('RESUME_PENDING');
        }
        /* ★ 2026-11-22：失败分支原来只打 {layer: r.layer || 0}，把真正的 reason 吞了
           （失败时 r 没有 layer 字段，恒定输出 0），外部无法定位是命中失败/视口外/跨域。
           这里把 reason / note / rect 一并打出来。 */
        logger.warn('PLAYING_CHECK', '恢复播放失败（未找到播放控件）', {
          layer: r && r.layer != null ? r.layer : null,
          reason: (r && r.reason) || null,
          note: (r && r.note) || null,
          rect: (r && r.rect) || null,
        });
        this.failures += 1;
        return this._ret('RESUME_FAIL');
      }
      /* ★ 2026-10-29：视频确实在走 ⇒ 登记为「本次运行启动过」。
         之前只在上面的补登记分支加了，这里再兜一层：
         只要 currentTime > 0 就说明播放真实发生，可以放心用 ended 判完成。 */
      if ((st.video.currentTime || 0) > 0) this._markVideoStarted(st.video);
      logger.info('PLAYING', '视频播放中', {
        progress: st.video.progress,
        currentTime: st.video.currentTime,
        duration: st.video.duration,
        section: this._currentTitle,
        /* ★ 播放器进度不等于超星认不认。目录里的 jobUnfinishCount 才是硬证据：
             每节待办 = 视频 + 章节测验 ⇒ 2 → 1 表示「视频已被超星记为看完」。
           把这个数一起打出来，主人随时能看到服务端到底认不认。 */
        pending: this._currentPending(st),
      });
      /* ★ 进度停滞检测：paused=false 但 currentTime 长时间不动 = 缓冲耗尽/源失效。
         这时超星不会自己换签名，必须重新加载页面。 */
      if (this._progressStalled(st.video)) {
        const fixed = await this.reloadForFreshVideo();
        if (fixed) return this._ret('VIDEO_RELOADED');
        this.failures += 1;
        /* ★ D-099：停滞（paused=false 但 currentTime 不动）同样可能是媒体硬错。
           同一本账：硬错 → 记到 objectid；够 3 次 → 带名字停机。 */
        const mediaErr2 = this._noteMediaError(st.video);
        if (mediaErr2.hard && mediaErr2.attempts >= 3) {
          logger.error('PLAYING_CHECK', '同一个视频 3 次停滞且媒体硬错，停机（video_task_unreachable）', {
            section: this._currentTitle,
            objectid: String((st.video && st.video.objectid) || '').slice(0, 12),
            error: mediaErr2.error, networkState: mediaErr2.networkState,
            attempts: mediaErr2.attempts, failures: this.failures,
          });
          this.stop('video_task_unreachable');
          return this._ret('VIDEO_UNREACHABLE');
        }
        logger.warn('PLAYING_CHECK', '进度停滞且重载后仍未恢复，计入失败', {
          section: this._currentTitle, failures: this.failures, unstartable: mediaErr2.attempts,
        });
        return this._ret('VIDEO_STALLED');
      }
      /* ★ D-076：本节「在播但毫无进展」的兜底上限。
         实测再现（复现包 R9 的另一种形态）：video.found=true、paused=false，
         但 currentTime 恒为 0、duration 也为 0（播放器没真正起播 / 元数据没加载）。
         此时 _progressStalled 的 `prev > 1` 守卫永远不成立 → _stallTicks 每轮被清零
         → 永远不判停滞 → 无限输出「视频播放中」（自测观测到 41 拍仍在转）。
         这里改用**本节级**判据：真的在前进就复位计时，不前进就累计；
         超过 safety.sectionStuckTimeoutMs 停机 —— 宁可停，也不空转。 */
      /* ★ D-079（复测 v0.3.9 真机）：复位条件必须**按视频**算，不能用「超过历史最大值」。
         现场：1.7.2 一卡两任务点，第 1 个播到 348.7s 平台判完成后页面换到第 2 个，
         currentTime 从 348.7 掉回 3.1 —— 高水位线 348.9 永远越不过去，计时器再没复位，
         183 秒后把**正在正常推进**的视频判成 stuck（换视频不是停滞，是推进）。 */
      const curT = Number(st.video.currentTime) || 0;
      const curKey = this._videoKey(st.video) || '__noKey__';
      const switched = this._lastPlayingKey !== curKey;          /* 换视频了 */
      const sameVideoMoved = !switched && curT > (this._lastPlayingTime || 0) + 0.2;
      if (switched || sameVideoMoved) {
        this._lastPlayingKey = curKey;
        this._lastPlayingTime = curT;
        this._resetSectionWait();
        this._proactiveSnapTicks = 0;
      } else if ((this._maybeProactiveSnapshot(st), this._noteSectionWait())) {
        const dur = Number(st.video.duration) || 0;
        const rs = Number(st.video.readyState) || 0;
        logger.error('PLAYING_CHECK', '同一个视频长时间毫无进展，停机（section_stuck）', {
          title: this._currentTitle,
          objectid: String((st.video && st.video.objectid) || '').slice(0, 12),
          currentTime: curT,
          lastTime: this._lastPlayingTime || 0,
          duration: dur,
          readyState: rs,
          stalledTicks: this._stallTicks || 0,
          waitedMs: this._sectionStuckSince ? (Date.now() - this._sectionStuckSince) : null,
          /* ★ hint 按实际字段生成，不再用固定文案误导排查（复测指出：同一行里
             duration:212.4 + readyState:4 明明说明视频是好的，文案却说「元数据未加载」） */
          hint: (dur <= 0 || rs === 0)
            ? '播放器未真正起播 / 元数据未加载（duration=0 或 readyState=0）'
            : '元数据正常但 currentTime 长时间不动：可能卡缓冲 / 源失效 / 播放器假死',
        });
        this.stop('section_stuck');
        return this._ret('SECTION_STUCK');
      }
      await humanize.pollDelay(); // 轮询节流：播放期间按 CONFIG 节奏休眠，避免热循环
      return this._ret('PLAYING');
    }

    /* —— 无视频：先等待加载，超过阈值按非视频任务点跳过（P3 变体）—— */
    if (!this._videoSeenThisSection && this._waitTicks < this.cfg.safety.maxNoVideoWaitTicks) {
      this._waitTicks += 1;
      logger.info('WAIT_LOAD', '当前节尚未出现视频，等待加载', { tick: this._waitTicks, max: this.cfg.safety.maxNoVideoWaitTicks });
      /* ★ 2026-11-17（D-028）：真机 16.2 实测——点完目录切节后，knowledge/cards iframe
         一直没起来（诊断里 10 个 frame 有 9 个是 about:blank），任务点一个都读不到，
         纯等下去只会撞「连续 9 轮无进展」的防呆。等一半时主动重载当前节页面，等同人工刷新。 */
      await this._kickReloadIfNoTasks();
      await humanize.pollDelay();
      return this._ret('WAIT_LOAD');
    }
    const noVideoTasks = !this._videoSeenThisSection ? this._sectionTaskDone(st) : null;
    const documentOnly = noVideoTasks?.ok && noVideoTasks.kinds.length > 0
      && noVideoTasks.kinds.every((kind) => DOC_KINDS.includes(kind));
    if (!this._videoSeenThisSection && !documentOnly) {
      /* ★ 2026-10-31：从「硬编码跳过」改成「查任务点注册表」（扩展点 E1）。
         行为完全不变 —— 除 video 外目前没有注册任何 handler，所以一律 skip。
         但未来拿到文档/阅读类的真实样本后，只需 registerHandler('document', fn)，
         不用改这里的主循环。
         见 engine/src/learn/taskpoints.js 顶部「怎么升级」。 */
      const kind = this._currentTaskKind(st);
      const quizMode = this._chapterQuizMode();
      const aiEnabled = !!(process.env.CX_LLM_ASK_URL || process.env.CX_LLM_MODEL);
      const decision = await decideTaskPoint(kind, {
        section: this._currentTitle,
        task: this._currentTask(st),
        /* ★ D-083：把开关状态传进去，reason 里才能说清「是被红线挡的，还是开关本来就没开」 */
        quizMode,
        aiEnabled,
      });
      logger.warn('ADVANCE', 'WARN 当前任务点无视频（' + kind + '），按注册表决策处理', {
        section: this._currentTitle,
        kind,
        action: decision.action,
        reason: decision.reason,
        layer: st.toc ? st.toc.layer : 0,
      });
      /* ★ D-083（复测 4.1）：开关与红线冲突时**不许静默**。
         原来这一路只有上面那条泛泛的 warn，用户看不出「我开了 AI，为什么它不答」。
         这里单独给一条能直接对上的日志 + 一个独立计数，让 UI/state 能显示「有几个小节
         本来可以答、但因为不支持而跳过」。每节只记一次（本分支每节只走一次）。 */
      if (kind === TASK_KIND.QUIZ) {
        const conflict = quizMode !== 'skip' || aiEnabled;
        this.counters.skippedQuizUnsupported = (this.counters.skippedQuizUnsupported || 0) + 1;
        if (conflict) {
          logger.warn('QUIZTAB', '开关已开但不支持独立测验小节：本节按红线跳过（不是失败，会计入 skippedQuizUnsupported）', {
            section: this._currentTitle,
            chapterQuiz: quizMode,
            ai: aiEnabled ? 'on' : 'off',
            action: decision.action,
            note: '独立 kind=quiz 小节永不点击；chapterQuiz 只对视频节内的「章节测验标签」生效',
          });
        }
      }
      /* ★ 2026-11-16（D-026）：直播回放任务点。
         它没有 <video>、没有 objectid，播放器在独立的 zhibo 标签页里，
         所以绝不复用下面的「无视频 → 跳过/切节」路径，也不复用 play（视频路径
         强依赖同 frame 的 <video> 与 objectid 对齐）。走专用 handler。 */
      if (kind === TASK_KIND.LIVE || decision.action === 'open_live') {
        return await this.handleLiveTask(st);
      }
      if (decision.action === 'wait') {
        /* handler 认为还要等（异步加载的文档常见） */
        await humanize.pollDelay();
        return this._ret('TASKPOINT_WAIT');
      }
        /* D-073 唯一出口（原 sectionsSkipped += 1） */
      this._videoSeenThisSection = true; // 防重复跳过
      this.failures = 0;                 // 跳过是有效进展
      return this.advanceSection(st, { by: 'taskpoint-unsupported', note: '任务点类型不支持（文档/讨论等），已知边界' });
    }

    /* —— 无目标视频：区分切卡等待、课件卡与播放器异常（D-073）—— */
    /* (a) 刚切过知识卡片：旧卡的 DOM/frame 被换掉，视频元素必然「消失」，这是预期的 */
    if (this._recentlySwitchedCard()) {
      this._logThrottled('card_switch_settle', 10000, () => {
        logger.info('PLAYING_CHECK', '刚切过知识卡片，视频消失属预期（豁免失败计数）', {
          msSinceSwitch: this._cardSwitchAt ? (Date.now() - this._cardSwitchAt) : null,
        });
      });
      await humanize.pollDelay();   /* ★ D-074：原来漏了，40ms 一圈 */
      /* ★ D-099：切卡后的「等渲染稳定」是等待，不是进展。progress:true 会让
         run.js 把 failures 清零（见 RESUME_PENDING 那条注释）→ 真失败被掩盖。 */
      return this._ret('CARD_SWITCH_SETTLE');
    }
    /* (b) 当前卡本来就没有目标视频（如「教学课件」卡）：不是异常 */
    if (documentOnly || this._currentCardHasNoTargetVideo(st)) {
      /* ★ D-074（复测 U4）：**先问并集** —— 末卡无任务点时 doneNow 永远 false，
         并集原来是「判完之后再拦一道」的闸门，永远轮不到 → 本节结不了论 → 空转。
         这里把它升为判据：所有已采集卡的目标点都全绿就结算并切节。 */
      const settled = await this._trySettleByUnion(st, 'no-target-card');
      if (settled) return settled;

      this._logThrottled('card_no_target_video', 10000, () => {
        logger.info('ADVANCE', '当前知识卡片没有目标视频任务点，交回卡片驱动（不判本节）', {
          title: this._currentTitle,
          cards: this._cardScan ? this._cardScan.size : 0,
        });
      });

      /* ★ D-126：无视频节也交给共享章节决策入口。它统一处理已完成结算、
         非媒体任务的推进/等待/停机；本分支只负责「仍需观察时」的通用等待。 */
      const nonMediaStep = await this._resolveSectionHandoff(st, 'no-target-card', null, noVideoTasks ?? this._sectionTaskDone(st));
      if (nonMediaStep) return nonMediaStep;
      /* ★ D-078：先把「结不了论」的现场拍下来（否则复现包是空的） */
      this._maybeProactiveSnapshot(st);
      /* 等待上限：宁可停，也不无限空转（复测 1.5 曾 1240 条 / 6 分 50 秒） */
      if (this._noteSectionWait()) {
        logger.error('ADVANCE', '本节长时间结不了论，停机（section_stuck）', {
          title: this._currentTitle,
          waitedMs: Date.now() - this._sectionStuckSince,
          cards: this._cardScan ? this._cardScan.size : 0,
        });
        this.stop('section_stuck');
        return this._ret('SECTION_STUCK');
      }
      await humanize.pollDelay();   /* ★ D-074：原来漏了 */
      return this._ret('CARD_NO_TARGET_VIDEO');
    }
    /* (c) 真的异常 */
    this.failures += 1;
    logger.warn('PLAYING_CHECK', '视频元素消失', { failures: this.failures });
    return this._ret('VIDEO_GONE');
  }

  /**
   * AI 作答：题干 + 选项交给模型，返回选项索引；失败或未配置返回 -1。
   *
   * 两条通路：
   *   1) CX_LLM_ASK_URL —— 回调宿主（DSH 插件）端点，用 DSH 已配置的模型
   *      （含 our-free-model 的免费模型）。这是主通路。
   *   2) CX_LLM_BASE/CX_LLM_KEY —— 直连 OpenAI 兼容接口（插件内置智谱模型）。
   */
  /**
   * 向模型问一道题。
   *
   * @param {string} question 题干文本（超星是密文，仅作兜底）
   * @param {Array} options   选项 [{i, letter, label}]
   * @param {string} imageB64  该题的截图 base64（PNG）。超星题干是加密字体，
   *                          DOM 读出来是密文，只有截图才是明文——有图就以图为准。
   */
  async askAI(question, options, imageB64, kind) {
    const askUrl = process.env.CX_LLM_ASK_URL || '';
    const base = process.env.CX_LLM_BASE || '';
    const key = process.env.CX_LLM_KEY || '';
    const envModel = process.env.CX_LLM_MODEL || '';
    if (!options || !options.length) return -1;
    if (!askUrl && !(base && key && envModel)) return -1;

    /* 决策层已抽到 engine/src/core/ai.js：这里只提供可插拔 transport，
       范围锁 / prompt 构造 / 严格解析 / 审计 全部交给 ai.decide()。
       ai 模块只返回选项下标，永不碰页面；点选与提交仍在本状态机原逻辑。 */
    const cfgAi = (this.cfg && this.cfg.ai) || {};
    const timeoutMs = Number(cfgAi.timeoutMs) > 0 ? Number(cfgAi.timeoutMs) : 20000;

    /* transport 抽到 _aiTransport()，与 askAIBatch 共用同一套通路 */
    const transport = this._aiTransport(timeoutMs);

    const r = await aiCore.decide({
      kind: kind || '',
      question,
      options,
      image: imageB64 || '',
      cfg: { ai: cfgAi },
      transport,
    });
    if (r && !r.ok && r.code) {
      /* D-131：把上游 error/upstreamCode 也打出来。原来只有 {code, model, ms}，
         503 的 body 被吞掉，日志里看不出是 `sc.wait is not a function` 这种插件内部错误。
         排查时只需要 grep 这一行，不用再去手工打宿主路由。 */
      const logFields = { code: r.code, model: r.model, ms: r.ms };
      if (r.error) logFields.error = r.error;
      if (r.upstreamCode) logFields.upstreamCode = r.upstreamCode;
      logger.warn('QUIZ', 'AI 未给出可用答案，回退原逻辑', logFields);
    }
    return r && r.ok && r.index >= 0 ? r.index : -1;
  }

  /**
   * 构造「模型传输层」——`askAI`（逐题）与 `askAIBatch`（批量）共用同一套通路。
   *
   * 两条通路（与旧 askAI 内联实现完全一致，行为不变）：
   *   1) CX_LLM_ASK_URL —— 回调宿主（DSH 插件）端点，用 DSH 已配置的模型
   *   2) CX_LLM_BASE/CX_LLM_KEY —— 直连 OpenAI 兼容接口
   *
   * transport 只负责「把 prompt 送出去、把文本拿回来」，返回值固定为
   * `{ok:true, text, model}`；失败抛错，由 ai.js 的 decide/decideBatch 统一重试/判错。
   * **不做任何题目推理**（决策层在 engine/src/core/ai.js）。
   *
   * @param {number} timeoutMs 单次请求超时
   * @param {number} [maxTokens] 直连通路的 max_tokens；缺省 16（逐题只回一个字母）
   */
  _aiTransport(timeoutMs, maxTokens) {
    /* ★ D-065：传输层改为「provider 注册表 + 回退链」（engine/src/core/ai-providers.js）。
       原来这里是写死的两个 if 分支（宿主回调 / 直连），加供应商要改本函数本体；
       现在只按配置挑通道，新增供应商用 aiProviders.registerProvider() 注册即可。
       契约不变：({prompt,image}) → {ok,text,model,by}；全部通道失败才抛错。 */
    const cfgAi = (this.cfg && this.cfg.ai) || {};
    return aiProviders.createTransport({
      env: process.env,
      cfgAi,
      timeoutMs: Number(timeoutMs) > 0 ? Number(timeoutMs) : undefined,
      maxTokens: Number(maxTokens) > 0 ? Number(maxTokens) : undefined,
    });
  }
  /**
   * 批量作答：一次把一批题投给模型，拿回「每题选哪个下标」。
   *
   * 边界（与 askAI 同宗）：
   *   - 本方法**只做传输**，prompt 拼装 / 严格解析 / 范围校验 全在
   *     `engine/src/core/ai.js` 的 `decideBatch()`，本层绝不推理「题目 → 字母」。
   *   - **不碰页面**：点选与保存/提交仍由 handleQuiz 原逻辑执行。
   *
   * @param {Array<{id,type,question,options}>} items 一批题
   * @returns {Promise<null|{ok:true,answers,unresolved,dropped,model,ms}>}
   *   未配置模型环境 或 异常 → null（调用方据此回退逐题）
   */
  async askAIBatch(items) {
    const askUrl = process.env.CX_LLM_ASK_URL || '';
    const base = process.env.CX_LLM_BASE || '';
    const key = process.env.CX_LLM_KEY || '';
    const envModel = process.env.CX_LLM_MODEL || '';
    /* 环境判据与 askAI 完全一致：两条通路二者其一即可，都没有就只能逐题 */
    if (!Array.isArray(items) || !items.length) return null;
    if (!askUrl && !(base && key && envModel)) return null;

    const cfgAi = (this.cfg && this.cfg.ai) || {};
    const timeoutMs = Number(cfgAi.timeoutMs) > 0 ? Number(cfgAi.timeoutMs) : 20000;
    try {
      /* 批量一次要回多条 JSON，max_tokens 不能按逐题的 16 卡死 */
      const transport = this._aiTransport(timeoutMs, 1024);
      const r = await aiCore.decideBatch({ items, cfg: { ai: cfgAi }, transport });
      return r;
    } catch (e) {
      logger.warn('AI', '批量答题失败', { err: String((e && e.message) || e).slice(0, 120) });
      return null;
    }
  }

  /**
   * 章内「章节测验」处理。
   *
   * 学习通每看完一节视频，本章往往还有一个「章节测验」子任务（在 .prev_ul 里，
   * 标题含「章节测验」）。题目并不在顶层页面，而是按需加载进 popFrameId iframe
   * （平时是 about:blank 空页），所以必须先点开标签页、等题目加载，再交给
   * handleQuiz 作答。
   *
   * @returns {'handled'|'none'|'pending'|'skipped'}
   *   handled = 已作答（含人工模式暂停）；none = 本章无测验；pending = 正在等题目加载
   */
  /**
   * 取当前节所属的章标题（目录里最后一个 chapterHeader 且位于当前项之前）。
   * 章节测验是「章级」子任务，同一章的多节共用同一个测验入口，
   * 所以去重必须按章而不是按节。
   */
  currentChapterTitle(st) {
    const toc = st && st.toc;
    const items = (toc && toc.items) || [];
    if (!items.length) return this._currentTitle;
    let curIdx = items.findIndex((x) => x.current);
    if (curIdx < 0 && this._lastCurIdx != null && this._lastCurIdx >= 0) curIdx = this._lastCurIdx;
    if (curIdx < 0) curIdx = 0;
    let chapter = '';
    for (let i = 0; i <= curIdx && i < items.length; i++) {
      if (items[i].chapterHeader) chapter = items[i].title;
    }
    return chapter || ('§' + curIdx);
  }

  /**
   * 章节测验处理策略（唯一判定入口）。
   *   'skip'   完全不碰
   *   'save'   作答后只点「保存」存草稿，绝不交卷（默认）
   *   'submit' 作答后真交卷（必须主人明确打开）
   *   'none'   只填选项，不点任何按钮
   *
   * 优先级：CX_QUIZ_MODE（宿主/CLI 显式下传，宿主配置 chapterQuiz 的镜像）
   *        → 配置文件 safety.answerChapterQuiz / chapterQuizSubmitMode
   *        → 'save'
   * 说明：引擎与宿主不是同一个进程，引擎读不到宿主的 state/config.json，
   *       所以宿主必须用环境变量把策略传下来；直接跑引擎时才用配置默认值。
   * @returns {'skip'|'save'|'submit'|'none'}
   */
  _chapterQuizMode() {
    const env = String(process.env.CX_QUIZ_MODE || '').toLowerCase();
    if (env === 'skip' || env === 'save' || env === 'submit' || env === 'none') return env;
    const s = (this.cfg && this.cfg.safety) || {};
    if (s.skipChapterQuiz === true) return 'skip';
    if (s.answerChapterQuiz === true) {
      const m = String(s.chapterQuizSubmitMode || 'save').toLowerCase();
      if (m === 'submit' || m === 'save' || m === 'none') return m;
      return 'save';
    }
    return 'save';
  }

  /**
   * ★★ D-120：「测验要不要**作答**」—— 与 `_chapterQuizMode()` 不是同一个问题。
   *
   * `_chapterQuizMode()` 答的是「主人允许怎么处理测验」（skip/save/submit/none）。
   * 但 `handleQuiz` 里还有一条更靠前的规则（D-038，主人原话「没配 AI 通道时…直接不答」）：
   * **没有 AI 通道 = 不答**，等价于 skip。若两条路各自解释模式，就会互相打架：
   *   · 并集若按 `_chapterQuizMode() !== 'skip'` 去挡「测验没做」，而实际 handleQuiz
   *     把 save + 无 AI 判成 skip → 测验永远没人做、并集永远不放行 → **死锁**。
   * 所以「要不要做」只有这一个判据，并集 / 触发点 / 收尾闸门全部问它。
   *
   * @returns {boolean} true = 本节测验会真的被作答（因此不许被当作「已完成」跳过）
   */
  _quizAnswering() {
    try {
      if (this._chapterQuizMode() === 'skip') return false;
      /* 与 handleQuiz 的 useAi 判据**逐字一致**（同一份环境变量，不许各写一份） */
      return !!(process.env.CX_LLM_ASK_URL || process.env.CX_LLM_MODEL);
    } catch (_) { return false; }
  }

  /**
   * ★★ D-120：本节「服务端认为还没做完」的章节测验任务点。
   *
   * 为什么需要它：`sectionTaskDone()` 只统计 AUTO_KINDS（quiz 故意不在里面，
   * D-088/D-074 的理由仍然成立 —— 「永远差一个」），所以「测验还没做」这件事
   * 在 auto 口径里根本不可见，并集就会把「视频绿 + 测验没做」判成全绿。
   * 这里按**服务端清单**单独取 quiz 项，不与 AUTO_KINDS 混口径。
   *
   * 读不到清单 → 返回 null（**不猜**；调用方按「无法判定」走旧行为）。
   *
   * @returns {null|{total:number, pending:Array}}
   */
  _pendingQuizTasks(st) {
    try {
      const cur = this._currentTocItem(st) || {};
      const inv = this._lastInventory;
      const tasks = (inv && Array.isArray(inv.tasks)) ? inv.tasks : [];
      if (!tasks.length) return null;
      const r = scopeTasksToSection(tasks, String(cur.chapterId || ''));
      if (!r || r.stale) return null;
      const quiz = (r.scoped || []).filter((t) => String((t && t.kind) || '') === 'quiz');
      return {
        total: quiz.length,
        pending: quiz.filter((t) => t.finished !== true),
      };
    } catch (_) { return null; }
  }

  /**
   * ★★ D-121：**本章测验还有没有「够得着」的入口？**
   *
   * 【为什么必须问这一句 —— 2026-12-07 真机 11.3 现场】
   *   D-120 让并集「看得见测验」之后，这一节变成了**无限重播**：
   *     · 并集判 false（测验没做）→ 不许结算
   *     · 回落视频路径 → 目录 unfinish=1 而页内视频绿 → D-085「矛盾就继续播」
   *     → 一个早就播完的视频被反复重播，测验仍然一个字没写。
   *   真机证据（引擎自己存的卡片快照）：
   *     taskKinds {ppt:2, video:2, quiz:1}；quiz{finished:false, label:'任务点未完成', objectid:''}
   *     `[QUIZTAB] tabPresent:false decision:"no-quiz-tab"`，DOM 里连「测验」二字都没有。
   *   也就是说：**这一节的测验在页面上没有任何入口**（不是「走不到」）。
   *   在这种情况下「拦住并集」只会把空转变成死循环 —— 拦住必须换来一个动作，换不来就别拦。
   *
   * 【判据：还有两条路可走】
   *   1) 当前页有「章节测验」标签 → 能开
   *   2) 本节还有别的卡片没扫完 → 测验可能是另一张卡上的标签（`_cardCollect.state`）
   *   都不成立 → 够不着，不拦、不猜、也不假装处理过。
   *
   * @returns {boolean}
   */
  _quizReachable(st) {
    try {
      /* ★★★ D-124（2026-12-09 真机）：**卷子就在页面上，这也算够得着。**
         D-121 当时（2026-12-07）判定「11.3 的测验在页面上没有任何入口」是**当时的事实**：
         那一拍只挖到 knowledge/cards 这一层，卷子在更深的第三层 iframe 里
         （cards → ananas/modules/work/index.html → mooc-ans/work/doHomeWorkNew），
         探针没挖到底，所以看起来「哪儿都没有」。
         2026-12-08 逐帧实测后确认：11.3 的章节测验是**页面底部内嵌**的一整张卷子
         （18 题，`.TiMu.newTiMu` 18 个），根本不需要点任何标签。

         于是 D-121 的判据补上第三条路：**当前探针已经看到题块** → 够得着。
         否则 st.quiz.present 为真、handleQuiz 那条路现成可走，却被这里判死，
         最后以 chapter-quiz-unreachable 结账（真机 04:15:28 就是这个结局）。 */
      const q = st && st.quiz;
      if (q && q.present && Array.isArray(q.blocks) && q.blocks.length) return true;
      const tab = st && st.quizTab;
      if (tab && tab.present) return true;
      const col = this._cardCollect;
      if (!col) return false;                      /* 没有采集记录 → 无法证明还有卡 → 不算够得着 */
      /* 归属必须用与 `_cardsUnionDone` 同一口径（cur.chapterId），不许另编一个键 */
      const cur = this._currentTocItem(st);
      const secKey = String((cur && cur.chapterId) || '');
      if (!secKey || col.key !== secKey) return false;
      if (col.state === 'pending' || col.state === 'timeout') return true;
      /* multi 但还有卡没登记完 → 仍可能切过去 */
      if (col.state === 'multi' && Array.isArray(col.cards)) {
        const scanned = this._cardScan ? this._cardScan.size : 0;
        if (scanned < col.cards.length) return true;
      }
      return false;
    } catch (_) { return false; }
  }

  /**
   * ★★ D-120：`greenEarly` 从 tick 里的内联 IIFE 抽成方法 —— **因为它现在有两个调用方**。
   *
   * 抽出来的直接原因是 Issue #2：并集出口（`_trySettleByUnion`）在 `greenEarly` 判断
   * **之前**就结算了，于是「平台已标绿但视频还没播到判定线，继续播」这道守卫被绕过
   * （复测日志：只播 362.6/412.1 秒＝88% 就切节）。同一个判据写两份必然只改到一份，
   * 所以只留一份。
   *
   * @param {object} st       gatherState 结果
   * @param {object} [doneNow] 已算好的「视频任务是否完成」，不传则自行计算
   * @returns {boolean} true = 平台已绿但本次还没播到判定线 → 应该继续播，不许切节
   */
  _videoGreenEarly(st, doneNow) {
    try {
      const dn = doneNow || (this._currentSectionDone(st)
        ? { ok: true, by: 'toc-section-done' }
        : this._videoTaskDone(st));
      if (!dn || !dn.ok) return false;
      const v = st && st.video;
      if (!v || !v.found) return false;
      if (!this._isVideoStartedHere(v)) return false;               /* 进来时就是绿的 → 不算提前 */
      if (v.ended) return false;                                    /* 真播完了 */
      /* ★ D-073（复测报告 A 类）：**进节时平台就已经标绿** → 「上次已看完」，
         不是「本次起播后被推动」，绝不能再推着播（1.3 卡 0 从 85.9% 白播到 98.4%）。
         注意判据是「进节时平台已绿」，不是「进节进度 >= 98.5%」—— 复测案例进节 85.9% 就已经绿了。 */
      if (this._doneAtEntry(v)) return false;
      const ratio = Number(this.cfg && this.cfg.video && this.cfg.video.progressDoneRatio);
      return (Number(v.progress) || 0) < (ratio > 0 ? ratio : 98.5);  /* 未到判定线 */
    } catch (_) { return false; }
  }

  /**
   * ★ D-083（复测 4.1 第二条）：视频节「所有视频播完」这一刻，把**测验决策**打出来。
   *
   * 为什么必须加：`maybeHandleChapterQuiz` 只在这条路径上被调用，而且「没有测验标签」
   * 时它**静默 return 'none'**（`machine.js` 那行 `if (!tab || !tab.present) return 'none'`）。
   * 于是复测看到「QUIZTAB 零行」时，无法区分两种完全不同的情况：
   *   (a) 这些视频节本来就没有测验标签 → 开关没问题，只是没东西可答；
   *   (b) 有标签但根本没走到这段代码 → 那才是 bug。
   * 这一行把两件事分开，每节一次，节流到「同一节不重复打」。
   */
  _noteQuizDecision(st) {
    try {
      const chapter = this.currentChapterTitle(st);
      const tab = st && st.quizTab;
      const present = !!(tab && tab.present);
      const mode = this._chapterQuizMode();
      const ai = !!(process.env.CX_LLM_ASK_URL || process.env.CX_LLM_MODEL);
      let decision;
      if (mode === 'skip') decision = 'skip-by-mode';
      else if (!present) decision = 'no-quiz-tab';
      else if (this._quizTabDoneFor === chapter) decision = 'already-handled-this-chapter';
      else decision = 'will-open-tab';
      const payload = {
        section: this._currentTitle,
        chapter,
        tabPresent: present,
        tabTitle: (tab && tab.title) || '',
        chapterQuiz: mode,
        ai: ai ? 'on' : 'off',
        decision,
      };
      /* 返回给测试/调用方；日志按「同一节」节流，返回值不节流。 */
      this._quizDecision = payload;
      /* ★ D-084 修：节流键必须带上 `decision`。
         本方法现在会被调两次（tick 第一拍 + 视频播完那一刻），而**决策本身可能变**：
         第一拍页面上还没渲染出测验标签（no-quiz-tab），播完时标签出现了（will-open-tab）。
         原键只看「节」，于是第二次的真实变化被节流吞掉 —— 又变成「看见的是旧决策」，
         等于把刚接上的可证伪性重新堵死。带 decision 后：同节同决策不重复，
         决策一变必打一条。 */
      const key = String(this._currentTitle || '') + '|' + String(chapter || '') + '|' + String(this._currentChapterIdValue || '')
        + '|' + String((payload && payload.decision) || '');
      if (this._quizDecisionKey !== key) {
        this._quizDecisionKey = key;
        logger.info('QUIZTAB', '章节测验决策（D-083：区分「没标签」与「没走到」）', payload);
      }
      return payload;
    } catch (_) { return this._quizDecision || null; }
  }

  /**
   * ★★ D-120（Issue #2 第 1 条）：**本节只剩章节测验时，主动去把测验做掉。**
   *
   * 【为什么需要新的触发点】
   *   `maybeHandleChapterQuiz` 原来全文只有一个调用点，位于 `playedEnough` 分支
   *   （「本次播到 98.5% 或 ended」）。于是凡是**没在本轮播到判定线**的节，
   *   永远走不到它 —— 尤其是「视频上次就播完了、这次进来只剩测验」的节
   *   （复测 4.8/4.9/5.1/5.2/5.3 这类，以前只能被判 skipped）。
   *   这次复测的课是「视频一进来就绿、欠的只有测验」，正好全在这条死路上。
   *
   * 【为什么要放在视频路径**之前**，以及为什么敢】
   *   D-115 的教训是反过来的：测验出口不许抢在视频前面把本节判结束。
   *   这里**不是判结束**，是「去把该做的题做了」，所以判据必须证明
   *   「本节除了测验没有别的活」才动手：
   *     1. 策略上要作答（`_quizAnswering()`：非 skip 且配了 AI）
   *     2. 服务端清单里确实有未完成的 quiz 项
   *     3. 没有未播的媒体任务点（视频优先，D-115 原样）
   *     4. 文档类欠账要么没有，要么能被「只剩测验」解释掉（`_quizOnlyRemainder`）——
   *        页内 class 滞后会把早做完的 PDF 报成未完成，这条判据只认服务端数字
   *   四条全过才点测验标签；任何一条不成立就返回 null，让主循环按原路走。
   *
   * @returns {Promise<null|object>} 非 null = 本拍已打开测验（或已处理），上层直接返回
   */
  async _chapterQuizStep(st) {
    try {
      if (!this._quizAnswering()) return null;
      if (this._quizTabOpened) return null;                 /* 已在测验页，交给 continueChapterQuiz */
      const chapter = this.currentChapterTitle(st);
      if (this._quizTabDoneFor === chapter) return null;    /* 本章已处理过 */

      /* 1) 视频优先：还有没播完的媒体任务点 → 回去播（D-115 / Issue #1） */
      const pv = this._sectionPendingVideos(st);
      if (pv && pv.ok && Array.isArray(pv.pending) && pv.pending.length) return null;

      /* 1b) ★★ D-131（issue #2 第 7 节）：**媒体被 D-085 否决时，本步必须让位。**
         【死锁现场（xlx924 真机，7 节）】
           04:29:38 PLAYING 视频播放中 {"progress":0.1,"currentTime":0.8,"duration":953.5}
           04:29:39 D-085：页内绿标与目录矛盾 → 判定为假绿，**继续播**
           04:29:44 D-120：还有章节测验没作答 → **先去做测验**
           04:29:52 本节结算：本次没播过 → skipped+1 {"played":false,"maxAdvanceSec":0}
         两条守卫互相抵消，代价是**视频一帧没播**。

         【为什么会抵消】
           上面第 1 步用的是 `_sectionPendingVideos` —— **页内 `finished` 口径**，
           视频任务点带 ans-job-finished 就算「没有待播视频」，于是放行去测验；
           而 D-085 用的是**目录 + 进度**口径，判这个绿是假的、要求继续播。
           两个口径打架时，谁后执行谁赢 —— D-120 抢走了播放。

         【为什么让位的是 D-120 而不是削弱 D-085】
           我先试过反过来改（让 D-085 在「未完成非媒体任务点够解释 unfinish」时不否决），
           **全量测试当场撞红 `engine/d085-green-veto.test.cjs` 5 项**：
           D-085 的真机事故原型（video 绿 + document 未完成 + unfinish=1 + 进度 3.4%）
           与 xlx924 现场**数据形状完全一样**，那条规则分不开「账记在测验上」和
           「账记在视频上」，只会把一次真机事故换来的保护整个撤掉（22 节全跳过、0 错误）。
           已撤销，改法见 judge.js 里的留档注释。

         【收敛性】
           否决只在进度 < greenVetoMinProgress（默认 30%）时成立；视频真播起来、
           进度越过 30% 后否决自然消失，D-120 下一拍就能接手 —— 不会无限重播，
           代价只是「宁可多播一次」，与 D-085 自己的取向一致。 */
      const vt = this._videoTaskDone(st);
      if (vt && vt.vetoed === true) {
        this._logThrottled('d120_yield_to_media_veto', 20000, () => {
          logger.info('ADVANCE', 'D-131：媒体被 D-085 判为假绿（目录/进度口径）→ D-120 让位，先把视频播掉', {
            title: this._currentTitle, by: vt.by,
            note: '避免 D-085「继续播」与 D-120「先做测验」互相抵消；视频越过判定线后本步自动恢复',
          });
        });
        return null;
      }

      /* 2) 服务端清单里必须有未完成的测验；读不到就不猜 */
      const pq = this._pendingQuizTasks(st);
      if (!pq || !pq.pending.length) return null;

      /* 3) 文档欠账：只认服务端口径。页内 class 说她没做完、而服务端说她做完了 → 不算欠账 */
      const sec = this._sectionTaskDone(st);
      const docPending = (sec && sec.ok === true && sec.done === false)
        ? (Array.isArray(sec.pendingKinds) ? sec.pendingKinds : []).filter((k) => DOC_KINDS.indexOf(String(k)) >= 0)
        : [];
      if (docPending.length) {
        const quizOnly = this._quizOnlyRemainder(st);
        if (!quizOnly.only) {
          this._logThrottled('d120_quiz_step_doc_first', 20000, () => {
            logger.info('ADVANCE', 'D-120：本节还有文档类欠账，先去处理文档（测验稍后）', {
              title: this._currentTitle, docPending, chapterQuiz: this._chapterQuizMode(),
            });
          });
          return null;
        }
      }

      /* 4) 四个条件都成立 → 点开测验
         ★ D-124：没有标签时先看「题块是不是已经在页面上」（内嵌卷子）。
         真机 11.3：卷子挂在 cards → work/index.html → doHomeWorkNew 三层 iframe 里，
         `.TiMu` 18 个，但 tabPresent=false。
         旧代码在这里 `return null`，于是控制流回到视频路径 —— 而视频早就播完了，
         最后以 page-video-task-finished 结算（真机 04:20:03 就是这个结局，
         报告里还带着 page-video-task-finished 的 tier:1/unverified 标签）。 */
      const tab = st && st.quizTab;
      if (!tab || !tab.present) {
        const q0 = st && st.quiz;
        if (q0 && q0.present && Array.isArray(q0.blocks) && q0.blocks.length) {
          const r0 = await this.maybeHandleChapterQuiz(st);
          if (r0 === 'pending' || r0 === 'handled') {
            logger.info('ADVANCE', 'D-124：本节只剩章节测验，且是页面内嵌卷子（无标签）→ 直接去作答', {
              title: this._currentTitle, chapter, pendingQuiz: pq.pending.length,
              blocks: q0.blocks.length, chapterQuiz: this._chapterQuizMode(), result: r0,
            });
            return this._ret('CHAPTER_QUIZ_OPENED');
          }
          return null;
        }
        /* 没有测验标签、也没有题块：可能是卷子还没挂载完。**不猜**，留给逐卡采集/播放结束那条老路。
           但要留痕（Issue #2 第 3 条：观测通道不许静默）。 */
        this._logThrottled('d120_quiz_step_no_tab', 20000, () => {
          logger.info('ADVANCE', 'D-120：只剩测验，但页面上找不到「章节测验」标签 —— 本拍不动手', {
            title: this._currentTitle, chapter,
            pendingQuiz: pq.pending.length, chapterQuiz: this._chapterQuizMode(),
            note: '老路（播放结束那一刻）仍会尝试打开；这里只留痕，不假装处理过',
          });
        });
        return null;
      }

      const r = await this.maybeHandleChapterQuiz(st);
      if (r === 'pending' || r === 'handled') {
        logger.info('ADVANCE', 'D-120：本节只剩章节测验 → 已在播完视频之前主动去作答', {
          title: this._currentTitle, chapter, pendingQuiz: pq.pending.length,
          chapterQuiz: this._chapterQuizMode(), result: r,
          note: 'Issue #2：原实现只在「本次播到判定线」那一拍才会打开测验',
        });
        return this._ret('CHAPTER_QUIZ_OPENED');
      }
      return null;
    } catch (e) {
      logger.warn('ADVANCE', 'D-120 测验触发点异常（不影响主流程）', {
        err: String((e && e.message) || e).slice(0, 120),
      });
      return null;
    }
  }

  async maybeHandleChapterQuiz(st) {
    /* ★★★ 2026-10-31 修：开关只认配置，不再读环境变量 ★★★
       原实现是：
           if (String(process.env.CX_QUIZ_MODE || '') === 'skip') return 'none';
       宿主 index.js 每次 spawn 都设 CX_QUIZ_MODE=skip，所以**插件跑时**安全；
       但直接 `node engine/chaoxing-autolearn.js --mode=...`（README 教的用法）
       这个变量是空的 → 条件不成立 → 继续往下 → **点开章节测验标签**。
       同一个引擎两种入口两种行为，这是最容易出事的那种不一致。

       现在只认配置 safety.skipChapterQuiz（默认 true），与入口无关。 */
    if (this._chapterQuizMode() === 'skip') {
      return 'none';
    }
    // 本章已处理过测验 → 不重复（测验是章级任务，同章多节共用）
    const chapter = this.currentChapterTitle(st);
    if (this._quizTabDoneFor === chapter) return 'none';
    const tab = st.quizTab;
    /* ★ D-124：没有「章节测验」标签，但题块已经在页面上（内嵌卷子）→ 不用点标签，
       直接交给主 tick 的 P2 分支（`st.quiz.present` → handleQuiz）去作答。
       真机 11.3：卷子在页面底部内嵌，`tabPresent:false`，但 `.TiMu` 有 18 个。 */
    if (!tab || !tab.present) {
      const q0 = st && st.quiz;
      if (q0 && q0.present && Array.isArray(q0.blocks) && q0.blocks.length) {
        const nk2 = String(this._currentTitle || '') + '|inline|' + q0.blocks.length;
        if (this._quizNoTabKey !== nk2) {
          this._quizNoTabKey = nk2;
          logger.info('QUIZTAB', '本章测验是页面内嵌卷子（无标签）→ 直接作答', {
            section: this._currentTitle, chapter, chapterQuiz: this._chapterQuizMode(),
            blocks: q0.blocks.length, frameUrl: String((st.quiz && st.quiz.frameUrl) || '').slice(0, 80),
            note: 'D-124：真机 11.3 的卷子在 cards → work/index.html → doHomeWorkNew 三层 iframe 里',
          });
        }
        this._quizTabOpened = true;          /* 让 P2 之后的 continueChapterQuiz 分支也能接管 */
        this._quizTabWaitTicks = 0;
        this._quizTabChapter = chapter;
        return 'pending';
      }
    }
    /* ★ D-083：这条静默返回是本轮「不可观测」的根源 —— 保持返回语义不变，
       但补一行原因，配合 _noteQuizDecision 一起看。
       ★ 必须按节节流：视频播完那一拍会反复进这里，不节流会每拍刷一行（实测 11 行/节），
         既吵又拖慢 tick（真机上还可能把「无进展」判据推向误杀）。 */
    if (!tab || !tab.present) {
      const nk = String(this._currentTitle || '') + '|' + String(chapter || '');
      if (this._quizNoTabKey !== nk) {
        this._quizNoTabKey = nk;
        logger.info('QUIZTAB', '本节没有「章节测验」标签，按无测验处理（不是失败）', {
          section: this._currentTitle, chapter, chapterQuiz: this._chapterQuizMode(),
        });
      }
      return 'none';
    }

    // 还没点开过测验标签 → 点它
    const r = await this.clickFound(tab.frameId, 'quizTab');
    if (!r.ok) {
      logger.warn('QUIZTAB', '章节测验标签点击失败，跳过本章测验', { reason: r.reason, title: tab.title, chapter });
      this._quizTabDoneFor = chapter;
      return 'none';
    }
    this._quizTabOpened = true;
    this._quizTabWaitTicks = 0;
    this._quizTabChapter = chapter;
    logger.info('QUIZTAB', '已切换到章节测验，等待题目加载', { title: tab.title, chapter, layer: r.layer });
    return 'pending';
  }

  /**
   * 已切到章节测验标签后的续作：等题目加载出来。
   * 作答由主 tick 的 P2 分支完成（题目出现时会被 st.quiz 捕获）。
   * @returns {'handled'|'pending'}
   */
  async continueChapterQuiz() {
    if (this._quizTabWaitTicks < this.cfg.safety.maxLoadRetries) {
      this._quizTabWaitTicks += 1;
      await humanize.pollDelay();
      /* 已提交过的章节测验：作业页会跳到「批阅页」selectWorkQuestionYiPiYue，
         页面里没有题目可答。这种情况不是「加载失败」，而是「本测验已完成」，
         必须识别出来，否则会一直等到超时，再因为切不回视频标签而误判成页面异常。 */
      if (await this.quizAlreadySubmitted()) {
        logger.info('QUIZTAB', '检测到该章节测验此前已提交（批阅页），跳过作答', { chapter: this._quizTabChapter || this._currentTitle });
        this._quizTabDoneFor = this._quizTabChapter || this._currentTitle;
        this._quizTabOpened = false;
        this._quizTabWaitTicks = 0;
        await this.switchBackToVideoTabAnyFrame(this._lastState);
        return 'handled';
      }
      const q = await this.findQuizInFrames();
      if (!q) {
        logger.info('QUIZTAB', '章节测验题目尚未加载，继续等待', { tick: this._quizTabWaitTicks, max: this.cfg.safety.maxLoadRetries });
        return 'pending';
      }
      logger.info('QUIZTAB', '章节测验题目已就绪', { options: (q.options || []).length });
      return 'handled';
    }
    logger.warn('QUIZTAB', '章节测验题目加载超时，跳过', { chapter: this._quizTabChapter || this._currentTitle });
    this._quizTabDoneFor = this._quizTabChapter || this._currentTitle;
    this._quizTabOpened = false;
    /* ★ 必须切回视频标签：停留在测验标签上视频区已被替换，
       主循环下一轮会看到「视频元素消失」，连续 3 次就误判成页面异常而 FATAL。 */
    await this.switchBackToVideoTabAnyFrame(this._lastState);
    return 'handled';
  }

  /**
   * 判断当前章节测验是否「此前已提交」。
   *
   * 超星作业已提交后，作业 frame 会跳到批阅页：
   *   /mooc-ans/work/selectWorkQuestionYiPiYue?...
   * 该页没有 .TiMu.newTiMu 题块，所以「找不到题目」不等于「加载失败」。
   */
  async quizAlreadySubmitted() {
    const adapter = this.adapter;
    let frames = [];
    try { frames = await adapter.getFrameDocuments(); } catch (_) { return false; }
    for (const f of frames) {
      const u = String(f.url || '');
      if (/selectWorkQuestion|workAnswerDetail/i.test(u)) return true;
    }
    return false;
  }

  /**
   * 答完章节测验后切回「视频」标签。
   * 学习通同一章内，「1视频 / 2章节测验」是并列标签；停留在测验标签上，
   * 视频元素不存在 → 主循环会把本节误判成「非视频任务点」直接跳过。
   */
  async switchBackToVideoTab(st) {
    try {
      const tab = st && st.quizTab;
      const frameId = (tab && tab.frameId) || (st && st.frames && st.frames[0] && st.frames[0].frameId);
      if (!frameId) return false;
      const r = await this.clickFound(frameId, 'videoTab');
      if (r.ok) {
        logger.info('QUIZTAB', '已切回视频标签', { layer: r.layer });
        await humanize.sectionCooldown();
        this._videoSeenThisSection = false;
        this._waitTicks = 0;
        return true;
      }
      logger.warn('QUIZTAB', '切回视频标签失败', { reason: r.reason });
    } catch (e) {
      logger.warn('QUIZTAB', '切回视频标签异常', { err: String((e && e.message) || e).slice(0, 120) });
    }
    return false;
  }

  /**
   * 在所有 frame 里找「视频」标签并点回。
   *
   * 「1视频 / 2章节测验」这组标签在 .prev_ul 里，属于章内子任务列表 ——
   * 实测它既可能出现在顶层 frame，也可能出现在内容 frame，
   * 所以不能只盯着 st.quizTab.frameId 一个 frame 找。
   */
  async switchBackToVideoTabAnyFrame(st) {
    const adapter = this.adapter;
    let frames = [];
    try { frames = await adapter.getFrameDocuments(); } catch (_) { frames = []; }
    const inst = installProbeExpression(this.cfg);
    const order = [];
    const tb = st && st.quizTab && st.quizTab.frameId;
    if (tb) order.push(frames.find((f) => f.frameId === tb));
    for (const f of frames) if (!order.includes(f)) order.push(f);
    for (const f of order) {
      if (!f) continue;
      if (f.url && /^about:blank/.test(f.url)) continue;
      try {
        await adapter.evalInFrame(f.frameId, inst);
        const hit = await adapter.evalInFrame(f.frameId, '__cx.find("videoTab",null)');
        if (!hit || !hit.ok) continue;
        const r = await this.clickFound(f.frameId, 'videoTab');
        if (r.ok) {
          logger.info('QUIZTAB', '已切回视频标签', { layer: r.layer, frameId: f.frameId.slice(0, 10), note: r.note });
          await humanize.sectionCooldown();
          this._videoSeenThisSection = false;
          this._waitTicks = 0;
          return true;
        }
      } catch (_) { /* 该 frame 不可达就跳过 */ }
    }
    logger.warn('QUIZTAB', '未能在任何 frame 找到「视频」标签');
    return false;
  }

  /** 在所有 frame 里找可解析的题目（测验页加载后题目在 popFrameId 内） */
  async findQuizInFrames() {
    const frames = await this.adapter.getFrameDocuments();
    const inst = installProbeExpression(this.cfg);
    for (const f of frames) {
      if (f.url && /^about:blank/.test(f.url)) continue;
      try {
        await this.adapter.evalInFrame(f.frameId, inst);
        const probe = await this.adapter.evalInFrame(f.frameId, '__cx.probeAll()');
        const q = probe && probe.quiz;
        if (q && q.present && q.parseable && (q.options || []).length) {
          return Object.assign({}, q, { frameId: f.frameId });
        }
      } catch (_) { /* 该 frame 不可达就跳过 */ }
    }
    return null;
  }

  /**
   * 输出题目事件（只读：不调用模型、不点击页面）。
   *
   * ★ 2026-12-19：超星章节测验的题面是 font-cxsecret 加密字体渲染的，DOM 里是**密文**，
   * 只有截图是明文。之前这里把密文写进 question_detected，「待处理题目」面板显示的
   * 就是密文 —— 人没法核对。现在调用方可传 `meta.shots[i]`（第 i 个题块的 base64 截图），
   * 这里把它存到 `<STATE>/question-shots/<eventId>.png` 并在事件里写 `shot` 文件名。
   * 面板据此显示图片（= AI 看到的明文）。
   */
  emitDetectedQuestions(q, meta) {
    if (!q || !q.present) return [];
    const blocks = q.blocks && q.blocks.length ? q.blocks : [{ question: q.question, options: q.options, kind: q.kind }];
    const shots = (meta && Array.isArray(meta.shots)) ? meta.shots : [];
    const out = [];
    for (let bi = 0; bi < blocks.length; bi++) {
      const block = blocks[bi];
      const options = (block.options || []).map((o) => ({
        i: Number(o.i) || 0,
        letter: String(o.letter || ''),
        label: String(o.label || '').slice(0, 240),
      }));
      const kind = String(meta && meta.kind || q.kind || 'unknown');
      const question = String(block.question || q.question || '').slice(0, 1000);
      const event = {
        kind,
        source: String(meta && meta.source || 'page'),
        question,
        options,
        frameId: String(q.frameId || ''),
        chapterTitle: String(this._currentTitle || '').slice(0, 160),
        videoTime: meta && Number.isFinite(meta.videoTime) ? meta.videoTime : null,
        duration: meta && Number.isFinite(meta.duration) ? meta.duration : null,
        pageUrl: String(this._lastState && this._lastState.topUrl || '').slice(0, 300),
      };
      /* 题面截图（明文）随事件落盘：事件 id 就是 questionEventId(kind, question, options)，
         与 emitQuestionEvent 内部算法一致，文件名固定，重复检测会覆盖同一张。 */
      const b64 = String(shots[bi] || '');
      if (b64) {
        try {
          const qfile = process.env.CX_QUESTION_FILE || '';
          if (qfile) {
            const qid = questionEventId(kind, question, options);
            const dir = path.join(path.dirname(qfile), 'question-shots');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, qid + '.png'), Buffer.from(b64, 'base64'));
            event.shot = qid + '.png';
          }
        } catch (e) {
          logger.warn('QUIZ', '题目截图保存失败', { error: String((e && e.message) || e).slice(0, 160) });
        }
      }
      const id = emitQuestionEvent(event);
      if (id) out.push(id);
    }
    return out;
  }

  /**
   * P2.5：随堂弹题（视频内嵌 ans-videoquiz）。
   *
   * 超星视频播到某个时间点会弹出一道题并强制暂停。DOM（实测）：
   *   .ans-videoquiz → .tkItem_title（题干）+ li.ans-videoquiz-opt（选项，radio value 空串，答案在文本）
   *   + #videoquiz-submit（提交）+ #videoquiz-continue（答对后点它视频才继续）
   *   + #spanHas（回答正确）/ #spanNot（回答错误）
   *
   * 流程：答对 → 点「继续」→ 视频恢复；答错 → 超星会回看（可能要求重看一段）。
   * 这道题的题干是**明文**（不是章节测验的加密字体），所以可以直接读文本作答。
   */
  handleVideoQuiz(st) {
    return Promise.resolve().then(async () => {
      const vq = st.videoQuiz;
      if (!vq || !vq.present) return this._ret('VIDEO_QUIZ_NONE');
      const frameId = vq.frameId;
      const duration = Number(st.video && st.video.duration) || 0;
      const currentTime = Number(st.video && st.video.currentTime) || 0;
      const durationKnown = duration > 0;
      /* ★★ 2026-10-30 放宽「播放上下文」判据 ★★
         原判据要求 _videoProgressTicks > 0（本轮亲眼看到进度推进）。
         实测（FNOS run.log 11:59:26→11:59:28）：从目录点进 1.3 后，播放器把
         **上次的 254 秒位置**恢复出来，随堂题同时在 254 秒处弹出 ——
         本轮一帧都还没推进，progressedTicks 恒为 0，于是被判「证据不足」→
         整轮以 quiz_unclassified_needs_human 停机。视频时间轴停在半途
         （0 < currentTime < duration）本身就是「这段视频真的播放过」的铁证，
         再加上「弹题与播放器在同一个 frame」和「时长已知」，足以确认是视频内随堂题。

         仍然拒绝的场景（保持原来的安全边界）：
           · 没有播放器 / 播放器在别的 frame（章节测验在独立作业页）
           · 拿不到 duration（页面还没加载完）
           · currentTime 与进度都没动过（可能是别的弹层被误判）*/
      const sameFramePlayer = !!(st.video && st.video.found && durationKnown && st.videoFrameId === frameId);
      const resumedMidVideo = currentTime > 0.5;
      const hasPlaybackContext = sameFramePlayer && (this._videoProgressTicks > 0 || resumedMidVideo);

      /* ★★★ 2026-10-30 主人指令：删掉「识别不出来就停」的兜底 ★★★
         这里原来会 this.stop('quiz_unclassified_needs_human') 把整轮运行停掉。
         实测代价太大：1.3 播放器续播到 254 秒时，随堂题面板一挂上，
         本轮 progressedTicks 还是 0，就被判「证据不足」整体停机 ——
         一节视频没看完，整门课都不跑了，比「点错一个不计分的随堂题」严重得多。

         现在改成：证据不足只记一条 WARN，**照常走随堂题盲试**。
         安全性由三件事保证，停机不再是必需：
           · 只处理 .ans-videoquiz（视频内嵌题），绝不碰 .TiMu（章节测验，计成绩）；
           · 「答错且要求回看」（#spanNotBack / 面板文本含回看）→ 仍然立即停；
           · 面板「剩余 N 次」耗尽 → 仍然立即停。 */
      if (!hasPlaybackContext) {
        logger.warn('QUIZ', '视频题证据不足，仍按随堂题处理（不再整体停机）', {
          frameId, videoFrameId: st.videoFrameId, duration, currentTime, sameFramePlayer,
          progressedTicks: this._videoProgressTicks,
        });
      } else {
        this._videoQuizObserveTicks = 0;
      }

      const eventIds = this.emitDetectedQuestions({
        ...vq,
        question: vq.title,
        frameId,
      }, {
        kind: 'video_embedded_quiz',
        source: 'video',
        videoTime: currentTime,
        duration,
      });
      logger.warn('QUIZ', '已根据播放器上下文识别为视频内随堂题', {
        title: (vq.title || '').slice(0, 50), duration, currentTime, eventIds,
        options: (vq.options || []).map((o) => o.label).join(' | '),
        remaining: vq.remaining, wrongBack: vq.wrongBack, correct: vq.correct,
      });

      /* ★★★ 盲试作答（2026-10-27 主人要求）★★★
         原话：「判断题你能不能在不用 ai 的情况下完成，他不会影响我的成绩，
                打错了，换个答案，一直到答对就可以看了」

         依据（实测 + 参考项目 xuexitong-ai-assistant 的 video-quiz.js）：
           1. 随堂题不计入课程成绩，答错只影响本次播放；
           2. #spanNotBack「回答错误，回看 N 分钟」出现时会被要求回看 → 必须立即停；
           3. 面板有「剩余 N 次」→ 次数耗尽前可以换答案重试。

         策略：按选项顺序逐个试 → 提交 → 读反馈
           答对(#spanHas)/继续可见 → 点「继续」恢复播放
           答错且无回看惩罚        → 换下一个选项重试
           答错且要求回看          → 停止（不硬试）
           剩余次数为 0            → 停止

         ★ 安全边界：只处理 .ans-videoquiz（视频内随堂题）。
           绝不触碰 .TiMu（章节测验/作业，计入成绩）。 */
      const optCount = Array.isArray(vq.options) ? vq.options.length : 0;
      if (!optCount) {
        logger.warn('QUIZ', '随堂题没有可读选项，停止', { title: (vq.title || '').slice(0, 40) });
        this.stop('video_quiz_no_options');
        return this._ret('VIDEO_QUIZ_NO_OPTIONS');
      }
      if (vq.wrongBack) {
        logger.warn('QUIZ', '随堂题答错且要求回看，停止盲试（避免回看惩罚）', {
          panelText: String(vq.panelText || '').slice(0, 100),
        });
        this.stop('video_quiz_review_required');
        return this._ret('VIDEO_QUIZ_REVIEW_REQUIRED');
      }
      if (typeof vq.remaining === 'number' && vq.remaining <= 0) {
        logger.warn('QUIZ', '随堂题剩余次数已用尽，停止', { remaining: vq.remaining });
        this.stop('video_quiz_no_attempts_left');
        return this._ret('VIDEO_QUIZ_NO_ATTEMPTS');
      }

      // 已答对：直接点「继续」
      if (vq.correct || vq.continueVisible) {
        logger.info('QUIZ', '随堂题已答对，点「继续」恢复播放', { eventIds });
        await this.clickFound(frameId, 'videoQuizContinue');
        this._videoProgressTicks = 0;
        return this._ret('VIDEO_QUIZ_CONTINUED');
      }

      /* 盲试：按顺序尝试没试过的选项。每轮都重新读真实反馈。 */
      const qkey = String(vq.title || '').slice(0, 60);
      if (this._videoQuizKey !== qkey) { this._videoQuizKey = qkey; this._videoQuizTried = new Set(); }
      const tried = this._videoQuizTried;

      /* ★ 视频随堂题**永不**用 AI（主人 2026-11-15 定）：
         随堂题不计入课程成绩，用模型判断纯属浪费资源，还会拖慢播放。
         这里固定「按 A→B→C 顺序盲试直到答对」，不再读 cfg.ai / CX_LLM_*。
         AI 只服务章节测验（见 handleQuiz / AI_SCOPE.chapterQuiz）。 */
      const order = [];
      for (let i = 0; i < optCount; i++) order.push(i);

      for (const i of order) {
        if (tried.has(i)) continue;
        tried.add(i);
        logger.info('QUIZ', '随堂题盲试选项 ' + (i + 1) + '/' + optCount, {
          title: qkey.slice(0, 40), option: (vq.options[i] || {}).label,
        });
        // 1) 点选项（find() 期望 arg 是数字下标，不是对象）
        const picked = await this.clickFound(frameId, 'videoQuizOption', i);
        if (!picked || !picked.ok) { logger.warn('QUIZ', '选项点击失败', { i, reason: picked && picked.reason }); continue; }
        await humanize.pollDelay();
        // 2) 提交
        const sub = await this.clickFound(frameId, 'videoQuizSubmit');
        if (!sub || !sub.ok) { logger.warn('QUIZ', '提交点击失败', { i, reason: sub && sub.reason }); continue; }
        // 3) 等反馈（最多约 10 秒）
        let fb = null;
        for (let w = 0; w < 10; w++) {
          await humanize.pollDelay();
          const sc = await this.gatherState();
          fb = sc && sc.videoQuiz;
          if (!fb || !fb.present) break;
          if (fb.correct || fb.continueVisible || fb.wrong || fb.wrongBack) break;
        }
        if (!fb || !fb.present) {
          logger.info('QUIZ', '提交后弹题消失，视为已通过');
          this.counters.quizzesAnswered += 1;   // 随堂题已答（计入统计）
          this._videoQuizTried = null; this._videoQuizKey = null; this._videoQuizAiForKey = null;
          return this._ret('VIDEO_QUIZ_PASSED');
        }
        if (fb.correct || fb.continueVisible) {
          logger.info('QUIZ', '随堂题答对了，点「继续」恢复播放', { option: i });
          await this.clickFound(frameId, 'videoQuizContinue');
          this.counters.quizzesAnswered += 1;   // 随堂题已答（计入统计）
          this._videoQuizTried = null; this._videoQuizKey = null; this._videoQuizAiForKey = null;
          this._videoProgressTicks = 0;
          return this._ret('VIDEO_QUIZ_CORRECT');
        }
        if (fb.wrongBack) {
          logger.warn('QUIZ', '答错且要求回看，停止盲试', { option: i, panelText: String(fb.panelText || '').slice(0, 80) });
          this.stop('video_quiz_review_required');
          return this._ret('VIDEO_QUIZ_REVIEW_REQUIRED');
        }
        if (typeof fb.remaining === 'number' && fb.remaining <= 0) {
          logger.warn('QUIZ', '剩余次数用尽，停止盲试', { option: i });
          this.stop('video_quiz_no_attempts_left');
          return this._ret('VIDEO_QUIZ_NO_ATTEMPTS');
        }
        logger.info('QUIZ', '答错了，换下一个选项继续试', { option: i, remaining: fb.remaining });
      }

      logger.warn('QUIZ', '所有选项都试过仍未答对，转人工', { title: qkey.slice(0, 40) });
      this.stop('video_quiz_exhausted');
      return this._ret('VIDEO_QUIZ_EXHAUSTED');

    });
  }

  /**
   * P2：弹题/章节测验作答。
   *
   * 学习通「章节测验」是一整个作业页（.TiMu.newTiMu × N），不是一题一弹窗。
   * 早期版本只处理第一题就提交 → 提交必然失败 → 作业永不完成 →
   * 目录里的 jobUnfinishCount 恒 >0 → 每轮都从第一章重新开始（主人报的核心症状）。
   *
   * 现在：遍历全部题块 → 每题截图（题干是加密字体，只有图才是明文）→ 逐题作答 →
   * 全部答完再点提交。
   */
  handleQuiz(st) {
    return Promise.resolve().then(async () => {
      const q = st && st.quiz;
      if (!q || !q.present) return this._ret('QUIZ_NONE');
      const blocks = q.blocks || [];
      const isWorkPage = q.kind === 'chapter_work' || blocks.length > 0;
      /* 本章测验本轮已作答/已保存过 → 不再答第二遍（只针对作业页，随堂弹题不走这条）。
         没有这个闸门，保存后页面停在原处，每轮都会重新点一遍选项。 */
      if (isWorkPage) {
        const chapterKey = this.currentChapterTitle(st);
        if (this._quizFilledFor && this._quizFilledFor === chapterKey) {
          this._quizTabDoneFor = chapterKey;
          return this._ret('QUIZ_ALREADY_HANDLED');
        }
      }
      /* 作业页（章节测验）走配置策略：save / submit / none / skip。
         非作业页（页面里的泛化弹层）**没有「保存」可点**，只能沿用旧语义：
         CX_QUIZ_MODE=ai 时才作答并提交，否则一律忽略（不点任何东西）。 */
      const legacyAi = String(process.env.CX_QUIZ_MODE || '') === 'ai';
      let quizMode = isWorkPage ? this._chapterQuizMode() : (legacyAi ? 'submit' : 'skip');
      /* ★★★ 2026-11-18 主人指令（D-038）：**没有 AI 通道 = 直接不答**。
         主人原话：「没配 AI 通道时，就是 ai 按钮是关的，直接不答，同理 ai 失效时
         就是 == 没开 ai」。所以「没配 AI」与「AI 挂了」走同一条路：不点任何选项，
         按 skip 语义记录题目并继续下一节，把题留给人工。
         （以前没配 AI 会按首个选项填草稿 —— 那也是猜，记分的题上等于扣分。） */
      const aiAvail = !!(process.env.CX_LLM_ASK_URL || process.env.CX_LLM_MODEL);
      if (isWorkPage && quizMode !== 'skip' && !aiAvail) {
        logger.warn('QUIZ', '没有 AI 通道，章节测验直接不答（按 skip 处理，留空给人工）', {
          quizMode, note: '启用 AI（ai.enabled=true）后才会自动作答',
        });
        quizMode = 'skip';
      }
      if (quizMode === 'skip' || quizMode === 'manual') {
        /* ★★ D-115：**「跳过测验」不是「本节结束」的判决书** ★★
           2026-12-05 真机（11.3 推进新时代党的自我革命）：
             09:01:38.006 [WAIT_LOAD] 新节视频已就绪 duration=119.9
             09:01:38.082 [ADVANCE]   页内绿标与目录矛盾：不跳过，继续播（D-085）
             09:01:38.087 [QUIZ]      章节测验：按安全策略跳过
             09:01:38.087 [ADVANCE]   本节结算：本次没播过 → skipped+1（by chapter-quiz-skipped）
           119.9 秒的视频已加载、5 毫秒前刚被判「继续播」——一帧都没播，整轮就停机了。
           病根：这个出口**绕过了 D-088 的整节闸门**（正常出口在 L1454 / L3153 都要问
           `_sectionTaskDone`），于是「视频还欠着」被测验跳过顺手判成了「本节结束」。

           现在：先问闸门（_sectionExitGate），不通过就**不切节、不记账、不置
           _videoSeenThisSection**，返回 null 让 tick 继续走视频/文档路径（D-085 / D-089
           那套「继续播」逻辑原样生效）。
           注意：这里**不接管**题目事件（emitDetectedQuestions 在闸门之后才调用），
           否则每拍都会重复记一遍同一批题。 */
        if (isWorkPage) {
          const gate = this._sectionExitGate(st);
          if (!gate.ok) {
            this._logThrottled('d115_quiz_skip_deferred', 15000, () => {
              logger.info('QUIZ', 'D-115 闸门：本节还有未完成的任务点，跳过测验但**不切节**（继续播）', {
                title: this._currentTitle,
                why: gate.by,
                blockCount: blocks.length,
                pendingKinds: (gate.sec && gate.sec.pendingKinds) || [],
                finishedCount: gate.sec ? gate.sec.finishedCount : undefined,
                total: gate.sec ? gate.sec.total : undefined,
                mediaBy: gate.media ? gate.media.by : undefined,
                note: '测验是「策略性留空」，视频/文档是「必须做完」；两者不能同一口径（D-088）',
              });
            });
            return null;
          }
        }
        /* ★ 2026-12-19：待处理题目要显示「明文」——超星章节测验的 DOM 是 font-cxsecret 密文，
           只有截图是明文（也是 AI 看到的画面）。这里在发事件前逐题块截一张，
           存盘（question-shots/<id>.png）后随事件带 shot 文件名，面板据此显示图片。 */
        const shots = [];
        if (isWorkPage && q.frameId && blocks.length) {
          for (let bi = 0; bi < blocks.length; bi++) {
            try {
              shots.push((await this.captureQuizBlock(q.frameId, bi)) || '');
            } catch (e) {
              shots.push('');
              logger.warn('QUIZ', '待处理题目截图失败（该题只留密文文本）', {
                block: bi, err: String((e && e.message) || e).slice(0, 100),
              });
            }
          }
        }
        const eventIds = this.emitDetectedQuestions(q, {
          kind: q.kind || 'popup_quiz',
          source: q.kind === 'chapter_work' ? 'chapter_work' : 'popup',
          shots,
        });
        /* ★★★ 2026-10-28 主人需求：遇到章节测验 → 不答题，**跳过并进入下一节继续看视频** ★★★
           原行为：stop('quiz_needs_human') 整个流程停下来等人。
           新行为：记录题目事件后，把当前节标记为「已完成（视频部分）」，
                   直接 advanceSection 切到下一节继续播放。

           为什么可以这样做：
             · 章节测验（.TiMu / chapter_work）计入成绩，绝不能自动作答；
             · 但视频任务点此时已完成（超星已确认 completed），
               留着不动只会让整个流程卡死在这一节；
             · 跳过测验不答 = 该节得分不变差，只是不拿这部分的分数，
               与主人「课后题一定不要做」的要求一致。

           安全：只跳过，不点任何题目的选项/提交按钮。 */
        /* 走到这里说明 quizMode 已被判成 'skip'（要么配置显式 skip，要么不是作业页）。
           作业页 = 章节测验，按策略跳过并切下一节；非作业页走下面的「忽略继续」。
           ★ D-115：判据复用上面那个 `isWorkPage`，不再重复写一遍同一个表达式 ——
           同一件事写两遍，改一处漏一处（这正是本项目反复踩的坑）。 */
        if (isWorkPage) {
          logger.warn('QUIZ', '章节测验：按安全策略跳过（不答题），继续下一节看视频', {
            kind: q.kind || 'unknown',
            question: (q.question || '').slice(0, 60),
            blockCount: blocks.length,
            eventIds,
          });
          this.counters.quizzesSkipped = (this.counters.quizzesSkipped || 0) + 1;
          // 标记本节已处理，避免 advanceSection 之后又被拉回来
          this._videoSeenThisSection = true;
          this.failures = 0;   // 跳过是有效进展
          /* ★ D-101：切节前必须记账。原来 16 个 advanceSection 出口里有 8 个没记账，
             于是「这一节去哪了」在收尾里根本查不到 —— 既不算完成也不算跳过，
             总数字比目录少，谁也说不出少的是哪几节。
             这里的来源是「按策略跳过记分测验」：已知边界，不是可疑失败。 */
          
          return this.advanceSection(st, {
            by: 'chapter-quiz-skipped',
            note: '章节测验按安全策略跳过（不答记分题），继续下一节',
          });
        }
        /* ★★★ 2026-10-30 主人指令：不再因为「识别不出来」就停整轮 ★★★
           只看视频模式下遇到的是泛化弹层（不是 .TiMu 章节测验）时，
           原来 stop('quiz_needs_human') 直接停机。改成：忽略它、继续跑。
           防止无限空转：连续忽略 _quizIgnoreMax 次后，当作本节没东西可看，切下一节。 */
        this._quizIgnoreTicks = (this._quizIgnoreTicks || 0) + 1;
        logger.warn('QUIZ', '只看视频模式：已记录题目，忽略该弹层继续（不再停机）', {
          kind: q.kind || 'unknown', question: (q.question || '').slice(0, 80),
          blockCount: blocks.length, eventIds, ignored: this._quizIgnoreTicks,
        });
        if (this._quizIgnoreTicks >= (this.cfg.safety.quizIgnoreMax || 12)) {
          this._quizIgnoreTicks = 0;
          logger.warn('QUIZ', '同一弹层连续忽略次数过多，按「本节无视频可看」处理，切下一节', {
            section: this._currentTitle,
          });
          this._videoSeenThisSection = true;
          this.failures = 0;
          /* ★ D-101：记账（原因：弹层反复出现且无法处理 → 本节没有可推进的东西） */
          
          return this.advanceSection(st, {
            by: 'no-target-task',
            note: '弹层反复出现且无法处理，按「本节无视频可看」切节',
          });
        }
        await humanize.pollDelay();
        return this._ret('QUIZ_IGNORED');
      }

      if (!q.parseable || !(q.options || []).length) {
        /* 同上：结构解析不出来也不能停整轮。忽略 + 连续太多次才切下一节。 */
        this._quizIgnoreTicks = (this._quizIgnoreTicks || 0) + 1;
        logger.warn('QUIZ', '题目结构无法识别，忽略并不做任何点击（不再停机）', {
          kind: q.kind || 'unknown', frameId: q.frameId, layer: q.layer,
          question: (q.question || '').slice(0, 60), ignored: this._quizIgnoreTicks,
        });
        if (this._quizIgnoreTicks >= (this.cfg.safety.quizIgnoreMax || 12)) {
          this._quizIgnoreTicks = 0;
          this._videoSeenThisSection = true;
          this.failures = 0;
          /* ★ D-101：题目结构解析不出来 → 我们**不知道**这节算什么，如实记未验证。
             不能记成「不支持」（那是在替平台下结论），也不能不记（那会让总数对不上）。 */
          
          return this.advanceSection(st, {
            by: 'quiz-unparsed',
            note: '题目结构无法识别，忽略次数达上限后切节（本节完成情况未知）',
          });
        }
        await humanize.pollDelay();
        return this._ret('QUIZ_UNCLASSIFIED_IGNORED');
      }
      this._quizIgnoreTicks = 0;
      const useAi = !!(process.env.CX_LLM_ASK_URL || process.env.CX_LLM_MODEL);
      /* ★ D-100（审计遗留项）：`ai.dryRun` 必须**真的**拦点击。
         配置注释一直写着「只判定不点选」，但代码里判「用不用 AI」只看
         CX_LLM_ASK_URL / CX_LLM_MODEL，**从来没人读 cfg.ai.dryRun** ——
         于是 dryRun 只是写进审计日志的一个字段，记分题照样被 AI 点选。
         口径：dryRun 仍然问 AI（干跑的价值就是记录「本来会选什么」），
         但**不点选项、不保存、不提交**，并单独计数 quizzesDryRun。

         ★ 作用域收窄到**记分页**（isWorkPage）：视频随堂弹层不记分，
           而且不点它会把播放卡住（弹层挡住播放器）。对不记分的题按老语义
           点首个选项关掉弹层，属于「让流程继续」，不是「替人答题」。 */
      const dryRun = !!((this.cfg && this.cfg.ai && this.cfg.ai.dryRun) === true) && isWorkPage;

      /* —— 批量作答（v2，见 docs/AI-ANSWER-FRAMEWORK.md §14）——
         只在「作业页 + 有多题 + batchSize>1」时开启；任何一片失败/缺答案
         都退回下面的逐题 askAI，绝不因此中断整卷。
         batchSize 未配置时 batchOn=false，行为与旧版逐题完全一致。 */
      const aiCfg = (this.cfg && this.cfg.ai) || {};
      const batchSize = Math.max(1, Number(aiCfg.batchSize) || 1);
      const batchOn = useAi && isWorkPage && blocks.length > 1 && batchSize > 1;
      const batchIdx = {};   // blockIndex -> 0基选项下标（单选/判断）
      /* ★ D-122：多选题的下标**列表**。旧代码把多选整块跳过（"只点一个必然是错的"），
         但主人的固定要求是「无论什么题型，没有绝对命令一律只保存」——只存草稿的话，
         把多个正确选项都点上才是对的；跳空反而让草稿变成空白卷。
         decideBatch 已按 type:'multi' 回 {letters:'ABD', indexList:[0,1,3]}。 */
      const batchMulti = {}; // blockIndex -> [0基选项下标, ...]
      if (batchOn) {
        const picks = [];
        for (let bi = 0; bi < blocks.length; bi++) {
          const b = blocks[bi] || {};
          const opts = Array.isArray(b.options) ? b.options : [];
          if (!opts.length) continue;
          const kindTxt = String(b.kind || '').toLowerCase();
          picks.push({
            blockIndex: bi,
            item: {
              id: 'q' + (bi + 1),
              kind: 'chapter_work',
              type: kindTxt.indexOf('multi') >= 0 ? 'multi' : (/true\s*or\s*false|判断/i.test(String(b.question || '')) ? 'judge' : 'single'),
              question: String(b.question || '').slice(0, 500),
              options: opts.map(function (o, k) { return { letter: (o && o.letter) || String.fromCharCode(65 + k), label: String((o && o.label) || '').slice(0, 300) }; }),
            },
          });
        }
        for (let s = 0; s < picks.length; s += batchSize) {
          const slice = picks.slice(s, s + batchSize);
          const r = await this.askAIBatch(slice.map(function (p) { return p.item; }));
          if (!r || r.ok !== true) { logger.warn('AI', '批量作答不可用，回退逐题', { code: (r && r.code) || 'AI_BATCH_NULL', n: slice.length }); break; }
          const byId = {};
          (r.answers || []).forEach(function (a) { byId[a.id] = a; });
          slice.forEach(function (p) {
            const a = byId[p.item.id];
            if (!a) return;
            /* ★ D-122：多选按 indexList 全点；旧代码在这里 `return` 整块丢弃，
               结果多选题永远留空。单选仍取 index。 */
            if (p.item.type === 'multi') {
              const list = Array.isArray(a.indexList) ? a.indexList.filter(function (x) { return x >= 0; }) : [];
              if (list.length) batchMulti[p.blockIndex] = list;
              return;
            }
            if (a.index >= 0) batchIdx[p.blockIndex] = a.index;
          });
          if ((r.unresolved || []).length) logger.info('AI', '批量里有未确定题（将回退逐题）', { ids: r.unresolved });
        }
      }

      const targets = isWorkPage ? blocks : [{ i: 0, question: q.question, options: q.options, kind: 'single' }];

      /* —— 逐题作答 —— */
      /* ★★★ 2026-11-18 主人指令（D-037）：**记分的题绝不许猜**。
         以前 AI 失败会「回退首选项」盲点第一个 —— 这在章节测验/作业里会实打实
         扣分。新规则：拿不到 AI 答案就**不点任何选项、留空**，把题留给人工。
         （视频随堂题不受影响：它不记分，且不答会卡住播放，仍按 A→B→C 盲试，
           见上面 1308 附近的独立路径。） */
      let answered = 0;
      let skippedNoAi = 0;
      /* ★ D-100：干跑模式下「本来会选什么」的记录清单（只记录，不点击） */
      const dryRunPicks = [];
      for (const blk of targets) {
        await humanize.quizThink(); // 2–5s 思考延迟，不秒选
        let pickIdx = -1;          /* -1 = 还没有可信答案，不许点 */
        let pickBy = '';
        let imgB64 = '';

        /* 批量答案优先。探针里 blocks 的 i 就是数组下标（`i: blocks.length`），
           万一遇到 i 与下标错位的页面，再按数组下标兜底查一次。 */
        const _ti = isWorkPage ? blocks.indexOf(blk) : -1;
        const _hasBatch = (idx) => isWorkPage && Object.prototype.hasOwnProperty.call(batchIdx, idx);
        /* ★ D-122：多选走独立答案表（下标列表），与单选的单一 pickIdx 分开 */
        const _hasBatchMulti = (idx) => isWorkPage && Object.prototype.hasOwnProperty.call(batchMulti, idx);
        let pickList = [];        /* 多选：要全部点上的下标 */
        if (_hasBatchMulti(blk.i) || (_ti >= 0 && _hasBatchMulti(_ti))) {
          pickList = (_hasBatchMulti(blk.i) ? batchMulti[blk.i] : batchMulti[_ti]).slice();
          pickBy = 'ai-batch-multi';
        }
        const hasBatch = _hasBatch(blk.i) || (_ti >= 0 && _hasBatch(_ti));
        if (hasBatch) {
          pickIdx = _hasBatch(blk.i) ? batchIdx[blk.i] : batchIdx[_ti];
          pickBy = 'ai-batch';
        }

        if (useAi && !hasBatch && !pickList.length) {
          /* 截图：超星题干用 font-cxsecret 加密字体渲染，DOM 里是密文，
             截图才是明文。有图走图，没图才退回文本（文本此时无意义）。 */
          if (isWorkPage) {
            try {
              imgB64 = await this.captureQuizBlock(q.frameId, blk.i);
              if (imgB64) logger.info('QUIZ', '已截取题目图片', { block: blk.i, bytes: imgB64.length });
              else logger.warn('QUIZ', '题目截图失败，退回文本作答', { block: blk.i });
            } catch (e) {
              logger.warn('QUIZ', '题目截图失败，退回文本作答', { block: blk.i, err: String((e && e.message) || e).slice(0, 100) });
            }
          }
          const _isMulti = isWorkPage && String(blk.kind || '').toLowerCase().indexOf('multi') >= 0;
          try {
            /* ★ D-122：多选题问「哪几个」，不是「哪一项」。
               askAI 的契约是单下标，拿它问多选必然只点一个 ⇒ 走 askAIBatch 单条 multi，
               拿回 indexList 全点。batchSize 默认 1 时 batchOn=false，所以这里必须独立补一条。 */
            if (_isMulti) {
              const _id = 'm' + blk.i;
              const r = await this.askAIBatch([{
                id: _id, kind: 'chapter_work', type: 'multi',
                question: String(blk.question || '').slice(0, 500),
                options: (blk.options || []).map((o, k) => ({
                  letter: (o && o.letter) || String.fromCharCode(65 + k),
                  label: String((o && o.label) || '').slice(0, 300),
                })),
              }]);
              const a = r && r.ok === true ? (r.answers || []).find((x) => x && x.id === _id) : null;
              if (a && Array.isArray(a.indexList) && a.indexList.length) {
                pickList = a.indexList.filter((x) => x >= 0).slice();
                pickBy = 'ai-multi';
              }
              logger.info('QUIZ', 'AI 多选作答结果', {
                block: blk.i, letters: (a && a.letters) || '', list: pickList.slice(),
                code: (r && r.code) || '', hasImage: !!imgB64,
              });
            } else {
              const ai = await this.askAI(blk.question, blk.options, imgB64, isWorkPage ? 'chapter_work' : 'popup_quiz');
              if (ai >= 0) { pickIdx = ai; pickBy = imgB64 ? 'ai-vision' : 'ai'; }
              logger.info('QUIZ', 'AI 作答结果', { block: blk.i, idx: pickIdx, by: pickBy, model: process.env.CX_LLM_MODEL, hasImage: !!imgB64 });
            }
          } catch (e) {
            /* ★ D-037：不再「回退首选项」。拿不到答案就留空，下面统一跳过。 */
            logger.warn('QUIZ', 'AI 答题失败，本题留空不猜（避免扣分）', { block: blk.i, err: String((e && e.message) || e) });
          }
        }

        /* ★ D-037/D-038：没有可信答案 → **一个选项都不点**，留空给人工。
           · 作业页（isWorkPage：章节测验/作业，**记分**）→ 严格留空，绝不猜。
           · 非作业页的泛化弹层（不记分，且只在 CX_QUIZ_MODE=ai 时才走到这里）
             → 保持老语义（首个选项），否则弹层永远关不掉、流程卡死。 */
        if (pickIdx < 0 && !pickList.length) {
          if (isWorkPage) {
            skippedNoAi += 1;
            this.counters.quizzesSkippedAi = (this.counters.quizzesSkippedAi || 0) + 1;
            logger.warn('QUIZ', '本题无 AI 答案，按主人要求留空（不点任何选项）', {
              block: blk.i, hasBatch, options: (blk.options || []).map((o) => o.letter).join(''),
            });
            continue;
          }
          pickIdx = 0;
          pickBy = 'first';
          logger.warn('QUIZ', '弹层题无 AI 答案，按首个选项关闭弹层（不记分，旧语义）', { block: blk.i });
        }

        /* ★ D-100：干跑模式 —— 答案已经拿到（或没拿到），到此为止。
           **绝不点选**：点选就是在替人答记分题，那正是 dryRun 承诺不做的事。 */
        if (dryRun) {
          const _letters = pickList.length
            ? pickList.map((x) => String(((blk.options || [])[x] || {}).letter || '')).join('')
            : (pickIdx >= 0 ? String(((blk.options || [])[pickIdx] || {}).letter || '') : '');
          dryRunPicks.push({ block: blk.i, letter: _letters, by: pickBy, idx: pickIdx, list: pickList.slice() });
          logger.info('QUIZ', '干跑（dryRun）：只记录本来会选的答案，不点任何选项', {
            block: blk.i, wouldPick: pickIdx, letters: _letters,
            by: pickBy, options: (blk.options || []).map((o) => o.letter),
          });
          continue;
        }

        /* ★ D-122：多选题要逐个点上（一个 .TiMu 里的多个复选框），
           单选/判断仍只点一个。任一次点击失败即整题作废，交由外层按失败处理。 */
        if (pickList.length) {
          const clicked = [];
          for (const oi of pickList) {
            const pickM = await this.clickFound(q.frameId, 'quizBlockOption', { b: blk.i, o: oi });
            if (!pickM.ok) {
              logger.warn('QUIZ', '多选选项点击失败，本轮跳过', { block: blk.i, o: oi, reason: pickM.reason, clicked });
              this.failures += 1;
              return this._ret('QUIZ_PICK_FAIL');
            }
            clicked.push(oi);
            await humanize.quizThink();
          }
          answered += 1;
          logger.info('QUIZ', '已选择多选选项', {
            block: blk.i, by: pickBy, clicked,
            letters: pickList.map((x) => String(((blk.options || [])[x] || {}).letter || '')).join(''),
            options: (blk.options || []).map((o) => o.letter),
          });
          continue;
        }

        const pick = isWorkPage
          ? await this.clickFound(q.frameId, 'quizBlockOption', { b: blk.i, o: pickIdx })
          : await this.clickFound(q.frameId, 'quizOption', pickIdx);
        if (!pick.ok) {
          logger.warn('QUIZ', '选项点击失败，本轮跳过', { block: blk.i, reason: pick.reason, layer: 3 });
          this.failures += 1;
          return this._ret('QUIZ_PICK_FAIL');
        }
        answered += 1;
        logger.info('QUIZ', '已选择选项', { block: blk.i, by: pickBy, note: pick.note, options: (blk.options || []).map((o) => o.letter) });
      }

      /* ★ D-037：有题没答成时，绝不能「空着交卷」——那同样扣分。 */
      if (quizMode === 'submit' && skippedNoAi > 0) {
        logger.warn('QUIZ', '有题目没有可信答案，放弃本次交卷（宁可留空给人工）', {
          answered, skipped: skippedNoAi, blocks: blocks.length,
          note: '要强制交卷请把 chapterQuiz 设为 save（只存草稿）或人工处理',
        });
        this._quizFilledFor = this.currentChapterTitle(st);
        this.failures = 0;
        return this._ret('QUIZ_SUBMIT_SKIPPED_INCOMPLETE');
      }
      /* 一题都没答成 → 连「保存」也不点，避免无意义的页面操作，直接切下一节
         （与 skip 策略一致：不碰页面，把题留给人工） */
      if (answered === 0 && skippedNoAi > 0) {
        logger.warn('QUIZ', '本节测验无任何可信答案，整体留空并继续下一节（未点任何按钮）', {
          blocks: blocks.length, skipped: skippedNoAi,
        });
        this._videoSeenThisSection = true;
        this.failures = 0;
        /* ★ D-101：留空给人工是**策略**，不是失败；但也不能算完成 —— 记成已知边界。 */
        
        return this.advanceSection(st, {
          by: 'chapter-quiz-skipped',
          note: '测验无任何可信答案 → 整体留空给人工（未点任何按钮）',
        });
      }

      /* ★ D-100：干跑到此为止 —— **不保存、不提交**。
         点保存会把答案写进草稿（那也是"替人作答"的一部分），点提交更不可撤回。
         这里只把「本来会选什么」记进日志与计数，然后按「本节已处理」继续下一节，
         避免停在测验页空转。 */
      if (dryRun) {
        this.counters.quizzesDryRun = (this.counters.quizzesDryRun || 0) + 1;
        this._quizResult = { status: 'quiz-dry-run', answered: 0, total: q.totalBlocks ?? blocks.length };
        this._quizFilledFor = this.currentChapterTitle(st);
        this._videoSeenThisSection = true;
        logger.info('QUIZ', '干跑（dryRun）：本节测验只做判定，未点选项/未保存/未提交', {
          blocks: blocks.length,
          wouldPick: dryRunPicks,
          mode: quizMode,
          note: '要真正作答请把 ai.dryRun 关掉（界面「干跑」开关）',
        });
        this.failures = 0;
        /* ★ D-101：干跑同样是**策略**（主人明确要求只判定），记成已知边界；
           绝不能记成「平台确认完成」—— 我们连选项都没点。 */
        
        return this.advanceSection(st, {
          by: 'quiz-dry-run',
          note: '干跑模式：只判定不点选，本节测验未作答（策略所致）',
        });
      }

      /* —— 收尾：保存草稿 / 交卷 / 只填不点 —— */
      /* ★★★ 2026-11-15 主人指令：章节测验默认「答完只保存，不提交」★★★
         保存 = 把答案写进草稿，本人随时可以改、可以自己交；不产生成绩。
         交卷 = 真实成绩，且不可撤回。所以默认只点「保存」，交卷必须显式开启。 */
      if (quizMode === 'none') {
        logger.info('QUIZ', '章节测验已填好，按配置不点任何按钮（不保存也不提交）', {
          answered, blocks: blocks.length,
        });
        this._quizFilledFor = this.currentChapterTitle(st);
        return this._ret('QUIZ_FILLED_ONLY');
      }

      if (quizMode === 'save') {
        const sav = isWorkPage
          ? await this.clickFound(q.frameId, 'quizBlockSave')
          : { ok: false, reason: 'not-work-page' };
        if (!sav.ok) {
          /* 找不到保存按钮 → 绝不能退化成点提交。答案留在页面上，交给人处理。 */
          logger.warn('QUIZ', '未找到「保存」按钮，保留已填答案不提交（请人工确认）', {
            reason: sav.reason, answered, blocks: blocks.length,
          });
          this.counters.quizzesSaved = (this.counters.quizzesSaved || 0) + 1;
          this._quizFilledFor = this.currentChapterTitle(st);
          this.failures = 0;
          return this._ret('QUIZ_SAVED_NO_BUTTON');
        }
        /* 保存结果校验：超星可能弹一个小提示，也可能静默。这里只等页面稳定后复核，
           不把「没看到提示」当成失败。 */
        await sleep(1500);
        const after = await this.gatherState();
        const stillThere = !!(after && after.quiz && after.quiz.present);
        this.counters.quizzesSaved = (this.counters.quizzesSaved || 0) + 1;
        this._quizFilledFor = this.currentChapterTitle(st);
        this.failures = 0;
        logger.info('QUIZ', '章节测验已保存草稿（未交卷）', {
          answered, blocks: blocks.length, saveText: sav.text,
          stillOnPage: stillThere, note: '如需交卷请把 chapterQuizSubmitMode 设为 submit',
        });
        /* 保存不改任务点完成状态，本节仍算未完成；但继续停在测验页只会空转，
           所以按「已处理」切到下一节继续看视频（旧跳过逻辑同此处理）。 */
        /* ★★★ D-125（2026-12-09 主人定义）：**绿的判据是「每道题都答完」，不是「交卷成功」。**
           主人原话：「绿的条件是每个题都答完了，不是以提交成功小节任务完成为成功」。
           所以「全部答完 + 存草稿」= 本节已完成，必须记 sectionsCompleted，不许再算 skipped。
           D-101 原先把这里记成「存了草稿但没交卷，本节不算完成」，那是按平台任务点口径算的；
           按主人的口径（以「题答完」为准），这条记账是错的：
             · 18 道题全部作答并保存 → 本节已尽到本分
             · 平台任务点是否变绿取决于它自己要不要交卷，不影响我们的完成判定
           证据一并记下来，收尾报告能分清「全答完存草稿」与「策略性留空」。 */
        this.counters.quizzesAnswered = (this.counters.quizzesAnswered || 0) + 1;
        /* ★ D-125：**只有每题都答完**才按完成记账。
           主人原话：「绿的条件是每个题都答完了」。答了一部分就存草稿的情形
           （AI 某题失败 / 解析不出字母 / 超出重试次数）不满足这个条件，
           必须单独一个来源，否则「答了 12/18 存了草稿」会被当成完成 —— 那是虚报。 */
        this._quizResult = savedQuizResult(answered, q.totalBlocks ?? blocks.length);
        if (this._quizResult.status === 'quiz-all-answered') {
          return this.advanceSection(st, {
            by: 'quiz-all-answered',
            answered, blocks: blocks.length,
            note: '按主人口径：' + blocks.length + ' 题全部答完并存草稿 = 本节完成（不以交卷成功为判据）',
          });
        }
        logger.warn('QUIZ', '测验只答了一部分就存草稿 —— 本节不算完成（主人口径：每题都答完才算绿）', {
          answered, blocks: blocks.length, missing: blocks.length - answered,
        });
        return this.advanceSection(st, {
          by: 'quiz-partial-saved',
          answered, blocks: blocks.length,
          note: '仅答 ' + answered + '/' + blocks.length + ' 题，未满足「每题都答完」',
        });
      }

      /* —— 提交（quizMode === 'submit'，仅在明确开启时走这里）—— */
      const sub = isWorkPage
        ? await this.clickFound(q.frameId, 'quizBlockSubmit')
        : await this.clickFound(q.frameId, 'quizSubmit');
      if (sub.ok) {
        /* 超星的 .btnSubmit 只走到 workPop 确认框，真正提交还需要点 #popok。
           不点确认框 ⇒ 作业从未提交 ⇒ jobUnfinishCount 恒 >0 ⇒ 永远从第一章重来。 */
        if (isWorkPage) {
          const conf = await this.confirmWorkSubmit(q.frameId);
          if (!conf.confirmed) {
            logger.warn('QUIZ', '提交确认框未出现，无法确认作业已提交', { blocks: blocks.length });
          } else if (!conf.submitted) {
            logger.warn('QUIZ', '提交后未跳转到批阅页，作业可能仍未提交', { url: String(conf.url || '').slice(0, 120) });
          }
        }
        this.counters.quizzesAnswered += 1;
        logger.info('QUIZ', '已提交（若出现确认框，下一轮 P0 分支处理）', { submitText: sub.text, answered, blocks: blocks.length });
        return this._ret('QUIZ_ANSWERED');
      }
      logger.warn('QUIZ', '提交按钮点击失败', { reason: sub.reason, answered });
      this.failures += 1;
      return this._ret('QUIZ_SUBMIT_FAIL');
    });
  }

  /**
   * 截取作业页第 b 个题块的截图（base64 PNG）。
   *
   * 难点是坐标系（实测踩过的坑，务必照抄这套流程）：
   *   超星作业页在 4 层 iframe 里（studentstudy → knowledge/cards →
   *   ananas/modules/work → mooc-ans/work/doHomeWorkNew），
   *   而 Page.captureScreenshot 的 clip 用的是**顶层文档坐标**。
   *
   * 完整步骤：
   *   ① 在题目所在 frame 内把该题块滚到可视区（scrollIntoView）
   *   ② 取题块在本 frame 视口里的并集矩形（题块+题干+全部选项）
   *   ③ 沿 frame 链逐层累加偏移，换算成顶层文档坐标
   *      （每层 = 子 frame 的 frameElement 矩形 + 父 frame 的滚动量）
   *   ④ 把顶层页面滚到让裁剪区落进顶层视口
   *      —— 必须这一步！captureBeyondViewport=false 时裁剪区必须在视口内，
   *         否则 Chrome 截出来是空白或错位
   *   ⑤ 裁剪截图
   *
   * @returns {Promise<string>} base64 PNG；失败返回空串
   */
  /**
   * ★★ D-131（issue #2 复测第 5 节）：截图前先给 frame 上下文一次重试机会。
   *
   * 【为什么】
   *   xlx924 真机 37 次截图失败，报错全是同一句：
   *     题目截图失败，退回文本作答 {"err":"frame 执行上下文未就绪: 4C3856AE..."}
   *   但 hasImage 不是全 false（26 false / 6 true）—— 同一个 block 有时截得到、
   *   有时拿不到。说明是**拿到的瞬间上下文还没重建好**（页面在 iframe 之间跳），
   *   不是没开视觉、也不是截不了图。
   *   而超星题干是 font-cxsecret 加密字体渲染的，DOM 里是密文 —— **截图才是明文**，
   *   退回文本等于把这道题交给一个看不懂题面的模型，正确率明显下降。
   *
   * 【为什么不能无限重试】
   *   一道题一次截图，本来就排在 2–5s 的思考延迟之后；重试只做**一次**、
   *   且只在「帧还在、只是上下文没到」时做。帧真没了（页面跳走）就立刻放弃，
   *   并把「帧不存在」明确打出来 —— 那种情况要重新探针找 frame，不是这里能解决的。
   */
  async captureQuizBlock(frameId, blockIndex) {
    const STALE = 'frame 执行上下文未就绪';
    let lastErr = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        return await this._captureQuizBlockOnce(frameId, blockIndex);
      } catch (e) {
        lastErr = e;
        const msg = String((e && e.message) || e);
        if (msg.indexOf(STALE) < 0) throw e;      /* 不是上下文问题 → 原样抛，不掩盖 */
        if (attempt === 2) break;
        /* 重试前先问一句：这一帧现在还在不在？ */
        let alive = null;
        try {
          const frames = await this.adapter.getFrameDocuments();
          alive = (frames || []).some((f) => f && f.frameId === frameId);
        } catch (_) { alive = null; }
        if (alive === false) {
          logger.warn('QUIZ', '截图 frame 已不存在（页面在 iframe 之间跳了），重试无意义', {
            block: blockIndex, frameId: String(frameId).slice(0, 16),
          });
          break;
        }
        logger.info('QUIZ', '截图 frame 上下文未就绪，等待后重试一次', {
          block: blockIndex, frameId: String(frameId).slice(0, 16), alive,
        });
        await sleep(700);   /* 等 Runtime.executionContextCreated 事件重建映射 */
      }
    }
    throw lastErr;
  }

  async _captureQuizBlockOnce(frameId, blockIndex) {
    const adapter = this.adapter;
    if (!adapter || typeof adapter.getFrameChain !== 'function') return '';

    // ① frame 内滚动定位（不同 frame 的滚动互不影响）
    try {
      await adapter.evalInFrame(frameId, '__cx.find("quizBlockScroll",' + JSON.stringify({ b: blockIndex }) + ')');
    } catch (_) { /* 滚动失败也能试 */ }
    await sleep(500);

    // ② 本 frame 视口坐标的并集矩形
    const found = await adapter.evalInFrame(frameId, '__cx.find("quizBlockRect",' + JSON.stringify({ b: blockIndex }) + ')');
    if (!found || !found.ok || !found.rect) return '';
    const local = found.rect;

    // ③ frame 链 → 顶层文档坐标
    const chain = await adapter.getFrameChain(frameId);
    if (!chain || chain.length < 2) return '';
    const org = await adapter.frameOrigin(chain);
    const frameScroll = await adapter.evalInFrame(frameId, '({ x: window.scrollX || 0, y: window.scrollY || 0 })');
    const docX = org.ox + local.x + (frameScroll.x || 0);
    const docY = org.oy + local.y + (frameScroll.y || 0);

    // ④ 把顶层页面滚到让裁剪区进入顶层视口
    const vp = await adapter.rootViewport();
    const want = Math.max(0, Math.round(docY - Math.floor(vp.h / 3)));
    await adapter.scrollRootTo(want);
    await sleep(500);

    // ⑤ 滚动后 frame 链上的偏移会变（子 frame 相对顶层移动了），必须重算
    const org2 = await adapter.frameOrigin(chain);
    const frameScroll2 = await adapter.evalInFrame(frameId, '({ x: window.scrollX || 0, y: window.scrollY || 0 })');
    const clip = {
      x: Math.max(0, Math.round(org2.ox + local.x + (frameScroll2.x || 0))),
      y: Math.max(0, Math.round(org2.oy + local.y + (frameScroll2.y || 0))),
      w: Math.max(1, Math.round(local.w)),
      h: Math.max(1, Math.round(local.h)),
    };

    const rootNow = await adapter.rootViewport();
    const inView = clip.y >= rootNow.sy && (clip.y + clip.h) <= rootNow.sy + rootNow.h;
    if (!inView) {
      logger.warn('QUIZ', 'WARN 裁剪区不在顶层视口内，截图可能错位', {
        block: blockIndex, clip, rootScroll: rootNow.sy, vh: rootNow.h,
      });
    }
    logger.info('QUIZ', '题目坐标已换算到顶层文档', {
      block: blockIndex, chain: chain.length, origin: org.parts.join('|'),
      local: local.x + ',' + local.y + ',' + local.w + ',' + local.h,
      clip: clip.x + ',' + clip.y + ',' + clip.w + ',' + clip.h, inView: inView,
    });

    return await adapter.screenshotClip(clip);
  }

  /**
   * P2：处理作业提交后的确认框，并校验是否真的提交成功。
   *
   * 超星的提交链路（实测自 doHomeWorkNew 页）：
   *   .btnSubmit → onclick="btnBlueSubmit()"
   *     → validateTimeNew(classId, courseId, knowledgeId, cb)   // GET /mooc-ans/work/validate
   *         status==1 → 账号异常，直接 return
   *         status==2 → 弹验证码
   *         status==3 → cb('','')  ← 正常路径
   *     → toadd('','')
   *         → 收集各题答案 → workPop('Submit？', 'Submit', 'Cancel', cb)
   *     → 弹出 #workpop 确认框（★ 用 top.workPop 渲染 ⇒ 出现在**顶层 frame**）
   *     → 用户点 #popok → submitCheckTimes() → form1submit()  ← 真正提交
   *
   * 早期版本只点了 .btnSubmit 就当提交成功 ⇒ 确认框还挂着 ⇒ 作业从未提交
   * ⇒ 目录里 jobUnfinishCount 恒 >0 ⇒ 永远从第一章重新开始（主人报的核心症状）。
   *
   * @returns {Promise<{confirmed:boolean, frameId?:string, note?:string, submitted?:boolean, url?:string}>}
   */
  async confirmWorkSubmit(workFrameId) {
    const adapter = this.adapter;
    const deadline = Date.now() + 15000;
    let confirmed = false;
    let note = '';

    // 确认框可能在顶层 frame，也可能在作业 frame（不同版本超星实现不一致）→ 全部扫一遍
    while (Date.now() < deadline && !confirmed) {
      let frames = [];
      try {
        frames = await adapter.getFrameDocuments();
      } catch (_) { break; }
      for (const f of frames) {
        if (f.url && /^about:blank/.test(f.url)) continue;
        try {
          await adapter.evalInFrame(f.frameId, '__cx.find("workConfirm",null)');
        } catch (_) { continue; }
        const found = await adapter.evalInFrame(f.frameId, '__cx.find("workConfirm",null)');
        if (!found || !found.ok) continue;
        logger.info('QUIZ', '检测到作业提交确认框，点击确定', {
          frameId: f.frameId.slice(0, 10), note: found.note, text: found.text,
        });
        const r = await this.clickFound(f.frameId, 'workConfirm');
        if (r.ok) {
          confirmed = true;
          note = found.note || '';
          break;
        }
      }
      if (!confirmed) await sleep(600);
    }

    if (!confirmed) {
      logger.warn('QUIZ', '未出现提交确认框（可能该版本直接提交）', {});
      return { confirmed: false };
    }

    // 点完确认框后页面会跳到「批阅页」selectWorkQuestionYiPiYue → 视为提交成功
    await sleep(3000);
    let submitted = false;
    let url = '';
    try {
      url = String(await adapter.evalInFrame(workFrameId, 'location.href'));
    } catch (_) { /* frame 可能已销毁 */ }
    if (/selectWorkQuestionYiPiYue|selectWorkQuestion|workAnswerDetail|doHomeWorkNew/.test(url)) {
      // doHomeWorkNew 还在说明可能没跳走；再等一轮看有没有变化
      if (/selectWorkQuestionYiPiYue|selectWorkQuestion|workAnswerDetail/.test(url)) submitted = true;
    }
    if (!submitted) {
      await sleep(2500);
      try {
        url = String(await adapter.evalInFrame(workFrameId, 'location.href'));
      } catch (_) { /* ignore */ }
      submitted = /selectWorkQuestionYiPiYue|selectWorkQuestion|workAnswerDetail/.test(url);
    }
    logger.info('QUIZ', submitted ? '作业已真正提交' : '已点确认，但页面未跳转到批阅页（提交可能未生效）', {
      url: url.slice(0, 140), submitted,
    });
    return { confirmed: true, submitted, url, note };
  }

  /**
   * 判断视频是否「卡死」（而不是普通的暂停）。
   *
   * 实测超星视频卡住的特征：
   *   readyState = 0（HAVE_NOTHING，连元数据都没拿到）
   *   networkState = 1（NETWORK_IDLE）
   *   buffered = []（一个字节都没缓冲）
   *   进度长时间不动
   * 根因：超星的视频源是带**时效签名**的 CDN 链接
   *   https://s2.cldisk.com/.../sd.mp4?at_=<签发时间戳>&ak_=<key>&ad_=<...>
   * 签名过期后 CDN 直接返回 **HTTP 403**（实测确认），页面不会自己换新链接。
   * ⇒ 点播放按钮无效，必须重新加载页面拿新的签名 URL。
   *
   * @param {object} v videoState 的结果
   * @returns {boolean}
   */
  _isVideoStalled(v) {
    if (!v || !v.found) return false;
    // 有明确错误码（网络/解码错误）也算卡死
    if (v.error) return true;
    // readyState 0 = 没有任何数据到达 → 必然是源加载失败（签名过期 / 403）
    if (v.readyState === 0) return true;
    // 网络空闲但一字节都没缓冲
    if (v.networkState === 1 && Array.isArray(v.buffered) && !v.buffered.length) return true;
    return false;
  }

  /**
   * 判断视频进度是否停滞（paused=false 但时间不动）。
   *
   * 播放器仍报"播放中"，但 currentTime 连着几轮不变 —— 通常是缓冲耗尽
   * 或源已失效（CDN 签名过期后，浏览器可能仍保留旧连接）。
   * 判据：连续 N 轮 currentTime 完全不变（且不是 paused）。
   *
   * @param {object} v videoState 结果
   * @returns {boolean}
   */
  _progressStalled(v) {
    if (!v || !v.found) return false;
    if (v.paused || v.ended) return false;
    if (this._isVideoStalled(v)) return false;
    const t = v.currentTime || 0;
    const prev = this._lastProgressTime;
    // 只在已经播过一段之后才做停滞判定（避免刚加载完第一轮就误判）
    if (prev !== undefined && prev > 1 && Math.abs(t - prev) < 0.05) {
      this._stallTicks = (this._stallTicks || 0) + 1;
    } else {
      this._stallTicks = 0;
      this._lastProgressTime = t;
    }
    // 连续 4 轮（约 30 秒）不动 → 判为停滞
    if (this._stallTicks >= 4) {
      this._stallTicks = 0;
      this._lastProgressTime = undefined;
      return true;
    }
    return false;
  }

  /**
   * 重新加载课程页，拿到新的视频签名 URL 并恢复播放。
   *
   * ★ 关键：必须用**当前节的 chapterId** 重新加载。
   *   课程 URL 里的 chapterId 是固定的（第一节），直接重载会跳回第一节，
   *   那样既拿不到当前节的视频签名，也会把进度搞乱。
   *
   * @returns {Promise<boolean>} 是否成功重新加载并恢复播放
   */
  /**
   * 任务点一个都读不到时，重载当前节页面（D-028）。
   * 只在「等待加载」的中途调用一次，避免热循环里反复刷新。
   */
  async _kickReloadIfNoTasks() {
    try {
      const tasks = (this._lastInventory && this._lastInventory.tasks) || [];
      if (tasks.length) return;                       // 任务点已读到，不需要重载
      if (this._waitTicks !== 2) return;              // 只在第 2 次等待时踢一次
      const cid = this._currentChapterId();
      if (!cid) return;
      /* 优先用「当前页 URL」换 chapterId（cfg.course.url 是 stucoursemiddle 入口页，没有 chapterId） */
      let url = '';
      try { url = String(await this.adapter.getCurrentUrl() || ''); } catch (_) { url = ''; }
      if (/[?&]chapterId=\d+/.test(url)) {
        url = url.replace(/([?&]chapterId=)\d+/, '$1' + cid);
      } else {
        const base = String((this.cfg && this.cfg.course && this.cfg.course.url) || '');
        if (!/[?&]chapterId=\d+/.test(base)) return;   // 两个来源都拼不出目标地址就放弃
        url = base.replace(/([?&]chapterId=)\d+/, '$1' + cid);
      }
      logger.info('WAIT_LOAD', '任务点一直读不到，重载当前节页面', {
        chapterId: cid, url: url.slice(0, 120),
      });
      await this.adapter.navigate(url);
      await sleep(8000);
    } catch (e) {
      logger.warn('WAIT_LOAD', '重载当前节页面失败', { error: String((e && e.message) || e).slice(0, 140) });
    }
  }

  async reloadForFreshVideo() {
    const adapter = this.adapter;
    logger.warn('PLAYING_CHECK', '视频卡死（源加载失败，通常是 CDN 签名过期 403），重新加载页面取新签名', {
      section: this._currentTitle,
    });
    try {
      const base = this.cfg && this.cfg.course && this.cfg.course.url;
      if (!base) {
        logger.warn('PLAYING_CHECK', '无法重载：缺少课程地址');
        return false;
      }
      /* 拼当前节的 URL：把 chapterId 换成当前节的 */
      let url = base;
      const cid = this._currentChapterId();
      if (cid) {
        try {
          url = base.replace(/([?&]chapterId=)\d+/, '$1' + cid);
        } catch (e0) { /* 用原地址 */ }
      }
      logger.info('PLAYING_CHECK', '重新加载当前节页面', { chapterId: cid || '(沿用原值)', url: String(url).slice(0, 110) });
      await adapter.navigate(url);
      await sleep(8000);
      const st = await this.gatherState();
      if (st.video && st.video.found && !this._isVideoStalled(st.video)) {
        // 恢复播放
        if (st.video.paused) {
          const r = await this.clickFound(st.video.frameId, 'videoToggle');
          if (!r.ok) return false;
          await this.muteIfPossible(st.video.frameId);
        }
        logger.info('PLAYING_CHECK', '重新加载后视频已恢复', {
          section: this._currentTitle,
          progress: st.video.progress,
          currentTime: st.video.currentTime,
        });
        this._stallTicks = 0;
        this._lastProgressTime = undefined;
        this._resumeAttempts = 0;
        return true;
      }
      logger.warn('PLAYING_CHECK', '重新加载后视频仍未恢复', {
        readyState: st.video ? st.video.readyState : 'no-video',
        buffered: st.video ? st.video.buffered : null,
      });
      return false;
    } catch (e) {
      logger.warn('PLAYING_CHECK', '重新加载异常', { err: String((e && e.message) || e).slice(0, 120) });
      return false;
    }
  }

  /** 取当前节的 chapterId（目录项 id 去掉 cur 前缀）。 */
  _currentChapterId() {
    // 切节时记下的最可靠
    if (this._currentChapterIdValue) return this._currentChapterIdValue;
    const items = (this._lastState && this._lastState.toc && this._lastState.toc.items) || [];
    let idx = -1;
    if (this._lastCurIdx != null && this._lastCurIdx >= 0 && this._lastCurIdx < items.length) idx = this._lastCurIdx;
    else idx = items.findIndex((x) => x.current);
    if (idx < 0) return '';
    const it = items[idx];
    if (it && it.chapterId) return it.chapterId;
    // 兜底：按标题在目录里找同名项
    try {
      const title = this._currentTitle || '';
      const hit = items.find((x) => x.title === title && x.chapterId);
      if (hit) return hit.chapterId;
    } catch (_) { /* ignore */ }
    return '';
  }

  /**
   * 当前节在目录里的待办数（超星服务端认的完成度）。
   *
   * 每节的 jobUnfinishCount = 剩余未完成任务点（视频 1 + 章节测验 1 = 2）。
   * 所以：
   *   2 → 视频还没被超星记为看完
   *   1 → 视频已看完，只剩测验
   *   消失/done → 整节完成
   * 这是判断「视频到底看没看完」的唯一硬证据（播放器进度不作数）。
   *
   * @returns {number|string} 待办数；拿不到时返回 'unknown'
   */
  _currentPending(st) {
    const toc = st && st.toc;
    const items = (toc && toc.items) || [];
    if (!items.length) return 'unknown';
    let idx = -1;
    if (this._lastCurIdx != null && this._lastCurIdx >= 0 && this._lastCurIdx < items.length) idx = this._lastCurIdx;
    else idx = items.findIndex((x) => x.current);
    if (idx < 0) return 'unknown';
    const it = items[idx];
    if (!it) return 'unknown';
    if (it.done) return 0;
    return typeof it.unfinish === 'number' && it.unfinish >= 0 ? it.unfinish : 'unknown';
  }

  /**
   * 当前节在目录里是否已被标记为「完成」。
   *
   * 学习通的完成标记有两种互斥形态（实测）：
   *   A) 全部完成 → 有 <span class="icon_Completed">，**且没有** input.jobUnfinishCount
   *   B) 还有待办 → 有 input.jobUnfinishCount（value = 待办数，>0）
   * 所以「done && 无 jobUnfinishCount」才等价于「这节整节都做完了」。
   */
  _currentSectionDone(st) {
    const toc = st && st.toc;
    const items = (toc && toc.items) || [];
    if (!items.length) return false;
    let idx = -1;
    if (this._lastCurIdx != null && this._lastCurIdx >= 0 && this._lastCurIdx < items.length) idx = this._lastCurIdx;
    else idx = items.findIndex((x) => x.current);
    if (idx < 0) return false;
    const it = items[idx];
    if (!it || !it.done) return false;
    // done 但仍有待办数（>0）→ 只是部分完成，不能整节跳过
    if (typeof it.unfinish === 'number' && it.unfinish > 0) return false;
    return true;
  }

  /**
   * ★★★ 2026-10-29 新增：这一节的「视频任务」是否已完成 ★★★
   *
   * 为什么需要它（3.3 ↔ 3.4 空转 15 分钟的根因）：
   *   _currentSectionDone 要求「整节所有任务点都完成」（unfinish === 0）。
   *   但我们的策略是**跳过章节测验**，所以 unfinish 永远是 1 ——
   *   于是每节播完都不会被判定为完成，引擎反复切下一节又被弹回来。
   *   （实测 1.3~3.2 之所以正常，是因为它们播完时 pending 恰好降到了 1，
   *     走的是 confirmVideoWatched 那条路；3.4 因为首次进入拿不到 duration，
   *     pending 一直停在 2，就死循环了。）
   *
   * 参考 xuexitong-ai-assistant 的 pageInventory.markers（按 .ans-attach-ct 逐个分类）：
   *   它把每个任务点标成 video/audio/document/quiz/discussion 并单独记 finished，
   *   「视频这个任务点完成」就足以进入下一节，不需要整节归零。
   *
   * 判据（任一成立即可）：
   *   a) 目录 unfinish 已 < 本节任务点总数（说明至少完成了一个任务点）
   *   b) 页面扫描里所有 video 类任务点都是 finished（ans-job-finished 或 aria-label 含已完成）
   *   c) 视频确实播放到了进度阈值（由调用方结合 _startedVideoSrcs 保证是本次启动的）
   */
  _videoTaskDone(st) {
    /* ★ 2026-10-31（L4）：判定逻辑搬到纯函数 judge.isVideoTaskDone()。
       这里只做「取上下文 + 调用 + 映射返回形状」，不再自己写判据。
       好处：边界情况（任务点属于上一节、unfinish 恰好=1、duration=0）
       可以用表驱动测试穷举，不需要跑整条状态机。
       见 engine/src/learn/judge.js 与 engine/judge.test.cjs。 */
    const cur = this._currentTocItem(st);
    const inv = this._lastInventory;
    const r = isVideoTaskDone({
      targetKinds: this._targetKinds(),
      tasks: (inv && Array.isArray(inv.tasks)) ? inv.tasks : [],
      currentChapterId: cur && cur.chapterId ? String(cur.chapterId) : '',
      tocItem: cur,
      /* ★ D-085：把播放器状态交给判据 —— 页内绿标可以被「目录说未完成 + 进度低得离谱」否决。 */
      video: (st && st.video) || null,
      progressDoneRatio: (this.cfg && this.cfg.video) ? this.cfg.video.progressDoneRatio : 98.5,
      greenVetoMinProgress: (this.cfg && this.cfg.safety) ? this.cfg.safety.greenVetoMinProgress : 30,
    });
    if (r.by === 'page-done-vetoed-by-toc') {
      /* ★ D-085：矛盾必须可见。旧实现在这里完全静默，用户看到的是「22 节全跳过、0 错误」。 */
      const key = String(this._currentTitle || '') + '|' + String(cur && cur.chapterId ? cur.chapterId : '');
      if (this._greenVetoKey !== key) {
        this._greenVetoKey = key;
        logger.warn('ADVANCE', '页内绿标与目录矛盾：不跳过，继续播（D-085）', {
          title: this._currentTitle,
          tocUnfinish: r.unfinish,
          progress: r.progress,
          needProgress: r.needProgress,
          note: '任务点带 ans-job-finished，但目录说本节仍有未完成任务、播放器进度停在低位 → 判定为假绿',
        });
      }
    }
    /* ★ D-086（A）：把「冲突」一起带出去，别让它在 judge 里就断掉。
       conflicts 说明「有证据说完成、也有证据说没完成」，上层要记账、要打日志。 */
    if (!r.done) {
      return {
        ok: false,
        by: r.by,
        vetoed: r.by === 'page-done-vetoed-by-toc',
        conflicts: r.vetoedBy
          ? [{ by: r.vetoedBy, tier: Evidence.tierOf(r.vetoedBy), says: 'done', overriddenBy: 'toc-index', detail: { unfinish: r.unfinish, progress: r.progress } }]
          : [],
      };
    }
    /* ★ D-088：媒体这块完成了 —— 至于「整节能不能过」由 _sectionTaskDone 单独判，
       两件事分开，避免「视频真看完了却因为同节还有个没做的 PPT 被推着重播」。 */
    return { ok: true, by: r.by, count: r.count, unfinish: r.unfinish, total: cur ? cur.taskTotal : undefined, conflicts: [] };
  }

  /**
   * ★★ D-088：「本节能不能算过」—— 逐任务点判（含 PPT / 书籍 / 视频）。
   *
   * 【和 _videoTaskDone 的分工】
   *   _videoTaskDone   答「媒体还要不要继续播」（视频完了就别重播，D-073）
   *   _sectionTaskDone 答「能不能切下一节」（所有可自动完成的任务点都完成了才算）
   *   以前只有一个函数，于是一改就互相打脸：要么把没做的 PPT 当完成跳过，
   *   要么把真看完的视频判成没完成、推着重播。2026-12-03 拆开。
   */
  _sectionTaskDone(st) {
    const EMPTY = { ok: false, done: false, by: 'no-inventory', total: 0, finishedCount: 0, pendingKinds: [] };
    try {
      const cur = this._currentTocItem(st);
      const inv = this._lastInventory;
      const tasks = (inv && Array.isArray(inv.tasks)) ? inv.tasks : [];
      const r = sectionTaskDone(tasks, cur && cur.chapterId ? String(cur.chapterId) : '');
      return (r && typeof r === 'object') ? r : EMPTY;
    } catch (_) { return EMPTY; }
  }

  /**
   * ★★ D-115：「章节测验按策略跳过」这一步，能不能真的把本节判结束？
   *
   * 【为什么要有这道闸门】
   *   2026-12-05 真机 11.3：视频 119.9s 已加载、5ms 前刚被判「不跳过，继续播」，
   *   接着测验跳过这条出口直接把整节结算成 skipped 并停机 —— 一帧没播。
   *   正常出口（L1454 / L3153）都要先问 `_sectionTaskDone`（D-088），唯独这条出口绕过了。
   *
   * 【判据（按硬度排序，先硬后软）】
   *   1. 目录整节标完成且无待办（`_currentSectionDone`）→ 平台自己的结论，放行
   *   2. 任务点清单读不到 → **不猜**：沿用旧行为放行，但打一条明确的痕（可证伪）
   *   3. 清单说「都完成了」→ 放行；若本节含媒体，再用 `_videoTaskDone` 复核一遍
   *      （D-085：页内绿标可能是假绿，必须让目录/进度否决它）
   *   4. 清单说「还有没完成的」→ **拦住**
   *
   * 【为什么不把 quiz 塞进 AUTO_KINDS】
   *   D-088 已写明那会造出 D-074 的「永远差一个」死循环：
   *   测验是「策略性留空」，视频/文档是「必须做完」，两者不能同一口径。
   *
   * @returns {{ok:boolean, by:string, sec?:object, media?:object}}
   */
  _sectionExitGate(st) {
    let sec = null;
    try {
      sec = this._sectionTaskDone(st);
      if (this._currentSectionDone(st)) return { ok: true, by: 'toc-section-done', sec };

      /* ★★ D-119：清单说"还有任务点没完成"，但剩下的可能**全是策略性留空的章节测验**。
         `sectionTaskDone()` 只统计 AUTO_KINDS（不含 quiz），所以这种节永远 done:false，
         而 pendingKinds 里又看不到 quiz —— 于是引擎会把账算到文档头上，空转 5 轮后
         用 `doc_task_unfinished` 停掉整门课（12-05 真机 11.3 就是这样）。
         判据只认服务端：目录 unfinish ≤ 带「任务点未完成」标签的 quiz 数，
         且没有任何非测验任务点被服务端标为未完成。 */
      const quizOnly = this._quizOnlyRemainder(st);
      /* ★★ 守卫（Issue #2 之后加的）：只有「不该作答测验」才允许用这个出口收尾。
         若测验**会**被作答（`_quizAnswering()`：非 skip 且配了 AI），它是**要做的活**，
         此时放行 = 把本应作答的测验一起吞掉 —— 那正是 Issue #2 报的
         「测验结构性不可达」。
         ★ D-120：判据从 `_chapterQuizMode() !== 'skip'` 换成 `_quizAnswering()`。
           区别在「save 但没配 AI」：handleQuiz 把这种情形按 D-038 判成**不答**（等价 skip），
           若这里仍按模式拦住，就会「闸门永远不放行、测验又永远不答」→ 死锁。
           两处必须同一个判据，不许各写一份。 */
      const quizResult = this._quizResult;
      const completedQuiz = quizOnly.only && quizResult?.status === 'quiz-all-answered'
        && quizResult.total > 0 && quizResult.answered === quizResult.total;
      if (completedQuiz) return { ok: true, by: quizResult.status, sec, quizOnly };
      if (quizOnly.only && quizResult && quizResult.status === 'chapter-quiz-unreachable') {
        /* 等够宽限期仍够不着入口：明确「知道但做不到」，交给人工；不许报成待答欠账，
           否则收尾会把这份已判明的边界又当成「还有活没干」拦下来（停机原因随之外泄）。 */
        return { ok: true, by: 'chapter-quiz-unreachable', sec, quizOnly };
      }
      if (quizOnly.only && this._quizAnswering()) {
        return { ok: false, by: 'quiz-pending-not-skipped', sec, quizOnly };
      }
      if (quizOnly.only) {
        this._logThrottled('d119_quiz_only_exit', 20000, () => {
          logger.info('QUIZ', 'D-119：本节只剩章节测验（策略性留空），不再为它重试文档/媒体', {
            section: this._currentTitle,
            tocUnfinish: quizOnly.unfinish,
            quizLabeled: quizOnly.quizLabeled,
            note: '测验按安全策略不自动作答；这一节会以 skipped 记账，不会算成 completed',
          });
        });
        return { ok: true, by: 'chapter-quiz-policy', sec };
      }
      if (!(sec && sec.ok === true)) {
        this._logThrottled('d115_no_inventory', 20000, () => {
          logger.warn('QUIZ', 'D-115：本节任务点清单读不到，无法判定能否切节 —— 沿用旧策略（跳过测验并切节）', {
            section: this._currentTitle,
            by: sec && sec.by,
            note: '读不到 ≠ 做完了；这条日志就是「当时没证据」的留痕，事后可对照目录核验',
          });
        });
        return { ok: true, by: 'no-inventory', sec };
      }

      if (sec.done === true) {
        const kinds = Array.isArray(sec.kinds) ? sec.kinds : [];
        const hasMedia = kinds.some((k) => ['video', 'audio', 'live'].indexOf(String(k)) >= 0);
        if (hasMedia) {
          const media = this._videoTaskDone(st);
          if (media.ok !== true) return { ok: false, by: 'media-not-done', sec, media };
        }
        return { ok: true, by: 'all-taskpoints-finished', sec };
      }

      return { ok: false, by: 'taskpoints-unfinished', sec };
    } catch (_) {
      /* 闸门自己出错时不许把整轮卡死：按旧行为放行（与 ok:false 的「读不到」同口径）。 */
      return { ok: true, by: 'gate-error', sec };
    }
  }

  /**
   * ★ D-091：「每个任务点都完成」该按哪个来源记账。
   *
   *   all-doc-taskpoints-finished  本节一个媒体任务点都没有（ppt/book/document 为主）
   *                               → 平台记账档（tier 2），收尾算「平台确认已完成」
   *   all-taskpoints-finished      含 video/audio/live → 仍按 DOM 档，需旁证
   *
   * 【为什么不是一律升级】
   *   媒体的 ans-job-finished 有「播到 86% 就提前标绿」的历史（D-085 真机事故）。
   *   文档没有这个问题：它只有「点开 + 拉到底」之后平台才写绿（D-089 实测 ~2s 生效）。
   *   混在一起升级 = 把 D-085 的保护撤掉，所以按 kinds 分开。
   */
  _sectionOutcomeSource(sec) {
    const MEDIA = ['video', 'audio', 'live'];
    const kinds = Array.isArray(sec && sec.kinds) ? sec.kinds : [];
    const hasMedia = kinds.some((k) => MEDIA.indexOf(String(k)) >= 0);
    return hasMedia ? 'all-taskpoints-finished' : 'all-doc-taskpoints-finished';
  }

  /**
   * ★★ D-119：本节剩下的任务点，是不是**只有"策略性留空"的章节测验**？
   *
   * 【这一条修的是什么】
   *   2026-12-05 真机 11.3 收尾：引擎读到 `pendingKinds:['ppt']`，于是认认真真去滚
   *   PDF 阅读器，滚了 5 轮（约 70 秒）都没能让它变绿，最后以
   *   `doc_task_unfinished`（"文档类任务点没做完"）把**整门课**停掉。
   *   主人的判断是：这份 PDF 早就是完成的，本节真正欠的是**章节测验**。
   *
   *   为什么引擎看不出来：`judge.sectionTaskDone()` 只统计 `AUTO_KINDS`
   *   （video/audio/ppt/book/document），quiz **故意不在里面**（D-088/D-074：
   *   把 quiz 当自动任务会造出"永远差一个"死循环）。于是"只剩测验"
   *   在它眼里等于"还有任务点没完成"，而 `pendingKinds` 里又永远看不到 quiz ——
   *   归因就必然错到文档头上。
   *
   * 【判据：只认服务端自己的说法，不猜】
   *   0. 任务点清单先按 `chapterId` 过滤（D-128）—— 切节瞬间残留的上一节
   *      quiz iframe 会恰好"解释"掉本节的剩余数，把真欠账放过去。
   *   1. `jobUnfinishCount`（目录里那一节的服务端剩余数）必须 > 0 ——
   *      它才是"本节还欠几个任务点"的唯一权威口径（D-085 的教训：页内绿标会撒谎）。
   *   2. quiz 任务点必须带服务端标签 `任务点未完成` —— 这条是**正证据**，
   *      证明"测验确实被计入本节的未完成数"。
   *      不认这条会翻车：有的课程测验不计入（历史样本），有的计入（这门课）。
   *      只看数量会在这两类之间张冠李戴。
   *   3. 服务端剩余数 **恰好等于** 带未完成标签的项数，且这些项全是 quiz ——
   *      说明剩余的全部任务点都能被测验解释完。用「≤」会在"服务端算它未完成、
   *      页面却没标签"时误判，那正是真欠账。
   *
   * 【为什么必须要求"带标签"】
   *   若某课程不计入测验，`jobUnfinishCount` 剩余的是真·文档，而 quiz 恰好也
   *   未完成且带标签 → 条件 3 会被"巧合"满足，于是把真欠账放过去。
   *   所以再加一条保守约束：**文档/媒体类里不许有带 `任务点未完成` 标签的**。
   *   服务端明确标了某份文档没读完，就不许被测验顶包。
   *
   * @returns {{only:boolean, unfinish?:number, quizLabeled?:number, blockedBy?:string}}
   *
   * 【实现位置】判据本身是纯函数 `section-decision.js#quizOnlyRemainder()`；
   * 这里只负责取本节目录项与任务点清单。纯函数才能被章节回放和变异测试直接盯住。
   */
  _quizOnlyRemainder(st) {
    const current = this._currentTocItem(st);
    return quizOnlyRemainder(current?.unfinish, this._lastInventory?.tasks, current?.chapterId);
  }

  /**
   * ★★ D-088：把「非视频任务点」（PPT / 书籍 / 课件）往前推一步。
   *
   * 【为什么要做这件事】
   *   10.2 那种节只有课件任务点。引擎原来的世界里只有视频，碰上这类节就只剩
   *   「等」和「跳」两个选项 —— 等会空转到停机，跳会静默漏刷。两条都不行。
   *
   * 【做什么（保守，只读+翻页，不改数据）】
   *   在**每个** frame 里：
   *     · 把所有可滚动的容器滚到底（课件常靠滚动打卡）
   *     · 点「下一页 / 下一节 / 继续」这类按钮（PDF 阅读器分页）
   *     · 对 body 派发 End / PageDown（有些阅读器监听键盘翻页）
   *   然后让上层重新探一次，看任务点标记有没有变绿。
   *
   * 【节流与止损】
   *   同一节最多尝试 MAX 次，间隔 ≥ 20s（翻页要等平台记账，不能连点刷屏）。
   *
   * 【返回值三态（D-092）】
   *   以前返回裸 boolean，于是「还在等节流窗口」与「次数用尽」长得一模一样，
   *   上层只能当「没动作」处理 → 直接判 section_stuck_non_media 停机。
   *   现在分开：
   *     { acted:true }                 本轮真做了动作，值得重新探一次
   *     { acted:false, waiting:true }  节流窗口内，还在等平台记账 —— **不许判停机**
   *     { acted:false, exhausted:true} 次数用尽 —— 才允许往下走停机流程
   *
   * @returns {Promise<{acted:boolean, waiting:boolean, exhausted:boolean, tries:number, max:number}>}
   */
  async _tryFinishNonMediaTasks(st, sec) {
    const NOOP = (waiting, exhausted, tries, max) => ({
      acted: false, waiting: waiting === true, exhausted: exhausted === true,
      tries: Number(tries) || 0, max: Number(max) || 0,
    });
    try {
      const key = String((sec && sec.pendingObjectIds || []).join(',')) || String(this._currentChapterIdValue || '');
      const now = Date.now();
      if (this._nonMediaKey !== key) { this._nonMediaKey = key; this._nonMediaTries = 0; this._nonMediaAt = 0; }
      const MAX = 4;
      if (this._nonMediaTries >= MAX) return NOOP(false, true, this._nonMediaTries, MAX);
      if (now - (this._nonMediaAt || 0) < 20000) return NOOP(true, false, this._nonMediaTries, MAX);

      this._nonMediaAt = now;
      this._nonMediaTries += 1;

      const frames = await this.adapter.getFrameDocuments();
      const expr = `(() => {
        var acted = 0;
        /* 1) 所有可滚动容器滚到底 */
        try {
          var all = document.querySelectorAll('div,section,article,main');
          for (var i = 0; i < all.length && i < 400; i++) {
            var el = all[i];
            if (el.scrollHeight - el.clientHeight > 40) {
              var before = el.scrollTop;
              el.scrollTop = el.scrollHeight;
              if (el.scrollTop !== before) acted++;
            }
          }
        } catch (e1) {}
        /* 2) 翻页类按钮（只认明确的文字，避免误点提交类按钮） */
        try {
          var btns = document.querySelectorAll('a,button,div[role=button],span[role=button]');
          for (var j = 0; j < btns.length && j < 300; j++) {
            var b = btns[j];
            var t = String(b.innerText || b.getAttribute('aria-label') || '').replace(/\\\\s+/g, '');
            if (!t || t.length > 8) continue;
            if (!/下一页|下页|继续阅读|下一节|next|Next/.test(t)) continue;
            var r = b.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) continue;
            try { b.click(); acted++; } catch (e2) {}
            if (acted > 6) break;
          }
        } catch (e3) {}
        /* 3) 键盘翻页（部分阅读器只监听键盘） */
        try {
          ['End', 'PageDown'].forEach(function (k) {
            try {
              document.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true }));
              if (document.body) document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true }));
              acted++;
            } catch (e4) {}
          });
        } catch (e5) {}
        return acted;
      })()`;

      let total = 0;
      for (const f of frames) {
        try {
          const n = await this.adapter.evalInFrame(f.frameId, expr);
          total += Number(n) || 0;
        } catch (_) { /* 单帧失败不影响其它帧 */ }
      }

      logger.info('ADVANCE', '尝试推进非视频任务点（翻页/滚到底，D-088）', {
        title: this._currentTitle,
        pendingKinds: (sec && sec.pendingKinds) || [],
        attempt: this._nonMediaTries,
        maxAttempts: MAX,
        actions: total,
        note: '这些不是视频任务点，只能靠翻页/阅读推进；做不动会明确停机',
      });
      return { acted: true, waiting: false, exhausted: false, tries: this._nonMediaTries, max: MAX };
    } catch (_) {
      /* 异常也算「还在试」而不是「没事」——否则一次偶发异常就能把整轮判成停机。 */
      return { acted: false, waiting: true, exhausted: false, tries: this._nonMediaTries || 0, max: 4 };
    }
  }

  /**
   * ★★ D-089：把本节的**文档类任务点**（PDF/PPT）做掉 —— 点开 + 拉到底。
   *
   * 【主人给的规则（2026-12-03 手机端实测，一句话）】
   *   "pdf 只要点进去全部拉到底就算完成"
   *   不需要读够时长、不需要页码计数、不需要真读内容 —— 打开并滚到末尾即可。
   *
   * 【为什么必须单独做这一步】
   *   8.1 真机：视频播完（progress 100）、页面上 PDF 任务点仍挂橙点、目录 unfinish=1。
   *   旧代码在「视频绿了」这一行直接切节 → PDF 永远没人碰 → 这一节永远结不掉。
   *   这就是「视频确实看完了、任务点却没消失」的真正原因：卡的是 PDF，不是视频。
   *
   * 【做法】
   *   1. 从探针任务点里挑出未完成的 ppt / book / document（按 objectid 定位）
   *   2. 在 cards frame 里点开对应条目（点标题链接，不是点图标 —— 图标是装饰）
   *   3. 找到 PDF 阅读器的滚动容器，滚到底；多页阅读器再滚两轮（渲染是异步的）
   *   4. 每节最多尝试 MAX 次、间隔 ≥ 节流时间，避免把页面点乱
   *   返回非 null 表示「本拍做了动作，调用方直接返回，等下一拍重新探」。
   *
   * @returns {Promise<null|object>} 非 null = 本拍已动过手，别再往下判
   */
  async _ensureDocTasksDone(st, sec = this._sectionTaskDone(st)) {
    try {
      if (!sec || sec.ok !== true || sec.done === true) return null;

      const pendingKinds = Array.isArray(sec.pendingKinds) ? sec.pendingKinds : [];
      const docKinds = pendingKinds.filter((k) => DOC_KINDS.indexOf(k) >= 0);
      /* 没有文档类欠账 → 不归这里管（可能是 live/audio，走原路） */
      if (!docKinds.length) return null;

      /* ★★ D-119：剩下的只有策略性留空的章节测验时，这里的"文档欠账"是**假账**
         （页内 class 滞后于服务端，实测同一节刷新前后 2→3 个绿标来回跳）。
         继续滚只会白烧 5 轮 ≈70 秒，最后还用一个错的理由停掉整门课。
         交给 `_sectionExitGate` 的 `chapter-quiz-policy` 出口处理。

         ★ D-120：**这条不再看模式**。原来只在 skip 时生效，理由是「别的模式下有守卫
         兜着」，但那个守卫（chapter-quiz-policy 出口）恰恰只在 skip 时放行 ——
         于是 save/submit 模式下这里照旧滚 5 轮白烧，然后 doc_task_unfinished 停整门课。
         「只剩测验」是**服务端**给的结论（unfinish 恰等于带未完成标签的项数，
         且没有任何非测验项被标未完成），跟我们要不要答这道题无关 ——
         不管答不答，滚 PDF 都是白烧。 */
      if (this._quizOnlyRemainder(st).only) {
        this._logThrottled('d119_doc_skip_quiz_only', 20000, () => {
          logger.info('ADVANCE', 'D-119：目录剩余任务点已能被章节测验解释完，不再滚文档', {
            title: this._currentTitle, pendingKinds: docKinds,
            chapterQuiz: this._chapterQuizMode(),
            willAnswer: this._quizAnswering() ? 'yes' : 'no（策略留空/无 AI）',
            note: '这些 ppt 的 ans-job-finished 是滞后/陈旧的；以目录 jobUnfinishCount 为准',
          });
        });
        return null;
      }

      const secKey = String(this._currentChapterIdValue || '');
      const now = Date.now();
      if (this._docKey !== secKey) { this._docKey = secKey; this._docTries = 0; this._docAt = 0; }

      const MAX = Number(this.cfg && this.cfg.safety && this.cfg.safety.docTaskMaxTries) > 0
        ? Number(this.cfg.safety.docTaskMaxTries) : 5;
      const GAP = Number(this.cfg && this.cfg.safety && this.cfg.safety.docTaskRetryGapMs) > 0
        ? Number(this.cfg.safety.docTaskRetryGapMs) : 12000;
      if (this._docTries >= MAX) {
        this._logThrottled('doc_task_giveup', 30000, () => {
          logger.error('ADVANCE', '文档类任务点多次尝试仍未完成，停止本轮（doc_task_unfinished）', {
            title: this._currentTitle, pendingKinds: docKinds, tries: this._docTries, maxTries: MAX,
            note: 'PDF/PPT 的完成条件是「点开 + 拉到底」；反复做不掉说明页面结构变了或需要人工看一眼',
          });
        });
        this.stop('doc_task_unfinished');
        return this._ret('STOPPED');
      }
      if (now - (this._docAt || 0) < GAP) {
        /* ★★ 2026-12-03 真机抓到的第二个 bug：这里原来 return null。
           调用方把 null 理解成「没有文档要处理」→ 照常切节。
           于是出现「15:31:06 闸门说本拍不切节 → 15:31:12 照样切」，
           差 5.8 秒，正好落在 12 秒节流窗口里。
           **等待 ≠ 没事**：还在等平台记账，必须继续拦住切节。 */
        /* ★ D-099：节流窗口内**什么也没做**，却回报 progress:true → 掩盖真失败。
           仍必须拦住切节（调用方按 outcome 拦，不按 progress 拦）。 */
        return this._ret('DOC_TASK_WAITING', { pendingKinds: docKinds });
      }

      this._docAt = now;
      this._docTries += 1;

      /* ★★ D-093（2026-12-04）：按 objectid **逐个**配对阅读器。
         以前这里只取 pendingObjectIds[0]，滚动时又不分「哪个阅读器属于哪个任务点」，
         一律全滚 —— 真机 2.3 节（4 个任务点、两个 pan-yz 阅读器
         file_6b3d… sh=14099 / file_81c3… sh=3612）只做掉一份，另一份永远 finished:false，
         5 次尝试后 stop('doc_task_unfinished')，后面的文档一次都没试过。 */
      const targets = this._docPendingTargets(st, sec);
      const cardsFrameId = (this._cardsFrameInfo(st) || {}).frameId || null;
      const acts = [];
      const prog = this._docProgressFor(st);
      let openedNow = 0;
      let unmatched = 0;

      /* ① 先逐个点开（每份只点一次，记账在 prog 里，换节即清） */
      for (const t of targets) {
        const rec = prog.get(t.objectid) || { opened: false, scrolls: 0, kind: t.kind };
        prog.set(t.objectid, rec);
        if (rec.opened || !cardsFrameId) continue;
        try {
          const r = await this.adapter.evalInFrame(cardsFrameId, this._docClickExpr(t.objectid));
          if (r && r.ok) { rec.opened = true; openedNow += 1; acts.push('open:' + t.objectid.slice(0, 8)); }
          else acts.push('open-miss:' + t.objectid.slice(0, 8) + ':' + String((r && r.reason) || '?'));
        } catch (_) { acts.push('open-err:' + t.objectid.slice(0, 8)); }
      }

      /* ② 等阅读器渲染，然后**逐份**配对滚到底（D-093） */
      await sleep(1200);

      const scrollExpr = `(() => {
        var acted = [];
        /* ★★ D-089 修正（2026-12-03 真机实测）：阅读器的滚动容器是 <html>，
           不是 div。之前只滚 div/section/main/article → 一个都改不动，
           日志出现 "scroll:0" 却还写着"已拉到末尾" —— 那句是假话，已改。
           实测：pan-yz 的书籍/PDF 阅读器 documentElement.scrollHeight=14109，
           把 documentElement.scrollTop 设成 scrollHeight 后确实停在底部。 */
        var el = document.documentElement;
        var b1 = el.scrollTop;
        el.scrollTop = el.scrollHeight;
        if (el.scrollTop !== b1) acted.push('html:' + b1 + '->' + el.scrollTop);
        if (document.body) {
          var b2 = document.body.scrollTop;
          document.body.scrollTop = document.body.scrollHeight;
          if (document.body.scrollTop !== b2) acted.push('body:' + b2 + '->' + document.body.scrollTop);
        }
        try {
          var b3 = window.scrollY;
          window.scrollTo(0, el.scrollHeight);
          if (window.scrollY !== b3) acted.push('win:' + b3 + '->' + window.scrollY);
        } catch (e) {}
        /* 阅读器里若有内部分页容器，也一并推到底 */
        var sels = ['#viewer','.pdfViewer','.pdfViewerContainer','#viewerContainer',
                    '.scrollableContainer','.page-container','.pdf-container'];
        for (var s = 0; s < sels.length; s++) {
          var nodes = document.querySelectorAll(sels[s]);
          for (var i = 0; i < nodes.length; i++) {
            var n = nodes[i];
            if (n.scrollHeight > n.clientHeight + 20) {
              var bb = n.scrollTop; n.scrollTop = n.scrollHeight;
              if (n.scrollTop !== bb) acted.push(sels[s] + ':' + bb + '->' + n.scrollTop);
            }
          }
        }
        /* 键盘兜底 */
        try {
          ['End','PageDown'].forEach(function (k) {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true }));
            if (document.body) document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true }));
          });
        } catch (e3) {}
        return { acted: acted, atBottom: (el.scrollTop + el.clientHeight) >= (el.scrollHeight - 30),
                 scrollTop: el.scrollTop, scrollHeight: el.scrollHeight };
      })()`;

      let scrolled = 0;
      let atBottomCount = 0;
      /* ★★ D-093：逐份配对 —— 每份文档找**它自己的**阅读器（URL 里带 file_<oid> 或
         objectid=<oid>），滚完再换下一份。以前是全 frame 无差别滚，滚了也证明不了
         「第 2 个 PDF 被打开过」。找不到对应帧就现点现滚（阅读器是同一块 DOM 换内容）。 */
      const MAX_SCROLLS = 2;
      for (const t of targets) {
        const rec = prog.get(t.objectid) || { opened: false, scrolls: 0, kind: t.kind };
        prog.set(t.objectid, rec);
        if (rec.scrolls >= MAX_SCROLLS) continue;

        let readers = this._docReaderFrames(await this.adapter.getFrameDocuments(), t.objectid);
        if (!readers.length && cardsFrameId) {
          try {
            const r = await this.adapter.evalInFrame(cardsFrameId, this._docClickExpr(t.objectid));
            if (r && r.ok) { rec.opened = true; await sleep(900); }
          } catch (_) { /* ignore */ }
          readers = this._docReaderFrames(await this.adapter.getFrameDocuments(), t.objectid);
        }
        if (!readers.length) { unmatched += 1; acts.push('no-reader:' + t.objectid.slice(0, 8)); continue; }

        for (const f of readers) {
          try {
            const r = await this.adapter.evalInFrame(f.frameId, scrollExpr);
            if (r && Array.isArray(r.acted)) {
              scrolled += r.acted.length;
              if (r.atBottom) atBottomCount += 1;
            }
          } catch (_) { /* 单帧失败不影响其它帧 */ }
        }
        rec.scrolls += 1;
        /* ★ 滚完立刻确认这一份有没有变绿，逐份记账（不再等整节一把梭） */
        acts.push('doc:' + t.objectid.slice(0, 8) + ':' + rec.scrolls);
      }
      acts.push('targets:' + targets.length);
      acts.push('openedNow:' + openedNow);
      if (unmatched) acts.push('unmatched:' + unmatched);
      acts.push('scroll:' + scrolled);
      acts.push('atBottom:' + atBottomCount);

      /* ★★ 不许再把「没滚动」写成「已拉到末尾」。
         实测教训：上一次日志写"已点开并拉到末尾"，实际 scroll:0 一下都没动 ——
         这种假成功比报错危险得多（D-085 的同一条原则）。 */
      if (scrolled === 0 && atBottomCount === 0) {
        logger.warn('ADVANCE', '文档任务点：这轮没能滚动阅读器（不算成功，下一轮重试）', {
          title: this._currentTitle,
          pendingKinds: docKinds,
          attempt: this._docTries,
          note: '滚动容器没找到；真机实测容器是 <html>，若这里持续为 0 说明页面结构变了',
        });
        /* ★ D-099：「滚了但没动」是**失败的味道**，不是进展。原来报 progress:true，
           等于告诉上层「有进展，继续转」——那正是页面结构变了却一直转下去的形态。
           现在如实报非进展；次数上限（docTaskMaxTries）仍会把它收口到 doc_task_unfinished。 */
        return this._ret('DOC_SCROLL_NOOP');
      }

      logger.info('ADVANCE', '本节文档任务点：逐份点开并滚到末尾（D-093）', {
        title: this._currentTitle,
        pendingKinds: docKinds,
        pendingObjectIds: sec.pendingObjectIds || [],
        targets: targets.map((t) => ({ oid: t.objectid.slice(0, 8), kind: t.kind })),
        openedNow, unmatched,
        finishedCount: sec.finishedCount, total: sec.total,
        attempt: this._docTries, maxTries: MAX,
        actions: acts,
        rule: 'PDF/PPT 完成条件＝点进去+全部拉到底（主人实测）；多份逐个配对，不再只做第一份',
      });

      /* 本拍动过手 → 让上层等一下再重新探，别在同一拍下结论 */
      return this._ret('DOC_TASK_PROGRESS', {
        pendingKinds: docKinds,
        scrolled, atBottom: atBottomCount, openedNow, targets: targets.length, unmatched,
      });
    } catch (e) {
      /* ★ D-089：异常不许静默变成「没欠账」。上一轮就是因为这里吞掉了错误，
         才出现「日志说拉到底、紧接着又切节」的自相矛盾。 */
      logger.warn('ADVANCE', '文档任务点处理异常（本拍不切节，等下一拍重试）', {
        title: this._currentTitle,
        err: String((e && e.message) || e).slice(0, 160),
      });
      /* ★ D-099：异常当然不是进展。原来 return progress:true，等于「出错也算往前走」，
         会把 failures 清零 —— 一个每拍都抛异常的缺陷因此可以永远转下去。 */
      return this._ret('DOC_TASK_ERROR');
    }
  }

  /* ── ★★ D-093：文档任务点「一份一对」的四个小工具 ─────────────────────────
     抽出来的原因：原来的实现把「点哪一个」「滚哪一个」混在一段 130 行的内联代码里，
     于是「只做第一份」这个 bug 谁都没看出来。拆成四个单一职责的小函数后，
     每一份文档的打开/滚动都能被单独断言（见 engine/d093-doc-multi.test.cjs）。 */

  /**
   * 本节待做的文档类任务点清单（按 objectid 去重，带 kind）。
   * 优先用探针的逐任务点清单（含 objectid 与 kind），拿不到时退回 judge 给的对象列表。
   */
  _docPendingTargets(st, sec) {
    const out = [];
    const cur = this._currentTocItem(st) || {};
    const want = String(cur.chapterId || this._currentChapterIdValue || '');
    const inv = this._lastInventory;
    const tasks = (inv && Array.isArray(inv.tasks)) ? inv.tasks : [];
    for (const t of tasks) {
      if (!t || t.finished === true) continue;
      if (DOC_KINDS.indexOf(String(t.kind || '')) < 0) continue;
      const oid = String(t.objectid || '');
      if (!oid) continue;
      const kid = knowledgeIdOf(t.frameUrl);
      if (want && kid && kid !== want) continue;          /* 上一节的任务点不许串进来 */
      if (out.some((x) => x.objectid === oid)) continue;
      out.push({ objectid: oid, kind: String(t.kind || '') });
    }
    if (!out.length && sec && Array.isArray(sec.pendingObjectIds)) {
      for (const raw of sec.pendingObjectIds) {
        const oid = String(raw || '');
        if (!oid || out.some((x) => x.objectid === oid)) continue;
        out.push({ objectid: oid, kind: 'unknown' });
      }
    }
    return out;
  }

  /** 本节文档处理进度（换节即重建，避免上一节的记录挡住这一节）。 */
  _docProgressFor(st) {
    const cur = this._currentTocItem(st) || {};
    const key = String(cur.chapterId || this._currentChapterIdValue || '');
    if (!this._docProgress || this._docProgressKey !== key) {
      this._docProgressKey = key;
      this._docProgress = new Map();
    }
    return this._docProgress;
  }

  /** 在 cards frame 里点开「某个 objectid」的文档条目（点标题链接，不点装饰图标）。 */
  _docClickExpr(oid) {
    return `(() => {
      var oid = ${JSON.stringify(String(oid || ''))};
      var cts = document.querySelectorAll('.ans-attach-ct');
      var hit = null;
      for (var i = 0; i < cts.length; i++) {
        var el = cts[i];
        if (el.classList.contains('ans-job-finished')) continue;
        var f0 = el.querySelector('iframe');
        var d0 = f0 ? (f0.getAttribute('data') || '') : '';
        var inHtml = String(el.innerHTML || '');
        if (oid && d0.indexOf(oid) < 0 && inHtml.indexOf(oid) < 0) continue;
        hit = el; break;
      }
      if (!hit) return { ok: false, reason: 'no-pending-doc-node' };
      var done = [];
      var a = hit.querySelector('a');
      if (a) { try { a.click(); done.push('click-a'); } catch (e1) {} }
      if (!a) { try { hit.click(); done.push('click-node'); } catch (e2) {} }
      var f2 = hit.querySelector('iframe');
      return {
        ok: true, clicked: done,
        iframeSrc: f2 ? String(f2.getAttribute('src') || '').slice(0, 80) : '',
        finishedNow: hit.classList.contains('ans-job-finished'),
      };
    })()`;
  }

  /**
   * 找出「属于这一份文档」的阅读器 frame。
   * 真机证据：pan-yz.chaoxing.com/screen/v2/file_**<objectid>**（两份文档 = 两个帧），
   * 外壳是 mooc-ans/screen/file?objectid=<objectid>。两种形态都算命中。
   */
  _docReaderFrames(frames, oid) {
    const o = String(oid || '');
    if (!o) return [];
    const out = [];
    for (const f of Array.isArray(frames) ? frames : []) {
      const u = String((f && f.url) || '');
      if (!u) continue;
      if (u.indexOf(o) < 0) continue;
      if (!/pan-yz|screen\/v2|modules\/(pdf|book)|objectid=|knowledge\/cards/i.test(u)) continue;
      out.push(f);
    }
    return out;
  }

  /**
   * 本节未完成的 media 任务点（judge.pendingSectionVideos 的薄封装）。
   * 拿不到/不可信时一律返回 ok:false —— 调用方据此退回「不猜」的保守路径。
   */
  /** 目标类任务点（D-070 可配置；默认 video+audio，保持历史行为）。 */
  _targetKinds() {
    const k = this.cfg && this.cfg.safety && this.cfg.safety.targetKinds;
    return Array.isArray(k) && k.length ? k : ['video', 'audio'];
  }

  _sectionPendingVideos(st) {
    const EMPTY = { ok: false, stale: false, pending: [], total: 0, finished: 0 };
    try {
      const cur = this._currentTocItem(st);
      const inv = this._lastInventory;
      const tasks = (inv && Array.isArray(inv.tasks)) ? inv.tasks : [];
      const r = pendingSectionVideos(tasks, cur && cur.chapterId ? String(cur.chapterId) : '', this._targetKinds());
      return (r && typeof r === 'object') ? r : EMPTY;
    } catch (_) { return EMPTY; }
  }

  /* ==========================================================================
   * D-064：一节多「知识卡片」（knowledge/cards?...&num=0/1/...）
   *
   * 真机事实（复测者实测，跨 6 节）：
   *   · 切换条在最外层 studentstudy 文档：ul.prev_ul > li[cardid][onclick=changeDisplayContent(seq,total,...)]
   *     —— 与「章内子任务」的 ul.prev_ul 同名不同实例，必须按 onclick+cardid 鉴别。
   *   · 单卡节是**常态**（6 节里 4 节只有 1 张卡）；单卡 ≠ 单任务点（有节单卡 4 个任务点）。
   *   · 切卡后 **cards frame id 不变**，只有它下面的**子 frame** 全死（一次 16 个 frameDetached）。
   *     → 不能缓存子 frameId；gatherState 每 tick 重新枚举 frame 树，天然刷新，别自己缓存。
   *   · 任务点可读时机：155ms 新 frame navigated、883ms 任务点可读（.ans-attach-ct 5→7）。
   *     → 轮询「cards frame 里 .ans-attach-ct > 0」，上限 5s，不用固定 sleep。
   * ========================================================================== */

  /** 外层（studentstudy）frame id —— 卡片切换条在这里。 */
  _topFrameId(st) {
    const fr = (st && Array.isArray(st.frames)) ? st.frames : [];
    const t = fr.find((f) => f && f.isTop) || fr[0];
    return t ? t.frameId : null;
  }

  /** knowledge/cards frame id + 当前 num（从 URL 取）。 */
  _cardsFrameInfo(st) {
    const fr = (st && Array.isArray(st.frames)) ? st.frames : [];
    for (const f of fr) {
      const u = String((f && f.url) || '');
      if (!/knowledge\/cards/i.test(u)) continue;
      const m = /[?&]num=(\d+)/i.exec(u);
      return { frameId: f.frameId, num: m ? Number(m[1]) : null, url: u };
    }
    return null;
  }

  /** 读卡片清单（外层文档）。 */
  async _readCardsInfo(st) {
    const fid = this._topFrameId(st);
    if (!fid) return { ok: false, total: 0, cards: [] };
    let r = null;
    try {
      /* ★ D-069：探针缺失时返回 noProbe 标记 —— 用来区分
         「老页面/旧探针（确认没有卡片条）」与「还没渲染（要等）」。 */
      r = await this.adapter.evalInFrame(fid, '__cx && __cx.cardsInfo ? __cx.cardsInfo() : {ok:false,noProbe:true}');
    } catch (_) { r = null; }
    if (!r) return { ok: false, total: 0, cards: [], noProbe: false, readFailed: true };
    if (r.noProbe) return { ok: false, total: 0, cards: [], noProbe: true };
    if (!r.ok || !Array.isArray(r.cards)) return { ok: false, total: 0, cards: [], noProbe: false };
    return r;
  }

  /** 轮询等「cards frame 里出现任务点」，返回是否就绪。 */
  async _waitCardsTasksReady(cardsFrameId, maxMs) {
    if (!cardsFrameId) return false;
    const deadline = Date.now() + (Number(maxMs) > 0 ? Number(maxMs) : 5000);
    while (Date.now() < deadline) {
      let n = 0;
      try {
        n = Number(await this.adapter.evalInFrame(
          cardsFrameId, 'document.querySelectorAll(".ans-attach-ct").length'
        )) || 0;
      } catch (_) { n = 0; }
      if (n > 0) return true;
      await sleep(250);
    }
    return false;
  }

  /**
   * 逐卡扫描 + 必要时切卡。返回非 null 时表示「本拍做了切卡动作」，调用方直接返回该 step。
   * 单卡节（total<=1）不切卡，只记录一次扫描结果后返回 null（优雅退化）。
   */
  async _ensureCardsScanned(st) {
    const cur = this._currentTocItem(st);
    const secKey = String((cur && cur.chapterId) || '');
    if (!secKey) return null;

    /* ★ D-069：本节状态表。切节即重建（杜绝沿用上一节账本）。 */
    if (!this._cardCollect || this._cardCollect.key !== secKey) {
      this._cardCollect = {
        key: secKey, state: 'pending', startedAt: Date.now(),
        total: 0, cards: [], title: this._currentTitle,
      };
      this._cardScan = new Map();        // cardid -> { media, finished, failed }
      this._cardAwait = null;            // 刚点过的卡，等它采集完
      this._cardSwitchCount = 0;
      this._cardClickTries = new Map();
    }
    const col = this._cardCollect;
    if (!(this._cardScan instanceof Map)) this._cardScan = new Map();
    if (!(this._cardClickTries instanceof Map)) this._cardClickTries = new Map();
    const timeoutMs = Number(this.cfg && this.cfg.safety && this.cfg.safety.cardDetectTimeoutMs) > 0
      ? Number(this.cfg.safety.cardDetectTimeoutMs) : 15000;

    /* ---------- 阶段一：采集本节卡片清单（每节只做一次）---------- */
    if (col.state === 'pending') {
      const info = await this._readCardsInfo(st);
      const cf = this._cardsFrameInfo(st);
      if (info.ok && info.cards.length > 1) {
        col.state = 'multi'; col.total = info.cards.length; col.cards = info.cards;
        logger.info('ADVANCE', '本节有多个知识卡片，开始逐卡采集', {
          title: col.title, cards: info.cards.length,
          list: info.cards.map((c) => String(c.title || '')).slice(0, 6),
        });
      } else if (info.ok && info.cards.length === 1) {
        col.state = 'single'; col.total = 1; col.cards = info.cards;
      } else if (!cf) {
        /* 连 knowledge/cards frame 都没有 → 老版页面，确认无卡片条（按单卡处理） */
        col.state = 'none';
      } else if (info.noProbe) {
        /* 探针缺失/旧探针 → 老页面，确认无卡片条（按单卡处理） */
        col.state = 'none';
      } else if (info.ok && info.cards.length === 0) {
        /* ★ 读到外层文档「成功但没有卡片 li」→ 这是**确认无**（老版/单卡页），
           不是「还没渲染」。若一直当 pending，会把「已看完的小节」拖到超时停机。
           区分依据：读失败（!info.ok）才说明可能还没就绪。 */
        col.state = 'none';
      } else {
        const waited = Date.now() - col.startedAt;
        if (waited > timeoutMs) {
          if (this._currentSectionDone(st)) {
            logger.warn('ADVANCE', '卡片清单读取超时，但整节已完成 → 软跳过并切下一节（不判失败）', {
              title: col.title, waitedMs: waited, timeoutMs,
            });
            col.state = 'timeout';
            
            this.failures = 0;
            return this.advanceSection(st, { by: 'toc-section-done', note: '卡片清单超时但目录说整节完成' });
          }
          col.state = 'timeout';
          logger.error('ADVANCE', '卡片清单迟迟读不到（超时），停止本轮', {
            title: col.title, waitedMs: waited, timeoutMs,
            liCount: info && info.cards ? info.cards.length : 0,
            hasCardsFrame: !!cf,
          });
          this.stop('card_detect_timeout');
          return this._ret('STOPPED');
        }
        /* 未就绪：本拍不做任何结论（避免拿旧 inventory 下判定） */
        return null;
      }
    }
    if (col.state === 'timeout') return null;

    /* ---------- 阶段二：记录「当前挂载那张卡」的任务点统计 ---------- */
    this._recordCurrentCard(st, col);

    /* ---------- 阶段三：单卡 / 老页面 → 不介入 ---------- */
    if (col.state === 'none' || col.state === 'single') return null;

    /* ---------- 阶段四：多卡 —— 点过的卡先等它采集完成 ---------- */
    if (this._cardAwait) {
      const done = this._cardScan.has(String(this._cardAwait.cardid));
      if (done) { this._cardAwait = null; }
      else {
        const waited = Date.now() - this._cardAwait.since;
        /* ★ D-081（复测建议 3）：这张卡**没有任何目标类任务点**（document/课件类）→
           给它一个「已知不支持」的出口，不许让并集永久 fail-closed。
           用够长的等待窗口兜底，避免「还没渲染」被误判成「不支持」。 */
        const noTargetMs = Number(this.cfg && this.cfg.safety && this.cfg.safety.cardNoTargetSettleMs) > 0
          ? Number(this.cfg.safety.cardNoTargetSettleMs) : 4000;
        if (waited > noTargetMs && this._currentCardHasNoTargetVideo(st)) {
          const nk = String(this._cardAwait.cardid);
          if (!this._cardScan.has(nk)) {
            this._cardScan.set(nk, { media: 0, finished: 0, noTarget: true });
          }
          /* ★ D-083（复测第六节 4）：把「当前卡片 DOM 摘要」直接带进这条 warn。
             背景：D-082 把取证方式设计成「cardDom 卡住时手动 --export-repro」，
             而 D-081 的 noTarget 软放行**正好让 document 卡不再卡住** —— 两个版本目标互相抵消，
             「症状还在屏幕上」的前提消失，证据再也采不到。
             现在改为**在这里自动落盘**：跑课顺手就把结构带回来，不需要人工抓现场。 */
          const cardDomSummary = this._cardDomSummary();
          logger.warn('ADVANCE', '这张卡片没有目标类任务点（document/课件类，已知不支持），记为已处理并放行', {
            title: col.title, cardid: nk.slice(0, 16), waitedMs: waited,
            note: 'D-081：不再让它把并集永久判成 false',
            cardDom: cardDomSummary,
            hint: 'D-084：结构快照在「卡片挂载」时就已落盘（diagnostics/*-card_structure-*.json）',
          });
          this._captureCardSnapshot(st, col, 'no_target');
          this._cardAwait = null;
          return null;
        }
        if (waited > timeoutMs) {
          /* ★ D-081（复测建议 4）：整节已完成时，不该因为「等卡」把整轮判失败 */
          if (this._currentSectionDone(st)) {
            logger.warn('ADVANCE', '切卡等待超时，但整节已完成 → 软跳过并切下一节（不判失败）', {
              title: col.title, cardid: String(this._cardAwait.cardid).slice(0, 16), waitedMs: waited, timeoutMs,
            });
            this._cardAwait = null;
            
            this.failures = 0;
            return this.advanceSection(st, { by: 'toc-section-done', note: '切卡超时但目录说整节完成' });
          }
          logger.error('ADVANCE', '切卡后任务点迟迟未就绪（超时），停止本轮', {
            title: col.title, cardid: String(this._cardAwait.cardid).slice(0, 16), waitedMs: waited, timeoutMs,
          });
          this.stop('card_detect_timeout');
          return this._ret('STOPPED');
        }
        return null;                      /* 等采集，不重复点击 */
      }
    }

    /* ---------- 阶段五：找一张「还没采集」的卡 ---------- */
    const next = col.cards.find((c) => !this._cardScan.has(String(c.cardid)));
    if (!next) {
      /* ★ D-074：所有卡都采集完了 —— 这里同样不能只 return null 当甩手掌柜，
         要先问并集：全绿就结算切节（否则末卡判不出结论时又回到空转）。 */
      const settled = await this._trySettleByUnion(st, 'all-cards-collected');
      if (settled) return settled;
      return null;
    }

    /* ★ D-073（复测报告 B3）：切卡守卫从「播放器没 ended」改成
         「当前卡的目标视频是否都已判定完成（平台绿 或 已记录）」。
         原实现要求 !paused && !ended —— 复测里 1.3 卡 0 进节就已 85.9% 且平台标绿，
         却因为「还没到 98.5%、播放器还在播」被一路推到 98.4%，白播 7 分 19 秒。
         现在：平台已绿/本卡无未完成目标 → 允许切（播放器还在播也切）。 */
    if (!this._currentCardTargetsSettled(st)) return null;

    const topId = this._topFrameId(st);
    if (!topId) return null;

    /* 同一张卡限次（防风控 + 防死循环） */
    const nextKey = String(next.cardid);
    const tries = (this._cardClickTries.get(nextKey) || 0) + 1;
    this._cardClickTries.set(nextKey, tries);
    if (tries > 3) {
      this._cardScan.set(nextKey, { media: 0, finished: 0, failed: true });
      logger.warn('ADVANCE', '这张卡片点了多次仍采集不到，标记 failed', { title: next.title, tries: tries - 1, cardid: nextKey.slice(0, 16) });
      return this._stopOnCardCollectFailed(col, next, 'retry-exhausted');
    }

    const r = await this.clickFound(topId, 'cardsTab', { index: next.i });
    if (!r || !r.ok) {
      this._cardScan.set(nextKey, { media: 0, finished: 0, failed: true });
      logger.warn('ADVANCE', '切换知识卡片失败，标记 failed', {
        title: next.title, cardid: nextKey.slice(0, 16), reason: (r && r.reason) || null,
      });
      return this._stopOnCardCollectFailed(col, next, (r && r.reason) || 'click-failed');
    }
    this._cardSwitchCount = (this._cardSwitchCount || 0) + 1;
      this._cardSwitchAt = Date.now();   /* ★ D-073：供 PLAYING_CHECK 换卡豁免窗口 */
    this._cardAwait = { cardid: nextKey, since: Date.now() };   /* ★ 关键：点过就等，不再重复点 */
    logger.info('ADVANCE', '已切换到知识卡片', {
      title: next.title, num: next.num, total: col.cards.length, cardid: nextKey.slice(0, 16),
    });
    const cf2 = this._cardsFrameInfo(st);
    await this._waitCardsTasksReady(cf2 && cf2.frameId, 5000);
    return this._ret('CARD_SWITCHED');
  }

  /**
   * 记录「当前挂载那张卡」的 media 任务点统计（按 cards frame 的 num 反查 cardid）。
   * 任务点按 knowledgeid 无法区分卡片，只能按当前挂载算 —— 所以必须逐卡切过去读。
   */
  _recordCurrentCard(st, col) {
    try {
      /* ★ D-084：**先落结构快照，再做统计**。
         位置很关键：下面每个 return 的条件（curNum 读不到 / 卡不在清单里 /
         `_sectionPendingVideos` 不 ok）**恰好就是「这是一张文档/课件卡」的特征** ——
         把采集放在它们后面，等于对最需要样本的那类卡片永久失明。 */
      this._captureCardSnapshot(st, col, 'card_mounted');
      /* ★ D-070：防御性初始化。原实现直接 this._cardScan.get()，
         若谁先调本方法（测试/未来重构），会 TypeError 并被下面的 catch 静默吞掉 —— 
         表现为"什么都没发生"，极难排查。 */
      if (!(this._cardScan instanceof Map)) this._cardScan = new Map();
      const cf = this._cardsFrameInfo(st);
      const curNum = cf && cf.num != null ? cf.num : null;
      if (curNum == null) return;
      const curCard = (col.cards || []).find((c) => Number(c.num) === Number(curNum));
      if (!curCard) return;
      const pv = this._sectionPendingVideos(st);
      if (!pv || !pv.ok) return;
      const prev = this._cardScan.get(String(curCard.cardid)) || {};
      const rec = {
        media: Number(pv.total) || 0,
        finished: Number(pv.finished) || 0,
        failed: !!prev.failed,
      };
      this._cardScan.set(String(curCard.cardid), rec);
      this._persistSectionState(col);
    } catch (_) { /* 记录失败不阻塞 */ }
  }

  /**
   * ★ D-070：把本节卡片采集表落盘到 learn.json 的 sections[]（复测者建议）。
   * **跨运行只作提示** —— 切节判据仍以平台任务点为准（平台可能把进度退回）。
   * 失败不影响主流程（写盘异常只打 debug）。
   */
  _persistSectionState(col) {
    try {
      if (!col || !col.key) return;
      if (!BUS || typeof BUS.reportSection !== 'function') return;
      const cards = (col.cards || []).map((c) => {
        const r = this._cardScan.get(String(c.cardid)) || null;
        return {
          cardid: String(c.cardid),
          num: Number(c.num),
          title: String(c.title || ''),
          collected: !!r,
          media: r ? Number(r.media) || 0 : 0,
          finished: r ? Number(r.finished) || 0 : 0,
          failed: !!(r && r.failed),
        };
      });
      BUS.reportSection({
        chapterId: col.key,
        title: col.title || '',
        kind: col.state,
        total: Number(col.total) || 0,
        cards: cards,
      });
    } catch (_) { /* 落盘失败不影响主流程 */ }
  }

  /**
   * 本节「所有卡片的 media 任务点是否都完成」。
   * 返回 null = 无法判定（老页面/单卡/未扫完），调用方按旧逻辑处理；
   * 返回 false = 明确还有卡片没播完 → 不许切节。
   */
  _cardsUnionDone(st) {
    /* ★ D-069（复测报告第 (2) 条）：原实现不校验 chapterId，只遍历「扫到过的卡」——
       「没扫到的卡根本不在表里」，所以这个「并集」实际是「已扫卡的并集」，
       天然返回不了 false → 复测里 1.3 拿上一节的 7/7 判定 true 直接放行（静默漏刷）。
       新判据：三态 + 绑 chapterId + 未采集即 fail-closed。 */
    const cur = this._currentTocItem(st);
    const secKey = String((cur && cur.chapterId) || '');
    const col = this._cardCollect;

    /* 没有本节采集记录 / 记录属于别的节 → 明确不许切节（不许当成「无法判定」） */
    if (!secKey) return null;
    if (!col || col.key !== secKey) return false;

    /* 老页面 / 单卡：没有「别的卡」概念 → 交回旧逻辑（null） */
    if (col.state === 'none' || col.state === 'single') return null;

    /* 采集未完成 / 超时 → 不许切节 */
    if (col.state === 'pending' || col.state === 'timeout') return false;

    /* multi：每一张卡都必须「已采集 且 目标类任务点全部完成」 */
    const rec = this._cardScan;
    if (!(rec instanceof Map)) return false;
    for (const c of (col.cards || [])) {
      const r = rec.get(String(c.cardid));
      if (!r) return false;                       /* 有卡未采集 → 不许切节（fail-closed） */
      /* ★ D-081：0 个目标类任务点的卡（document/课件类）已明确「已知不支持」→
         不参与阻塞，否则并集永久 false、本节永远结不了论。 */
      if (r.noTarget) continue;
      /* ★ D-073（复测报告 B8）：采集失败的卡**不得**参与「并集通过」。
           原实现 continue 跳过 → 并集可以虚 true → 既漏刷又虚增计数。
           现在：有失败卡 → 本节不许判完成（上层据此停机报 card_collect_failed）。 */
      if (r.failed) return false;
      if ((Number(r.media) || 0) > (Number(r.finished) || 0)) return false;
    }
    /* ★★ D-120（Issue #2 第 3 条）：**并集必须看得见测验**。
       原实现只比 media / finished，而「章节测验」那张卡片 media=0、finished=0
       （要么 noTarget，要么整卡没有目标类任务点）→ 天然 `0 > 0` 为假 → 通过。
       于是「视频绿了 + 测验一个字没写」被判成「本节全绿」，测验从头到尾没被处理过
       —— 复测两轮 22 节、`[QUIZTAB]` 0 行，就是这么来的。

       口径（与 `_quizAnswering` 同一个判据，不再另写一份）：
         · 主人策略是 skip，或没配 AI（= D-038 的「等于没开 AI」）→ 测验是**策略性留空**，
           不参与阻塞（D-088/D-119 的结论原样保留，不许把「永远差一个」放回来）；
         · 测验**要作答**且本章还没处理过（`_quizTabDoneFor !== chapter`）→ 不许判全绿，
           把控制流让回主循环去开测验、作答；
         · 清单读不到 → 不猜，按旧行为（不阻塞）。 */
    if (this._quizAnswering() && this._quizReachable(st)) {
      const pq = this._pendingQuizTasks(st);
      if (pq && pq.pending.length) {
        const chapter = this.currentChapterTitle(st);
        if (this._quizTabDoneFor !== chapter) {
          this._logThrottled('d120_union_quiz_pending', 15000, () => {
            logger.info('ADVANCE', 'D-120：还有章节测验没作答 —— 并集不算全绿，先去做测验', {
              title: this._currentTitle, chapter,
              pendingQuiz: pq.pending.length, totalQuiz: pq.total,
              chapterQuiz: this._chapterQuizMode(),
              note: 'Issue #2：测验卡的 media/finished 都是 0，旧并集天然放行',
            });
          });
          return false;
        }
      }
    }
    return true;
  }

  /** 这个播放器是否对应「某个未完成的 media 任务点」（按 objectid 对齐，对不上就 false） */
  _videoMatchesPending(video, pv) {
    try {
      if (!pv || !pv.ok || !Array.isArray(pv.pending) || !pv.pending.length) return false;
      const oid = String((video && video.objectid) || '');
      if (!oid) return false;
      return pv.pending.some((t) => String((t && t.objectid) || '') === oid);
    } catch (_) { return false; }
  }

  /**
   * 挑「本节未完成、且本次运行还没开始播过」的那个播放器。
   * 找不到（或任务点没有 objectid、无法定位）返回 null —— 绝不猜、绝不拿别的视频冒充。
   * 全部未完成任务点都已播过一次（平台还没记账）时也返回 null，
   * 交给后面的「未确认」逻辑（拍快照 / 累积 streak / 停止）。
   */
  /**
   * 按 objectid 反查 video 子 iframe，补齐 `_lastVideos`（D-054）。
   *
   * 为什么需要：超星「一节多视频」时，每个视频各自在一个
   * `ananas/modules/video/index.html` 子 iframe 里（frame 树形如
   * studentstudy → knowledge/cards → video/index.html × N）。
   * cards frame 自身没有 <video>，靠常规探针汇总会得到空列表，
   * 于是「还有没播的视频」却挑不出可点的播放器。
   *
   * 做法：只对「pending 里还没在 _lastVideos 出现过」的 objectid，
   * 逐个 video 子 iframe 读它的 <video>.currentSrc 抽 32-hex 比对。
   * 命中就补一条 { frameId, frameUrl, objectid, src, currentTime, paused }。
   */
  async _enrichVideosFromFrames(pv) {
    try {
      const pending = (pv && Array.isArray(pv.pending)) ? pv.pending : [];
      if (!pending.length) return;
      const known = new Set((Array.isArray(this._lastVideos) ? this._lastVideos : [])
        .map((v) => String((v && v.objectid) || '')).filter(Boolean));
      const missing = pending.map((t) => String((t && t.objectid) || '')).filter((o) => o && !known.has(o));
      if (!missing.length) return;

      const frames = await this.adapter.getFrameDocuments().catch(() => []);
      const vidFrames = (frames || []).filter((f) => /ananas\/modules\/video|modules\/video\/index\.html/i.test(f.url || ''));
      if (!vidFrames.length) return;

      const probeExpr = `(() => {
        const v = document.querySelector('video');
        if (!v) return '';
        const s = String(v.currentSrc || v.getAttribute('src') || '');
        const m = /[0-9a-fA-F]{32}/.exec(s);
        return m ? m[0] : '';
      })()`;

      const added = [];
      for (const f of vidFrames) {
        let oid = '';
        try { oid = String(await this.adapter.evalInFrame(f.frameId, probeExpr) || ''); } catch (_) { oid = ''; }
        if (!oid || !missing.includes(oid)) continue;
        if (known.has(oid)) continue;
        this._lastVideos = (Array.isArray(this._lastVideos) ? this._lastVideos : []).concat([{
          frameId: f.frameId,
          frameUrl: String(f.url || ''),
          objectid: oid,
          src: '',
          duration: null,
          currentTime: 0,
          paused: true,
        }]);
        known.add(oid);
        added.push({ objectid: oid.slice(0, 12), frameId: String(f.frameId).slice(0, 10) });
      }
      if (added.length) {
        logger.info('ADVANCE', '已从 video 子 iframe 补齐播放器候选', { added, totalVideos: this._lastVideos.length });
      }
    } catch (e) {
      logger.warn('ADVANCE', '反查 video 子 iframe 失败', { err: String((e && e.message) || e).slice(0, 100) });
    }
  }

  _pickUnplayedVideo(st, pv) {
    try {
      if (!pv || !pv.ok || !Array.isArray(pv.pending) || !pv.pending.length) return null;
      const vids = Array.isArray(this._lastVideos) ? this._lastVideos : [];
      const notStarted = [];
      for (const t of pv.pending) {
        const oid = String((t && t.objectid) || '');
        if (!oid) continue;
        /* ★ D-039：按 objectid 记账，且「尝试」与「成功」都排除；
           单个候选连续起播失败 ≥3 次也排除，避免死循环。 */
        if (this._startedVideoIds.has(oid)) continue;
        if (this._attemptedVideoIds.has(oid)) continue;
        if ((this._unstartableVideoIds.get(oid) || 0) >= 3) continue;
        for (const v of vids) {
          if (String(v.objectid || '') !== oid) continue;
          notStarted.push(v);
          break;
        }
      }
      return notStarted.length ? notStarted[0] : null;
    } catch (_) { return null; }
  }

  /**
   * 把「剩余任务点都起播失败」的现场落到诊断快照（D-039）。
   * 目的：失败必须**可见**，而不是像旧版那样静默空转 108 轮。
   */
  _dumpStuckVideos(st, pv, stuck) {
    try {
      const snap = {
        at: new Date().toISOString(),
        reason: 'video_task_unreachable',
        section: this._currentTitle || '',
        chapterId: String(this._currentChapterId() || ''),
        pendingCount: (pv && pv.pending) ? pv.pending.length : 0,
        totalVideos: pv ? pv.total : 0,
        finishedVideos: pv ? pv.finished : 0,
        stuck,
        attemptedIds: Array.from(this._attemptedVideoIds || []),
        startedIds: Array.from(this._startedVideoIds || []),
        pending: ((pv && pv.pending) || []).map((t) => ({
          objectid: String((t && t.objectid) || ''),
          frameUrl: String((t && t.frameUrl) || '').slice(0, 200),
        })),
        videos: (Array.isArray(st && st.videos) ? st.videos : []).map((v) => ({
          objectid: String(v.objectid || ''),
          src: String(v.src || '').slice(0, 160),
          duration: v.duration,
          currentTime: v.currentTime,
          paused: v.paused,
        })),
      };
      const path = require('node:path');
      const fs = require('node:fs');
      const dir = path.join((this.cfg && this.cfg.stateDir) || process.env.CX_STATE_DIR || '.', 'diagnostics');
      try { fs.mkdirSync(dir, { recursive: true }); } catch (_) { /* ignore */ }
      const file = path.join(dir, new Date().toISOString().replace(/[:.]/g, '-') + '-video_unstartable.json');
      fs.writeFileSync(file, JSON.stringify(snap, null, 2));
      logger.warn('ADVANCE', '已写入起播失败快照', { file: String(file).slice(-64) });
    } catch (e) {
      logger.warn('ADVANCE', '写起播失败快照失败', { err: String((e && e.message) || e).slice(0, 100) });
    }
  }

  /* ==========================================================================
   * 直播回放任务点（D-026）
   * --------------------------------------------------------------------------
   * 超星直播不是 <video>：
   *   卡片 iframe = mooc1 .../ananas/modules/live/index.html（只是入口，无 video）
   *   真播放器   = https://live.chaoxing.com/courseLive/pclive?streamName=..&vdoid=..
   *                └─ 内嵌 https://zhibo.chaoxing.com/live/course/watch?...（video.js + HLS）
   *
   * 进度口径（2026-11-16 实测，唯一可信来源）：
   *   播放器页每 30s 打一次 GET https://zhibo.chaoxing.com/saveTimePc?...&isStart=1，
   *   服务端按**墙钟**累计，每 5 分钟落一次 liveinfo 的 percentValue/timeLong。
   *   ⇒ 引擎只需「把播放器页开着并保持 playing 态」，再轮询 liveinfo 等 percentValue ≥ 90。
   *
   * 为什么不用本地 currentTime 判定：headless 里 HLS+MSE 的 currentTime 恒为 0
   * （webkitVideoDecodedByteCount 恒 0；同一浏览器播 mp4 正常解码 442 帧），
   * 但 paused=false 时心跳照发、percentValue 照涨（实测 241s → 6.83%）。
   * ========================================================================*/

  /** 读 liveinfo 的服务端进度。
   *
   * ★ 2026-11-16 真机教训（D-027）：原来只在 cards frame 里 `evalInFrame` 发请求，
   *   而轮询循环每分钟 `attachTarget(播放器)` ↔ `attachTarget(学习页)` 来回切。
   *   实测后果：多次 attach 后 `Runtime.evaluate` 集体超时（一次播放器标签页的
   *   渲染进程吃到 793MB），进度彻底读不到，播放器越堆越多。
   *
   *   现在优先走 **Node 侧 fetch**（adapter.getAllCookies() 拿真实 cookie 自己发请求），
   *   完全不依赖 CDP 附着，也不受页面卡顿影响；只有拿不到 cookie/上下文时才回退到
   *   页面内 fetch（_liveInfoFrame）。
   */
  async _liveInfo(knowledgeId, liveId, ctx) {
    if (ctx && typeof fetch === 'function') {
      const n = await this._liveInfoNode(knowledgeId, liveId, ctx).catch(() => null);
      if (n && n.ok) return n;
    }
    return this._liveInfoFrame(knowledgeId, liveId);
  }

  /** Node 侧带 cookie 直接请求 liveinfo（最快、最稳，不碰 CDP） */
  async _liveInfoNode(knowledgeId, liveId, ctx) {
    const getCk = this.adapter && this.adapter.getAllCookies;
    if (typeof getCk !== 'function') return { ok: false, error: 'no-cookie-api' };
    const all = await getCk.call(this.adapter);
    if (!Array.isArray(all) || !all.length) return { ok: false, error: 'no-cookies' };
    const jar = all
      .filter((c) => /chaoxing\.com$/i.test(String((c && c.domain) || '').replace(/^\./, ''))
        || /chaoxing\.com/i.test(String((c && c.domain) || '')))
      .map((c) => c.name + '=' + c.value).join('; ');
    if (!jar) return { ok: false, error: 'no-chaoxing-cookies' };
    const p = new URLSearchParams();
    p.set('liveid', String(liveId));
    p.set('userid', String((ctx && ctx.userid) || ''));
    p.set('clazzid', String((ctx && ctx.clazzid) || ''));
    p.set('knowledgeid', String(knowledgeId || ''));
    p.set('courseid', String((ctx && ctx.courseid) || ''));
    p.set('jobid', 'live-' + String(liveId));
    p.set('ut', 's');
    const res = await fetch('https://mooc1.chaoxing.com/ananas/live/liveinfo?' + p.toString(), {
      headers: {
        cookie: jar,
        accept: 'application/json, text/javascript, */*; q=0.01',
        'x-requested-with': 'XMLHttpRequest',
        referer: 'https://mooc1.chaoxing.com/mycourse/studentstudy',
      },
    });
    const txt = await res.text();
    let j = null;
    try { j = JSON.parse(txt); } catch (_) { return { ok: false, error: 'bad-json:' + txt.slice(0, 40) }; }
    const dd = j && j.temp && j.temp.data;
    if (!dd) return { ok: false, error: 'no-data' };
    return {
      ok: true,
      percent: Number(dd.percentValue) || 0,
      timeLong: Number(dd.timeLong) || 0,
      duration: Number(dd.duration) || 0,
      viewUrl: dd.viewUrl || '',
      streamName: dd.streamName || '',
    };
  }

  /** 页面内读（回退路径）：在 cards frame 里带 cookie 请求，同源 mooc1 */
  async _liveInfoFrame(knowledgeId, liveId) {
    try {
      const docs = await this.adapter.getFrameDocuments();
      const want = String(knowledgeId || '');
      const cards = (docs || []).filter((d) => /knowledge\/cards/i.test(String(d.url || '')));
      const f = cards.find((d) => want && String(d.url).indexOf('knowledgeid=' + want) >= 0) || cards[0];
      if (!f) return { ok: false, error: 'no-cards-frame' };
      const lid = JSON.stringify(String(liveId));
      const kid = JSON.stringify(want);
      const expr = '(async () => { try {' +
        ' var d = (window.AttachmentSetting && window.AttachmentSetting.defaults) || {};' +
        ' var p = new URLSearchParams();' +
        ' p.set("liveid", ' + lid + ');' +
        ' p.set("userid", d.userid || "");' +
        ' p.set("clazzid", d.clazzId || d.clazzid || "");' +
        ' p.set("knowledgeid", d.knowledgeid || ' + kid + ');' +
        ' p.set("courseid", d.courseid || d.courseId || "");' +
        ' p.set("jobid", "live-" + ' + lid + ');' +
        ' p.set("ut", "s");' +
        ' var r = await fetch("https://mooc1.chaoxing.com/ananas/live/liveinfo?" + p.toString(), { credentials: "include" });' +
        ' var j = await r.json();' +
        ' var dd = (j && j.temp && j.temp.data) || null;' +
        ' if (!dd) return { ok: false, error: "no-data" };' +
        ' return { ok: true, percent: Number(dd.percentValue) || 0, timeLong: Number(dd.timeLong) || 0,' +
        '   duration: Number(dd.duration) || 0, viewUrl: dd.viewUrl || "", streamName: dd.streamName || "" };' +
        ' } catch (e) { return { ok: false, error: String((e && e.message) || e) }; } })()';
      const r = await this.adapter.evalInFrame(f.frameId, expr);
      if (r && typeof r === 'object') return r;
      return { ok: false, error: 'bad-result' };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e).slice(0, 150) };
    }
  }

  /** 抓一次 liveinfo 需要的学生上下文（userid/clazzid/courseid），成功即缓存 */
  async _liveCtxOf(knowledgeId) {
    const key = String(knowledgeId || '');
    if (this._liveCtx && this._liveCtx.key === key) return this._liveCtx;
    try {
      const docs = await this.adapter.getFrameDocuments();
      const cards = (docs || []).filter((d) => /knowledge\/cards/i.test(String(d.url || '')));
      const f = cards.find((d) => key && String(d.url).indexOf('knowledgeid=' + key) >= 0) || cards[0];
      if (!f) return null;
      const expr = '(() => { var d = (window.AttachmentSetting && window.AttachmentSetting.defaults) || {};'
        + ' return { userid: String(d.userid || ""), clazzid: String(d.clazzId || d.clazzid || ""),'
        + '   courseid: String(d.courseid || d.courseId || ""), knowledgeid: String(d.knowledgeid || "") }; })()';
      const r = await this.adapter.evalInFrame(f.frameId, expr);
      if (r && r.userid) {
        this._liveCtx = { key, userid: r.userid, clazzid: r.clazzid, courseid: r.courseid };
        return this._liveCtx;
      }
    } catch (_) { /* 拿不到就走回退路径 */ }
    return null;
  }

  /**
   * 让直播播放器进入 playing 态（muted + play）。
   * 只读 + 播放，不点任何「提交/报名/发送」类按钮。
   */
  async _liveEnsurePlaying(timeoutMs) {
    const deadline = Date.now() + (Number(timeoutMs) || 10000);
    let lastErr = 'no-zhibo-frame';
    const expr = '(() => { var v = document.querySelector("video");' +
      ' if (!v) return { ok: false, why: "no-video" };' +
      ' try { v.muted = true; } catch (e) {}' +
      ' var p = null; try { p = v.play(); } catch (e) {}' +
      ' if (p && p.catch) p.catch(function () {});' +
      ' return { ok: true, paused: !!v.paused, dur: Number(v.duration) || 0, rs: v.readyState }; })()';
    while (Date.now() < deadline) {
      let docs = [];
      try { docs = await this.adapter.getFrameDocuments(); } catch (e) {
        lastErr = String((e && e.message) || e);
        await sleep(1500);
        continue;
      }
      const z = (docs || []).find((d) => /zhibo\.chaoxing\.com/i.test(String(d.url || '')));
      if (!z) { lastErr = 'zhibo-frame-missing'; await sleep(1500); continue; }
      let r = null;
      try { r = await this.adapter.evalInFrame(z.frameId, expr); } catch (e) {
        lastErr = String((e && e.message) || e);
        await sleep(1500);
        continue;
      }
      if (r && r.ok && r.dur > 0) {
        if (!r.paused) return { ok: true, dur: r.dur };
        /* autoplay 可能需要第二次触发 */
        await sleep(1200);
        let r2 = null;
        try { r2 = await this.adapter.evalInFrame(z.frameId, expr); } catch (_) { /* ignore */ }
        if (r2 && r2.ok) return { ok: true, dur: r2.dur, paused: !!r2.paused };
      }
      await sleep(1500);
    }
    return { ok: false, error: lastErr };
  }

  /**
   * 直播回放：开播放器标签页 → 保持 playing → 轮询 liveinfo percentValue → 达标切节。
   * 返回与其它 tick 分支相同的 { progress, outcome } 形状。
   */
  async handleLiveTask(st) {
    const task = this._currentTask(st);
    const cur = this._currentTocItem(st);
    const knowledgeId = String((cur && cur.chapterId) || '');
    const liveId = String((task && task.liveId) || '');
    const liveCfg = (this.cfg && this.cfg.live) || {};
    const donePercent = Number(liveCfg.donePercent) || 90;
    const pollMs = Number(liveCfg.pollMs) || 60000;
    const startTimeoutMs = Number(liveCfg.startTimeoutMs) || 60000;
    const maxMs = Number(liveCfg.maxMs) || 150 * 60 * 1000;

    if (!liveId) {
      this.failures += 1;
      logger.warn('LIVE', '直播任务点缺少 liveId，无法定位播放器', { section: this._currentTitle, kind: 'live' });
      return this._ret('LIVE_NO_ID');
    }

    /* 上下文只需抓一次（userid/clazzid/courseid），之后 Node 侧直接发请求 */
    const ctx = await this._liveCtxOf(knowledgeId);
    const info = await this._liveInfo(knowledgeId, liveId, ctx);
    if (!info || !info.ok) {
      this.failures += 1;
      logger.warn('LIVE', '读取直播信息失败', {
        section: this._currentTitle, liveId, error: (info && info.error) || 'unknown',
      });
      return this._ret('LIVE_INFO_FAIL');
    }

    if (info.percent >= donePercent) {
      logger.info('LIVE', '直播回放已达超星完成线，切下一节', {
        section: this._currentTitle, percent: info.percent, donePercent,
      });
      /* ★ D-102（写 D-102 的测试时抓到的真缺陷）：早退必须先**收摊**。
         这条路径在「上一拍已经开了播放器、这一拍服务端忽然说到完成线」时进入，
         原来直接 return advanceSection —— 播放器标签页没人关、_liveWait 没人清，
         一节节积累下去就是真机上「堆了 8 个 HLS 播放器、单进程 793MB」那个形状。 */
      if (this._livePlayer && this._livePlayer.liveId === liveId) {
        try { await this.adapter.closeTarget(this._livePlayer.targetId); } catch (_) { /* ignore */ }
        logger.info('LIVE', '已达完成线，关闭遗留的播放器标签页', {
          section: this._currentTitle, targetId: this._livePlayer.targetId,
        });
        this._livePlayer = null;
      }
      this._liveWait = null;
      const studyTarget0 = (typeof this.adapter.getTargetId === 'function') ? this.adapter.getTargetId() : null;
      if (studyTarget0) { try { await this.adapter.attachTarget(studyTarget0); } catch (_) { /* ignore */ } }
      this._videoSeenThisSection = true;
      this.failures = 0;
      /* ★ D-101：这个 percent 来自**平台接口**（服务端算的观看时长），
         不是前端类名 —— 按 PLATFORM_INDEX 记账，不是「我们播完了」。 */
      
      return this.advanceSection(st, {
        by: 'live-platform-percent',
        note: '直播回放平台进度已达完成线（服务端 percent=' + info.percent + ' ≥ ' + donePercent + '）',
      });
    }

    const studyTarget = (typeof this.adapter.getTargetId === 'function') ? this.adapter.getTargetId() : null;

    /* ── 播放器标签页：复用优先，绝不多开（D-027 真机教训） ──
     * 原来每进一次 handleLiveTask 就 openTarget 一个新播放器，且轮询里来回
     * attachTarget 切换，实测堆到 8+ 个 HLS 播放器标签页，单个渲染进程 793MB，
     * Runtime.evaluate 集体超时，进度彻底读不到。现在同 liveId 复用同一个。 */
    let playerId = null;
    if (this._livePlayer && this._livePlayer.liveId !== liveId) {
      /* 上一条直播遗留的播放器：关掉，避免标签页越堆越多 */
      try { await this.adapter.closeTarget(this._livePlayer.targetId); } catch (_) { /* ignore */ }
      logger.info('LIVE', '关闭上一条直播遗留的播放器标签页', {
        section: this._currentTitle, targetId: this._livePlayer.targetId,
      });
      this._livePlayer = null;
    }
    if (this._livePlayer && this._livePlayer.liveId === liveId) {
      try {
        await this.adapter.attachTarget(this._livePlayer.targetId);
        playerId = this._livePlayer.targetId;
        logger.info('LIVE', '复用已在播放的播放器标签页', { section: this._currentTitle, targetId: playerId });
      } catch (_) {
        this._livePlayer = null;
      }
    }
    if (!playerId) {
      try {
        const opened = await this.adapter.openTarget(info.viewUrl);
        playerId = opened && opened.id;
        if (!playerId) throw new Error('openTarget 未返回 targetId');
        await this.adapter.attachTarget(playerId);
        this._livePlayer = { targetId: playerId, liveId };
      } catch (e) {
        logger.warn('LIVE', '直播播放器打开失败', {
          section: this._currentTitle, error: String((e && e.message) || e).slice(0, 160),
        });
        try { if (playerId) await this.adapter.closeTarget(playerId); } catch (_) { /* ignore */ }
        this._livePlayer = null;
        if (studyTarget) { try { await this.adapter.attachTarget(studyTarget); } catch (_) { /* ignore */ } }
        this.failures += 1;
        return this._ret('LIVE_START_FAIL');
      }
    }

    /* 确保在播（此时已附着在播放器 target 上） */
    const started = await this._liveEnsurePlaying(startTimeoutMs);
    if (!started.ok) {
      logger.warn('LIVE', '直播播放器未能开始播放', {
        section: this._currentTitle, error: started.error || 'not-playing',
      });
      try { await this.adapter.closeTarget(playerId); } catch (_) { /* ignore */ }
      this._livePlayer = null;
      if (studyTarget) { try { await this.adapter.attachTarget(studyTarget); } catch (_) { /* ignore */ } }
      this.failures += 1;
      return this._ret('LIVE_START_FAIL');
    }
    logger.info('LIVE', '直播播放器正在播放（服务端进度按墙钟累计）', {
      section: this._currentTitle, percent: info.percent, durationSec: info.duration, targetId: playerId,
    });

    /* ── 轮询：进度走 Node 侧 fetch，**每拍只走一圈**（D-102） ──
       原来是 `while (Date.now() < deadline) { sleep(pollMs); … }` —— 一整段都在同一个
       tick 里，最长 150 分钟。那期间主循环完全停摆：停止按钮没反应、maxRuntimeMs 不检查、
       无进展计数不更新。现在改成「一拍一个 poll 周期」，状态落在 this._liveWait 上，
       由主循环反复进来，每次只推进一格。 */
    const wait = (this._liveWait && this._liveWait.liveId === liveId) ? this._liveWait : {
      liveId, startedAt: Date.now(), reviveAttempts: 0, last: info, playerId,
    };
    this._liveWait = wait;
    if (Date.now() - wait.startedAt > maxMs) {
      /* 超时：**故意不关播放器**，让它继续累计，下一轮 tick 复用同一个标签页。
         ★ 但 `_liveWait` **不清**：清了就等于把 150 分钟的时钟归零，
         下一拍又能等满 150 分钟 —— 会变成永远等下去。
         保留它，之后每一拍都立刻超时并 failures+1，
         主循环的连续失败闸门很快就会收口（而不是干等一整天）。 */
      if (studyTarget) { try { await this.adapter.attachTarget(studyTarget); } catch (_) { /* ignore */ } }
      this.failures += 1;
      logger.warn('LIVE', '等待超时，直播未达完成线（播放器保留，稍后继续）', {
        section: this._currentTitle, percent: wait.last ? wait.last.percent : 0, donePercent,
        waitedMin: +((Date.now() - wait.startedAt) / 60000).toFixed(1), maxMin: +(maxMs / 60000).toFixed(1),
        note: '时钟不归零：继续超时会持续记失败，由主循环收口',
      });
      return this._ret('LIVE_TIMEOUT');
    }

    await sleep(pollMs);
    const now = await this._liveInfo(knowledgeId, liveId, ctx);
    if (now && now.ok) {
      wait.last = now;
      logger.info('LIVE', '直播观看进度（服务端口径）', {
        section: this._currentTitle,
        percent: now.percent,
        watchedMin: +(now.timeLong / 60000).toFixed(1),
        durationMin: +(now.duration / 60).toFixed(1),
        donePercent,
        waitedMin: +((Date.now() - wait.startedAt) / 60000).toFixed(1),
      });
    } else {
      logger.warn('LIVE', '本轮读进度失败', { error: (now && now.error) || 'unknown' });
    }
    const last = wait.last || info;

    if (last.percent >= donePercent) {
      /* 达标才关播放器，并清掉复用记录 */
      try { await this.adapter.closeTarget(playerId); } catch (_) { /* ignore */ }
      this._livePlayer = null;
      this._liveWait = null;
      if (studyTarget) { try { await this.adapter.attachTarget(studyTarget); } catch (_) { /* ignore */ } }
      logger.info('LIVE', '直播回放完成', {
        section: this._currentTitle, percent: last.percent, watchedMin: +(last.timeLong / 60000).toFixed(1),
      });
      this._videoSeenThisSection = true;
      this.failures = 0;
      /* ★ D-101：判据是平台接口的 percent（服务端计时）。 */
      
      return this.advanceSection(st, {
        by: 'live-platform-percent',
        note: '直播回放轮询至平台完成线（服务端 percent=' + last.percent + ' ≥ ' + donePercent + '）',
      });
    }

    /* 保活：我们从头到尾都附着在播放器上，直接确认它还在 playing（不切 target） */
    let alive = { ok: false };
    try {
      alive = await this._liveEnsurePlaying(8000);
    } catch (e) {
      alive = { ok: false, error: String((e && e.message) || e).slice(0, 120) };
      try { await this.adapter.attachTarget(playerId); } catch (_) { /* ignore */ }
    }
    if (!alive.ok) {
      wait.reviveAttempts += 1;
      logger.warn('LIVE', '播放器掉线，尝试重新播放', { attempt: wait.reviveAttempts, error: alive.error });
      if (wait.reviveAttempts > 8) {
        logger.warn('LIVE', '播放器反复掉线，放弃本条直播', { attempts: wait.reviveAttempts });
        this._liveWait = null;
        if (studyTarget) { try { await this.adapter.attachTarget(studyTarget); } catch (_) { /* ignore */ } }
        this.failures += 1;
        return this._ret('LIVE_PLAYER_LOST');
      }
    }

    /* 一拍结束：把控制权交回主循环（停止/兜底/无进展检测都在那里）。
       这不是「进展」—— 我们只是等了一个 poll 周期，所以 progress=false + waiting。 */
    return this._ret('LIVE_WAITING', {
      percent: last.percent, donePercent,
      waitedMin: +((Date.now() - wait.startedAt) / 60000).toFixed(1),
    });
  }

  /** 驱动指定的那个播放器开始播放（只点它自己的 frame，不碰其它播放器） */
  /**
   * 起播本节指定的那个视频（D-039 重写）。
   *
   * 旧实现三处致命缺陷（Issue #1 复测：108 次空转、第 2 个视频始终没起播）：
   *   1. 点击不带目标 → `videoToggle` 内部 querySelector('video') 永远点第一个；
   *   2. 记「已启动」时用的是**重新探到的 video**（还是第一个），不是候选；
   *   3. 点完 sleep 3s 直接 return {ok:true}，**从不校验 currentTime 是否前进**。
   *
   * 现在：目标带 objectid 下发 → 点击前先写 attempt → 点击后轮询验证是否真的起播。
   * 起播判据（任一成立即算成功）：paused === false，或 currentTime 比点击前前进 > 0.5s。
   */
  async playSectionVideo(st, video) {
    const frameId = video && video.frameId;
    if (!frameId) return { ok: false, reason: 'no-frame' };
    const oid = String((video && video.objectid) || '');
    /* ★ 尝试记录**在点击之前**写入 —— 与「成功」彻底解耦，
       否则失败不记账 → 同一个候选被无限重试（自证失败）。 */
    if (oid) this._attemptedVideoIds.add(oid);

    /* 记点击前的进度基线，用于「有没有真的动起来」的判定 */
    let beforeTime = -1;
    /* ★ D-054：优先在该候选自己的 frame 里读基线（多视频节 st.videos 可能是空的） */
    try {
      const raw = await this.adapter.evalInFrame(frameId, `(() => { const v = document.querySelector('video'); return v ? String(v.currentTime) : ''; })()`);
      const t = Number(raw);
      if (Number.isFinite(t)) beforeTime = t;
    } catch (_) { /* ignore */ }
    if (beforeTime < 0) {
      try {
        const base = Array.isArray(st && st.videos) ? st.videos : [];
        for (const v of base) {
          if (oid && String(v.objectid || '') === oid) { beforeTime = Number(v.currentTime || 0); break; }
        }
        if (beforeTime < 0 && st && st.video && typeof st.video.currentTime === 'number') {
          beforeTime = Number(st.video.currentTime || 0);
        }
      } catch (_) { /* ignore */ }
    }

    try {
      let degraded = false;
      const r = await this.clickFound(frameId, 'videoToggle', oid ? { objectid: oid } : undefined);
      if (!r || !r.ok) {
        /* ★ D-066（B 档）：真鼠标点不动时的**兜底** —— 在该 frame 内直接调用
           media.play()（属性/方法调用，不是合成点击；与 muteIfPossible 同性质）。
           点不动通常是视口外/命中失败/多层 iframe 偏移（D-048~D-063 那一串），
           而 play() 完全不吃坐标。
           注意：仍然「不回退去点别的播放器」——兜底只针对**同一个 objectid**。 */
        const fb = await this._playByObjectId(frameId, oid);
        if (!fb.ok) {
          logger.warn('CLICK', '真鼠标点不动，页内 JS play() 兜底也未成功', {
            objectid: oid.slice(0, 12), clickReason: (r && r.reason) || 'toggle-failed', fbReason: fb.reason,
          });
          this._bumpUnstartable(oid);
          return {
            ok: false,
            reason: ((r && r.reason) || 'toggle-failed') + '+js-fallback-failed(' + (fb.reason || '?') + ')',
            objectid: oid,
          };
        }
        degraded = true;
        logger.warn('CLICK', '真鼠标点不动 → 已用页内 JS play() 兜底（降级，但起播仍要过验证）', {
          objectid: oid.slice(0, 12), clickReason: (r && r.reason) || 'toggle-failed',
          readyState: fb.readyState, rate: fb.rate,
        });
      }
      await this.muteIfPossible(frameId);
      /* D-066：倍速（默认 1 → 不写）。两条路径都应用，放在 mute 之后。 */
      await this._applyPlaybackRate(frameId, oid);
      if (oid) {
        const verified = await this._verifyVideoStarted(oid, beforeTime, 6000, frameId);
        if (!verified.ok) {
          this._bumpUnstartable(oid);
          logger.warn('QUIZ', '点击后视频未起播（已记录失败，换下一个候选）', {
            objectid: oid.slice(0, 12), note: verified.note, attempts: this._unstartableVideoIds.get(oid) || 1,
          });
          return { ok: false, reason: 'not-started', objectid: oid, note: verified.note };
        }
        this._startedVideoIds.add(oid);
        this._unstartableVideoIds.delete(oid);
        return { ok: true, objectid: oid, note: verified.note };
      }
      /* 没有 objectid 的老情形：保持旧语义（无法按身份验证） */
      await sleep(1500);
      this._markVideoStarted(video);
      this._stallTicks = 0;
      this._resumeAttempts = 0;
      return { ok: true };
    } catch (e) {
      this._bumpUnstartable(oid);
      return { ok: false, reason: 'play-error: ' + String((e && e.message) || e).slice(0, 80), objectid: oid };
    }
  }

  /**
   * ★ D-073（复测报告 B8）：采集失败的卡**不许当通过**。
   * 默认停机（宁可停，不可漏刷后静默 +1）；可用 safety.stopOnCardCollectFailed=false 关掉，
   * 关掉时也不 +1（由 _cardsUnionDone 的 fail-closed 保证不判完成）。
   */
  _stopOnCardCollectFailed(col, card, reason) {
    const on = !(this.cfg && this.cfg.safety && this.cfg.safety.stopOnCardCollectFailed === false);
    logger.warn('ADVANCE', '知识卡片采集失败，本节无法判定完成', {
      title: col && col.title, card: card && card.title, reason,
      cardid: card ? String(card.cardid).slice(0, 16) : '',
      stop: on,
    });
    if (on) this.stop('card_collect_failed');
    return null;
  }

  /**
   * ★ D-073：记录「本视频在本节首次出现时的进度」。
   * 用来区分「进节时早已绿」与「本次起播后被推着走」——前者不许白播。
   */
  _noteVideoEntry(v, st) {
    try {
      if (!v) return;
      if (!(this._videoEntryDone instanceof Map)) this._videoEntryDone = new Map();
      const k = this._videoKey(v);
      if (!k || this._videoEntryDone.has(k)) return;
      /* ★ 关键：记录「进节时平台是否已经认为本节视频任务点完成」。
         复测案例：1.3 卡 0 进节进度 85.9%（< 98.5%）但平台已标绿 —— 这就是「早已看完」，
         不该再被 greenEarly 推着播到 98.4%（白播 7 分 19 秒）。 */
      const green = (() => { try { const r = this._videoTaskDone(st); return !!(r && r.ok); } catch (_) { return false; } })();
      this._videoEntryDone.set(k, green);
      /* ★ D-077：同时记下进节时的 currentTime —— 后面用它算「本次实际推进了多少秒」。 */
      if (!(this._videoEntryTime instanceof Map)) this._videoEntryTime = new Map();
      if (!this._videoEntryTime.has(k)) this._videoEntryTime.set(k, Number(v.currentTime) || 0);
      /* ★ D-079（复测指出）：pct 判据也要用**增量**，否则「进节就在 5% 以上」的续播节
         会被判 played，与 adv 的增量判据不对称。 */
      if (!(this._videoEntryPct instanceof Map)) this._videoEntryPct = new Map();
      if (!this._videoEntryPct.has(k)) this._videoEntryPct.set(k, Number(v.progress) || 0);
    } catch (_) { /* ignore */ }
  }

  /**
   * ★ D-077：累计本节「实际播放量」——completed / skipped 的判据。
   * 判据是**实际推进**，不是「点过播放按钮」：
   *   advanceSec  = 本视频 currentTime - 进节时 currentTime
   *   progressPct = 本节见过的最大进度
   * 「点一下推动加载、真播 0.2 秒」不会被算成播过（复测 1.3/1.5 就是这样白占配额）。
   */
  _noteSectionProgress(v) {
    try {
      if (!v || !v.found) return;
      const k = this._videoKey(v);
      const entryTime = (this._videoEntryTime instanceof Map && k) ? Number(this._videoEntryTime.get(k)) || 0 : 0;
      const adv = Math.max(0, (Number(v.currentTime) || 0) - entryTime);
      if (adv > (this._maxAdvanceThisSection || 0)) this._maxAdvanceThisSection = adv;
      /* ★ D-079：进度也取**增量**（进节以来涨了多少个百分点），与 adv 对称。 */
      const entryPct = (this._videoEntryPct instanceof Map && k) ? Number(this._videoEntryPct.get(k)) || 0 : 0;
      const pct = Math.max(0, (Number(v.progress) || 0) - entryPct);
      if (pct > (this._maxProgressThisSection || 0)) this._maxProgressThisSection = pct;
    } catch (_) { /* ignore */ }
  }

  /** 进节时该视频是否已被平台判为完成（= 上次已看完，本次不该再播） */
  _doneAtEntry(v) {
    try {
      const k = this._videoKey(v);
      const m = this._videoEntryDone;
      return !!(m instanceof Map && k && m.get(k) === true);
    } catch (_) { return false; }
  }

  _videoKey(v) {
    const oid = String((v && v.objectid) || '');
    if (oid) return oid;
    return String((v && v.src) || '').slice(0, 200);
  }

  /* ★ D-104：这里原来有一个 `_greenAtEntry(v)` —— 进节时判「该视频是否早已标绿」。
     全仓库**没有任何调用点**（连注释里都没提）：它是 D-077 把口径从「点过播放」
     改成「真播了多久」之后留下的孤儿。留着比删掉危险 ——
     下一个人会以为「平台早绿」这条判据还在生效，于是按它的语义去改别处。
     真正在生效的早绿判据见 _platformDoneForSection / _cardTargetsDone。
     （按主人规定：只删代码里的死函数，不动任何文件。） */

  /** 刚切过卡片的豁免窗口（默认 8s，可配 safety.cardSwitchSettleMs） */
  _recentlySwitchedCard() {
    const w = Number(this.cfg && this.cfg.safety && this.cfg.safety.cardSwitchSettleMs);
    const win = w > 0 ? w : 8000;
    const at = Number(this._cardSwitchAt || 0);
    return at > 0 && (Date.now() - at) < win;
  }

  /**
   * ★ D-073（B3）：当前挂载那张卡的**目标视频是否都已判定完成**。
   * 依据：本卡 pending 为空；或平台已把本节任务点标绿（≈86% 早绿）。
   * 不比 98.5/100，也不看播放器是否还在播。
   */
  _currentCardTargetsSettled(st) {
    try {
      /* 当前没有播放器元素 → 没有「正在播的视频」可打断，直接放行。
         （切卡本身会把旧卡的 DOM 换掉，不必等一个不存在的播放器） */
      if (!st || !st.video || !st.video.found) return true;
      const pv = this._sectionPendingVideos(st);
      if (!pv || !pv.ok) return true;                 /* 数据不可信 → 不阻塞 */
      if (!Array.isArray(pv.pending) || pv.pending.length === 0) return true;
      const green = this._videoTaskDone(st);
      return !!(green && green.ok);                   /* 平台标绿即放行（早绿也算完成） */
    } catch (_) { return true; }
  }

  /** ★ D-073（B4）：当前卡是否根本没有目标视频（如「教学课件」卡） */
  _currentCardHasNoTargetVideo(st) {
    try {
      const pv = this._sectionPendingVideos(st);
      if (pv && pv.ok) return (Number(pv.total) || 0) === 0;
      return false;
    } catch (_) { return false; }
  }

  /**
   * ★ D-083：当前卡片 DOM 摘要的**日志版**（不是复现包版）。
   *
   * 只给诊断必需的三样：任务点容器数、本卡任务点类型分布、结构骨架。
   * 完整脱敏投影仍在 repro.js 的 sanitizeCardDom；这里只取够看的那几项，
   * 避免把 150 个节点全塞进一行日志。
   * @returns {{attaches:number,kinds:object,tags:string,iframes:number}|null}
   */
  _cardDomSummary() {
    try {
      const cd = this._lastCardDom;
      const inv = (this._lastInventory && this._lastInventory.tasks) || [];
      const kinds = {};
      for (const t of inv) {
        const k = String((t && t.kind) || 'unknown');
        kinds[k] = (kinds[k] || 0) + 1;
      }
      if (!cd || !Array.isArray(cd.nodes)) {
        return { attaches: Number(cd && cd.attach) || 0, kinds, tags: '', iframes: 0 };
      }
      const seen = [];
      let iframes = 0;
      for (const n of cd.nodes) {
        const tag = String((n && n.tag) || '');
        if (!tag) continue;
        if (tag === 'iframe') iframes += 1;
        if (seen.indexOf(tag) < 0 && seen.length < 12) seen.push(tag);
      }
      return {
        attaches: Number(cd.attach) || 0,
        kinds,
        tags: seen.join(','),
        iframes,
        nodes: cd.nodes.length,
      };
    } catch (_) { return null; }
  }

  /**
   * ★ D-083：document/课件卡命中 noTarget 时**无条件**落一张诊断快照（每节最多一次）。
   *
   * 为什么单独一个方法而不复用 captureProblemSnapshot：
   *   那个函数带截图（~1s）且会按 reason 决定是否 pause；document 卡本来没有视频在播，
   *   我们只要结构 + 任务点，不要截图，也不想在切卡流程里多停一拍。
   * 落盘内容刻意与 captureProblemSnapshot 的 `cardDom` 字段同名同形，
   * 这样 `--export-repro` 不需要任何改动就能把它带进复现包。
   * @returns {Promise<string>} 快照路径；失败返回空串
   */
  /**
   * ★ D-084（复测 §3 / §9-1）：卡片结构快照 —— **采集点从 `noTarget` 分支挪到「卡片一挂载就采」**。
   *
   * 原设计（D-083）挂在 `noTarget` 放行分支上，复测用真机证明它**结构性不可达**：
   *
   *   13:57:39 本节有多个知识卡片，开始逐卡采集 {"cards":2}
   *            播卡 1 的视频 475.2 秒
   *   14:13:51 已切换到知识卡片 {"title":"2","cardid":"1266882041"}
   *   14:13:58 本节在目录里已标记完成，直接切下一节（跳过逐卡采集与并集判定）
   *            ↑ D-081 早退抢先，`_ensureCardsScanned` 再没跑过
   *
   * 也就是说：**平台把整节标成完成的那一刻，`noTarget` 永远不会出现**，
   * 而「整节已完成」恰恰是课件卡最常见的结局。D-081 与 D-083 在这个场景下互相抵消。
   *
   * 现在改成「谁先看见卡片谁采」：
   *   · `_recordCurrentCard()` —— 每张挂载的卡都过这里（**在它的早期 return 之前**，
   *     否则「0 个目标类任务点」正是它 return 的理由，等于对文档卡永久失明）；
   *   · 「本节已标记完成」早退 —— 走之前把当下这张卡留下；
   *   · `noTarget` 分支 —— 保留（去重后是空操作）。
   *
   * 去重按 **cardid**（不是按节）：一节多卡时每张卡都该留一份，这正是 document 判据需要的样本。
   *
   * 同步写（不做 await）：`_recordCurrentCard` 是同步方法，且一次 fs write 只是毫秒级。
   *
   * @param {object} st   当前状态（可为 null）
   * @param {object} col  `_cardCollect`（多卡采集表，可空）
   * @param {string} why  触发点：card_mounted / done_section_early_exit / no_target
   * @returns {string} 落盘路径；跳过或失败返回空串
   */
  _captureCardSnapshot(st, col, why) {
    try {
      const cf = this._cardsFrameInfo ? this._cardsFrameInfo(st || this._lastState) : null;
      const curNum = cf && cf.num != null ? cf.num : null;
      const cards = (col && col.cards) || [];
      const curCard = curNum != null ? cards.find((c) => Number(c.num) === Number(curNum)) : null;
      const cardid = String((curCard && curCard.cardid) || (curNum != null ? 'num' + curNum : 'unknown'));
      if (!(this._cardSnapKeys instanceof Set)) this._cardSnapKeys = new Set();
      if (this._cardSnapKeys.has(cardid)) return '';
      this._cardSnapKeys.add(cardid);

      const base = process.env.CX_STATE_DIR || path.join(__dirname, '..', '..', '.state');
      const dir = path.join(base, 'diagnostics');
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const inv = (this._lastInventory && this._lastInventory.tasks) || [];
      const kinds = {};
      for (const t of inv) {
        const k = String((t && t.kind) || 'unknown');
        kinds[k] = (kinds[k] || 0) + 1;
      }
      const payload = {
        at: new Date().toISOString(),
        reason: 'card_structure',
        why: String(why || ''),
        section: this._currentTitle,
        chapterId: String(this._currentChapterIdValue || ''),
        cardTitle: (curCard && curCard.title) || '',
        cardNum: curNum,
        cardsTotal: cards.length || (col && col.total) || 0,
        cardid: cardid.slice(0, 64),
        /* 任务点类型分布 —— 判「这张卡到底有没有计分任务点」的第一手证据 */
        taskKinds: kinds,
        tasks: inv,
        cardDom: this._lastCardDom || null,
        counters: this.counters,
        note: 'D-084：卡片一挂载就采（不再等 noTarget），供下一版定 document 完成判据',
      };
      /* ★ D-084 修（破坏测试 D5 抓到的真 bug）：文件名必须**全局唯一**。
         原实现只有 `时间戳 + why`，而时间戳是 toISOString() 毫秒级 ——
         同一毫秒内“清单就绪前的 num2”和“就绪后的真 cardid”会撞名，
         后一张把前一张**静默覆盖**（破坏测试在套件里同毫秒命中，单独跑因跨毫秒而漏掉）。
         丢样本是这套诊断最不能接受的错：看上去有文件，其实少了一张卡。
         修法：文件名带 cardid 的安全摘要（只留 [A-Za-z0-9_-]），再退让到序号，
         保证“两次写入 = 两个文件”。 */
      const safeId = String(cardid).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16) || 'x';
      const baseName = stamp + '-card_structure-' + String(why || 'x') + '-' + safeId;
      let jsonPath = path.join(dir, baseName + '.json');
      for (let n = 2; fs.existsSync(jsonPath) && n <= 50; n += 1) {
        jsonPath = path.join(dir, baseName + '-' + n + '.json');
      }
      /* ★ D-106：同样脱敏后再落盘（这里含 frameUrl 与任务点清单，是泄露面最大的一份）。 */
      fs.writeFileSync(jsonPath, JSON.stringify(redactDeep(payload), null, 2), 'utf8');
      logger.info('DIAG', '已保存卡片结构快照（D-084）', {
        json: jsonPath, why, cardid: cardid.slice(0, 16),
        nodes: (this._lastCardDom && this._lastCardDom.nodes && this._lastCardDom.nodes.length) || 0,
        kinds,
      });
      return jsonPath;
    } catch (e) {
      logger.warn('DIAG', '卡片结构快照保存失败（不影响主流程）', { error: String((e && e.message) || e) });
      return '';
    }
  }

  /**
   * ★ D-074（复测 U4）：把「并集」从**闸门**升级为**判据**的出口。
   *
   * 死循环根因是循环依赖：
   *   _cardsUnionDone 是唯一知道「本节全绿」的判据，但它只在 doneNow.ok === true 时被调用；
   *   doneNow ← isVideoTaskDone，要求「当前卡有目标类任务点且全绿」；
   *   末卡（如「教学课件」）0 个任务点 → done:false → 并集永远轮不到 → 本节结不了论。
   *
   * 注意：isVideoTaskDone 对空清单返回 false 是**正确**的，不许改
   * （否则「卡片 frame 还没渲染出任务点」的一瞬会被判完成 = 漏刷）。
   * 所以这里另开一个「不看 doneNow、直接问并集」的出口。
   *
   * @returns advanceSection 的结果（已切节/停机）或 null（还没全绿 / 无法判定）
   * TODO(D-074-B)：方案 B 第一刀落地后，此判据并入单一决策点，本方法整段删除。
   */
  async _trySettleByUnion(st, where) {
    let unionDone = null;
    try { unionDone = this._cardsUnionDone(st); } catch (_) { unionDone = null; }
    if (unionDone !== true) return null;
    /* ★★ D-120（Issue #2 第 2 条）：**并集出口也必须尊重 greenEarly**。
       2026-12-04 复测日志：视频 412.1 秒、平台 88% 就标绿（D-069 早就记过超星
       在 86% 左右标绿），greenEarly 本该判「继续播到判定线」，但本方法在它之前
       就按「并集全绿」结算切节 → 后 12% 从未播放（D-069 修过一次，被这个出口绕过）。
       判据只留一份：调 `_videoGreenEarly`，与 tick 里那条完全同源。 */
    if (this._videoGreenEarly(st)) {
      this._logThrottled('d120_union_green_early', 15000, () => {
        logger.info('ADVANCE', 'D-120：并集已全绿，但视频还没播到判定线 —— 不结算，继续播', {
          title: this._currentTitle, where,
          progress: (st && st.video && st.video.progress) || 0,
          doneAt: (this.cfg && this.cfg.video && this.cfg.video.progressDoneRatio) || 98.5,
          note: 'Issue #2：并集出口原来排在 greenEarly 之前，把这道守卫绕过去了',
        });
      });
      return null;
    }
    return this._resolveSectionHandoff(st, where, {
      by: 'page-video-task-finished',
      note: '全部已采集卡片的目标点均全绿',
    });
  }

  /**
   * Shared section handoff for media, card-union, document, and no-media exits.
   * `candidate` is the caller's proposed settlement. Without it, this entry point
   * resolves the current task inventory and performs one safe non-media action.
   */
  async _resolveSectionHandoff(st, source, candidate = null, sec = this._sectionTaskDone(st)) {
    // Keep the generic reader fallback for documents without a usable objectid.
    const genericDocument = !candidate && sec.ok && !sec.done
      && sec.pendingKinds.every((kind) => DOC_KINDS.includes(kind))
      && !sec.pendingObjectIds.length;
    if (!genericDocument) {
      const docStep = await this._ensureDocTasksDone(st, sec);
      if (docStep) return docStep;
    }

    if (source === 'played-here') {
      this._noteQuizDecision(st);
      const quizDone = await this.maybeHandleChapterQuiz(st);
      if (quizDone === 'handled') return this._ret('CHAPTER_QUIZ_HANDLED');
      if (quizDone === 'pending') return this._ret('CHAPTER_QUIZ_PENDING');
      let unionDone = null;
      try { unionDone = this._cardsUnionDone(st); } catch (_) { unionDone = null; }
      if (unionDone === false) return this._ret('WAIT_VIDEO_CONFIRM');
    }

    if (candidate && this._quizOnlyRemainder(st).only) {
      const quizAnswering = this._quizAnswering();
      const quizComplete = this._quizResult?.status === 'quiz-all-answered';
      const quizMounted = !!(st.quiz?.present && st.quiz.blocks?.length);
      const quizReachable = quizAnswering && !quizComplete && this._quizReachable(st);
      const waitingForQuiz = quizAnswering && !quizComplete && !quizMounted && !quizReachable;
      if (waitingForQuiz && !this._quizStuckAt) this._quizStuckAt = Date.now();
      if (!waitingForQuiz) this._quizStuckAt = 0;
      const waitedMs = waitingForQuiz ? Date.now() - this._quizStuckAt : 0;
      const configuredGrace = Number(this.cfg.safety?.quizReachableGraceMs);
      const graceMs = configuredGrace > 0 ? configuredGrace : 45000;
      const decision = decideSectionHandoff({ quizAnswering, quizComplete, quizMounted, quizReachable, waitedMs, graceMs });
      this._logThrottled('section_handoff_' + source + '_' + decision.rule, 15000, () => {
        logger.info('SECTION_DECISION', decision.rule, {
          source, action: decision.action, quizAnswering, quizMounted, quizReachable,
          quizResult: this._quizResult?.status || null, waitedMs, graceMs,
          platformUnfinish: this._currentTocItem(st)?.unfinish ?? null,
        });
      });
      if (decision.action === 'handle-quiz') {
        const quizStep = await this.handleQuiz(st);
        if (quizStep) return quizStep;
      }
      if (decision.action === 'open-quiz') {
        const quizStep = await this._chapterQuizStep(st);
        if (quizStep) return quizStep;
      }
      if (decision.action === 'wait-quiz') return this._ret('WAIT_QUIZ_MOUNT');
      if (decision.action === 'defer-quiz') {
        this._quizResult = { status: decision.rule, answered: 0, total: st.quiz?.totalBlocks ?? st.quiz?.blocks?.length ?? 0 };
        this.failures = 0;
        return this.advanceSection(st, { by: decision.rule, conflicts: candidate?.conflicts, note: '测验入口在等待期限内未出现，留给人工' });
      }
    }

    if (candidate) {
      this.failures = 0;
      this._resetSectionWait();
      return this.advanceSection(st, candidate);
    }

    if (sec.ok && sec.done === true) {
      if (this._cardsUnionDone(st) === false) return this._ret('CARD_SWITCH_SETTLE');
      logger.info('ADVANCE', '本节所有任务点均已完成（D-088：逐任务点判）', {
        title: this._currentTitle, total: sec.total, finishedCount: sec.finishedCount,
        kinds: sec.kinds || [],
      });
      this.failures = 0;
      this._resetSectionWait();
      return this.advanceSection(st, { by: this._sectionOutcomeSource(sec), note: 'D-088：每个任务点各自完成', kinds: sec.kinds || [] });
    }

    if (sec.ok && sec.done === false && Array.isArray(sec.pendingKinds) && sec.pendingKinds.length) {
      const nonMedia = await this._tryFinishNonMediaTasks(st, sec);
      if (nonMedia.acted) return this._ret('NON_MEDIA_PROGRESS');
      if (nonMedia.waiting) {
        this._logThrottled('non_media_waiting', 15000, () => {
          logger.info('ADVANCE', '非视频任务点：本轮在节流窗口内等平台记账（本拍不判停机）', {
            title: this._currentTitle, pendingKinds: sec.pendingKinds,
            attempt: nonMedia.tries, maxAttempts: nonMedia.max,
            note: '等待 ≠ 没事；等满 maxAttempts 仍不绿才停机',
          });
        });
        return this._ret('NON_MEDIA_WAITING');
      }
      if (this._noteSectionWait()) {
        logger.error('ADVANCE', '本节卡在非视频任务点，停机（section_stuck_non_media）', {
          title: this._currentTitle, pendingKinds: sec.pendingKinds,
          pendingObjectIds: sec.pendingObjectIds, finishedCount: sec.finishedCount,
          total: sec.total,
          note: '这些任务点不是视频（' + sec.pendingKinds.join('/') + '），当前没有可靠办法自动完成；以前的版本会把整节当完成跳过，所以现在宁可停机',
        });
        this.stop('section_stuck_non_media');
        return this._ret('SECTION_STUCK_NON_MEDIA');
      }
    }

    return null;
  }

  /** ★ D-074：本节「结不了论」的计时起点复位（切节时调用） */
  _resetSectionWait() {
    this._sectionStuckSince = 0;
  }

  /**
   * ★ D-074：记一次「本节还在等」；超过 sectionStuckTimeoutMs 就返回 true（该停机了）。
   * 计数器只看**本节**，换节由 _resetSectionWait 清零。
   */
  _noteSectionWait() {
    if (!this._sectionStuckSince) this._sectionStuckSince = Date.now();
    const limit = Number(this.cfg && this.cfg.safety && this.cfg.safety.sectionStuckTimeoutMs);
    const cap = limit > 0 ? limit : 180000;
    return (Date.now() - this._sectionStuckSince) > cap;
  }

  /**
   * ★ D-078（复测最关键的一条）：**主动快照**。
   *
   * 复测者指出：captureProblemSnapshot 只在「检测到问题」时触发，而**空转恰恰是
   * 「没被检测到」的问题** —— 越需要排障的节，越不会留下诊断快照，于是 --export-repro
   * 导出的包是空的（snapshotsUsed: 0）。
   *
   * 这里在「本节结不了论」的路径上主动拍一次：连续 N 拍仍在等（且本节还没拍过）
   * → captureProblemSnapshot('section_stuck_proactive')。每节最多一次，不刷盘。
   */
  _maybeProactiveSnapshot(st) {
    try {
      if (this._proactiveSnapDone) return;
      this._proactiveSnapTicks = (this._proactiveSnapTicks || 0) + 1;
      const need = Number(this.cfg && this.cfg.safety && this.cfg.safety.proactiveSnapshotTicks);
      if (this._proactiveSnapTicks < (need > 0 ? need : 3)) return;
      this._proactiveSnapDone = true;
      logger.warn('DIAG', '本节连续多拍结不了论，主动保存诊断快照（供 --export-repro 使用）', {
        title: this._currentTitle,
        ticks: this._proactiveSnapTicks,
        maxAdvanceSec: Math.round((Number(this._maxAdvanceThisSection) || 0) * 10) / 10,
        cards: this._cardScan ? this._cardScan.size : 0,
      });
      if (this.captureProblemSnapshot) {
        Promise.resolve(this.captureProblemSnapshot(st || this._lastState || {}, 'section_stuck_proactive'))
          .catch(() => { /* 快照失败不影响主流程 */ });
      }
    } catch (_) { /* ignore */ }
  }

  /**
   * ★ D-074：同一 key 的日志限流（默认 10 秒最多 1 条）。
   * 复测 1.5 一次刷 1240 条同样的行，真出事时有用信息会被淹掉。
   */
  _logThrottled(key, ttlMs, fn) {
    try {
      if (!(this._throttleAt instanceof Map)) this._throttleAt = new Map();
      const now = Date.now();
      const ttl = ttlMs > 0 ? ttlMs : 10000;
      const at = Number(this._throttleAt.get(key) || 0);
      if (now - at < ttl) return false;
      this._throttleAt.set(key, now);
      fn();
      return true;
    } catch (_) { return false; }
  }

  /**
   * ★ D-073（复测报告 A4）：本节计数的**唯一出口**。
   *
   * 原实现把 sectionsCompleted += 1 只写在「视频播完」分支尾部，而「提前完成」分支
   * 排在它前面 —— 视频一到判定线 greenEarly 立刻变 false，控制流被提前分支接走记
   * sectionsSkipped，于是 sectionsCompleted 恒为 0，maxSections 的
   * completed >= maxSections 永不成立（复测 33 分钟走了 4 节，一次都没触发）。
   *
   * 判据：**本次是否真的推动过目标点**（_startedVideoSrcs 非空 = 本节起播过视频）。
   */
  /**
   * ★★ D-111：**唯一的 tick 返回构造点**。
   * 一个 outcome 算不算「有进展 / 在等」，只由 OUTCOME_EFFECT 决定，不在调用点手写。
   * 未登记的 outcome 直接抛错 —— 堵死"新加一条路、顺手写个布尔"的老路。
   * @param {string} outcome 结果名（必须在 OUTCOME_EFFECT 里登记）
   * @param {object} [extra] 额外字段（进节数、文档进度等），覆盖表里的默认
   */
  _ret(outcome, extra) {
    const eff = OUTCOME_EFFECT[outcome];
    if (!eff) {
      throw new Error('未登记的 outcome: ' + outcome
        + '（请在 machine.js 的 OUTCOME_EFFECT 里声明它的 progress / waiting）');
    }
    const out = { progress: eff.progress, outcome };
    if (eff.waiting) out.waiting = true;
    if (extra) Object.assign(out, extra);
    return out;
  }

  _countSectionOutcome(opts) {
    /* ★ D-077（复测真机）：判据从「点过播放」改成「本节实际播了多久 / 推进了多少」。
       复测证据：1.3 只播 1.9 秒 / 3424.4 秒、1.5 只播 0.2 秒 / 5211.6 秒，却都记了
       completed+1 —— 因为 WAIT_LOAD 里点了 videoToggle 推动加载，progress 过 0.5%
       就触发 _markVideoStarted，而「播过」标志原本放在那个函数里。
       后果：maxSections=3 的配额被这两节占掉，一轮只兑现 1 节真视频。 */
    const o = opts || {};
    const minSec = Number(this.cfg && this.cfg.safety && this.cfg.safety.completedMinPlayedSec);
    const minPct = Number(this.cfg && this.cfg.safety && this.cfg.safety.completedMinProgressPct);
    const sec = Number(this._maxAdvanceThisSection) || 0;
    const pct = Number(this._maxProgressThisSection) || 0;
    const played = sec >= (minSec > 0 ? minSec : 30) || pct >= (minPct > 0 ? minPct : 5);
    /* ★★★ D-125（2026-12-09 主人定义）：**测验全部答完 = 本节完成，与「播了多少秒」无关。**
       主人原话：「绿的条件是每个题都答完了，不是以提交成功小节任务完成为成功」。
       纯测验节的 minSec/minPct 永远不可能满足（一秒钟视频都没有），
       于是旧代码无论答得多完整都记 skipped+1，收尾变成
       「0 完成 / 1 跳过 / ⚠ 本轮结果可疑」——**这才是真正的不诚实**：
       18 道题一道不少全答了，报告却说「没刷成」。
       口径：`quiz-all-answered` 这一条来源视为完成；
       其它来源（含 quiz-saved-no-button 这种只填了答案没存上的）不受影响。 */
    const quizDone = String((opts && opts.by) || '') === 'quiz-all-answered';
    if (played || quizDone) this.counters.sectionsCompleted += 1;
    else this.counters.sectionsSkipped += 1;

    /* ★ D-086（B）：**跳过必须带理由和证据等级**。
       旧实现只加一个 skipped 计数，理由是空的 —— 于是收尾只能报「22 节全跳过、0 错误」，
       用户读成「刷完了」。现在每一节都留一条可核对的记录，收尾按语义分桶。 */
    let rec = null;
    try {
      rec = {
        section: this._currentTitle,
        chapterId: String(this._currentChapterIdValue || ''),
        played: played,
        by: String(o.by || 'unknown'),
        tier: Evidence.tierOf(o.by),
        progress: Math.round(pct * 10) / 10,
        advanceSec: Math.round(sec * 10) / 10,
        ended: !!(this._lastState && this._lastState.video && this._lastState.video.ended),
        ...(this._quizResult ? { quiz: { ...this._quizResult }, platformUnfinish: this._currentTocItem(this._lastState)?.unfinish ?? null } : {}),
        note: String(o.note || ''),
        at: new Date().toISOString(),
      };
      if (!Array.isArray(this.outcomes)) this.outcomes = [];
      this.outcomes.push(rec);
      /* 矛盾要留痕：判据说完成、但我们自己没播 → 记一条 conflict */
      if (o.conflicts && Array.isArray(o.conflicts) && o.conflicts.length) {
        rec.conflicts = o.conflicts.slice(0, 6);
      }
    } catch (_) { rec = null; }

    /* ★ D-074（复测 A3）：逐节可核对 —— 否则「1/2 到底哪节记成 completed」查不出来。
       ★ D-125：判据不再只有「播过」，测验全答完也算完成，日志必须说清是哪一条。 */
    logger.info('ADVANCE', (played || quizDone)
      ? (played ? '本节结算：本次真播过 → completed+1' : '本节结算：测验全部答完 → completed+1')
      : '本节结算：本次没播过 → skipped+1', {
      section: this._currentTitle,
      played,
      quizDone,
      /* ★ D-077：把判据打出来，否则「凭什么算 completed」还是查不出来 */
      maxAdvanceSec: Math.round(sec * 10) / 10,
      maxProgressPct: Math.round(pct * 10) / 10,
      needSec: minSec > 0 ? minSec : 30,
      needPct: minPct > 0 ? minPct : 5,
      /* ★ D-086：跳过的**依据**与等级。没有这一栏，跳过就等于没发生。 */
      by: rec ? rec.by : 'unknown',
      tier: rec ? rec.tier : -1,
      bucket: rec ? Evidence.classifyOutcome(rec) : 'unknown',
      completed: this.counters.sectionsCompleted,
      skipped: this.counters.sectionsSkipped,
      maxSections: this.cfg && this.cfg.maxSections,
    });
    return played;
  }

  /** ★ D-086（B）：语义化汇总 —— 完成 / 平台确认 / 不支持 / 未验证 + 可疑标记。 */
  summary() {
    try {
      const s = Evidence.summarize(this.outcomes || []);
      return s;
    } catch (_) {
      return { total: 0, played: 0, platformConfirmed: 0, skippedUnsupported: 0, unverified: 0, byReason: {}, unverifiedSections: [], suspect: false };
    }
  }

  _bumpUnstartable(oid) {
    if (!oid) return;
    const n = (this._unstartableVideoIds.get(oid) || 0) + 1;
    this._unstartableVideoIds.set(oid, n);
  }

  /**
   * ★ D-099：媒体**硬错**按 objectid 记账（「点了播放但没动」的可定位证据）。
   *
   * 判据只看浏览器自己说的（不猜）：
   *   error        非空 → 解码/取流失败（404/403 都是 MEDIA_ERR_SRC_NOT_SUPPORTED=4）
   *   networkState 3   → NETWORK_NO_SOURCE（没有可用源）
   *   readyState   0   → HAVE_NOTHING（元数据都没拿到）
   * 三条同时成立才算硬错；只满足 readyState 0 时可能是「刚点开还没加载」，不算。
   *
   * @returns {{error:number, networkState:number, attempts:number, hard:boolean}}
   */
  _noteMediaError(video) {
    const oid = String((video && video.objectid) || '');
    const errCode = Number(video && video.error && video.error.code ? video.error.code : 0) || 0;
    const ns = Number((video && video.networkState) || 0) || 0;
    const rs = Number((video && video.readyState) || 0) || 0;
    /* error 字段在探针里是字符串（"4:MEDIA_ELEMENT_ERROR: Format error"），统一取首个数字 */
    let errNum = errCode;
    if (!errNum && video && typeof video.error === 'string') {
      const m = String(video.error).match(/^(\d+)/);
      if (m) errNum = Number(m[1]);
    }
    const hard = (errNum > 0) || (ns === 3) || (rs === 0 && ns === 3);
    if (hard && oid) this._bumpUnstartable(oid);
    return { error: errNum, networkState: ns, readyState: rs, attempts: oid ? (this._unstartableVideoIds.get(oid) || 0) : 0, hard };
  }

  /**
   * 点完之后验证「真的起播了」—— 这是旧实现最缺的一环（失败不可见）。
   * 轮询最多 maxMs；命中 paused===false 或 currentTime 前进 > 0.5s 即成功。
   */
  async _verifyVideoStarted(oid, beforeTime, maxMs, frameId) {
    const deadline = Date.now() + (Number(maxMs) > 0 ? Number(maxMs) : 4000);
    let last = null;
    while (Date.now() < deadline) {
      await sleep(700);
      /* ★ D-054：多视频节的 video 在子 iframe 里，st2.videos 可能是空的。
         所以有 frameId 时**先在该 frame 内读**；读不到再回退全局汇总（两条路都试）。 */
      let frameHit = null;
      if (frameId) {
        try {
          const raw = await this.adapter.evalInFrame(frameId, `(() => {
            const v = document.querySelector('video');
            if (!v) return '';
            const s = String(v.currentSrc || v.src || '');
            const m = /[0-9a-fA-F]{32}/.exec(s);
            return JSON.stringify({ t: v.currentTime, dur: v.duration, paused: v.paused, rs: v.readyState, oid: m ? m[0] : '' });
          })()`);
          try { frameHit = JSON.parse(raw); } catch (_) { frameHit = null; }
        } catch (_) { frameHit = null; }
      }
      if (frameHit) {
        last = frameHit;
        /* ★ 2026-11-21（堵「静默播错」盲区）：起播验证必须核对身份。
           旧逻辑只要「这个 frame 里有东西在动」就判成功 —— 点了相邻/错的 iframe
           也会「通过」。现在要求 frameHit 的 objectid 与目标一致（空 src 的视频除外）。 */
        const hitOid = String(frameHit.oid || '').toLowerCase();
        const wantOid = String(oid || '').toLowerCase();
        const oidOk = !hitOid || !wantOid || hitOid === wantOid;
        if (!oidOk) {
          last = { paused: frameHit.paused, currentTime: frameHit.t, wrongOid: hitOid.slice(0, 12) };
        } else {
          const cur = Number(frameHit.t || 0);
          if (frameHit.paused === false && (cur > 0 || (beforeTime >= 0 && cur - beforeTime > 0.5))) {
            return { ok: true, note: 'playing(frame)' };
          }
          if (beforeTime >= 0 && cur - beforeTime > 0.5) return { ok: true, note: 'time-advanced(frame)' };
        }
      }
      let st2 = null;
      try { st2 = await this.gatherState(); } catch (_) { st2 = null; }
      if (!st2) continue;
      const vids = Array.isArray(st2.videos) ? st2.videos : [];
      let hit = null;
      for (const v of vids) {
        if (String(v.objectid || '') === oid) { hit = v; break; }
      }
      if (!hit) continue;
      last = hit;
      const cur = Number(hit.currentTime || 0);
      if (hit.paused === false) {
        if (cur > 0 || (beforeTime >= 0 && cur - beforeTime > 0.5)) {
          return { ok: true, note: 'playing' };
        }
        /* 已 paused=false 但 currentTime 还 0（HLS 起步慢）→ 继续等 */
      }
      if (beforeTime >= 0 && cur - beforeTime > 0.5) return { ok: true, note: 'time-advanced' };
    }
    if (!last) return { ok: false, note: 'video-not-found' };
    if (last.wrongOid) return { ok: false, note: 'wrong-video oid=' + last.wrongOid };
    return { ok: false, note: 'stuck paused=' + last.paused + ' t=' + Number(last.currentTime || last.t || 0) };
  }

  /**
   * 当前节的任务点列表（按 knowledgeid 与当前节对齐，避免拿到上一节的残留）。
   * 扩展点 E1 的输入之一。
   */
  _currentTasks(st) {
    const cur = this._currentTocItem(st);
    const wantId = cur && cur.chapterId ? String(cur.chapterId) : '';
    const inv = this._lastInventory;
    const all = (inv && Array.isArray(inv.tasks)) ? inv.tasks : [];
    if (!wantId) return all;
    const re = /[?&]knowledgeid=([0-9]+)/i;
    const matched = all.filter((t) => {
      const m = re.exec(String(t.frameUrl || ''));
      return !!(m && m[1] === wantId);
    });
    if (matched.length) return matched;

    /* ★★ D-096：匹配不到时**不许** fail-open 把全部任务点交回去。
       原来 `return matched.length ? matched : all` —— 只要清单里有一个任务点来自别的节
       （切节瞬间、旧 frame 还没换掉、探针读到残留），就会把**上一节的**任务点当成本节的，
       于是「本节已完成」判定用的是别的节的证据。
       同一个仓库里 judge.scopeTasksToSection() 是 fail-closed（判 stale、拒绝下结论），
       两边口径不一致，等于给同一条数据两套答案。

       但也不能一律返回空：早期探针/手工构造的清单里 frameUrl 可能整体没有 knowledgeid，
       那不是「属于别的节」，而是「没法判断归属」。所以先分类： */
    const withId = all.filter((t) => re.test(String(t.frameUrl || '')));
    if (withId.length) {
      /* 有 id、但一个都不是本节 → 这份清单是别的节的，本拍不拿它做判断 */
      this._logThrottled('tasks_scope_stale', 15000, () => {
        logger.warn('STATE', '任务点清单不属于本节，本拍不据此下结论（fail-closed，D-096）', {
          wantChapterId: wantId,
          seenChapterIds: Array.from(new Set(withId.map((t) => (re.exec(String(t.frameUrl || '')) || [])[1]))).slice(0, 5),
          tasks: all.length,
        });
      });
      return [];
    }
    /* 整体没有 knowledgeid → 无法判断归属，沿用旧行为（全给），但记一笔 */
    this._logThrottled('tasks_scope_noid', 30000, () => {
      logger.warn('STATE', '任务点清单里没有任何 knowledgeid，无法判断归属（沿用旧行为）', { tasks: all.length });
    });
    return all;
  }

  /** 当前节第一个任务点的类型（没有任务点时为 unknown） */
  _currentTaskKind(st) {
    const tasks = this._currentTasks(st);
    if (!tasks.length) return TASK_KIND.UNKNOWN;
    return kindOf(tasks[0]);
  }

  /** 当前节第一个任务点对象（扩展点 E1 的输入） */
  _currentTask(st) {
    const tasks = this._currentTasks(st);
    return tasks.length ? tasks[0] : null;
  }

  /** 取目录里「当前节」那条 item（与 _currentSectionDone 同一套定位规则） */
  _currentTocItem(st) {
    const toc = st && st.toc;
    const items = (toc && toc.items) || [];
    if (!items.length) return null;
    let idx = -1;
    if (this._lastCurIdx != null && this._lastCurIdx >= 0 && this._lastCurIdx < items.length) idx = this._lastCurIdx;
    else idx = items.findIndex((x) => x.current);
    return idx >= 0 ? items[idx] : null;
  }

  /**
   * ★ 2026-10-29：标记「本次运行真的推动过播放」的视频。
   * 只有被标记过的 src，才允许用 ended/进度 来判定播完。
   * 参考 xuexitong-ai-assistant 的 startedVideos 语义。
   */
  _markVideoStarted(video) {
    /* ★ D-077：**这里不再置「播过」标志**。
       复测教训：本函数也会被「看到进度 > 0.5% 就标记」的路径调用，
       于是「点一下推动加载、真播 0.2 秒」也会被算成播过（1.3/1.5 就是这样白占配额）。
       现在改为累计实际推进量（_noteSectionProgress），由 _countSectionOutcome 判定。 */
    try {
      const src = String((video && video.src) || '').slice(0, 400);
      if (src) this._startedVideoSrcs.add(src);
      else this._startedVideoSrcs.add('__nosrc__');   // 没 src 的播放器（Mock/内联 blob）统一登记
    } catch (_) { /* ignore */ }
  }

  /** 这个视频是否为本次运行启动过（决定能否用 ended 判完成） */
  _isVideoStartedHere(video) {
    try {
      const src = String((video && video.src) || '').slice(0, 400);
      if (!src) {
        /* 没有 src 的情况（Mock、内联 blob、或超星用 MSE 挂载）：
           只要登记过就认，否则永远判不出来。 */
        return this._startedVideoSrcs.has('__nosrc__');
      }
      return this._startedVideoSrcs.has(src);
    } catch (_) { return false; }
  }

  /**
   * 刷新目录读当前节的待办数，确认超星服务端是否真的记了「视频看完」。
   *
   * 超星的学习进度是**定时上报**的，不是播放器一结束就写库。
   * 所以播放条走完的那一刻，目录里的 jobUnfinishCount 可能仍是 2（视频还没被记）。
   * 这里主动重新读目录并短暂等待，把真实状态确认下来 ——
   * 否则「看完了」只是我们自己的错觉。
   *
   * @param {number} [waitMs] 首次等待时长
   * @returns {Promise<number|string>} 待办数；拿不到返回 'unknown'
   */
  async confirmVideoWatched(waitMs) {
    const wait = typeof waitMs === 'number' ? waitMs : 6000;
    await sleep(wait);
    let pending = 'unknown';
    try {
      const st = await this.gatherState();
      pending = this._currentPending(st);
    } catch (_) { /* ignore */ }
    if (pending === 2) {
      // 上报可能还没到账，再等一轮
      await sleep(6000);
      try {
        const st = await this.gatherState();
        pending = this._currentPending(st);
      } catch (_) { /* ignore */ }
    }
    return pending;
  }

  /** P1/P3/P4：定位目录下一节（跳过已完成），切换并等待加载。 */
  async advanceSection(st, lastOutcome) {
    /* ★★ D-110：**记账收口点** —— 一次切节只记一次，只此一处。
       以前是 16 个出口各自先写一次 this._countSectionOutcome({...}) 再 return，
       于是 D-101 漏了 8 个出口 → 那 8 节在收尾里凭空消失，总数对不上目录，
       而**每一处单看都是对的**。这种漏法只能靠"谁都别忘了"避免，那不是工程手段。

       **为什么必须放在函数入口、而不是换节之后**：
         pickNextSection() 要看 this.counters.sectionsCompleted 来判「是否到节数上限」。
         旧代码在**调用之前**就已经记了账，所以判上限时这一节已经算进去了。
         我第一版把收口点放在"真换节"那一刻（sec 替换之前）——
         结果判上限时少算了一节 → 多切一节 → 自测 P4 立刻报
         「达上限后进入了 2.2」。位置是语义的一部分，不是风格问题。

       **传了原因才记账**：
         · machine.js 内部 16 个出口**必须**传（门禁 Y3 静态检查，漏传就红）；
         · 不传 = 「起跳」语义（run.js 启动时首次定位，不属于任何一节结束），
           **不记账**。两种语义靠"传不传参数"区分开，不靠注释约定。 */
    if (lastOutcome && typeof lastOutcome === 'object' && !this._outcomeRecorded) {
      this._countSectionOutcome(lastOutcome);
      this._outcomeRecorded = lastOutcome;
    }

    const toc = st.toc;
    if (!toc || !toc.found) {
      this.failures += 1;
      logger.warn('ADVANCE', 'WARN P1 目录未识别，无法定位下一节', { layer: 0 });
      return this._ret('TOC_MISSING');
    }
    const items = toc.items || [];
    /* ★ 当前节定位：以「引擎自己推进到的位置」为准，而不是目录里的 current class。
       实测坑：学习通 posCatalog_active 只标记「上一次打开的节」，切到下一节后
       它不会跟着更新 —— 引擎每次重读目录都会退回原来那一节 ⇒ 永远在 1.1 打转。
       规则：_lastCurIdx（引擎自己记的位置）优先；只有当目录里 current 指向的
       标题跟引擎记录的不一致时，才认为是外部（用户手动）切节并跟随它。 */
    const currentIdx = items.findIndex((x) => x.current);
    let curIdx = -1;
    if (this._lastCurIdx != null && this._lastCurIdx >= 0 && this._lastCurIdx < items.length) {
      curIdx = this._lastCurIdx;
      if (currentIdx >= 0 && currentIdx !== curIdx) {
        const curTitle = items[currentIdx].title || '';
        const lastTitle = items[curIdx].title || '';
        if (curTitle && lastTitle && curTitle !== lastTitle) {
          /* ★ 2026-10-31 真机：页面一刷新/抖动，目录 current 会自己跳回 1.1，
             引擎跟着走 → 整门课重走一遍（实测白走 24 分钟）。
             只允许「向前」跟随，且同一轮最多 3 次；回退一律忽略。 */
          const forward = currentIdx > curIdx;
          const MAX_FOLLOW = 3;
          if (forward && (this._followCount || 0) < MAX_FOLLOW) {
            this._followCount = (this._followCount || 0) + 1;
            logger.info('ADVANCE', '检测到目录当前节被外部改变（向前），跟随新位置', {
              from: lastTitle, to: curTitle, follow: this._followCount,
            });
            curIdx = currentIdx;
          } else {
            logger.warn('ADVANCE', forward ? '目录外部改变次数过多，忽略' : '目录 current 回退了，忽略（不从头重走）', {
              from: lastTitle, to: curTitle, follow: this._followCount || 0, forward: forward,
            });
          }
        }
      }
    } else if (currentIdx >= 0) {
      curIdx = currentIdx;
    }
    /* ★ 2026-10-31（L4）：选节判定搬到纯函数 pickNextSection()。
       这里只剩「按判定结果点击 + 日志 + 计数器」，判据不再内联。
       判据见 engine/src/learn/judge.js（含「跳过已完成」「节数上限」「跨章边界」）。 */
    const decision = pickNextSection({
      items,
      curIdx,
      mode: this.cfg.mode,
      maxSections: this.cfg.maxSections,
      completed: this.counters.sectionsCompleted,
    });
    const bypassedDone = decision.skipped;

    if (decision.action === 'stop') {
      /* ★★ D-115：收尾前**复核一次「本节真的做完了吗」**。
         真机 12-05：11.3 的视频一帧没播，却以 `by:'chapter-quiz-skipped'` 结算成 skipped，
         然后 `toc_end_reached` 被当成「正常收尾」写进 learn.json —— 一次「丢了 120 秒视频」
         的事故，在报告里长得像「这门课跑完了」。
         现在：要报收尾（toc_end_reached / toc_all_done），必须本节闸门通过；
         过不去就报「还有活儿没干」，并且**不是**正常收尾（NORMAL_STOP 不含它）。 */
      const END_REASONS = ['toc_end_reached', 'toc_all_done', 'all_done_or_no_target'];
      const exitGate = END_REASONS.indexOf(decision.stopReason) >= 0
        ? this._sectionExitGate(st)
        : null;   /* 只对「收尾」理由复核；节数上限/跨章边界是有意的主动停，不该被它改写 */
      if (exitGate && exitGate.ok === false) {
        logger.error('ADVANCE', 'D-115：已到收尾点，但本节还有未完成的任务点 —— 不许报「正常收尾」', {
          title: this._currentTitle,
          wouldBe: decision.stopReason,
          why: exitGate.by,
          pendingKinds: (exitGate.sec && exitGate.sec.pendingKinds) || [],
          finishedCount: exitGate.sec ? exitGate.sec.finishedCount : undefined,
          total: exitGate.sec ? exitGate.sec.total : undefined,
          mediaBy: exitGate.media ? exitGate.media.by : undefined,
          note: '这条就是「跑完了但还差东西」的明确结论；请按 pendingKinds 核对该节',
        });
        this.stop('toc_end_unfinished');
        return this._ret('ALL_DONE');
      }
      /* ★★ D-119：收尾闸门是"放行"但理由是「只剩策略性跳过的测验」时，
         不许报 `toc_end_reached`（那句话读起来就是"这门课跑完了"）。
         改报 `toc_end_quiz_skipped`：跑完了能跑的部分，剩的是需要人工决定的测验。 */
      const stopReason = exitGate && exitGate.by === 'chapter-quiz-policy'
        ? 'toc_end_quiz_skipped'
        : (exitGate && exitGate.by === 'chapter-quiz-unreachable'
          ? 'toc_end_quiz_unreachable'
          : decision.stopReason);
      if (exitGate && exitGate.by === 'chapter-quiz-policy') {
        logger.warn('ADVANCE', 'D-119：已到收尾点，本节只剩章节测验（策略跳过）—— 需要人工决定是否作答', {
          title: this._currentTitle,
          wouldBe: decision.stopReason,
          tocUnfinish: (this._currentTocItem(st) || {}).unfinish,
          note: '引擎不自动答记分测验；这一节记为 skipped，不算 completed',
        });
      }
      if (decision.stopReason === 'chapter_boundary') {
        logger.info('ADVANCE', 'P4 当前章节已推进完毕（mode=current_chapter）', {
          skipped: bypassedDone, mode: this.cfg.mode,
        });
        this.stop('chapter_boundary');
        return this._ret('CHAPTER_BOUNDARY');
      }
      if (decision.stopReason === 'max_sections_reached') {
        /* ★ D-078（复测第 6 条）：停止行本身也要有 completed / maxSections 对比，
           否则「一眼看配额」还得往上翻一行结算日志。 */
        logger.info('ADVANCE', '已到本轮节数上限，停机', {
          reason: 'max_sections_reached',
          completed: this.counters.sectionsCompleted,
          maxSections: this.cfg && this.cfg.maxSections,
          skipped: this.counters.sectionsSkipped,
          current: this._currentTitle,
        });
        this.stop('max_sections_reached');   // P4：最大节数上限
        return this._ret('MAX_SECTIONS');
      }
        /* ★ D-074（复测 C2）：停机前必须打一行，且两种收尾分得开。
           原来「后面还有节但全完成」与「后面已经没有节」合并成一个字符串，事后分不出来。 */
        logger.info('ADVANCE', '已到收尾点，停机', {
          reason: stopReason || 'all_done_or_no_target',
          current: this._currentTitle,
          completed: this.counters.sectionsCompleted,
          skipped: this.counters.sectionsSkipped,
          maxSections: this.cfg && this.cfg.maxSections,
        });
        this.stop(stopReason || 'all_done_or_no_target');
        return this._ret('ALL_DONE');
    }

    const target = decision.target;

    /* ★ 2026-10-31：优先按 chapterId 点，避免目录重排/缓存导致 index 错位。 */
    const clickArg = target.chapterId ? String(target.chapterId) : target.i;
    const r = await this.clickFound(toc.frameId, 'tocItem', clickArg);
    if (!r.ok) {
      logger.warn('ADVANCE', '目录项点击失败', { title: target.title, reason: r.reason });
      this.failures += 1;
      return this._ret('TOC_CLICK_FAIL');
    }
    logger.info('ADVANCE', 'P1 已切换到下一节', { title: target.title, bypassedDone, layer: r.layer, note: r.note, mode: this.cfg.mode });
    /* ★ 分层：切节事实写进中间文件 */
    try {
      if (BUS && BUS.reportLearn) {
        BUS.reportLearn({
          phase: 'advanced',
          section: target.title,
          sectionIndex: target.i,
          chapterId: target.chapterId || '',
          counters: this.counters,
          /* ★ D-115：resume 也要跟着动 —— 否则「停在哪一节」只能等 stop() 才更新，
             运行期间看到的永远是上一轮的位置（和 stopReason 同一个病）。 */
          resume: this._resumeInfo(),
        });
      }
      busEmit('learn', 'section-advance', { title: target.title, index: target.i });
    } catch (_) { /* ignore */ }
    this.counters.sectionsSkipped += bypassedDone;
    this._lastCurIdx = target.i;
    this._currentTitle = target.title;
    // 记住本节的 chapterId：重载页面时要用它（课程 URL 里的 chapterId 固定指向第一节）
    /* ★★ D-109：换节 = **新建一个本节状态对象**，一处做成。
       这里原来是 38 行手写清零，而且**拆成两段**（中间隔着 `_waitTarget`）。
       拆开 + 手写 = 必然漏。D-105 就是漏了 `_startedVideoSrcs`：
       上一节播过的 src 留在集合里，下一节没起播也被判「本次启动过」，
       于是允许直接拿 `ended` 下「看完了」的结论 —— 进度跳着走。
       现在清零不依赖任何人的记性：对象是新的，状态就是新的。 */
    this.sec = createSectionState();
    this._currentChapterIdValue = target.chapterId || '';
    /* ★ 2026-10-31 真机（FNOS 3.4）：点了 3.4，但 knowledge/cards 播放器
       还是 3.3 那一份（772.2s），引擎只看到「有视频 + 有 duration」就当成就绪，
       于是把 3.3 当 3.4 看，最后 3.4 永远不记账，还来回重进。
       这里记下目标节，等加载时用 knowledgeid 校验播放器真的换了。 */
    this._waitTarget = { tocFrameId: toc.frameId, index: target.i, chapterId: target.chapterId || '', title: target.title };
    const loaded = await this.waitLoad(); // P1：切换后等待新页面加载完成
    return { progress: loaded, outcome: loaded ? 'SECTION_ADVANCED' : 'WAIT_LOAD_TIMEOUT' };
  }

  /**
   * 当前 knowledge/cards iframe 的 knowledgeid（= 正在显示哪一节的播放器）。
   * 没有这个 frame / 没有该参数 → 返回空串（调用方按「无法校验」处理）。
   */
  _loadedKnowledgeId(st) {
    const frames = (st && st.frames) || [];
    for (const f of frames) {
      const u = String(f.url || '');
      if (!/knowledge\/cards/.test(u)) continue;
      const m = /[?&]knowledgeid=([0-9]+)/.exec(u);
      if (m) return m[1];
    }
    return '';
  }

  /** P1：切换后的加载等待 = 拟人化冷却（8–15s）+ 轮询确认视频就绪。 */
  async waitLoad() {
    await humanize.sectionCooldown();
    for (let i = 0; i < this.cfg.safety.maxLoadRetries; i++) {
      const st = await this.gatherState();
      /* ★★★ 2026-10-29：就绪 = 元素存在 **且** 元数据已加载（duration > 0）★★★
         原来只判 st.video.found，元素一出现就当作就绪，但此时 duration 还是 0，
         上层会把「没开始播」误判成「已播完」（详见 videoState 里的注释），
         导致 3.3 ↔ 3.4 空转。

         再加一个兜底：如果元素在但一直拿不到 duration，主动点一次播放按钮
         （超星新节有时停在待播放状态，中间那个大播放图标），推动它加载。
         仍然拿不到就交回状态机，由 tick 的卡滞逻辑处理，不在这里死等。 */
      if (st.video && st.video.found) {
        this._videoSeenThisSection = true;
        /* ★ 2026-10-31：先确认播放器是不是**本节**的。
           学习通点小节后 knowledge/cards iframe 是异步换的；换之前
           video 元素还在，duration 也有值（上一节的）。只判 found+duration
           会把上一节的视频当成新节，整轮看的是旧视频，目标节永远不记账。 */
        const kb = this._loadedKnowledgeId(st);
        const want = String((this._waitTarget && this._waitTarget.chapterId) || '');
        if (kb && want && kb !== want) {
          this._staleLoadRetries = (this._staleLoadRetries || 0) + 1;
          logger.warn('WAIT_LOAD', '播放器仍是上一节，等待切换（不当作已就绪）', {
            title: this._currentTitle, retries: i, loadedKnowledgeId: kb, wantKnowledgeId: want,
            stale: this._staleLoadRetries,
          });
          /* ★ 2026-10-31：点击本质是按坐标发鼠标事件，视口/滚动一变就不可靠。
             第二次还没换过来时，直接改用「带 chapterId 的参数地址」导航 —— 不再依赖任何坐标。 */
          if (this._staleLoadRetries === 1 && want) {
            const base = String((st && st.topUrl) || '');
            if (base) {
              const u = /[?&]chapterId=\d+/.test(base)
                ? base.replace(/([?&])chapterId=\d+/, '$1chapterId=' + want)
                : base + (base.indexOf('?') >= 0 ? '&' : '?') + 'chapterId=' + want;
              logger.info('WAIT_LOAD', '点击切节失败，改用带 chapterId 的地址直接导航', { url: u.slice(0, 130) });
              try { await this.adapter.navigate(u); } catch (_) { /* ignore */ }
              await sleep(2500);
            }
          }
          /* 连续两次没换过来就再点一次小节（页面偶尔吃第一次点击） */
          if (this._staleLoadRetries % 2 === 0 && this._waitTarget) {
            try { await this.clickFound(this._waitTarget.tocFrameId, 'tocItem', this._waitTarget.index); } catch (_) { /* ignore */ }
            await sleep(1500);
          }
          await humanize.pollDelay();
          continue;
        }
        const dur = st.video.duration || 0;
        if (dur > 0) {
          logger.info('WAIT_LOAD', '新节视频已就绪', {
            title: this._currentTitle, retries: i, duration: dur,
          });
          return true;
        }
        /* 元素在但元数据未到 → 点播放推动加载。
           ★ 参考 xuexitong-ai-assistant L8884 的做法：
               if (video.readyState === 0 && playBtn) playBtn.click();
             readyState 0 = HAVE_NOTHING（元数据都没拿到），此时点播放能触发加载。
             readyState >= 1 说明元数据已在路上，再点反而可能暂停，所以只在 0 时点。
             每轮都要重试（不是只点一次）：切节后播放器可能重建，点一次不够。 */
        if (st.video.readyState === 0) {
          logger.info('WAIT_LOAD', '视频元数据未加载（readyState=0），点播放推动加载', {
            title: this._currentTitle, retries: i, networkState: st.video.networkState,
          });
          try { await this.clickFound(st.video.frameId || null, 'videoToggle'); } catch (_) { /* ignore */ }
          await sleep(1200);
          continue;
        }
        logger.info('WAIT_LOAD', '视频元素已在但时长仍未知，继续等待', {
          title: this._currentTitle, retries: i,
          readyState: st.video.readyState, networkState: st.video.networkState,
        });
      }
      if (st.human.length || st.loginInvalid) {
        logger.warn('WAIT_LOAD', '等待中检测到人工验证/登录态变化，交回主循环处理');
        return false;
      }
      await humanize.pollDelay();
    }
    /* ★ 2026-10-31 真机陷阱：点 3.4 后播放器始终停在 3.3（knowledgeid 不换）。
       以前超时后交回主循环，主循环就继续拿那个旧视频当本节播 —— 看的是上一节，
       目标节永远不记账。现在只要见过「播放器不换」，就明确停机并写清原因，
       不再假装在学新节。 */
    if (this._staleLoadRetries > 0) {
      try { await this.captureProblemSnapshot((this._lastState || {}), 'section_unreachable'); } catch (_) { /* ignore */ }
      logger.error('WAIT_LOAD', '小节切换失败：播放器一直停在上一节，停止本轮（避免看错节）', {
        title: this._currentTitle,
        wantKnowledgeId: (this._waitTarget && this._waitTarget.chapterId) || '',
        stale: this._staleLoadRetries,
      });
      this.stop('section_unreachable');
      return false;
    }
    logger.warn('WAIT_LOAD', '等待超时（新节未见可播放视频，交回状态机判定）', { retries: this.cfg.safety.maxLoadRetries });
    return false;
  }
}

/* ★ D-109：安装本节状态代理 —— 必须在类定义之后、导出之前执行一次。 */
installSectionStateProxies(LearnMachine);
module.exports = {
  NORMAL_STOP,
  LearnMachine,
  /* ★ D-132：导出供 topup.js（补时长/补次数）换节时重置本节状态。
     纯追加 —— 现有消费方不受影响。原先只有 advanceSection 能拿到它，
     导致独立模式无法干净换节，只能复用带记账副作用的 advanceSection。 */
  createSectionState,
};








