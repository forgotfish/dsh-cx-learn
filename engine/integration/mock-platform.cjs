/* ============================================================================
 * engine/integration/mock-platform.cjs — 超星页面的**可执行形状**（离线夹具）
 * ============================================================================
 *
 * 【为什么要有它】
 *   这个项目的判据一直只在「我对平台的理解」上成立。`engine/fixtures/platform-contract/`
 *   解决了「判据 ↔ 平台事实」的对照，但那份样本是**快照 JSON**，跑不进浏览器。
 *   于是「探针到底能不能装进真 DOM」「阅读器滚 <html> 到底动不动」这类**行为**，
 *   至今只能靠真机 + 主人的课程去赌。
 *
 *   这个文件起一个本地 HTTP 服务，把关键结构按真机形状搭出来：
 *
 *     GET /studentstudy             顶层（目录 + 知识卡片 iframe）
 *       └ /mooc-ans/knowledge/cards?knowledgeid=<CID>
 *            · .ans-attach-ct × N   任务点（iframe[data] 里带 objectid JSON）
 *            · 已完成的任务点带 class="ans-job-finished"
 *            · 每个未完成的 pdf 任务点挂一个阅读器 iframe
 *       └ /ananas/modules/pdf/index.html?...          PDF 外壳（与真机一致）
 *       └ /screen/v2/file_<objectid>                  阅读器本体（滚动容器是 <html>）
 *       └ /ananas/modules/video/index.html            视频外壳（含 <video>）
 *
 * 【假平台也遵守真平台的记账规则】
 *   阅读器滚到底 → 自己 postMessage 给父页 → **父页（cards）**给对应 .ans-attach-ct
 *   加上 ans-job-finished。这正是 D-089 实测的行为：绿标由平台写，不是前端自己标。
 *   所以「滚了但没到底」不会变绿 —— 这条差别就是测试的意义。
 * ==========================================================================*/
'use strict';

const http = require('node:http');

const OID1 = '6b3d29972113f66fe9726f3fc2a89821';
const OID2 = '81c382da98fd5272c0ccb0793a3e894f';
const OIDV = '310853208b1abd4a2653fdbabd8edbaf';

/**
 * @param {{knowledgeId?:string, pdfs?:number, videoFinished?:boolean, readerHeightPx?:number}} opts
 * @returns {Promise<{url:string, port:number, close:()=>Promise<void>, hits:string[], state:object}>}
 */
async function startMockPlatform(opts) {
  const o = opts || {};
  const CID = String(o.knowledgeId || '1204559784');
  const PDFS = Array.isArray(o.objectIds) && o.objectIds.length
    ? o.objectIds.slice()
    : [OID1, OID2];
  const VIDEO_FINISHED = o.videoFinished !== false;
  const READER_H = Number(o.readerHeightPx) > 0 ? Number(o.readerHeightPx) : 4200;

  const state = {
    finished: Object.create(null),   /* oid → true（假平台的「服务端记账」） */
    scrollReports: [],               /* 阅读器上报的滚动位置 */
    taskPointClicks: [],             /* 父页收到的「点了哪个任务点」 */
  };
  PDFS.forEach((id) => { state.finished[id] = false; });

  const taskPointHtml = (oid, i) => {
    const done = state.finished[oid] === true;
    return `
    <li class="ans-attach-ct${done ? ' ans-job-finished' : ''}" data-oid="${oid}" data-idx="${i}">
      <div class="ans-job-icon" aria-label="任务点"></div>
      <div class="ans-attach-ct-title"><a href="javascript:;" data-open="${oid}">07-${i + 1} ${oid.slice(0, 8)}.pdf</a></div>
      <div class="maskDiv" style="display:none">任务点未完成</div>
      <iframe module="pdf" src="/ananas/modules/pdf/index.html?objectid=${oid}"
              data='{"objectid":"${oid}","jobid":"job-${oid}"}' style="width:100%;height:300px"></iframe>
    </li>`;
  };

  const pageCards = () => `<!doctype html>
<html><head><meta charset="utf-8"><title>知识卡片</title>
<style>body{font:14px/1.6 sans-serif;margin:12px} li{margin:10px 0} iframe{border:1px solid #ddd}</style>
</head><body>
<h3>2.3 开创新时代中国特色社会主义新局面</h3>
<ul class="ans-attach-list">
  ${PDFS.map(taskPointHtml).join('\n')}
  <li class="ans-attach-ct${VIDEO_FINISHED ? ' ans-job-finished' : ''}" data-oid="${OIDV}">
    <div class="ans-job-icon" aria-label="任务点"></div>
    <div class="ans-attach-ct-title"><a href="javascript:;">2.3 视频</a></div>
    <iframe module="video" src="/ananas/modules/video/index.html?objectid=${OIDV}"
            data='{"objectid":"${OIDV}"}' style="width:100%;height:220px"></iframe>
  </li>
</ul>
<script>
/* 假平台的记账：阅读器滚到底 → 父页把对应任务点标绿（真机行为：绿标由平台写） */
window.addEventListener('message', function (ev) {
  var d = ev.data || {};
  if (d.type !== 'cx-reader-scrolled') return;
  var oid = String(d.objectid || '');
  var pct = Number(d.pct || 0);
  window.__MOCK_SCROLLS = window.__MOCK_SCROLLS || [];
  window.__MOCK_SCROLLS.push({ oid: oid, pct: pct, at: Date.now() });
  /* ★ 只有真的到底（>=98%）才记账 —— 这是假平台与真平台最重要的一条一致行为 */
  if (pct < 98) return;
  var li = document.querySelector('.ans-attach-ct[data-oid="' + oid + '"]');
  if (li && !li.classList.contains('ans-job-finished')) {
    li.classList.add('ans-job-finished');
    window.__MOCK_FINISHED = window.__MOCK_FINISHED || [];
    window.__MOCK_FINISHED.push(oid);
  }
});
/* 点开某个任务点：真机是切到该卡片；这里记一笔供测试断言「点的是哪个 oid」 */
document.addEventListener('click', function (ev) {
  var a = ev.target && ev.target.closest ? ev.target.closest('[data-open]') : null;
  var title = ev.target && ev.target.closest ? ev.target.closest('a') : null;
  var oid = (a && a.getAttribute('data-open')) || (title && title.closest('.ans-attach-ct') ? title.closest('.ans-attach-ct').getAttribute('data-oid') : '');
  if (oid) { window.__MOCK_CLICKS = window.__MOCK_CLICKS || []; window.__MOCK_CLICKS.push(oid); }
});
</script>
</body></html>`;

  const pagePdfShell = () => `<!doctype html>
<html><head><meta charset="utf-8"><title>pdf shell</title></head>
<body style="margin:0">
<!-- 真机结构：modules/pdf 只是外壳，真正的内容在 screen/v2 的 iframe 里 -->
<iframe id="inner" src="/screen/v2/file_PLACEHOLDER" style="border:0;width:100%;height:100vh"></iframe>
<script>
var q = new URLSearchParams(location.search);
var oid = q.get('objectid') || '';
document.getElementById('inner').src = '/screen/v2/file_' + oid;
/* ★ 外壳必须把阅读器的上报**转给父页**。
   真机上阅读器是三层 iframe（cards → modules/pdf → screen/v2），
   阅读器只会 postMessage 给它自己的 parent（= 这个外壳）。
   第一版夹具漏了这一跳，于是「滚到底」的消息永远到不了 cards 页 ——
   测试里表现为 scroll:4 却一个任务点都没变绿。这一跳是真机结构的一部分，不能省。 */
window.addEventListener('message', function (ev) {
  var d = ev.data || {};
  if (d.type !== 'cx-reader-scrolled') return;
  try { parent.postMessage(d, '*'); } catch (e) {}
});
</script>
</body></html>`;

  /* 阅读器：滚动容器必须是 <html>（D-089 真机实测），内容足够高才有得滚 */
  const pageReader = (oid) => `<!doctype html>
<html><head><meta charset="utf-8"><title>reader ${oid.slice(0, 8)}</title>
<style>
  html,body{margin:0;padding:0;height:auto}
  #paper{padding:16px;font:15px/1.9 serif}
  .pg{height:${Math.round(READER_H / 8)}px;border-bottom:1px dashed #eee}
</style></head>
<body>
<div id="paper">
  ${Array.from({ length: 8 }).map((_, i) => `<div class="pg">第 ${i + 1} 页 / ${oid.slice(0, 8)}</div>`).join('\n  ')}
</div>
<script>
var OID = ${JSON.stringify(oid)};
var reported = 0;
function pct() {
  var el = document.documentElement;
  var max = (el.scrollHeight - el.clientHeight) || 1;
  return Math.round(Math.min(100, Math.max(0, (el.scrollTop / max) * 100)));
}
function report() {
  var p = pct();
  if (p <= reported) return;              /* 只上报前进，与真机「进度只增」一致 */
  reported = p;
  try { parent.postMessage({ type: 'cx-reader-scrolled', objectid: OID, pct: p }, '*'); } catch (e) {}
}
window.addEventListener('scroll', report, { passive: true });
document.addEventListener('scroll', report, { passive: true });
window.addEventListener('resize', report);
/* 首帧也报一次，便于区分「根本没滚动」与「滚了但没到底」 */
setTimeout(report, 60);
</script>
</body></html>`;

  const pageVideo = (oid) => `<!doctype html>
<html><head><meta charset="utf-8"><title>video shell</title></head>
<body style="margin:0;background:#000">
<video id="v" style="width:100%;height:100%" preload="metadata"
       src="/media/${oid}.mp4"></video>
<script>
var q = new URLSearchParams(location.search);
document.getElementById('v').setAttribute('data-oid', q.get('objectid') || '');
</script>
</body></html>`;

  const pageStudy = () => `<!doctype html>
<html><head><meta charset="utf-8"><title>课程学习页</title>
<style>html,body{margin:0;height:100%} iframe{border:0;width:100%;height:100vh}</style>
</head><body>
<iframe id="cards" src="/mooc-ans/knowledge/cards?knowledgeid=${CID}"></iframe>
</body></html>`;

  const hits = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    hits.push(u.pathname + (u.search || ''));
    const send = (code, type, body) => {
      res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
      res.end(body);
    };
    if (u.pathname === '/studentstudy') return send(200, 'text/html; charset=utf-8', pageStudy());
    if (u.pathname === '/mooc-ans/knowledge/cards') return send(200, 'text/html; charset=utf-8', pageCards());
    if (u.pathname === '/ananas/modules/pdf/index.html') return send(200, 'text/html; charset=utf-8', pagePdfShell());
    if (u.pathname === '/ananas/modules/video/index.html') return send(200, 'text/html; charset=utf-8', pageVideo(u.searchParams.get('objectid') || ''));
    if (u.pathname.startsWith('/screen/v2/file_')) {
      const oid = u.pathname.slice('/screen/v2/file_'.length);
      state.scrollReports.push({ oid, at: Date.now(), kind: 'load' });
      return send(200, 'text/html; charset=utf-8', pageReader(oid));
    }
    if (u.pathname.startsWith('/media/')) { res.writeHead(404); return res.end(''); }
    return send(404, 'text/plain; charset=utf-8', 'not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  return {
    port,
    state,
    hits,
    objectIds: PDFS,
    videoObjectId: OIDV,
    knowledgeId: CID,
    url: 'http://127.0.0.1:' + port + '/studentstudy',
    /** 把「假平台记账」的结果读出来（测试断言用） */
    async snapshot() {
      let done = Object.assign({}, state.finished);
      try {
        const r = await fetch('http://127.0.0.1:' + port + '/__probe');
        void r;
      } catch { /* ignore */ }
      return done;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

module.exports = { startMockPlatform, OID1, OID2, OIDV };
