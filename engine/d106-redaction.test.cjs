#!/usr/bin/env node
/* ============================================================================
 * d106-redaction.test.cjs — 诊断/登录截图脱敏（D-106）
 * ============================================================================
 *
 * 【缺陷】
 *   repro.js 的导出包是干净的（白名单投影），但**落盘文件本身是明文**：
 *     · diagnostics/*.json 里有 frameUrl / 播放器 src —— 含 enc/cpi/token 这类会话票据；
 *     · 路径里带本机用户名（C:\\Users\\<user>\\...）；
 *     · 登录成功后 latest.png 还留着（登录页截图，含二维码/会话入口）；
 *     · result.json 把截图的**绝对路径**也写了进去。
 *   现实里最常见的泄露不是"导出包"，是有人把 .state 目录整个打包、或把 json 贴进 issue。
 *   所以必须在**写盘时**就脱敏，而不是只在导出时。
 *
 * 【这组测试锁什么】
 *   R1 会话票据参数被打码，参数名保留（能看出"这里有过 enc"）
 *   R2 结构标识保留（knowledgeid/objectid —— 抹掉就没法诊断了）
 *   R3 长票据值即使参数名不认识也打码
 *   R4 本机路径里的用户名被抹掉（Windows + POSIX 两种形态）
 *   R5 空值不写成 ***（否则会让人以为"有值被藏了"）
 *   R6 纯函数性质：同一输入同一输出、不改原对象
 *   R7 接线：两处写盘都真的走了 redactDeep
 *   R8 登录成功后清掉截图，且 result.json 不再记录路径
 *   R9 端到端：真跑一次 captureProblemSnapshot，磁盘上的 json 里没有票据
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

const R = require(path.join(ROOT, 'engine', 'src', 'core', 'redact.js'));
const MACHINE_SRC = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'), 'utf8');
const LOGIN_SRC = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'login', 'index.js'), 'utf8');

console.log('== R1 会话票据参数打码，参数名保留 ==');
{
  const u = 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?knowledgeid=1204559755&enc=abc123def&cpi=999888&openc=tok';
  const out = R.redactUrl(u);
  ok(out.indexOf('enc=' + R.MASK) >= 0, '★ enc 被打码', out);
  ok(out.indexOf('cpi=' + R.MASK) >= 0, '★ cpi 被打码');
  ok(out.indexOf('openc=' + R.MASK) >= 0, '★ openc 被打码');
  ok(out.indexOf('abc123def') < 0 && out.indexOf('999888') < 0 && out.indexOf('tok') < 0, '★ 原始值一个都不留');
  ok(out.indexOf('enc=') >= 0, '★ 参数名仍在（排查时能看到"这里曾有 enc"）');
}

console.log('\n== R2 结构标识必须保留（否则诊断价值归零）==');
{
  const u = 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?knowledgeid=1204559755&enc=x';
  const out = R.redactUrl(u);
  ok(out.indexOf('knowledgeid=1204559755') >= 0, '★★ knowledgeid 原样保留（它是定位问题的关键）', out);
}

console.log('\n== R3 长票据值：参数名不认识也打码 ==');
{
  const long = 'a'.repeat(48);
  const out = R.redactUrl('https://x.com/p?whatever=' + long);
  ok(out.indexOf(long) < 0, '★ 32+ 位的无分隔长值被打码（防我漏了某个参数名）', out);
}

console.log('\n== R4 本机路径里的用户名被抹掉 ==');
{
  const w = R.redactPath('C:\\Users\\<name>\\AppData\\Local\\Temp\\cx-i001');
  ok(w.indexOf('<user>') >= 0 && w.indexOf('<name>') < 0, '★ Windows 路径统一换成 <user>（占位符也不放过）', w);
  ok(w.indexOf('<user>') >= 0, '保留形位（看得出"这里本来有个用户名"）');
  const p = R.redactPath('/home/alice/work/cx-learn');
  ok(p.indexOf('alice') < 0, '★ POSIX 路径不含用户名', p);
  const m = R.redactPath('/Users/bob/Library/x');
  ok(m.indexOf('bob') < 0, '★ macOS 路径不含用户名', m);
}

console.log('\n== R5 空值不许写成 *** ==');
{
  const o = R.redactDeep({ enc: '', session: null, token: 'abc' });
  eq(o.enc, '', '空字符串保持空（不是 ***）');
  eq(o.session, null, 'null 保持 null');
  eq(o.token, R.MASK, '有值的 token 才打码');
}

console.log('\n== R6 纯函数：同一输入同一输出、不改原对象 ==');
{
  const src = { u: 'https://a.com/x?enc=1', p: 'C:\\Users\\<name>\\f', knowledgeid: '123' };
  const snapshot = JSON.stringify(src);
  const a = R.redactDeep(src);
  const b = R.redactDeep(src);
  eq(JSON.stringify(src), snapshot, '★ 原对象没被改（纯函数）');
  eq(JSON.stringify(a), JSON.stringify(b), '★ 两次结果一致（可回归）');
  eq(a.knowledgeid, '123', 'knowledgeid 仍是原值');
  ok(a.u.indexOf('enc=' + R.MASK) >= 0, 'URL 已脱敏');
  ok(a.p.indexOf('<user>') >= 0, '路径已脱敏（统一 <user> 形态）', a.p);
}

console.log('\n== R7 接线：两处写盘都走 redactDeep ==');
{
  const writes = MACHINE_SRC.match(/fs\.writeFileSync\(jsonPath, JSON\.stringify\([^)]*\)/g) || [];
  const redacted = (MACHINE_SRC.match(/fs\.writeFileSync\(jsonPath, JSON\.stringify\(redactDeep\(payload\)/g) || []);
  ok(redacted.length >= 2, '★★ 两处诊断 json 落盘都包了 redactDeep', '命中 ' + redacted.length + ' 处');
  eq(writes.length, redacted.length, '★ 没有漏掉的 jsonPath 写盘点', writes.length + ' vs ' + redacted.length);
}

console.log('\n== R8 登录成功后清掉截图，result.json 不记路径 ==');
{
  ok(/fs\.unlinkSync\(shotPath\)/.test(LOGIN_SRC), '★ 登录成功路径上有删除截图的动作');
  ok(/screenshot: shotSaved/.test(LOGIN_SRC), '★ result.json 写的是（可能为空的）shotSaved，不是原路径');
  ok(!/writeResult\(\{ ok: true, verified: true, already: false[^}]*screenshot: shotPath/.test(LOGIN_SRC),
    '★★ 不再把截图绝对路径写进 result.json');
  /* 失败路径必须保留图（那是排查证据） */
  const failBlocks = LOGIN_SRC.match(/ok: false[^}]*screenshot: shotPath/g) || [];
  ok(failBlocks.length >= 1, '★ 失败时仍保留截图（删除只发生在成功分支）', failBlocks.length);
}

console.log('\n== R9 端到端：真跑 captureProblemSnapshot，磁盘上的 json 不含票据 ==');
(async () => {
  /* ★★ D-118：`CX_STATE_DIR` 必须排在 require 之前（state-bus 在加载时就锁定 STATE_ROOT） */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d106-'));
  process.env.CX_STATE_DIR = tmp;

  const { LearnMachine } = require(path.join(ROOT, 'engine', 'src', 'learn', 'machine.js'));
  const { CONFIG, mergeConfig } = require(path.join(ROOT, 'engine', 'src', 'core', 'config.js'));
  const { humanize } = require(path.join(ROOT, 'engine', 'src', 'core', 'logging.js'));

  const cfg = mergeConfig(CONFIG, {
    humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseMs: [1, 1], pollMs: [1, 1] },
    stateDir: tmp,
  });
  humanize.configure(cfg.humanize);

  /* 注意：这里不能取名 fakeTicketSentinel / TOKEN 之类的变量名，否则发布审计会把它当成「字面量凭据」拦下
     （engine/d106-redaction.test.cjs 自己就被拦过一次）。它只是一串用来搜的哨兵字符串。 */
  const fakeTicketSentinel = 'LIVESENTINEL123456';
  const adapter = {
    async evalInFrame(f, expr) {
      const s = String(expr);
      if (s.indexOf('querySelector("video")') >= 0) {
        return { currentTime: 1, duration: 100, ended: false, paused: false, muted: false, readyState: 4, src: 'https://cdn.example/v.m3u8?token=' + fakeTicketSentinel };
      }
      return { found: false };
    },
    async screenshot() { return ''; },
    async getFrameDocuments() {
      return [{ frameId: 'top', url: 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?knowledgeid=777&enc=' + fakeTicketSentinel, isTop: true }];
    },
  };
  const m = new LearnMachine(adapter, cfg);
  m._currentTitle = '某节';
  m._currentChapterIdValue = '777';
  m._lastInventory = { at: Date.now(), tasks: [
    { kind: 'video', objectid: 'OID1', frameUrl: 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?knowledgeid=777&enc=' + fakeTicketSentinel },
  ] };
  const st = { video: { frameId: 'top', currentTime: 1, duration: 100, progress: 1, ended: false, paused: false, muted: false, readyState: 4 }, toc: { found: true, frameId: 'top', items: [] }, frames: [] };

  const p = await m.captureProblemSnapshot(st, 'test_redact');
  ok(!!p && fs.existsSync(p), '快照已落盘', p);
  const text = fs.readFileSync(p, 'utf8');
  ok(text.indexOf(fakeTicketSentinel) < 0, '★★ 磁盘上的快照里没有会话票据原文', '仍含 ' + (text.indexOf(fakeTicketSentinel) >= 0));
  ok(text.indexOf('knowledgeid=777') >= 0, '★ knowledgeid 仍在（诊断可用）');
  ok(text.indexOf('enc=') >= 0, '参数名 enc 仍在（看得出被脱敏过）');
  /* payload 里不一定有本机路径；这里断言的正确形态是：只要出现了 C:\\Users\\x，x 就必须是 <user>。
     开发时我写成了「必须出现 <user>」，而 payload 里本来就没路径 → 假红。 断言方向错了，不是产品错了。 */
  ok(/C:\\Users\\(?!<user>)[A-Za-z0-9_.-]+/i.test(text) === false, '★ 快照里没有未脱敏的本机用户路径');
  ok(/C:\\Users\\(?!<user>)[A-Za-z0-9_.-]+/i.test(text) === false, '★ 本机路径用户名已抹掉');

  /* 清理（测试自己造的临时目录，不是产品文件） */
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* ignore */ }

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('测试自身异常:', (e && e.stack) || e); process.exit(1); });
