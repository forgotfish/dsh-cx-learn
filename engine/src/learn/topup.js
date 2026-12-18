#!/usr/bin/env node
/* ============================================================================
 * engine/src/learn/topup.js —— 补时长 / 补次数（两个独立模式）
 * ============================================================================
 *
 * 【为什么单独一个模块】
 *   这两个模式**不刷课**：不答题、不结算、不切「完成」。它们只做一件事 ——
 *   让平台自己的账（学习时长 / 学习次数）涨上去。
 *   所以不能复用 run()：run() 的完成判据是「视频绿 + 任务点绿」，达标就切节，
 *   跑完一轮就收尾；补时长恰恰要「视频早绿了也继续播」。
 *
 * 【平台怎么记账（2026-12-13 查证，三个独立实现互相印证）】
 *   · 学习次数：每进一次章节页，页面自己的 JS 调 studentstudyAjax →
 *     响应里带 `<script src="https://fystat-ans.chaoxing.com/log/setlog?encode=…&t=…">`
 *     → 执行它 = +1 次。**真实访问章节页就会触发，本模块不主动打这个接口。**
 *   · 学习时长：服务端按**墙钟**累计（播放器每 30s 发 saveTimePc 心跳）。
 *     ⇒ 倍速会直接砍时长：60 分钟视频用 2x 播，墙钟只走 30 分钟。
 *     所以补时长模式**强制 1x**（见 forceRate1）。
 *
 * 【红线】
 *   只做「真实播放 / 真实访问」——不调 setlog、不调 saveTimePc、不调
 *   multimedia/log/a。记账的永远是页面自己的 JS。仓库既有红线见
 *   docs/DECISIONS.md D-066（拒绝 HTTP 伪造进度）。
 *
 * 【目标值从哪来】
 *   用户配置（增量口径），**不读平台**。当前值平台侧没有公开读取接口，
 *   增量口径下也不需要读：我们自己数「播了多久 / 访问了几次」。
 *
 * 用法（由 chaoxing-autolearn.js 早分发，不进 run()）：
 *   --add-duration=<分钟>   --add-count=<次数>
 * ==========================================================================*/
'use strict';

const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { sleep } = require('../core/base.js');
const { logger } = require('../core/logging.js');
const { LearnMachine, createSectionState } = require('./machine.js');
const { knowledgeIdOf } = require('./judge.js');
const { openCourseByClick, openChapterAndWait, openSectionByClick } = require('../courses.js');

/** 文档类任务点（与 machine.js 的 DOC_KINDS 对齐）。 */
const DOC_KINDS = ['ppt', 'book', 'document'];

const TAG = 'TOPUP';

/** 抛这个 = 不该再试了（登录没了 / 要人工验证 / 目录读不到）。 */
class TopupFatal extends Error {
  constructor(code, msg, meta) {
    super(msg);
    this.name = 'TopupFatal';
    this.code = code;
    this.meta = meta || {};
  }
}

/** 只留「有小节号」的真实小节 —— 章头行（chapterHeader）没有可点的 chapterId。 */
function pickSections(items) {
  return (items || []).filter((x) => x && x.chapterId && !x.chapterHeader);
}

/**
 * 换节：照 advanceSection 的做法重置本节状态后点目录项。
 * **不记账** —— 本模块不产生 sectionsCompleted / sectionsSkipped。
 */
async function openSection(machine, toc, target) {
  machine._lastCurIdx = target.i;
  machine._currentTitle = target.title || '';
  machine._currentChapterIdValue = target.chapterId || '';
  machine._waitTarget = target;
  machine.sec = createSectionState();

  const clickArg = target.chapterId ? String(target.chapterId) : target.i;
  const r = await machine.clickFound(toc.frameId, 'tocItem', clickArg);
  if (!r || !r.ok) return { ok: false, reason: (r && r.reason) || 'toc-click-failed' };

  try { await machine.waitLoad(); } catch (e) {
    return { ok: false, reason: 'waitLoad: ' + String((e && e.message) || e).slice(0, 80) };
  }
  return { ok: true };
}

/** 取一个可播的视频候选（优先 st.video，其次 st.videos 里第一个）。 */
function pickVideo(st) {
  if (st && st.video && st.video.found) return st.video;
  const list = (st && Array.isArray(st.videos)) ? st.videos : [];
  return list.find((v) => v && v.found) || null;
}

/* ───────────────────────── 文档（课件）路径 ─────────────────────────
 * ★ 2026-12-14：制造自动化技术-研究生 实测**整门课没有视频**，8 节全是「课件」，
 *   补时长只认 <video> 就一节都跑不动。而主人确认「阅读 3.4 分钟」是手动点开课件攒的
 *   ⇒ 文档也得能计时。
 *
 * 为什么不能用 machine 现成的两个方法：
 *   · `_docPendingTargets` 只返回**未完成**的文档（`finished === true` 直接 continue）
 *   · `_docClickExpr` 显式跳过 `.ans-job-finished`
 *   这门课任务点 7/7 已完成 ⇒ 两者都返回空/点不动。
 *   补时长要的是**时长**不是完成任务点，所以这里自己写一份「不论完成与否都点」。 */

/** 本节**所有**文档任务点（含已完成的），按 knowledgeid 限定在本节。 */
function pickDocTargets(machine, st) {
  const inv = machine && machine._lastInventory;
  const tasks = (inv && Array.isArray(inv.tasks)) ? inv.tasks : [];
  let want = '';
  try {
    const cur = machine._currentTocItem(st);
    want = String((cur && cur.chapterId) || machine._currentChapterIdValue || '');
  } catch (_) { want = String(machine._currentChapterIdValue || ''); }

  const out = [];
  for (const t of tasks) {
    if (!t) continue;
    if (DOC_KINDS.indexOf(String(t.kind || '')) < 0) continue;
    const oid = String(t.objectid || '');
    if (!oid) continue;
    /* 上一节的任务点不许串进来 */
    const kid = knowledgeIdOf(t.frameUrl);
    if (want && kid && kid !== want) continue;
    if (out.some((x) => x.objectid === oid)) continue;
    out.push({ objectid: oid, kind: String(t.kind || ''), finished: !!t.finished });
  }
  return out;
}

/** 点开某个 objectid 的课件 —— **不跳过已完成**（与 machine._docClickExpr 的区别）。 */
function docClickExprAny(oid) {
  return `(() => {
    var oid = ${JSON.stringify(String(oid || ''))};
    var cts = document.querySelectorAll('.ans-attach-ct');
    var hit = null;
    for (var i = 0; i < cts.length; i++) {
      var el = cts[i];
      var f0 = el.querySelector('iframe');
      var d0 = f0 ? (f0.getAttribute('data') || '') : '';
      var inHtml = String(el.innerHTML || '');
      if (oid && d0.indexOf(oid) < 0 && inHtml.indexOf(oid) < 0) continue;
      hit = el; break;
    }
    if (!hit) return { ok: false, reason: 'no-doc-node' };
    var done = [];
    var a = hit.querySelector('a');
    if (a) { try { a.click(); done.push('click-a'); } catch (e1) {} }
    if (!a) { try { hit.click(); done.push('click-node'); } catch (e2) {} }
    return { ok: true, clicked: done, finished: hit.classList.contains('ans-job-finished') };
  })()`;
}

/**
 * ★ 2026-12-14：算出课件节点的**顶层视口 rect** 并滚进视口，供 `adapter.click` 发真实鼠标。
 *
 * 为什么必须真鼠标：上一轮我用页内 `a.click()`（合成 DOM click）跑了 2 分钟，
 * 主人验出来平台时长**没涨**。仓库红线也写明「所有点击一律真鼠标」——
 * JS click 可能压根不触发超星的课件打开逻辑（它多半挂在真实 pointer 事件上）。
 *
 * 坐标系同 selectors.js 的 docRectOf：沿 frameElement 链逐层累加；
 * 跨源拿不到 frameElement 时返回 jsFallback，调用方退回 JS click 并明确记一笔。
 */
function docRectExpr(oid) {
  return `(() => {
    var oid = ${JSON.stringify(String(oid || ''))};
    var cts = document.querySelectorAll('.ans-attach-ct');
    var hit = null;
    for (var i = 0; i < cts.length; i++) {
      var el = cts[i];
      var f0 = el.querySelector('iframe');
      var d0 = f0 ? (f0.getAttribute('data') || '') : '';
      var inHtml = String(el.innerHTML || '');
      if (oid && d0.indexOf(oid) < 0 && inHtml.indexOf(oid) < 0) continue;
      hit = el; break;
    }
    if (!hit) return { ok: false, reason: 'no-doc-node' };
    var a = hit.querySelector('a') || hit;
    try { a.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) {}
    try {
      var w0 = window, g0 = 0;
      while (w0 && w0 !== w0.top && g0++ < 6) {
        var fe0 = w0.frameElement;
        if (!fe0) break;
        try { fe0.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e2) {}
        w0 = w0.parent;
      }
    } catch (e3) {}
    var r = a.getBoundingClientRect();
    var x = r.x, y = r.y, w = window;
    try {
      while (w && w !== w.top) {
        var fe = w.frameElement;
        if (!fe) return { ok: false, reason: 'cross-origin-rect', jsFallback: true };
        var fr = fe.getBoundingClientRect();
        x += fr.x; y += fr.y;
        w = w.parent;
      }
    } catch (e4) { return { ok: false, reason: 'cross-origin-rect', jsFallback: true }; }
    return {
      ok: true,
      rect: { x: Math.round(x), y: Math.round(y), w: Math.round(r.width), h: Math.round(r.height) },
      finished: hit.classList.contains('ans-job-finished'),
      text: String(a.innerText || '').slice(0, 40),
    };
  })()`;
}

/**
 * 文档（课件）阅读时长 —— **平台自己的签名心跳接口**。
 *
 * ★ 2026-12-14 查证（RRRRUDDDD/chaoxing-gui api/course_tools.py）：
 *   阅读时长不是「打开着就算」，而是每 30 秒往
 *   `data-xxt.aichaoxing.com/analysis/ac_mark` 发一次**带 MD5 签名**的心跳：
 *     params = {f:'readPoint', u:uid, d:encodeURIComponent(json), t:时间戳}
 *     raw    = 按 key 升序拼 params 的值 + 固定盐
 *     enc    = md5(raw)
 *   节拍：开头 s=1，之后每 30s 发 s=2（带滚动位置 h），结束发 s=0。
 *
 * 之前我只「打开 + 滚动」，一个 ac_mark 都没发 ⇒ 平台自然不计时。
 * 主人选了 B：自己签发心跳。
 */
const READ_POINT_URL = 'https://data-xxt.aichaoxing.com/analysis/ac_mark';
const READ_POINT_SALT = 'NrRzLDpWB2JkeodIVAn4';
const READ_HEARTBEAT_MS = 30000;

/** 时间戳格式：yyyyMMddHHmmssSSS（对齐参考实现 _read_point_timestamp）。 */
function readPointTimestamp(d) {
  const p = (n, w) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1, 2)}${p(d.getDate(), 2)}`
    + `${p(d.getHours(), 2)}${p(d.getMinutes(), 2)}${p(d.getSeconds(), 2)}${p(d.getMilliseconds(), 3)}`;
}

/**
 * 构造并签名 ac_mark 查询串。
 * `d` 必须与 encodeURIComponent 完全一致（Python 侧是 quote(safe="-_.!~*'()")），
 * 且**签名用的就是编码后的 d**（参考实现里 params["d"] 先编码再参与 raw）。
 */
function signReadPoint(payload, uid, timestamp) {
  const params = {
    f: 'readPoint',
    u: String(uid),
    d: encodeURIComponent(JSON.stringify(payload)),
    t: String(timestamp),
  };
  const raw = Object.keys(params).sort().map((k) => params[k]).join('') + READ_POINT_SALT;
  const enc = crypto.createHash('md5').update(raw, 'utf8').digest('hex');
  const query = Object.keys(params).map((k) => `&${k}=${params[k]}`).join('') + `&enc=${enc}`;
  return { url: `${READ_POINT_URL}?${query}`, enc };
}

/** doc 模式的 payload —— 字段顺序必须与参考实现一致（签名对 d 的字符串敏感）。 */
function buildDocPayload(objectid, target, state, scrollH) {
  const p = {
    r: String(objectid),
    t: 'doc',
    l: 1,
    f: 4,
    p: 1,
    tp: 1,
    wc: target.wc,
    ic: target.ic,
    v: 2,
    s: state,
    h: scrollH,
  };
  if (target.fromToken) p.ext = JSON.stringify({ _from_: target.fromToken });
  return p;
}

/** 在阅读器 frame 里发心跳。no-cors + credentials:include ⇒ 带 cookie，Referer 自动是阅读器 URL。 */
function sendReadPointExpr(url) {
  return `fetch(${JSON.stringify(url)}, { mode: 'no-cors', credentials: 'include' })
    .then(() => true).catch((e) => 'ERR:' + String((e && e.message) || e).slice(0, 80))`;
}

/** 取 uid：优先 cookie UID，其次页面全局。 */
const UID_EXPR = `(() => {
  try {
    var m = /(?:^|;\\s*)UID=([^;]+)/.exec(document.cookie || '');
    if (m) return m[1];
  } catch (e) {}
  try { if (window.uid) return String(window.uid); } catch (e2) {}
  try { if (window.UID) return String(window.UID); } catch (e3) {}
  try { if (window.__cx && __cx.uid) return String(__cx.uid); } catch (e4) {}
  return '';
})()`;

/** 从课程页 URL 里取 enc（from_token 需要）。 */
function courseEncOf(st) {
  const fr = (st && Array.isArray(st.frames)) ? st.frames : [];
  for (const f of fr) {
    const u = String((f && f.url) || '');
    const m = /[?&]enc=([^&#]+)/i.exec(u);
    if (m) return decodeURIComponent(m[1]);
  }
  return '';
}

/** 阅读器 frame 的实际内容 —— 用来回答「PPT 到底渲染出来没有」，不靠猜。 */
const READER_PROBE = `(() => {
  var d = document;
  return {
    ready: d.readyState,
    title: String(d.title || '').slice(0, 60),
    canvas: d.querySelectorAll('canvas').length,
    img: d.querySelectorAll('img').length,
    iframe: d.querySelectorAll('iframe').length,
    textLen: d.body ? String(d.body.innerText || '').length : 0,
    scrollHeight: d.documentElement ? d.documentElement.scrollHeight : 0,
    url: String(location.href).slice(0, 140),
  };
})()`;

/** 阅读器 frame：pan-yz / screen/v2 / screen/file / modules(pdf|book)。
 *  刻意**不含** knowledge/cards —— 那是任务点容器，不是阅读器。 */
function findReaderFrames(st) {
  const fr = (st && Array.isArray(st.frames)) ? st.frames : [];
  return fr.filter((f) => {
    const u = String((f && f.url) || '');
    return /pan-yz|screen\/v2|screen\/file|modules\/(pdf|book)/i.test(u);
  });
}

/** 阅读器里小幅滚动；到底了就跳回顶部继续 —— 保证「有动作」这个假设也被覆盖。 */
const READER_NUDGE = `(() => {
  var el = document.documentElement;
  var b = el.scrollTop;
  var max = Math.max(0, el.scrollHeight - el.clientHeight);
  var to = (b >= max - 5) ? 0 : Math.min(max, b + Math.max(120, (el.clientHeight || 600) * 0.3));
  el.scrollTop = to;
  return { from: b, to: el.scrollTop, max: max };
})()`;

/**
 * 文档路径：点开本节所有课件并**保持打开**，按墙钟累计。
 *
 * @param {LearnMachine} machine
 * @param {object} adapter
 * @param {object} st0          本节 gatherState 结果
 * @param {{pollMs:number, sectionCapMs:number, needMs:number}} o
 * @returns {Promise<{accumulatedMs:number, opened:number, reason?:string}>}
 */
async function dwellOnDocs(machine, adapter, st0, o) {
  const docs = pickDocTargets(machine, st0);
  if (!docs.length) return { accumulatedMs: 0, opened: 0, reason: 'no-doc-task' };

  const cardsFrameId = (machine._cardsFrameInfo(st0) || {}).frameId || null;
  if (!cardsFrameId) return { accumulatedMs: 0, opened: 0, reason: 'no-cards-frame' };

  let opened = 0;
  for (const d of docs) {
    try {
      const found = await adapter.evalInFrame(cardsFrameId, docRectExpr(d.objectid));
      if (found && found.ok && found.rect && found.rect.w > 0 && found.rect.h > 0) {
        /* ★ 真实鼠标（cdp-input）。上一轮用页内 a.click() 跑了 2 分钟，主人验出来没涨。 */
        await adapter.click(cardsFrameId, found.rect);
        opened += 1;
        logger.info(TAG, '已用真实鼠标点开课件', {
          objectid: d.objectid.slice(0, 10), kind: d.kind, alreadyFinished: d.finished,
          rect: found.rect, text: found.text, mode: 'cdp-input',
        });
      } else if (found && found.jsFallback) {
        const r = await adapter.evalInFrame(cardsFrameId, docClickExprAny(d.objectid));
        if (r && r.ok) {
          opened += 1;
          logger.warn(TAG, '跨源算不出顶层坐标 → 降级页内 JS click（这可能正是上一轮不涨的原因）', {
            objectid: d.objectid.slice(0, 10),
          });
        } else {
          logger.warn(TAG, 'JS click 也失败', { objectid: d.objectid.slice(0, 10), reason: (r && r.reason) || '?' });
        }
      } else {
        logger.warn(TAG, '找不到课件节点', { objectid: d.objectid.slice(0, 10), reason: (found && found.reason) || '?' });
      }
    } catch (e) {
      logger.warn(TAG, '点开课件异常', { objectid: d.objectid.slice(0, 10), err: String((e && e.message) || e).slice(0, 80) });
    }
    await sleep(900);
  }
  if (!opened) return { accumulatedMs: 0, opened: 0, reason: 'open-failed' };

  await sleep(2500);   /* 等阅读器渲染 */

  /* ★ 渲染校验：上一轮只凭 frame URL 就认定「打开了」，结果主人验出来平台没涨。
     这里读阅读器 DOM 的**实际内容**，不靠猜。 */
  const st1 = await machine.gatherState();
  guard(st1);
  const readers1 = findReaderFrames(st1);
  if (!readers1.length) return { accumulatedMs: 0, opened, reason: 'no-reader-frame-after-click' };

  const probes = [];
  for (const f of readers1) {
    try {
      probes.push(Object.assign({ frameId: String(f.frameId).slice(0, 8) }, await adapter.evalInFrame(f.frameId, READER_PROBE)));
    } catch (e) {
      probes.push({ frameId: String(f.frameId).slice(0, 8), err: String((e && e.message) || e).slice(0, 60) });
    }
  }
  logger.info(TAG, '阅读器实际内容', { readers: readers1.length, probes });

  const rendered = probes.some((p) => p && !p.err
    && (((p.canvas || 0) + (p.img || 0) > 0) || (p.scrollHeight || 0) > 800 || (p.textLen || 0) > 50));
  if (!rendered) {
    logger.warn(TAG, '★ 阅读器 frame 在，但没渲染出内容 —— 不计时', { probes });
    return { accumulatedMs: 0, opened, reason: 'reader-not-rendered' };
  }

  /* 取证截图：直接回答「到底有没有点进去看」 */
  try {
    const shot = path.join(os.tmpdir(), 'cx-topup-doc-' + Date.now() + '.png');
    await adapter.screenshot(shot);
    logger.info(TAG, '已截图取证', { path: shot });
  } catch (e) {
    logger.warn(TAG, '截图失败', { err: String((e && e.message) || e).slice(0, 80) });
  }

  /* —— 签名心跳（平台计时的唯一来源）—— */
  let uid = '';
  for (const f of readers1) {
    try {
      uid = String(await adapter.evalInFrame(f.frameId, UID_EXPR) || '');
      if (uid) break;
    } catch (_) { /* 换下一个 frame 试 */ }
  }
  if (!uid) {
    try { uid = String(await adapter.evalInFrame(cardsFrameId, UID_EXPR) || ''); } catch (_) { /* 保持空 */ }
  }
  if (!uid) {
    logger.warn(TAG, '★ 拿不到 uid，无法签名心跳 —— 不计时', { readers: readers1.length });
    return { accumulatedMs: 0, opened, reason: 'no-uid' };
  }

  /* ★ 2026-12-16：上一轮 fromToken 是空的（cfg2 没有 courseId/clazzId）。
     参考实现的 ext._from_ = courseId_clazzId_uid_enc —— 这次从当前页 URL 里解析。 */
  const courseParams = (() => {
    const cands = [];
    try { if (st1 && st1.topUrl) cands.push(String(st1.topUrl)); } catch (_) { /* ignore */ }
    for (const f of ((st1 && st1.frames) || [])) cands.push(String((f && f.url) || ''));
    for (const u of cands) {
      const mC = /[?&]courseid=(\d+)/i.exec(u);
      const mZ = /[?&]clazzid=(\d+)/i.exec(u);
      const mE = /[?&]enc=([^&#]+)/i.exec(u);
      if (mC && mZ) {
        return { courseId: mC[1], clazzId: mZ[1], enc: mE ? decodeURIComponent(mE[1]) : '' };
      }
    }
    return { courseId: String((o.course && o.course.courseId) || ''), clazzId: String((o.course && o.course.clazzId) || ''), enc: courseEncOf(st1) };
  })();
  const courseId = courseParams.courseId;
  const clazzId = courseParams.clazzId;
  const enc = courseParams.enc || courseEncOf(st1);
  const fromToken = (courseId && clazzId && uid && enc) ? `${courseId}_${clazzId}_${uid}_${enc}` : '';
  logger.info(TAG, '课程参数解析', { courseId, clazzId, encLen: enc ? enc.length : 0, uid, fromToken: fromToken ? fromToken.slice(0, 40) + '…' : '(空)' });

  /* ★ 2026-12-16：上一轮（12-15 纯停留 60 分钟）只涨了 3.7 分钟，
     说明「停在页面上」本身不计时。再对照两个参考实现（chaoxing-gui / guanlitong）：
     心跳里的 h 是**阅读高度**，满分 = 页数×100，且按时间线性推进（读完约需 1 小时）。
     上一版我用的是 scrollStep*400 % height —— 循环走动，语义完全不同。
     这一版改成：h = 满分 × 已读秒数 / 3600，满后随机抖动，对齐参考实现。 */

  /* ic（页数）：参考实现取 attachment.property.pagenum；这里按阅读器实际高度估。 */
  const docObj = docs[0];
  const maxProbe = probes.filter((p) => p && !p.err).sort((a, b) => (b.scrollHeight || 0) - (a.scrollHeight || 0))[0] || {};
  const pageCount = Math.max(1, Math.round((maxProbe.scrollHeight || 1200) / 1200));
  const fullH = Math.max(100, pageCount * 100);

  const target = {
    wc: 22,
    ic: pageCount,
    height: Math.max(600, pageCount * 400),
    fromToken,
    referer: `https://pan-yz.chaoxing.com/screen/v2/file_${encodeURIComponent(docObj.objectid)}`,
  };
  logger.info(TAG, '心跳目标就绪', { uid, objectid: docObj.objectid.slice(0, 10), enc: enc ? enc.slice(0, 8) + '…' : '(空)', fromToken: fromToken ? '有' : '无', target, fullH });

  /* 发送端点：优先 pan-yz 阅读器 frame（Referer 自动正确），否则退回 cards frame */
  const senderFrame = (readers1.find((f) => /pan-yz/i.test(String(f.url || ''))) || readers1[0]).frameId;

  const hbStart = Date.now();
  const sendState = async (state, scrollH) => {
    const payload = buildDocPayload(docObj.objectid, target, state, scrollH);
    const { url } = signReadPoint(payload, uid, readPointTimestamp(new Date()));
    try {
      const r = await adapter.evalInFrame(senderFrame, sendReadPointExpr(url));
      if (r === true) return { ok: true, state, scrollH };
      return { ok: false, state, scrollH, err: String(r).slice(0, 90) };
    } catch (e) {
      return { ok: false, state, scrollH, err: String((e && e.message) || e).slice(0, 90) };
    }
  };

  const r0 = await sendState(1, 0);
  logger.info(TAG, r0.ok ? '心跳 s=1 已发（开始）' : '★ 心跳 s=1 失败', r0);
  if (!r0.ok) return { accumulatedMs: 0, opened, reason: 'heartbeat-failed: ' + r0.err };

  let acc = 0;
  let tick = 0;
  let sent = 1;
  let failed = 0;
  const sectionStart = Date.now();
  let lastLoggedMin = -1;

  while (acc < o.needMs) {
    const step = Math.min(READ_HEARTBEAT_MS, o.needMs - acc);
    await sleep(step);
    acc += step;
    tick += 1;
    if (Date.now() - sectionStart > o.sectionCapMs) break;

    /* ★ 阅读高度 h：满分 = 页数×100，按已读秒数线性推进（读完约 1 小时）；
       满后随机抖动，对齐 guanlitong 的 CxDocEngine 实现。 */
    const elapsedSec = Math.round((Date.now() - hbStart) / 1000);
    let h = Math.round(fullH * Math.min(1, elapsedSec / 3600));
    if (elapsedSec > 3600) {
      h = Math.max(0, Math.min(fullH, h + Math.round((Math.random() - 0.5) * 50)));
    }

    const r = await sendState(2, h);
    if (r.ok) sent += 1; else failed += 1;
    if (failed === 1) logger.warn(TAG, '★ 心跳 s=2 失败（首例）', r);

    /* 顺带真的翻一下课件，让页面行为也像在读 */
    try {
      const st = await machine.gatherState();
      for (const f of findReaderFrames(st)) {
        try { await adapter.evalInFrame(f.frameId, READER_NUDGE); } catch (_) { /* 滚不动不影响 */ }
      }
    } catch (_) { /* 状态读取失败不影响心跳 */ }

    const min = Math.floor(acc / 60000);
    if (min !== lastLoggedMin && min > 0) {
      lastLoggedMin = min;
      logger.info(TAG, '文档阅读进度', { minutes: min, heartbeatsSent: sent, heartbeatsFailed: failed, h, fullH });
    }
  }

  const rEnd = await sendState(0, Math.round(fullH));
  logger.info(TAG, '心跳 s=0（结束）', Object.assign({ heartbeatsSent: sent, heartbeatsFailed: failed }, rEnd));
  return { accumulatedMs: acc, opened, heartbeatsSent: sent, heartbeatsFailed: failed };
}

/**
 * 启动预检：任何一条不过就抛 TopupFatal，不进入循环。
 *
 * ★ 2026-12-14：配置里的 courseUrl 常是**课程入口页**
 *   （`mooc-ans/visit/stucoursemiddle?...&ismooc2=1`）——这种页面上没有目录也没有视频，
 *   直接 gatherState 必然 TOC_MISSING。run.js 有「自动点进去」链路，这里照抄同一套
 *   （回课程列表 → 点课程卡片 → 点章节 tab → 点小节），落地到真正的 studentstudy 页。
 *   全部是导航类点击，不碰任何学习元素。
 *
 * @param {LearnMachine} machine
 * @param {object} adapter
 * @param {object} cfg
 */
async function preflight(machine, adapter, cfg) {
  let st = await machine.gatherState();
  if (!st.frames || !st.frames.length) {
    throw new TopupFatal('PAGE_UNREACHABLE', '课程页面不可达（frame 树为空）。检查 URL 与登录态。');
  }
  if (st.loginInvalid) {
    throw new TopupFatal('LOGIN_REQUIRED',
      '登录态无效（' + (st.loginEvidence || []).join('; ') + '）。请人工在浏览器 profile 重新登录后重跑。');
  }
  if (st.human && st.human.length) {
    throw new TopupFatal('HUMAN_VERIFICATION',
      '需要人工介入 —— 检测到人工验证特征: ' + st.human.map((h) => h.evidence).join(', '));
  }

  const cfgUrl = String((cfg && cfg.course && cfg.course.url) || '');
  let needDrillDown = /stucoursemiddle|ismooc2=1/i.test(cfgUrl);
  if (!needDrillDown && !(st.toc && st.toc.found) && !(st.video && st.video.found)) {
    const curUrlNow = await adapter.getCurrentUrl().catch(() => '');
    if (/pageHeader=-1/i.test(curUrlNow) || /mooc2-ans.*mycourse\/stu/i.test(curUrlNow)) {
      needDrillDown = true;
    }
  }

  if (needDrillDown) {
    logger.info(TAG, '检测到课程入口页，自动点进去（入口页没有目录）', { url: cfgUrl.slice(0, 140) });
    let wantCourseId = '';
    const m0 = cfgUrl.match(/courseid=(\d+)/i);
    if (m0) wantCourseId = m0[1];

    const LANDING = 'https://mooc1.chaoxing.com/visit/interaction';
    try { await adapter.navigate(LANDING); } catch (_) { /* 已在列表页也无妨 */ }
    await sleep(7000);

    const opened = await openCourseByClick(adapter, '', { maxWaitMs: 30000, cfg, courseId: wantCourseId });
    if (!opened || !opened.ok) {
      throw new TopupFatal('ENTRY_CLICK_FAILED',
        '自动进入课程失败（' + ((opened && opened.reason) || '未知') + '）。'
        + '请在浏览器里手动点进目标课程的小节，把带 chapterId & enc 的完整 URL 填进「课程地址」。');
    }
    logger.info(TAG, '自动点进去：已进入课程页', { url: String(opened.url || '').slice(0, 140) });
    await sleep(5000);

    const prefix = String((cfg && cfg.course && cfg.course.sectionPrefix) || '');
    const chOk = await openChapterAndWait(adapter, cfg, { maxRound: 2 });
    if (!chOk || !chOk.ok) {
      /* 有的课程点进去直接落在 studentstudy 学习页，章节树内联在主页里（没有可点的 tab）。
         判据不靠名字，靠「章节树到底读不读得到」。 */
      const stTry = await machine.gatherState().catch(() => null);
      const tocOk = !!(stTry && stTry.toc && stTry.toc.found && (stTry.toc.items || []).length);
      if (!tocOk) {
        throw new TopupFatal('ENTRY_CHAPTER_FAILED',
          '进入课程后点「章节」失败，且当前页读不到章节树。'
          + '请在浏览器里手动点进目标小节，把带 chapterId & enc 的完整 URL 填进「课程地址」。');
      }
      logger.info(TAG, '点「章节」失败但章节树已内联在当前页，直接使用', {
        reason: (chOk && chOk.reason) || 'unknown', items: (stTry.toc.items || []).length,
      });
    } else {
      logger.info(TAG, '自动点进去：章节树已就绪');
    }

    const landedNow = await adapter.getCurrentUrl().catch(() => '');
    if (!/[?&]chapterId=\d+/i.test(landedNow)) {
      const sec = await openSectionByClick(adapter, prefix);
      if (!sec || !sec.ok) {
        throw new TopupFatal('ENTRY_SECTION_FAILED',
          '章节树已就绪但点小节失败（' + ((sec && sec.reason) || '未知') + '）。');
      }
      logger.info(TAG, '自动点进去：已打开小节', { section: String(sec.text || '').slice(0, 60) });
      await sleep(8000);
    } else {
      logger.info(TAG, '已在学习页（URL 带 chapterId），跳过点小节', { url: String(landedNow).slice(0, 140) });
    }

    /* 页面已变，重建 machine 再取状态 */
    machine = new LearnMachine(adapter, cfg);
    st = await machine.gatherState();
    if (!st.frames || !st.frames.length) {
      throw new TopupFatal('PAGE_UNREACHABLE', '自动点进去后页面仍不可达。');
    }
    if (st.loginInvalid) {
      throw new TopupFatal('LOGIN_REQUIRED', '自动点进去后登录态失效，请重新扫码登录。');
    }
    if (st.human && st.human.length) {
      throw new TopupFatal('HUMAN_VERIFICATION',
        '自动点进去后检测到人工验证特征: ' + st.human.map((h) => h.evidence).join(', '));
    }
  }

  if (!st.toc || !st.toc.found || !(st.toc.items || []).length) {
    throw new TopupFatal('TOC_MISSING',
      '读不到章节目录。请确认浏览器停在课程学习页（URL 带 chapterId），或用 --course-url 指定。');
  }
  const sections = pickSections(st.toc.items);
  if (!sections.length) {
    throw new TopupFatal('NO_SECTION', '目录里没有可点的小节（全部是章头或缺 chapterId）。');
  }
  return { st, sections, machine };
}

/** 运行期守门：登录掉了 / 要人工验证 → 立刻停，别继续打卡。 */
function guard(st) {
  if (st && st.loginInvalid) throw new TopupFatal('LOGIN_REQUIRED', '运行中登录态失效');
  if (st && st.human && st.human.length) {
    throw new TopupFatal('HUMAN_VERIFICATION',
      '运行中检测到人工验证特征: ' + st.human.map((h) => h.evidence).join(', '));
  }
}

/**
 * 补时长：真实重播（强制 1x），播够墙钟分钟数就停。
 *
 * @param {object} adapter
 * @param {object} cfg
 * @param {{targetMinutes:number, pollMs?:number, maxRuntimeMs?:number, sectionCapMs?:number}} opts
 */
async function addDuration(adapter, cfg, opts) {
  const targetMinutes = Number(opts && opts.targetMinutes);
  if (!Number.isFinite(targetMinutes) || targetMinutes <= 0) {
    throw new TopupFatal('BAD_TARGET', '补时长目标必须是正数分钟：' + JSON.stringify(opts && opts.targetMinutes));
  }
  const pollMs = Number(opts.pollMs) > 0 ? Number(opts.pollMs) : 5000;
  const maxRuntimeMs = Number(opts.maxRuntimeMs) > 0 ? Number(opts.maxRuntimeMs) : 12 * 3600 * 1000;
  /* 单节最多播这么久就换节 —— 防止「视频卡住但没 ended」把整轮吊死。 */
  const sectionCapMs = Number(opts.sectionCapMs) > 0 ? Number(opts.sectionCapMs) : 30 * 60 * 1000;

  /* ★ 强制 1x：服务端按墙钟累计时长，倍速会直接砍掉一半。
     不信用户配置 —— 补时长模式下倍速就是自欺。 */
  const cfg2 = Object.assign({}, cfg, {
    video: Object.assign({}, (cfg && cfg.video) || {}, { playbackRate: 1 }),
  });

  let machine = new LearnMachine(adapter, cfg2);
  const startedAt = Date.now();
  /* ★ preflight 可能自动点进去并**重建 machine**（页面变了），必须接住它返回的那台 */
  const { st: st0, sections, machine: machineAfterEntry } = await preflight(machine, adapter, cfg2);
  machine = machineAfterEntry || machine;
  const toc = st0.toc;

  const targetMs = targetMinutes * 60 * 1000;
  let accumulatedMs = 0;
  let idx = 0;
  let consecutiveFails = 0;
  let playedSections = 0;

  logger.info(TAG, '补时长开始', {
    targetMinutes, sections: sections.length,
    rate: cfg2.video.playbackRate, pollMs, maxRuntimeMs, sectionCapMs,
    note: '增量口径：我们自己累计墙钟时长；平台侧当前值读不到，播完即为「已补够」',
  });

  while (accumulatedMs < targetMs) {
    if (Date.now() - startedAt > maxRuntimeMs) {
      logger.warn(TAG, '达到总运行时长上限，停机', { accumulatedMs, targetMs });
      break;
    }
    if (consecutiveFails >= 10) {
      throw new TopupFatal('TOO_MANY_FAILURES', '连续 10 次换节失败，放弃');
    }

    const target = sections[idx % sections.length];
    idx += 1;

    const opened = await openSection(machine, toc, target);
    if (!opened.ok) {
      consecutiveFails += 1;
      logger.warn(TAG, '换节失败，换下一节', { title: target.title, reason: opened.reason, fails: consecutiveFails });
      continue;
    }
    consecutiveFails = 0;

    let st = await machine.gatherState();
    guard(st);
    let v = pickVideo(st);
    if (!v) {
      /* ★ 2026-12-14：没有视频 → 走文档路径（整门课都是课件的那种）。
         课件路径不结算、不切节，只「开着让平台自己计时」。 */
      const needMs = targetMs - accumulatedMs;
      const r = await dwellOnDocs(machine, adapter, st, {
        pollMs, sectionCapMs, needMs,
        course: { courseId: cfg2.courseId, clazzId: cfg2.clazzId },
      });
      if (r.accumulatedMs > 0) {
        accumulatedMs += r.accumulatedMs;
        playedSections += 1;
        logger.info(TAG, '文档补时长', {
          title: target.title, opened: r.opened,
          heartbeatsSent: r.heartbeatsSent, heartbeatsFailed: r.heartbeatsFailed,
          addedMinutes: +(r.accumulatedMs / 60000).toFixed(2),
          totalMinutes: +(accumulatedMs / 60000).toFixed(2),
        });
      } else {
        logger.info(TAG, '本节既无视频也无课件，跳过', { title: target.title, reason: r.reason });
      }
      continue;
    }
    const pr = await machine.playSectionVideo(st, v);
    if (!pr || !pr.ok) {
      logger.warn(TAG, '起播失败，换下一节', { title: target.title, reason: pr && pr.reason });
      continue;
    }
    playedSections += 1;

    /* —— 本节内轮询：视频在播就累计墙钟 —— */
    const sectionStart = Date.now();
    let lastTick = Date.now();
    let stalledTicks = 0;
    while (accumulatedMs < targetMs) {
      await sleep(pollMs);
      const now = Date.now();
      const dt = now - lastTick;
      lastTick = now;

      st = await machine.gatherState();
      guard(st);
      v = pickVideo(st);

      if (!v) break;                                   /* 视频没了 → 换节 */
      if (v.ended) break;                               /* 播完 → 换节 */
      if (Date.now() - sectionStart > sectionCapMs) break;  /* 单节超时 → 换节 */

      if (v.paused === false) {
        accumulatedMs += dt;
        stalledTicks = 0;
        if (Math.floor(accumulatedMs / 60000) !== Math.floor((accumulatedMs - dt) / 60000)) {
          logger.info(TAG, '补时长进度', {
            minutes: Math.floor(accumulatedMs / 60000), targetMinutes,
            section: target.title, progress: v.progress,
          });
        }
        continue;
      }

      /* 暂停了：先试重新起播，连续几次不行就换节 */
      stalledTicks += 1;
      if (stalledTicks <= 3) {
        const again = await machine.playSectionVideo(st, v);
        logger.warn(TAG, '视频暂停，尝试重新起播', {
          title: target.title, reason: again && again.reason, stalledTicks,
        });
      } else {
        logger.warn(TAG, '连续起播失败，换下一节', { title: target.title, stalledTicks });
        break;
      }
    }
  }

  const summary = {
    kind: 'duration',
    targetMinutes,
    accumulatedMinutes: +(accumulatedMs / 60000).toFixed(2),
    reached: accumulatedMs >= targetMs,
    playedSections,
    elapsedMs: Date.now() - startedAt,
  };
  logger.info(TAG, '补时长结束', summary);
  return summary;
}

/**
 * 补次数：真实访问章节页，页面自己的 JS 触发 setlog 计次。访问够次数就停。
 *
 * @param {object} adapter
 * @param {object} cfg
 * @param {{targetCount:number, dwellMs?:number, maxRuntimeMs?:number}} opts
 */
async function addCount(adapter, cfg, opts) {
  const targetCount = Number(opts && opts.targetCount);
  if (!Number.isFinite(targetCount) || targetCount <= 0) {
    throw new TopupFatal('BAD_TARGET', '补次数目标必须是正整数：' + JSON.stringify(opts && opts.targetCount));
  }
  /* 停留时长：参考实现是 30s（模拟前端 setInterval(fn, 30000) 的心跳间隔）。
     真实浏览器里页面加载本身就触发 setlog，停留只是让页面把该发的发完。 */
  const dwellMs = Number(opts.dwellMs) > 0 ? Number(opts.dwellMs) : 30000;
  const maxRuntimeMs = Number(opts.maxRuntimeMs) > 0 ? Number(opts.maxRuntimeMs) : 12 * 3600 * 1000;

  let machine = new LearnMachine(adapter, cfg);
  const startedAt = Date.now();
  /* ★ 同 addDuration：preflight 可能重建 machine，必须接住 */
  const { st: st0, sections, machine: machineAfterEntry } = await preflight(machine, adapter, cfg);
  machine = machineAfterEntry || machine;
  const toc = st0.toc;

  let count = 0;
  let idx = 0;
  let consecutiveFails = 0;

  logger.info(TAG, '补次数开始', {
    targetCount, sections: sections.length, dwellMs, maxRuntimeMs,
    note: '增量口径：每次真实打开一节 = +1（页面自己触发 setlog，本模块不主动打该接口）',
  });

  while (count < targetCount) {
    if (Date.now() - startedAt > maxRuntimeMs) {
      logger.warn(TAG, '达到总运行时长上限，停机', { count, targetCount });
      break;
    }
    if (consecutiveFails >= 10) {
      throw new TopupFatal('TOO_MANY_FAILURES', '连续 10 次换节失败，放弃');
    }

    const target = sections[idx % sections.length];
    idx += 1;

    const opened = await openSection(machine, toc, target);
    if (!opened.ok) {
      consecutiveFails += 1;
      logger.warn(TAG, '换节失败，换下一节', { title: target.title, reason: opened.reason, fails: consecutiveFails });
      continue;
    }
    consecutiveFails = 0;

    const st = await machine.gatherState();
    guard(st);

    await sleep(dwellMs);
    count += 1;
    logger.info(TAG, '补次数进度', { count, targetCount, section: target.title });
  }

  const summary = {
    kind: 'count',
    targetCount,
    counted: count,
    reached: count >= targetCount,
    elapsedMs: Date.now() - startedAt,
  };
  logger.info(TAG, '补次数结束', summary);
  return summary;
}

/**
 * 纯停留（对照实验用）：进课 → 落到某一节 → **什么都不做**，只把页面挂着。
 *
 * ★ 2026-12-15 为什么要这个模式：
 *   前一天四轮混在一起，平台「阅读」从 3.4 涨到 19.5（+16.1 分钟），恰好等于
 *   四轮运行的总墙钟时间（15.8）——连「没打开课件、只是挨个跳过」的那一轮都算了。
 *   所以**账很可能是「在课程页停留的墙钟」**，而不是「有效阅读」。
 *   但四轮混在一个桶里，没法归因。主人要求跑一次干净对照：纯停留 1 小时，
 *   不点课件、不滚动、不发 ac_mark 心跳，只挂着，明天看增量。
 *
 * 本函数**刻意不做**任何写操作：不点课件、不滚动、不打任何心跳接口。
 * 只轮询 gatherState（只读）看登录态 / 人工验证，其余时间什么都不干。
 *
 * 用法：--dwell-minutes=<分钟>
 */
async function dwellPure(adapter, cfg, opts) {
  const targetMinutes = Number(opts && opts.targetMinutes);
  if (!Number.isFinite(targetMinutes) || targetMinutes <= 0) {
    throw new TopupFatal('BAD_TARGET', '纯停留目标必须是正数分钟：' + JSON.stringify(opts && opts.targetMinutes));
  }
  const pollMs = Number(opts.pollMs) > 0 ? Number(opts.pollMs) : 15000;
  const maxRuntimeMs = Number(opts.maxRuntimeMs) > 0
    ? Number(opts.maxRuntimeMs) : Math.max(targetMinutes * 60 * 1000 + 10 * 60 * 1000, 60 * 60 * 1000);

  let machine = new LearnMachine(adapter, cfg);
  const startedAt = Date.now();
  const { st: st0, sections, machine: machineAfterEntry } = await preflight(machine, adapter, cfg);
  machine = machineAfterEntry || machine;

  const targetMs = targetMinutes * 60 * 1000;

  logger.info(TAG, '纯停留开始（对照实验：什么都不做，只挂着）', {
    targetMinutes,
    sections: sections.length,
    current: String(machine._currentTitle || '').slice(0, 60),
    note: '不点课件 / 不滚动 / 不发 ac_mark 心跳 —— 只保持当前页面打开',
  });

  let elapsed = 0;
  let lastLoggedMin = -1;
  let dialogsSeen = 0;
  while (Date.now() - startedAt < targetMs) {
    await sleep(pollMs);
    elapsed = Date.now() - startedAt;
    if (elapsed > maxRuntimeMs) {
      logger.warn(TAG, '达到总运行时长上限，停机', { elapsed, targetMs });
      break;
    }
    const st = await machine.gatherState();
    guard(st);

    if (Array.isArray(st.dialogs) && st.dialogs.length) {
      dialogsSeen += 1;
      logger.info(TAG, '页面有弹窗（纯停留不处理，只记录）', {
        kinds: st.dialogs.map((d) => String((d && d.kind) || '?')).slice(0, 5),
      });
    }

    const min = Math.floor(elapsed / 60000);
    if (min !== lastLoggedMin) {
      lastLoggedMin = min;
      logger.info(TAG, '纯停留进度', {
        minutes: min, targetMinutes,
        url: String((st && st.topUrl) || '').slice(0, 90),
        dialogsSeen,
      });
    }
  }

  const summary = {
    kind: 'dwell',
    targetMinutes,
    elapsedMinutes: +(elapsed / 60000).toFixed(2),
    reached: elapsed >= targetMs,
    dialogsSeen,
    elapsedMs: Date.now() - startedAt,
  };
  logger.info(TAG, '纯停留结束', summary);
  return summary;
}

module.exports = { addDuration, addCount, dwellPure, pickSections, pickVideo, TopupFatal };
