#!/usr/bin/env node
/* ============================================================================
 * d108-cleanup.test.cjs — 垃圾不许再长回来（D-108）
 * ============================================================================
 *
 * 【这次清理暴露的真问题不是"文件多"，是"没人挡得住"】
 *   工作区曾长期挂着 40KB 的 `.agent-teams/`，而 `release.cjs` 的脏检查里有一句
 *   **特判放行**（未跟踪的 `.agent-teams/` 与 `HANDOFF-*` 不算脏）。
 *   那句特判让垃圾可以无限期堆积 —— 因为唯一的"出口检查"主动闭眼了。
 *   所以清理本身不值钱，**挡住下一次**才值钱。
 *
 * 【这组测试锁什么】
 *   C1 .gitignore 必须覆盖已知的垃圾家族（少一个，它就会重新长出来）
 *   C2 release.cjs 不许再有"特判放行未跟踪垃圾"的代码
 *   C3 工作区不许出现已知垃圾目录
 *   C4 反向保护：清理不许过头 —— 测试依赖与门禁脚本必须还在
 *   C5 归档必须可还原（有 MANIFEST；源已不在仓库里）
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

const GITIGNORE = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
const RELEASE_SRC = fs.readFileSync(path.join(ROOT, 'scripts', 'release.cjs'), 'utf8');

console.log('== C1 .gitignore 必须覆盖已知垃圾家族 ==');
{
  /* 每条都是实际在仓库里长出来过的东西，不是假设 */
  const must = [
    ['.agent-teams/', '多智能体团队运行时状态（实测留了 40KB 数周）'],
    ['HANDOFF-*.md', '根目录交接快照（docs/ 下已有，根目录漏了）'],
    ['engine/.state/', '诊断快照 + events.ndjson（1.3MB）'],
    ['.local-login/', '登录页/二维码截图'],
    ['.local-run/', '本地运行产物'],
    ['scripts/_archive/', '一次性探针'],
    ['scripts/.migration/', '拆分迁移源'],
  ];
  for (const [pat, why] of must) {
    /* 允许写法差异（末尾斜杠、路径前缀），只要求"这条规则出现在文件里" */
    const bare = pat.replace(/\/$/, '');
    const found = GITIGNORE.split('\n').some((line) => {
      const t = line.trim();
      if (!t || t.startsWith('#')) return false;
      return t === pat || t === bare || t === bare + '/';
    });
    ok(found, '★ .gitignore 覆盖 ' + pat, why);
  }
}

console.log('\n== C2 release.cjs 不许特判放行未跟踪垃圾 ==');
{
  /* 原代码：filter((l) => l.trim() && !/^\?\?\s+(\.agent-teams\/|HANDOFF-)/.test(l)) */
  ok(!/\.agent-teams\\?\//.test(RELEASE_SRC) || RELEASE_SRC.indexOf('D-108') >= 0,
    '★ release.cjs 里不再用 .agent-teams 做放行特判');
  /* 更直接的判据：dirty 的 filter 不许包含"排除未跟踪"的正则 */
  const dirtyLine = (RELEASE_SRC.match(/const dirty = .*$/m) || [''])[0];
  ok(dirtyLine.indexOf('HANDOFF') < 0 && dirtyLine.indexOf('agent-teams') < 0,
    '★★ 「工作区干净」的判据里不许出现任何放行白名单', dirtyLine.trim().slice(0, 100));
  ok(/filter\(\(l\) => l\.trim\(\)\)/.test(dirtyLine),
    '★ 判据就是"有没有非空行"（干净就是干净，不做例外）');
}

console.log('\n== C3 已知垃圾目录不许进版本库 ==');
{
  /* ★ 第一版这里断言的是「目录不存在」。那是错的：
     `engine/.state` 是**可再生运行产物**，跑一次测试/自测就又会出现 ——
     断言它不存在，等于要求产品不许写自己的输出。
     真正的不变式是「不许被 git 跟踪」（否则打包/发布时会被带走）。
     存在与否无所谓，进不进版本库才有所谓。 */
  const { execFileSync } = require('node:child_process');
  let tracked = '';
  try {
    tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  } catch (_) { tracked = ''; }
  const junk = ['.agent-teams/', 'engine/.state/', '.local-login/', '.local-run/', 'engine/.login/', 'scripts/_archive/', 'scripts/.migration/'];
  const trackedJunk = tracked.split('\n').filter((l) => junk.some((j) => l.startsWith(j)));
  ok(trackedJunk.length === 0, '★★ 已知垃圾目录里没有任何文件被 git 跟踪', trackedJunk.slice(0, 5).join(','));
  /* 清理后这些目录可能被运行重新创建（正常），但 C1 保证它们被 ignore */
  const existe = junk.filter((j) => fs.existsSync(path.join(ROOT, j)));
  console.log('    （磁盘上当前存在 ' + existe.length + ' 个运行产物目录；被 .gitignore 覆盖即算合格）');
}

console.log('\n== C4 反向保护：清理不许过头 ==');
{
  /* 这些都是"删了会当场坏事"的东西，必须还在 */
  const must = [
    ['engine/fixtures', '测试夹具（contract-fixture.test.cjs 依赖）'],
    ['scripts/verify-injectable.cjs', '改探针后必跑的门禁'],
    ['scripts/release.cjs', '发布脚本本身'],
    ['scripts/audit-publish.cjs', '发布物泄漏审计'],
    ['scripts/run-all-tests.cjs', '全量测试入口'],
    ['engine/src/core/redact.js', '落盘脱敏（D-106）'],
    ['docs/DECISIONS.md', '决策账本'],
  ];
  for (const [rel, why] of must) {
    ok(fs.existsSync(path.join(ROOT, rel)), '★ 仍在：' + rel, why);
  }
  /* dev.cmd 等是主人本机常用工具（且被 gitignore），测试环境可能没有，
     所以只在存在时提示、不作为失败项 —— 但绝不能由清理脚本删除。 */
  const tools = ['dev.cmd', 'start-login.cmd'];
  const present = tools.filter((t) => fs.existsSync(path.join(ROOT, t)));
  console.log('    （本机工具 ' + tools.join(' / ') + ' 存在 ' + present.length + ' 个；gitignored，不入库）');
}

console.log('\n== C5 归档必须可还原 ==');
{
  const ARCH = 'E:\\07_Archives\\_待删除_20261204';
  if (!fs.existsSync(ARCH)) {
    console.log('    （归档盘不在本机，跳过 C5 —— 这是外部依赖，不作为失败项）');
  } else {
    const mf = path.join(ARCH, '_MANIFEST.json');
    ok(fs.existsSync(mf), '★ 归档里有 _MANIFEST.json（能按 rel 反向搬回）');
    if (fs.existsSync(mf)) {
      let j = null;
      try { j = JSON.parse(fs.readFileSync(mf, 'utf8')); } catch (_) { /* ignore */ }
      ok(!!j && Array.isArray(j.items) && j.items.length > 0, '★ 清单里有条目', j && j.items && j.items.length);
      const bad = (j && j.items || []).filter((it) => !it.rel || !it.why);
      ok(bad.length === 0, '★★ 每条都写了「为什么可以删」（不是"看着没用"）', bad.map((b) => b.rel).join(','));
      /* ★ 这里原来断言「清单里的路径已不在磁盘上」。同样是错的：
         运行产物会被重新创建（engine/.state 跑一次就有）。
         要守的是「它们没有回到版本库」。 */
      const { execFileSync } = require('node:child_process');
      let trackedNow = '';
      try { trackedNow = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }); } catch (_) { trackedNow = ''; }
      const back = (j && j.items || []).filter((it) => {
        const norm = String(it.rel).replace(/\\/g, '/') + '/';
        return trackedNow.split('\n').some((l) => l.startsWith(norm));
      });
      ok(back.length === 0, '★ 被隔离的路径没有回到版本库（没搬一半就报成功）', back.map((x) => x.rel).join(','));
    }
  }
}

console.log('\n== C6 反向：归档区里每一件都必须登记在案 ==');
{
  /* ★ 这条是补出来的，起因是一次真失误：
     2026-12-04 21:18 有人（就是我）把两个临时文件搬进归档区的 `_本轮临时文件/`，
     却没往 _MANIFEST.json 里补一条。C5 全部通过 —— 因为它只查「清单里的路径
     回没回到仓库」，从来不查反方向「归档区里有没有清单外的孤儿」。
     一件进了隔离区却没登记的东西，是**不可还原**的：没人知道它为什么在那、
     能不能删。这正是 D-108 要治的病（"没人挡得住"），只不过这次长在了清单自己身上。 */
  const ARCH = 'E:\\07_Archives\\_待删除_20261204';
  if (!fs.existsSync(ARCH)) {
    console.log('    （归档盘不在本机，跳过 C6 —— 外部依赖，不作为失败项）');
  } else {
    let j = null;
    try { j = JSON.parse(fs.readFileSync(path.join(ARCH, '_MANIFEST.json'), 'utf8')); } catch (_) { /* ignore */ }
    const norm = (s) => String(s || '').replace(/\\/g, '/').replace(/\/+$/, '');
    const registered = new Set(((j && j.items) || []).map((it) => norm(it.rel)));
    /* 归档区按**原仓库路径结构**摆放，所以顶层出现的 `engine/` `scripts/` 是容器
       （里面才装着 engine\.state / scripts\_archive 这些真正的隔离项），不是孤儿。
       C6 第一版没区分容器与孤儿，把它们当成孤儿报了红 —— 门禁自己先错了一次。
       判据：一个顶层名要么自己被登记，要么是某条已登记 rel 的路径前缀。
       ★ 2026-12-05 第二次修正：这个归档目录是**共用**的。另一个会话清理
       `E:\02_Knowledge\Courses` 时也往这儿放了一批（自带 `_还原说明.md` + 独立清单），
       被 C6 当成孤儿报了红。真正的判据不是「必须登记在我们这份清单里」，而是
       **「必须可还原」** —— 自带还原文档的批次是合格的，它有自己的出处与依据。 */
    const isAncestorOfRegistered = (name) => {
      const p = norm(name) + '/';
      return Array.from(registered).some((r) => r.startsWith(p));
    };
    const SELF_DOC = /^_(还原说明|MANIFEST|RESTORE)[^/]*\.(md|json|txt)$/i;
    const hasOwnRestoreDoc = (dir) => {
      try {
        return fs.readdirSync(dir).some((n) => SELF_DOC.test(n));
      } catch (_) { return false; }
    };
    const ents = fs.readdirSync(ARCH).filter((n) => n !== '_MANIFEST.json');
    const orphans = ents.filter((n) => {
      const full = path.join(ARCH, n);
      if (registered.has(norm(n))) return false;
      if (isAncestorOfRegistered(n)) return false;
      /* 自带还原说明 = 可还原，不算孤儿（但要在日志里说清楚，别让它变成隐形） */
      try { if (fs.statSync(full).isDirectory() && hasOwnRestoreDoc(full)) return false; } catch (_) { /* ignore */ }
      return true;
    });
    ok(orphans.length === 0, '★★ 归档区没有既没登记、又没有还原说明的孤儿', orphans.join(','));
    const selfDoc = ents.filter((n) => {
      const full = path.join(ARCH, n);
      try { return !registered.has(norm(n)) && fs.statSync(full).isDirectory() && hasOwnRestoreDoc(full); } catch (_) { return false }
    });
    if (selfDoc.length) console.log('    （自带还原说明、不在本清单里的批次：' + selfDoc.join(', ') + '）');

    /* 反方向也补上：登记里写着"几个文件"，就必须真的有那么几个 ——
       文件数对不上说明搬了一半，或者被谁动过。清单是给人还原用的，数字假了就没用。 */
    const mismatch = ((j && j.items) || []).filter((it) => {
      const p = path.join(ARCH, String(it.rel).replace(/\\/g, path.sep));
      if (!fs.existsSync(p)) return true;
      let n = 0;
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          if (e.isDirectory()) walk(path.join(d, e.name));
          else n += 1;
        }
      };
      const st = fs.statSync(p);
      if (st.isDirectory()) { try { walk(p); } catch (_) { return true; } } else { n = 1; }
      return n !== Number(it.files);
    });
    ok(mismatch.length === 0, '★ 清单登记的件数 = 归档区实际件数（防"搬一半报成功"）',
      mismatch.map((x) => x.rel + ':' + x.files).join(','));
  }
}

console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
process.exit(0);
