#!/usr/bin/env node
/* ============================================================================
 * d090-home.test.cjs — 状态目录不许可再落到 `\tmp\cx-learn`（D-090）
 * ============================================================================
 *
 * 【真机证据（2026-12-04 实测）】
 *   /status 返回  "home":"\\tmp\\cx-learn"     "browserRoot":"\\tmp\\cx-learn\\browsers"
 *   磁盘上真有一个 C:\tmp\cx-learn\run.log（1.49 MB），而 %USERPROFILE%\.dsh\cx-learn 是空的。
 *   根因就是 index.js 的 `process.env.DSH_HOME || process.env.HOME || '/tmp'`：
 *   Windows 没有 HOME，落到 '/tmp'，join 之后是不带盘符的 `\tmp\cx-learn`。
 *
 * 【这组测试锁什么】
 *   1. 解析顺序：CX_DSH_HOME → DSH_HOME → %USERPROFILE%\.dsh / $HOME/.dsh → <tmpdir>/.dsh
 *   2. 任何情况下都不许返回 '/' 或 '' 这类会让状态跑到根目录的值
 *   3. 旧目录数据搬迁：**复制**（源文件必须还在）、幂等、不覆盖更新的目标文件
 *   4. /status 里能看到 home 的来源（路径错了必须看得见，这次事故就是"看不见"）
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const pass = [];
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass.push(name); console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function eq(a, b, name) { ok(a === b, name, '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b)); }

/* DSH_HOME 与 CX_DSH_HOME 指到同一个临时目录 → 新旧口径相同，导入时不会去搬真实数据 */
const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d090-'));
process.env.CX_DSH_HOME = TMP_HOME;
process.env.DSH_HOME = TMP_HOME;
process.env.CX_INJECT_MINIMAL = '1';
process.env.CX_BROWSER_STATE_FILE = path.join(TMP_HOME, 'browser.json');

(async () => {
  const mod = await import(pathToFileURL(path.join(__dirname, '..', 'index.js')).href);
  const resolveDshHome = mod.resolveDshHome;
  const copyStateFiles = mod.copyStateFiles;

  console.log('\n== H1 解析顺序 ==');
  {
    ok(typeof resolveDshHome === 'function', '导出了 resolveDshHome()');
    eq(resolveDshHome({ CX_DSH_HOME: 'D:\\x', DSH_HOME: 'C:\\a' }), 'D:\\x', '★ CX_DSH_HOME 最高优先');
    eq(resolveDshHome({ DSH_HOME: 'C:\\a' }), 'C:\\a', 'DSH_HOME 次之（fnOS 生产靠它）');
    eq(resolveDshHome({ USERPROFILE: 'C:\\Users\\rem' }), path.join('C:\\Users\\rem', '.dsh'), '★ Windows 无 DSH_HOME → %USERPROFILE%\\.dsh');
    eq(resolveDshHome({ HOME: '/home/u' }), path.join('/home/u', '.dsh'), 'POSIX → $HOME/.dsh');
    eq(resolveDshHome({ USERPROFILE: 'C:\\Users\\rem', HOME: '/home/u' }), path.join('C:\\Users\\rem', '.dsh'), 'USERPROFILE 先于 HOME（Windows 上 HOME 常是错的）');
    const bare = resolveDshHome({});
    ok(path.isAbsolute(bare), '★ 没有任何环境变量时也必须返回**绝对路径**（' + bare + '）');
    eq(path.basename(bare), '.dsh', '兜底是 <tmpdir>/.dsh');
    eq(path.dirname(bare), os.tmpdir(), '兜底落在系统临时目录，不是驱动器根');
    ok(!/^[\\/]tmp[\\/]?$/.test(bare), '★ 不再返回裸 /tmp');
  }

  console.log('\n== H2 真实进程：模块加载时的 STATE 来自 CX_DSH_HOME ==');
  {
    eq(mod.HOME_SOURCE, 'CX_DSH_HOME', 'HOME_SOURCE 报出实际来源');
    eq(mod.LEGACY_STATE, path.join(TMP_HOME, 'cx-learn'), '新旧口径相同时 LEGACY_STATE 与 STATE 一致（不会误搬）');
  }

  console.log('\n== H3 搬迁：只复制，源文件必须还在 ==');
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d090-mig-'));
    const from = path.join(root, 'legacy');
    const to = path.join(root, 'fresh');
    fs.mkdirSync(from, { recursive: true });
    fs.writeFileSync(path.join(from, 'config.json'), '{"maxSections":7}');
    fs.writeFileSync(path.join(from, 'state.json'), '{"pid":123}');
    fs.mkdirSync(path.join(from, '.login'), { recursive: true });
    fs.writeFileSync(path.join(from, '.login', 'latest.png'), 'PNG');
    fs.writeFileSync(path.join(from, 'run.log'), 'old log');

    const r = copyStateFiles(from, to);
    eq(r.migrated, true, '搬迁发生了');
    ok(r.copied.indexOf('config.json') >= 0, 'config.json 被复制');
    ok(r.copied.indexOf('.login/') >= 0, '.login/ 目录被复制');
    eq(fs.readFileSync(path.join(to, 'config.json'), 'utf8'), '{"maxSections":7}', '内容一致');
    ok(fs.existsSync(path.join(to, '.login', 'latest.png')), '登录截图跟着走（不用重新扫码）');
    ok(fs.existsSync(path.join(to, 'migrated-from.json')), '★ 留下搬迁记录（可回溯）');
    ok(fs.existsSync(path.join(from, 'config.json')), '★★ 源文件仍在（红线：不删任何文件）');
    ok(fs.existsSync(path.join(from, '.login', 'latest.png')), '★★ 源目录里的截图也仍在');

    /* 幂等：再搬一次不报错、不重复写 */
    const r2 = copyStateFiles(from, to);
    ok(r2.migrated === true || r2.migrated === false, '重复搬迁不抛异常');
    ok(fs.existsSync(path.join(to, 'config.json')), '重复搬迁后目标文件仍在');

    /* 目标更新 → 不许用旧的覆盖 */
    const future = new Date(Date.now() + 60000);
    const cfgTo = path.join(to, 'config.json');
    fs.writeFileSync(cfgTo, '{"maxSections":99}');
    fs.utimesSync(cfgTo, future, future);
    const r3 = copyStateFiles(from, to);
    eq(fs.readFileSync(cfgTo, 'utf8'), '{"maxSections":99}', '★ 目标比源新时不许覆盖（不把新版配置冲掉）');
    ok(r3.copied.some((x) => x.indexOf('config.json(skip:newer)') === 0), '并把「跳过」的原因记下来');

    /* 边界 */
    eq(copyStateFiles(to, to).reason, 'same-dir', '同目录 → same-dir，什么都不做');
    eq(copyStateFiles(path.join(root, 'nope'), to).reason, 'no-legacy', '旧目录不存在 → no-legacy，不报错');
    eq(copyStateFiles('', to).reason, 'bad-args', '空参数 → bad-args，不抛异常');

    fs.rmSync(root, { recursive: true, force: true });
  }

  console.log('\n== H4 /status 必须报出 home 的来源（这次事故就是"看不见"）==');
  {
    ok(typeof mod.apply === 'function', '插件导出 apply()（可直接挂到宿主）');
    const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
    ok(/homeSource:\s*HOME_SOURCE/.test(src), '★ /status 暴露 homeSource');
    ok(/legacyHome:\s*LEGACY_STATE !== STATE \? LEGACY_STATE : null/.test(src), '/status 暴露 legacyHome');
    ok(/migration:\s*_legacyMigration/.test(src), '/status 暴露搬迁结果');
    ok(/resolveDshHome\(process\.env\)/.test(src), 'STATE 由 resolveDshHome 统一算出（只有一处口径）');
    ok(!/const DSH_HOME = process\.env\.DSH_HOME \|\| process\.env\.HOME \|\| '\/tmp'/.test(src), '★ 那个 \'/tmp\' 兜底已经删掉');
    ok(!/const STATE = join\(process\.env/.test(src), 'STATE 不再直接从环境变量拼（只能经 resolveDshHome）');
  }

  console.log('\n' + (fails.length ? '== 失败 ' + fails.length + ' 项 ==' : '== 全部通过（' + pass.length + ' 项）=='));
  try { fs.rmSync(TMP_HOME, { recursive: true, force: true }); } catch { /* ignore */ }
  if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('测试自身异常:', (e && e.stack) || e); process.exit(1); });
