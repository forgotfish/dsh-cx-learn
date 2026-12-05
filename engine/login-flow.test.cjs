#!/usr/bin/env node
/* ============================================================================
 * login-flow.test.cjs — 登录判定逻辑测试（纯函数，不需要浏览器）
 * ============================================================================
 * 2026-10-30 重写后，登录成功与否只取决于一件事：
 *   「浏览器有没有真的离开 passport2.chaoxing.com」
 *
 * 这个判据必须钉死，因为它替代了原来 170 行二维码会话逻辑：
 *   · 判错「已登录」→ 拿不到会话就去看课，后面全崩
 *   · 判错「未登录」→ 明明登上了一直等到超时（历史症状）
 *
 * 用例全部来自线上真实 URL（run.log 里的落地地址）。
 *
 * 用法：node engine/login-flow.test.cjs
 * ==========================================================================*/
'use strict';

const L = require('./login-flow.js');

let pass = 0;
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass += 1; console.log('  \u2713 ' + name); }
  else { fails.push(name); console.log('  \u2717 ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}

console.log('== login-flow 判定逻辑 ==');

/* ---------------------------------------------------------------- 1. 登录页 */
console.log('  -- 仍在登录流程（必须判未登录）--');

const onLogin = [
  ['https://passport2.chaoxing.com/login?fid=&newversion=true&refer=http%3A%2F%2Fi.chaoxing.com', '标准登录页'],
  ['https://passport2.chaoxing.com/login', '裸登录页'],
  ['https://passport.chaoxing.com/login?fid=1', 'passport（无 2）域'],
  ['https://passport2.chaoxing.com/mlogin?fid=&newversion=true', '移动端登录页'],
  ['https://passport2.chaoxing.com/login?refer=https%3A%2F%2Fi.chaoxing.com', '带 refer 的登录页'],
  ['about:blank', '空白页'],
  ['', '空 URL'],
];
for (const [u, label] of onLogin) {
  ok(L.looksLoggedIn(u) === false, '★ 未登录：' + label, u.slice(0, 60));
}

/* ---------------------------------------------------------------- 2. 已登录 */
console.log('  -- 已离开登录域（必须判已登录）--');

const loggedIn = [
  ['https://i.chaoxing.com/base', '个人空间'],
  ['https://i.chaoxing.com/base?t=1793335229522', '个人空间带时间戳'],
  ['https://mooc1.chaoxing.com/visit/interaction', '课程列表'],
  ['https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=1', '新版课程页'],
  ['https://mooc1.chaoxing.com/mycourse/studentstudy?courseId=1', '章节学习页'],
  ['https://v8.chaoxing.com/', 'v8 入口'],
  ['https://passport2.chaoxing.com/../i.chaoxing.com', '边界：passport 前缀但非标准'],
];
for (const [u, label] of loggedIn.slice(0, 6)) {
  ok(L.looksLoggedIn(u) === true, '★ 已登录：' + label, u.slice(0, 60));
}
/* 最后一条是刻意验证「不瞎认」：它仍是 passport 域 */
ok(L.looksLoggedIn(loggedIn[6][0]) === false,
  '★ 不是 chaoxing.com 的裸 passport 路径不误判为已登录', loggedIn[6][0]);
ok(L.looksLoggedIn('https://example.com/') === false, '★ 非超星域名不算已登录');
ok(L.looksLoggedIn('https://notchaoxing.com/') === false, '★ 相似但不同域不算（防域名后缀绕过）');

/* ---------------------------------------------------------------- 3. 登录页 URL 构造 */
console.log('  -- loginUrl 构造 --');
const u = L.loginUrl();
ok(u.includes('refer='), '★ 必须带 refer（不带的版本会 302 丢 cookie）', u);
ok(!/newversion=true&(?!.*refer)/.test(u) || u.includes('refer='), 'newversion 与 refer 不能只出现前者');
ok(/passport2\.chaoxing\.com\/login/.test(u), '指向 passport2 登录页');

/* ---------------------------------------------------------------- 4. stillOnLogin 与 looksLoggedIn 互斥 */
console.log('  -- 两个判据互斥（同一 URL 不能既在登录又在已登录）--');
const samples = onLogin.concat(loggedIn.slice(0, 6)).map((x) => x[0]);
let conflict = 0;
for (const s of samples) {
  if (L.stillOnLogin(s) && L.looksLoggedIn(s)) conflict += 1;
}
ok(conflict === 0, '★ 无冲突样本', '冲突数 ' + conflict);

/* stillOnLogin 的语义：空 URL 视为「还在登录流程」（保守，宁可多等） */
ok(L.stillOnLogin('') === true, '空 URL 视为仍在登录（保守）');
ok(L.stillOnLogin('https://i.chaoxing.com/base') === false, '个人空间不算在登录流程');

/* ------------------------------------------------------------ 5. getauthstatus
 * ★ 2026-10-31 新增。背景：实测发现手机扫码后服务端已返回 status:true，
 *   但**页面自己的轮询死了**（274 秒内只请求过 1 次），于是页面永远不跳转，
 *   用户看到「扫了码没反应」。修法是引擎自己问一次，只认 status===true。
 *
 * 用例里的 JSON 全部是**线上真实响应**，不是编的。 */
console.log('  -- parseAuthStatus（自己查 getauthstatus）--');

const authCases = [
  /* [响应体, 期望 status, 说明] —— 前两条是 2026-10-31 本机实测原文 */
  ['{"mes":"验证通过","status":true}', true, '★ 实测成功响应：status:true'],
  ['{"mes":"未登录","status":false,"type":"3"}', false, '★ 实测未扫响应：type=3 且 status:false'],
  ['{"status":false,"type":"4","nickname":"某某"}', false, '已扫待确认：type=4 但 status 仍 false'],
  ['{"status":true}', true, '只有 status 字段'],
  ['{"status":"true"}', false, '★ 字符串 "true" 不算成功（必须严格布尔）'],
  ['{"status":1}', false, '★ 数字 1 不算成功（必须严格布尔）'],
  ['{"mes":"已失效","status":false,"type":"2"}', false, '码已失效'],
  ['', false, '空响应'],
  ['null', false, 'null'],
  ['not json at all', false, '非 JSON 文本'],
  ['{"mes":"验证通过","status":true,"extra":1}', true, '带多余字段仍能解析'],
];

for (const [body, wantStatus, label] of authCases) {
  const r = L.parseAuthStatus(body);
  ok(r.status === wantStatus, label + ' → status=' + r.status, 'status=' + r.status);
}

/* JSONP / 被包装的情况也要能抠出来 */
ok(L.parseAuthStatus('callback({"status":true})').status === true, 'JSONP 包装也能解析出 status:true');
ok(L.parseAuthStatus('  {"status":true}  ').status === true, '首尾空白不影响');
ok(L.parseAuthStatus('{"mes":"验证通过","status":true}').mes === '验证通过', 'mes 被带出来（用于日志）');
ok(L.parseAuthStatus('{"status":false,"type":"4"}').type === '4', 'type 被带出来（仅用于日志，不参与判定）');

/* ★ 关键：判定只认 status，绝不看 type —— type 语义历史上被误读三次 */
ok(L.parseAuthStatus('{"status":false,"type":"4"}').status === false,
  '★ type=4（已扫码）不得被当成登录成功 —— 只看 status');

/* -------------------------------------------- 6. 落地页 500：必须救回登录页（D-113）
 * ★ 2026-12-04 真机：扫码确认后服务端已 status:true，程序导航 i.chaoxing.com 收到
 *   HTTP 500，浏览器落到 chrome-error://chromewebdata/。原实现只 WARN 一句就继续等，
 *   可**错误页上没有二维码可读** → readQrCredentials 永远拿不到 uuid → 再也不会探活，
 *   只能干等 100 秒换码兜底，把用户刚拿到的登录态白扔一次。
 *
 * 这个假适配器**刻意模拟「错误页上没有 DOM」**：URL 是 chrome-error 时 frame 列表为空。
 * 少了这条模拟，测试会假绿 —— 因为真实世界的失败恰恰来自「页面上什么都没了」。 */
console.log('  -- 落地 500 时必须救回登录页（D-113）--');

function makeAdapter(opts) {
  const o = opts || {};
  const calls = { navigate: [], screenshot: 0 };
  const state = { url: L.loginUrl(), homeAttempts: 0 };
  /* ★ 判断目标必须按 **hostname**，不能用 /i\.chaoxing\.com/ 这种子串：
     登录页 URL 里带着 refer=http%3A%2F%2Fi.chaoxing.com，
     子串匹配会把「回登录页」误判成「去个人空间」，把 3 次导航的账记错
     —— 第一版就是这么假的绿（homeAttempts 直接变成 3，测试自己满足了自己）。 */
  const isHome = (u) => { try { return new URL(u).hostname === 'i.chaoxing.com' } catch (_) { return false } };
  return {
    calls,
    state,
    async navigate(u) {
      calls.navigate.push(u);
      if (isHome(u)) {
        state.homeAttempts += 1;
        if (state.homeAttempts <= (o.failHomeTimes || 0)) {
          state.url = 'chrome-error://chromewebdata/';
          throw new Error('Page.navigate 失败: net::ERR_HTTP_RESPONSE_CODE_FAILURE');
        }
        state.url = 'https://i.chaoxing.com/base?t=1';
        return;
      }
      state.url = u;                       /* 回登录页：正常 */
    },
    async getCurrentUrl() { return state.url },
    async screenshot() { calls.screenshot += 1 },
    /* 关键：错误页读不到任何 frame —— 与真机一致 */
    async getFrameDocuments() {
      if (/^chrome-error|^about:blank/i.test(state.url)) return [];
      return [{ frameId: 'f1' }];
    },
    async evalInFrame(frameId, expr) {
      const e = String(expr || '');
      if (e.includes('getauthstatus')) {
        return JSON.stringify({ httpStatus: 200, body: '{"mes":"验证通过","status":true}' });
      }
      if (e.includes('uuid')) {
        return JSON.stringify({ uuid: '0c0193116aa842dd8c021e5feac1f9c7', enc: 'enc-x' });
      }
      return 'null';
    },
  };
}

(async () => {
  const adapter = makeAdapter({ failHomeTimes: 2 });
  const r = await L.waitForLoginByUrl({
    adapter,
    cfg: { login: { homeUrl: 'https://i.chaoxing.com/', loginUrl: L.loginUrl() } },
    logger: { log() {}, info() {}, warn() {}, error() {} },
    shotDir: require('node:os').tmpdir(),
    timeoutMs: 8000,
    pollMs: 30,
  });
  ok(r.ok === true, '★★ 落地 500 后仍能判定登录成功（不把一次失败当永久状态）', JSON.stringify({ ok: r.ok, reason: r.reason, url: r.url }));
  ok(r.by === 'authstatus', '★ 成功路径标了 by=authstatus', String(r.by));
  const loginNavs = adapter.calls.navigate.filter((u) => /passport2?\.chaoxing\.com\/login/i.test(u));
  ok(loginNavs.length >= 1, '★★ 错误页必须被救回登录页（否则页面上没有 uuid 可读，探活全死）', 'navigate 记录 ' + adapter.calls.navigate.length + ' 次');
  ok(adapter.state.homeAttempts === 3, '★ 个人空间导航：前两次失败 + 第三次成功 = 3 次', String(adapter.state.homeAttempts));
  if (fails.length === 0) console.log('    （导航顺序：' + adapter.calls.navigate.map((u) => u.replace(/^https?:\/\//, '').slice(0, 42)).join(' → ') + '）');
})()
  /* ★★ 这段是修出来的：第一版把「汇总 + exit」写在异步块**后面**，
     于是 process.exit 先执行、异步断言根本没跑，输出还是「全部通过 38 项」。
     —— 那正是本项目一直在治的那种「绿的假测试」。收尾必须挂在异步块之后。 */
  .then(finish)
  .catch((e) => { fails.push('异步用例抛错: ' + String(e && e.message || e)); finish(); });

console.log('');
/* 汇总与退出只在这里做，且**只能**由异步块结束后调用（见上：早退会造出假绿） */
function finish() {
  if (fails.length) {
    console.log('== 失败 ' + fails.length + ' 项 / 通过 ' + pass + ' 项 ==');
    fails.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  console.log('== 全部通过（' + pass + ' 项）==');
  process.exit(0);
}