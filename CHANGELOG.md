# Changelog

## [0.5.1] — 2026-12-19（D-133：待处理题目展示题面截图（明文），不再只有密文）

「待处理题目」面板此前直接显示 `question_detected` 事件里的 DOM 文本；超星章节测验的
题面是 `font-cxsecret` 加密字体渲染的，**DOM 文本是密文，只有截图才是明文**——
面板显示的「中惻特色…」就是这样来的，使用者没法核对。

### 改法

- `engine/src/learn/machine.js`：`emitDetectedQuestions` 接受 `meta.shots`（每块题面截图，
  base64 PNG）；保存到 `<STATE>/question-shots/<事件id>.png`，事件里写 `shot` 文件名
  （事件 id 与 `questionEventId(kind, question, options)` 同源，面板按 id 取图）。
- `handleQuiz` 跳过/人工分支：发事件前逐题块 `captureQuizBlock` 截图（失败的块留空，
  不影响其余题）。
- `index.js`：新增 `GET /api/cx-learn/questions/:id/shot` 返回该 PNG（id 白名单校验；
  无图 404）。
- `client.js`：面板里有 `shot` 的题目显示**题面截图（明文）**；旧记录没有 shot 才退回
  文本，并注明「DOM 文本为超星加密字体密文」。
- 测试：新增 `engine/d133-question-shot.test.cjs`（11 项）；CI 全量 **99** 个测试文件。

## [0.5.0] — 2026-12-18（D-132：补时长 / 补次数 —— 两个独立模式）

新增「补时长」「补次数」两个独立模式，**不进 `run()`**（`chaoxing-autolearn.js` 早分发
`--add-duration=<分钟>` / `--add-count=<次数>`，跑完 `process.exit`），与现有看课流程互不影响。
UI 在「开始」标签新增一张卡片；端点 `POST /api/cx-learn/topup-start`（先过登录态预检）。

### 平台怎么计时（三个独立实现互相印证 + 真机四轮验证）

- 阅读时长不是墙钟：**页面每 30 秒一次 `ac_mark` 签名心跳**（`MD5(按 key 升序拼值 + 盐)`），
  心跳里 `h` 是**阅读高度**（满分 `页数×100`，按时间线性推进、满后抖动），
  `ext._from_ = courseId_clazzId_uid_enc`。纯停在页面不涨。
- 真机数字（制造自动化技术-研究生 `254618566`，8 节全是课件、无视频）：

  | 哪天 | 做了什么 | 「阅读」 | 增量 |
  |---|---|---|---|
  | 12-14 | 四轮混合（点课件 / 滚 / 心跳） | 3.4 → 19.5 | +16.1 |
  | 12-15 | **纯停留 60 分钟**（什么都不做） | 19.5 → 23.2 | **+3.7** |
  | 12-16 | 心跳 60 分钟（`h` 线性 + `fromToken`） | 23.2 → 95.3 | **+72.1** |
  | 12-17 | 心跳 205 分钟 | 95.3 → 300.0 | **+204.7** |

- 补次数：真实访问章节页，页面自己的 JS 触发 `studentstudyAjax` → 响应里的 `setlog` 脚本，每次 +1。
- 探针 `scripts/probe-read-minutes.cjs`：`mooc-ans/api/work?type=read` 页面读平台「阅读总时长」
  （**次日更新**——当日验不出来，只能次日看）。

### 实现（`engine/src/learn/topup.js`）

- `addDuration`：视频优先（强制 1x）→ 无视频走文档路径（`dwellOnDocs`：真鼠标点开课件、
  阅读器渲染校验 + 截图取证、签名心跳 s=1/2/0、`h` 按秒线性推进）。
- `addCount`：逐节打开，够次数就停。
- `dwellPure`（`--dwell-minutes`）：对照实验用的「纯停留」，只挂着什么都不做。
- `machine.js` 导出 `createSectionState`（纯追加）；`fromToken` 从当前页 URL 解析
  `courseId` / `clazzid` / `enc`。
- 测试：`engine/topup.test.cjs`、`scripts/ui-topup.test.cjs`；CI 全量 **98** 个测试文件。

## [0.4.2] — 2026-12-11（issue #2 复测：AI 通道在 DSH 0.2.1 上 100% 失败）

复测方在 DSH **0.2.1-rc.5** 上跑 0.4.1：整轮 0 完成，32 次 AI 调用 32 次
`AI_TRANSPORT_ERROR`，耗时恒定 ~2.45s，而日志里 `model:""` 让人误判成空配置问题。

根因是 `askViaSession` 直接调 `sc.wait(...)`，而 `wait` 是 **DSH 0.2.2 才加的**
sessionController 方法 —— 0.2.1-rc.5 上是裸 TypeError，被 catch 包成 503，引擎
记成 `AI_TRANSPORT_ERROR`。`/ai-selftest` 在同一处崩溃，佐证了这一点。

### D-131：AI 通道能力探测 + follow 回退

- `askViaSession` 先探测能力：有 `wait` 走原路（0.2.2+ 行为完全不变）；
  无 `wait` 退到 `prompt` + `follow`；两者都无才抛 `SESSION_API_UNSUPPORTED`，
  错误信息里列出**实际可用/缺失的方法**，不再是裸 TypeError。
- `follow` 回退按 0.2.2-rc.5 源码语义实现：opening 快照 + 增量帧，records 形状
  `{type:'event', event}` 与 `extractAssistantText` 一致，复用同一套提取。
  `maxMessages` 默认 50 盖不住答题会话的累积消息，放宽到 400。
- 两条实测踩坑（都写进了注释）：`await iter.return()` 在生成器挂起时**永不 settle**，
  事件循环被清空 → 进程静默 exit 0；收束定时器既不能 `unref`（承重），也必须在
  提前退出时清掉（否则把事件循环吊住 120s）。
- `llmErrCode` 不再把能力/运行时错误塌缩成 `LLM_ERROR`，`SESSION_API_UNSUPPORTED`
  与 `SESSION_FOLLOW_FAILED` 原样透出。

### 可行动的错误信息

- 引擎 `decide()` / `decideBatch()` 带出上游 `error`（截断 300）与 `upstreamCode`，
  不再吞掉 503 的 body。顺带解释了那个「恒定 2.45s」：`maxRetries:2` 的 3 次尝试
  + 退避（800+1600ms），路由本身 15ms。
- `resolveRoute` 记录探测过程，`/ask` 的 `LLM_UNAVAILABLE` 现在会说明是
  「没有 listProviders 方法 / 返回空列表 / 抛错」中的哪一种。

### D-085 与 D-120 互相抵消（7 节视频一帧没播）

复测现场：D-085 判「页内绿标与目录矛盾 → 继续播」，6 秒后 D-120 判「只剩测验 →
先去做测验」并抢走播放，本节以 `played:false` 结算。两条守卫用的是**不同口径**
（`_sectionPendingVideos` 看页内 `finished`，D-085 看目录 + 进度），谁后执行谁赢。

**先试过削弱 D-085，已撤销**：按「未完成的非媒体任务点数 ≥ 目录 unfinish 就不否决」
改了一版，全量测试当场撞红 `d085-green-veto` 5 项 —— D-085 的真机事故原型
（video 绿 + document 未完成 + unfinish=1 + 进度 3.4%）与该现场**数据形状完全一样**，
这条规则分不开「账记在测验上」和「账记在视频上」，只会撤掉一次真机事故换来的保护。
撤销过程留档在 `judge.js`，并加 `d131-green-veto.test.cjs` 作反向守卫。

**改为 D-120 让位**：媒体被 D-085 否决时，`_chapterQuizStep` 让位，先把视频播掉。
收敛性：否决只在进度 < `greenVetoMinProgress`（默认 30%）时成立，越线后自动恢复
—— 代价只是「宁可多播一次」。这版**不是判定哪条守卫对**。

### 其它

- 截图 `frame 执行上下文未就绪` 时重试一次（先确认帧是否还在，等 700ms 让
  `Runtime.executionContextCreated` 重建映射）；帧真没了则明确打日志放弃。
  **未做**：frameId 真正失效时重新探针找 frame。
- CDP 通道故障与「页面不认识」分开：`isCdpTransportError()` 单独计数（不进
  `machine.failures`）、先 `attachTarget` 重连一次、到上限报 `CDP_TIMEOUT` 而非
  `UNRECOGNIZED_PAGE`，诊断里明确写「这是通道故障，不是页面不认识」。
- `[SUMMARY]` 补 `quizzesSaved` / `quizzesSkippedAi`。
- 新增 4 个测试文件（`d131-follow-fallback` / `d131-green-veto` / `d131-quiz-yield`
  / `d131-cdp-classify`），CI 声明的测试文件数 92 → 96。

### 未验证（诚实留档）

- **follow 回退未在 0.2.1-rc.5 真机实测**：本机是 0.2.2-rc.5（有 `wait`）。用假
  `follow` 做了表驱动测试、覆盖四种帧形状，但真机行为需复测确认。
- 本机超星账号已无剩余课程，无法真机验证。
- `askAIBatch` 批量降级路径本轮仍走不到（AI 通道修好之前）。

## [0.4.1] — 2026-12-09（AI 答题链路：真机校准 + issue #2 收口）

主线是 issue #2「章节测验（AI 答题）结构性不可达」的收口与真机校准。三条根因
（并集出口绕过 `greenEarly`、并集不看测验、测验处理只留 `playedEnough` 一个入口）
在 D-120 已修，这一版补齐的是**守卫、观测与证据**：真机上把 11.3 的形状采回来，
固化成回放场景；并修掉 `chapterQuiz` 打开后会立刻撞上的两处 AI 通道问题。

### D-126 / D-129 / D-130：离线回放 + 真机校准 + AI 通道判定统一

**D-126：章节主流程离线回放（`engine/chapter-flow.test.cjs`）**

跑 `tick()`、真 handler、`advanceSection()`、`stop()`，只在 5 个边界替身
（`gatherState` / `_readCardsInfo` / `clickFound` / `waitLoad` + `captureQuizBlock` / `askAI`）。
场景存在 `engine/fixtures/chapter-flow/incident-scenarios.json`，每条对应一次真机事故。
`npm run test:chapter` 跑全量（现 18 个），`npm run replay <id>` 单跑并打印每拍输入与
实际 outcome。用法见 `docs/CHAPTER-REPLAY.md`。

**D-129：真机校准 11.3，推翻「容器 class 不可信」的判断**

接主人在跑的插件内核（`~/.dsh/cx-learn/session.json` 的 `port`）做只读扫描：不播放、
不答题、不提交，状态目录走临时目录。11.3 的真实形状是 5 个任务点交错：

| # | 容器 class | 模块 | 播放器 |
|---|---|---|---|
| 0 | `ans-job-finished` | pdf | — |
| 1 | 仅 `videoContainer` | video | `duration=null, readyState=0` |
| 2 | 仅 `ans-attach-ct` | pdf | — |
| 3 | 仅 `videoContainer` | video | `duration=null` |
| 4 | `ans-attach-ct` + `aria-label=任务点未完成` | work（测验） | — |

目录徽标口径：52 节里 51 节徽标为空，只有 11.3 是「1」——容器算出 4 个未完成，与
服务端的 1 矛盾。**一度据此判断「要对空壳视频反复起播、应改用目录徽标当第一权威」，
被回放推翻**：把 `work` 模块按实际存在建模后，引擎走的正是正确路径（测验作答 → 存
草稿 → `quiz-all-answered` 结算 → 切节），`clicks` 里没有 `videoToggle`。上一轮的结论
错在 fixture 漏建了测验模块，不是引擎缺陷。**故不改 D-085 的容器判据**。

**D-130：`/api/cx-learn/ask` 与 `/ai-selftest` 判定不一致**

默认配置 `{provider:"host", model:""}` 下 `/ai-selftest` 通（回「收到」2175ms），
`/ask` 恒返回 `LLM_UNAVAILABLE: provider/model 未配置`。根因是 `doStream` 内部已调
`resolveRoute` 自动解析空配置，而 `handleAsk` 在它前面多加了 `if (!provider || !model) throw`。
删掉该前置判据，解析失败交给 `doStream`；响应体补 `provider` 与**实际解析出的** `model`
（原来留空时回空串，日志 `model:""` 无从排查）。引擎子进程走 `/llm-ask`（`channel=session`
不校验 provider/model），故实际运行不受影响 —— 但任何拿 `/ask` 测连接的地方都会误报。

### 回放新增场景（18 → 18，本轮 +2）

- `d129-shell-video-is-not-a-pending-task` —— 真机 11.3 形状：5 任务点交错、两个
  video 未加载，目录只报 1 个待办 → 必须去处理测验，不许点空壳视频
- `d120-issue2-green-at-88-cannot-cut-quiz-card` —— issue #2 真机序列：视频 88% 标绿
  + 测验卡未做 → 并集不许判全绿，必须先去开测验；三拍钉住
  `PLAYING` → `CHAPTER_QUIZ_OPENED` → `quiz-all-answered`

### 守卫与变异

- `M124`：已挂载测验不再被处理 → 掉到视频分支点空壳播放器 → `d129` 应红
- `M125`：并集不再看「测验还没作答」→ issue #2 根因 2 → 应红
- `M126`：并集出口不再尊重 `greenEarly` → issue #2 根因 1 → 应红

⚠️ **诚实记录一个反直觉结果**：单独拆 `M125` 时 `d120` 场景**仍绿**。查日志确认并集门
确实被走到，但 `D-124` 的「页面内嵌卷子」分支是第二条保险，单点失效不漏。**两道门
同时拆**（回到 issue #2 原始状态）才变红。这是刻意保留的冗余，不是漏测。

### 验证

- 全量 92 个测试文件全过（971.2s）；`chapter-check` 18/18；`lessons-check` / `check-wiring`
  / `check-selectors` / `release-guard` 全过；`git diff --check` 干净
- `--scope=d120` 变异捕获 10/10
- **本地测不出来、需要真机确认的**（已写入 issue #2 请复测者验证）：`[QUIZTAB]` 是否真
  产出日志、`quizzesSaved > 0`、88% 标绿的真实时序、`/llm-ask` 端到端往返、vision 截图
  是否生效、`askAIBatch` 格式抖动后的逐题降级、以及「视频已绿但一节没播」的节

## [未发布] — 2026-12-09（D-126 章节主流程离线回放）

### D-127 / D-128：把文档与非媒体出口也收进同一个决策点

D-126 立起了共享出口，但**视频、文档、非媒体三条出口仍各自 `return`**，于是
「视频刚播完先去开测验标签」这类顺序问题照样只能靠读代码发现。这一轮把剩下的
出口也迁进来，并顺手让新回放暴露的两处旧账现形。

**D-127：文档/非媒体走同一入口**

- `_resolveSectionHandoff()` 现在同时处理「有结算理由」与「只有待办任务点」两种调用：
  进节即绿（`media-ready`）、播完（`played-here`）、卡片并集就绪、无目标媒体的课件卡
  （`no-target-card`）全部走它；`_ensureDocTasksDone(st, sec)` 接受预算好的任务点清单，
  同拍不再重复探测。
- 顺序按执行固定：**文档债 → 旧「播完」出口的测验/并集 → 结算**。视频刚播完时
  先补齐本节文档，再打开测验标签（回放 `played-video-checks-documents-before-quiz-tab`）；
  进节即绿那条路径本来就在入口前问过卡片并集，这里只补文档与结算。
- 页面内嵌卷子（无标签）也先过文档闸门，不再因为题块先挂载就抢跑结算
  （`inline-quiz-leaves-pending-document-first`）。
- 目录点击失败后不再从答题去重分支重进：`_outcomeRecorded` 保存**首次结算理由**，
  下一拍在风控/登录/人工验证检查之后直接重试导航，避免重复保存与重复记账
  （`quiz-navigation-retry-keeps-saved-result`）。

**D-128：用本节任务点解释本节待办数**

切节瞬间 cards iframe 可能还挂着上一节的 `quiz` 任务点。旧 `_quizOnlyRemainder()`
不看归属，于是「上一节残留的测验标签」会恰好解释掉本节的 `unfinish`，
把本节真正没读完的 PDF 放过去（回放 `stale-quiz-label-cannot-explain-document-debt`，
实测 `skipped:1` + 直接切节）。

- 判据搬进 `section-decision.js#quizOnlyRemainder()`（纯函数，好被回放与变异盯住），
  先按 `chapterId` 过滤任务点，全部来自其他节时返回 `inventory-from-other-section`；
  整份清单都没有节 ID 时沿用旧探针的兼容口径。
- `machine.js` 里的同名方法退化成取数（本节目录项 + 任务点清单），判据不再有两份。

**验证**

- 章节回放 16 个场景（新增 5 个），本机 ≈0.08 秒；`node scripts/chapter-check.cjs`。
- 全量 92 个测试文件 + 引擎 `--self-test` 通过；`lessons-check` / `check-wiring` /
  `check-selectors` / `release-guard` 通过。
- 变异：新增 `M122`（导航重试）、`M123`（节归属过滤）；`M96`/`M97` 锚点跟着判据
  迁到 `section-decision.js`，注入后仍全部变红。


### D-126：让「改一个 bug 冒出另一个」在秒级被发现

主人问：为什么每次改 bug 像东墙补西墙。根因不是某处写错，而是视频路径、卡片并集、
测验跳过、文档任务点**各自都能判定「本节结束」并直接 return**，
而当时的测试把 `advanceSection` 打桩、用正则断言源码 —— 只能证明「代码里有这句话」，
证明不了「它在真实调用链里轮得到」。顺序问题从来没被执行验证过。

**新增**

- `engine/src/learn/section-decision.js`：纯函数 `decideSectionHandoff()`（5 条规则：
  卷子已挂载→作答 / 有入口→打开 / 宽限内→等待 / 超宽限→交人工 / 否则→结算）
  与 `savedQuizResult()`。
- `engine/chapter-flow.test.cjs` + `engine/fixtures/chapter-flow/incident-scenarios.json`：
  真 `tick()` 回放，只在 5 个边界换替身（`gatherState` / `_readCardsInfo` / `clickFound` /
  `waitLoad`+`captureQuizBlock` / `askAI`）+ 假时钟。**加场景不用改代码**，只加 JSON。
- `scripts/chapter-check.cjs`（全量，≈0.1 秒）、`scripts/replay-chapter.cjs`（单场景）、
  `docs/CHAPTER-REPLAY.md`（使用方法）。
- `npm run test:chapter` / `npm run replay -- <场景ID>`；CI 增加「章节主流程离线回放」一步。

**顺带修掉的两个真 bug（回放跑出来的）**

1. `_quizFilledFor`（防重复的交互标记）被切节闸门当成「测验已答完」的证据 →
   答 1/2 也报 `quiz-all-answered`、`completed:0` 却报 `toc_end_reached`。
   现在「防重复标记」与「本节实测答题结果」(`this._quizResult`) 彻底分开，
   完成判据只看题目覆盖度（`answered === total`）。
2. `WAIT_QUIZ_MOUNT` 原来只是普通「无进展」，会先撞 `maxConsecutiveFailures*3` 停机，
   45 秒挂载宽限根本走不到。现在登记 `waiting:true`（走 `maxWaitTicks`），
   等满后的结论落 `chapter-quiz-unreachable`，停机原因 `toc_end_quiz_unreachable`
   （明确「知道但做不到，留给人工」，而不是「这门课跑完了」）。
   新增配置 `safety.quizReachableGraceMs`（默认 45000，带范围校验）。

**场景（7 个，全部真机事故形状）**：部分保存 / 干跑 / 全答完 /
并集不许切播放中视频（D-069+D-120 组合）/ 卷子后挂载 / 宽限超时交人工 /
导航重试只记一次账。

---

## [未发布] — 2026-12-07（D-120 / D-121 / D-122）

### D-122：多选题真作答 + 章节测验的真实位置（真机 11.3）

主人两次纠正我：「测试和视频在同一页上，就在最下面」。

| # | 缺陷 | 后果 |
|---|---|---|
| 1 | 题型只有 `judge`/`single` 两档 | 18 题里的 **6 道【多选题】**被当单选，只点一个选项 |
| 2 | 批量分支对多选整块 `return` 丢弃 | 多选题**永远留空**，草稿等于空白卷 |
| 3 | 多选走 `askAI`（单下标契约） | 就算不丢弃也只能点一个，必然是错的 |

**修法**
- `quizScan()` 题型三分类，`【多选题】/多项选择/多选题/（多选）` → `multi`（**多选最先判**）
- 批量分支：多选答案存 `batchMulti[blockIndex]=indexList`，不再丢弃
- 单题分支：`kind==='multi'` 独立走 `askAIBatch({type:'multi'})` 拿 `indexList`
  —— `batchSize` 默认 1 时 `batchOn=false`，多选必须自己补这条通道
- 点击：多选按 `indexList` 逐个点，单选/判断仍只点一个；任一次点击失败整题作废

**真机结构（写进 DECISIONS，别再猜）**：章节测验不在标签页、也不在「作业」列表（那里只有 1 份「结课论文」），
而是知识点页底部 `top=2676` 处的内嵌 work iframe
（`ananas/modules/work/index.html` → `work/doHomeWorkNew?workAnswerId=…`，
`.newTestTitle`「章节测验 待完成」、`.ceyan_name`「题量:18 满分:100.0」、`暂时保存`/`btnBlueSubmit()`）。
`tabPresent:false` 只说明「没有标签」，**不等于「没有入口」**。

**安全线未动**：`chapterQuizSubmitMode` 默认 `save`；有题没答成时放弃交卷（D-037）；
多选无答案时一个选项都不点。主人规则：「无论什么题，都在没有绝对命令下只保存」。

验证：`d122` **18 项全通过**；变异 M109–M112 **4/4 捕获**；`d119/d120/d085/d086/d101/d110` 全绿。

### D-121：未完成标签的归属、「想答但没入口」不许空转（真机 11.3 现场）

在 11.3 真机验证 D-120 时，主人当场看到**后台反复播放一个早已播完的视频**。查清了：

| # | 缺陷 | 后果 |
|---|---|---|
| 1 | `pageGreenVetoed` 把「整节未完成数」算到视频头上 | 11.3 的 `unfinish=1` 其实是**测验**，视频被冤枉 → 无限重播 |
| 2 | 并集拦住却换不来动作 | D-120 让并集看见测验后，没入口的节变成「拦住→重播→再拦住」死循环 |

**修法**
- `mediaUnfinishedByServer()`：否决前先问**服务端把「未完成」标在谁身上**。
  标签在媒体上 → 否决（D-085 保留）；**一个标签都没有** → 仍否决（不弱化旧防线）；
  标签全在非媒体任务点上 → 不否决（视频被冤枉）
- `_quizReachable()`：有「章节测验」标签、或还有卡片没采完 → 才拦住并集；
  两者都没有 → 不拦、不猜、不假装处理过
- 收尾理由新增 `chapter-quiz-unreachable`，并在 `evidence.classifyOutcome` 登记为**已知边界**
  （与 `chapter-quiz-skipped` 同档）—— 「按策略不答」与「想答但没入口」必须能分开

**真机硬结论**
- D-120 的触发点**确实到达了 11.3**（`[QUIZTAB]` 有决策行）—— Issue #2 的「走不到」已修复
- 但这一节**页面上没有测验入口**：`tabPresent:false`、DOM 无「测验」二字、只有 1 张卡
- AI 通道 `AI_TRANSPORT_ERROR`（~17s 超时）→ 每题都按 D-038 留空，
  **未提交、未存草稿、未点任何选项**

**测试**：`d085` G9 + `d120` G11/G12（共 51 项）；变异 **M106–M108**，连同 M101–M105 共 **8/8 捕获**。

**未做**：测验入口的发现与作答（需要「去课程测验/作业列表按章名匹配」这条新路径），
AI 通道超时未排查。
### D-120 / Issue #2

### 主题：章节测验「走得到」—— 并集要看得见测验，出口要让给 greenEarly，只剩测验时主动去做

GitHub [Issue #2](https://github.com/forgotfish/dsh-cx-learn/issues/2)（xlx924 2026-12-04）：
`chapterQuiz:"submit"` + `ai.enabled:true` 跑两轮 22 节，章节测验**一次没被处理**，
`[QUIZTAB]` 0 行、三个答题计数全 0。他给的三条诊断与代码指针逐条属实。

| # | 缺陷 | 后果 |
|---|---|---|
| 1 | 并集出口排在 `greenEarly` 之前 | 平台 88% 标绿就结算 → 后 12% 从未播放 |
| 2 | 并集不看测验（测验卡 media=0/finished=0） | 「视频绿 + 测验没做」被判「全绿」 |
| 3 | `maybeHandleChapterQuiz` 只在 `playedEnough` 分支 | 没播到判定线的节永远走不到答题 |

**修法**
- `_videoGreenEarly()` 抽成方法（两个调用方），`_trySettleByUnion` 先问它 → 不再抢在守卫之前结算
- `_cardsUnionDone()` 认未作答的测验卡 → 不许判全绿
- 新增 `_chapterQuizStep()`：本节只剩测验时**在视频路径之前**主动开测验作答
  （四条判据：要作答 / 服务端确有未完成测验 / 没有未播媒体 / 文档欠账能被「只剩测验」解释）
- `_quizAnswering()` 收敛「要不要答」这一个判据：**没配 AI 的 save/submit 等价 skip**（D-038），
  避免「闸门拦住 + 测验不答」的死锁
- D-119 的「只剩测验不滚文档」改成**与模式无关**（原来 save/submit 下照旧白烧 5 轮 ≈70s
  再以 `doc_task_unfinished` 停掉整门课）

**测试**：`engine/d120-chapter-quiz-reachability.test.cjs` **51 项**（12 组，含真机 11.3 形状）；
`d119` 从 41 项扩到 **62 项**（G9 改为「模式 × 有无 AI」矩阵）；变异 **M101–M105 = 5/5 捕获**。

**没做的**：真实机器上「AI 答题」这条链仍未端到端跑过（需要一门还有未做测验的课 + 真的 AI 通道）。
本轮只保证「结构上走得到」，走通到哪一步要靠真机验收 —— 这一点写在 §验证待办里。

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.4.0] — 2026-12-05

> 本版合并了 6 个未发布段落（D-087 ~ D-119）。逐条主题保留原样，未做摘要化。

---

### 2026-12-05（D-118 / D-119）

### 主题一：11.3 剩下的不是 PPT，是**章节测验**（D-119，并撤销 D-117）

D-117 是误诊，先更正：真机 11.3 我认定"第二份 PPT 滚到底了平台仍不算完成"，
并据此写了 6 条证伪实验。**前提就错了** —— 主人指出这门课与之前的样本不同：
**测验本身计入必做任务点**。实际盘点（服务端口径）：

| 任务点 | kind | 服务端标签 | 状态 |
|---|---|---|---|
| 0 | pdf | — | 完成 |
| 1 | video | — | 完成 |
| 2 | pdf | — | **完成**（页内 class 滞后，骗了我） |
| 3 | video | — | 完成 |
| 4 | work（章节测验） | **任务点未完成** | 未做（策略性留空） |

全节 5 项里只有**测验**带服务端 `任务点未完成` 标签，`jobUnfinishCount = 1` 指的就是它。
所以"滚动到最底"根本不是这份 PDF 的完成条件 —— 我拿错了尺子，6 条实验全部无效。

**真正的缺陷（D-119）**：`judge.sectionTaskDone()` 只统计 `AUTO_KINDS`（不含 quiz，
这是 D-088/D-074 有意为之，否则会造出"永远差一个"死循环）。于是"只剩测验"在引擎眼里
等于"还有任务点没完成"，而 `pendingKinds` 里永远看不到 quiz → 归因必然落到文档头上：

```
09:58:32 [ADVANCE] 本节还有未完成的任务点 {pendingKinds:['ppt'], finishedCount:2, total:4}
   → 滚 PDF 阅读器 5 轮（≈70 秒），都没能让它变绿
   → 10:00:00 [ADVANCE] 文档类任务点多次尝试仍未完成，停止本轮（doc_task_unfinished）
   → **整门课停了**，而真正欠的只是一份按策略不做的测验
```

**修法（判据只认服务端，不猜）**：新增 `_quizOnlyRemainder(st)`，三个条件同时成立才判
"只剩测验"：
1. 目录 `jobUnfinishCount > 0`（唯一权威口径，D-085 的教训：页内绿标会撒谎）
2. 存在带服务端 `任务点未完成` 标签的 **quiz** 任务点（正证据，证明本课测验确实计入；
   历史样本不计入时这条不成立，行为保持不变）
3. 剩余数 ≤ 带标签的 quiz 数
4. **且有非测验任务点被服务端标了"未完成"时一律否决**（不许被测验顶包）

接三处：
- `_sectionExitGate`：quiz-only → 放行，理由 `chapter-quiz-policy`
- `_ensureDocTasksDone`：quiz-only → 立刻返回，不再滚文档（省掉 ≈70 秒空转/节）
- 收尾停机原因：quiz-only 时报 `toc_end_quiz_skipped`，**不许**报 `toc_end_reached`
  （那句话读起来就是"这门课跑完了"）；该原因已登记进 `NORMAL_STOP`

**边界说清楚**：这一节会记成 `skipped`，**不会**算成 `completed`。测验按安全策略不自动作答 ——
引擎现在会说"跑完了能跑的部分，剩的是需要你决定的测验"，而不是谎报完成、也不是把整门课停了。

### 主题二：单跑一个测试文件，把假数据写进了生产状态（D-118）

详见 `docs/DECISIONS.md` D-118。要点：
- `engine/state-bus.js` 原来在**模块加载时**快照 `CX_STATE_DIR`，所以"先 require 引擎、后设环境变量"
  这种很自然的写法会静默写进生产 `engine/.state/`。改为**惰性解析**，顺序不再是陷阱。
- `d115` / `d073` / `d106` 把隔离提到文件顶部；`d115` 加了反向保护（断言生产
  `learn.json` / `events.ndjson` 一字未变）。
- `scripts/run-all-tests.cjs` 新增 `--only=d115,d119`：这是**唯一安全的"单跑一个测试"方式**
  （它会给子进程注入隔离状态目录；直接 `node engine/dNNN.test.cjs` 会绕过）。

### 数字

| 项 | 前 | 后 |
|---|---|---|
| 测试文件 | 86 | **87**（新增 `engine/d119-quiz-only-remainder.test.cjs`，41 项） |
| 全量用例 | 86 文件 / 0 失败 | **87 文件 / 0 失败** |
| 变异锚点 | 87 条 | **92 条**（新增 M96–M100，`--scope=d119` 5/5 捕获） |
| 生产状态被测试改写 | 会（`learn.json` / `events.ndjson`） | **不会**（惰性解析 + 顶部隔离 + 反向断言） |
| 只剩测验时的空转 | 5 轮文档重试 ≈70 秒，最后停整门课 | **0 轮**，正常收尾并说明原因 |

### 真机复验（2026-12-05 19:54，只跑 11.3）

跑通了。日志（节选，同一毫秒内）：

```
11:54:39.251 [ADVANCE] D-119：目录剩余任务点已能被章节测验解释完，不再滚文档
                        {pendingKinds:["ppt"], note:"这些 ppt 的 ans-job-finished 是滞后/陈旧的；以目录 jobUnfinishCount 为准"}
11:54:39.252 [QUIZ]    D-119：本节只剩章节测验（策略性留空），不再为它重试文档/媒体
                        {tocUnfinish:1, quizLabeled:1}
11:54:39.252 [ADVANCE] D-119：已到收尾点，本节只剩章节测验（策略跳过）—— 需要人工决定是否作答
                        {wouldBe:"toc_end_reached"}
11:54:39.252 [ADVANCE] 已到收尾点，停机 {reason:"toc_end_quiz_skipped", completed:0, skipped:1}
```

| 项 | 修前（11:48 那次） | 修后（11:54） |
|---|---|---|
| 文档重试 | 5 轮，全部失败 | **0 轮** |
| 单节耗时 | 134.6 秒 | **16.2 秒** |
| stopReason | `doc_task_unfinished`（错怪文档） | **`toc_end_quiz_skipped`**（真话） |
| 记账 | 全 0 | `sectionsSkipped=1`，`sectionsCompleted=0` |
| 结论措辞 | 「文档类任务点没做完，停整门课」 | 「本节只剩章节测验，需要人工决定是否作答」 |

另外复验过程抓到一个真 bug（已修）：判据一开始读的是 `task.iconLabel`，
而扫描器实际产出的字段叫 `task.label`（`selectors.js` L1444），于是
`quizLabeled` 恒为 0、D-119 一次都没触发 —— 第一次真机跑完仍是 `doc_task_unfinished`。
这条也说明「单元测试绿」不等于「真机能跑」：夹具里我自己写 `iconLabel`，测试当然绿。

### 与 Issue #2 的关系（重要：同一个盲区，两个相反方向）

xlx924 在 12-04 19:28 验收了 Issue #1（已关闭），同时说「章节测验我另开一个 issue」，
于是有了 [#2](https://github.com/forgotfish/dsh-cx-learn/issues/2)（至今 0 回复）。
#2 说的是：`chapterQuiz:"submit"` + AI 开着，**测验一次没被处理** —— 因为并集出口
在 `greenEarly` 之前结算，「视频已绿 + 只剩测验」被当成全绿切走。

这和 D-119 是**同一个盲区的两面**，方向相反，绝不能混：

| | 主人的用法（`CX_QUIZ_MODE=skip`） | #2 报的用法（`chapterQuiz=submit`） |
|---|---|---|
| 测验该不该做 | 不该（安全策略） | 该（要调 AI 作答） |
| 正确行为 | 不算完成、不空转，说清「只剩测验」 | **去把测验做了** |
| D-119 出口 | 放行，记 skipped | **必须关闭**（否则把要做的测验吞掉，让 #2 更严重） |

所以在 D-119 出口前加了一道守卫：`_chapterQuizMode() !== 'skip'` 时一律不放行，
返回 `by:'quiz-pending-not-skipped'`；单元测试 G9 把 `save` / `submit` / `none` 三种策略
逐一钉住。

**#2 本身没修**：它要的是「切到测验卡就处理测验」的结构性改动（`maybeHandleChapterQuiz`
唯一调用点在 `playedEnough` 分支里），属于另一件事。

## 现在这门课的真实状态

- 41 小节 / 40 完成 / **11.3 只差那份章节测验**
- 其余任务点（2 视频 + 2 PDF）全部完成
- 测验按安全策略不自动作答 —— 这是**主人的决定**，不是引擎缺陷

---

### 2026-12-05（D-115）

### 主题：一个动作，两个含义 —— 「跳过测验」不许替本节下结束判决

**1. 119.9 秒的视频一帧没播，整轮就停机了（D-115）**
真机跑完整门课（41 小节），平台侧核验：**40 完成 / 1 未完成**。缺的 `11.3` 不是没跑到，
是**被「跳过章节测验」这条出口抢走了它的视频**：

```
09:01:38.006 [WAIT_LOAD] 新节视频已就绪 {duration:119.9}
09:01:38.082 [ADVANCE]   页内绿标与目录矛盾：不跳过，继续播（D-085）
09:01:38.087 [QUIZ]      章节测验：按安全策略跳过
09:01:38.087 [ADVANCE]   本节结算：本次没播过 → skipped+1
09:01:38.087 [ADVANCE]   已到收尾点，停机 {reason:toc_end_reached}
```

5 毫秒内，同一个页面被同时判成「继续播」和「本节结束」。病根很具体：
16 个切节出口里，**只有「测验按策略跳过」这一条绕过了 D-088 的整节闸门**。

现在：闸门收成一个函数 `_sectionExitGate()`，两条路共用。不过闸门 → 不切节、不记账、
不置「本节视频已见过」，`return null` 让 tick 继续走 D-085 / D-089 那套「继续播」路径。
**没有**把 quiz 塞进 `AUTO_KINDS`（那会造出 D-074 的「永远差一个」死循环）。

**2. 收尾理由不许再替人下结论**
要报 `toc_end_reached` / `toc_all_done` 之前先过同一道闸门；过不去就报 `toc_end_unfinished`
（**不在** `NORMAL_STOP` 里 → `result.ok=false`），并把 `pendingKinds` 打进错误日志。
11.3 那次事故在报告里长得像「这门课跑完了」—— 这是比漏刷更坏的错法。

**3. 两个「报告说反话」（D-115 顺带）**
- `stopReason`/`resume`/`summary` 只在 `stop()` 里写，而 `learn.json` 是**合并**写 →
  运行期间显示的是**上一轮**的结论。真机：8.4 节正常播放时，`learn.json` 写着
  `stopReason:"section_stuck"`，那两条 `stop` 事件的时间戳是**前一天 11:49**。
  现在开跑先显式清空，切节时刷新 `resume`。
- `resume.total/tocDone` 把章标题算成小节：报 `52 / 40 / 12`，平台真实是 `41 / 40 / 1`。
  差的 11 个正是 `.firstLayer` 章头。现在过滤，并单列 `tocChapterHeaders`。

### 数字
| 项 | 之前 | 现在 |
|---|---|---|
| 测试文件 | 85 | 86（新增 `engine/d115-quiz-skip-gate.test.cjs` 35 项） |
| DECISIONS | 114 | 116（D-115 跳过测验 / D-116 测试删登录态） |
| 平台侧真机结果 | 41 小节 / 40 完成 / 1 未完成 | 11.3 `jobUnfinishCount` **2 → 1**（D-115 修好并真机验收） |

### 真机复验结果（2026-12-05 10:58，只跑 11.3）

**D-115 修复有效，验收标准达成。** 同一时刻的日志对比：

| | 修复前（17:01） | 修复后（17:58） |
|---|---|---|
| 跳过测验那一刻 | `本节结算：本次没播过 → skipped+1 {by:'chapter-quiz-skipped'}` | `D-115 闸门：本节还有未完成的任务点，跳过测验但**不切节**（继续播）{why:'taskpoints-unfinished'}` |
| 紧接着 | `已到收尾点，停机 {reason:'toc_end_reached'}` | 继续播视频 + 逐份点开 PPT（`D-093`）→ 一份 PDF 被做完 |
| 平台侧 `jobUnfinishCount` | 2（一帧没播就报"到收尾点"） | **1**（真的少了一个） |
| 停机原因 | `toc_end_reached`（假：本节还有活） | `doc_task_unfinished`（真：还剩 1 份 PPT 做不掉） |
| `resume` | `total:52 / tocDone:40 / tocRemaining:12`（把 11 个章标题算成小节） | `total:41 / tocDone:40 / tocRemaining:1 / tocChapterHeaders:11` ✅ |

**新开一条未修：D-117**（第二份 PPT 滚到底平台仍不认，两个假设已证伪，见 DECISIONS）。

---

### 2026-12-05（D-116）

### 主题：测试碰了生产目录 —— 跑一次全量，登录态被删掉

**现象**：修完 D-115 复跑全量测试，跑完发现**内核没了、登录态没了**
（`pid 17092` 消失、`%TEMP%\cx-learn-ephemeral\session` 被清空），下一次「开始看课」必须重新扫码。

**病根**：`engine/d084-capture-points.test.cjs` 的 P1 直接调
`ensureEphemeralProfile()` + `cleanupEphemeralProfile()`，而这两个函数操作的是
**「扫码登录 / 开始看课」共用登录态的那个固定目录**。跑测试 = 删登录态。

**为什么一直没发现**：它伪装成一条环境红。内核活着时 `rm` 撞 EPERM →
测试报「临时 profile 删除失败」→ 看起来像环境干扰（交接单里正是这么记的）；
内核不在时 `rm` 成功 → **静默删掉登录态**，测试全绿。
两种都不对，但只有一种会响 —— 测试问的是「清理函数能不能删掉东西」，
从没问「它删的是谁的东西」。

**修法**：
- `EPHEMERAL_ROOT` 支持 `CX_EPHEMERAL_ROOT` 覆盖，引擎与宿主**共用同一个开关**
  （两边各写一份路径已经够危险，再不共用就会出现「引擎在 A 跑、宿主去清 B」）。
- `d084` 在 require 之前指到自己的临时目录，并新增三条**反向保护**断言：
  操作的目录必须在自己那份里、**不是**生产登录态目录、源码里确实有这个开关。

**同一天的第二道防线**：`scripts/state-isolation.test.cjs` 早在生产目录放哨兵，
断言「`--self-test` 不许删在线 profile」。但它守的是 `run()` 的 finally，
管不到 `d084` 直接调清理函数这条路 —— **有保护 ≠ 这条路有保护**，要按入口数。

---

### 2026-12-05（D-112 / D-113）

### 主题：档案与登录，两处「只查一个方向」的病

**1. 隔离区自己长出了孤儿（D-112）**
`_本轮临时文件` 进了归档区却没登记 MANIFEST —— 一件没登记的东西**不可还原**。
C5 查的是「清单里的路径有没有偷偷回到仓库」，从没查反方向。
新增 C6：归档区每个顶层项要么被登记、要么是某条 rel 的路径祖先，且**件数必须对得上**。
顺带发现自己两个错：C6 第一版把 `engine/`、`scripts/` 这类容器误判成孤儿；
以及 `d108` 在文档里号称「28 项」，**实际一直只有 22 项**（从来没过）。

**2. 一次导航失败被当成永久状态（D-113）**
真机：扫码确认后服务端已 `status:true`，程序导航 `i.chaoxing.com` 收到一次 HTTP 500，
落到 `chrome-error://` 错误页。**错误页上没有 uuid 可读** → 再也发不出 `getauthstatus`
→ 只能干等 100 秒换码兜底，用户白扫一次。
现在：导航重试 2 次、失败即救回登录页继续等；二次验证区分
`verify_failed`（真没登上）与 `verify_unreachable`（导航失败，无法判定）。
「不知道」不再被写成「没登录」。

### 数字
| 项 | 之前 | 现在 |
|---|---|---|
| 测试文件 | 85 | 85（login-flow 34→42 项，d108 22→24，d107 8→11） |
| 变异 | 82 | 84（M91 项数写错 / M92 取消救回） |
| DECISIONS | 106 | 108 |

---

### 2026-12-04（D-098 ~ D-111）

### 主题：把「看着在工作、其实没工作」的地方逐个换成会失败的东西

这一批全部来自真实执行（真 Edge 内核 + 本地模拟平台 + 变异测试），不是读代码猜的。

**1. 测试从假状态升级到真内核（D-098 / D-099）**
- 新增 `engine/integration/mock-platform.cjs`：本地模拟超星（cards → pdf 外壳 → 阅读器三层 iframe，
  平台只在「点开 + 拉到底」后才标绿），`i001` 36 项在真 Edge 上跑通，验证 D-093 的「同一节多份 PDF 各自配对」。
- **真机上抓到的致命 bug**：`RESUME_PENDING` 返回 `progress:true`，`run.js` 每两拍清零 `machine.failures`，
  两道防空转闸门全死，`stopReason` 永远 null。同类共 6 个 outcome 一起改成 `progress:false`，
  并新增 `waiting` 通道 + `safety.maxWaitTicks`（默认 900）→ `wait_timeout`。
- 媒体硬错（error=4 / networkState=3）现在按 objectid 记账，3 次后 `stop(video_task_unreachable)`。

**2. 该拦的点击真的拦住了（D-100）**
- `ai.dryRun` 以前**没有任何一处被读**（只有注释和 UI 写着「仅判定」）→ 记分题照样被 AI 点选。
  现在干跑只记录「本来会选什么」、不点选项、不保存、不提交，并新增 `quizzesDryRun` 计数。
  作用域刻意只限记分页：非记分弹层不点会把播放卡住。

**3. 每一节结束都留痕（D-101 / D-102 / D-105）**
- 16 个 `advanceSection` 出口里 **8 个不记账** → 那几节在收尾里凭空消失。全部补齐，并用静态不变量守住
  「新增出口必须记账」。直播的 `percent` 按平台索引档记账（服务端计时，不是前端类名）。
- `handleLiveTask` 原来在一个 tick 里死等 **150 分钟**：期间停止按钮、`maxRuntimeMs`、无进展检测全部失效。
  改成「一拍一格」（`LIVE_WAITING` + `waiting:true`），并顺手修掉「已达标早退不关播放器」的真缺陷。
- `_startedVideoSrcs` 是运行级（切节不清）→ 上一节的 src 污染下一节，`__nosrc__` 更是所有无 src 共用一个键。

**4. 契约与诊断不再骗人（D-103 / D-104 / D-106 / D-107）**
- `assertAdapter` 不抛 + 两个调用点空 catch → 契约不完整被安静吞掉，二十分钟后炸在别处。现在默认抛。
- 契约里 `click(frameId, kind, arg)` 与实现 `click(frameId, rect)` **签名漂移**（会"成功但没反应"）；
  且 `openTarget/closeTarget/attachTarget/getTargetId` 根本不在契约里，而直播全在用。
- `taskTotal` 恒为 -1（变量从没声明过）、`_greenAtEntry` 死函数、`activeMachine` 导出的是 `null` 快照。
- 诊断 json 落盘明文（`enc/cpi/openc` 票据 + 本机用户名路径）；登录成功后二维码截图还留着。
  新增 `engine/src/core/redact.js`，写盘即脱敏（参数名保留、值打码，结构标识保留）。
- README 引不存在的截图（破图）、CI 注释写 38 个测试而实际 81 个 → 新增文档真实度门禁。

**5. 清垃圾，并且挡住下一次（D-108）**
- 隔离 9 项 / 151 个文件 / 2.13 MB 到 `E:\80_Archives\_待删除_20261204\`（附 MANIFEST，可还原）：
  诊断快照 1.3MB、拆分迁移源 413KB、登录二维码截图、一次性探针、团队运行时状态、过期交接。
- **真问题不是"文件多"**：`release.cjs` 的脏检查里有一句"未跟踪的 `.agent-teams/` 与 `HANDOFF-*` 不算脏"，
  唯一的出口检查主动对垃圾闭眼 → 它可以无限期堆积（实测数周 40KB）。
  修法是把它们挪出视野（`.gitignore`），而不是继续在检查里开小门；那句特判已删（已成死代码）。
- `scripts/split-engine.cjs` 不是"无用"，是**带扳机**：它会从旧单体覆盖整个 `engine/src`，连输入一起移走。
- 没删主人的 `dev.cmd` / `start-login.cmd` 等常用入口 —— 删它们不是清垃圾，是拆工具。
- 新增 `d108-cleanup.test.cjs`（24 项）：含**反向保护**（清理不许过头）与**归档可还原**（防搬一半报成功）。
  原文写的「28 项」从来就不成立（当时实际 22 项）—— 已按实测改正，并由 D-112 的 D4 门禁盯住这类数字。

**5. 三刀结构收口：让「同一类 bug」不再长出来（D-109 / D-110 / D-111）**

这一批**不加功能、不修具体 bug**，动的是生成 bug 的结构。起因是主人一句判断：
「修过的 bug 已经超过 100 个了，对小项目来说有点多了」。

量出来的相关性很刺眼：`machine.js` 里 **124 个「同一个决定要手工重复做一次」的点**，
已修缺陷 103 条。不变量散在 N 处手写，就有约 N 次被悄悄破坏的机会，
而**每一处单看都是对的**。所以修得越多，下一处长得越快。

- **D-109 本节状态收成一个对象**：原来「换节要清零」是 38 行手写赋值、还**拆成两段**
  （中间隔着 `_waitTarget`）→ D-105 就是漏掉的那一个。审计时我自己第一次也漏了第二段。
  现在 `this.sec = createSectionState()` 一处做成，清零不再依赖任何人的记性。
  调用点一个字没改（访问器代理），并顺带查出 `_docSnapDone` 是**从未被读过的死字段**。
- **D-110 切节记账收口到一处**：16 个出口各写一次记账 → D-101 漏了 8 个 → 那 8 节凭空消失。
  现在原因作为参数传进 `advanceSection`，函数内统一记账；漏传就红。
  **踩过的坑**：第一版把收口点放在"真换节之后"，导致判节数上限时少算一节 → 多切一节，
  自测 P4 当场报错。**位置是语义，不是风格。**
- **D-111 outcome 效果收成一张表**：74 处手写 `progress` 布尔 + 4 处 `waiting`。
  先量后改：61 个 outcome、progress **零冲突**（说明它本来就是个函数，冗余而已）。
  现在 `OUTCOME_EFFECT` 是唯一真源，未登记直接抛错，不再默默算"没进展"。

**这一批真正的收获不是这三处改动，是三个门禁当场抓到我自己的错误**：
变异 M86 发现我的分类扫描只看"赋值"、漏了 Set/Map 的 `.add()`（静默失败的经典形态）；
X2 逼我查出死字段；d108 的 C3 让我明白「断言运行产物不存在」是在要求产品不许写自己的输出。
另有 8 个测试因为把 `advanceSection` 整个桩掉而一直在断言**我自己写的桩**——
它们以前一直是绿的，比红更值得警惕。

### 数字
| 项 | 之前 | 现在 |
|---|---|---|
| 测试文件 | 70 | 85 |
| 变异测试 | 64 条 | 82 条（全捕获） |
| DECISIONS 条目 | 89 | 106 |
| 探针版本 | 18 | 21 |

---

### 2026-12-04（D-087 ~ D-097）

### 主题：把三类「不报错的空转」修掉

这一批不是加功能，是把「日志看着正常、实际什么都没做」的地方逐个换成会失败的东西。
三条主线：

**1. 文档任务点真的会做完（D-088 / D-089 / D-093）**
- `isVideoTaskDone`（媒体还要不要播）与 `sectionTaskDone`（本节能不能算过）拆成两个函数，
  结束「视频绿了就切节」与「推着重播」两种互殴。
- 文档类任务点完成条件＝**点进去 + 全部拉到底**（主人 2026-12-03 实测口径）。
  滚动容器是 `<html>` 不是 `div`；`scroll:0` 不许再写成「已拉到末尾」。
- **同一节多份 PDF 一份一对**：按 objectid 打开、按 `file_<oid>` 配对自己的阅读器，
  不再只做 `pendingObjectIds[0]`（真机 2.3 节第二份 PDF 永远做不掉）。
- 「等待」与「没事」分开：`DOC_TASK_WAITING` / `NON_MEDIA_WAITING` 都是 `progress:true`，
  节流窗口内绝不判停机（D-089 / D-092）。

**2. 收尾与证据不再互相打脸（D-091 / D-096）**
- 纯文档任务点全绿按 `PLATFORM_INDEX` 记 → 全课件课程不再被收尾判成「可疑 / ok:false」；
  含媒体的仍按 `PLATFORM_DOM`（D-085 的假绿保护不撤）。
- 任务点归属过滤一律 fail-closed：清单不属于本节时**不据此下结论**（原来会把上一节的证据当本节的）。

**3. 退出与回收真的会发生（D-090 / D-094 / D-095 / D-097）**
- 状态目录不再落到 `\tmp\cx-learn`（Windows 没有 `HOME`）；旧目录数据**复制**搬迁，源文件不删。
- 退出守卫：300ms 硬退 → 等收尾最多 3s；看课进程也登记 adapter；补 SIGHUP。
- `typeof killStrayBrowser === 'function'` 这个「永远不执行也永远不报错」的分支，
  换成真的 `reclaimStrayKernel()`（Browser.close + 可选 pid 回收）。
- 门禁自检修好三处「绿得没有意义」：变异锚点 M63/M67 失效、check-wiring 行内对象误报、
  探针表外裸选择器（`.spanText` / `.maskDiv` 进表，探针 version 16→18）。

### 测试
新增 `d091 / d092 / d093 / d094 / d095 / d096` 与 `scripts/d090-home.test.cjs`；
变异测试 **64/64** 全捕获（含修正后的 M63 / M67）。全量 70 个测试文件、门禁 6 道全绿。

### 说明
- 版本号仍是 **0.3.14**（与 package.json 一致）。要不要发版由主人定；
  发版时把本节标题从「未发布」改成版本号并更新 package.json 即可（`release-guard` 会校验一致）。
- 真机复测仍待做：多份 PDF 那一节（2.3）、纯课件节收尾语义、`停止` 后内核是否真的收掉。

## [0.3.14] — 2026-11-30

### 这版不加功能，只让「为什么」看得见（D-083）

前三轮复测的结论是**看课闭环**（`toc_end_reached` / 20 正样本 / 零 `card_detect_timeout`）。
剩下的全是「看得见」问题：用户开了 AI 以为在答题、以为 document 卡在推进、长跑断了不知道停在哪。
本版把这四处静默改成可观测，**判定路径一行没动**。

- **quiz 红线不再静默**：`decideTaskPoint('quiz')` 的 `reason` 写明当时开关状态
  （`chapterQuiz=save / AI=on` → 「独立测验小节不自动作答」）。`action` 仍是 `never`，红线未动。
- **新计数 `skippedQuizUnsupported`**：独立测验小节跳过时单独 +1（混在 `skipped` 里看不出来），
  开关开着时额外一条 `QUIZTAB / 开关已开但不支持独立测验小节` 告警。
- **测验决策日志**：每章一行 `decision ∈ skip-by-mode / no-quiz-tab / will-open-tab /
  already-handled-this-chapter` —— 下一轮复测能一眼区分「没标签」和「没走到」。
- **document 结构自动回流**：`noTarget` 放行时把卡片结构摘要打进入日志，并落一张
  `diagnostics/*-document_card_seen.json`（带完整 `cardDom`）。跑课顺手就采，不用人工抓现场。
- **purge 加固**：临时 profile 删除退避到 ~20s；仍失败则落 `purge-pending.json`，
  **下次启动前补清** —— 治「带着过期 cookie 启动」（比「删不掉」危害更大）。
- **停机可定位**：`learn.json` / `state.json` 新增 `resume`
  `{section,index,total,done,remaining,elapsedMs}`；`LOGIN_REQUIRED` 时打一行「下次登录后从该节继续」。
- 新增测试 `engine/d083-observability.test.cjs`（**48 项**，Q1~Q5 均有正反例）。

### 说明

- **AI 作答仍是规划中**：目录里独立成节的「测验/作业」小节一律不自动作答，README 已明说。
  这不是补丁问题，是「计分作业能不能代答」的策略问题，留到后续大版本。
- `maybeHandleChapterQuiz`（视频节内的「章节测验标签」通路）仍未在真机跑通 ——
  本版只保证「遇不到时能看出来」，不保证「遇到时能答对」。

## [0.3.13] — 2026-11-29

### 新增：复现包带「当前卡片 DOM 摘要」（D-082，document 任务点取证前置）

复测者要 document（文档/阅读）任务点支持。没有真机样本前**不猜完成判据**（`document` 仍 skip），
先把「结构证据」做进复现包：document 节上跑一次 `--export-repro` 就够，不用另跑 `--probe`。

- `probeAll()` 新增 `cardDom`：只采 tag / 层级深度 / class / iframe `module`（深度 ≤8、节点 ≤150，
  跳过 script/style），**不含任何文本 / id / src / url**。
- `gatherState()` 取节点最多的帧记入 `_lastCardDom`（run 级，**不参与判定**）；快照 payload 带 `cardDom`。
- `repro.js` 新增 `sanitizeCardDom()` 白名单投影：class 只保留已知结构前缀，其余整条丢弃，
  疑似 hash/id（16+ 位 hex）丢弃。
- 新增测试 `engine/d082-document-dom.test.cjs`（29 项）；`docs/REPRO-BUNDLE.md` 补「三·补3」。

### 其它

- `docs/STATUS.md` 顶部加「历史快照」说明，不再逐版更新（内容保留，不删）。

## [0.3.12] — 2026-11-29

### 修复：整节已完成时被「卡片并集」拦住 → `card_detect_timeout` 必现硬停（D-081，P0）

复测 v0.3.11 的全量跑 **3/3 在 67 秒硬停**，一节都没跑成。计数单独验是好的（35 分钟跑通、3 完成 14 跳过）。

现场链（复测者定位，我核对成立）：

```
课程做到 44/66 → 1.1 在目录里已 done → pickStart 返回 mode:'jump'
       ↓
jump 分支只设 _lastCurIdx、**不导航** → 页面仍在 1.1，索引已指向 18（意图 ≠ 事实）
       ↓
第一拍在「已完成的 1.1」上跑逐卡采集；「教学课件」是 document 卡，读不到任务点
       ↓
_cardScan 永远缺这张卡 → 并集 fail-closed 永久 false → 等 15s → card_detect_timeout 硬停
```

**不是环境变差**：11-28 16:39 之前 1.1 还没绿，永远走不到 `jump`；课程做到 44/66 后才第一次进这条从没被真机跑过的分支。

### 修法（对应复测建议 1~4）

1. **整节已被平台判完成 → 不做逐卡采集、不许并集否决**（`_currentSectionDone` 早退在
   `_ensureCardsScanned` 之前）。「整节已完成」是比「还有卡没扫」更硬的事实。
2. **`pickStart` 的 `jump` 分支真的导航**：直接走 `advanceSection`，并记录 `起跑跳节结果`。
   只要索引与页面不一致，第一拍就不该拿当前页下结论。
3. **document 卡有「已知不支持」的出口**：切到 0 个目标类任务点的卡，等满
   `safety.cardNoTargetSettleMs`（默认 4000ms）后记为 `noTarget`，并集放行（记 warn）。
   不再让它把并集永久判成 false。
4. **两处 `card_detect_timeout` 都加「整节已完成 → 软跳过」**：记 warn + 切节，不判 `ok:false`。

fail-closed 本身**没有被废掉**：未采集的卡、`failed` 卡仍然不许通过（有反例用例钉住）。

### 新增测试

`engine/d081-jump-and-doc.test.cjs`（14 项）：

| 组 | 覆盖 |
|---|---|
| **X1** | 整节已完成 + 多卡（含永远扫不到的卡）→ **必须 advance，不得 card_detect_timeout** |
| **X2** | 整节已完成 → **一次逐卡采集都不发**（源码顺序 + 行为） |
| **X3** | 并集对 `noTarget` 放行；**反例**：未采集 → 仍 false、`failed` 卡 → 仍 false |
| **X4** | 两处超时软跳过守卫都在（≥2 处）+ 整节已完成时不会硬停 |
| **X5** | `jump` 分支真的调用 `advanceSection` |

变异 **M30**（整节已完成仍走采集）必须让 X1 变红。

### 顺带：又抓到一处测试污染生产状态

`session-keep.test.cjs` 没设 `CX_STATE_DIR`，每次跑往**生产** `engine/.state/diagnostics`
写 2 个 `video_not_confirmed.json`。已加隔离（写临时目录 + 跑完清理）。
累积的 **309 个（411KB）** 诊断文件已按红线**移到归档**
`E:\80_Archives\_待删除_cx-state-诊断快照累积_20261129`，未直接删除。

### 验证

- 全量 **53 个 `*.test.cjs` 全绿**；变异 **29 条全捕获**（新增 M30）
- `lessons-check` 15 项全绿

## [0.3.11] — 2026-11-28

### 主题：根治「修一个带一个」的结构性原因，而不是再打一层补丁

连续 3 个版本的修复，各自带出了下一轮 bug，**形状完全相同**：

| 修复 | 带出的 bug | 共同形状 |
|---|---|---|
| D-069 三态采集 | 1.5 死循环（D-074） | 在**节级单槽位**上做**卡片级**判断 |
| D-073 计数判据 | 白播 / 计数虚记（D-077） | 在**节级单槽位**上做**播放级**判断 |
| D-076 播放兜底 | 跨视频误杀（D-079） | 在**节级单槽位**上做**视频级**判断 |

> 一句话：**判断的粒度比状态的粒度细，就一定会错。**
> 一节本来就可以有 N 个视频、N 张卡 —— 这是已知的领域事实，不是边界情况。

### 修复：视频级状态统一隔离（D-080）

- **单一换视频判定点**：`gatherState()` 里改用 `_videoKey`（objectid/src）判定换视频，
  并在此处**统一复位全部视频级计数器**：
  `_stallTicks` / `_lastProgressTime` / `_resumeAttempts` / `_videoProgressTicks` /
  `_lastVideoFrameId` / `_lastVideoKey` / `_lastVideoCurrentTime` / `_lastVideoDuration` /
  `_lastVideoSrc` / `_lastPlayingTime` / `_lastPlayingKey`
- 顺带修掉两个**同类隐患**（此前没人报，但形状一样）：
  - `_resumeAttempts` 是节级单槽位 → 一节 3 个视频各失败 1 次会被累加成 3、误触发 reload
  - `_stallTicks` / `_lastProgressTime` 同上

### 新增：不变量清单（docs/INVARIANTS.md）

把「哪层粒度的状态、必须在哪个点复位」写成硬性条款（I1~I7），
新增状态字段必须先归类、说清复位点。**不靠记性，靠文件。**

### 新增：机械校验（lessons-check L5）

`scripts/lessons-check.cjs` 新增 L5：

- 11 个视频级字段**必须**全部出现在「换视频复位块」内（少一行就红）
- `docs/INVARIANTS.md` 必须存在，且字段清单与代码一致
- 已接入 `pre-push-check` 与 CI（`lessons-check` 本身在两个流程里）

**验证它真有牙**：手工删掉 `_resumeAttempts = 0` 一行 → L5 立刻报
`缺：_resumeAttempts`；还原 → 绿。

### 新增测试

`engine/d080-video-scope.test.cjs`（18 项）—— 直接测**状态隔离本身**，不测某个症状：

| 组 | 覆盖 |
|---|---|
| **W1** | 换视频 → 4 个计数器全部归零/更新 |
| **W2** | 两视频各失败 1 次 → **不累加**（跨视频不继承） |
| **W3** | 换视频后持续推进 → 不停机（121 拍） |
| **W4** | 同一视频失败 2 次 → **仍然 reload**（正向没废） |
| **W5** | 不变量文档与代码清单一致 |

变异 **M29**（漏一行复位）必须让 W1 变红。

### 验证

- 全量 **52 个 `*.test.cjs` 全绿**；`--self-test` 14 组全过
- 变异 **29 条全捕获**；`lessons-check` **15 项**全绿（新增 L5）

## [0.3.10] — 2026-11-28

### 修复：`section_stuck` 跨视频误杀正常播放（D-079，P0）

复测 v0.3.9 真机发现，**必然触发**：任何一节有两个任务点都会被误杀。

现场（UTC）：

```
17:07:36  视频1 currentTime 348.7 / 521.7
17:07:45  平台判完第 1 个 → 页面自动换到视频2
17:07:49  视频2 currentTime 3.1 / 212.4     ← 从 348.7 掉回 3.1
17:08:58  视频2 currentTime 63.7            ← 一直在正常推进
17:10:52  停机 section_stuck  waitedMs 182977
```

根因：复位条件是 `curT > _lastPlayingTime + 0.2`，即「**超过历史最大值**」的高水位线。
换视频后 `currentTime` 必然回退，高水位线再也越不过 → 计时器永不复位 → 180 秒后误杀。
同一条日志里 `stalledTicks:0`（另一套判据没触发）就是旁证。

修法：**按视频身份复位** ——

- 新增 `_lastPlayingKey`（objectid/src）；**换了视频就视为「在推进」**，立即复位计时
- 同一视频内仍要求 `curT > lastTime + 0.2` 才算推进（真卡住照样停）
- 停机日志的 `hint` **按实际字段生成**：`duration>0 && readyState>0` 时说
  「元数据正常但 currentTime 长时间不动：可能卡缓冲 / 源失效 / 播放器假死」，
  不再一律甩「duration=0 且元数据未加载」（复测指出那行自己是矛盾的）

### 修复：pct 判据改为增量（D-079 P1）

`maxProgressPct` 原来取 `v.progress` **绝对值**，与 `maxAdvanceSec` 的增量判据不对称 ——
「进节就在 5% 以上」的续播节会被判 played。现在记 `_videoEntryPct`，用 `pct - entryPct`。

### 修复：主动快照不再打断健康播放（D-079 P3）

`captureProblemSnapshot` 原来无条件 `v.pause()` 采样，于是主动快照在健康路径上
也会把正常播放停掉（实测停 8 秒等 P0 恢复）。现在仅 `reason !== 'section_stuck_proactive'`
时才暂停，主动快照**只读不打断**。

### 改进：复现包导出最近 N 节（D-079 P2）

原来只取 `sections[length-1]`，跑完一轮后出问题那节已被挤出末位、全丢（实测 7 节历史只导 1 节）。

- 默认导出最近 **8** 节（`--sections=N` 可调）
- `--section=<序号>` 指定「选中那一节」（`section` 字段，兼容 `--replay`）；
  正数从头数（1 = 第一节），负数从末尾倒数（-1 = 最后一节）
- 多节导出同样走白名单脱敏，document 卡（`media:0/finished:0`）也在包里

### 新增测试

`engine/d079-cross-video-stuck.test.cjs`（12 项）：

| 组 | 覆盖 |
|---|---|
| **V1** | 换视频（currentTime 从 348.7 回退到 3.1）后持续推进 → **不得停机**（跑 201 拍仍不停） |
| **V2** | 同一视频 `currentTime` 真不动 → **仍要停** `section_stuck`（修 V1 不能废掉这条） |
| **V3** | 进节 10% → 12% 只算 +2% → skipped（pct 增量） |
| **V4** | 导出 4 节 / `--section=1` / `--section=-2` / `--sections=2` / 多节里无原文 |
| **V5** | 源码断言：只有非主动快照才 pause |

### 验证

- 全量 **51 个 `*.test.cjs` 全绿**；`--self-test` 14 组全过；`lessons-check` 10/10
- 变异条目同步更新（M26 锚点随代码变更已修）

## [0.3.9] — 2026-11-27

### 修复：计数把「点过播放」当成「播过」—— 白占 maxSections 配额（D-077）

复测 v0.3.8 真机抓到的错，有实际后果：**一轮 3 节预算只兑现 1 节真视频**。

根因：`_playedThisSection` 被放在 `_markVideoStarted` 里，而后者也会被
「看到进度 > 0.5% 就标记」这条路径调用。于是：
- 1.1/1.2 元数据就绪、没点 → `played:false` → `skipped+1`（对）
- 1.3/1.5 `readyState=0`，WAIT_LOAD 点了 `videoToggle` **推动加载** → 实际只播 **1.9 秒 / 0.2 秒**
  → progress 过 0.5% → `played:true` → `completed+1`（**错**）

**修法（按复测者建议）**：判据换成**实际前进量** ——
`maxAdvanceSec >= safety.completedMinPlayedSec`（默认 30 秒）
**或** `maxProgressPct >= safety.completedMinProgressPct`（默认 5%）才记 completed；否则 skipped（不占配额）。

同时把判据明细打进结算日志，这类错以后一眼可查：

```
本节结算：本次没播过 → skipped+1 {"maxAdvanceSec":1.9,"maxProgressPct":0.1,"needSec":30,"needPct":5,...}
```

### 新增：主动快照（D-078）—— 让复现包不再是空的

复测者指出最关键的一条：`captureProblemSnapshot` 只在「检测到问题」时触发，
而**空转恰恰是「没被检测到」的问题** —— 越需要排障的节越没有快照，`--export-repro` 导出 `snapshotsUsed: 0`。

- 新增 `_maybeProactiveSnapshot()`：本节连续 **3 拍**（`safety.proactiveSnapshotTicks`）结不了论
  → 主动拍一张 `section_stuck_proactive`（每节最多一次，不刷盘）
- 接入两条空转路径：「当前卡无目标视频」与「PLAYING 但毫无进展」

### 其他（复测第 6 条 + repro 可用性）

- **maxSections 停机行**现在自带对比：`已到本轮节数上限，停机 {"reason":"max_sections_reached","completed":3,"maxSections":3,"skipped":...,"current":...}`
- **`environment.pluginVersion`**：原来读的是引擎内部 `VERSION`（恒 `1.0.0`），
  导致 0.3.5 与 0.3.8 的包完全一样、无法归到某个 release。现在读**插件** `package.json` 的 version。
- **`--export-repro` 增加 `tip` / `lastSection` / `snapshotsHint`**：
  明确提醒「**症状还在屏幕上时**导出」（跑完再导只能拿到收尾那一节的平凡态）。
- 文档 `docs/REPRO-BUNDLE.md` 补三节：导出时机、沙箱下用 `--out`、`pluginVersion` 字段。

### 新增测试

- `engine/d077-count-by-progress.test.cjs`（10 项）：
  C1 只播 1.9s/0.2s → skipped（**复测真机两种形态**）/ C2 实播 120s → completed /
  C3 进度 99.6% → completed / C4 端到端「几乎不动」→ skipped / C5 端到端「正常推进」→ completed /
  C6 主动快照只拍一次 / C7 pluginVersion
- `d073` 的 G1 已按新语义重写，并加入 1.3/1.5 真机形态反例

### 验证

- 全量 **50 个 `*.test.cjs` 全绿**；`--self-test` 14 组全过
- 变异 **28 条**（新增 M27），全捕获
- `lessons-check` 的 L3 锚点自检**又一次**在改动后抓出 M26 失效（已修）

## [0.3.8] — 2026-11-26

> **0.3.7 与 0.3.8 合并发布**：0.3.7 从未公开发布，内容并入本版（本地提交次数 ≠ 版本数）。

---


### 修复：播放中「毫无进展」时无限空转（D-076）

0.3.7 顺带发现的另一个空转形态，**这次修掉了**：
`video.found = true`、`paused = false`（看起来在播），但 `currentTime` 恒为 0、
`duration` 也是 0（播放器没真正起播 / 元数据没加载）。
状态机会无限输出 `视频播放中`（自测观测到 41 拍仍在转，真机时序更慢但同样不收敛）。

**根因**：`_progressStalled` 里有 `prev > 1` 守卫 ——
`prev` 恒为 0 时永不进入停滞判定，`_stallTicks` 每轮被清零，永远返回 false。

**修法**：在 PLAYING 分支加**本节级**兜底（判据是「本节是否真的在前进」，覆盖所有空转形态）：

- `currentTime` 前进 → 复位本节等待计时（长视频不会被误杀）
- 不前进 → 累计；超过 `safety.sectionStuckTimeoutMs`（默认 180s）→ `stop('section_stuck')`
- 停机日志带 `currentTime` / `duration` / `readyState` / `stalledTicks` / `waitedMs` + 明确 hint

### 新增测试

`engine/d076-playing-no-progress.test.cjs`（10 项）：

| 组 | 覆盖 |
|---|---|
| **P1** | 持续不前进 → 有限拍内 `stop('section_stuck')`，**不是**靠拍数上限兜底（实测 9 拍） |
| **P2** | 一直在前进（7200s 长视频）→ **不许误杀**（跑了 61 拍仍不停） |
| **P3** | 停滞 5 拍后恢复前进 → 计时复位，不被误停 |
| **P4** | 停机日志带 duration / currentTime / readyState / waitedMs |

**变异验证闭环**（不是只看绿）：
- 注入变异（兜底永不触发）→ **P1 变红**：201 拍仍在转、`stopReason=null`
- 还原 → **P1 变绿**：9 拍停机、`section_stuck`
- 变异条目 **M26** 已加入 `scripts/mutation-test.cjs`，自动捕获通过

### 验证

- 全量 **49 个 `*.test.cjs` 全绿**；`--self-test` 14 组全过；`lessons-check` 10/10
- 变异测试 **26 条**，26/26 全捕获

### 新增：脱敏复现包 `--export-repro` / `--replay`（D-075）

复测者要能「把出问题的章节结构交给维护者」，但**课程 URL 绝对不能发**：
`enc` / `cpi` / `openc` 是会话绑定的短期票据 —— 过期就废、绑着他的 cookie、
能进就等于把账号借出去，而 issue 是公开的。

改为交换**结构指纹**：

```bash
# 复测者：跑完一轮复现问题后（读本机已落盘的诊断快照 + learn.json，不新开浏览器）
node engine/chaoxing-autolearn.js --export-repro --token
#   → 写出 .state/repro-<ts>.json；--token 额外打印一行 REPRO1.xxx（约 700 字符，可直接贴 issue）

# 维护者：不需要任何账号
node engine/chaoxing-autolearn.js --replay=REPRO1.xxx
#   → mock 适配器驱动真状态机 → {ok, converged, ticks, outcome, counters}
```

**双向保护，靠两条设计原则：**

1. **白名单投影**（不是「脱敏/黑名单替换」）—— 只从输入里挑允许的字段构造新对象，
   黑名单永远会漏字段名，漏一个就等于泄露。允许清单写死在 `repro.js` 的 `ALLOW_*` 里。
2. **per-bundle 随机盐 hash** —— 包内同一 chapter 的任务点 hash 一致（能看出归属），
   每次导出的盐都不同，**跨包不可关联**（盐不出包）。

| 类别 | 处理 |
|---|---|
| `enc`/`cpi`/`openc`/cookie/token/JSESSIONID | **整字段删除** |
| `courseId`/`clazzid`/`chapterId`/`cardid`/`objectid` | `h_` + 12 位 hash |
| 课程名 / 含人名标题 | hash（`hashed:h_…`） |
| 通用标题（教学视频/教学课件/教案/纯序号…） | 保留 |
| 本机路径 / 主机名 / 用户名 / 学号 / 头像 | **压根不采集** |
| 截图 | **默认不导出**（最可能含真名/学号） |
| 时长 / 进度 / 任务点类型 / 完成状态 / 卡片数量顺序 | 保留（复现必需） |

### 新增测试

`engine/repro.test.cjs`（64 项）—— 对**塞满真实身份信息的恶意输入**断言输出零泄露：

- **R1** 15 个敏感**值** + 16 个敏感**键** + 本机路径，全部不出现在包内
- **R2** 标识符只以 `h_` 形式出现；**全文无裸 32 位 hex**（真 objectid 不可能残留）
- **R3** 同盐稳定 / 随机盐跨包不可关联 / 不同卡不塌缩
- **R4/R5** 通用词保留、含人名 hash、`--keep-titles` 才放开
- **R6** 单行口令往返一致、坏口令明确报错、口令二进制里也没有原值
- **R7** 夹具 `video.found=false`（复刻 1.5 末卡无任务点形态）
- **R8** null / 垃圾输入不崩
- **R9** ★ 复现包驱动真状态机，2 拍收敛、计数 +1（**不得空转**）

### 新增文档

`docs/REPRO-BUNDLE.md` —— 为什么不能发 URL、三步用法、包里有什么/没什么、可选参数。

### 验证

- 全量 **48 个 `*.test.cjs` 全绿**；`--self-test` 14 组全过；`lessons-check` 10/10
- **真实执行**两个命令（假 state 目录 → 导出 → 文件 replay / 口令 replay 均 `ok:true`、2 拍收敛）
- 真实执行确认：导出的包内**不含** `enc`/`cpi`/chapterId/cardid/objectid/课程名/人名

## [0.3.6] — 2026-11-26

### 修复（复测 v0.3.5：1.5 死循环 1240 条 / 6 分 50 秒）

复测确认 0.3.5 四项修对：**白播没了**（1.3 只播 1.9 秒就切卡）、**换卡豁免生效**（21 次豁免、0 次计失败）、
**多卡采集全绿**、**计数器活了**（0.3.2 是 0/4，0.3.5 是 1/2）。

新问题是**循环依赖**：

- 并集 `_cardsUnionDone` 是唯一知道「本节全绿」的判据，但它**只在 doneNow.ok 时被调用**；
- `doneNow` ← `isVideoTaskDone`，要求「当前卡有目标任务点且全绿」；
- 末卡（「教学课件」）**0 个任务点** → `done:false` → 并集永远轮不到 → 本节结不了论；
- 该分支还返回 `progress:true`，把「连续 3 次失败」与「连续 9 轮无进展」两个防呆**同时清零**，
  于是 40ms 一圈、峰值 25 圈/秒，只有 `maxRuntimeMs=12h` 兜底。

**修法（方案 A + 安全网；B 排期）：**

| 编号 | 修法 |
|---|---|
| **A1** | 新增 `_trySettleByUnion()`：**不看 doneNow、直接问并集**。全绿 → 计数 + 切节。接入两处：①「当前卡没有目标视频」分支 ②卡片驱动 `if(!next)`（所有卡采集完）。**这一步就把并集从「闸门」升成了「判据」** |
| **A2** | 该分支补 `await humanize.pollDelay()`（原来漏了，40ms 一圈）+ 新增**本节等待上限** `safety.sectionStuckTimeoutMs`（默认 **180s**）→ 超时 `stop('section_stuck')`。宁可停，不可空转 |
| **A3** | `_countSectionOutcome()` 打日志：`本节结算：本次真播过 → completed+1` / `本次没播过 → skipped+1`，带本节标题与本轮累计 —— 否则「1/2 到底哪节记成 completed」查不出来 |
| **C1** | 收尾原因拆分：`toc_end_reached`（后面没节了）/ `toc_all_done`（后面还有节但都完成），两者都进 `NORMAL_STOP` |
| **C2** | 停机前必打一行 `已到收尾点，停机 {reason,current,completed,skipped,maxSections}` |
| **日志限流** | 同一 outcome **10 秒最多 1 条**（`_logThrottled`），避免 1240 条把有效信息淹掉 |

> **没有改 `isVideoTaskDone` 对空清单返回 `false`** —— 复测者明确说这是对的（否则「卡片 frame
> 还没渲染出任务点」的一瞬会被判完成 = 漏刷），`judge.test.cjs` 已固化该行为。

### 新增测试

`engine/d074-no-target-card.test.cjs`（9 项，**按复测者要求先写 red 再修**）：

- **U4a** 末卡无任务点 + 并集全绿 → 20 拍内产出结论、计数恰好 +1、记为 `skipped`
- **U4b** 末卡无任务点 + 并集未全绿 → 不许 advance，且有限拍内 `stop('section_stuck')`
- **U4c** 30 拍里「没有目标视频」日志 ≤ 1 条（原来 30 条）
- **U4d** `toc_end_reached` / `toc_all_done` 可分，且都在 `NORMAL_STOP`

### 新配置项

| 键 | 默认 | 说明 |
|---|---|---|
| `safety.sectionStuckTimeoutMs` | 180000 | 本节「结不了论」的等待上限，超时停 `section_stuck` |

### 验证

- 全量 **47 个 `*.test.cjs` 全绿**；`--self-test` 14 组全过
- 自测日志已可见新行：`本节结算：本次真播过 → completed+1`、`已到收尾点，停机 {"reason":"toc_end_reached"}`
- `lessons-check` 10/10

### 未做（诚实标注）

复测报告的 **方案 B（单一决策点，两刀落地）** 本次未做。本次是 A（收口 + 安全网），
`_trySettleByUnion` 已标注 `TODO(D-074-B)`，等 B 第一刀落地时整段删除。
如果这轮真机还有振荡，就按 B 做彻底分离。

## [0.3.5] — 2026-11-25

### 修复（复测报告 v0.3.2：「谁判定本节完成」要收口）

复测者真机跑 33 分钟（1.1 → 1.5）后的结论：**多卡/多视频/并集 fail-closed 全部确认生效**，
0.2.8 那三个 fail-open 一个都没复现。剩下的问题只有一个根 ——
**本节「是否完成」有三个判据在抢答**，答案不齐就靠日志互相打脸（D-073）。

- **计数收口：`sectionsCompleted` 恒 0 → 修好**
  - 原实现把 `sectionsCompleted += 1` 只写在「视频播完」分支尾部，
    而「提前完成」分支排在它前面 —— 视频一到判定线 `greenEarly` 就变 false，
    控制流被提前分支接走记 `sectionsSkipped`。
    复测里 33 分钟走 4 节，`sectionsCompleted` 恒 0 → `maxSections` 的
    `completed >= maxSections` 永不成立，**「连播 N 节后暂停」整轮没生效**。
  - 修：新增 `_countSectionOutcome()` 作为**唯一出口**，判据是
    「**本节是否真的推动过播放**」（`_playedThisSection`，在 `_markVideoStarted` 里置位，
    覆盖「playSectionVideo」与「P0 恢复播放」两条路径）。
    ⚠️ 刻意**不借** `_startedVideoSrcs` —— 那是「本次运行」级账本、跨节不清，
    实测会把上一节的「播过」带到本节，导致无视频节被误记 completed。

- **A 类：已绿视频白播 → 修好**
  - 复测：1.3 卡 0 的 3424s 视频进节时已 85.9% 且平台标绿，却被 `greenEarly` 推到 98.4%，
    **白播 7 分 19 秒**；而 1.2 同样「进节即绿」36ms 就切走 —— 差别只在第一拍有没有登记 startedHere。
  - 修：`_noteVideoEntry(v, st)` 进节时记录「**平台是否已标绿**」，`_doneAtEntry(v)` 据此判
    「早已看完」→ `greenEarly` 直接返回 false，不再推着播。
    （注意：判据是「进节时平台已绿」，**不是**「进节进度 ≥ 98.5%」——复测案例进节 85.9% 就已绿。）

- **B 类：1.5 收尾振荡 → UNRECOGNIZED_PAGE exit 2 → 修好**
  - 根因：`_videoSeenThisSection` 从卡 0 带过来，切到「教学课件」卡（无视频）后
    被判成「视频曾经出现又消失」→ `failures` 累加 3 次 → FATAL。
  - 修：该分支区分三种情形 ——
    1. **刚切过卡**（`_recentlySwitchedCard()`，默认 8s 豁免窗口 `safety.cardSettleMs`
       实为 `cardSwitchSettleMs`）→ 视频消失属预期，不计数；
    2. **当前卡本来没有目标视频**（`_currentCardHasNoTargetVideo`）→ 交回卡片驱动，不当异常；
    3. 其余才算真异常。

- **切卡守卫改为「本卡目标是否判定完成」（B3）**
  - 原守卫要求 `!paused && !ended`（即「播到结束才允许切卡」），这是白播的另一半原因。
  - 修：`_currentCardTargetsSettled(st)` —— 本卡 pending 为空，或平台已标绿，就允许切
    （播放器还在播也切）。**不再比 98.5/100**。没有播放器元素时不阻塞。

- **failed 卡不得参与并集通过（B8，fail-closed）**
  - 原实现 `if (r.failed) continue` 跳过失败卡 → 并集可以虚 `true` → **既漏刷又虚增计数**。
  - 修：`if (r.failed) return false`；并在采集失败时 `_stopOnCardCollectFailed()`
    → 默认停机 `card_collect_failed`（`safety.stopOnCardCollectFailed: false` 可关，
    关掉时仍**绝不判本节完成、绝不 +1**）。

- **`learn.json` 的 `sections[]` 不再被冲掉（复测报告七）**
  - `reportLearn` 原实现整份覆盖 → 只能看到当前节，「保留最近 50 节」形同虚设。
  - 修：合并写入，保留既有 `sections`。

- **补 `adapters.typeInto` 实现**
  - 契约早声明了但 CDP 层一直没实现 → 每次启动打印
    「adapter 未实现契约方法 → typeInto」（复测报告七的噪声）。
  - 修：先真实点击聚焦 + `Input.insertText`。

- **日志语义（复测报告七）**：不再出现「当前节已看完（超星已确认）」紧跟
  「仍有其他卡片未完成，暂不切节」这种自相矛盾——并集判定先行，日志按最终结论输出。

### 新增测试

- `engine/d073-section-outcome.test.cjs`（18 项）：G1 计数唯一出口（含「不借跨节账本」）/
  G2 进节即绿不白播 / G3 切卡守卫 / G4 换卡豁免 / G5 无目标视频卡 / G6 采集失败停机+fail-closed /
  G7 `sections[]` 不被冲掉。
- 变异测试保持 **25 条**，**25/25 全部被捕获**（M12 随语义更新为「回退到旧 bug」）。
- `lessons-check` 的 L3（锚点唯一性）**当场抓出 M12 锚点失效** —— 这正是它存在的意义。

### 说明

- 全量 **46 个 `*.test.cjs` 全绿**，`--self-test` 全部通过（且自测 1/3 的计数已正确：
  `sectionsCompleted=2 / sectionsSkipped=1 / quizzesAnswered=1 / max_sections_reached`）。
- 新配置项：`safety.cardSwitchSettleMs`（默认 8000）、`safety.stopOnCardCollectFailed`（默认 true）。
- **仍需真机复测**：1.1/1.2 进节即跳过、1.3 播完卡 3 四条且 completed+1、1.5 不再 exit 2。

## [0.3.4] — 2026-11-24

### 修复：UI 没有跟上引擎（设置页缺口）

审计「引擎加了功能、设置页有没有跟上」时发现的缺口：

| 引擎能力 | 加入版本 | UI 原本 | 现在 |
|---|---|---|---|
| `video.playbackRate`（播放倍速） | **0.3.0（D-066）** | **完全没有入口** | ✅「开始」页新增倍速下拉 |
| `safety.targetKinds` | 0.3.2（D-070） | 无 | 刻意不露（高级项，默认值已覆盖正常场景） |
| `safety.cardDetectTimeoutMs` | 0.3.1（D-069） | 无 | 刻意不露（内部安全阈值） |

> **为什么倍速必须补**：D-066 里定的是「默认 1 倍速，高倍速由使用者自己开」——
> 但设置页没有开关，这句话就落不了地，只能手改 `config.json`。

- 新增「播放倍速」下拉（`data-cx-video-rate`）：1 / 1.25 / 1.5 / 1.75 / **2**（上限 2，克制）
- 选 >1 时给出风险提示：**⚠ 高于 1x 可能被判学习异常（建议 ≤2x）**
- 保存体 `video: { ...原有 video 字段, playbackRate }` —— **展开合并**，
  不会把 `mute` / `progressDoneRatio` 冲掉（这点有测试反向钉死）
- 回填读 `config.video.playbackRate`，缺省 **1**

### 新增测试

`scripts/ui-video-rate.test.cjs`（26 项）：

- **U1** 默认 1、有控件、5 档选项、**不提供 >2x**、有风险提示
- **U3** 保存体用展开语法合并 video；**反向断言**「不许写成裸对象」（那会丢其它字段）
- **U4** 回填路径正确
- **U5** **真实渲染**：seed 注入 1/1.5/1.75/2 → 下拉当前值必须等于该值、选项集合稳定

### 说明

- 全量 **45 个 `*.test.cjs` 全绿**（含 `ui-render` 全 12 组），`--self-test` 通过。
- 顺带确认：`saveCfg` 是「浅合并 + `ai` 深合并」，UI 不发送 `video`/`safety` 时它们原样保留，
  **不存在「保存配置把新字段冲掉」的问题**（本次审计一并验证）。

## [0.3.3] — 2026-11-24

### 修复（由新增的「教训静态检查」扫出来的 18 处潜伏缺陷）

复盘时把 `docs/LESSONS.md` 的教训落成 `scripts/lessons-check.cjs`，
**它第一次运行就抓到我自己探针里的 18 处转义缺陷** —— 全是「单反斜杠写在模板字面量里被吃掉」
导致正则语义丢失，肉眼与既有测试都没发现（4 个测试文件全绿）。

| 探针字符串里实际是 | 应为 | 后果 |
|---|---|---|
| `/(^|s)btnSave(s|$)/` | `/(^|\s)btnSave(\s|$)/` | 「保存按钮」按 class 判定失效（退化成匹配字母 s） |
| `/trues*ors*false|判断/i` | `/true\s*or\s*false|判断/i` | **判断题识别失效** → 判断题被当单选题处理 |
| `/^[A-H][、.．]s*/` | `/^[A-H][、.．]\s*/` | 选项前缀（`A、`）剥离不干净 |
| `/剩余s*[:：]?s*(d+)s*次/` | `/剩余\s*[:：]?\s*(\d+)\s*次/` | **「剩余 N 次」解析失效** → 随堂题剩余次数读不到 |
| 另有 13 处（`正确答案` 解析、章节标题、tocItem 的 `\d`/`\.` 等） | — | 同类语义丢失 |

- 修法：探针模板字面量内的正则转义**全部双写**（18 处），探针 `version` 12 → **14**。
- 全量 44 个测试文件仍 0 失败（说明这些缺陷是**测试覆盖不到**的路径，不是测试写错）。

### 新增（把教训变成能失败的检查）

`scripts/lessons-check.cjs`（4 组 / 10 项断言）：

| 检查 | 抓什么 |
|---|---|
| **L1** 探针源码内禁止孤立单反斜杠 | 上面的 18 处；必须**扫文件源码**而非字符串值（`\\s` 在字符串里就是 `\s`，无法区分） |
| **L2** 探针内容哈希锁（`engine/probe-version.lock.json`） | 改了探针行为却忘 bump `version` → 页面沿用旧探针、修复**静默不生效** |
| **L3** 变异条目自检 | `file`/`test` 不存在、`old` 锚点出现 0 次或 >1 次（>1 会打到错误位置，我因此浪费过数轮） |
| **L4** D 编号唯一 | 决策文档编号重复 |

已接入 `scripts/pre-push-check.cjs` 与 `.github/workflows/ci.yml`。

### 说明

- 全量 **44 个 `*.test.cjs` 全绿**，`--self-test` 通过，`lessons-check` 10/10。
- 配套文档：`docs/LESSONS.md`（97 提交 / 66 条决策的数据复盘：`fix : feat ≈ 2.1 : 1`、
  7 次「补批提交」、修复来源几乎全在真机与破坏测试）。

## [0.3.2] — 2026-11-24

### 新增（复测报告建议的两项遗留）

- **D-070 ① `targetKinds` 可配置**（复测建议 (4)）
  - `safety.targetKinds`，**默认 `['video','audio']` —— 刻意保持历史行为**（既有的
    `sectionVideosDone` 就是只认 video/audio）。接答题后可改成 `['video','quiz']`，
    连播/切节判据会自动跟随。
  - `judge.js` 新增 `DEFAULT_TARGET_KINDS` / `normalizeKinds()` / `isTargetKind()` /
    `areTargetTasksDone()`（复测者建议的统一出口）。
  - 非法值（`[]` / `null` / `''` / 非数组）一律回落默认；含垃圾项**不崩**，
    且绝不会因此误判「已完成」（`total===0` → `ok:false`）。
- **D-070 ② 本节卡片采集表落盘**（复测建议 (2) 后半段）
  - `state-bus.reportSection(entry)`：按 `chapterId` **upsert** 进 `learn.json` 的
    `sections[]`，最多保留 50 节，带 `collectedAt`。
  - `machine._persistSectionState()`：每记录一张卡就落一次，
    内容 `{chapterId, title, kind, total, cards:[{cardid,num,title,collected,media,finished,failed}]}`。
  - **跨运行只作提示**：切节判据仍以平台任务点为准（平台可能把进度退回）。
    已加测试钉死「历史 sections 不参与判定」。

### 修复（写测试时暴露）

- `_recordCurrentCard` 直接 `this._cardScan.get()` —— 若该方法先于
  `_ensureCardsScanned` 被调用（测试/未来重构），会 `TypeError` 并被兜底 `catch` **静默吞掉**，
  表现为「什么都没发生」，极难排查。已加防御性初始化。

### 新增测试

- `engine/d070-targetkinds-state.test.cjs`（33 项）：
  A1 默认行为不变 / A2 显式 `[video]` 忽略 audio / A3 `[video,quiz]` 预留 /
  A4 非法值回落且不误判 / A5 stale 不给结论 /
  B1 upsert 跨节共存 / B2 无 chapterId 不写不崩 / B3 50 节上限 /
  B4 落盘不影响判定 / B5 machine→state-bus 端到端串联。
- 变异测试扩到 **25 条**（M22–M25 专打本次），**25/25 全部被捕获**。

### 说明

- 全量 **44 个 `*.test.cjs` 全绿**，`--self-test` 通过。
- 复测者提的三个问题，本次全部落地：
  ① 采集超时 15s（v0.3.1 已有）② `targetKinds` 配置化（本版）③ `maxSections` 语义保持
  「真正播完的节数」（v0.3.1 的 `greenEarly` 修复后自然生效）。

## [0.3.1] — 2026-11-24

### 修复（复测报告 v0.2.8：多卡节漏刷 / 并集闸门 fail-open）

复测者连续跑 3h51m（1.1 → 1.7.1）后反馈：多卡切卡只在首节生效，1.3 多卡节
**pending 从 7 到 7、25 分钟一次没减**，后卡 6 个任务点一个没播。根因是三处 fail-open。

- **D-069 ① 并集闸门 fail-open（漏刷的核心）**
  - `_cardsUnionDone` 原先只遍历「扫到过的卡」——没扫到的卡根本不在表里，
    因此这个「并集」实际是「已扫卡的并集」，**天然返回不了 false**；
    且不校验 chapterId，1.3 拿上一节的 7/7 判定 true 直接放行。
  - 修：改为 **三态 + 绑 chapterId + 未采集即 fail-closed**：
    `multi` 时每张卡都必须「已采集且目标任务点全完成」；`pending`/`timeout` 一律返回 `false`
    （不是 `null` —— `null` 会被上层当成「无法判定 → 按旧逻辑切节」）。
- **D-069 ② 卡片采集改成显式三态，超时停机而不是静默降级**
  - 进节时一次性采集：`multi`（>1 张）/ `single`（1 张）/ `none`（无卡片条或探针缺失）。
  - 「读到成功但列表为空」判 `none`（确认无），只有**读取失败**才继续等 ——
    否则「已看完的小节」会被拖到超时停机。
  - 超过 `safety.cardDetectTimeoutMs`（默认 **15s**）→ **停机报错 `card_detect_timeout`**，
    附 li 数 / frame 数。刻意不降级成「当单卡继续」，那正是本次漏刷的形态。
- **D-069 ③ 切卡不再重复点击同一张卡**
  - 复测日志里同一张卡 952ms 内被切了两次（页面白重载一遍，起播多花 7.4 秒）。
  - 修：点完立刻进 `_cardAwait`，**等采集完成期间绝不重复点击**；同一张卡仍限 3 次上限。
- **D-069 ④ 平台提前标绿不再直接切节**（复测第 (5) 条）
  - 超星大约在 **86%** 就把任务点标绿。原实现 `doneNow.ok` 直接 `sectionsSkipped+1` 并切节，
    于是「连播 → 记账确认 → 并集闸门 → 计数」整段被跳过：每个视频后 10~14% 从未播放、
    `sectionsCompleted` 恒为 0（于是 `maxSections` 彻底失效）。
  - 修：用 `greenEarly` 区分「本次起播后被动标绿」（→ 继续播到判定线）与
    「进来时本来就绿」（→ 该跳就跳，不额外耗时）。

### 新增测试

- `engine/d069-union-gate.test.cjs`（22 项）：F1 清账 / F1b 单卡不介入 / F1c 确认无
  / F1d 限次 / F2 并集 fail-closed（含 pending、timeout、换节、未采集） / F3 不重复点击
  / F4 提前标绿不切节。
- 变异测试扩到 **21 条**（新增 M18–M21 专打 D-069），**21/21 全部被捕获**。
  其中 M14 首轮「漏测」查实是**变异脚本配置错**（test 目标指错文件），已修。

### 说明

- 全量 **43 个 `*.test.cjs` 全绿**，`--self-test` 通过。
- 新配置项 `safety.cardDetectTimeoutMs`（默认 15000）。

## [0.3.0] — 2026-11-23

> **工程基线版（独立版本线）**：`main` 继续修 bug（0.2.x），本线专做工程化改造。
> 起点对标四个参考库：ocsjs（发版流水线）、chaoxing/Samueli924（provider 插件化）、
> cxmooc-tools（单点维护的宿命）、SuperAutoStudy（架构表演的反面）。

### 修复

- **CI 从不跑测试（最严重）**：`.github/workflows/ci.yml` 原先只做 `node --check` + JSON 校验
  + `--self-test` + 密钥扫描，**38 个 `*.test.cjs` 一次都没在 CI 跑过**。等于测试只是本地习惯。
  已把「全量测试」与「版本一致性守卫」加入 CI。

### 新增

- `scripts/run-all-tests.cjs`：全量测试统一入口（CI / pre-push / 本地共用同一命令）。
  - 用**退出码**判定（不解析输出文本 —— 文本判定曾被「计失败」这类标签误伤）；
  - 子进程 `stdio:'inherit'`（管道捕获在 Windows 受限环境下会 EPERM）；
  - 失败也跑完全部再汇总。
- `scripts/pre-push-check.cjs`：push 前门禁 —— 全量测试 + `--self-test` + 版本一致性，
  任一失败拒绝 push（逃生口 `git push --no-verify`）。对标 ocsjs 的 `.husky/pre-push`。
- `scripts/install-hooks.cjs`：把门禁装进 `.git/hooks/pre-push`。
  **不引入 husky**——本项目「零 npm 依赖」是卖点，引 husky 会要求 contributors `npm install`。

- **题库/AI「传输通道」provider 注册表化（D-065）**：`machine.js::_aiTransport` 原来是写死的两个
  if 分支（宿主回调 / 直连 OpenAI 兼容），加供应商要改函数本体。现抽成
  `engine/src/core/ai-providers.js`：
  - `AnswerProvider` 基类（`available()` / `ask()` 必实现，`setFeedback()`/`close()` 可选空实现
    —— 比纯抽象类更好扩展，照 chaoxing 的 `Tiku` 设计）；
  - `PROVIDER_REGISTRY` 内置 `host`（宿主回调）/`direct`（直连），
    `registerProvider(name, factory)` 可加新题库/新模型通道，**核心一行不动**；
  - `createTransport()` 按 `cfg.ai.providers` → `cfg.ai.channel`（`session`=host 优先 /
    `direct`=直连优先）决定顺序，**按序回退**：某通道抛错或返回空文本 → 自动试下一个；
    全部失败才抛 `ALL_PROVIDERS_FAILED`（错误里带每个通道原因），无可用通道抛
    `NO_AVAILABLE_PROVIDER`（**绝不静默假装答了题**）；
  - 契约不变：`ai.js` 的 `decide/decideBatch` 完全不动，`(prompt,image) → {ok,text,model,by}`。
- 新增 `engine/ai-providers.test.cjs`（22 项）：注册表/顺序/available 过滤/回退链/全失败/无通道
  + 破坏场景（供应商构造抛错不影响其它、非字符串返回、`available=false` 不进链、图片 data URL 透传）。
- **真鼠标点不动时，用「页内 JS play()」兜底 + 可配倍速（D-066）**
  点播放按钮要过坐标/滚动/命中三道关（D-048~D-063 那一串）；而 play() 是方法调用，
  完全不吃坐标。故设计成 **B 档：真鼠标优先 → 失败才 JS 兜底**。
  - 新增探针 `__cx.playByObjectId(oid, rate)`：按 objectid 精确命中该 frame 内的 `<video>`，
    静音 →（rate≠1 时）设 `playbackRate` → `play()`；`play()` 的同步抛与 rejected Promise
    **都不向上放大**，真正是否起播仍由 `_verifyVideoStarted`（currentTime 前进）判定。
  - `playSectionVideo`：点击失败 → `_playByObjectId` 兜底；兜底成功也只算「调用成功」，
    仍要过验证；兜底也失败则 reason 标明 `+js-fallback-failed(...)`。
    **不回退去点别的播放器**（只针对同一个 objectid）。
  - 性质说明：这是属性/方法调用，与本仓库长期使用的 `muteIfPossible()`（`v.muted = true`）同性质，
    **不是合成点击**，也不伪造任何进度上报。
  - 倍速 `video.playbackRate`：**默认 1（不改页面）**；仅 ≠1 时写入，校验区间 0.25–4。
    高倍速有被平台判异常的风险，由使用者自行按需开启。
  - 前提：浏览器启动参数已含 `--autoplay-policy=no-user-gesture-required`（`args.js` 已在用），
    否则无手势的 `play()` 会被拒。
- 新增 `engine/playback-fallback.test.cjs`（29 项）：探针层（命中/无匹配/无 video/rate=1 不写/
  rate=1.5 写入/play 同步抛/rejected Promise 不冒泡/非法倍速被吞）+ 机器层（点击成功不走兜底/
  兜底成功需过验证/兜底失败带原因/调用成功≠真播/rate 传递/兜底返回非对象不崩）。
- **破坏测试（第二批）查出两处真洞并修复（D-067）**
  - **未加载视频时兜底失效**：`playByObjectId` 按 `currentSrc` 里的 32-hex 匹配 oid，
    但未加载的视频 `currentSrc` 是空串（`preload=none`）→ 必然 `no-such-video`，
    兜底在「最需要它的场景」反而不生效。修为：匹配失败且**该 frame 只有 1 个 `<video>`** 时认它。
    安全边界保留：多播放器且都匹配不上 → 仍明确失败（带 `videoCount`），**宁可不播也不误播**。
  - **卡片扫描未完成就放行切节**：`_cardsUnionDone` 只看已记录的卡；2 张卡只扫 1 张且已全绿时
    返回 true → 跳过未扫卡片直接切节。修为：记录 `_cardScanTotal`，扫描未完成返回 **false**
    （不是 null，否则被当作「无法判定→按旧逻辑切节」）；连续 >8 拍扫不到则记 failed 有界放弃，防卡死。
  - 新增 `engine/playback-chaos2.test.cjs`（11 项）；变异测试扩到 **14 条**（M13/M14），
    14/14 全部被捕获；探针 version 10 → 11。
- **破坏测试（第三批）再查三处问题并修复（D-068）**
  - **切节不清卡片账**：`_ensureCardsScanned` 里「无卡片条就 return」早于 secKey 判断，
    导致新节沿用上一节的 `_cardScan`；上节若有未完成卡，新节会被 `_cardsUnionDone=false`
    **永久卡住**。修为：secKey 判断前移，切节即清账。
  - **倍速路径偷调 play()**：`_applyPlaybackRate` 复用 `playByObjectId`（会再 play 一次），
    且多视频帧 oid 匹配不上时**静默丢倍速**。修为：探针拆出 `setRate()`（只设 `playbackRate`，
    不 play），失败打 warn 并带 reason/videoCount。
  - **同一张卡被连点**：卡片扫不到任务点时「每拍再点一次」，实测被连点 8 次（风控风险）。
    修为：按 cardid 限次，>3 次记 failed 并继续（实测降到 3 次）。
  - 新增 `engine/playback-chaos3.test.cjs`（19 项）；变异测试扩到 **17 条**，17/17 捕获
    （M17 首次漏测 → 补「同一张卡最多点 3 次」断言后才抓到）；探针 version 11 → 12。
### 说明

- 本地实测：**38 个测试文件 / 0 失败 / 358s**。
- 本线后续计划（未做）：发版一条命令（`scripts/release.cjs`）、题库/AI provider 注册表化、
  瘦身 `chaoxing-autolearn.v1.js`（413KB）、docs 索引页。详见
  `E:\20_Projects\_refs\_REPORT-dsh-cx-learn-vs-refs.md`。

## [0.2.8] — 2026-11-23

### 新增

- **一节多「知识卡片」支持（D-064，`knowledge/cards?...&num=0/1/…`）**
  复测者实测：一节可能有 1–4 张「知识卡片」（视频区/教学课件/教案/其他），
  原先只读当前挂载那张，导致「当前卡播完就切节」，其余卡的视频从未播放。
  - **探针**：新增 `cardsInfo()` 与 `resolve('cardsTab')`。切换条是外层 `studentstudy`
    文档里的 `ul.prev_ul > li[cardid][onclick=changeDisplayContent(seq,total,…)]`；
    它和「章内子任务」（1视频/2章节测验）**同名 ul.prev_ul 但不同实例**，
    所以只认「`onclick` 含 `changeDisplayContent` 且带 `cardid`」的 li，避免误点章节测验。
  - **引擎**：`_ensureCardsScanned` 逐卡激活（真鼠标点外层 li）→ 轮询「cards frame 里
    `.ans-attach-ct > 0`」（实测 155ms 换 frame、883ms 任务点可读；上限 5s，不用固定 sleep）。
    单卡节（`total<=1`，实测 6 节里 4 节）**优雅退化、不切卡**；播放中途不切卡；
    切卡失败只试一次并记 `failed`（不循环重试）。
  - **并集判定**：`_cardsUnionDone` —— 本节**所有卡片**的 media 任务点全部 finished 才允许切节；
    两处切节闸门（「视频任务已完成→切节」与 playedEnough 末尾）都加了拦截，
    还有卡未完成时按「等平台记账」处理（`WAIT_VIDEO_CONFIRM`，run.js 已豁免不会误判无进展）。
  - 已知：切卡后 **cards frame id 不变**，只有其**子 frame** 全死；本实现不缓存子 frameId，
    `gatherState` 每拍重新枚举 frame 树，天然规避。

### 修复（开发中自暴露）

- `PAGE_PROBE_SRC` 是模板字面量，其中**正则可写单反斜杠会被吃掉**（`\d`→`d`）导致探针语法错误。
  新代码统一双写（`\\d` / `\\s`）。`node --check` 查不出这类问题，只有真跑测试才会暴露。

### 新增测试

- `engine/cards-switch.test.cjs`（27 项）：选择器鉴别（不误点章节测验）/ 定位与越界 /
  单卡退化 / 双卡切到未扫卡 / 播放中不切 / 切卡失败只试一次不循环 / 并集判定 5 种情形。

### 说明

- 全量 **38 个 `*.test.cjs` 全绿**，`--self-test` 通过。
- **尚未真机验证**：本地账号无「多卡片（num>0）」章节，需复测者按其实测几何与时机确认。

## [0.2.7] — 2026-11-22

### 修复

- **D-061 补强：滚动落位是异步的，`behavior:'instant'` + 引擎侧 450ms 重查（D-063）**
  - 0.2.6 的 `scrollChainIntoView` 在 `scrollBy` 之后**立刻** `rectOf` 复测。若页面带
    `scroll-behavior:smooth`，滚动是**动画**，两次 pass 都在落位前量 → 仍会恒定
    `still-outside-viewport`。**这正是 D-048 记过的同一类病**（滚动异步，滚完不能立刻量），
    0.2.6 复发了。
  - 修①：页面侧改为 `topWin.scrollBy({left, top, behavior:'instant'})`（老内核回退数字形式）。
  - 修②：引擎侧 `clickFound` 在拿到 `hit-test-blocked` / `still-outside-viewport` 后
    **等 450ms 重查一次**再判失败/降级（只重查一次，不循环）——把 D-048 的「等一拍」放到
    真正能 `await` 的层。

### 新增

- `engine/scroll-chaos.test.cjs`（20 项**破坏性**测试）：smooth 动画未完成 / 顶层 scrollBy 抛错 /
  跨域取不到坐标 / 视口 0×0 / 容器滚不动 / 已居中 / 异步落位重查 / 持续出界有界失败。
  其中 smooth 场景若不用 `instant` 必红——这条当场抓出了 0.2.6 的缺陷。

### 说明

- 全量 **37 个 `*.test.cjs` 全绿**，`--self-test` 通过。
- 破坏测试同时抓到一处回归：改为对象形式 `scrollBy` 后旧 `probe-contract §4` 的 fake 只接数字参数，
  已同步修正（这正是破坏测试的价值）。
- **仍需复测者在真实环境确认**（本地账号无「长 iframe + 可滚动 PDF 前置」章节）。

## [0.2.6] — 2026-11-22

### 修复

- **「still-outside-viewport 恒失败」（D-061，复测反馈）**：当一节的靠前任务点是可滚动 PDF 阅读器时，
  后面的视频被压在下方；`knowledge/cards` iframe 高 3302 > 浏览器视口 802，它自身不滚、
  只能被外层 `studentstudy` 滚。旧实现只在元素自己那层文档 `scrollIntoView`（滚不动父级），
  且「把整个 iframe 元素滚进视口」也不保证 iframe **内部**目标可见 → 恒定出界 → 3 次失败后
  `UNRECOGNIZED_PAGE`。
  修：`scrollChainIntoView` 增加「用绝对坐标直接滚最外层文档」——`rectOf` 已累加整条 frameElement 链
  （含各层实时滚动），据此 `window.top.scrollBy` 把目标中心对到视口中心，迭代 2 次。
  不用滚轮/拖拽（指针落在可滚动子容器上会被吃掉）。探针 version 8→9。
- **失败日志吞掉 reason（D-062）**：`恢复播放失败（未找到播放控件）` 原来只打 `{layer: r.layer||0}`，
  失败分支没有 layer 字段恒输出 0，真正的 reason 被吞，外部无法定位。现在打印 `reason/note/rect`；
  同时 `clickFound` 对 `videoToggle` 失败会回传 `note`/`rect`。

### 新增

- `probe-contract.test.cjs` §4：滚动数学单测——模拟「iframe 高 3302 > 视口 802」，
  断言 `scrollBy` 位移≈1030、目标中心落到视口中心 401。

### 说明

- 全量 36 个 `*.test.cjs` 全绿。
- **尚未真机验证**：本次修复依据复测者的实测数据与原理解析，需对方在真实环境复测确认。

## [0.2.5] — 2026-11-21

### 修复

- **视频身份层根因（真探针契约测试暴露）**：
  - `videoState()` 从不返回 `objectid` → `_videoMatchesPending()` 永远匹配失败 →
    多视频节 `st.video` 恒选 progress 最大的（即已播完的 video1），走不到「点第 2 个」。
    修：`videoState()` 从 `currentSrc/src` 抽 32-hex 补 `objectid`。
  - `gatherState()` 从不赋值 `st.videos` → `_verifyVideoStarted` 兜底与 `_dumpStuckVideos`
    诊断读到的都是 `undefined`/`[]`。修：补 `st.videos = allVideos`。
- **起播验证核对 objectid（堵「播错视频静默通过」）**：`_verifyVideoStarted` 旧逻辑只要
  「该帧里有视频在动」就判成功，点了相邻/错的 iframe 也会通过。修：读该帧视频 objectid，
  与目标不符判 `wrong-video` 失败（空 src 的仍放行）。
- **内核崩溃恢复路径 ReferenceError**：`onUnexpectedClose` 里写成裸调用
  `.then(() => _onCdpLost(kind))`，而它是 adapter 方法 → 触发即
  `ReferenceError: _onCdpLost is not defined`，崩溃恢复完全失效。修：`this._onCdpLost(kind)`。

### 新增

- `engine/probe-contract.test.cjs`：在 vm 沙箱里执行**真实的** `PAGE_PROBE_SRC`/`videoState()`、
  走**真实的** `gatherState()`，断言真探针字段契约（objectid / st.videos / st.video 归属），
  并锁 `_verifyVideoStarted` 的 objectid 校验。
- `engine/cdp-recovery.test.cjs`：锁崩溃恢复路径不再裸调用 `_onCdpLost`。
- `scripts/release-guard.cjs` + `release-guard.test.cjs`：发布前校验
  `package.json.version == CHANGELOG 顶部`，堵元数据静默漂移（曾出现 0.2.0/v0.2.3/0.2.4 三处不一致）。
- `publish-public.cjs` 发布前先跑版本一致性守卫。

### 说明

- 全量 36 个 `*.test.cjs` 全绿，`--self-test` 通过。
- 真机已验证（2.2）：两个视频均真实起播；本版进一步修正「谁才是当前视频」的身份判定。

## [0.2.4] — 2026-11-21

### 修复

- **多视频节第 2 个视频「点了不起播」的真因（D-055，真机端到端复跑发现）**：
  D-054 的反查补齐已能定位第 2 个视频的子 iframe，但真机仍 `video_task_unreachable`。三层原因：
  - **跨帧滚动**：第 2 个视频在 `cards → video` 双层 iframe 且位于视口下方，`el.scrollIntoView()`
    只滚自己那层、滚不动父 frame → 命中测试失败。新增 `scrollChainIntoView`：沿 frame 链
    把每层 iframe 在父 frame 里滚进可视区后再取坐标。
  - **点错元素**：按 objectid 命中的是 `<video>`，但未起播时最上层是 `.vjs-big-play-button`
    → 改用 video 做命中测试必失败。改为：目标未起播且本播放器有可见大播放按钮时，点那个按钮。
  - **偷偷降级**：`clickFound` 在 `hit-test-blocked` 时降级 `el.click()`（违反红线且对 `<video>`
    无效）→ 现在对 `videoToggle` 一律不降级，点不中即失败透出。
  - 探针 `version` 7 → 8（强制页面重装新探针）。
  - 真机 A/B 验证：修复前 `paused=true t=0` 失败；修复后真鼠标点 → `dur=2764, rs=4, paused=false` 起播。
    附带：第 2 个视频真实时长 2764s（≈46 分钟）。

- **课程入口点击彻底打通（D-045~D-052，真机实测驱动，共 8 次提交）**：
  入口从「点卡片没反应 / 反复失败」修到「第 2 次点中」，最终定位到确定性根因：
  - **D-045 布局漂移**：图片卡片懒加载导致 `boundingRect` 在加载中漂移。改为点前等布局稳定
    （连续两次坐标一致）+ 点后最多 3 次真实鼠标重试。
  - **D-046 点错 `<a>`**：同一 courseid 有多个 `<a>`（侧栏缩略图 x=180 vs 主卡片 x=740），
    旧实现只取第一个。改为收集全部候选 + `elementFromPoint` 命中测试 + 优先面积大的。
  - **D-047 懒加载不可点**：元素在 DOM ≠ 可点（骨架屏）。改为定位前轮询等「至少一个候选可点」，最多 25s。
  - **D-048 滚动异步**：`scrollIntoView` 后立刻取 rect 拿到视口外坐标（y=1171 vs 视口 803）。
    改为滚动后等 450ms + 校验 `inViewport`。
  - **D-049 target 未激活 / 同标签跳转未识别**：新增 `bringToFront()`；同标签跳转必须比较
    点击前后 URL 差异（只看「像不像课程页」会误判，`regression-chaos` 抓到）。
  - **D-050 attach 后 target hidden**：`visibilityState=hidden` 会丢合成鼠标事件 →
    `Page.bringToFront` + `Emulation.setFocusEmulationEnabled` + 可见性日志。
  - **D-051 页面内点击探针 `__cxClickProbe`（长期保留）**：记录 mousedown/up/click 次数、
    实际 `clientX/Y`、命中元素、是否在 `<a>` 内、`visualViewport`/scroll/zoom。
    第一次把问题从「点了没反应」定位到「坐标错位」。配套自适应校正（D-052 后降为兜底）。
  - **D-052 真根因：双重取中心**：`locateCourseLink` 返回中心点，`cdp.js` 的 `click()` 内部
    又加一次 `w/2,h/2` → 中心被加两次，实际点 = 元素**右下角**（偏移恒为 `(w/2,h/2)`，
    与机器/分辨率无关）。修：`locateCourseLink` 额外返回 `left/top`，点击传左上角。
- **登录成功后反被判 stale（D-053）**：`spawnEngine` 的 exit 处理器对所有进程都墓碑化
  `browser.json`，而登录进程是短命进程、退出即 pid 死 → 每次登录成功都自毁。
  改为只有看课任务（`isWatchRun`）退出才墓碑化，登录/预检/自测一律不动 `browser.json`。
  ⚠️ `index.js` 属后端，需重启 DSH 生效。
- **多视频节第 2 个视频起播失败（D-054）**：真机 dump 证实每个视频在独立
  `ananas/modules/video` 子 iframe 里，`cards` frame 自身 `querySelectorAll('video')=0`，
  常规探针汇总得到空 `videos` → 挑不出候选。修：`_enrichVideosFromFrames` 按 pending 的
  objectid 逐个 video 子 iframe 读 `currentSrc` 抽 32-hex 比对补齐；进度基线与起播验证
  优先在该候选自己的 frame 内进行，读不到再回退全局汇总；验证窗口 4000→6000ms。
- **多视频节第 2 个视频「点了不起播」的真因（D-055）**：D-054 补齐后仍失败，三层原因：
  ① 第 2 个视频在 `cards→video` 双层 iframe 且位于视口下方，`el.scrollIntoView` 只滚自己那层、
  滚不动父 frame → 命中失败（新增 `scrollChainIntoView` 沿 frame 链滚进视口）；
  ② 按 objectid 命中 `<video>` 但未起播时最上层是 `.vjs-big-play-button` → 改点该按钮；
  ③ `clickFound` 在命中失败时降级 `el.click()`（违反红线且对 video 无效）→ videoToggle 不再降级。
  探针 version 7→8。真机 A/B：修复后真鼠标点 → `dur=2764 rs=4 paused=false` 起播。
- **多视频节「已起播、等平台记账」被误判为「无进展」而停机（D-056）**：第 2 个视频真起播后、
  服务端未记账时返回 `WAIT_VIDEO_CONFIRM`（progress:false），但 `run.js` 无进展判停只豁免
  `WAIT_LOAD`/`TASKPOINT_WAIT` → 9 轮后误报 `UNRECOGNIZED_PAGE`。修：当作有意等待（重置计数）+
  专用上限 `safety.maxVideoConfirmTicks`（默认 1200），超限以 `video_confirm_timeout` 停。
  真机：修复后 `running=True` 持续等待、不再误停。

### 新增

- `engine/multi-video-iframe.test.cjs`（28 项）：用真机 frame 结构复刻，锁定 D-054 反查补齐；
  §6/§7 锁 D-055（videoToggle 命中失败不调 jsClick、scrollChainIntoView、big-button 目标）；
  §8 锁 D-056（WAIT_VIDEO_CONFIRM 豁免 + maxVideoConfirmTicks）。
- `engine/regression-chaos.test.cjs`（35 项）：覆盖 D-039 三本账清零、`_verifyVideoStarted`
  传不存在 objectid、`_pickUnplayedVideo` 退化输入、`/json` 返回空、enc 分级源码断言等边角。

### 说明

- 全量 33 个 `*.test.cjs` 全绿，`--self-test` 通过。
- **待真机端到端**：D-054 的第 2 个视频真的起播（需等 834s 的第 1 个播完，~14 min）。
- **已知未修**：`/stop` 之后会话变 stale（D-053 只覆盖「登录进程退出」这条路径）。

## [0.2.3] — 2026-11-18

### 修复

- **一节多视频：第 2 个视频起不来导致 108 次空转**（D-039，Issue #1 复测反馈）：
  - 动作带目标：`videoToggle` 支持按 `objectid` 精确点播（以前固定点第一个 `<video>`）
  - 起播验证：点完轮询 4s，`paused===false` 或 `currentTime` 前进 >0.5s 才算成功
    （以前点完就 `return ok`，失败不可见）
  - 账本改按 `objectid`（以前按 `src`，MSE 空 src 时全塌缩成一个键）
  - 「尝试」与「成功」解耦：点击**之前**写 attempted；单候选试满 3 次即排除
  - 候选耗尽分两种收口：确实起播失败 → 停机 + 诊断快照；只是等平台记账 → 继续等
- **「答题」圆点假绿灯**（D-040）：以前只看 `ai.enabled`。`chapterQuiz=skip` 时引擎根本不碰
  章节测验、AI 一次都不会被调用，灯却还是绿的。改为 **AI 启用且章节测验策略不是 `skip`**
  才绿，否则灰（与 D-029「选课」假绿同类）。
- **课程入口三处真机 bug**（D-041/D-042/D-043/D-044，实测化工热力学）：
  - **D-041 进了残留旧页**：选页正则含 `mycourse/studentstudy`，且点击后无新页时
    fallback 到 `coursePages[last]` → 实测池里残留两个旧 `studentstudy`
    （`643076150`/`643076170`）被当成「进入成功」，进旧页 → 无有效 enc →「温馨提示」
    → 1 frame / `tocFound=false` → `UNRECOGNIZED_PAGE`。
    改为**只认 `mooc2-ans/mycourse/stu` 且必须是点击后新出现的**，否则明确失败 + `pagesSeen`。
  - **D-042 删掉 `element.click()` 兜底**：鼠标点不中时旧代码偷偷派发 JS `hit.click()`，走
    `<a target="_blank">` 默认链路，落地页与真实鼠标点击不同（假成功）。现在点不中即失败返回，
    并写下点击点 + 命中元素 + `scrollY` 快照。
  - **D-043 enc 分级处理**：带有效 `enc` 的 `studentstudy` 是可用的直接入口（几分钟后会失效成
    「enc校验失败」）。改为带 enc 先按直接入口用（不强剥、不 drilldown），仅失效才退回入口页链路。
    （最初写成一刀切「一律剥离」，导致 self-test 入口误判，已改回分级。）
  - **D-044 清理旧标签污染**：开跑前关闭本插件遗留的 `studentstudy` 标签，避免越跑越多并干扰选页。

### 新增

- 破坏性测试 `engine/entry-chaos.test.cjs`（11 项，起真 http server 模拟 `/json/list`）：
  只有残留旧页 → 必须失败不许附着；出现新课程页 → 成功且附着新页；命中被遮罩 →
  不 `element.click` 兜底直接失败；只出现老域新页 → 不认；完全没有课程页 → 失败。
- 破坏性测试 `engine/multi-video-chaos.test.cjs`（17 项）：专砸「起播失败」的各种形态，
  事故原样复现（点击成功但永不起播）现在 **3 拍收口**且每个候选只点一次，
  收口时落 `diagnostics/video_unstartable` 快照。

---

## [0.2.2] — 2026-11-18

> 承接 v0.2.1 之后的一轮真机排障：AI 会话通道（v2）在 DSH 0.2.2-rc.3 上连炸三处，
> 并确定「记分的题绝不猜」这条硬规则。

### 修复

- **AI 会话通道三处崩溃/失败**（D-034/035/036，实测本机 DSH 0.2.2-rc.3）：
  - `sc.state()` 探活会把 DSH host 打崩（异常以 unhandled rejection 逃逸 →
    `fatal load failure` → 桌面端重启）→ 改「TTL 30 分钟盲复用 + 出错重建」；
  - `prompt/wait` 未传 `AbortSignal`（该版本 API 签名是 `(request, signal)`，
    首行 `signal.throwIfAborted()`）→ 503 `LLM_ERROR` → 改传 `AbortController.signal`，
    abort 归一成 `LLM_TIMEOUT`；
  - `create()` 未校验 `sessionId`（会把 `undefined` 缓存下来）；并发两路会**开出两个会话窗口**
    → 补校验 + in-flight promise 去重。
- **记分的题不再盲猜**（D-037/D-038，主人指令）：章节测验/作业在三种情况下
  （没开 AI / AI 挂了 / 超时或空回复）**一个选项都不点**，留空给人工；
  只要有一题没答成，`submit` 档也**不交卷**（空着交卷同样扣分）。
  以前会「回退首选项」盲点第一个 —— 记分题上等于直接扣分。
  唯一例外：视频随堂题（不记分、不答会卡住播放）仍按 A→B→C 盲试。

### 新增

- `POST /api/cx-learn/ai-selftest`（D-033）：本机验证「AI 会话窗口通道」是否真的能创建会话并拿到回复。
  仅回环地址调用，且需 `ai.enabled=true`；返回 `steps[]` 逐步耗时便于排障。
- 破坏性测试：`scripts/ai-session-chaos.test.cjs`（15 项，把 sessionController 当不可信第三方砸）、
  `engine/ai-transport.test.cjs`（13 项，起真 HTTP server 验 503/非 JSON/连接拒绝等降级）、
  `engine/quiz-no-guess.test.cjs`（14 项，验「AI 不可用时零点击」）。

---

## [0.2.1] — 2026-11-18

### 新增

- **直播回放任务点**（D-026/D-027）：识别 `modules/live` 任务点，在新标签页驱动超星播放器；
  完成度只认服务端 `percentValue ≥ 90%`（播放器自己 30s 一次的心跳按墙钟累计），
  不看本地 `currentTime`（headless 下 HLS/MSE 不解码，本地进度恒 0）。
  播放器标签页**复用同一个 target**，轮询期间不再来回切 target（D-027 实测：会堆出 8+ 个
  播放器、单渲染进程 793MB、`Runtime.evaluate` 集体超时）。
- **AI 作答 v2**（D-019/D-021）：模型跑在可见的 DSH 会话窗口里（`channel=session`），
  engine 拼批量 JSON → 宿主 `/llm-ask` → `sessionController.create/prompt/wait`；
  `batchSize` 默认 10，每次运行新建会话。**视频随堂题永不使用 AI**（`AI_SCOPE.videoQuiz=false`）。
- **设置页 5 个标签**（D-022）：内核 → 登录 → 选课 → 答题 → 开始，胶囊标签带状态圆点。
- **章节测验四档**（D-020）：`skip` / `none` / `save`（默认，只存草稿）/ `submit`。
- **多视频任务点连播**：`pendingSectionVideos()` 给出本节未完成的 video/audio，
  `multiVideo && pending>0` 时禁止切节，改为继续播下一个。
- **破坏性测试工具** `scripts/chaos-api.mjs`（31 项，自动备份/还原状态目录）。

### 变更

- **章节测验语义放开**（D-020）：从「只识别、连标签都不点」改为「可作答，默认只保存草稿、
  绝不交卷」。交卷必须显式把 `chapterQuiz` 设为 `submit`。
- `quizMode=skip` 被 `chapterQuiz` 四档取代；`skipChapterQuiz` 旧字段仅作兼容。
- 设置页「内核」圆点语义修正（D-025）：文件缺失才红，内核在跑才绿，只是没启动为灰
  （以前 `alive:false` 一律报红）。

### 修复

- **「开始」标签在登录阶段就变绿**（D-024 根治）：`spawnEngine` 原来对所有 spawn
  （登录/预检/读课程/自测）都登记 `child`，于是登录被算成「看课任务在跑」。
  改为只有 `isWatchRun(args)` 才登记，并给 `login()` / `start()` / `stop()` 补对等守卫。
- **「选课」圆点在未登录时也绿**（D-029）：原来只看配置里有没有课程 URL。
- `state.json` 内容为 `null` 时 `/status` 直接 500（D-030）：`readJson` 只接受对象。
- **残留 pid 误判「正在运行」**（D-031）：pid 活着不算数，还要求 `browser.json.ownerPid`
  与之一致且心跳在 3 分钟内；否则按未在跑处理并写日志。
- 会话闲置超时结束后谎报「上次扫码流程被中断」（D-032）：改为按 `session.json.reason` 给真实文案。
- 切节后 `knowledge/cards` iframe 未就绪被误判 `UNRECOGNIZED_PAGE`（D-028）：
  `WAIT_LOAD` 中途主动重载当前节；「有意的等待」不再计入无进展。
- 真机首跑三处入口失败（D-027）：页签文案是「目录」不是「章节」；目录可能是旧版内联
  `.posCatalog_select`（无 `mooc2-ans` iframe）；URL 已带 `chapterId` 时跳过点小节。

### 新增（历史未发布项）

- 选择器注册表收口（D-017）：探针里不再有裸选择器，新增 `scripts/check-selectors.cjs` 静态闸门。
- `POST /api/cx-learn/ask`：AI 答题的**占位接口**（D-015）。契约已固定，
  当前固定返回 `200 {ok:false, code:"AI_ANSWER_DISABLED"}`，不调模型、不答题；
  以后实现只改 `index.js` 的 `askReserved()`。

### 变更

- **设置页分两块**（D-016）：「浏览器环境」（状态 / 内核 / 登录会话）与
  「课程业务」（登录 / 课程设置 / 运行控制 / 题目队列 / 日志）。
  `结束会话` 归到浏览器层；`读取我的课程` 与 `保存配置` 合并进课程设置卡。
- **删除 AI 答题链路**（D-014，SPEC §3.2 N2）：去掉模型目录、答题回调、
  模型探活与 `quizModel` 配置；设置页不再有模型下拉、模型测试与「答题方式」。
  题目只识别、只进人工审阅队列，不请求模型、不选选项、不提交。

### 移除

- `GET /api/cx-learn/models`、`POST /api/cx-learn/models/health`、
  `POST /api/cx-learn/ask-test`
- `/status` 响应里的 `quizModels` / `builtinModels` / `quizModelActive` /
  `quizModelLabel` / `zhipuReady` / `llmReady`

### 修复

- 登录成功后会话被误判为内核死亡、profile 被删（`openSession` 用默认值覆盖了已写入的端口）。
- 会话看护在端口未知时直接判死；现在先补 `browser.json`，且内核死亡不再删 profile。
- 看课期间 `/login-state` 恒为 `waiting`；现在只看登录子进程。
- `/stop` 之后 `stopReason` 恒为 null；现在写 `stopped_by_user`，并把引擎 `learn.json` 合并进宿主状态。
- 视频「播放结束但超星未确认」时无限重进；新增 `safety.videoNotConfirmedMax`（默认 3）保护性停止。
- `status()` 在「插件重启后 `child` 为 `null`、但 `state.json` 里的 pid 仍活着」时
  会抛 `TypeError` → 接口 500；现在 pid 字段安全降级为 `null`，接口保持 200。

## [0.2.0] — 2026-10-25

### 新增

- **全局安装**：插件实体可装在共享 `node_modules`，所有用户 profile 共享一份代码，  
  各自的配置 / 日志 / 登录态 / 浏览器 profile 仍然独立。
- **浏览器内核与插件解耦**：内核移到独立共享目录，设置页可选择不同内核  
  （共享内核 / 系统内核 / 自定义路径），换机器只需把内核放进去。
- **答题模型来源打通**：模型下拉同时呈现
  - 用户在 DSH 里已配置的模型（通过 `ctx.llm` 读取，含各服务商插件提供的模型）
  - 插件内置的智谱 GLM 系列
- `/api/cx-learn/ask-test`：用指定模型答一道题，快速验证模型是否可用。
- `/api/cx-learn/models/health`：批量模型探活，列出可用模型与各自报错。
- `/api/cx-learn/models`、`/api/cx-learn/browsers`：独立查询模型与内核清单。

### 变更

- 答题方式从三选（关闭 / AI / 人工）改为**两选**（AI 答题 / 人工答题）。
- 浏览器内核目录改为多候选探测，不再绑定单一部署路径。
- 登录二维码目录改为按用户隔离（`CX_LOGIN_SHOT_DIR`），多用户不再互相覆盖。

### 修复

- 插件位于 `node_modules` 下时，引擎因父目录 `"type": "module"` 无法以 CommonJS  
  加载；改为在 `engine/` 子目录单独声明 `"type": "commonjs"`。

## [0.1.0] — 2026-10-21

### 新增

- 首个可用版本：CDP 驱动的学习通课程推进引擎。
- P0 播放态检测与防挂机弹窗恢复 / P1 自动切节 / P2 弹题作答 /  
  P3 跳过已完成 / P4 章节模式与节数上限。
- 扫码登录（二维码截图，不接触账密）。
- 结构化日志、优雅停止、拟人化延迟。
- 零 npm 依赖的 MCP stdio server（`cx_learn` / `cx_login`）。
- DSH 插件形态：设置页 UI、进程生命周期管理、HTTP 接口。
### D-123：多选题的选项结构（D-122 上真机仍答不了的真因）

D-122 只改了「拿到 `indexList` 之后怎么点」，但**6 道多选题根本没进 `blocks`**：

| 环节 | 事实 |
|---|---|
| 探针在 `doHomeWorkNew` 帧数题块 | `.TiMu.newTiMu` = **18** |
| 走 `quizScan()` 后 `blocks` | **12** |
| 少掉的 6 个 | 正好是多选题 |
| 原因 | `optionsInBlock()` 只认 `li.font-cxsecret.before-after`，多选的 li 是 `before-after-checkbox` → `opts.length===0` → 整题被 `continue` 丢弃 |

**真机结构差异（2026-12-08 实测）**

| | 单选 / 判断 | 多选 |
|---|---|---|
| 题块 | `data="0"` | **`data="1"`** |
| 选项 li | `font-cxsecret before-after` | **`before-after-checkbox`** |
| 字母 | `span.num_option[data="A"]` | **无 num_option**，在 `aria-label` 开头 |
| onclick | `addChoice(this)` | **`addMultipleChoice(this,1)`** |
| `input[type=radio/checkbox]` | 0 | **0**（超星不用 input，选中态靠 li 的 class） |

**修法**
- 新增 `quizOptionFallbackSel: 'ul.Zy_ulTop > li'`：主选择器为空时按结构兜底
- 题型**优先读题块 `data` 属性**（`data="1"`→multi，`data="0"`→判断题干定 judge/single），
  题干正则仅作兜底 —— 站点自己的类型位比解析题干可靠
- 删掉一段死代码（从 aria-label 取字母：字母本就按位置重编，读了不影响行为）

**验证**：改后真机探针 `blocks:18`、`{"single":6,"multi":6,"judge":6}`；
`d123` **15 项全通过**；变异 M113/M115/M116 **3/3 捕获**；`d122` 18 项全通过。

**未做**：18 题端到端点选 + 存草稿尚未在真实卷子上跑过；卷子归属（标题写「10 第十章」却挂在 11.3）仍待按内容核对。

### D-124 / D-125：真机端到端跑通（这一轮挖出 5 个串联故障）

**D-124：引擎根本读不到「内嵌卷子」**
- `_quizReachable` 只认「章节测验标签」或「还有卡片没扫完」，不认「题块已在页面上」→ 内嵌卷子被判「够不着」
- `_chapterQuizStep` 同样只认标签，没有标签直接 `return null`
- **最隐蔽的一条：结算块排在作答之前** —— 视频早绿时先结算并 return，`_chapterQuizStep` 永远轮不到
- `index.js` 一直注入 `CX_AI_DRYRUN`/`CX_AI_VISION`，**引擎从不读** → `dryRun` 恒为 true → 作业页所有点选被拦掉
- 另加「够不着先等 45 秒」宽限（券子要三层 iframe 依次挂载）

**D-125：「每题都答完」= 绿（主人口径）**
- 判据是题目覆盖度，不是交卷成功、不是平台任务点变绿
- `quiz-all-answered` → `PLATFORM_INDEX` → `platformConfirmed`；只答一部分记 `quiz-partial-saved`（不算完成）

**真机最终结果（11.3）**
```
answered:18 blocks:18 saveText:"暂时保存"   ← 只存草稿，未交卷
by:"quiz-all-answered" tier:2 bucket:"platformConfirmed"
sectionsCompleted:1 sectionsSkipped:0 ok:true stopReason:"toc_end_reached"
```
| 改前 | 改后 |
|---|---|
| `quiz-saved-draft` / `skippedUnsupported` | `quiz-all-answered` / `platformConfirmed` |
| completed 0, skipped 1, `ok:false` + ⚠可疑 | completed 1, skipped 0, `ok:true` |

**验证**：`d123` 15 项、`d125` 22 项、`d122` 18 项、`d101` 34 项全通过；
变异 d122 3/3、d123 3/3；全量 **91 文件 0 失败**；lessons 15 / selectors 10 / wiring 182 / d107 10

**遗留**
- `outcomes[].chapterId` 记的是目录 id（1204559755），与 studentstudy 的 knowledge id（1204559796）不是同一层级 —— 既有噪声，不影响判定
- 卷子标题写「10 第十章」，但 quiz 任务点确实挂在 11.3 的卡片上（该卡只有这一个 work iframe）→ 归属按位置成立
- TOC 仍显示 1 项未完成（存草稿不让任务点变绿）→ 下次运行还会再进 11.3 重答一遍，尚未做跨轮记忆
