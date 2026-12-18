#!/usr/bin/env node
/* ============================================================================
 * ui-topup.test.cjs —— D-132：设置页「补时长 / 补次数」是否真的接上了引擎
 *
 * 背景：引擎加了 --add-duration / --add-count 两个独立模式后，UI 必须有入口，
 * 否则主人只能敲命令行 —— 而这两个模式恰恰是他要的「单独跑」。
 *
 * 钉死：
 *   U1 卡片渲染出来，两个输入框 + 两个按钮齐全
 *   U2 目标 ≤0 时按钮禁用（不许空点）
 *   U3 目标 >0 且有课程地址时按钮可点
 *   U4 点按钮 → POST /topup-start，body 带正确的 kind / target
 *   U5 宿主侧：startTopup 拼出的 argv 是 --add-duration=N / --add-count=N
 *   U6 端点 /topup-start 存在，且与 /start 互不干扰（独立分支）
 * ==========================================================================*/
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let pass = 0;
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass += 1; console.log('  \u2713 ' + name); }
  else { fails.push(name); console.log('  \u2717 ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}

const ROOT = path.resolve(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8');
const HOST = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');

/* ── 假 React / DOM，seed 按 useState 顺序注入 ────────────────────────────── */
function makeReact(seed) {
  let i = 0;
  return {
    createElement(type, props, ...children) { return { type, props: props || {}, children: children.flat(Infinity) }; },
    useState(init) {
      const at = i++;
      const has = seed && Object.prototype.hasOwnProperty.call(seed, at);
      return [has ? seed[at] : (typeof init === 'function' ? init() : init), () => {}];
    },
    useEffect() {},
    useCallback(fn) { return fn; },
    useRef(v) { return { current: v }; },
  };
}
function makeDocument() {
  const head = { children: [], appendChild(el) { head.children.push(el); } };
  return {
    head,
    createElement(tag) { return { tag, attrs: {}, textContent: '', setAttribute(k, v) { this.attrs[k] = v; }, remove() {} }; },
  };
}
/** seed：useState 索引表；calls：记录 fetch 调用的数组；status：/status 的返回值 */
function loadPanel(seed, calls, status) {
  const React = makeReact(seed);
  const registered = [];
  let factory = null;
  const sandbox = {
    console, setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    navigator: { clipboard: null }, document: makeDocument(),
    CustomEvent: class { constructor(t, i) { this.type = t; this.detail = i && i.detail; } },
    fetch: async (url, init) => {
      calls.push({ url: String(url), init: init || {} });
      const body = status !== undefined ? status : { ok: true, pid: 1234 };
      return { ok: true, status: 200, json: async () => body };
    },
    __ModuleLoader__: { load(spec) { if (spec && spec.id === 'dsh-cx-learn') factory = spec.factory; } },
  };
  sandbox.window = sandbox;
  sandbox.window.__ModuleLoader__ = sandbox.__ModuleLoader__;
  vm.runInNewContext(SRC, sandbox, { filename: 'client.js' });
  if (typeof factory !== 'function') throw new Error('client.js 未注册 factory');
  const mod = factory((id) => { if (id === 'react') return React; throw new Error('unexpected require ' + id); });
  const slots = { inject(name, setup) { if (name === 'settings.section') setup(); }, register(meta, comp) { registered.push({ meta, component: comp }); } };
  mod.apply({ effect(fn) { return fn(); }, get(n) { return n === 'slots' ? slots : undefined; }, slots }, {});
  const entry = registered.find((r) => r.meta && r.meta.name === 'settings.section');
  if (!entry) throw new Error('未注册 settings.section');
  const el = entry.component();
  return el.type();
}
function walk(node, fn) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((n) => walk(n, fn)); return; }
  fn(node);
  (node.children || []).forEach((c) => walk(c, fn));
}
function findEl(tree, pred) { let hit = null; walk(tree, (n) => { if (!hit && n.props && pred(n.props)) hit = n; }); return hit; }

/* useState 索引（按 client.js 声明顺序核对）：
   0=st 1=qr 2=busy 3=loginState 4=loginHint 5=msg 6=zoom 7=url 8=mode
   9=maxSections 10=browserId 11=chromiumPath 12=questions 13=draftText
   14=needLogin 15=courses 16=loadingCourses 17=dirty 18=questionsOpen
   19=aiEnabled 20=aiDryRun 21=aiModel 22=aiVision 23=aiOpen 24=chapterQuiz
   25=aiChannel 26=aiBatch 27=aiSessionId 28=tab 29=logOpen 30=videoRate
   31=topupDuration 32=topupCount */
const IDX_DURATION = 31;
const IDX_COUNT = 32;
const IDX_URL = 7;
const IDX_BUSY = 2;

console.log('== U1. 卡片与控件齐全 ==');
{
  const tree = loadPanel({ [IDX_URL]: 'https://x/studentstudy?chapterId=1' }, []);
  ok(!!findEl(tree, (p) => p['data-cx-topup'] !== undefined), '★ 渲染出补时长/补次数卡片');
  ok(!!findEl(tree, (p) => p['data-cx-topup-duration'] !== undefined), '★ 有补时长输入框');
  ok(!!findEl(tree, (p) => p['data-cx-topup-count'] !== undefined), '★ 有补次数输入框');
  ok(!!findEl(tree, (p) => p['data-cx-topup-duration-btn'] !== undefined), '★ 有补时长按钮');
  ok(!!findEl(tree, (p) => p['data-cx-topup-count-btn'] !== undefined), '★ 有补次数按钮');
}

console.log('== U2. 目标 ≤0 → 按钮禁用 ==');
{
  const tree = loadPanel({ [IDX_URL]: 'https://x/studentstudy?chapterId=1' }, []);
  const d = findEl(tree, (p) => p['data-cx-topup-duration-btn'] !== undefined);
  const c = findEl(tree, (p) => p['data-cx-topup-count-btn'] !== undefined);
  ok(d && d.props.disabled === true, '★ 补时长按钮默认禁用（目标 0）');
  ok(c && c.props.disabled === true, '★ 补次数按钮默认禁用（目标 0）');
}

console.log('== U3. 目标 >0 + 有课程地址 → 按钮可点 ==');
{
  const tree = loadPanel({
    [IDX_URL]: 'https://x/studentstudy?chapterId=1',
    [IDX_DURATION]: 120, [IDX_COUNT]: 50,
  }, []);
  const d = findEl(tree, (p) => p['data-cx-topup-duration-btn'] !== undefined);
  const c = findEl(tree, (p) => p['data-cx-topup-count-btn'] !== undefined);
  ok(d && d.props.disabled === false, '★ 补时长按钮可点（目标 120）');
  ok(c && c.props.disabled === false, '★ 补次数按钮可点（目标 50）');

  /* 没填课程地址 → 仍然禁用 */
  const tree2 = loadPanel({ [IDX_URL]: '', [IDX_DURATION]: 120 }, []);
  const d2 = findEl(tree2, (p) => p['data-cx-topup-duration-btn'] !== undefined);
  ok(d2 && d2.props.disabled === true, '★ 没课程地址时仍禁用');
}

console.log('== U4. 点按钮 → POST /topup-start，body 正确 ==');
(async () => {
  for (const [kind, idx, target, btn] of [
    ['duration', IDX_DURATION, 120, 'data-cx-topup-duration-btn'],
    ['count', IDX_COUNT, 50, 'data-cx-topup-count-btn'],
  ]) {
    const calls = [];
    const tree = loadPanel({
      [IDX_URL]: 'https://x/studentstudy?chapterId=1',
      [idx]: target,
    }, calls);
    const b = findEl(tree, (p) => p[btn] !== undefined);
    if (!b || typeof b.props.onClick !== 'function') { ok(false, kind + ' 按钮没有 onClick'); continue; }
    await b.props.onClick();
    /* 先 /config 再 /topup-start */
    const hit = calls.find((x) => /\/topup-start$/.test(x.url));
    ok(!!hit, '★ ' + kind + ' 打了 /topup-start');
    if (hit) {
      let body = {};
      try { body = JSON.parse(hit.init.body || '{}'); } catch { /* ignore */ }
      ok(body.kind === kind, '★ body.kind = ' + kind + '（实际 ' + body.kind + '）');
      ok(Number(body.target) === target, '★ body.target = ' + target + '（实际 ' + body.target + '）');
      ok(hit.init.method === 'POST', '★ 是 POST');
    }
  }

  console.log('== U5. 宿主 startTopup 拼 argv ==');
  {
    ok(/--add-duration=' \+ target/.test(HOST) || /'--add-duration=' \+ target/.test(HOST),
      '★ 时长模式拼 --add-duration=<N>');
    ok(/'--add-count=' \+ target/.test(HOST), '★ 次数模式拼 --add-count=<N>');
    ok(/function startTopup\(/.test(HOST), '★ 有 startTopup');
    ok(/if \(running\(\)\) return \{ ok: false, error: '已经有一轮在跑了/.test(HOST),
      '★ 与 start() 一样先挡「已在跑」');
    ok(/'--course-url=' \+ url/.test(HOST), '★ 带课程地址');
  }

  console.log('== U6. 端点独立，不干扰 /start ==');
  {
    ok(/path === '\/topup-start' && req\.method === 'POST'/.test(HOST), '★ 有 /topup-start 端点');
    ok(/path === '\/start' && req\.method === 'POST'/.test(HOST), '★ /start 仍在（没被改）');
    ok(/path === '\/start-precheck' && req\.method === 'POST'/.test(HOST), '★ /start-precheck 仍在（没被改）');
    ok(/return sendJson\(res, 200, startTopup\(body\)\)/.test(HOST), '★ 端点调的是 startTopup 不是 start');
    /* 补时长模式必须强制 1x —— 引擎侧 */
    const TOP = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'learn', 'topup.js'), 'utf8');
    ok(/playbackRate: 1/.test(TOP), '★ 引擎侧补时长强制 1x');
  }

  console.log('');
  if (fails.length) { console.log('== 失败 ' + fails.length + ' 项 =='); fails.forEach((f) => console.log('  ✗ ' + f)); process.exit(1); }
  console.log('== 全部通过（' + pass + ' 项）==');
})().catch((e) => { console.error('FATAL ' + (e && e.stack ? e.stack : e)); process.exit(1); });
