/* ============================================================================
 * engine/src/learn/judge.js — 判定纯函数（L4）
 * ============================================================================
 *
 * 【为什么抽出来】
 *   原来「这一节看完没有」「下一节在哪」这些判定散在 LearnMachine 的
 *   tick() / advanceSection() 里，和 CDP 调用、日志、计数器搅在一起。
 *   后果：改一处判定要读 1800 行；测试只能靠 Mock 跑整条状态机，
 *   测不出边界情况（比如「拿不到目录」「任务点属于上一节」）。
 *
 *   现在：判定 = 纯函数（输入 state，输出结论），不碰 adapter、不写日志、
 *   不改计数器。边界情况用表驱动测试全覆盖，不需要浏览器。
 *
 * 【SPEC §5 的判定链（唯一权威）】
 *   1. 本节 video/audio 任务点全部 finished，且任务点所属 frame 的
 *      knowledgeid 与当前节一致  → 视频已完成
 *   2. 目录当前项 unfinish === 0                        → 整节已完成
 *   3. 视频 ended 或 progress ≥ 阈值，且是本次启动过的   → 播放到位（等确认）
 *   —  拿不到任何证据                                    → 不停机，继续
 *
 * 【明令禁止（每条都对应一次真实事故）】
 *   ❌ 用 unfinish < 假定总数 猜完成
 *      —— 单任务点小节未看时 unfinish 就是 1，按 1<2 会把没看的课判成看完
 *   ❌ 用 duration === 0 时的 ended 判完成
 *      —— HTML5 的 ended 在无元数据时默认 true
 *   ❌ 用「外壳页目录读不到」推断选择器过时
 *      —— 两版页面各用一套目录
 * ==========================================================================*/
'use strict';

/**
 * 从 frame URL 里取 knowledgeid（任务点归属哪一节）。
 * @returns {string} 没有则空串
 */
function knowledgeIdOf(frameUrl) {
  const m = /[?&]knowledgeid=([0-9]+)/i.exec(String(frameUrl || ''));
  return m ? m[1] : '';
}

/**
 * 把任务点清单按「当前节」过滤。
 *
 * 为什么要这层：切节瞬间，knowledge/cards iframe 可能还挂着**上一节**的内容，
 * 只按 ans-job-finished 判会拿上一节的「已完成」去跳过这一节 —— 那是误跳。
 *
 * @param {Array<{kind?:string, finished?:boolean, frameUrl?:string}>} tasks
 * @param {string} currentChapterId 当前节 chapterId（目录里的 cur<id> 去掉 cur）
 * @returns {{scoped:Array, stale:boolean}}
 *   stale=true 表示「有带 knowledgeid 的任务点，但都不是当前节的」→ 数据不可用
 */
function scopeTasksToSection(tasks, currentChapterId) {
  const all = Array.isArray(tasks) ? tasks : [];
  const want = String(currentChapterId || '');
  if (!want) return { scoped: all, stale: false };
  const matched = all.filter((t) => knowledgeIdOf(t && t.frameUrl) === want);
  if (matched.length) return { scoped: matched, stale: false };
  const anyHasId = all.some((t) => knowledgeIdOf(t && t.frameUrl) !== '');
  return { scoped: all, stale: anyHasId };
}

/**
 * 判定「本节视频任务是否已完成」—— SPEC §5 第 1、2 条。
 *
 * @param {object} input
 * @param {Array}  input.tasks            任务点清单（来自页面探针）
 * @param {string} input.currentChapterId 当前节 chapterId
 * @param {object|null} input.tocItem     目录当前项（含 unfinish / taskTotal）
 * @returns {{done:boolean, by:string, count?:number, stale?:boolean, unfinish?:number}}
 *   by 取值：
 *     page-video-task-finished  页面任务点全绿（最强证据）
 *     toc-unfinish-zero         目录待办归零
 *     inventory-from-other-section  只有上一节的任务点，数据不可用
 *     nothing                   无证据
 */
/** 目标类任务点（默认 video+audio，保持历史行为）。可配置，为接入答题预留。 */
const DEFAULT_TARGET_KINDS = Object.freeze(['video', 'audio']);
/* ★ D-088：「本节算不算完成」要看的任务点类型 —— 这些都有自动完成路径。
   刻意不含 quiz / discussion / unknown：它们要么另有流程，要么判不了，
   放进来只会造出 D-074 那种「永远差一个」的死循环。 */
const AUTO_KINDS = Object.freeze(['video', 'audio', 'live', 'ppt', 'book', 'document']);
function uniq(list) {
  const out = [];
  for (const x of Array.isArray(list) ? list : []) if (out.indexOf(x) < 0) out.push(x);
  return out;
}
function normalizeKinds(kinds) {
  const src = Array.isArray(kinds) ? kinds : DEFAULT_TARGET_KINDS;
  const out = [];
  for (const k of src) {
    const v = String(k || '').trim();
    if (v && out.indexOf(v) < 0) out.push(v);
  }
  return out.length ? out : DEFAULT_TARGET_KINDS.slice();
}
function isTargetKind(task, kinds) {
  return kinds.indexOf(String((task && task.kind) || '')) >= 0;
}

/**
 * ★ D-085：页内「已标绿」的反证检查 —— 绿标能不能被推翻。
 *
 * 【为什么需要】
 *   2026-12-02 真机（政治课 265696927）事故：2.1~6.5 共 22 节，平台目录用橙色「1」
 *   明说本节还有未完成任务点，页内任务点却带着 ans-job-finished；而每次进节时
 *   视频进度只有 0.3%~12%。旧实现只看类名 → 22 节一节没播，还报「0 错误」。
 *
 * 【判据（三条同时成立才否决，宁可少否决也不要误伤）】
 *   1. 目录明确说本节还有未完成任务点（tocItem.unfinish > 0）；
 *      —— 目录没给数（-1/缺失）时不猜，保持旧行为。
 *   2. 能读到当前节的播放器（video.found），且它没播完（ended !== true）；
 *      —— 读不到播放器就没有反证能力，不否决。
 *   3. 视频进度停在「绝不可能算看过」的低位（默认 < 30%）；
 *      —— 这一条是为 D-073 让路：那个案例进节就到 85.9%，是真看过的，
 *         再推着播到 98.5% 是白播 7 分 19 秒，绝不能再犯。
 *
 * 也就是说：只有当「目录说没完成 + 播放器说没播完 + 进度低得离谱」三者同时成立，
 * 才认定绿标是错的（残留/错位/平台提前标绿），返回否决信息；否则返回 null。
 *
 * @param {object} o isVideoTaskDone 的入参（含 tocItem / video / greenVetoMinProgress）
 * @returns {null|{unfinish:number, progress:number, need:number}}
 */
/**
 * ★ D-121：服务端的「未完成」标签落在谁身上 —— 决定绿标是否可以被否决。
 *
 * @param {Array}  scoped 本节任务点
 * @param {Array}  media  其中的媒体型（targetKinds）任务点
 * @returns {boolean} true = 可以否决媒体绿标
 *                    false = 标签明确指向非媒体任务点 → 媒体是被冤枉的
 */
function mediaUnfinishedByServer(scoped, media) {
  const UNFIN = /未完成/;
  const labeled = (scoped || []).filter((t) => t && UNFIN.test(String(t.label || '')));
  if (!labeled.length) return true;                 /* 没有任何标签 → 无归属能力 → 保持旧行为 */
  return (media || []).some((t) => labeled.indexOf(t) >= 0);
}

function pageGreenVetoed(o) {
  const item = o && o.tocItem ? o.tocItem : null;
  const unfinish = item && typeof item.unfinish === 'number' ? item.unfinish : -1;
  if (!(unfinish > 0)) return null;                       /* 目录没说是未完成 → 不否决 */

  /* ★★★ D-121（2026-12-07 真机 11.3）：**未完成数不等于视频未完成**。
     现场（政治课 265696927，11.3 推进新时代党的自我革命）：
       TOC 本节 jobUnfinishCount=1，但服务端清单里那个 1 是**章节测验**
       （label「任务点未完成」，objectid 为空，页面上根本没有入口），
       两个视频与两份 PDF 服务端一个都没标未完成。
     旧判据只问「本节 unfinish > 0」就把这份账记到视频头上 →
     视频被判「假绿」→ 反复重播一个早已播完的视频（主人当场看到后台播放）。

     所以否决之前必须问一句：**服务端到底把「未完成」标在谁身上？**
       · 标在某个媒体任务点上（label 含「未完成」）→ 视频确实没做完 → 否决（D-085 原意）
       · 一个标签都没有（老页面/探针读不到）→ 无归属能力 → 保持旧行为否决（宁可多播一次）
       · 标签都在**非媒体**任务点上（测验/讨论…）→ 视频是被冤枉的 → 不否决

     为什么不能直接「有 label 就信 label」：标签是页面文案，逐节渲染；
     读不到时若改判「不否决」，D-085 那个「22 节全跳过、0 错误」的事故就会复现。 */
  if (o.mediaVetoedByLabel === false) return null;

  /* ★★ D-131（2026-12-11，issue #2 第 7 节）：**曾经试过、已撤销的方案，留档备查。**
     当时的想法：label 读不到时，用清单里结构化的 `kind` + `finished` 再问一次
     —— 「未完成的非媒体任务点数 ≥ 目录 unfinish」就认为媒体被冤枉、不否决。
     动机是 xlx924 那 7 节 D-085 与 D-120 互相抵消、视频一帧没播。

     **为什么撤销**（全量测试当场撞红 `engine/d085-green-veto.test.cjs` 5 项）：
     该测试钉的正是 D-085 的**真机事故原型** ——
       tasks=[video finished:true, document finished:false], unfinish=1, 进度 3.4%
     它与 xlx924 现场的数据形状**完全一样**：一个非媒体任务未完成 + unfinish=1 +
     视频页内绿 + 进度低。也就是说这条规则分不开「账记在测验上」和「账记在视频上」，
     只会把 D-085 用一次真机事故换来的保护整个撤掉。

     而 xlx924 自己对「unfinish=1 指的是测验」的说法是「我**倾向认为**」—— 那是推断，
     不是证据。**不能用一个推断去换掉一个有真机证据的保护。**

     真正该修的是**死锁**（两条守卫互相抵消、视频一帧没播），而不是削弱 D-085：
     见 machine.js 里 D-120 让位的处理。 */

  const v = o.video || null;
  if (!v || v.found !== true) return null;                /* 读不到播放器 → 无能力反证 */
  if (v.ended === true) return null;                      /* 真播完了 → 绿标可信 */

  const need = Number.isFinite(o.progressDoneRatio) ? Number(o.progressDoneRatio) : 98.5;
  const floor = Number.isFinite(o.greenVetoMinProgress) ? Number(o.greenVetoMinProgress) : 30;
  const p = Number(v.progress) || 0;
  if (p >= need) return null;                             /* 已到判定线 → 绿标可信 */
  if (p >= floor) return null;                            /* 中途进度 → 按 D-073 放行，不白播 */

  return { unfinish: unfinish, progress: p, need: need };
}

function isVideoTaskDone(input) {
  const o = input || {};
  const { scoped, stale } = scopeTasksToSection(o.tasks, o.currentChapterId);

  /* 有带 knowledgeid 的任务点但都不是当前节的 ⇒ 明确不可用，不许用 */
  if (stale) return { done: false, by: 'inventory-from-other-section' };

  /* ① 平台索引层面：目录明确说「本节待办为 0」—— 这是**服务端算过**的口径，
     比前端类名可信（D-086 A：tier 2 > tier 1）。所以先问它，别让 DOM 抢功。 */
  const item = o.tocItem || null;
  if (item && typeof item.unfinish === 'number' && item.unfinish === 0) {
    return { done: true, by: 'toc-unfinish-zero', unfinish: 0, count: 0 };
  }

  /* ② 页面层面：所有「目标类」任务点都 finished（默认 video+audio，可配置）
     ★ D-085（真机实证，2026-12-02 政治课 265696927）：这一条**必须带上反证检查**。
       实测事故：2.1~6.5 共 22 节，目录（平台自己的账本，橙色「1」）说本节还有未完成
       任务点，页内任务点却带着 ans-job-finished；而每次进节视频进度只有 0.3%~12%。
       旧实现只看类名就返回 done=true → 整门课一节没播、还报「22 节全跳过、0 错误」。
       这种静默空跑比报错危险得多，所以：**页内绿标必须能被目录反证否决**。 */
  const kinds = normalizeKinds(o.targetKinds);
  const media = scoped.filter((t) => t && isTargetKind(t, kinds));
  if (media.length && media.every((t) => t.finished === true)) {
    const veto = pageGreenVetoed(Object.assign({}, o, {
      mediaVetoedByLabel: mediaUnfinishedByServer(scoped, media),
    }));
    if (veto) {
      return {
        done: false,
        by: 'page-done-vetoed-by-toc',
        vetoedBy: 'page-video-task-finished',
        count: media.length,
        unfinish: veto.unfinish,
        progress: veto.progress,
        needProgress: veto.need,
      };
    }
    return { done: true, by: 'page-video-task-finished', count: media.length };
  }

  return { done: false, by: 'nothing' };
}

/**
 * ★★ D-088：「本节能不能算过」—— 和「视频要不要继续播」是两个问题。
 *
 * 【为什么必须拆开（2026-12-03 真机 + 一轮测试撞红之后想明白的）】
 *   现场：某节 2 个任务点 —— 视频带 ans-job-finished（做完了）、PPT 没带（没做）、
 *   平台账本 jobUnfinishCount=1。旧逻辑只看视频，于是「视频绿了就当整节完成」，
 *   把没做的 PPT 一起跳过去了 —— 这就是用户反复指出的那个真问题。
 *
 *   但我第一版把「整节完成」塞进了 isVideoTaskDone，后果是：
 *   视频明明真看完了（D-073 那个进节就 85.9% 的案例），只因为同节还有个没做的文档，
 *   就被判成「视频没完成」→ 会被推着重播一遍。那是把 D-073 的事故重新犯一次。
 *
 *   所以两个问题各自一个函数，谁也别替谁下结论：
 *     isVideoTaskDone  → 决定「还要不要继续播媒体」
 *     sectionTaskDone  → 决定「能不能切下一节」
 *
 * 【口径】
 *   - 只看可自动完成的类型（AUTO_KINDS）；quiz/discussion/unknown 不算进来，
 *     否则「视频做完 + 测验没做」会永远判不完成 —— 那就是 D-074 的死循环。
 *   - 必须有任务点数据；读不到时 ok:false，**不猜**（宁可多等一轮，也不要瞎跳）。
 *
 * @param {Array}  tasks            任务点清单（探针逐帧汇总）
 * @param {string} currentChapterId 当前节 chapterId
 * @returns {{ok:boolean, done:boolean, total?:number, finishedCount?:number,
 *            pendingKinds?:string[], pendingObjectIds?:string[], by:string}}
 */
function sectionTaskDone(tasks, currentChapterId) {
  const { scoped, stale } = scopeTasksToSection(tasks, currentChapterId);
  if (stale) return { ok: false, done: false, by: 'inventory-from-other-section' };

  const auto = scoped.filter((t) => t && AUTO_KINDS.indexOf(String(t.kind || '')) >= 0);
  if (!auto.length) return { ok: false, done: false, by: 'no-taskpoints' };

  /* ★ D-091：把「本节有哪些 AUTO_KINDS 任务点」一起交出去。
     调用方（machine._countSectionOutcome）需要它来分辨「本节有没有媒体」——
     纯文档节的完成证据与「视频被提前标绿」是两回事，不能共用同一档可信度。 */
  const kinds = uniq(auto.map((t) => String(t.kind || 'unknown')));
  const pending = auto.filter((t) => t.finished !== true);
  if (!pending.length) {
    return { ok: true, done: true, by: 'all-taskpoints-finished', total: auto.length, finishedCount: auto.length, kinds, pendingKinds: [] };
  }
  return {
    ok: true,
    done: false,
    by: 'taskpoint-unfinished',
    total: auto.length,
    finishedCount: auto.length - pending.length,
    kinds,
    pendingKinds: uniq(pending.map((t) => String(t.kind || 'unknown'))),
    pendingObjectIds: pending.map((t) => String(t.objectid || '')).filter(Boolean).slice(0, 8),
  };
}

/**
 * 列出「本节还有哪几个视频/音频任务点没播完」。
 *
 * 【为什么需要它】
 *   isVideoTaskDone() 只答「整节视频是否全完成」，无法回答「还剩哪几个」。
 *   任务点多的节（如 12 个任务点 / 10 个视频）里，目录的 pending（整节任务点
 *   总和）永远降不到 0/1，执行层因此无法「播下一个」，只能播完第 1 个就切节。
 *   这里给出 pending 清单（含 objectid / frameUrl），执行层才能逐个推进。
 *
 * 【口径】
 *   - 作用域复用 scopeTasksToSection（不重写归属逻辑）。
 *   - 只取 kind === 'video' || 'audio'。
 *   - finished !== true 一律算未完成（缺失/undefined 也按未完成）。
 *   - objectid 允许缺失或 ''（探针后续补），原样容忍，不抛错。
 *   - stale === true（任务点都来自别的 knowledgeid）⇒ ok:false，**不给出任何
 *     「还剩几个」的结论**（total/finished/pending 归零），避免用不可信数据判断。
 *
 * @param {Array<{kind?:string, finished?:boolean, frameUrl?:string, objectid?:string}>} tasks
 * @param {string} currentChapterId 当前节 chapterId
 * @returns {{ok:boolean, stale:boolean, pending:Array, total:number, finished:number}}
 */
function pendingSectionVideos(tasks, currentChapterId, targetKinds) {
  const { scoped, stale } = scopeTasksToSection(tasks, currentChapterId);

  /* 不可信数据（来自别的 knowledgeid）⇒ 不给结论 */
  if (stale) return { ok: false, stale: true, pending: [], total: 0, finished: 0 };

  const kinds = normalizeKinds(targetKinds);
  const media = scoped.filter((t) => t && isTargetKind(t, kinds));
  const pending = media
    .filter((t) => t.finished !== true)
    .map((t) => Object.assign({}, t, {
      /* 保留两个关键字段；探针可能还没补 objectid，缺失按 '' 处理但字段一定在 */
      objectid: t.objectid == null ? '' : t.objectid,
      frameUrl: t.frameUrl == null ? '' : t.frameUrl,
    }));

  const total = media.length;
  const finished = total - pending.length;
  return { ok: true, stale: false, pending, total, finished };
}

/**
 * 「本节媒体任务点是否全部完成」——等于 pendingSectionVideos() 全绿**且至少一个**。
 * stale 数据、空清单都不算完成。
 *
 * @param {Array} tasks
 * @param {string} chapterId
 * @returns {boolean}
 */
function sectionVideosDone(tasks, chapterId, targetKinds) {
  const r = pendingSectionVideos(tasks, chapterId, targetKinds);
  if (!r.ok) return false;
  return r.total > 0 && r.finished === r.total;
}

/**
 * 判定「整节是否已完成」（含章节测验也做完了）。
 * 只有当目录项 done 且没有未完成任务点时成立。
 */
function isSectionDone(tocItem) {
  if (!tocItem || tocItem.done !== true) return false;
  if (typeof tocItem.unfinish === 'number' && tocItem.unfinish > 0) return false;
  return true;
}

/**
 * 当前节还剩几个待办。拿不到返回 'unknown'（**绝不返回假默认值**）。
 */
function pendingOf(tocItem) {
  if (!tocItem) return 'unknown';
  if (tocItem.done === true) return 0;
  return typeof tocItem.unfinish === 'number' && tocItem.unfinish >= 0 ? tocItem.unfinish : 'unknown';
}

/**
 * 定位「下一节」——SPEC §5 之外，但同样纯。
 *
 * @param {object} input
 * @param {Array}  input.items       目录项（含 chapterHeader / done / i / title）
 * @param {number|null} input.curIdx 引擎当前所在索引（null = 未知）
 * @param {string} input.mode        'current_chapter' | 'continue_chapters'
 * @param {number} input.maxSections 本节数上限
 * @param {number} input.completed   已完整看完的节数
 * @returns {{action:'advance'|'stop', target?:object, skipped:number, stopReason?:string}}
 */
function pickNextSection(input) {
  const o = input || {};
  const items = Array.isArray(o.items) ? o.items : [];
  if (!items.length) return { action: 'stop', skipped: 0, stopReason: 'TOC_MISSING' };

  const curIdx = Number.isInteger(o.curIdx) && o.curIdx >= 0 && o.curIdx < items.length ? o.curIdx : -1;
  const start = curIdx >= 0 ? curIdx + 1 : 0;

  const chapterNoOf = (idx) => {
    let n = 0;
    for (let i = 0; i <= idx && i < items.length; i++) if (items[i] && items[i].chapterHeader) n += 1;
    return n;
  };
  const curChapter = curIdx >= 0 ? chapterNoOf(curIdx) : 0;

  let target = null;
  let skipped = 0;
  for (let i = start; i < items.length; i++) {
    const it = items[i];
    if (!it) continue;
    if (it.chapterHeader) continue;          /* 章头只参与章号计算，不点 */
    /* 跳过判据用目录的 `done` 标记，**不要求 unfinish===0**。
       理由：章节测验永不做，所以「视频看完 + 测验没做」的节 unfinish 恒为 1；
       若按 isSectionDone 判，这类节会被当成没做完而反复进入，
       进去后又立刻判定视频已完成再切走 —— 正是历史上那个空转。
       与 machine.js 原循环的 `if (it.done)` 语义严格一致。 */
    if (it.done === true) { skipped += 1; continue }  /* 已完成：跳过，不重播 */
    target = it;
    break;
  }

  /* ★ D-074（复测 C1）：两种收尾必须分得开 ——
     · 后面已经没有节了          → toc_end_reached
     · 后面还有节，但都已经完成   → toc_all_done
     两者都是 NORMAL_STOP（不算异常）。 */
  if (!target) {
    const restExists = (curIdx >= 0) && (curIdx + 1 < items.length);
    return { action: 'stop', skipped, stopReason: restExists ? 'toc_all_done' : 'toc_end_reached' };
  }

  if (Number(o.completed) >= Number(o.maxSections)) {
    return { action: 'stop', skipped, stopReason: 'max_sections_reached' };
  }

  const targetChapter = chapterNoOf(target.i != null ? target.i : items.indexOf(target));
  if (targetChapter > curChapter && o.mode === 'current_chapter') {
    return { action: 'stop', skipped, stopReason: 'chapter_boundary' };
  }

  return { action: 'advance', target, skipped };
}

/**
 * 起跑点选择（run() 的前置定位规则）。
 *
 * 规则（按优先级，SPEC 之外的实测结论）：
 *   1. 当前打开的节未完成 → 就在它上面干活
 *   2. 当前节已完成、后面还有未完成的 → 定位到第一个未完成节
 *   3. 全部完成 → allDone
 *
 * @returns {{mode:'stay'|'jump'|'allDone', idx:number|null}}
 */
function pickStart(items) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return { mode: 'allDone', idx: null };
  /* 与 run.js 原有实现保持一致的判据：只看目录的 `done` 标记。
     不要换成 isSectionDone —— 那会要求 unfinish===0，而「视频看完、测验没做」
     的节 unfinish 恒为 1，会导致每次启动都「原地继续」而不往下一节走。 */
  const isDone = (x) => !!(x && x.done === true);
  const curIdx = list.findIndex((x) => x && x.current);
  const cur = curIdx >= 0 ? list[curIdx] : null;
  if (cur && !cur.chapterHeader && !isDone(cur)) {
    return { mode: 'stay', idx: curIdx };
  }
  const firstUndone = list.findIndex((x) => x && !x.chapterHeader && !isDone(x));
  if (firstUndone >= 0) return { mode: 'jump', idx: firstUndone };
  return { mode: 'allDone', idx: curIdx >= 0 ? curIdx : null };
}

/**
 * 「本节所有目标类任务点是否都完成」—— 复测报告建议的统一出口。
 * targetKinds 默认 ['video','audio']；接入答题后可传 ['video','quiz']。
 * stale 数据、空清单都不算完成（与 sectionVideosDone 同口径）。
 */
function areTargetTasksDone(tasks, chapterId, targetKinds) {
  const kinds = normalizeKinds(targetKinds);
  const r = pendingSectionVideos(tasks, chapterId, kinds);
  if (!r.ok) return { ok: false, stale: true, total: 0, finished: 0, kinds: kinds };
  return { ok: r.total > 0 && r.finished === r.total, stale: false, total: r.total, finished: r.finished, kinds: kinds };
}

module.exports = {
  DEFAULT_TARGET_KINDS,
  AUTO_KINDS,
  normalizeKinds,
  isTargetKind,
  areTargetTasksDone,
  knowledgeIdOf,
  scopeTasksToSection,
  isVideoTaskDone,
  /* ★ D-121：服务端「未完成」标签的归属判据（单独导出，便于表驱动测试）。 */
  mediaUnfinishedByServer,
  /* ★ D-088：「整节是否算过」独立成一个判据，不塞进 isVideoTaskDone。 */
  sectionTaskDone,
  pendingSectionVideos,
  sectionVideosDone,
  isSectionDone,
  pendingOf,
  pickNextSection,
  pickStart,
};
