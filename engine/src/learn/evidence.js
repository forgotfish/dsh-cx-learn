/* ============================================================================
 * evidence.js — 证据分级与冲突仲裁（D-086）
 * ============================================================================
 *
 * 【为什么需要这个文件】
 *   2026-11-30 / 12-02 两轮真机事故的共同形状：
 *     · 单一 DOM 类名（ans-job-finished）被当成「已完成」的唯一证据；
 *     · 平台目录（服务端算的 unfinish）明明说「还有未完成」，却没人去问；
 *     · 两源矛盾时，系统选了**更不可靠**的那个，而且一声不响。
 *   根因不是某个类名坏了，是**架构里没有「哪类证据更可信」这条规则**。
 *   注释里写过几百字，代码里一个字节都没有。
 *
 * 【分级原则】
 *   按「谁能伪造 / 谁会滞后 / 谁会被复用」排序，而不是按「谁好写」：
 *
 *     TIER.BROWSER (3)        浏览器内核给的事实：video.ended、currentTime 增量。
 *                             平台无法直接伪造（要伪造得真的把视频播完）。
 *     TIER.PLATFORM_INDEX (2) 平台服务端算过的索引：目录的 unfinish 计数、整节 done。
 *                             会滞后，但口径是服务端的，不是前端渲染残留。
 *     TIER.PLATFORM_DOM (1)   前端渲染出来的标记：ans-job-finished 类名、图标类名。
 *                             会被残留、错位、提前标绿污染 —— 就是这次事故的元凶。
 *     TIER.DECORATION (0)     纯装饰文案：aria-label、提示文字。
 *                             实测在泛雅新版里是**常量**（每节都写「任务点已完成」），
 *                             不承载任何状态。只能当旁证，绝不能单独下结论。
 *
 * 【仲裁规则】
 *   1. 高 tier 证据**可以否决**低 tier 证据（不是加权平均 —— 平均会让垃圾拖累真话）。
 *   2. 同级冲突 → 结论为 'unknown'，不许猜。
 *   3. 每次否决都必须留下 conflict 记录，供上层打日志 / 落盘 / 汇总。
 *
 * 这个文件只做纯计算，不碰 DOM、不碰状态、不写文件 —— 全部可表驱动测试。
 * ==========================================================================*/
'use strict';

/** 证据分级。数字越大越可信。 */
const TIER = Object.freeze({
  BROWSER: 3,
  PLATFORM_INDEX: 2,
  PLATFORM_DOM: 1,
  DECORATION: 0,
});

/** 判定来源 → tier。来源名沿用各处的 `by` 字段，保证日志和仲裁口径一致。 */
function tierOf(source) {
  switch (String(source || '')) {
    /* 浏览器内核事实 */
    case 'video-ended':
    case 'video-progress':
    case 'played-here':
      return TIER.BROWSER;
    /* 平台服务端索引 */
    case 'toc-section-done':
    case 'toc-unfinish-zero':
    /* ★ D-101：直播的 percent 来自平台接口（服务端算的观看时长），不是前端类名。
       和数据目录 unfinish 同一档：会滞后，但不是渲染残留。 */
    case 'live-platform-percent':
      return TIER.PLATFORM_INDEX;
    /* 前端 DOM 标记 */
    case 'page-video-task-finished':
    case 'page-done-vetoed-by-toc':
    /* ★ D-091：含媒体的「全部任务点完成」仍按 DOM 档看 —— 媒体绿标有「提前标绿」的
       历史（D-085），必须靠 ended / progress 旁证才敢升级。以前这个来源落进 default
       变成 DECORATION(0)，于是正经切节也被记成 tier 0。 */
    case 'all-taskpoints-finished':
      return TIER.PLATFORM_DOM;
    /* ★ D-091：**纯文档**任务点全绿 —— 这一档可以当「平台记账」用。
       依据（D-089 真机实测）：PDF/PPT 的 ans-job-finished 是在「点开 + 拉到底」之后
       由平台记账才写上的（滚到底后约 2 秒内变色），不存在「视频播到 86% 就提前标绿」
       那类进度污染。不加这一档的后果也实测过：一门全是课件的课全部做完，收尾仍是
       「⚠ 未验证 N 节」+ suspect=true + result.ok=false —— 健康路径被判成失败。 */
    case 'all-doc-taskpoints-finished':
      return TIER.PLATFORM_INDEX;
    /* ★★★ D-125（2026-12-09 主人定义）：**「每道题都答完」本身就是完成证据**，
       主人原话：「绿的条件是每个题都答完了，不是以提交成功小节任务完成为成功」。
       所以「测验全部答完并存草稿」不是「策略性跳过」，而是**正当完成**，
       按 PLATFORM_INDEX 算（与目录 unfinish 同档：它是我们对服务端要求的最低满足，
       不是前端装饰文案）。旧口径把它归到 skippedUnsupported，
       一门只剩测验的课收尾永远是「0 完成 + 1 不支持 + ⚠结果可疑」——
       而实际上 18 道题一道不少全答了。 */
    case 'quiz-all-answered':
      return TIER.PLATFORM_INDEX;
    /* 装饰文案 / 未知来源 */
    default:
      return TIER.DECORATION;
  }
}

/**
 * 仲裁一组「主张」。
 *
 * @param {Array<{source:string, says:'done'|'not-done'|'unknown', detail?:any}>} claims
 * @returns {{verdict:'done'|'not-done'|'unknown', by:string, tier:number, conflicts:Array}}
 *
 * 规则：
 *   · 只在「says 明确」的主张里比较（unknown 不参与，也不压制别人）；
 *   · 取 tier 最高者；同 tier 不同结论 → unknown；
 *   · 与胜者结论不同的低 tier 主张，全部记进 conflicts（这是「可见性」的来源）。
 */
function resolve(claims) {
  const list = (Array.isArray(claims) ? claims : [])
    .filter((c) => c && (c.says === 'done' || c.says === 'not-done'))
    .map((c) => ({ source: String(c.source || ''), says: c.says, tier: tierOf(c.source), detail: c.detail }));

  if (!list.length) return { verdict: 'unknown', by: '', tier: -1, conflicts: [] };

  const maxTier = Math.max(...list.map((c) => c.tier));
  const top = list.filter((c) => c.tier === maxTier);
  const verdicts = Array.from(new Set(top.map((c) => c.says)));

  const conflicts = list
    .filter((c) => c.tier < maxTier && c.says !== top[0].says)
    .map((c) => ({ by: c.source, tier: c.tier, says: c.says, overriddenBy: top[0].source, overriddenByTier: maxTier }));

  if (verdicts.length > 1) {
    /* 同级打架 → 不许猜。把两边都记下来，让上层输出「未验证」。 */
    return {
      verdict: 'unknown',
      by: top.map((c) => c.source).join('|'),
      tier: maxTier,
      conflicts: conflicts.concat(top.map((c) => ({ by: c.source, tier: c.tier, says: c.says, sameTierConflict: true }))),
    };
  }

  return { verdict: top[0].says, by: top[0].source, tier: maxTier, conflicts: conflicts };
}

/**
 * 把「本节结算」归到语义桶里 —— 收尾输出「完成几节 / 平台确认几节 / 跳过几节 / 未验证几节」。
 *
 * 【为什么要分类而不是只加一】
 *   旧实现只有 completed / skipped 两个数。用户看到「22 节全跳过、0 错误」，
 *   读成「刷完了」。其实那是 22 条「未验证」——系统根本不知道自己有没有成功。
 *   分类之后，「未验证」这个桶一旦出现，整轮结论就打上问号。
 *
 * @param {{played:boolean, by:string, progress?:number, ended?:boolean, floor?:number}} o
 * @returns {'played'|'platformConfirmed'|'skippedUnsupported'|'unverified'}
 */
function classifyOutcome(o) {
  const x = o || {};
  if (x.played === true) return 'played';

  const by = String(x.by || '');
  const tier = tierOf(by);

  /* 平台服务端索引说完成 —— 可信 */
  if (tier >= TIER.PLATFORM_INDEX) return 'platformConfirmed';

  /* 前端 DOM 说完成 —— 要看有没有旁证：
     · 播放器已播完（ended）
     · 进度已过反证门槛（默认 30%）
     两条都没有，就只能算「未验证」，不许当「确认完成」。 */
  if (tier === TIER.PLATFORM_DOM) {
    const floor = Number.isFinite(x.floor) ? Number(x.floor) : 30;
    const p = Number(x.progress) || 0;
    if (x.ended === true) return 'platformConfirmed';
    if (p >= floor) return 'platformConfirmed';
    return 'unverified';
  }

  /* 明确「不支持的任务类型」（纯文档/讨论）—— 这是已知边界，不算可疑。
     来源名沿用 machine 里记账时用的 'taskpoint-unsupported'，另留几个同义别名。
     ★ D-101：把「策略性跳过测验」的四个来源也归到这里。它们同样是**已知边界**，
     不是「我们不知道发生了什么」：
       chapter-quiz-skipped  按策略不答记分题（或没有可信答案整体留空）
       quiz-dry-run          干跑模式只判定不点选
       quiz-saved-draft      只存草稿不交卷（按配置）
     把它们算成 unverified 会让每一门有测验的课收尾都判「可疑」，
     而那正是 D-086 想消灭的「狼来了」——真正的未知反而被淹掉。 */
  if (by === 'taskpoint-unsupported' || by === 'unsupported-task-kind' || by === 'no-target-task' || by === 'document-only') {
    return 'skippedUnsupported';
  }
  if (by === 'chapter-quiz-skipped' || by === 'quiz-dry-run' || by === 'quiz-partial-saved') {
    return 'skippedUnsupported';
  }
  /* ★ D-125：`quiz-saved-draft` 是旧来源名（D-125 起拆成 quiz-all-answered / quiz-partial-saved）。
     保留映射只为读旧报告不崩；新代码不再产生它。 */
  if (by === 'quiz-saved-draft') return 'skippedUnsupported';
  /* ★ D-121（2026-12-07 真机 11.3）：**想答但页面上根本没有入口**。
     和上面四个同属「已知边界」，不是「不知道发生了什么」：
     服务端清单里有未完成的 quiz，但本节既没有「章节测验」标签、也没有别的卡片可切，
     DOM 里连「测验」二字都不存在（真机快照为证）。
     记成 unverified 会让整门课收尾判「可疑」，而这一类是**确定**的：
     我们没答、也没假装答过，题留给人工 —— 要区分的是「不知道」与「知道但做不到」。 */
  if (by === 'chapter-quiz-unreachable') {
    return 'skippedUnsupported';
  }

  return 'unverified';
}

/**
 * 汇总一节一节的 outcome。
 *
 * suspect=true 说明**这一轮什么都没兑现、也没有一条可信的「早就完成」**——
 * 这种轮次绝不能再报成功。它正是 2026-12-02 那次的形状。
 */
function summarize(outcomes) {
  const list = Array.isArray(outcomes) ? outcomes : [];
  const buckets = { played: 0, platformConfirmed: 0, skippedUnsupported: 0, unverified: 0 };
  const unverifiedSections = [];
  const byReason = {};

  for (const o of list) {
    const cls = classifyOutcome(o);
    buckets[cls] = (buckets[cls] || 0) + 1;
    const reason = String((o && o.by) || 'unknown');
    byReason[reason] = (byReason[reason] || 0) + 1;
    if (cls === 'unverified') unverifiedSections.push({ section: (o && o.section) || '', by: reason, progress: (o && o.progress) || 0 });
  }

  const total = list.length;
  const suspect = total > 0 && buckets.played === 0 && buckets.platformConfirmed === 0;

  return {
    total,
    played: buckets.played,
    platformConfirmed: buckets.platformConfirmed,
    skippedUnsupported: buckets.skippedUnsupported,
    unverified: buckets.unverified,
    byReason,
    unverifiedSections: unverifiedSections.slice(0, 20),
    suspect,
  };
}

/** 一行人类可读的结论 —— 收尾日志和 UI 共用，避免两处口径不一致。 */
function describe(s) {
  const x = s || {};
  const parts = [
    '真播完成 ' + (x.played || 0) + ' 节',
    '平台确认已完成 ' + (x.platformConfirmed || 0) + ' 节',
    '不支持的任务类型 ' + (x.skippedUnsupported || 0) + ' 节',
  ];
  if (x.unverified) parts.push('⚠ 未验证 ' + x.unverified + ' 节');
  let out = parts.join(' | ');
  if (x.suspect) {
    out += '\n⚠ 本轮一节都没真播、也没有任何可信的「早就完成」证据 —— 这个结果**不可当作刷课成功**，请核对课程目录。';
  }
  return out;
}

module.exports = { TIER, tierOf, resolve, classifyOutcome, summarize, describe };
