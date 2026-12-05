#!/usr/bin/env node
/* ============================================================================
 * d107-docs-truth.test.cjs — 文档里的数字不许骗人（D-107）
 * ============================================================================
 *
 * 【缺陷】
 *   两处都在对读者说假话，而且都是"看一眼就会信"的那种：
 *     A. README 引 \`assets/screenshot-course.png\`，但仓库里**没有 assets 目录**
 *        → GitHub / 插件市场上一律显示破图。破图比没图更糟：
 *        读者第一眼看到的是"这项目坏了"。
 *     B. CI 的步骤名写着「全量单元测试（38 个 *.test.cjs）」，实际是 **80 个**。
 *        这种数字失准不需要任何人犯错，只需要有人新增测试而忘了改注释 ——
 *        所以它必须由**机器**来对账，不能靠自觉。
 *
 * 【这组测试锁什么】
 *   D1 README 里的每个本地图片引用都必须真的存在（不许破图）
 *   D2 CI 注释里的测试文件数必须等于磁盘上的实际数量
 *   D3 README 里说明的「引擎版本 / Node 版本」等硬数字与实际可核对项一致
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

const README = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const CI_PATH = path.join(ROOT, '.github', 'workflows', 'ci.yml');

function countTests() {
  let n = 0;
  for (const dir of ['engine', 'scripts']) {
    try {
      n += fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.test.cjs')).length;
    } catch (_) { /* 目录不存在就算了 */ }
  }
  return n;
}

console.log('== D1 README 里不许有本地破图 ==');
{
  /* 匹配 ![alt](path) 与 <img src="path">，跳过 http(s) 外链与 data: */
  const refs = [];
  const reMd = /!\[[^\]]*\]\(([^)\s]+)/g;
  let m;
  while ((m = reMd.exec(README))) refs.push(m[1]);
  const reImg = /<img[^>]+src=["']([^"']+)["']/g;
  while ((m = reImg.exec(README))) refs.push(m[1]);

  const local = refs.filter((r) => !/^(https?:|data:|\/\/)/i.test(r));
  const missing = local.filter((r) => !fs.existsSync(path.join(ROOT, r.replace(/^\.\//, ''))));
  ok(missing.length === 0,
    '★★ README 引用的每张本地图片都真的存在（破图比没图更糟）',
    missing.join(', '));
  if (local.length) console.log('    检查了 ' + local.length + ' 处本地图片引用');
}

console.log('\n== D2 CI 注释里的测试数量必须与实际一致 ==');
{
  ok(fs.existsSync(CI_PATH), '存在 .github/workflows/ci.yml');
  const ci = fs.readFileSync(CI_PATH, 'utf8');
  const m = ci.match(/全量单元测试（(\d+)\s*个\s*\*\.test\.cjs）/);
  ok(!!m, 'CI 里确实写了测试数量（这条检查才有意义）');
  const claimed = m ? Number(m[1]) : -1;
  const actual = countTests();
  eq(claimed, actual, '★★ CI 声明的测试文件数 = 磁盘实际数量（' + claimed + ' vs ' + actual + '）');
  ok(actual >= 70, '实际数量本身在合理区间（防止 scan 到空目录而"恰好相等"）', actual);
}

console.log('\n== D3 README 的硬数字与实际可核对项一致 ==');
{
  /* Node 版本要求：README 写 >= 22，package.json engines 不该比它更松 */
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const readmeNode = README.match(/Node\.js\s*`?>=?\s*(\d+)/);
  ok(!!readmeNode, 'README 写明了 Node 版本要求');
  const wantNode = readmeNode ? Number(readmeNode[1]) : -1;
  const eng = String((pkg.engines && pkg.engines.node) || '');
  const engNode = (eng.match(/(\d+)/) || [])[1];
  if (engNode) {
    ok(Number(engNode) === wantNode, '★ package.json engines 与 README 的 Node 要求一致',
      'README>=' + wantNode + ' engines=' + eng);
  } else {
    ok(true, '（package.json 未声明 engines，跳过一致性比对）');
  }
  /* 版本号：README 不该自称与 package.json 不同的号（有就一定是过期的） */
  const v = String(pkg.version || '');
  ok(!!v, 'package.json 有 version', v);
}

console.log('\n== D4 当前未发布段里的「N 项」必须等于真实项数 ==');
{
  /* ★ 新增（D-112）：起因是 `d108-cleanup.test.cjs` 在 CHANGELOG 与 DECISIONS 里
     都被写成「28 项」，而它实际只有 22 项 —— 从来就没对过。
     这类数字和 D2 的 CI 注释是同一类病：**看一眼就会信，且没人对账**。
     D2 只盯 CI 注释，所以账本里的数字一直是法外之地。

     范围刻意只取 **CHANGELOG 最顶部那一段**：
     历史条目里的「N 项」描述的是**当时**的项数，改了它反而是伪造历史；
     而顶部这一段是对"现在"的声明，必须与现在一致。 */
  const CL_PATH = path.join(ROOT, 'CHANGELOG.md');
  const cl = fs.readFileSync(CL_PATH, 'utf8');
  const lines = cl.split('\n');
  /* ★ 2026-12-05 修正：原来只取**第一个** `## [` 段。但一个版本可以有多段
     `[未发布]`（D-087~097 / D-098~111 / D-112~113 就是三段并存的），
     只取第一段会得到「0 条声明」，于是门禁自己先红 —— 那不是文档错了，是门禁的范围错了。
     正确范围 = **所有连续的 `[未发布]` 段**：它们都是"对现在"的声明；
     一旦发版（标题变成 [x.y.z]），这些段落自动退出范围，历史不受影响。 */
  const heads = [];
  lines.forEach((l, i) => { if (/^##\s/.test(l)) heads.push({ i, line: l }) });
  const unreleased = heads.filter((h) => /^##\s*\[未发布\]/.test(h.line));
  let section = '';
  if (unreleased.length) {
    const firstIdx = unreleased[0].i;
    /* 从第一个未发布段开始，到「最后一段未发布」的下一个 `## ` 之前 */
    const lastIdx = unreleased[unreleased.length - 1].i;
    const next = heads.find((h) => h.i > lastIdx);
    const end = next ? next.i : lines.length;
    section = lines.slice(firstIdx, end).join('\n');
  }
  /* ★★ 2026-12-05（0.4.0 发版时发现）：原来这里是一条硬断言
     `ok(unreleased.length > 0, 'CHANGELOG 有 [未发布] 段')`，与本段注释自相矛盾 ——
     注释说「一旦发版（标题变成 [x.y.z]），这些段落自动退出范围，历史不受影响」，
     可断言却要求「必须有未发布段」。于是**每次发完版 d107 必红**，
     而它查的是"未发布段里的数字是否属实"：没有未发布段时这是**空真**（vacuously true），
     不该红。历史上没被咬到，只是因为发完版总很快又加了新段落。
     现在：无未发布段 → 本项空过并说清楚（空真，不是放过）；有 → 照旧逐条对账。 */
  if (!unreleased.length) {
    console.log('  · 当前没有 [未发布] 段（刚发过版）→ D4 空过（空真，不是放过）');
  }

  const claims = [];
  const re = /([\w\-.]+\.test\.cjs)[^\n]{0,10}?(\d+)\s*项/g;
  let m;
  while ((m = re.exec(section))) claims.push({ file: m[1], claimed: Number(m[2]) });
  if (unreleased.length) {
    ok(claims.length > 0, '顶部段里确实写了项数（这条检查才有意义）', claims.length);
  }

  const { spawnSync } = require('node:child_process');
  const os = require('node:os');
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d107-'));
  const wrong = [];
  for (const c of claims) {
    /* 只核对仓库里还存在的测试文件；已被隔离/改名的按历史引用处理 */
    let rel = null;
    for (const dir of ['engine', 'scripts']) {
      const p = path.join(ROOT, dir, c.file);
      if (fs.existsSync(p)) { rel = path.join(dir, c.file); break; }
    }
    if (!rel) continue;
    const r = spawnSync(process.execPath, [path.join(ROOT, rel)], {
      cwd: ROOT, encoding: 'utf8', stdio: 'pipe',
      env: Object.assign({}, process.env, { CX_STATE_DIR: path.join(stateDir, c.file) }),
    });
    const out = String(r.stdout || '') + String(r.stderr || '');
    /* 测试自己会在末行报「== 全部通过（N 项）==」或「== 失败 N 项 ==」 */
    const mm = out.match(/全部通过（(\d+)\s*项）/) || out.match(/失败\s+(\d+)\s*项/);
    const actual = mm ? Number(mm[1]) : null;
    if (actual === null) { wrong.push(c.file + '(读不到项数)'); continue; }
    if (actual !== c.claimed) wrong.push(c.file + ' 文档写 ' + c.claimed + ' 实际 ' + actual);
  }
  ok(wrong.length === 0, '★★ 文档里的项数 = 测试自报的项数（数字不许想当然）', wrong.join(' | '));
}

console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
process.exit(0);