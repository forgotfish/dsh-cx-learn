# cx-learn

> 把「超星学习通看课」变成一个**可调度、可观测、可随时停止**的 DSH 插件。

用 CDP（Chrome DevTools Protocol）驱动一个真实的 Chromium，自动推进课程视频：
恢复播放、关掉防挂机弹窗、自然结束自动切下一节、跳过已完成的小节。

**它不碰后端、不伪造进度**；自动作答只有两类，且都默认最保守：

- 视频内的**随堂题**按选项顺序盲试（不计入课程成绩），答错换下一个，**永不使用 AI**；
- **章节测验 / 作业**可选启用 AI 作答，但**默认只保存草稿、绝不交卷**（`chapterQuiz=save`）；
  不启用 AI 时该档为 `skip`，连标签都不点；
- **目录里单独成节的「测验/作业」小节（独立 quiz 任务点）一律不自动作答**，哪怕 AI 开关开着。
  这类小节会被跳过并单独计入 `skippedQuizUnsupported`，日志里有一条
  `开关已开但不支持独立测验小节` 明说原因 —— **AI 作答 = 规划中**，不是「看起来支持」；
- 一旦页面出现**人脸识别 / 活体 / 验证码**，立即停止，不做任何绕过。

## 诊断产物（D-084）

跑课过程中会往状态目录的 `diagnostics/` 里写结构快照，**不参与任何判定**，只为下一版定 document 判据取证：

| 文件 | 什么时候写 | 里面有什么 |
|---|---|---|
| `*-card_structure-<why>-<cardid>.json` | 每张知识卡片**一挂载**就写（含「本节已被平台标完成」提前切走的场景） | `cardDom` 结构骨架、`taskKinds` 任务点类型分布、`tasks` 原始清单、`cardsTotal` |
| `purge-pending.json` | 临时 profile 删不掉时 | 失败目录、错误码、来源（`engine`/宿主） |

`why` 取值：`card_mounted`（卡片挂载）、`done_section_early_exit`（整节已完成提前切走）、`no_target`（确认无目标类任务点）。
按 **cardid** 去重；同一张卡在「清单还没采到」与「清单就绪」两个阶段会各留一份（后者更完整），这是设计。

停机时 `state.json` 的 `resume` 段有两种口径，名字里带来源：

- `tocDone` / `tocRemaining` / `tocMayLag:true` —— **平台目录视角**，平台自己会滞后，**不能**用它判断有没有漏节；
- `engineCompleted` / `engineSkipped` —— 引擎本轮实际推动/跳过的节数。

## 假绿否决（D-085）

平台的「任务点已完成」绿标**会被残留、错位、提前标绿污染**，不能单凭它切节。
判定时若同时满足下面三条，就把绿标判为**假绿**：不跳过、继续播，并打一条 WARN。

1. 平台目录说本节还有未完成任务点（橙色「1」）；
2. 读到了当前节的播放器，且它没播完；
3. 进度停在 30% 以下（`safety.greenVetoMinProgress`，设 0 = 关闭否决）。

门槛定在 30 是给 D-073 让路：进节就已 85.9% 的是真看过，再推着播到 98.5% 纯属白播。

看到这条 WARN 说明**平台的账本和页内状态打架**，不是脚本出错 —— 它宁可多播一遍，也不静默跳过整门课。

## 本轮结论怎么读（D-086）

一轮跑完，收尾给的不是「0 错误」，而是四个桶：

```
真播完成 12 节 | 平台确认已完成 8 节 | 不支持的任务类型 2 节 | ⚠ 未验证 0 节
```

| 桶 | 含义 |
|---|---|
| **真播完成** | 本轮确实播够了（按实际播放增量算，不是「点过播放」） |
| **平台确认已完成** | 平台索引说完成；或页内绿标 + 有旁证（已播完 / 进度 ≥ 30%） |
| **不支持的任务类型** | 纯文档/讨论等已知边界，不算可疑 |
| **⚠ 未验证** | 证据不足。**这个数字不为 0 就要当心** |

只要「真播完成」和「平台确认」都是 0，整轮判为**可疑**：界面标红、退出码非成功、收尾直说
「这不是已刷完，而是没刷成」。**没有证据的跳过不再被算成成功。**

界面上会显示「上轮结论：…」，可疑轮次用红字提示核对课程目录。

---

## 功能

| 能力 | 说明 |
|---|---|
| P0 播放态检测 | 视频被暂停就恢复播放；自动关掉防挂机弹窗 |
| P1 自动切节 | 本节播完自动切下一节；切节后校验播放器确实换了内容 |
| P2 随堂题盲试 | 只点 `.ans-videoquiz` 里的选项；遇到「回看」惩罚或次数耗尽立即停 |
| P3 跳过已完成 | 按任务点级证据判断，已看完的小节直接跳过 |
| P4 章节模式 | 单章节 / 章节连播，可限制每轮新增看完的节数 |
| 多视频任务点连播 | 一节里多个视频任务点时**逐个播完再切节**（不再「播完第一个就切」） |
| 直播回放 | 识别 `modules/live` 任务点，在新标签页跑超星播放器；**按服务端观看进度（percentValue≥90%）判定完成** |
| 扫码登录 | 设置页直接显示二维码，手机学习通扫一次 |
| 会话复用 | 一段连续使用期内，内核与登录态不销毁，可连刷多门课 |
| 设置页 5 个标签 | 内核 → 登录 → 选课 → 答题 → 开始，胶囊标签带状态圆点 |
| 章节测验四档 | `skip` / `none`（只填不点） / `save`（只存草稿，默认） / `submit`（需显式开启） |
| AI 作答（可选） | 模型跑在**可见的 DSH 会话窗口**里；只答章节测验，只回「选第几个」，点选仍由引擎做 |
| 补时长 / 补次数 | 两个独立模式（`--add-duration=<分钟>` / `--add-count=<次数>`，不进 `run()`）；只做增量，目标值是「再补多少」；视频强制 1x，课件按平台签名心跳的阅读高度 `h` 推进；详见 D-132 |

## 安全边界（不可协商）

1. **章节测验默认只存草稿、绝不交卷** —— `chapterQuiz` 默认 `save`：作答后只点「保存」，
   不点「提交」。要交卷必须把 `chapterQuiz` 显式改成 `submit`。
   **没开 AI（AI 按钮关着）时直接不答**：不点任何选项，按跳过处理，把题留给人工。
2. **拿不到答案就留空，绝不猜** —— 记分的题（章节测验/作业）如果 AI 没给答案
   （没开 AI / 通道挂了 / 超时 / 空回复），引擎**一个选项都不点**，把题原样留给人工；
   只要有一题没答成，`submit` 档也**不会**交卷（空着交卷同样扣分）。
3. **绝不伪造进度** —— 视频靠真实播放推进；直播回放靠**播放器页面自己**的观看心跳累计，
   引擎只负责把页面开着并保持播放，不调任何进度写接口、不伪造上报。
4. **随堂题永不用 AI**，只按顺序盲试（不计成绩）；遇到「回看」惩罚或次数耗尽立即停。
5. 人脸 / 活体 / 验证码 → 立即停止，不绕过。
6. 识别不出来**不停机**（题目分类不确定时记录并继续）；只有确定性死循环才停。

## 环境要求

- DSH（DeepSeek Harness）`>= 0.2.0-rc.1`
- Node.js `>= 22`
- 一个 Chromium 系浏览器内核（Chrome / Edge / Chromium / chrome-headless-shell）

插件本身**零 npm 依赖**，引擎只用 Node 内置模块。

## 运行实例

<!-- ★ D-107：这里原来直接引 assets/screenshot-course.png，但仓库里**没有 assets 目录**
     —— README 在 GitHub / 市场页上都显示成破图。破图比没图更糟：读者第一眼看到的是
     "这项目坏了"。图需要有真实运行环境才能拍（设置页 + 真实日志），不能造，
     所以先改成文字说明；等有人在本机跑通后把图放进去，再把这一行换回图片。
     注意：下面这段说明里**不要写出图片语法**，否则会被「README 不许破图」的门禁当成真引用。 -->
> **截图待补**：设置页「答题」标签 —— 章节测验逐题交给 AI 作答，默认只「保留（存草稿）」
> 不交卷，可复核后再决定是否提交；下方是实时日志，另有 内核 / 登录 / 选课 / 开始 四个标签。
>
> 要补图：跑通一次后截设置页，存成 `assets/screenshot-course.png`，
> 然后把本段换成一张指向该路径的图片引用即可。

## 安装

**方式一：插件市场**

在 DSH 的插件管理页搜索 `cx-learn`，安装后启用。

**方式二：本地链接（开发）**

```bash
git clone https://github.com/forgotfish/dsh-cx-learn.git
cd cx-learn
dsh plugin --profile web add link:$PWD
```

重启对应的 DSH 实例生效。

## 快速上手

1. 准备浏览器内核（见下节），或用系统自带的 Chrome / Edge。
2. 打开 DSH → **设置 → 学习通看课**。
3. 点「开始登录」→ 约 10 秒后点「刷新二维码」→ 用手机学习通扫码确认。
4. 点「读取我的课程」→ 选一门课（会自动带上 `clazzid` / `enc`）。
5. 点「保存配置」→「开始看课」。

运行状态、内核健康、最近日志都在同一页；题目进「待处理题目」，超过 3 条自动折叠。

## 浏览器内核

按以下顺序探测：

1. 设置页里填的**自定义路径**
2. 共享内核目录（`CX_BROWSER_ROOT` 或 `$DSH_HOME/cx-learn/browsers`）
3. 系统已安装的 Chrome / Edge

内核目录结构：

```
browsers/
├── chrome-linux64/
│   └── chrome
└── chrome-headless-shell-linux64/
    └── chrome-headless-shell
```

> 部分精简版 Chromium 缺 H.264/AAC 解码，播放某些课程会失败；完整 `chrome` 更稳。

## 配置（`$DSH_HOME/cx-learn/config.json`）

| 字段 | 默认 | 说明 |
|---|---|---|
| `courseUrl` | `''` | 课程学习页地址 |
| `mode` | `continue_chapters` | `continue_chapters` 连播 / `current_chapter` 只跑当前章 |
| `maxSections` | `5` | 单轮最多**新看完**多少节；跳过已看的不计数 |
| `videoDoneAt` | `98.5%` | 播放进度到多少算「看够」，之后等平台确认 |
| `browserId` | `''` | 选中的内核 id（空 = 自动探测） |
| `chromiumPath` | `''` | 自定义内核绝对路径（优先） |
| `headless` | `true` | 是否无头运行 |
| `chapterQuiz` | `save` | 章节测验策略：`skip` 不碰 / `none` 只填不点 / `save` 只存草稿（默认） / `submit` 交卷 |
| `ai.enabled` | `false` | 是否用 AI 作答章节测验 |
| `ai.channel` | `session` | `session` 走可见的 DSH 会话窗口；`direct` 直连模型接口 |
| `ai.batchSize` | `10` | 每次批量问多少题 |
| `live.donePercent` | `90` | 直播回放：服务端观看进度到多少算完成 |
| `safety.maxRuntimeMs` | `43200000`（12h） | 单轮墙钟上限。跑课本身没这么长；这个值只用来兜住「引擎卡在不记账的等待里」。**平台会话上限（实测约 2h50m）会先到**，触发后按 `LOGIN_REQUIRED` 停止，`state.json.resume` 记录停在第几项 |

安全相关（`safety`）：`videoNotConfirmedMax`（连续「播完未确认」上限，默认 3）、
`quizIgnoreMax`（连续忽略题目上限，默认 12）。

## HTTP 接口

挂在 `/api/cx-learn` 前缀下：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 轻量快照（毫秒级，不调模型/不读日志） |
| GET | `/status` | 完整状态（配置、内核、会话、题目队列、日志尾） |
| GET/POST | `/config` | 读 / 部分写配置 |
| POST | `/ask` | **预留**的 AI 答题契约，未启用时固定返回 `AI_ANSWER_DISABLED` |
| POST | `/llm-ask` | **内部**端点（需 `x-cx-token`）：引擎把题目交给宿主，走会话窗口或直连模型 |
| POST | `/start`、`/check-login`、`/start-precheck` | 启动 / 预检 / 预检后启动 |
| POST | `/topup-start` | 补时长 / 补次数（`{kind:'duration'|'count', target, courseUrl?}`；先过登录态预检） |
| POST | `/stop` | 停止当前任务（保留会话） |
| POST | `/session/end` | 结束会话：关内核 + 销毁登录态 |
| POST | `/browser/restart` | 只清本插件自己的内核进程 |
| POST | `/login`、`/qr`、`/qr/refresh`、`/login-state` | 扫码登录相关 |
| GET | `/courses` | 课程列表 |
| GET | `/questions`、`POST /questions/:id/draft` | 题目队列 / 生成草稿 |
| GET | `/browsers`、`/log` | 内核清单 / 最近日志 |

## 架构

```
client.js              设置页 UI（React，DSH 客户端插件）
index.js               宿主半端：进程生命周期、HTTP 接口、配置、会话
engine/
  chaoxing-autolearn.js  入口薄壳（CLI 分发）
  src/core/              依赖、配置、日志、题目事件
  src/browser/           启动参数、CDP 适配器、退出守卫
  src/learn/             选择器表、判定纯函数、状态机、主循环
  src/login/             扫码登录 / 临时 profile
```

- 选择器集中在 `engine/src/learn/selectors.js` 的 `SELECTORS` 表；
- 完成判定是纯函数（`judge.js`），有表驱动测试；
- 浏览器层与业务层通过 `engine/.state/*.json` 中间文件解耦。

## 开发与测试

```bash
node --check index.js
node --check client.js
node engine/chaoxing-autolearn.js --self-test

# 纯函数 / 策略 / 契约测试（不启动浏览器）
node engine/judge.test.cjs
node engine/section-skip.test.cjs
node engine/guardrails.test.cjs
node engine/session.test.cjs
node scripts/host-smoke.test.cjs      # 导入真实 index.js 跑路由
node scripts/ui-render.test.cjs       # 无浏览器渲染设置页
node scripts/check-selectors.cjs      # 选择器只许出现在表里
node scripts/verify-injectable.cjs    # 注入脚本能编译
```

真机/模拟站端到端（需要本地浏览器）：

```bash
node scripts/mock-course/run.cjs
node scripts/mock-course/run-scenarios.cjs
```

## 已知限制

- **人脸识别会中断**：平台常按学习进度随机抽 3–5 次人脸核验，插件检测到就停，需要本人在手机端完成核验后继续。
- 平台判定的是**观看时长**，不是播放位置；断点续播时可能因「本轮观看时长不足」而不记账。
- 某些小节的目录项可能点不进去（页面折叠/入口不同），插件会校验 knowledgeid，对不上则停止并给出原因，不会拿上一节冒充。
- 无头浏览器可能被平台判为异常环境，行为因账号/课程而异。

## 免责声明

本项目用于**浏览器自动化技术研究**。超星学习通等平台普遍禁止自动化脚本，
使用可能导致学习进度被退回或账号处罚。使用者需自行确认所在平台的服务条款与当地法规，
并自行承担全部责任。

## License

MIT
