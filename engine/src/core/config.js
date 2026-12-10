/* ============================================================================
 * engine/src/core/config.js — CONFIG 默认值、深合并、参数校验、答案字母解析
 * ----------------------------------------------------------------------------
 * 由 engine/chaoxing-autolearn.js 按职责拆出（scripts/split-engine.cjs）。
 * 拆分只做搬运，逻辑与原文件等价；要改行为在本文件内改，并补对应测试。
 * ==========================================================================*/
'use strict';

const { FatalStop, path } = require('./base.js');

/* ============================================================================
 * 第 1 节 · CONFIG —— 全部可调参数集中于此（含所有随机延迟范围）
 * ==========================================================================*/
const CONFIG = {
  /* P4 模式开关：'current_chapter' 仅处理当前章节 | 'continue_chapters' 连续推进 */
  mode: 'current_chapter',
  maxSections: 20, // 连续推进模式：最多完整看完多少节即停（硬上限）

  course: {
    // 学习通「课程学习」页 URL（地址栏整串复制，含 courseId/clazzid/enc 等参数）。
    // 可被环境变量 CX_COURSE_URL 或 CLI --course-url / MCP 参数 courseUrl 覆盖。
    url: process.env.CX_COURSE_URL || ''
  },

  /* Chromium / CDP（路径 A） */
  chromium: {
    executablePath: process.env.CX_CHROMIUM || 'chromium',
    headless: true,
    // 持久化 profile：首次人工扫码/账密登录后，登录态在此目录复用（脚本不自动登录）
    profileDir: process.env.CX_PROFILE_DIR || '',
    /* --no-sandbox：NAS/Docker 容器普遍未启用非特权用户命名空间，Chrome 无 SUID 沙箱
       可用时必须显式关闭（本机 chrome-headless-shell 158 实测报 "No usable sandbox!"）

       --no-proxy-server：让浏览器直连，不走系统代理。
       2026-10-27 实测：Windows 上 Clash 开了系统代理（127.0.0.1:7897），
        Chrome/Edge 会把**所有**请求送进代理；访问超星这类国内站点走代理会导致
         · CSS 加载不完整 → 页面停在「裸页」（.default-login 圆角 0px、按钮 43px）
         · 二维码图片加载失败 → naturalWidth=0（主人看到的破图图标）
       加此参数后重载实测：CSS 4 个全 200、二维码 270x270 正常。
       Linux 容器（FNOS）本无系统代理，此参数无害。

       ★ 2026-10-29 起：静态部分集中在 buildChromiumArgs()，本数组只放
         「用户/环境追加」的参数，且会被去重合并（同名单值参数后者覆盖前者）。 */
    extraArgs: [
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-infobars',
      '--mute-audio',
      '--window-size=1366,900',
      '--no-proxy-server',
    ]
  },
  cdp: {
    host: '127.0.0.1',
    /* ★ 2026-10-29：端口改为「自动发现」。
       0 = 让 Chromium 自己挑空闲端口（--remote-debugging-port=0），
       启动后从 <profile>/DevToolsActivePort 读回真实端口。
       原因：FNOS 上 admin + 5 个用户实例共用写死的 9223，会互相抢端口；
       而且固定端口无法区分「浏览器还没起来」和「端口被别的进程占了」。
       仍可用 CX_CDP_PORT=<端口> 强制指定（调试/附着已有浏览器时用）。 */
    port: process.env.CX_CDP_PORT === undefined ? 0 : Number(process.env.CX_CDP_PORT || 0),
    attachTimeoutMs: 20000,
    navTimeoutMs: 30000,
    evalTimeoutMs: 15000
  },

  /* 视频判定：progress >= progressDoneRatio% 或 ended === true 视为自然结束 */
  video: {
    progressDoneRatio: 98.5,
    mute: true,
    /* D-066：播放倍速。**默认 1（不改）** —— 高倍速有被平台判异常的风险，
       由使用者自己按需调高（参考 ocsjs 的警告：过高可能导致学习记录清空/回退）。
       仅当 !=1 时才会真正写 playbackRate。 */
    playbackRate: 1,
  },

  /* 直播回放（D-026）：超星直播不是 <video>，播放器在独立标签页
     （live.chaoxing.com/courseLive/pclive → 内嵌 zhibo.chaoxing.com）。
     进度由播放器页面自己每 30s 打一次 saveTimePc 心跳、按**墙钟**累计，
     服务端每 5 分钟落一次 percentValue（实测）——所以引擎只需
     「把播放器页面开着并保持 playing 态」，然后轮询 liveinfo 的 percentValue。

     2026-11-16 实测：headless 里 HLS+MSE 的 currentTime 不推进
     （webkitVideoDecodedByteCount 恒 0，同浏览器的 mp4 却正常解码），
     但 paused=false 时心跳照样发、percentValue 照样涨（241s → 6.83%）。
     ⇒ 判定口径用服务端 percentValue，不用本地 currentTime。 */
  live: {
    donePercent: 90,          // 服务端 percentValue ≥ 90 视为完成（超星口径：达总时长 90%）
    pollMs: 60000,            // 轮询 liveinfo 的间隔（服务端 5 分钟才更新，1 分钟足够及时发现）
    startTimeoutMs: 60000,    // 等播放器页面出现 <video> 并进入 playing 的超时
    maxMs: 150 * 60 * 1000,   // 单条直播最多等 150 分钟（实测最长 59 分钟一条）
    keepAliveMs: 5000,        // 每次轮询时确认播放器仍在 playing 的等待
  },

  /* 拟人化节奏（所有随机范围集中在 CONFIG，便于统一调节与审计） */
  humanize: {
    clickDelayMs: [300, 1200],        // 每次点击/按键前随机延迟
    sectionCooldownMs: [8000, 15000], // 切换章节后的冷却时间
    quizThinkMs: [2000, 5000],        // 弹题作答前的"思考延迟"，不秒选
    longPauseEveryOps: [12, 20],      // 每隔 N 次操作插入一次长停顿（N 也随机）
    longPauseMs: [3000, 6000],        // 长停顿时长
    pollMs: [4000, 9000]              // 播放态轮询间隔（非固定周期，防机械画像）
  },

  /* 安全停止 */
  safety: {
    maxConsecutiveFailures: 3,        // 连续 N 次无法识别/关键失败 → 停止并输出诊断
    maxVideoConfirmTicks: 1200,       // 多视频节「已起播、等平台记账」的等待上限（D-056，防无限空等）
    /* ★ D-099：所有 `waiting:true` 的「有意等待」（等渲染稳定 / 等平台记账 / 节流窗口）
       共用这个上限。它不清零 failures，所以真失败照样会被 maxConsecutiveFailures 收口；
       它的作用只是防止「平台永不记账 → 无限空等」。 */
    maxWaitTicks: 900,
    maxLoadRetries: 6,                // 切节后等待新页面加载的探测次数
    maxNoVideoWaitTicks: 4,           // 新节迟迟无视频的等待轮数，超过按非视频任务点跳过
    maxRuntimeMs: 12 * 60 * 60 * 1000, // 单次运行时长兜底（12 小时，覆盖看完一整门课）
    /* ★ 2026-11-15 主人指令：解开章节测验限制，允许自动作答。
       但**默认只保存草稿，绝不提交**（提交=交卷，会产生真实成绩且不可撤回）。

       两个开关分开，避免「允许答」被误解成「允许交」：
         answerChapterQuiz      是否处理章节测验（默认 true）
         chapterQuizSubmitMode  'save'（默认，只点保存）| 'submit'（真提交）| 'none'（只填不点）

       ⚠ 'submit' 只应在主人明确要求时打开：章节测验计入成绩，交卷后不可重答。 */
    answerChapterQuiz: true,
    chapterQuizSubmitMode: 'save',
    /* 兼容旧字段（旧代码/旧配置里可能还在用）。true 时一律不处理章节测验，
       优先级高于 answerChapterQuiz。 */
    skipChapterQuiz: false,
    /* ★ 2026-10-30 主人指令：题目「识别不出来」不再停机，只忽略。
       同一弹层连续忽略到这一次数，才当作「本节没视频可看」切下一节，
       避免弹层永久遮挡导致无限空转。 */
    quizIgnoreMax: 12,
    /* ★ 2026-10-31 真机事故：3.4 播到 97.8%（755.4/772.2s）时播放器触发 ended，
       但超星任务点始终 not-done，目录 current 又被页面自己拉回上一节 →
       「播完 → 未确认 → 跟随外部 → 再点回来 → 再播完」，约 27 秒一轮死循环。
       连续这么多次仍未确认就停止本轮，避免无限重载（也避免风控画像）。
       设为 0 可关闭该保护。 */
    videoNotConfirmedMax: 3,
    /* ★ D-069：知识卡片清单/任务点的采集上限（毫秒）。
       超时**停机报错**（card_detect_timeout），不静默降级成「当单卡继续」——
       后者正是复测里 1.3 漏刷的形态。复测者建议 15s。 */
    cardDetectTimeoutMs: 15000,
    /* ★ D-073：切卡后的「视频消失」豁免窗口（毫秒）。
       换卡瞬间旧卡 DOM/frame 会被换掉，视频元素必然消失，不该计入失败（否则 3 次就 FATAL）。
       复测里 1.5 的 exit 2 就有这个成分。 */
    cardSwitchSettleMs: 8000,
    /* ★ D-081：切到一张「0 个目标类任务点」的卡（document/课件类）后，等多久就把它
       记为「已知不支持」并放行（不再让并集永久 fail-closed）。
       比 cardDetectTimeoutMs(15s) 短，避免空等。 */
    cardNoTargetSettleMs: 4000,
    /* ★ D-096：文档类任务点（PDF/PPT/书籍）的尝试次数与节流间隔。
       这两个值以前只写在 machine.js 里（`|| 5` / `|| 12000`），**CONFIG 里根本没有**，
       于是：填错不会报错、界面上改不到、validateConfig 也查不出来。
       gap 必须 > 平台记账延迟（实测滚到底后约 2s 变绿），所以默认 12s 是保守值；
       想让它更激进要自己承担「点了没生效就重点」的代价。 */
    docTaskMaxTries: 5,
    docTaskRetryGapMs: 12000,
    /* ★ D-074：本节「结不了论」的等待上限（毫秒）。
       复测 1.5：末卡（教学课件）0 个任务点 → doneNow 永远 false → 并集永远轮不到
       → 每拍都落进「没有目标视频」分支，1240 条 / 6 分 50 秒，只能等 12 小时兜底。
       超过此值即 stop('section_stuck')，宁可停也不空转。 */
    sectionStuckTimeoutMs: 180000,
    /* ★ D-126：本节只剩章节测验、但卷子还没挂载时的等待宽限（毫秒）。
       真机 11.3：卡片切过去后 work iframe 要几秒才渲染出题块，太早判定会
       在「页面刚切过去」的一瞬就报「够不着测验」并把整门课停下；不设上限则会空转。
       等满宽限仍没有入口 = 明确的「知道但做不到」，记 chapter-quiz-unreachable 交人工。 */
    quizReachableGraceMs: 45000,
    /* ★ D-077：判定「本节这一轮真的播过」的阈值（决定 completed 还是 skipped）。
       复测教训：只看「点过播放」会把「点一下推动加载、真播 0.2 秒」也算成播过，
       于是白占 maxSections 配额（一轮 3 节预算只兑现 1 节）。
       现在要求「实际推进 ≥ N 秒」或「最大进度 ≥ M%」才算 completed。 */
    completedMinPlayedSec: 30,
    completedMinProgressPct: 5,
    /* ★ D-078：本节连续 N 拍「结不了论」就主动保存诊断快照。
       空转是「没被检测到」的问题，不主动拍的话 --export-repro 导出的包是空的。 */
    proactiveSnapshotTicks: 3,
    /* ★ D-073：卡片采集失败时是否停机（默认 true）。
       设为 false 时仍不判本节完成（fail-closed），只是不停整轮。 */
    stopOnCardCollectFailed: true,
    /* ★ D-070：把「目标类任务点」显式化（复测者建议）。
       默认 ['video','audio'] —— **保持历史行为**（既有的 sectionVideosDone 就是只认 video/audio）。
       接答题后可在这里改成 ['video','quiz']，判据与连播/切节会自动跟随。 */
    targetKinds: ['video', 'audio'],
    /* ★ D-085：页内绿标的「反证门槛」。
       当①任务点带 ans-job-finished、②目录却说本节还有未完成任务（unfinish>0）、
       ③播放器进度低于本值时，判定绿标为假绿，不跳过、继续播。
       0-30 之间取值，默认 30：既能拦住这次的 0.3%~12%，又不会误伤 D-073
       那个「进节就 85.9%」的真·已看完案例（再推着播白搭 7 分 19 秒）。
       设成 0 等于关闭否决（退回 v0.3.14 行为）。 */
    greenVetoMinProgress: 30,
    /* 出问题（播完但超星不记账）时：暂停视频并保存快照（json + png）。
       stopOnSnapshot=true 则第一次就停，用于取证；默认 false，仍允许重试。 */
    snapshotOnProblem: true,
    stopOnSnapshot: false,
    fatalKeywords: ['人脸识别', '活体检测', '验证码', '安全验证', '滑块验证', '真人验证', '请完成验证', '刮开'],
    loginHostPattern: 'passport|login\\.|auth\\.'
  },

  /* 日志：console + 内存环形缓冲（可选文件） */
  log: { ringSize: 600, file: process.env.CX_LOG_FILE || null },

  /* 无头扫码登录：profile 无登录态时打开登录页二维码，周期截图 + 轮询跳转；
     用户手机「学习通」App 扫截图里的码即可，全程不接触账密、不自动填表 */
  login: {
    homeUrl: 'https://i.chaoxing.com/',
    loginUrl: 'https://passport2.chaoxing.com/login?fid=&newversion=true&refer=http%3A%2F%2Fi.chaoxing.com',
    // 登录成功的判定：URL 命中此正则且不在 passport/login 域（可配置以便对接其他站点/测试）
    successUrlPattern: 'chaoxing\\.com',
    shotDir: process.env.CX_LOGIN_SHOT_DIR || path.join(__dirname, '.login'),
    timeoutMs: 10 * 60 * 1000, // 扫码窗口 10 分钟，二维码过期自动刷新
    pollMs: 2500,
    reloadEveryMs: 60000,
    /* 一次性登录（默认开启）：每次任务使用独立的临时 profile，任务结束即删除，
       下一次必须重新扫码。关闭后回退为「扫码一次长期复用」。 */
    ephemeral: process.env.CX_EPHEMERAL_LOGIN !== '0',
  },

  /* 超星风控检测页：账号多端登录 / 异常操作时被导航到 detect.chaoxing.com。
     该页 JS 会陷入死循环，导致 renderer 不再响应任何 CDP 指令（Page.enable 超时）。
     引擎必须识别并丢弃这样的 target，而不是复用它。 */
  detect: {
    // 命中任一即判定为风控检测页
    urlPattern: 'detect\\.chaoxing\\.com|/api/monitor_temp|[?&]mes=',
    // 检测页上的异常提示关键词（用于日志提示）
    messagePattern: '多终端登录|异常学习|异常操作|请尽快修改密码',
    // 新建 target 失败时的回退：是否允许附着到已有 target（会做探活）
    allowAttachFallback: true,
    /* ★ 2026-10-28 主人要求：命中风控后不立即放弃，先等 30 秒再刷新重试；
       最多重试 2 次，仍失败才真正停止（并在日志里写明原因）。
       依据：实测「手机端退出登录」后风控会自行解除，等一会儿刷新通常能继续。 */
    retryWaitMs: 30000,      // 每次重试前等待时长（30 秒）
    maxRetries: 2,           // 最多重试次数（2 次 → 共尝试 3 轮）
    retryJitterMs: 5000      // 等待时长随机浮动，避免固定节奏被识别
  },

  /* AI 答题策略（契约 docs/AI-ANSWER-FRAMEWORK.md §3）：默认关、默认只观察不点选。
     三级开关逐级放开：enabled=false（完全不调模型）→ enabled=true,dryRun=true
     （调模型算答案并写审计，**记分页一个选项都不点、不保存、不提交**）
     → enabled=true,dryRun=false（按 AI 点选）。
     ★ D-100：dryRun 原来只写进日志、不拦点击（还会退化成「盲点第一个」），
       现已在 machine 里真正落实；非记分的随堂弹层不在其内（不点会挡住播放）。 */
  ai: {
    enabled: false,        // 总开关，默认关
    /* ★ D-124（2026-12-09 真机前夜）：dryRun/vision 必须能被**环境变量**覆盖。
       插件 index.js 的 buildSpawnEnv 明确注入了 CX_AI_DRYRUN / CX_AI_VISION
       （"一字不差按框架 §4.2"），但引擎侧从来没读过这两个变量 ——
       cfg.ai.dryRun 恒为默认 true，而 machine.js 里 `dryRun && isWorkPage`
       会把作业页的所有点选全部拦掉：「选择器改对了，题还是一道都不点」。
       口径：
         CX_AI_DRYRUN=0 → dryRun=false（真作答）；='1' 或缺省 → 保持 true（干跑）
         CX_AI_VISION=0 → 不发截图；='1' 或缺省 → 保持 true */
    dryRun: process.env.CX_AI_DRYRUN === '0' ? false : true,
    provider: 'host',      // 'host' | 'openai'
    model: '',             // 空 = 用宿主默认模型
    vision: process.env.CX_AI_VISION === '0' ? false : true,
    timeoutMs: 20000,
    maxRetries: 2,
    minLetters: 1,         // 解析约束：只接受单个字母
  },

  /* MCP 工具注册 */
  mcp: { serverName: 'cx', toolName: 'cx_learn' }
};

/** 深合并（覆盖值优先；数组整体替换）；返回全新对象，不改默认 CONFIG。 */
function mergeConfig(base, patch) {
  const out = JSON.parse(JSON.stringify(base));
  const deep = (dst, src) => {
    for (const k of Object.keys(src || {})) {
      const v = src[k];
      if (v === undefined) continue;
      if (v && typeof v === 'object' && !Array.isArray(v) && dst[k] && typeof dst[k] === 'object' && !Array.isArray(dst[k])) deep(dst[k], v);
      else dst[k] = v;
    }
  };
  deep(out, patch || {});
  return out;
}

/**
 * 从模型回复里解析出选项字母索引（0 基），解析不出返回 -1。
 *
 * 直接 match(/[A-Z]/) 不可靠：模型若回 "The answer is A" 或 "选 B"，
 * 首个大写字母会是 T / 杂音。按三档取：
 *   1. 「答案/正确/选/answer/is」等提示词后面的字母
 *   2. 独立的选项字母（前后不是字母数字），如 "B. 1950年"
 *   3. 兜底：正文里第一个 A-Z
 */
function parseAnswerLetter(text, optCount) {
  const maxIdx = (optCount || 4) - 1;
  const s = String(text || '');
  if (!s) return -1;
  const clamp = function (ch) {
    const i = ch.toUpperCase().charCodeAt(0) - 65;
    return i >= 0 && i <= maxIdx ? i : -1;
  };
  const m1 = s.match(/(?:答案|正确(?:答案|选项)?|选择|选|answer|correct|option|is)\s*[:：是为]?\s*\**\s*([A-H])/i);
  if (m1) { const i = clamp(m1[1]); if (i >= 0) return i; }
  const m2 = s.match(/(?:^|[^A-Za-z0-9])([A-H])(?=$|[^A-Za-z0-9])/);
  if (m2) { const i = clamp(m2[1]); if (i >= 0) return i; }
  const m3 = s.toUpperCase().match(/[A-Z]/);
  if (m3) { const i = m3[0].charCodeAt(0) - 65; if (i >= 0 && i <= maxIdx) return i; }
  return -1;
}

/** 启动前配置校验：非法配置直接致命停止，不进入浏览器流程。 */
function validateConfig(cfg) {
  const errs = [];
  if (['current_chapter', 'continue_chapters'].indexOf(cfg.mode) < 0) errs.push('mode 必须是 current_chapter | continue_chapters');
  if (!(Number(cfg.maxSections) >= 1)) errs.push('maxSections 必须 >= 1');
  const ranges = [
    ['clickDelayMs', cfg.humanize.clickDelayMs], ['sectionCooldownMs', cfg.humanize.sectionCooldownMs],
    ['quizThinkMs', cfg.humanize.quizThinkMs], ['longPauseMs', cfg.humanize.longPauseMs], ['pollMs', cfg.humanize.pollMs]
  ];
  for (const [name, r] of ranges) {
    if (!Array.isArray(r) || r.length !== 2 || !(r[0] >= 0 && r[1] >= r[0])) errs.push('humanize.' + name + ' 必须是 [min,max] 且 min<=max');
  }
  if (!(cfg.video.progressDoneRatio >= 90 && cfg.video.progressDoneRatio <= 100)) errs.push('video.progressDoneRatio 应在 90-100 之间');
  if (!(cfg.video.playbackRate >= 0.25 && cfg.video.playbackRate <= 4)) errs.push('video.playbackRate 应在 0.25-4 之间（默认 1）');
  if (!(cfg.safety.greenVetoMinProgress >= 0 && cfg.safety.greenVetoMinProgress <= 30)) errs.push('safety.greenVetoMinProgress 应在 0-30 之间（0 = 关闭假绿否决）');
  /* ★ D-096：这两个值原来只活在 machine.js 的 `|| 默认值` 里，填错静默回退。
     现在声明进 CONFIG，并在这里校验 —— 填错了要立刻报，不许悄悄用默认值。 */
  if (!(Number(cfg.safety.docTaskMaxTries) >= 1 && Number(cfg.safety.docTaskMaxTries) <= 20)) errs.push('safety.docTaskMaxTries 应在 1-20 之间');
  if (!(Number(cfg.safety.docTaskRetryGapMs) >= 1000 && Number(cfg.safety.docTaskRetryGapMs) <= 600000)) errs.push('safety.docTaskRetryGapMs 应在 1000-600000 毫秒之间（小于平台记账延迟会白点）');
  /* ★ D-099：等待上限必须可校验 —— 配成 0 或负数会让「有意等待」立刻判超时，
     配得过大（>20 万拍）则等于没有上限，防呆名存实亡。 */
  if (!(Number(cfg.safety.maxWaitTicks) >= 10 && Number(cfg.safety.maxWaitTicks) <= 200000)) errs.push('safety.maxWaitTicks 应在 10-200000 之间（太小会误杀正常等待，太大等于没有上限）');
  /* ★ D-126：测验挂载宽限同样必须可校验 —— 0/负数等于「一进来就判够不着」，
     真机会在 iframe 还没渲染完时就把整门课停掉；配得过大则空转几十秒白等。 */
  if (!(Number(cfg.safety.quizReachableGraceMs) >= 1000 && Number(cfg.safety.quizReachableGraceMs) <= 600000)) errs.push('safety.quizReachableGraceMs 应在 1000-600000 毫秒之间（太小会在卷子还没挂载时误判不可达，太大等于空转）');
  if (errs.length) throw new FatalStop('CONFIG_INVALID', errs.join('; '));
}

module.exports = {
  CONFIG,
  mergeConfig,
  parseAnswerLetter,
  validateConfig
};

