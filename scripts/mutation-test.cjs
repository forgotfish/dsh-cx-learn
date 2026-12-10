#!/usr/bin/env node
/* ============================================================================
 * mutation-battery.cjs —— 变异测试（证明测试有牙）
 *
 * 做法：对源码逐条注入「故意的 bug」（变异），跑对应测试：
 *   · 测试变红  → 该 bug 被测试覆盖（好事）
 *   · 测试仍绿  → 测试有洞（漏测）
 * 每条变异跑完**必定还原原文件**（finally 里写回原始字节）。
 *
 * 用法：node scripts/mutation-test.cjs [--scope=d066|d065|d064|all]
 * ==========================================================================*/
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const scopeArg = (process.argv.find((a) => a.startsWith('--scope=')) || '').slice(8) || 'all';
const node = process.execPath;

/* 每条：{id, scope, file, old, new, test, why} */
const MUTATIONS = [
  /* ---------------- D-066 探针 ---------------- */
  {
    id: 'M1', scope: 'd066',
    file: 'engine/src/learn/selectors.js',
    /* 单行锚点：文件是 CRLF，多行锚点会被 \r 干扰 */
    old: '      ok: played,',
    new: '      ok: true,',
    test: 'engine/playback-fallback.test.cjs',
    why: 'play() 同步抛时仍报 ok:true → A6 应红',
  },
  {
    id: 'M2', scope: 'd066',
    file: 'engine/src/learn/selectors.js',
    old: '        if (m && m[0].toLowerCase() === want) { v = all[i]; break; }',
    new: '        if (m) { v = all[i]; break; }',
    test: 'engine/playback-fallback.test.cjs',
    why: '不按 objectid 匹配、抓到第一个就播 → A1 应红',
  },
  {
    id: 'M3', scope: 'd066',
    file: 'engine/src/learn/selectors.js',
    old: '    try { v.muted = true; } catch (e2) { /* ignore */ }',
    new: '    /* mutation: 去掉静音 */',
    test: 'engine/playback-fallback.test.cjs',
    why: '不静音 → A1 断言 muted 应红',
  },
  {
    id: 'M4', scope: 'd066',
    file: 'engine/src/learn/machine.js',
    old: '        if (!fb.ok) {',
    new: '        if (false) {',
    test: 'engine/playback-fallback.test.cjs',
    why: '兜底失败也当成功 → B3 应红',
  },
  {
    id: 'M5', scope: 'd066',
    file: 'engine/src/learn/machine.js',
    old: '    if (!(rate > 0) || rate === 1) return;',
    new: '    return;',
    test: 'engine/playback-fallback.test.cjs',
    why: '倍速永不应用 → B5 应红',
  },
  {
    id: 'M6', scope: 'd066',
    file: 'engine/src/learn/machine.js',
    old: '        const verified = await this._verifyVideoStarted(oid, beforeTime, 6000, frameId);',
    new: '        const verified = { ok: true, note: \'mutation: skip verify\' };',
    test: 'engine/playback-fallback.test.cjs',
    why: '跳过起播验证 → B4（调用成功但没真播）应红',
  },
  /* ---------------- D-065 provider 链 ---------------- */
  {
    id: 'M7', scope: 'd065',
    file: 'engine/src/core/ai-providers.js',
    old: '        if (String(text || \'\').trim()) {',
    new: '        if (true) {',
    test: 'engine/ai-providers.test.cjs',
    why: '空文本也算成功 → 回退链用例（4b）应红',
  },
  {
    id: 'M8', scope: 'd065',
    file: 'engine/src/core/ai-providers.js',
    old: '      if (inst && typeof inst.ask === \'function\' && inst.available()) instances.push(inst);',
    new: '      if (inst && typeof inst.ask === \'function\') instances.push(inst);',
    test: 'engine/ai-providers.test.cjs',
    why: '不检查 available() → M8 对应用例应红',
  },
  {
    id: 'M9', scope: 'd065',
    file: 'engine/src/core/ai-providers.js',
    old: '    const err = new Error(\'ALL_PROVIDERS_FAILED [\' + errors.join(\' | \') + \']\');\n    err.code = \'ALL_PROVIDERS_FAILED\';\n    throw err;',
    new: '    return { ok: true, text: \'mutation-fake\' };',
    test: 'engine/ai-providers.test.cjs',
    why: '全失败也返回成功 → 用例 5 应红',
  },
  /* ---------------- D-064 多卡片 ---------------- */
  {
    id: 'M10', scope: 'd064',
    file: 'engine/src/learn/selectors.js',
    old: "        if (oc.indexOf('changeDisplayContent') < 0) continue;",
    new: '        /* mutation: 不再鉴别 */',
    test: 'engine/cards-switch.test.cjs',
    why: '不再鉴别 changeDisplayContent → A1（只认 2 张真卡片）应红',
  },
  {
    id: 'M11', scope: 'd064',
    file: 'engine/src/learn/machine.js',
    old: '    const next = col.cards.find((c) => !this._cardScan.has(String(c.cardid)));',
    new: '    const next = null;',
    test: 'engine/cards-switch.test.cjs',
    why: '永不找未采集的卡（永不切卡）→ B2 应红',
  },
  {
    id: 'M12', scope: 'd064',
    file: 'engine/src/learn/machine.js',
    old: '      if (r.failed) return false;',
    new: '      if (r.failed) continue;   /* mutation: 回退到旧 bug —— 让 failed 卡虚过并集 */',
    test: 'engine/cards-switch.test.cjs',
    why: 'failed 卡重新被忽略（并集虚 true）→ B5「failed 卡不得参与并集通过」应红',
  },
  /* ---------------- D-067（第二批破坏测试的产物） ---------------- */
  {
    id: 'M13', scope: 'd067',
    file: 'engine/src/learn/selectors.js',
    old: '    if (!v && all.length === 1) { v = all[0]; }',
    new: '    if (false) { v = all[0]; }',
    test: 'engine/playback-chaos2.test.cjs',
    why: '去掉「单播放器兜底」→ C1/C2/C5（未加载视频）应红',
  },
  {
    id: 'M14', scope: 'd067',
    file: 'engine/src/learn/machine.js',
    old: '      } else if (info.ok && info.cards.length === 0) {',
    new: '      } else if (false) {',
    test: 'engine/d069-union-gate.test.cjs',
    why: '「读到成功但列表为空」不再判确认无 → 该用例应红（会一直等到超时）',
  },
  /* ---------------- D-068（第三批） ---------------- */
  {
    id: 'M15', scope: 'd068',
    file: 'engine/src/learn/machine.js',
    old: '    if (!this._cardCollect || this._cardCollect.key !== secKey) {',
    new: '    if (false) {',
    test: 'engine/playback-chaos3.test.cjs',
    why: '切节不清卡片账 → E1（陈旧账卡住新节）应红',
  },
  {
    id: 'M16', scope: 'd068',
    file: 'engine/src/learn/selectors.js',
    old: '    try { m.v.playbackRate = r; }',
    new: '    try { m.v.playbackRate = r; m.v.play(); }',
    test: 'engine/playback-chaos3.test.cjs',
    why: 'setRate 里偷偷 play() → E3 应红',
  },
  {
    id: 'M17', scope: 'd068',
    file: 'engine/src/learn/machine.js',
    old: '    if (tries > 3) {',
    new: '    if (false) {',
    test: 'engine/d069-union-gate.test.cjs',
    why: '取消「同一张卡限次」→ F3 后续点击不再受控（配合 _cardAwait 失效时暴露）',
  },
  /* ---------------- D-069（复测报告三处 fail-open） ---------------- */
  {
    id: 'M18', scope: 'd069',
    file: 'engine/src/learn/machine.js',
    old: '    if (col.state === \'pending\' || col.state === \'timeout\') return false;',
    new: '    if (col.state === \'pending\' || col.state === \'timeout\') return null;',
    test: 'engine/d069-union-gate.test.cjs',
    why: '采集未完成/超时不再 fail-closed（改成 null 放行）→ F2 应红',
  },
  {
    id: 'M19', scope: 'd069',
    file: 'engine/src/learn/machine.js',
    old: '      if (!r) return false;                       /* 有卡未采集 → 不许切节（fail-closed） */',
    new: '      if (!r) continue;',
    test: 'engine/d069-union-gate.test.cjs',
    why: '未采集的卡被跳过 → F2「只采 1/2 张」应红（复测 1.3 漏刷的形态）',
  },
  {
    id: 'M20', scope: 'd069',
    file: 'engine/src/learn/machine.js',
    old: '    if (!col || col.key !== secKey) return false;',
    new: '    if (!col) return null;',
    test: 'engine/d069-union-gate.test.cjs',
    why: '不再绑 chapterId → F2「换节后立刻 false」应红',
  },
  {
    id: 'M21', scope: 'd069',
    file: 'engine/src/learn/machine.js',
    old: '      if (doneNow.ok && !greenEarly) {',
    new: '      if (doneNow.ok) {',
    test: 'engine/d069-union-gate.test.cjs',
    why: '恢复「平台标绿就切节」→ F4 应红（86% 直接切走）',
  },
  /* ---------------- D-076（播放中无进展必须停机） ---------------- */
  {
    id: 'M26', scope: 'd076',
    file: 'engine/src/learn/machine.js',
    old: '      } else if ((this._maybeProactiveSnapshot(st), this._noteSectionWait())) {',
    new: '      } else if ((this._maybeProactiveSnapshot(st), false && this._noteSectionWait())) {   /* mutation: 兜底永不触发 */',
    test: 'engine/d076-playing-no-progress.test.cjs',
    why: '播放中无进展兜底失效 → P1「有限拍内停机」应红（实测 201 拍不停）',
  },
  /* ---------------- D-077（计数按实际推进量） ---------------- */
  {
    id: 'M27', scope: 'd077',
    file: 'engine/src/learn/machine.js',
    old: '    const played = sec >= (minSec > 0 ? minSec : 30) || pct >= (minPct > 0 ? minPct : 5);',
    new: '    const played = true;   /* mutation: 永远算播过（回到「点过就算」的老毛病） */',
    test: 'engine/d077-count-by-progress.test.cjs',
    why: '计数恒为 completed → C1「只播 1.9 秒应 skipped」应红（复测真机那个错）',
  },
  /* ★ M28 已退役（D-080）：V1 现在有**两层**冗余保护 ——
       gatherState 的换视频复位块（含 _resetSectionWait）与 PLAYING 分支的复位。
       任何单点变异都会被另一层兜住 → 单条变异无法表达该缺陷。
       等价保护改由 **lessons-check L5** 静态强制（_sectionStuckSince 必须在复位块内），
       以及 d079 V1 的「计时器归零」确定性断言 + d080 W1 覆盖。 */

  /* ---------------- D-081（jump + document 卡） ---------------- */
  {
    id: 'M30', scope: 'd081',
    file: 'engine/src/learn/machine.js',
    old: "      if (this._currentSectionDone(st)) {\n        logger.info('ADVANCE', '本节在目录里已标记完成，直接切下一节（跳过逐卡采集与并集判定）', {",
    new: "      if (false) {   /* mutation: 整节已完成也照样走逐卡采集+并集 */\n        logger.info('ADVANCE', '本节在目录里已标记完成，直接切下一节（跳过逐卡采集与并集判定）', {",
    test: 'engine/d081-jump-and-doc.test.cjs',
    why: '整节已完成仍走逐卡采集 → X1「不得 card_detect_timeout」应红（复测真机必现硬停）',
  },
  /* ---------------- D-080（视频级状态隔离） ---------------- */
  {
    id: 'M29', scope: 'd080',
    file: 'engine/src/learn/machine.js',
    old: '        this._resumeAttempts = 0;\n        this._lastPlayingTime = current;',
    new: '        this._lastPlayingTime = current;   /* mutation: 漏掉 _resumeAttempts 复位 */',
    test: 'engine/d080-video-scope.test.cjs',
    why: '视频级计数器漏复位 → W1「换视频后 _resumeAttempts 归零」应红（lessons-check L5 同一条规则）',
  },
  /* ---------------- D-070（targetKinds + 状态落盘） ---------------- */
  {
    id: 'M22', scope: 'd070',
    file: 'engine/src/learn/judge.js',
    old: '  return out.length ? out : DEFAULT_TARGET_KINDS.slice();',
    new: '  return out;',
    test: 'engine/d070-targetkinds-state.test.cjs',
    why: '空/非法 targetKinds 不再回落默认 → A4 应红',
  },
  {
    id: 'M23', scope: 'd070',
    file: 'engine/src/learn/judge.js',
    old: "  const kinds = normalizeKinds(targetKinds);\n  const media = scoped.filter((t) => t && isTargetKind(t, kinds));",
    new: "  const kinds = normalizeKinds(targetKinds);\n  const media = scoped.filter((t) => t && (t.kind === 'video' || t.kind === 'audio'));",
    test: 'engine/d070-targetkinds-state.test.cjs',
    why: '忽略 targetKinds、写死 video/audio → A2/A3 应红',
  },
  {
    id: 'M24', scope: 'd070',
    file: 'engine/state-bus.js',
    old: '  if (idx >= 0) list[idx] = item; else list.push(item);',
    new: '  list.push(item);',
    test: 'engine/d070-targetkinds-state.test.cjs',
    why: '不 upsert、只追加 → B1「K1 只保留一条」应红',
  },
  {
    id: 'M25', scope: 'd070',
    file: 'engine/src/learn/machine.js',
    old: '      this._persistSectionState(col);',
    new: '      /* mutation: 不落盘 */',
    test: 'engine/d070-targetkinds-state.test.cjs',
    why: '采集后不落盘 → 该路径无断言，仅作占位（见下方说明）',
  },

  /* ---------------- D-084 采集点 / resume / purge ---------------- */
  {
    id: 'M35', scope: 'd084',
    file: 'engine/src/learn/machine.js',
    old: '      if (this._cardSnapKeys.has(cardid)) return \'\';',
    new: '      if (false) return \'\';',
    test: 'engine/d084-capture-points.test.cjs',
    why: '去掉 cardid 去重 → C2「100 次只落 1 张」应红',
  },
  {
    id: 'M36', scope: 'd084',
    file: 'engine/src/learn/machine.js',
    old: '      this._captureCardSnapshot(st, col, \'card_mounted\');',
    new: '      /* mutation: 挂载时不采 */',
    test: 'engine/d084-capture-points.test.cjs',
    why: '把采集点从 _recordCurrentCard 摘掉 → C1 应红（这正是复测 §3 的原 bug）',
  },
  {
    id: 'M37', scope: 'd084',
    file: 'engine/src/learn/machine.js',
    old: '        this._captureCardSnapshot(st, this._cardCollect, \'done_section_early_exit\');',
    new: '        /* mutation: 早退不采 */',
    test: 'engine/d084-capture-points.test.cjs',
    why: '早退分支不采 → C3 应红（D-083 与 D-081 互相抵消的那个场景）',
  },
  {
    id: 'M38', scope: 'd084',
    file: 'engine/src/learn/machine.js',
    /* 两处调用（tick 第一拍 + 视频播完）语义不同，两处都要保留 → 锚点用带上下文的唯一片段 */
    old: "       与任何分支无关；`decision` 里 skip 档会明确写 `skip-by-mode`。 */\n    this._noteQuizDecision(st);\n",
    new: "       与任何分支无关；`decision` 里 skip 档会明确写 `skip-by-mode`。 */\n    /* mutation: tick 不打决策日志 */\n",
    test: 'engine/d084-capture-points.test.cjs',
    why: '决策日志退回分支内 → C4「skip 档也打」应红',
  },
  {
    id: 'M39', scope: 'd084',
    file: 'engine/src/learn/machine.js',
    old: '        tocMayLag: true,',
    new: '        tocMayLag: false,',
    test: 'engine/d084-capture-points.test.cjs',
    why: '不再标注平台视角会滞后 → R1 应红',
  },
  {
    id: 'M40', scope: 'd084',
    file: 'engine/src/learn/machine.js',
    old: '        engineCompleted: this.counters.sectionsCompleted,',
    new: '        engineCompleted: done,',
    test: 'engine/d084-capture-points.test.cjs',
    why: '引擎视角错用平台计数 → R1（engineCompleted=5 vs tocDone=3）应红',
  },
  {
    id: 'M41', scope: 'd084',
    file: 'engine/src/login/index.js',
    old: "  return path.join(base, 'purge-pending.json');",
    new: "  return path.join(base, 'x.json');",
    test: 'engine/d084-capture-points.test.cjs',
    why: '标记文件名写错 → 宿主永远读不到 → P1 应红',
  },
  {
    id: 'M42', scope: 'd084',
    file: 'engine/src/login/index.js',
    old: '  return [200, 400, 800, 1600, 3200, 5000, 5000, 5000];',
    new: '  return [5000];',
    test: 'engine/d084-capture-points.test.cjs',
    why: '退避退回单次长等（不再递增重试）→ P1 的退避序列断言应红',
  },
  {
    id: 'M43', scope: 'd084',
    file: 'engine/src/learn/machine.js',
    old: '      this._cardSnapKeys.add(cardid);',
    new: '      /* mutation: 不记账 */',
    test: 'engine/d084-destructive.test.cjs',
    why: '不记账 → D3「失败也记账」/ D4「100 次只落 1 张」应红',
  },
  {
    id: 'M44', scope: 'd084',
    file: 'engine/src/learn/machine.js',
    /* 唯一性有**两层**保险（文件名带 safeId + 序号退让），只拆一层另一层会兜住 → 必须整块拆掉 */
    old: "      const safeId = String(cardid).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16) || 'x';\n      const baseName = stamp + '-card_structure-' + String(why || 'x') + '-' + safeId;\n      let jsonPath = path.join(dir, baseName + '.json');\n      for (let n = 2; fs.existsSync(jsonPath) && n <= 50; n += 1) {\n        jsonPath = path.join(dir, baseName + '-' + n + '.json');\n      }",
    new: "      const jsonPath = path.join(dir, stamp + '-card_structure-' + String(why || 'x') + '.json');",
    test: 'engine/d084-destructive.test.cjs',
    why: '拆掉整层唯一性 → 同毫秒两张互相覆盖（破坏测试 D5b 抓到的真 bug）→ D5b 应红',
  },
  /* ── D-085：页内绿标的反证否决（真机 22 节全跳过的那次事故） ───────────── */
  {
    id: 'M45', scope: 'd085',
    file: 'engine/src/learn/judge.js',
    old: "  if (!(unfinish > 0)) return null;                       /* 目录没说是未完成 → 不否决 */",
    new: "  if (true) return null;",
    test: 'engine/d085-green-veto.test.cjs',
    why: '去掉「目录反证」这一层 → 假绿重新生效 → G1/G2/G11 应红',
  },
  {
    id: 'M46', scope: 'd085',
    file: 'engine/src/learn/judge.js',
    old: "  if (p >= floor) return null;                            /* 中途进度 → 按 D-073 放行，不白播 */",
    new: "",
    test: 'engine/d085-green-veto.test.cjs',
    why: '删掉 D-073 让步门槛 → 85.9% 的真·已看完会被判假绿并重播 → G4 应红',
  },
  {
    id: 'M47', scope: 'd085',
    file: 'engine/src/learn/judge.js',
    old: "  const v = o.video || null;\n  if (!v || v.found !== true) return null;                /* 读不到播放器 → 无能力反证 */",
    new: "  const v = { found: true, ended: false, progress: 0 };",
    test: 'engine/d085-green-veto.test.cjs',
    why: '读不到播放器也强行否决 → 无播放器的节（纯文档/直播）会被永久卡住 → G7 应红',
  },
  {
    id: 'M48', scope: 'd085',
    file: 'engine/src/learn/machine.js',
    old: "      video: (st && st.video) || null,",
    new: "      video: null,",
    test: 'engine/d085-green-veto.test.cjs',
    why: 'machine 不把播放器状态交给判据 → 修复变死代码（纯函数仍绿，接线红）→ G12 应红',
  },
  {
    id: 'M49', scope: 'd085',
    file: 'engine/src/learn/judge.js',
    old: "  if (v.ended === true) return null;                      /* 真播完了 → 绿标可信 */",
    new: "",
    test: 'engine/d085-green-veto.test.cjs',
    why: '删掉 ended 放行 → 真播完的视频被判假绿反复重播 → G6 应红',
  },
  {
    id: 'M50', scope: 'd085',
    file: 'engine/src/learn/selectors.js',
    old: "          cardDom = { attach: attachCount, nodes: domNodes, taskNodes: taskNodes };",
    new: "          cardDom = { attach: attachCount, nodes: domNodes };",
    test: 'engine/d085-green-veto.test.cjs',
    why: '把任务点本体从取证里摘掉 → 下次再出假绿又查不出是谁给的 → G13 应红',
  },
  /* ── D-086：证据分级 + 语义化结算 + 平台契约 fixture ──────────────────── */
  {
    id: 'M51', scope: 'd086',
    file: 'engine/src/learn/evidence.js',
    old: "  if (tier === TIER.PLATFORM_DOM) {\n    const floor = Number.isFinite(x.floor) ? Number(x.floor) : 30;\n    const p = Number(x.progress) || 0;\n    if (x.ended === true) return 'platformConfirmed';\n    if (p >= floor) return 'platformConfirmed';\n    return 'unverified';\n  }",
    new: "  if (tier === TIER.PLATFORM_DOM) return 'platformConfirmed';",
    test: 'engine/d086-outcome-evidence.test.cjs',
    why: 'DOM 说完成就一律当确认 → 22 节全跳过的静默空跑会重新变成「成功」→ E6/E9 应红',
  },
  {
    id: 'M52', scope: 'd086',
    file: 'engine/src/learn/evidence.js',
    old: "  const suspect = total > 0 && buckets.played === 0 && buckets.platformConfirmed === 0;",
    new: "  const suspect = false;",
    test: 'engine/d086-outcome-evidence.test.cjs',
    why: '去掉可疑标记 → 收尾又能报「0 错误」→ E9/E14 应红',
  },
  {
    id: 'M53', scope: 'd086',
    file: 'engine/src/learn/machine.js',
    old: "    if (sum.suspect) this.suspectResult = true;",
    new: "    this.suspectResult = undefined;",
    test: 'engine/d086-outcome-evidence.test.cjs',
    why: 'machine 不把可疑标记传出去 → 上层仍然以为正常结束 → E14 应红',
  },
  {
    id: 'M54', scope: 'd086',
    file: 'engine/src/learn/machine.js',
    old: "      this.outcomes.push(rec);",
    new: "      /* 不记账 */",
    test: 'engine/d086-outcome-evidence.test.cjs',
    why: '逐节结果不落账 → 收尾没有任何依据可汇总 → E13 应红',
  },
  {
    id: 'M55', scope: 'd086',
    file: 'engine/src/learn/evidence.js',
    old: "  const verdicts = Array.from(new Set(top.map((c) => c.says)));",
    new: "  const verdicts = [top[0].says];",
    test: 'engine/d086-outcome-evidence.test.cjs',
    why: '同级冲突不再判 unknown（谁先来谁说了算）→ E3 应红',
  },
  {
    id: 'M56', scope: 'd086',
    file: 'engine/src/learn/judge.js',
    old: "  if (item && typeof item.unfinish === 'number' && item.unfinish === 0) {\n    return { done: true, by: 'toc-unfinish-zero', unfinish: 0, count: 0 };\n  }",
    new: "",
    test: 'engine/contract-fixture.test.cjs',
    why: '不让平台索引优先 → 完成与否仍由前端类名说了算（tier 顺序名存实亡）→ C1 的 1.1-done 应红',
  },
  /* ── D-087：二维码到期必须换码（真机扫两次仍超时） ───────────────────── */
  {
    id: 'M57', scope: 'd087',
    file: 'engine/login-flow.js',
    old: "      if (!r.ok && typeof deps.reloadLoginPage === 'function') {",
    new: "      if (false) {",
    test: 'engine/d087-qr-refresh.test.cjs',
    why: '页内换码失败后不兜底重载 → 屏幕上一直是废码，用户扫了也没用 → R1 应红',
  },
  {
    id: 'M58', scope: 'd087',
    file: 'engine/login-flow.js',
    old: "          if (Number(rr.qrBornAt) > 0) lastRefreshAt = Number(rr.qrBornAt);",
    new: "          /* 不校准计时起点 */",
    test: 'engine/d087-qr-refresh.test.cjs',
    why: '重载后不校准计时 → 每轮都重载，把登录页刷成幻灯片 → R2 应红',
  },
  {
    id: 'M59', scope: 'd087',
    file: 'engine/login-flow.js',
    old: "const wrapped = await withTimeout((async () => deps.reloadLoginPage())(), 30000, 'reload-login-page')\n          .catch((e) => ({ ok: false, error: String((e && e.message) || e) }));",
    new: "const wrapped = await deps.reloadLoginPage();",
    test: 'engine/d087-qr-refresh.test.cjs',
    why: '重载异常不兜住 → 一次导航失败就把整个登录流程搞崩 → R4 应红',
  },
  {
    id: 'M60', scope: 'd087',
    file: 'engine/login-flow.js',
    old: "        const rr = (wrapped && wrapped.value !== undefined && wrapped.ok === true) ? wrapped.value : wrapped;",
    new: "        const rr = wrapped;",
    test: 'engine/d087-qr-refresh.test.cjs',
    why: '不解 withTimeout 的 {ok,value} 包装 → 校准失效且「重载失败」被当成功（写测试时抓到的真 bug）→ R2 应红',
  },
  /* ── D-088：本节算不算完成，要逐个任务点看（PPT/书籍/视频） ───────────── */
  {
    id: 'M61', scope: 'd088',
    file: 'engine/src/learn/judge.js',
    old: "  const pending = auto.filter((t) => t.finished !== true);\n  if (!pending.length) {",
    new: "  const pending = auto.filter((t) => t.kind === 'video' && t.finished !== true);\n  if (!pending.length) {",
    test: 'engine/d088-section-taskpoints.test.cjs',
    why: '只看视频不看 PPT/书籍 → 「视频绿了就当整节完成」，正是 22 节漏刷的形状 → S1/S3/S4 应红',
  },
  {
    id: 'M62', scope: 'd088',
    file: 'engine/src/learn/judge.js',
    old: "  const auto = scoped.filter((t) => t && AUTO_KINDS.indexOf(String(t.kind || '')) >= 0);",
    new: "  const auto = scoped.filter((t) => t);",
    test: 'engine/d088-section-taskpoints.test.cjs',
    why: '把测验/讨论也算进「必须完成」→ D-074 的「永远差一个」死循环会回来 → S5 应红',
  },
  {
    id: 'M63', scope: 'd088',
    file: 'engine/src/learn/judge.js',
    old: "  if (!pending.length) {\n    return { ok: true, done: true, by: 'all-taskpoints-finished', total: auto.length, finishedCount: auto.length, kinds, pendingKinds: [] };\n  }",
    new: "  if (pending.length <= auto.length) {\n    return { ok: true, done: true, by: 'all-taskpoints-finished', total: auto.length, finishedCount: auto.length, kinds, pendingKinds: [] };\n  }",
    test: 'engine/d088-section-taskpoints.test.cjs',
    why: '只要「没有更多欠账」就算完成 → 任何没做完的节都会被当完成 → S1/S3 应红',
  },
  {
    id: 'M64', scope: 'd088',
    file: 'engine/src/learn/judge.js',
    old: "  const pending = auto.filter((t) => t.finished !== true);",
    new: "  const pending = auto.filter((t) => t.finished === false);",
    test: 'engine/d088-section-taskpoints.test.cjs',
    why: '缺字段不再按未完成处理 → 探针少读一个字段就会静默判完成（fail-open）→ S8 应红',
  },
  {
    id: 'M65', scope: 'd088',
    file: 'engine/src/learn/judge.js',
    old: "  if (stale) return { ok: false, done: false, by: 'inventory-from-other-section' };",
    new: "",
    test: 'engine/d088-section-taskpoints.test.cjs',
    why: '不校验任务点属于哪一节 → 拿上一节的「已完成」跳过本节（D-069 漏刷）→ S6 应红',
  },
  {
    id: 'M66', scope: 'd088',
    file: 'engine/src/learn/judge.js',
    old: "    pendingKinds: uniq(pending.map((t) => String(t.kind || 'unknown'))),",
    new: "    pendingKinds: [],",
    test: 'engine/d088-section-taskpoints.test.cjs',
    why: '不报「还差哪几类」→ 日志只会说「没完成」，查不出卡在 PPT 还是书籍 → S1/S3 应红',
  },
  /* ── D-089：文档类任务点＝点进去+拉到底（主人实测规则） ───────────────── */
  {
    id: 'M67', scope: 'd089',
    file: 'engine/src/learn/machine.js',
    old: '      const docStep = await this._ensureDocTasksDone(st, sec);',
    new: '      const docStep = null;',
    test: 'engine/chapter-flow.test.cjs',
    why: '切节前漏检文档任务点，回放应捕获提前切节',
  },
  {
    id: 'M68', scope: 'd089',
    file: 'engine/src/learn/machine.js',
    old: "        this.stop('doc_task_unfinished');",
    new: "",
    test: 'engine/d089-doc-taskpoint.test.cjs',
    why: '文档做不掉也不停机 → 原地空转，或静默跳过 → D6 应红',
  },
  {
    id: 'M70', scope: 'd089',
    file: 'engine/src/learn/selectors.js',
    old: '            finished: finishedByClass,\n            finishedByClass: finishedByClass,',
    new: '            finished: finishedByClass || finishedByLabel,\n            finishedByClass: finishedByClass,',
    test: 'engine/d089-doc-taskpoint.test.cjs',
    why: '退回「类名或文案取或」→ 那句固定文案又让所有任务点变成已完成 → D5 应红',
  },
  {
    id: 'M71', scope: 'd099',
    file: 'engine/src/learn/machine.js',
    old: "  RESUME_PENDING:                   { progress: false },",
    new: "  RESUME_PENDING:                   { progress: true },",
    test: 'engine/d099-progress-semantics.test.cjs',
    why: '退回「等待也声称进展」→ run.js 每两拍清零 failures，两道防呆同时失效（真内核复现过）→ T1 应红',
  },
  {
    id: 'M72', scope: 'd099',
    file: 'engine/src/learn/run.js',
    old: '      if (step.waiting === true) {\n        consecutiveNonProgress = 0;\n        consecutiveWaitConfirm += 1;',
    new: '      if (step.waiting === true) {\n        consecutiveNonProgress = 0;\n        machine.failures = 0;\n        consecutiveWaitConfirm += 1;',
    test: 'engine/d099-progress-semantics.test.cjs',
    why: '让 waiting 分支也清零 failures → 防呆重新失效 → T2 应红',
  },
  {
    id: 'M73', scope: 'd099',
    file: 'engine/src/learn/machine.js',
    old: '            const mediaErr = this._noteMediaError(st.video);',
    new: '            const mediaErr = { attempts: 0 };',
    test: 'engine/i002-live-video.test.cjs',
    why: '媒体硬错不按 objectid 记账 → 「点了播放但没动」拿不到带名字的停机码 → V3 应红',
  },
  {
    id: 'M74', scope: 'd100',
    file: 'engine/src/learn/machine.js',
    old: '      const dryRun = !!((this.cfg && this.cfg.ai && this.cfg.ai.dryRun) === true) && isWorkPage;',
    new: '      const dryRun = false && isWorkPage;',
    test: 'engine/d100-dryrun.test.cjs',
    why: '回到「dryRun 只写日志、不拦点击」→ 记分题重新被 AI 点选 → R1 应红',
  },
  {
    id: 'M75', scope: 'd101',
    file: 'engine/src/learn/machine.js',
    old: "        return this.advanceSection(st, {\n          by: 'quiz-dry-run',",
    new: "        return this.advanceSection(st, undefined) || {\n          by: 'quiz-dry-run',",
    test: 'engine/d101-outcome-accounting.test.cjs',
    why: '切节出口不记账 → 这一节在收尾里凭空消失（总对不上的由来）→ A1/B2 应红',
  },
  {
    id: 'M76', scope: 'd101',
    file: 'engine/src/learn/evidence.js',
    old: "    case 'live-platform-percent':",
    new: "    case 'live-platform-percent-DISABLED':",
    test: 'engine/d101-outcome-accounting.test.cjs',
    why: '直播 percent 退回 DECORATION(0) → 达标也被记成未验证 → B1 应红',
  },
  {
    id: 'M77', scope: 'd102',
    file: 'engine/src/learn/machine.js',
    old: "  LIVE_WAITING:                     { progress: false, waiting: true },",
    new: "  LIVE_WAITING:                     { progress: true },",
    test: 'engine/d102-live-slicing.test.cjs',
    why: '直播等待变回「progress:true」→ 主循环每拍清零 failures，兜底再次失效 → L1/L2 应红',
  },
  {
    id: 'M78', scope: 'd102',
    file: 'engine/src/learn/machine.js',
    old: "    await sleep(pollMs);\n    const now = await this._liveInfo(knowledgeId, liveId, ctx);",
    new: "    await sleep(0);\n    const now = await this._liveInfo(knowledgeId, liveId, ctx);",
    test: 'engine/d102-live-slicing.test.cjs',
    why: '把 poll 周期 sleep 去掉 → 变成忙等空转（一拍内狂打接口）→ L7 的「只 sleep 一次」应红',
  },
  {
    id: 'M81', scope: 'd106',
    file: 'engine/src/learn/machine.js',
    old: "      /* ★ D-106：脱敏后再落盘。诊断价值保留（knowledgeid/objectid 这些结构标识不动），\n         抹掉的是会话票据与本机用户名的路径。 */\n      fs.writeFileSync(jsonPath, JSON.stringify(redactDeep(payload), null, 2), 'utf8');",
    new: "      fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2), 'utf8');",
    test: 'engine/d106-redaction.test.cjs',
    why: '诊断快照不脱敏直接落盘 → 会话票据明文进磁盘 → R7/R9 应红',
  },
  {
    id: 'M82', scope: 'd106',
    file: 'engine/src/core/redact.js',
    old: "  'enc', 'cpi', 'openc', 'token', 'access_token', 'refresh_token', 'ticket',",
    new: "  'token', 'access_token', 'refresh_token', 'ticket',",
    test: 'engine/d106-redaction.test.cjs',
    why: '把 enc/cpi/openc 从票据清单里拿掉 → 超星最关键的会话票据明文落盘 → R1 应红',
  },
  {
    id: 'M83', scope: 'd108',
    file: '.gitignore',
    old: '.agent-teams/',
    new: '.agent-teams-ignored-by-mistake/',
    test: 'engine/d108-cleanup.test.cjs',
    why: '把 .agent-teams 从 .gitignore 拿掉（回到"垃圾会误进版本库"的状态）→ C1 应红',
  },
  {
    id: 'M84', scope: 'd108',
    file: 'scripts/release.cjs',
    old: "const dirty = String(st.stdout || '').split('\\n').filter((l) => l.trim());",
    new: "const dirty = String(st.stdout || '').split('\\n').filter((l) => l.trim() && !/^\\?\\?\\s+(\\.agent-teams\\/|HANDOFF-)/.test(l));",
    test: 'engine/d108-cleanup.test.cjs',
    why: '把「特判放行未跟踪垃圾」加回脏检查 → 垃圾又能无限堆积 → C2 应红',
  },
  {
    id: 'M85', scope: 'd109',
    file: 'engine/src/learn/machine.js',
    old: '    this.sec = createSectionState();\n    this._currentChapterIdValue = target.chapterId || \'\';',
    new: '    this._currentChapterIdValue = target.chapterId || \'\';',
    test: 'engine/d109-section-state.test.cjs',
    why: '换节不替换本节状态（回到"增量清零"语义）→ X4 应红',
  },
  {
    id: 'M86', scope: 'd109',
    file: 'engine/src/learn/machine.js',
    old: '  startedVideoSrcs: () => new Set(),       /* D-105：按 src 的「本次起播过」指纹 */\n',
    new: '',
    test: 'engine/d109-section-state.test.cjs',
    why: '把 startedVideoSrcs 从本节状态里摘掉（D-105 复发路径）→ X1 应红',
  },
  {
    id: 'M87', scope: 'd110',
    file: 'engine/src/learn/machine.js',
    old: '    if (lastOutcome && typeof lastOutcome === \'object\' && !this._outcomeRecorded) {\n      this._countSectionOutcome(lastOutcome);\n      this._outcomeRecorded = lastOutcome;\n    }',
    new: '    if (false) {\n      this._countSectionOutcome(lastOutcome);\n    }',
    test: 'engine/d110-advance-chokepoint.test.cjs',
    why: '把收口点关掉（回到"各出口自己记"的形态）→ Y1/Y5 应红',
  },
  {
    id: 'M88', scope: 'd110',
    file: 'engine/src/learn/machine.js',
    old: "  async advanceSection(st, lastOutcome) {",
    new: "  async advanceSection(st) {",
    test: 'engine/d110-advance-chokepoint.test.cjs',
    why: '签名丢掉 lastOutcome（原因传不进来）→ Y1/Y3 应红',
  },
  {
    id: 'M89', scope: 'd111',
    file: 'engine/src/learn/machine.js',
    old: '    const eff = OUTCOME_EFFECT[outcome];',
    new: '    const eff = OUTCOME_EFFECT[outcome] || { progress: false };',
    test: 'engine/d111-outcome-table.test.cjs',
    why: '未登记 outcome 不再抛错（退回"默默算没进展"）→ Z5 应红',
  },
  {
    id: 'M90', scope: 'd111',
    file: 'engine/src/learn/machine.js',
    old: '    if (eff.waiting) out.waiting = true;',
    new: '',
    test: 'engine/d111-outcome-table.test.cjs',
    why: '丢掉表里的 waiting 语义 → Z5/Z6 应红',
  },
  {
    id: 'M91', scope: 'd112',
    file: 'CHANGELOG.md',
    old: '（24 项）：含**反向保护**',
    new: '（28 项）：含**反向保护**',
    test: 'engine/d107-docs-truth.test.cjs',
    why: '把项数写回那个从来没对过的 28（D-112 修掉的原值）→ D4 应对账出「文档写 28 实际 24」',
  },
  {
    id: 'M92', scope: 'd113',
    file: 'engine/login-flow.js',
    old: "          if (!stillOnLogin(after)) {",
    new: "          if (false) {",
    test: 'engine/login-flow.test.cjs',
    why: '取消「落地页失效就救回登录页」（回到 2026-12-04 真机那个卡死形态：错误页上没有 uuid，探活全死）→ D-113 用例应红',
  },
  /* ---------------- D-115 测验跳过不是本节结束 ---------------- */
  {
    id: 'M93', scope: 'd115',
    file: 'engine/src/learn/machine.js',
    old: '          if (!gate.ok) {',
    new: '          if (false) {',
    test: 'engine/d115-quiz-skip-gate.test.cjs',
    why: '把「跳过测验」的整节闸门关掉 → 退回真机 11.3 那个形态（119.9 秒的视频一帧没播就被结算成 skipped）→ G1/G4 应红',
  },
  {
    id: 'M94', scope: 'd115',
    file: 'engine/src/learn/machine.js',
    old: '      if (exitGate && exitGate.ok === false) {',
    new: '      if (false) {',
    test: 'engine/d115-quiz-skip-gate.test.cjs',
    why: '本节还有活儿也照旧报 toc_end_reached → 事故在报告里长得像「这门课跑完了」→ G7 应红',
  },
  {
    id: 'M95', scope: 'd115',
    file: 'engine/src/learn/machine.js',
    old: '      const secs = items.filter((x) => x && !x.chapterHeader);',
    new: '      const secs = items.filter((x) => x);',
    test: 'engine/d115-quiz-skip-gate.test.cjs',
    why: '把章标题重新算成小节 → 真机 41 小节又变回 52 项（虚高 11）→ G9 应红',
  },
  {
    id: 'M96', scope: 'd119',
    file: 'engine/src/learn/section-decision.js',
    old: '  if (labeled.length !== quizLabeled) {',
    new: '  if (false) {',
    test: 'engine/d119-quiz-only-remainder.test.cjs',
    why: '让「服务端明确标了某份文档没读完」不再阻止 quiz-only 判定 → 真欠账会被测验顶包 → G2 应红',
  },
  {
    id: 'M97', scope: 'd119',
    file: 'engine/src/learn/section-decision.js',
    old: '  if (unfinish !== quizLabeled) {',
    new: '  if (false) {',
    test: 'engine/d119-quiz-only-remainder.test.cjs',
    why: '去掉「剩余数必须恰好等于带未完成标签的项数」→ 服务端报了未完成但页面无标签时会被误判为 quiz-only 放掉真欠账 → G3a/G3c 应红',
  },
  {
    id: 'M98', scope: 'd119',
    file: 'engine/src/learn/machine.js',
    old: "      if (this._quizOnlyRemainder(st).only) {\n        this._logThrottled('d119_doc_skip_quiz_only', 20000, () => {",
    new: "      if (false) {\n        this._logThrottled('d119_doc_skip_quiz_only', 20000, () => {",
    test: 'engine/d119-quiz-only-remainder.test.cjs',
    why: '恢复「只剩测验也去滚文档」的空转 → 真机白烧 5 轮 ≈70s → G6 应红',
  },
  {
    id: 'M99', scope: 'd119',
    file: 'engine/src/learn/machine.js',
    old: "      const stopReason = exitGate && exitGate.by === 'chapter-quiz-policy'\n        ? 'toc_end_quiz_skipped'\n        : (exitGate && exitGate.by === 'chapter-quiz-unreachable'\n          ? 'toc_end_quiz_unreachable'\n          : decision.stopReason);",
    new: "      const stopReason = decision.stopReason;",
    test: 'engine/d119-quiz-only-remainder.test.cjs',
    why: '把「只剩测验」的收尾重新报成 toc_end_reached（读起来像"这门课跑完了"）→ G7 应红',
  },
  {
    id: 'M100', scope: 'd119',
    file: 'engine/src/learn/machine.js',
    old: "      if (quizOnly.only && this._quizAnswering()) {",
    new: "      if (false) {",
    test: 'engine/d119-quiz-only-remainder.test.cjs',
    why: '去掉「非 skip 策略不许放行」这道守卫 → save/submit 模式下会把该作答的测验当"策略跳过"吞掉（Issue #2）→ G9 应红',
  },
  /* ===== D-120 / Issue #2：章节测验必须真的走得到 ===== */
  {
    id: 'M101', scope: 'd120',
    file: 'engine/src/learn/machine.js',
    old: "    if (this._quizAnswering() && this._quizReachable(st)) {\n      const pq = this._pendingQuizTasks(st);",
    new: "    if (false) {\n      const pq = this._pendingQuizTasks(st);",
    test: 'engine/d120-chapter-quiz-reachability.test.cjs',
    why: '并集重新看不见测验（= Issue #2 第 2 条）→ 视频绿了就判全绿、测验永不处理 → G1 应红',
  },
  {
    id: 'M102', scope: 'd120',
    file: 'engine/src/learn/machine.js',
    old: "    if (this._videoGreenEarly(st)) {\n      this._logThrottled('d120_union_green_early', 15000, () => {",
    new: "    if (false) {\n      this._logThrottled('d120_union_green_early', 15000, () => {",
    test: 'engine/d120-chapter-quiz-reachability.test.cjs',
    why: '把并集出口重新排到 greenEarly 之前（= Issue #2 第 1 条）→ 视频只播到 88% 就切节 → G5 应红',
  },
  {
    id: 'M103', scope: 'd120',
    file: 'engine/src/learn/machine.js',
    old: "      if (!this._quizAnswering()) return null;\n      if (this._quizTabOpened) return null;",
    new: "      if (true) return null;\n      if (this._quizTabOpened) return null;",
    test: 'engine/d120-chapter-quiz-reachability.test.cjs',
    why: '整个触发点短路（= Issue #2 第 3 条：只剩测验的节永远走不到答题）→ G2 应红',
  },
  {
    id: 'M104', scope: 'd120',
    file: 'engine/src/learn/machine.js',
    old: "      return !!(process.env.CX_LLM_ASK_URL || process.env.CX_LLM_MODEL);",
    new: "      return true;",
    test: 'engine/d120-chapter-quiz-reachability.test.cjs',
    why: '「没配 AI 也算要作答」→ 并集拦住、测验又答不了 → 本节永久死锁 → G4 应红',
  },
  {
    id: 'M105', scope: 'd120',
    file: 'engine/src/learn/machine.js',
    old: "      if (pv && pv.ok && Array.isArray(pv.pending) && pv.pending.length) return null;",
    new: "      if (false) return null;",
    test: 'engine/d120-chapter-quiz-reachability.test.cjs',
    why: '去掉「视频优先」守卫 → 测验会抢走还没播完的视频（D-115 重演）→ G7 应红',
  },
  /* ===== D-121：未完成标签的归属 + 测验无入口不许空转 ===== */
  {
    id: 'M106', scope: 'd120',
    file: 'engine/src/learn/judge.js',
    old: "  if (o.mediaVetoedByLabel === false) return null;",
    new: "  if (false) return null;",
    test: 'engine/d085-green-veto.test.cjs',
    why: '绿标否决重新不认「未完成标签落在谁身上」→ 测验欠账又被算到视频头上（真机 11.3 无限重播）→ G9 应红',
  },
  {
    id: 'M107', scope: 'd120',
    file: 'engine/src/learn/machine.js',
    old: "    if (this._quizAnswering() && this._quizReachable(st)) {",
    new: "    if (this._quizAnswering()) {",
    test: 'engine/d120-chapter-quiz-reachability.test.cjs',
    why: '并集重新无视「够不够得着」→ 没入口时死拦 → 空转变死循环 → G11 应红',
  },
  {
    id: 'M108', scope: 'd120',
    file: 'engine/src/learn/evidence.js',
    old: "  if (by === 'chapter-quiz-unreachable') {\n    return 'skippedUnsupported';\n  }",
    new: "  if (false) {\n    return 'skippedUnsupported';\n  }",
    test: 'engine/d120-chapter-quiz-reachability.test.cjs',
    why: '把「测验无入口」重新归到 unverified → 整门课收尾判「可疑」，真问题被淹 → G11 应红',
  },

  /* ==========================================================================
   * D-122 · 多选题作答 + 只保存不提交（真机 11.3 底部内嵌卷子，18 题含 6 道多选）
   * ========================================================================*/
  /* ★ 原 M109（题型退回 judge/single）已撤销：D-123 把题型判据改成读题块 data 属性，
     该锚点已不存在；同类缺陷改由 M115（d123）覆盖 —— 一条缺陷一个变异，不重复。 */
  {
    id: 'M110', scope: 'd122',
    file: 'engine/src/learn/machine.js',
    old: "            if (p.item.type === 'multi') {\n              const list = Array.isArray(a.indexList) ? a.indexList.filter(function (x) { return x >= 0; }) : [];\n              if (list.length) batchMulti[p.blockIndex] = list;\n              return;\n            }",
    new: "            if (p.item.type === 'multi') { return; }",
    test: 'engine/d122-multi-select-save-only.test.cjs',
    why: '恢复「多选整块丢弃」的旧行为 → 多选永远留空 → G2.2/G2.3 应红',
  },
  {
    id: 'M111', scope: 'd122',
    file: 'engine/src/learn/machine.js',
    old: "        if (pickList.length) {\n          const clicked = [];\n          for (const oi of pickList) {",
    new: "        if (false) {\n          const clicked = [];\n          for (const oi of pickList) {",
    test: 'engine/d122-multi-select-save-only.test.cjs',
    why: '关掉「多选逐个点上」的循环 → 多选题一个都不点 → G2.1/G2.2 应红',
  },
  {
    id: 'M112', scope: 'd122',
    file: 'engine/src/learn/machine.js',
    old: "            if (_isMulti) {\n              const _id = 'm' + blk.i;",
    new: "            if (false) {\n              const _id = 'm' + blk.i;",
    test: 'engine/d122-multi-select-save-only.test.cjs',
    why: '让多选退回 askAI 单下标通道 → 只可能点一个选项 → G2.2/G2.3 应红',
  },

  /* ==========================================================================
   * D-123 · 多选题选项结构（真机：多选 li 没有 font-cxsecret / num_option / data）
   * ========================================================================*/
  {
    id: 'M113', scope: 'd123',
    file: 'engine/src/learn/selectors.js',
    old: "    if (!lis || !lis.length) {\n      try { lis = block.querySelectorAll(S.quizOptionFallbackSel); } catch (e2) { lis = null; }\n    }",
    new: "    if (false) {\n      try { lis = block.querySelectorAll(S.quizOptionFallbackSel); } catch (e2) { lis = null; }\n    }",
    test: 'engine/d123-multi-option-structure.test.cjs',
    why: '去掉多选兜底选择器 → 多选题 opts 为 0 → 整题被丢 → G1.2/G1.3 应红',
  },
  /* ★ 原 M114（aria-label 取字母）已撤销：真机核对后确认那是死代码 ——
     选项字母一律按位置重编（A/B/C/D），aria-label 顺序与位置一致，读了不影响任何行为。
     给它编个变异只会制造「假捕获」，不如把代码删掉。 */
  {
    id: 'M115', scope: 'd123',
    file: 'engine/src/learn/selectors.js',
    old: "            if (dv === '1') return 'multi';",
    new: "            if (dv === '1') return 'single';",
    test: 'engine/d123-multi-option-structure.test.cjs',
    why: 'data=1 早退判成 single（正则兜底轮不到）→ 多选被当单选 → G3.1 应红',
  },
  {
    id: 'M116', scope: 'd123',
    file: 'engine/src/learn/selectors.js',
    old: "  quizOptionFallbackSel: 'ul.Zy_ulTop > li',",
    new: "  quizOptionFallbackSel: 'ul.Zy_ulTop > dd',",
    test: 'engine/d123-multi-option-structure.test.cjs',
    why: '兜底选择器指向不存在的标签 → 多选仍解析不出选项 → G1.3 应红',
  },

  /* ==========================================================================
   * D-126 · 章节主流程离线回放：这些变异只允许被 chapter-flow 抓到
   * 说明：上面 d109/d110/d119/d120 那批是"源码/契约"门禁；这一批验证
   *      「真 tick() 回放的顺序与记账」本身有没有牙 —— 若它们仍然变绿，
   *      说明回放退化成第二个假测试了。
   * ========================================================================*/
  {
    id: 'M117', scope: 'd126',
    file: 'engine/src/learn/section-decision.js',
    old: '  const complete = total > 0 && answered === total;',
    new: '  const complete = answered > 0;',
    test: 'engine/chapter-flow.test.cjs',
    why: '答了一部分就判「全答完」（D-125 那个虚报）→ d125-partial-save 应红',
  },
  {
    id: 'M118', scope: 'd126',
    file: 'engine/src/learn/section-decision.js',
    old: "    if (quizMounted) return { action: 'handle-quiz', rule: 'inline-quiz-ready' };",
    new: '    if (false) return { action: \'handle-quiz\', rule: \'inline-quiz-ready\' };',
    test: 'engine/chapter-flow.test.cjs',
    why: '卷子明明已挂载却不再去作答（回到 Issue #2 的"够不着"）→ d124-mounts-after-first-observation 应红',
  },
  {
    id: 'M119', scope: 'd126',
    file: 'engine/src/learn/section-decision.js',
    old: "    if (waitedMs < graceMs) return { action: 'wait-quiz', rule: 'quiz-mount-grace' };",
    new: '    if (false) return { action: \'wait-quiz\', rule: \'quiz-mount-grace\' };',
    test: 'engine/chapter-flow.test.cjs',
    why: '不给卷子挂载任何宽限，一进来就判不可达 → d124-mounts-after-first-observation 第一拍应红',
  },
  {
    id: 'M120', scope: 'd126',
    file: 'engine/src/learn/machine.js',
    old: "    if (lastOutcome && typeof lastOutcome === 'object' && !this._outcomeRecorded) {\n      this._countSectionOutcome(lastOutcome);\n      this._outcomeRecorded = lastOutcome;\n    }",
    new: "    if (lastOutcome && typeof lastOutcome === 'object') {\n      this._countSectionOutcome(lastOutcome);\n    }",
    test: 'engine/chapter-flow.test.cjs',
    why: '去掉「同一节只记一次账」的幂等守卫 → 导航重试会把同一节记两遍 → navigation-retry-records-section-once 应红',
  },
  {
    id: 'M121', scope: 'd126',
    file: 'engine/src/learn/machine.js',
    old: "  WAIT_QUIZ_MOUNT:                  { progress: false, waiting: true },",
    new: "  WAIT_QUIZ_MOUNT:                  { progress: false },",
    test: 'engine/chapter-flow.test.cjs',
    why: '把「等卷子挂载」降级成普通的无进展（会先撞无进展停机，宽限期失效）→ d124-quiz-mount-timeout-defers-to-human 应红',
  },
  {
    id: 'M122', scope: 'd127',
    file: 'engine/src/learn/machine.js',
    old: '    if (this._outcomeRecorded) return this.advanceSection(st, this._outcomeRecorded);',
    new: '',
    test: 'engine/chapter-flow.test.cjs',
    why: '测验保存后导航失败，下一拍再次进入已处理测验分支',
  },
  {
    id: 'M123', scope: 'd128',
    file: 'engine/src/learn/section-decision.js',
    old: '  const { scoped, stale } = scopeTasksToSection(tasks, chapterId);',
    new: '  const { scoped, stale } = scopeTasksToSection(tasks);',
    test: 'engine/chapter-flow.test.cjs',
    why: '使用上一节的测验标签解释本节待办数，跳过仍待处理的文档',
  },
  {
    id: 'M124', scope: 'd129',
    file: 'engine/src/learn/machine.js',
    old: '    if (st.quiz && st.quiz.present) {',
    new: '    if (false && st.quiz && st.quiz.present) {',
    test: 'engine/chapter-flow.test.cjs',
    why: '已挂载的章节测验不再被处理 → 掉到视频分支去点 duration=null 的空壳播放器 → d129 应红',
  },
  {
    id: 'M125', scope: 'd120',
    file: 'engine/src/learn/machine.js',
    old: 'if (this._quizAnswering() && this._quizReachable(st)) {',
    new: 'if (false) {',
    test: 'engine/chapter-flow.test.cjs',
    why: '并集不再看「测验还没作答」→ 视频标绿就判全绿切节（issue #2 根因 2）',
  },
  {
    id: 'M126', scope: 'd120',
    file: 'engine/src/learn/machine.js',
    old: 'if (this._videoGreenEarly(st)) {',
    new: 'if (false) {',
    test: 'engine/chapter-flow.test.cjs',
    why: '并集出口不再尊重 greenEarly → 88% 标绿就切节（issue #2 根因 1）',
  },
];
const list = MUTATIONS.filter((m) => scopeArg === 'all' || m.scope === scopeArg);

function runTest(rel) {
  /* ★ 同 run-all-tests：变异跑测试也必须隔离状态目录 */
const MUT_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-mut-'));
const r = spawnSync(node, [path.join(ROOT, rel)], {
  cwd: ROOT, encoding: 'utf8', stdio: 'pipe',
  env: Object.assign({}, process.env, { CX_STATE_DIR: path.join(MUT_STATE, 'm') }),
});
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

if (require.main === module) {
  console.log('变异测试：共 ' + list.length + ' 条（scope=' + scopeArg + '）');
  console.log('预期：每条都让测试**变红**；若仍绿 = 漏测\n');

  let caught = 0;
  const missed = [];

  for (const m of list) {
    const abs = path.join(ROOT, m.file);
    const orig = fs.readFileSync(abs, 'utf8');
    let applied = false;
    try {
      if (!orig.includes(m.old)) {
        console.log('  ⚠ ' + m.id + ' 跳过：锚点未匹配（' + m.file + '）');
        missed.push(m.id + ' (anchor-miss)');
        continue;
      }
      fs.writeFileSync(abs, orig.replace(m.old, m.new), 'utf8');
      applied = true;
      const t = runTest(m.test);
      const red = t.status !== 0;
      if (red) { caught += 1; console.log('  ✓ ' + m.id + ' 注入后测试变红（符合预期）— ' + m.why); }
      else { missed.push(m.id); console.log('  ✗ ' + m.id + ' 注入后测试**仍绿**（漏测！）— ' + m.why); }
    } finally {
      if (applied) fs.writeFileSync(abs, orig, 'utf8');   /* 必定还原 */
    }
  }

  console.log('\n抓到 ' + caught + ' / ' + list.length);
  if (missed.length) { console.log('漏测/未注入：' + missed.join(', ')); process.exit(1); }
  console.log('全部变异均被测试捕获 ✓');










}

/* ★ 供 scripts/lessons-check.cjs 做「锚点唯一性」自检；直接运行时不受影响 */
module.exports = { MUTATIONS };
