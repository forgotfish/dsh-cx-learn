#!/usr/bin/env node
/* ============================================================================
 * d082-document-dom.test.cjs —— 当前卡片 DOM 摘要（D-082）
 * ============================================================================
 * 背景：document 类任务点没有真机样本，不能猜完成判据。已承诺复测者「下一版」
 * 只要在 document 节上跑一次 --export-repro 就够 —— 前提是复现包里带上
 * 「当前卡片 DOM 摘要」（脱敏后的 tag / class / 层级）。
 *
 * 本测试分三段：
 *   P段：用 vm 真跑 PAGE_PROBE_SRC，验证探针采到的 cardDom 只含结构（无文本/id/url）。
 *   S段：复现包白名单投影 —— 结构保留、非白名单 class 丢弃、敏感值零泄漏。
 *   M段：wiring 断言 —— gatherState / captureProblemSnapshot 确实把 cardDom 串起来。
 *
 * 用法：node engine/d082-document-dom.test.cjs
 * ==========================================================================*/
'use strict';

const path = require('node:path');
const vm = require('node:vm');

const E = require(path.join(__dirname, 'chaoxing-autolearn.js'));
const S = E.SELECTORS;
const R = require(path.join(__dirname, 'src', 'repro.js'));

let pass = 0;
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass += 1; console.log('  \u2713 ' + name); }
  else { fails.push(name); console.log('  \u2717 ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}

/* ---------- 假 DOM ---------- */
function mkClassList(tokens) {
  const arr = (tokens || []).slice();
  arr.contains = function (n) { return this.indexOf(n) >= 0; };
  return arr;
}
function mkNode(tag, tokens, kids, mod) {
  const n = {
    nodeType: 1,
    tagName: String(tag || '').toUpperCase(),
    classList: mkClassList(tokens),
    children: kids || [],
    getAttribute(name) {
      if (name === 'module') return mod === undefined ? null : mod;
      return null;
    },
    querySelector() { return null; },
  };
  return n;
}
function mkIframe(mod, src) {
  return {
    nodeType: 1,
    tagName: 'IFRAME',
    classList: mkClassList([]),
    children: [],
    getAttribute(name) {
      if (name === 'module') return mod === undefined ? null : mod;
      if (name === 'src') return src === undefined ? null : src;
      if (name === 'data') return null;
      return null;
    },
    querySelector() { return null; },
  };
}

/* 用 vm 真跑 PAGE_PROBE_SRC（其余选择器返回空，聚焦 cardDom） */
function runProbe(body, attachEls) {
  const document = {
    querySelectorAll(sel) {
      if (sel === S.jobAttachSel) return attachEls || [];
      if (sel === 'video') return [];
      return [];
    },
    querySelector() { return null; },
    body: body,
  };
  const location = { href: 'https://mooc1.chaoxing.com/mycourse/studentstudy?courseId=1', host: 'mooc1.chaoxing.com' };
  const sandbox = {
    document, location, JSON, Number, String, Array, Math, Object, parseInt, isNaN,
    getComputedStyle() { return { display: 'block', visibility: 'visible', opacity: '1' }; },
    __CX_SEL: S,
    __CX_KWS: ['人脸识别', '验证码'],
    __CX_PATTERN: 'passport2\\.chaoxing\\.com',
  };
  sandbox.window = sandbox;
  sandbox.top = sandbox;
  sandbox.frameElement = null;
  sandbox.innerHeight = 800;
  sandbox.innerWidth = 1200;
  sandbox.console = console;
  vm.createContext(sandbox);
  const installed = vm.runInContext(E.PAGE_PROBE_SRC, sandbox, { filename: 'probe.js' });
  if (installed !== 'installed') throw new Error('探针未正确安装：' + installed);
  return sandbox.window.__cx.probeAll();
}

function mkCardTask() {
  const card = mkNode('div', ['ans-attach-ct', 'videoContainer'], [], '');
  card.querySelector = function (sel) {
    if (sel === 'iframe') return mkIframe('insertpdf', '/ananas/modules/doc/index.html');
    return null;
  };
  return card;
}

console.log('== P1. 探针采到 cardDom：只 tag/class/层级，不含文本/id/url ==');
{
  const card = mkCardTask();
  const iframe = mkIframe('insertpdf', '/ananas/modules/doc/index.html');
  // 手工把 card 的子树补上（domWalk 走的是 children）
  card.children = [iframe, mkNode('span', ['doc-title'], [], '')];
  const body = mkNode('body', [], [card]);
  const st = runProbe(body, [card]);
  ok(st.cardDom && Array.isArray(st.cardDom.nodes), 'cardDom.nodes 是数组');
  ok(st.cardDom.attach === 1, 'attach 计数 = 1', String(st.cardDom && st.cardDom.attach));
  const tags = st.cardDom.nodes.map((n) => n.tag);
  ok(tags.indexOf('div') >= 0, '有 div 节点', tags.join(','));
  ok(tags.indexOf('iframe') >= 0, '有 iframe 节点', tags.join(','));
  const div = st.cardDom.nodes.find((n) => n.tag === 'div');
  ok(div && String(div.cls).indexOf('ans-attach-ct') >= 0, 'div.cls 含 ans-attach-ct', div && div.cls);
  const ifr = st.cardDom.nodes.find((n) => n.tag === 'iframe');
  ok(ifr && ifr.mod === 'insertpdf', 'iframe.mod = insertpdf', ifr && ifr.mod);
  /* 每个节点只有 d/tag/cls/mod 四个键 —— 没有 text / id / src / href / url */
  const keysBad = [];
  for (const n of st.cardDom.nodes) {
    for (const k of Object.keys(n)) {
      if (['d', 'tag', 'cls', 'mod'].indexOf(k) < 0) keysBad.push(k);
    }
  }
  ok(keysBad.length === 0, '★ 节点只含 d/tag/cls/mod（无 text/id/src/url）', keysBad.join(','));
  ok(!/innerText|textContent|href|src=|url/i.test(JSON.stringify(st.cardDom)), '★ 序列化后无 text/url/src 字样');
}

console.log('== P2. script/style 不进摘要；节点上限 150；深度上限 8 ==');
{
  const body = mkNode('body', [], [
    mkNode('script', [], [], ''),
    mkNode('style', [], [], ''),
  ]);
  const many = [];
  for (let i = 0; i < 400; i++) many.push(mkNode('div', ['ans-item'], [], ''));
  body.children = body.children.concat(many);
  const st = runProbe(body, []);
  ok(st.cardDom && st.cardDom.nodes.length <= 150, '★ 节点数 ≤ 150', String(st.cardDom && st.cardDom.nodes.length));
  const tags = st.cardDom.nodes.map((n) => n.tag);
  ok(tags.indexOf('script') < 0 && tags.indexOf('style') < 0, '★ script/style 不进摘要');
  /* 深链 */
  let leaf = mkNode('span', ['leaf'], [], '');
  for (let d = 0; d < 14; d++) leaf = mkNode('div', ['ans-deep'], [leaf], '');
  const st2 = runProbe(mkNode('body', [], [leaf]), []);
  const maxD = st2.cardDom.nodes.reduce((m, n) => Math.max(m, n.d), 0);
  ok(maxD <= 8, '★ 深度 ≤ 8', String(maxD));
}

console.log('== S1. 复现包：结构保留、非白名单 class 丢弃、敏感值零泄漏 ==');
{
  const HEX = '1234567890abcdef1234567890abcdef';
  const REALNAME = 'zhangsanfeng';
  const pkg = R.sanitizeRepro({
    snapshots: [{
      reason: 'card_detect_timeout',
      cardDom: {
        attach: 2,
        nodes: [
          { d: 0, tag: 'div', cls: 'ans-attach-ct videoContainer ' + REALNAME, mod: '' },
          { d: 1, tag: 'iframe', cls: 'pdf-viewer', mod: 'insertpdf' },
          { d: 1, tag: 'span', cls: HEX, mod: '' },
          { d: 1, tag: '<script>', cls: 'x', mod: '' },
        ],
      },
    }],
  });
  ok(pkg.cardDom && Array.isArray(pkg.cardDom.nodes), 'pkg.cardDom 存在');
  const text = JSON.stringify(pkg);
  ok(text.indexOf(REALNAME) < 0, '★ 非白名单 class（人名）不进包');
  ok(text.indexOf(HEX) < 0, '★ 32 位 hex（疑似 id）不进包');
  ok(!/[0-9a-f]{32}/i.test(text), '★ 全文无裸 32 位 hex');
  const div = pkg.cardDom.nodes.find((n) => n.tag === 'div');
  ok(div && div.cls.indexOf('ans-attach-ct') >= 0 && div.cls.indexOf('videocontainer') >= 0,
    '★ 结构 class 保留（ans-attach-ct / videocontainer）', div && div.cls);
  ok(pkg.cardDom.nodes.every((n) => n.tag !== '<script>'), '★ 非法 tag 被丢弃');
  const ifr = pkg.cardDom.nodes.find((n) => n.tag === 'iframe');
  ok(ifr && ifr.mod === 'insertpdf', 'iframe module 保留');
}

console.log('== S2. 边界：null / 超量 / 键集合 ==');
{
  ok(R.sanitizeCardDom(null) === null, 'null → null');
  ok(R.sanitizeCardDom({}) === null, '无 nodes → null');
  const nodes = [];
  for (let i = 0; i < 400; i++) nodes.push({ d: 0, tag: 'div', cls: 'ans-x', mod: '' });
  const out = R.sanitizeCardDom({ attach: 0, nodes });
  ok(out.nodes.length <= 150, '输入 400 → 输出 ≤ 150', String(out.nodes.length));
  const keys = new Set();
  out.nodes.forEach((n) => Object.keys(n).forEach((k) => keys.add(k)));
  ok(keys.size === 4 && keys.has('d') && keys.has('tag') && keys.has('cls') && keys.has('mod'),
    '★ 输出节点键精确为 d/tag/cls/mod', Array.from(keys).join(','));
  ok(R.sanitizeCardDom({ attach: 999, nodes: [{ d: -5, tag: 'DIV', cls: 'ans-a', mod: 'INSERTPDF' }] }).nodes[0].d === 0,
    '负深度夹到 0');
  ok(R.sanitizeCardDom({ attach: 999, nodes: [{ d: 0, tag: 'div', cls: 'ans-a', mod: 'INSERTPDF' }] }).nodes[0].mod === 'insertpdf',
    'module 小写化');
}

console.log('== M. wiring：gatherState 汇总 + 快照落盘 ==');
{
  const fs = require('node:fs');
  const machine = fs.readFileSync(path.join(__dirname, 'src', 'learn', 'machine.js'), 'utf8');
  ok(/this\._lastCardDom\s*=\s*st\.cardDom/.test(machine), '★ gatherState 把 cardDom 记到 _lastCardDom');
  ok(/cardDom:\s*this\._lastCardDom\s*\|\|\s*null/.test(machine), '★ captureProblemSnapshot payload 带 cardDom');
  ok(machine.indexOf('st.cardDom = bestCardDom') >= 0, 'gatherState 选节点最多的帧');
  ok(/'cardDom'/.test(E.PAGE_PROBE_SRC) || /cardDom: cardDom/.test(E.PAGE_PROBE_SRC), '★ 探针返回 cardDom');
  ok(/domWalk/.test(E.PAGE_PROBE_SRC), '探针含 domWalk 结构遍历');
}

console.log('');
if (fails.length) {
  console.log('== 失败 ' + fails.length + ' 项 / 通过 ' + pass + ' 项 ==');
  fails.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
console.log('== 全部通过（' + pass + ' 项）==');
