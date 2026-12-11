/* ============================================================================
 * engine/src/learn/run.js — run() 主循环：前置检查、自动点进课程、带停止条件的循环
 * ----------------------------------------------------------------------------
 * 由 engine/chaoxing-autolearn.js 按职责拆出（scripts/split-engine.cjs）。
 * 拆分只做搬运，逻辑与原文件等价；要改行为在本文件内改，并补对应测试。
 * ==========================================================================*/
'use strict';

const { createCdpAdapter } = require('../browser/cdp.js');
const { BUS, CONTRACT, FatalStop, busEmit, fs, sleep } = require('../core/base.js');
const { CONFIG, mergeConfig, validateConfig } = require('../core/config.js');
const { humanize, logBanner, logger } = require('../core/logging.js');
const { openChapterAndWait, openCourseByClick, openSectionByClick, listTargets } = require('../courses.js');
const { LearnMachine } = require('./machine.js');
const { EPHEMERAL_DIR, cleanupEphemeralProfile, ensureEphemeralProfile, shutdownBrowser } = require('../login/index.js');
const { pickStart } = require('./judge.js');

/* ============================================================================
 * 第 7 节 · 主循环 run() —— 前置检查 + 带停止条件与异常捕获的 async 循环
 * ==========================================================================*/
let activeMachine = null;
try {
  process.on('SIGINT', () => { if (activeMachine) activeMachine.stop('user_abort'); });
} catch (_) { /* 非 Node 环境忽略 */ }

/**
 * ★★ D-131：这个异常是「CDP 通道坏了」还是「页面不认识」？
 *
 * 两者的处置完全不同，混在一起会把人带偏：
 *   · 通道坏（超时/断连）→ 该重连、该报 CDP_TIMEOUT，**不该去改选择器**；
 *   · 页面不认识（改版/跳到别的页）→ 该看 DOM，该报 UNRECOGNIZED_PAGE。
 * issue #2 收尾就是通道坏（Page.getFrameTree 每次卡 36 秒）被报成 UNRECOGNIZED_PAGE。
 *
 * 匹配面刻意收紧：只认传输层特征词，不碰任何业务/选择器报错。
 *
 * @param {string} msg 异常 message
 * @returns {boolean}
 */
function isCdpTransportError(msg) {
  const s = String(msg || '');
  if (!s) return false;
  return /CDP 调用超时|WebSocket|连接已关闭|连接被关闭|连接中断|Connection (?:closed|reset|refused)|Target (?:closed|detached|crashed)|Session (?:closed|detached)|EPIPE|ECONNRESET|ECONNREFUSED|socket hang up|浏览器已断开/i.test(s);
}

/**
 * 入口函数（后台任务 / 模块调用 / MCP 工具共用）。
 * @param {object} [overrides]  覆盖 CONFIG 的部分字段（深合并），如
 *                              { mode, maxSections, course:{url}, humanize:{...} }
 * @param {object} [options]    { adapter } — 注入自定义适配器（自测用 Mock）。
 * @returns {object} 结构化结果：{ ok, stopReason, sectionsCompleted, sectionsSkipped,
 *                              quizzesAnswered, dialogsDismissed, elapsedMs, logs }
 */
async function run(overrides, options) {
  const started = Date.now();
  const cfg = mergeConfig(CONFIG, overrides);
  validateConfig(cfg);
  logger.configure(cfg.log);
  logBanner(cfg);
  humanize.configure(cfg.humanize);

  const result = {
    ok: false, stopReason: null,
    sectionsCompleted: 0, sectionsSkipped: 0, quizzesAnswered: 0, dialogsDismissed: 0,
    elapsedMs: 0, logs: []
  };
  let machine = null;
  let adapterRef = null;
  /* ★ B-精简：登录态是否在本次运行中失效。
     失效时**必须**销毁内核 —— 一个没有登录态的浏览器留着毫无意义，
     而且会一直占内存（历史上泄漏过 13 个进程 / 1335MB）。
     所以会话模式（CX_KEEP_BROWSER=1）也要给它开个例外。 */
  let LOGIN_LOST = false;
  /* 一次性登录：看课任务复用扫码登录时建好的临时 profile，跑完即删。
     若临时 profile 不存在（没先扫码），这里会新建一个空 profile —— 会因未登录而
     在预检阶段 LOGIN_REQUIRED，提示用户先扫码，符合预期。 */
  if (cfg.login && cfg.login.ephemeral && !(options && options.adapter)) {
    cfg.chromium.profileDir = fs.existsSync(EPHEMERAL_DIR) ? EPHEMERAL_DIR : ensureEphemeralProfile();
  }
  try {
    const adapter = (options && options.adapter) || createCdpAdapter(cfg);
    adapterRef = adapter
    /* ★★ D-094（2026-12-04）：看课流程也必须把 adapter 交给退出守卫。
       修复前唯一的登记点是 login/index.js:50 —— 也就是说**只有扫码登录那一次**进程退出
       会收浏览器；`run()`（看课）进程收到 SIGTERM 时 _activeAdapter 是 null，
       浏览器内核原样留着，靠下一轮 /browser/restart 或宿主的孤儿清理兜底
       （实测就是「点了停止，内核还在跑、端口还占着」）。
       登记之后：CX_KEEP_BROWSER=1 → detach（保留会话，符合「停止≠关会话」），
       否则 → shutdown。 */
    try {
      const guard = require('../browser/exit-guard.js');
      if (guard && typeof guard.setActiveAdapter === 'function') guard.setActiveAdapter(adapter);
    } catch (_) { /* 守卫不可用时不影响主流程 */ }
    /* ★ 分层自检：契约不完整立刻暴露（注入的 Mock adapter 也一并检查）
       ★ D-103：这里原来是 `try { assertAdapter(...) } catch (_) {}` —— **等于没检查**。
       现在让它抛：缺方法就当场停，而不是跑到一半变成
       「this.adapter.xxx is not a function」。 */
    if (CONTRACT && CONTRACT.assertAdapter) CONTRACT.assertAdapter(adapter, 'run');
    busEmit('learn', 'run-start', { mode: cfg.mode, maxSections: cfg.maxSections });

    /* —— 前置检查 —— */
    await adapter.ensureBrowser();
    /* ★★ 2026-11-18（D-044）：**开跑前清掉本插件遗留的旧学习页标签**。
       实测：跑过几轮后浏览器里堆着多个 `mooc1/mycourse/studentstudy` 旧标签
       （不同 chapterId），而 D-041 的选页逻辑会被它们干扰（误当「已进入课程」）。
       这里只关 studentstudy 页，不动课程列表/登录页；关不掉也不阻断。 */
    try {
      const list = await listTargets(cfg).catch(() => []);
      const stale = (list || []).filter((t) =>
        t && t.type === 'page' && /mycourse\/studentstudy/i.test(t.url || '')
      );
      for (const t of stale) {
        try { await adapter.closeTarget(t.id); } catch (_) { /* ignore */ }
      }
      if (stale.length) {
        logger.info('PRECHECK', '已清理遗留的旧学习页标签', { count: stale.length });
      }
    } catch (_) { /* 清理失败不影响主流程 */ }
    if (cfg.course.url) {
      logger.info('PRECHECK', '导航到课程页', { url: String(cfg.course.url).slice(0, 120) });
      await adapter.navigate(cfg.course.url);
    } else {
      const currentUrl = await adapter.getCurrentUrl();
      if (!currentUrl || /^about:blank/.test(currentUrl)) {
        throw new FatalStop('NO_COURSE_URL', '请在 CONFIG.course.url（或 CX_COURSE_URL / --course-url / MCP courseUrl）提供课程学习页地址，或让浏览器停留在该页面。');
      }
      logger.info('PRECHECK', '未提供 course.url，沿用浏览器当前页面', { url: currentUrl.slice(0, 120) });
    }

    /* ★★★ 2026-10-29：自动「点进去」（替代人工提供带 enc 的 URL）★★★
       背景：主人配的 courseUrl 往往是「课程入口页」
         https://mooc1.chaoxing.com/mooc-ans/visit/stucoursemiddle?courseid=xxx
       这种页面 pageHeader=-1、没有 iframe、没有视频，引擎会判「无视频」→ 连续失败 → FATAL。
       而真正能看课的是 studentstudy 页，它必须带 chapterId + enc + openc，
       这三个参数**只有点进去才有**（拼 URL 必然「enc校验失败」）。

       所以这里在导航后自动判断：如果落地页不是可用学习页，就模拟点击
         「进课程」→「章节 tab」→「第一/指定小节」
       拿到真正的学习页 URL，再继续。

       识别「需要点进去」的信号（任一命中）：
         · URL 含 ismooc2=1 / stucoursemiddle（课程入口页）
         · 落地页 pageHeader=-1
         · gatherState 后 hasVideo=false 且 tocFound=false

       安全：全部是导航类点击（进课程/切 tab/点小节），不触碰任何学习元素。 */
    /* ★★ 2026-11-18（D-043，真机实证修正版）：enc 的处理要**分级**，不能一律剥离。
       实测两种事实：
         (a) `studentstudy?...&enc=<有效>` 能正常打开（带新 enc 的页面是可用的）；
         (b) 同一 URL 过几分钟再访问 → 「enc校验失败」错误页（1 frame、无目录）。
       所以：**带 enc 就先按直接入口用**（不强剥、不去点课程）；
       只有在预检发现「打不开/无目录/疑似错误页」时，才退回去走入口页链路。
       这样既不破坏原本可用的场景，也能从失效 enc 里恢复。 */
    const isEntryPageUrl = (u) => /stucoursemiddle|ismooc2=1/i.test(String(u || ''));
    let needDrillDown = isEntryPageUrl(cfg.course.url);

    if (needDrillDown) {
      logger.info('PRECHECK', '检测到课程入口页，自动点进去（规避 enc 参数缺失）', {
        url: String(cfg.course.url).slice(0, 120),
      });
    }

    machine = new LearnMachine(adapter, cfg);
    activeMachine = machine;
    let st0 = await machine.gatherState();
    if (!st0.frames.length) throw new FatalStop('PAGE_UNREACHABLE', '课程页面不可达（frame 树为空）。请检查 URL 与登录态。');
    if (st0.loginInvalid) throw new FatalStop('LOGIN_REQUIRED', '登录态无效（' + st0.loginEvidence.join('; ') + '）。请人工在浏览器 profile 中重新登录（脚本不会、也不应自动登录），完成后重跑。');
    if (st0.human.length) throw new FatalStop('HUMAN_VERIFICATION', 'FATAL: 需要人工介入 — 启动预检即检测到人工验证特征: ' + st0.human.map((h) => h.evidence).join(', '));

    /* 落地页不可用（没有视频 + 没有目录）→ 自动点进去 */
    if (!needDrillDown && !(st0.video && st0.video.found) && !(st0.toc && st0.toc.found)) {
      const curUrlNow = await adapter.getCurrentUrl().catch(() => '');
      if (/pageHeader=-1/i.test(curUrlNow) || /mooc2-ans.*mycourse\/stu/i.test(curUrlNow)) {
        logger.info('PRECHECK', '落地页无视频无目录，尝试自动点进去', { url: String(curUrlNow).slice(0, 120) });
        needDrillDown = true;
      }
    }

    if (needDrillDown) {
      /* 从 courseUrl 里取 courseid 用于精确匹配课程卡片 */
      let wantCourseId = '';
      try {
        const m0 = String(cfg.course.url || '').match(/courseid=(\d+)/i);
        if (m0) wantCourseId = m0[1];
      } catch (_) { /* ignore */ }

      /* 1) 回课程列表并点进课程 */
      const LANDING = 'https://mooc1.chaoxing.com/visit/interaction';
      logger.info('PRECHECK', '自动点进去：回到课程列表', { landing: LANDING });
      try { await adapter.navigate(LANDING); } catch (_) { /* 已在列表页也无妨 */ }
      await sleep(7000);

      const opened = await openCourseByClick(adapter, '', { maxWaitMs: 30000, cfg, courseId: wantCourseId });
      if (!opened.ok) {
        throw new FatalStop('ENTRY_CLICK_FAILED',
          '自动进入课程失败（' + (opened.reason || '未知') + '）。'
          + ' 请在浏览器里手动点进目标课程的小节，然后把地址栏带 chapterId & enc 的完整 URL 填进「课程地址」。');
      }
      logger.info('PRECHECK', '自动点进去：已进入课程页', { url: String(opened.url || '').slice(0, 120) });
      await sleep(5000);

      /* 2) 点「章节」tab 并等章节树 */
      const prefix = String((cfg.course && cfg.course.sectionPrefix) || '');
      const chOk = await openChapterAndWait(adapter, cfg, { maxRound: 2 });
      if (!chOk || !chOk.ok) {
        /* ★ 2026-11-16（D-027 现场）：有的课程点进去直接落在 studentstudy 学习页，
           章节树是**内联在主页里**的（没有 mooc2-ans 跨域 iframe，也就没有可点的
           「章节」tab）。这时点 tab 必然 not-found，但学习页本身完全可用。
           判据不靠名字，靠「章节树到底读不读得到」——读得到就继续。 */
        const stTry = await machine.gatherState().catch(() => null);
        const tocOk = !!(stTry && stTry.toc && stTry.toc.found && (stTry.toc.items || []).length);
        if (tocOk) {
          logger.info('PRECHECK', '点「章节」失败但章节树已在当前页内联，直接使用', {
            reason: (chOk && chOk.reason) || 'unknown',
            items: (stTry.toc.items || []).length,
            url: String(await adapter.getCurrentUrl().catch(() => '')).slice(0, 120),
          });
        } else {
          throw new FatalStop('ENTRY_CHAPTER_FAILED',
            '进入课程后点「章节」失败，且当前页读不到章节树。请在浏览器里手动点进目标小节，把带 chapterId & enc 的完整 URL 填进「课程地址」。');
        }
      } else {
        logger.info('PRECHECK', '自动点进去：章节树已就绪');
      }

      /* 3) 点第一个（或指定）小节，落地到真正的学习页 */
      const landedNow = await adapter.getCurrentUrl().catch(() => '');
      const alreadyStudyPage = /[?&]chapterId=\d+/i.test(landedNow);
      if (alreadyStudyPage) {
        /* ★ 2026-11-16（D-027 现场）：点课程卡片后超星直接把上次学习的
           studentstudy 页打开了（URL 已带 chapterId&enc），章节树内联、内容已加载。
           这时**不需要**再点小节：openSectionByClick 依赖 mooc2-ans 跨域 iframe，
           在这种页面上必然失败；而页面上已经有可用的学习内容，起跑点由后面的
           pickStart() 决定（未完成的节就在这儿，或它会切到第一个未完成节）。 */
        logger.info('PRECHECK', '已在学习页（URL 带 chapterId），跳过点小节', {
          url: String(landedNow).slice(0, 140),
        });
      } else {
        const sec = await openSectionByClick(adapter, prefix);
        if (!sec.ok) {
          throw new FatalStop('ENTRY_SECTION_FAILED',
            '章节树已就绪但点小节失败（' + (sec.reason || '未知') + '）。');
        }
        logger.info('PRECHECK', '自动点进去：已打开小节', { section: String(sec.text || '').slice(0, 60) });
        await sleep(8000);
      }

      const landedUrl = await adapter.getCurrentUrl().catch(() => '');
      logger.info('PRECHECK', '自动点进去：落地页', { url: String(landedUrl).slice(0, 140) });
      if (!/[?&]chapterId=\d+/i.test(landedUrl)) {
        logger.warn('PRECHECK', '落地 URL 未含 chapterId，继续尝试（可能仍在章节树页）', {
          url: String(landedUrl).slice(0, 140),
        });
      }

      /* 4) 重建 machine 并重新取状态（页面已变） */
      machine = new LearnMachine(adapter, cfg);
      activeMachine = machine;
      st0 = await machine.gatherState();
      if (!st0.frames.length) throw new FatalStop('PAGE_UNREACHABLE', '自动点进去后页面仍不可达。');
      if (st0.loginInvalid) throw new FatalStop('LOGIN_REQUIRED', '自动点进去后登录态失效，请重新扫码登录。');
    }
    const cur0 = st0.toc && st0.toc.items ? st0.toc.items.find((x) => x.current) : null;
    machine._currentTitle = (cur0 && cur0.title) || '当前节';
    machine._videoSeenThisSection = !!(st0.video && st0.video.found);
    /* ★★ D-115：**开跑第一件事：把上一轮的结论清空**。
       learn.json 是合并写的（state-bus.reportLearn 用 Object.assign），而
       stopReason / resume / summary 只在 stop() 里写 —— 于是「正在看课」的那几个小时里，
       文件里挂的是**上一轮**的结论。真机 12-05：8.4 节正常播放中，learn.json 却写着
       `stopReason:"section_stuck"`，events.ndjson 里两条 stop 事件的时间戳都是前一天 11:49。
       读的人（包括我自己）会拿它当现状判断，这是「数据有但说反话」，比没有更坏。
       这里显式写 null：合并语义下 null 就是「清空」，宿主侧 `if (learn.stopReason)`
       也会因此保持 false，不会把旧结论顶上去。 */
    try {
      if (BUS && BUS.reportLearn) {
        BUS.reportLearn({
          phase: 'running',
          stopReason: null,
          resume: null,
          summary: null,
          suspectResult: false,
          section: machine._currentTitle,
          startedAt: new Date().toISOString(),
        });
      }
    } catch (_) { /* 清空失败不影响主流程（下一轮 stop() 仍会写正确的值） */ }
    /* ★★ 2026-10-30 修：起点不再依赖「学习通上次打开的节」。
       实测症状：昨天播到 3.3 的 98%，今天每次启动都从 1.1 重来。
       原因：current 标记（posCatalog_active）表示「上次打开的节」，登录后重新
       进课程页时它会被重置到第一节 —— 引擎照着它走就等于每次从头开始。

       规则（三条，按优先级）：
         1. 当前打开的那节如果**未完成** → 就在它上面干活（不切节）。
            这是最常见的正常路径：用户/引擎刚才就停在这里。
         2. 当前节已完成、后面还有未完成的 → 定位到第一个未完成节，从它开始。
         3. 全部完成 → 走 ALL_DONE。

       注意 _lastCurIdx 的语义是「引擎当前停在哪」，advanceSection 用
       _lastCurIdx + 1 作为搜索起点，所以「想让某节成为目标」要把索引减 1。 */
    machine._lastCurIdx = null;
    try {
      const items0 = (st0.toc && st0.toc.items) || [];
      /* ★ 2026-10-31（L4）：起跑点规则搬到纯函数 pickStart()，这里只做
         「_lastCurIdx 的偏移换算 + 日志」。判据不再散落在 run() 里。
         注意偏移：advanceSection 以 _lastCurIdx + 1 为搜索起点，
         所以「想让某节成为目标」要把索引减 1。 */
      const start0 = pickStart(items0);
      if (start0.mode === 'stay') {
        machine._lastCurIdx = start0.idx;
        logger.info('PRECHECK', '当前节未完成，原地继续', {
          section: String((items0[start0.idx] && items0[start0.idx].title) || '').slice(0, 60),
          index: start0.idx,
          doneCount: items0.filter((x) => x.done).length,
          totalItems: items0.length,
        });
      } else if (start0.mode === 'jump') {
        /* ★ D-081（复测建议 2）：jump 必须**真的导航**。
           原实现只设 _lastCurIdx、不点目录 → 页面留在已完成那节、索引却指向目标
           → 「意图 ≠ 事实」，第一拍拿当前页做判断，被并集 fail-closed 拦住后硬停。 */
        machine._lastCurIdx = start0.idx - 1;
        const t0 = items0[start0.idx];
        logger.info('PRECHECK', '当前节已完成，定位到第一个未完成的节', {
          section: String((t0 && t0.title) || '').slice(0, 60),
          index: start0.idx,
          totalItems: items0.length,
          doneCount: items0.filter((x) => x.done).length,
        });
        try {
          const jump = await machine.advanceSection(st0);
          logger.info('PRECHECK', '起跑跳节结果（D-081：jump 现在真的导航）', {
            target: String((t0 && t0.title) || '').slice(0, 60),
            outcome: jump && jump.outcome ? jump.outcome : null,
            stopReason: machine.stopReason || null,
          });
        } catch (e) {
          logger.warn('PRECHECK', '起跑跳节失败（交回主循环按页面事实判断）', {
            err: String((e && e.message) || e).slice(0, 160),
          });
        }
      } else if (items0.length) {
        machine._lastCurIdx = start0.idx;
        logger.info('PRECHECK', '目录内所有节都已完成', { totalItems: items0.length });
      }
    } catch (_) {
      /* 定位失败退回原逻辑（current 标记），不让启动失败 */
      machine._lastCurIdx = st0.toc && st0.toc.items ? st0.toc.items.findIndex((x) => x.current) : -1;
      if (machine._lastCurIdx < 0) machine._lastCurIdx = null;
    }
    // 记住当前节的 chapterId（重载页面时要用；课程 URL 里的是固定的第一节）
    if (cur0 && cur0.chapterId) machine._currentChapterIdValue = cur0.chapterId;
    else {
      try {
        const mu = String(cfg.course.url || '').match(/[?&]chapterId=(\d+)/);
        if (mu) machine._currentChapterIdValue = mu[1];
      } catch (_) { /* ignore */ }
    }
    logger.info('PRECHECK', '前置检查通过', {
      url: st0.topUrl, frames: st0.frames.length,
      hasVideo: !!(st0.video && st0.video.found),
      tocFound: !!(st0.toc && st0.toc.found), tocLayer: st0.toc ? st0.toc.layer : 0,
      section: machine._currentTitle
    });

    /* —— 主循环 —— */
    let consecutiveNonProgress = 0;
    /* ★ D-056：多视频节「已起播、等平台记账」是有意等待，不能被当成无进展误杀；
       但也要有上限，防止服务端永不记账时无限空等。 */
    let consecutiveWaitConfirm = 0;
    /* ★★ D-131（issue #2 复测收尾）：CDP 通道故障单独计数，不混进「页面无法识别」。
       真机现场（xlx924，04:43:34 切到 7.3 之后）：
         04:44:28 tick 异常，计入连续失败 1/3 {"err":"CDP 调用超时: Page.getFrameTree"}
         04:45:14 tick 异常，计入连续失败 2/3
         04:46:00 tick 异常，计入连续失败 3/3
         04:46:00 FATAL: UNRECOGNIZED_PAGE
       诊断里 topUrl 是对的、tocFound:true、frames 都在 —— **页面没坏，坏的是通道**。
       报成 UNRECOGNIZED_PAGE 会把人引向「换选择器 / 页面改版」这个完全错误的方向。 */
    let consecutiveCdpFailures = 0;
    while (!machine.stopReason) {
      if (Date.now() - started > cfg.safety.maxRuntimeMs) { machine.stop('max_runtime_exceeded'); break; }
      await humanize.maybeLongPause();
      let step;
      try {
        step = await machine.tick();
        consecutiveCdpFailures = 0;   /* 这一拍通了，通道计数归零 */
      } catch (e) {
        const errMsg = String((e && e.message) || e);
        if (isCdpTransportError(errMsg)) {
          consecutiveCdpFailures += 1;
          const limit = Number(cfg.safety.maxConsecutiveFailures) || 3;
          logger.warn('LOOP', 'CDP 通道异常（不是页面不认识），' + consecutiveCdpFailures + '/' + limit, { err: errMsg.slice(0, 200) });
          if (consecutiveCdpFailures >= limit) {
            machine.fatalStop('CDP_TIMEOUT',
              'CDP 通道连续 ' + consecutiveCdpFailures + ' 次超时/断连 —— 页面本身没坏，是通道断了（重连也救不回来）');
            break;
          }
          /* 报告建议：先重连一次，别直接计进连续失败。best-effort，失败也不抛。 */
          let reconnected = false;
          try {
            const ad = machine.adapter;
            const tid = ad && typeof ad.getTargetId === 'function' ? ad.getTargetId() : null;
            if (tid && typeof ad.attachTarget === 'function') {
              await ad.attachTarget(tid);
              reconnected = true;
            }
          } catch (re) {
            logger.warn('LOOP', 'CDP 重连失败', { err: String((re && re.message) || re).slice(0, 200) });
          }
          logger.info('LOOP', 'CDP 重连' + (reconnected ? '成功' : '未执行') + '，本拍不计入连续失败，下一拍重试', {
            consecutiveCdpFailures, reconnected,
          });
          /* ★ 不落进下面的「无进展 / 连续失败」分支 —— 那会把通道问题再洗成 UNRECOGNIZED_PAGE。 */
          await humanize.pollDelay();
          continue;
        }
        machine.failures += 1;
        logger.error('LOOP', 'tick 异常，计入连续失败 ' + machine.failures + '/' + cfg.safety.maxConsecutiveFailures, { err: errMsg.slice(0, 200) });
        step = { progress: false, outcome: 'TICK_EXCEPTION' };
      }
      if (machine.stopReason) break;
      /* ★ D-099（真内核 + 假平台复现）：**progress 只表示「真的往前走了」**。
         历史包袱：一批「等待 / 没做成」的返回值（RESUME_PENDING、CARD_SWITCH_SETTLE、
         DOC_TASK_WAITING、DOC_SCROLL_NOOP、DOC_TASK_ERROR）都报 progress:true，
         于是下面 `machine.failures = 0` 每两拍把上一拍的失败清零 →
         `failures >= maxConsecutiveFailures` 与 `consecutiveNonProgress >= max*3`
         **两道防呆同时失效**，视频起不来时可以一直转到 maxRuntime。
         现在这些返回值改成 `waiting:true`，在这里统一按「有意等待」处理：
         清零「无进展」计数、**不动** failures、并用专用上限 maxWaitTicks 收口。 */
      if (step.waiting === true) {
        consecutiveNonProgress = 0;
        consecutiveWaitConfirm += 1;
        const capW = Number(cfg.safety.maxWaitTicks) || 900;
        if (consecutiveWaitConfirm >= capW) {
          logger.error('LOOP', '有意等待超过上限，停止（wait_timeout）', {
            outcome: step.outcome, ticks: consecutiveWaitConfirm, cap: capW,
            failures: machine.failures,
          });
          machine.stop('wait_timeout');
          break;
        }
        await humanize.pollDelay();
        continue;
      }
      if (step.progress) {
        machine.failures = 0;
        consecutiveNonProgress = 0;
        consecutiveWaitConfirm = 0;
      } else {
        /* ★ 2026-11-17（D-028）：「等待加载 / 任务点等待」是有意的等待，不是「页面无法识别」。
           真机 16.2 就是纯等被算成无进展，9 轮后误判 UNRECOGNIZED_PAGE 停掉。
           这里只重置「无进展」计数，**不动** failures（真失败仍会按 failures 触发防呆）。 */
        if (step.outcome === 'WAIT_LOAD' || step.outcome === 'TASKPOINT_WAIT') {
          consecutiveNonProgress = 0;
          await humanize.pollDelay();
          continue;
        }
        /* ★ D-056：多视频节第 2 个视频已起播、只是等超星记账（WAIT_VIDEO_CONFIRM），
           也是有意等待 → 不算无进展。给一个足够大的专用上限，防服务端永不记账时无限空等。
           （上限用 tick 数；pollDelay 4–9s，默认 1200 tick ≈ 1.5–3h，足够覆盖一个 46min 视频。）*/
        if (step.outcome === 'WAIT_VIDEO_CONFIRM') {
          consecutiveNonProgress = 0;
          consecutiveWaitConfirm += 1;
          const capV = Number(cfg.safety.maxVideoConfirmTicks) || 1200;
          if (consecutiveWaitConfirm >= capV) {
            machine.stop('video_confirm_timeout');
            break;
          }
          await humanize.pollDelay();
          continue;
        }
        consecutiveWaitConfirm = 0;
        consecutiveNonProgress += 1;
        if (machine.failures >= cfg.safety.maxConsecutiveFailures) {
          machine.fatalStop('UNRECOGNIZED_PAGE', '连续 ' + machine.failures + ' 次关键操作失败/页面无法识别，停止并输出诊断');
          break;
        }
        if (consecutiveNonProgress >= cfg.safety.maxConsecutiveFailures * 3) {
          machine.fatalStop('UNRECOGNIZED_PAGE', '连续 ' + consecutiveNonProgress + ' 轮无进展，防呆停止');
          break;
        }
        await humanize.pollDelay();
      }
    }
    if (machine.stopReason && !result.stopReason) result.stopReason = machine.stopReason;
  } catch (e) {
    if (e instanceof FatalStop) {
      result.stopReason = e.code;
      /* ★ B-精简：登录态失效必须走销毁路径。
         会话模式的前提是「登录态还有效」，一旦确认失效，留着一个没登录的
         内核只会占内存（历史上泄漏过 13 个进程 / 1335MB），也让下一次
         「开始看课」误以为会话还可用。 */
      if (e.code === 'LOGIN_REQUIRED') LOGIN_LOST = true;
      logger.error('FATAL', 'FATAL: ' + e.code + ' — ' + e.message);
    } else {
      result.stopReason = 'UNEXPECTED_ERROR';
      logger.error('FATAL', 'FATAL: ' + String((e && e.stack) || e).slice(0, 800));
    }
  } finally {
    activeMachine = null;
    /* ★★★ 2026-10-31（B-精简）：销毁时机从「任务结束」改成「会话结束」 ★★★
       原实现无条件做两件事：关内核 + 删 profile。于是跑完一门课想接着刷第二门，
       或者中途碰壁停下，都必须重新扫码 —— 用户诉求是「整个刷课过程里不死，
       刷完再死」。
       现在由宿主通过 CX_KEEP_BROWSER=1 声明「会话还开着」：
         · 设置了 → 只断开自己的 CDP 连接，内核与 profile 都留着
         · 没设置 → 保持原行为（关内核 + 删 profile），向后兼容
       注意：即使是会话模式，**登录失败**这类异常路径也不允许留内核，
       见下方 keepBrowser 的取反条件。 */
    const keepBrowser = String(process.env.CX_KEEP_BROWSER || '') === '1'
      && !LOGIN_LOST
      /* tick() 里的 fatalStop('LOGIN_REQUIRED') 不经过 throw，要单独判断 */
      && result.stopReason !== 'LOGIN_REQUIRED'
      && !(machine && machine.stopReason === 'LOGIN_REQUIRED');
    if (keepBrowser) {
      try {
        /* 只断连接：shutdown 内部已按 _spawnedByUs 区分 owner/附着方，
           附着方本来就不会关内核；owner 场景下这里也不该关，所以用
           adapter.detach()（若实现）或直接跳过。 */
        if (adapterRef && typeof adapterRef.detach === 'function') {
          await adapterRef.detach();
        } else if (adapterRef && typeof adapterRef.shutdown === 'function') {
          /* 回退路径：老适配器没有 detach 就只有 shutdown。
             我们会把 adapter 标记成「附着模式」再调，避免它误关内核。 */
          if (typeof adapterRef.markAsAttached === 'function') adapterRef.markAsAttached();
          await adapterRef.shutdown();
        }
      } catch (_) { /* ignore */ }
      logger.info('LOOP', '会话未结束：保留内核与登录态，供下一门课复用', {
        stopReason: result.stopReason,
      });
    } else {
      try { await shutdownBrowser(adapterRef); } catch (_) { /* ignore */ }
      /* ★ 只有「自己管理 profile」时才允许删它。
         注入 adapter（自测 / 外部调用）意味着调用方不拥有真实 profile，
         这时候删掉 $TMPDIR/cx-learn-ephemeral/session 会把**正在使用的
         在线登录态**一起删掉 —— 实测风险：跑一次 --self-test 就能把
         用户刚扫的码作废。
         判据与开头创建 profile 的条件严格对称（见 run() 开头的
         `!(options && options.adapter)`）。 */
      const ownsProfile = !(options && options.adapter);
      if (ownsProfile) {
        try { cleanupEphemeralProfile(); } catch (_) { /* ignore */ }
      }
    }
  }

  if (machine) {
    result.stopReason = result.stopReason || machine.stopReason || 'unknown';
    result.ok = machine.stoppedNormally;
    result.sectionsCompleted = machine.counters.sectionsCompleted;
    result.sectionsSkipped = machine.counters.sectionsSkipped;
    result.quizzesAnswered = machine.counters.quizzesAnswered;
    result.dialogsDismissed = machine.counters.dialogsDismissed;
    /* ★ D-131（issue #2 复测第 2 条）：把 quizzesSaved / quizzesSkippedAi 也带到最外层。
       复测者只能看到 `[SUMMARY] 运行结束` 这一行，而 `chapterQuiz:"save"` 模式下
       「草稿存没存成」恰恰是他最关心的结果 —— 却只存在于 state.json 的 counters 里，
       收尾行没有。0.4.1 那轮他看到 quizzesSaved 缺失，只能靠 quizzesSkippedAi 反推。 */
    result.quizzesSaved = machine.counters.quizzesSaved || 0;
    result.quizzesSkippedAi = machine.counters.quizzesSkippedAi || 0;
    /* ★ D-083：独立测验小节「本来能答但红线挡了」的计数，单独上报，别混进 skipped 里看不出来。 */
    result.skippedQuizUnsupported = machine.counters.skippedQuizUnsupported || 0;
    /* ★ D-086（B）：语义化结论必须一路带到最外层。
       否则 CLI/界面还是只有 completed/skipped 两个数，用户照样读成「刷完了」。 */
    try {
      result.summary = machine.summary ? machine.summary() : null;
      result.suspectResult = !!machine.suspectResult;
      result.outcomes = (machine.outcomes || []).slice(-50);
      if (result.suspectResult) {
        result.ok = false;   /* 可疑轮次不许退出码/结论显示为成功 */
        result.suspectNote = '本轮没有真播任何一节，也没有可信的「早就完成」证据 —— 不能当作刷课成功';
      }
    } catch (_) { /* ignore */ }
  }
  result.elapsedMs = Date.now() - started;
  result.logs = logger.tail(40);
  logger.log('SUMMARY', result.ok ? 'INFO' : 'ERROR', '运行结束', {
    ok: result.ok, stopReason: result.stopReason,
    sectionsCompleted: result.sectionsCompleted, sectionsSkipped: result.sectionsSkipped,
    quizzesAnswered: result.quizzesAnswered, dialogsDismissed: result.dialogsDismissed,
    /* D-131：save 模式下「草稿存没存成」必须能在收尾行直接看到 */
    quizzesSaved: result.quizzesSaved, quizzesSkippedAi: result.quizzesSkippedAi,
    skippedQuizUnsupported: result.skippedQuizUnsupported || 0,
    /* ★ D-086：把语义分桶打到收尾行 —— 这是用户唯一一定会看的一行 */
    summary: result.summary || undefined,
    suspectResult: result.suspectResult || undefined,
    elapsedMs: result.elapsedMs
  });
  return result;
}

module.exports = {
  /* ★ D-104：这里原来写的是 `activeMachine,` —— **对象字面量在模块加载那一刻
     就把 null 拷进去了**，之后给变量赋值不会更新已导出的引用。
     所以「外部拿 activeMachine 永远是 null」不是巧合，是必然：
     它导出的是初始值，不是活变量。
     改用 getter 才是「活的」：谁读，就读当时的机器。
     用途举例：宿主进程收到停止请求时，要能拿到当前正在跑的那台机器。 */
  get activeMachine() { return activeMachine; },
  /* D-131：导出供表驱动测试钉住「通道坏 vs 页面不认识」的分类边界 */
  isCdpTransportError,
  run
};
