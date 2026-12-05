#!/usr/bin/env node
/* ============================================================================
 * d084-destructive.test.cjs —— D-084 破坏测试（hostile input / 环境故障 / 幂等）
 * ============================================================================
 * 目的：不是「跑通一遍」，而是**按最坏情况打**：
 *   1. 垃圾输入（null / 非数组 / 抛异常的取值器 / 10k 节点）
 *   2. 环境故障（diagnostics 路径被普通文件占住 / 状态目录写不进）
 *   3. 幂等与去重（100 次调用只落 1 张；unknown cardid 不无限膨胀）
 *   4. 路径注入（cardid 里带 ../ 不许把文件写到目录外）
 *   5. 停机/清理路径（profile 删不掉 → 必须落标记，不许悄悄放弃）
 *
 * 安全：全程在**本进程私有的临时根**里跑 —— 在 require 之前把 TEMP/TMP 指过去，
 * 于是 engine 的 EPHEMERAL_ROOT 落在沙盒内，绝不碰真实的 %TEMP%\cx-learn-ephemeral。
 *
 * 用法：node engine/d084-destructive.test.cjs
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/* ---------- 沙盒：先改 TEMP/TMP，再 require（os.tmpdir() 不缓存，已验证）---------- */
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d084d-'));
process.env.TEMP = SANDBOX;
process.env.TMP = SANDBOX;
process.env.CX_STATE_DIR = path.join(SANDBOX, 'state');
/* 把退避压到 1ms：这条用例要的是「重试 + 落标记」，不是等 20 秒 */
process.env.CX_PURGE_RETRY_DELAYS = '1,1,1';

const E = require(path.join(__dirname, 'chaoxing-autolearn.js'));

let pass = 0;
const fails = [];
const skips = [];
function ok(cond, name, extra) {
  if (cond) { pass += 1; console.log('  \u2713 ' + name); }
  else { fails.push(name); console.log('  \u2717 ' + name + (extra === undefined ? '' : '  (' + extra + ')')); }
}
function skip(name) { skips.push(name); console.log('  \u2014 跳过：' + name); }

const cfg = E.mergeConfig(E.CONFIG, {
  humanize: { clickDelayMs: [1, 1], sectionCooldownMs: [1, 1], quizThinkMs: [1, 1], longPauseEveryOps: [99, 99], longPauseMs: [1, 1], pollMs: [1, 1] },
});
E.humanize.configure(cfg.humanize);

function fakeAdapter(over) {
  const a = {
    engine: 'fake', clicks: [], url: 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=900',
    async navigate(u) { this.url = u; }, async getCurrentUrl() { return this.url; },
    async ensureBrowser() { return {}; },
    async getFrameDocuments() { return [{ frameId: 'top', url: this.url, isTop: true }]; },
    async evalInFrame() { return null; },
    async click() { return { mode: 'fake' }; }, async jsClick() { return { ok: true }; },
    async getText() { return ''; }, async getAllCookies() { return null; },
    async screenshot() { return ''; }, async screenshotClip() { return ''; },
  };
  return Object.assign(a, over || {});
}

const DIAG = path.join(process.env.CX_STATE_DIR, 'diagnostics');
function diagFiles() {
  try { return fs.readdirSync(DIAG).filter((f) => f.endsWith('.json')); } catch { return []; }
}
function resetDiag() {
  try { fs.rmSync(DIAG, { recursive: true, force: true }); } catch (_) { /* ignore */ }
}
function mkMachine(over) {
  const m = new E.LearnMachine(fakeAdapter(), cfg);
  m._currentTitle = '1.1 课件和素材';
  m._currentChapterIdValue = '900';
  m._cardsFrameInfo = () => ({ frameId: 'cards', num: 2 });
  m._lastCardDom = { attach: 1, nodes: [{ d: 0, tag: 'div', cls: 'ans-attach-ct', mod: '' }] };
  m._lastInventory = { at: Date.now(), tasks: [{ kind: 'document', finished: false, label: '' }] };
  Object.assign(m, over || {});
  return m;
}
const COL = { key: '900', state: 'multi', total: 2, cards: [{ num: 1, cardid: '111' }, { num: 2, cardid: '1266882041' }], title: '1.1 课件和素材' };

(async () => {
  /* ================================================================ D1 */
  console.log('== D1. 垃圾输入不许把主流程打崩 ==');
  {
    resetDiag();
    const cases = [
      ['col=null', () => mkMachine()._captureCardSnapshot(null, null, 'x1')],
      ['col.cards 不是数组', () => mkMachine()._captureCardSnapshot(null, { cards: 'nope' }, 'x2')],
      ['col.cards=[null]', () => mkMachine()._captureCardSnapshot(null, { cards: [null] }, 'x3')],
      ['_cardsFrameInfo 抛异常', () => mkMachine({ _cardsFrameInfo: () => { throw new Error('boom'); } })._captureCardSnapshot(null, COL, 'x4')],
      ['cardDom=null', () => mkMachine({ _lastCardDom: null })._captureCardSnapshot(null, COL, 'x5')],
      ['_lastInventory=null', () => mkMachine({ _lastInventory: null })._captureCardSnapshot(null, COL, 'x6')],
    ];
    for (const [name, fn] of cases) {
      let threw = null;
      try { fn(); } catch (e) { threw = String((e && e.message) || e); }
      ok(threw === null, '★ ' + name + ' → 不抛异常', threw);
    }
    /* 对象型 cardid：JSON 序列化不得炸 */
    let threw2 = null;
    try {
      const m = mkMachine({ _cardsFrameInfo: () => ({ num: 2 }) });
      m._cardSnapKeys = new Set();
      m._captureCardSnapshot(null, { cards: [{ num: 2, cardid: { evil: true } }] }, 'x7');
    } catch (e) { threw2 = String((e && e.message) || e); }
    ok(threw2 === null, '★ cardid 是对象 → 不抛异常（String() 兜住）', threw2);
  }

  /* ================================================================ D2 */
  console.log('== D2. cardid 路径注入：文件只能落在 diagnostics 里 ==');
  {
    resetDiag();
    const m = mkMachine({ _cardsFrameInfo: () => ({ num: 9 }) });
    m._cardSnapKeys = new Set();
    const evil = '../../../../pwned-' + Date.now();
    const p = m._captureCardSnapshot(null, { cards: [{ num: 9, cardid: evil }] }, 'traversal');
    ok(!!p, '★ 仍然落盘（不因恶意 cardid 静默失败）');
    const real = path.resolve(p);
    ok(real.startsWith(path.resolve(DIAG) + path.sep), '★ 路径没被 cardid 带出去（' + real + '）');
    ok(!fs.existsSync(path.join(SANDBOX, 'pwned-' + Date.now())), '沙盒根下没有逃逸文件');
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    ok(String(j.cardid).indexOf('../') >= 0, 'cardid 只作为**数据**保留（最多截断到 64 字符）');
    ok(String(j.cardid).length <= 64, 'cardid 写入时被截断到 64（实际 ' + String(j.cardid).length + '）');
  }

  /* ================================================================ D3 */
  console.log('== D3. 磁盘不可写：报 WARN 但不阻断，且恢复后能继续工作 ==');
  {
    resetDiag();
    /* 用「同名普通文件占住 diagnostics」制造真实的 mkdir EEXIST/ENOTDIR */
    fs.mkdirSync(path.dirname(DIAG), { recursive: true });
    fs.writeFileSync(DIAG, 'not-a-dir', 'utf8');
    const m = mkMachine();
    m._cardSnapKeys = new Set();
    let threw = null;
    let p = null;
    const before = (JSON.stringify(E.logger.tail(200)).match(/卡片结构快照保存失败/g) || []).length;
    try { p = m._captureCardSnapshot(null, COL, 'blocked'); } catch (e) { threw = String((e && e.message) || e); }
    const after = (JSON.stringify(E.logger.tail(200)).match(/卡片结构快照保存失败/g) || []).length;
    ok(threw === null, '★ 写盘失败不抛给调用方', threw);
    ok(p === '', '返回空串表示「这次没采到」（实际 ' + JSON.stringify(p) + '）');
    ok(after === before + 1, '★ 打了 1 条 WARN 日志（' + before + ' → ' + after + '）');
    ok(m._cardSnapKeys.has('1266882041'), '失败也记账（不无限重试同一张卡）');

    /* 恢复：删掉占位文件后必须重新可用 */
    fs.rmSync(DIAG, { force: true });
    const p2 = m._captureCardSnapshot(null, COL, 'recovered');
    ok(p2 === '', '同一 cardid 已记账 → 恢复后也不重复落盘');
    m._cardSnapKeys = new Set();
    const p3 = m._captureCardSnapshot(null, COL, 'recovered2');
    ok(!!p3 && fs.existsSync(p3), '★ 环境恢复 + 清账后重新落盘成功');
  }

  /* ================================================================ D4 */
  console.log('== D4. 幂等 / 不膨胀：狂调 100 次只落 1 张 ==');
  {
    resetDiag();
    const m = mkMachine();
    m._cardSnapKeys = new Set();
    for (let i = 0; i < 100; i += 1) m._captureCardSnapshot(null, COL, 'spam');
    ok(diagFiles().length === 1, '★ 100 次挂载 → 1 个文件（实际 ' + diagFiles().length + '）');
    ok(m._cardSnapKeys.size === 1, '_cardSnapKeys 只有 1 项（实际 ' + m._cardSnapKeys.size + '）');

    /* 没有 cards frame（读不到 num）→ cardid='unknown'，也必须只落 1 张 */
    resetDiag();
    const m2 = mkMachine({ _cardsFrameInfo: () => null });
    for (let i = 0; i < 50; i += 1) m2._captureCardSnapshot(null, null, 'noframe');
    ok(diagFiles().length === 1, '★ 读不到卡号时也只落 1 张（实际 ' + diagFiles().length + '）');
    ok(m2._cardSnapKeys.size === 1, 'unknown 不会每次生成新 key（实际 ' + m2._cardSnapKeys.size + '）');
  }

  /* ================================================================ D5 */
  console.log('== D5. 清单就绪前 / 就绪后：允许两张，但必须都能读 ==');
  {
    resetDiag();
    /* 阶段一：卡片清单还没采到（cards 为空）→ cardid 退化为 num2 */
    const m = mkMachine();
    m._cardSnapKeys = new Set();
    const p1 = m._captureCardSnapshot(null, { cards: [] }, 'card_mounted');
    ok(!!p1, '★ 清单未就绪也落盘（老页面/单卡页靠这个拿样本）');
    const j1 = JSON.parse(fs.readFileSync(p1, 'utf8'));
    ok(j1.cardid === 'num2', '退化 key = num2（实际 ' + j1.cardid + '）');
    ok(j1.cardsTotal === 0, 'cardsTotal=0（如实记录清单还没采到）');
    ok(!!j1.cardDom, '仍然带 cardDom');

    /* 阶段二：清单就绪 → 同一张卡用真 cardid 再落一张 */
    const p2 = m._captureCardSnapshot(null, COL, 'card_mounted');
    ok(!!p2 && p2 !== p1, '★ 清单就绪后再落一张（不同 key）');
    const j2 = JSON.parse(fs.readFileSync(p2, 'utf8'));
    ok(j2.cardid === '1266882041', '真 cardid 落盘（实际 ' + j2.cardid + '）');
    ok(j2.cardsTotal === 2, 'cardsTotal=2');

    /* 语义锁：这是**故意**的两张，不是重复写盘。谁把它"修成一张"，这条就红。 */
    ok(diagFiles().length === 2,
      '★ 允许且仅有 2 张（num2 + 真 cardid）—— 这是设计，不是 bug（实际 ' + diagFiles().length + '）');
    ok(diagFiles().every((f) => {
      try { JSON.parse(fs.readFileSync(path.join(DIAG, f), 'utf8')); return true; } catch { return false; }
    }), '两张都是合法 JSON（不会留下半截文件）');
  }

  /* ================================================================ D5b */
  console.log('== D5b. 同毫秒两张不同卡：文件名必须唯一（不许静默覆盖）==');
  {
    resetDiag();
    /* 不靠时序碰运气 —— 直接把 Date.toISOString 钉死在同一毫秒，
       强制两次写入落在同一个时间戳上。原实现（文件名只有 时间戳+why）
       在这里必然只剩 1 个文件，而那意味着**丢了一张卡的样本**。 */
    const RealDate = Date;
    const frozen = '2026-12-02T10:00:00.000Z';
    class FrozenDate extends RealDate {
      constructor(...a) { super(...(a.length ? a : [frozen])); }
      static now() { return new RealDate(frozen).getTime(); }
      toISOString() { return frozen; }
    }
    global.Date = FrozenDate;
    let m = null;
    let p1 = ''; let p2 = '';
    try {
      m = mkMachine();
      m._cardSnapKeys = new Set();
      p1 = m._captureCardSnapshot(null, { cards: [] }, 'card_mounted');            /* num2 */
      p2 = m._captureCardSnapshot(null, COL, 'card_mounted');                       /* 真 cardid */
    } finally {
      global.Date = RealDate;
    }
    ok(!!p1 && !!p2, '两次都落盘（p1=' + !!p1 + ' p2=' + !!p2 + '）');
    ok(p1 !== p2, '★ ★ 同一毫秒下两个文件的路径不同（实际 ' + (p1 === p2 ? '相同 → 已覆盖' : '不同') + '）');
    ok(diagFiles().length === 2, '★ ★ 磁盘上确实是 2 个文件（实际 ' + diagFiles().length + '）');
    const ids = diagFiles().map((f) => {
      try { return JSON.parse(fs.readFileSync(path.join(DIAG, f), 'utf8')).cardid; } catch { return '?'; }
    }).sort();
    ok(ids.join(',') === '1266882041,num2', '两张样本都在、没被覆盖（' + ids.join(',') + '）');
  }

  /* ================================================================ D6 */
  console.log('== D6. 巨型 DOM / 环形引用 ==');
  {
    resetDiag();
    const nodes = [];
    for (let i = 0; i < 10000; i += 1) nodes.push({ d: i % 5, tag: i % 3 ? 'div' : 'iframe', cls: 'c' + (i % 7), mod: '' });
    const m = mkMachine({ _lastCardDom: { attach: 1, nodes } });
    let threw = null;
    let p = null;
    const t0 = Date.now();
    try { p = m._captureCardSnapshot(null, COL, 'huge'); } catch (e) { threw = String((e && e.message) || e); }
    const ms = Date.now() - t0;
    ok(threw === null && !!p, '★ 1 万节点不抛、能落盘');
    ok(ms < 3000, '耗时可接受（' + ms + 'ms）');
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    ok(j.cardDom.nodes.length === 10000, '节点没被截断（' + j.cardDom.nodes.length + '）');

    /* 环形 cardDom：JSON.stringify 会抛 TypeError → 必须被 catch 住 */
    resetDiag();
    const ring = { attach: 1, nodes: [{ d: 0, tag: 'div' }] };
    ring.self = ring;
    const m2 = mkMachine({ _lastCardDom: ring });
    let threw2 = null;
    try { m2._captureCardSnapshot(null, COL, 'ring'); } catch (e) { threw2 = String((e && e.message) || e); }
    ok(threw2 === null, '★ 环形引用被 catch 住（不把主流程带崩）', threw2);
  }

  /* ================================================================ D7 */
  console.log('== D7. _resumeInfo / _noteQuizDecision 的垃圾状态 ==');
  {
    const bad = [
      ['toc 缺失', {}],
      ['items 不是数组', { toc: { items: 'nope' } }],
      ['items 含 null', { toc: { items: [null, undefined, { done: true }] } }],
      ['toc 是 null', { toc: null }],
    ];
    for (const [name, st] of bad) {
      const m = new E.LearnMachine(fakeAdapter(), cfg);
      m._lastState = st;
      m._lastCurIdx = 12;
      let r = null; let threw = null;
      try { r = m._resumeInfo(); } catch (e) { threw = String((e && e.message) || e); }
      ok(threw === null, '★ _resumeInfo(' + name + ') 不抛');
      ok(r && typeof r === 'object', '  └ 仍返回对象（' + name + '）');
    }
    /* 超长目录：2000 项 */
    const m2 = new E.LearnMachine(fakeAdapter(), cfg);
    m2._lastState = { toc: { items: Array.from({ length: 2000 }, (_, i) => ({ i, done: i % 2 === 0, current: i === 1999 })) } };
    m2._lastCurIdx = 1999;
    const t0 = Date.now();
    const r2 = m2._resumeInfo();
    ok(Date.now() - t0 < 500, '★ 2000 项目录仍在 500ms 内（' + (Date.now() - t0) + 'ms）');
    ok(r2.index === 2000 && r2.total === 2000, 'index/total 正确（' + r2.index + '/' + r2.total + '）');
    ok(r2.tocDone === 1000 && r2.tocRemaining === 1000, 'tocDone/tocRemaining 对半（' + r2.tocDone + '/' + r2.tocRemaining + '）');

    /* _noteQuizDecision 对 null / 抛异常的 st */
    const m3 = new E.LearnMachine(fakeAdapter(), cfg);
    let threw3 = null;
    try { m3._noteQuizDecision(null); } catch (e) { threw3 = String((e && e.message) || e); }
    ok(threw3 === null, '★ _noteQuizDecision(null) 不抛', threw3);
    const st4 = { get toc() { throw new Error('hostile getter'); } };
    let threw4 = null;
    try { m3._noteQuizDecision(st4); } catch (e) { threw4 = String((e && e.message) || e); }
    ok(threw4 === null, '★ 恶意 getter 不抛', threw4);
  }

  /* ================================================================ D7 */
  console.log('== D8. 清理路径：删除失败必须落标记（不许悄悄放弃）==');
  {
    const EPHE_ROOT = path.dirname(E.EPHEMERAL_DIR);
    ok(EPHE_ROOT.indexOf(SANDBOX) === 0,
      '★ 沙盒生效：临时 profile 根在本进程私有目录（' + EPHE_ROOT + '）');

    const markerPath = path.join(process.env.CX_STATE_DIR, 'purge-pending.json');

    /* 7.1 正常：目录不存在也必须返回 true（force:true 幂等） */
    try { fs.rmSync(E.EPHEMERAL_DIR, { recursive: true, force: true }); } catch (_) {}
    const r1 = E.cleanupEphemeralProfile();
    ok(r1 === true, '★ 目录原本不存在 → 仍返回 true（幂等，实际 ' + String(r1) + '）');

    /* 7.2 失败：直接注入 EPERM。
       先试过「打开的文件句柄占住目录」，实测**兜不住**：Node 的 openSync 带
       FILE_SHARE_DELETE，Windows 上照样删得掉 → 测出来是假绿。
       「父路径是文件」也不可用：rm 报 ENOENT，而 force:true 把 ENOENT 吞成成功。
       所以这里显式替换 fs.rmSync（与模块内 require 到的是同一个对象），
       注入确定的 EPERM，验证的是**失败分支的行为**本身。 */
    try { fs.rmSync(EPHE_ROOT, { recursive: true, force: true }); } catch (_) {}
    fs.mkdirSync(E.EPHEMERAL_DIR, { recursive: true });
    fs.writeFileSync(path.join(E.EPHEMERAL_DIR, 'lock.txt'), 'locked', 'utf8');

    const realRm = fs.rmSync;
    let injected = 0;
    fs.rmSync = () => {
      injected += 1;
      const e = new Error('EPERM: operation not permitted, rmdir ' + E.EPHEMERAL_DIR);
      e.code = 'EPERM';
      throw e;
    };

    let threw = null;
    let r2 = null;
    const t0 = Date.now();
    try { r2 = E.cleanupEphemeralProfile(); } catch (e) { threw = String((e && e.message) || e); }
    const ms = Date.now() - t0;
    fs.rmSync = realRm;

    ok(threw === null, '★ 删除失败不抛给调用方', threw);
    ok(r2 === false, '★ ★ 返回 false（调用方能据此判断，实际 ' + String(r2) + '）');
    ok(injected >= 2, '★ 确实重试了多次（注入 ' + injected + ' 次，退避生效）');
    ok(ms < 2000, '★ 退避被 env 压到毫秒级（' + ms + 'ms），没把进程拖死');
    ok(fs.existsSync(markerPath), '★ ★ 落了 purge-pending.json（下次启动能补清）');
    if (fs.existsSync(markerPath)) {
      const j = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
      ok(j.from === 'engine', '标记来源标为 engine（宿主能区分）');
      ok(String(j.lastErr).indexOf('EPERM') >= 0, '标记里带最后错误码（' + j.lastErr + '）');
      ok(j.dir === E.EPHEMERAL_DIR, '标记里有要删的目录');
    }

    /* 7.3 恢复后：删成功要顺手把标记清掉（否则每次启动都白跑一遍） */
    try { fs.rmSync(EPHE_ROOT, { recursive: true, force: true }); } catch (_) {}
    const r3 = E.cleanupEphemeralProfile();
    ok(r3 === true, '★ 环境恢复后删除成功（实际 ' + String(r3) + '）');
    ok(!fs.existsSync(markerPath), '★ 成功后旧标记被清掉（不会永远重试）');
  }

  /* ================================================================ D9 */
  console.log('== D9. 状态目录本身不可写时，标记写不进去也不许炸 ==');
  {
    const EPHE_ROOT = path.dirname(E.EPHEMERAL_DIR);
    const savedState = process.env.CX_STATE_DIR;
    const blocker = path.join(SANDBOX, 'state-blocker');
    fs.writeFileSync(blocker, 'x', 'utf8');
    process.env.CX_STATE_DIR = path.join(blocker, 'deep');   /* 父路径是文件 → mkdir 必失败 */
    try { fs.rmSync(EPHE_ROOT, { recursive: true, force: true }); } catch (_) {}
    fs.mkdirSync(E.EPHEMERAL_DIR, { recursive: true });
    fs.writeFileSync(path.join(E.EPHEMERAL_DIR, 'lock.txt'), 'x', 'utf8');
    /* 让删除必然失败（与 D7 同样的注入手法） */
    const realRm = fs.rmSync;
    fs.rmSync = () => { const e = new Error('EPERM: operation not permitted'); e.code = 'EPERM'; throw e; };
    let threw = null; let r = null;
    try { r = E.cleanupEphemeralProfile(); } catch (e) { threw = String((e && e.message) || e); }
    fs.rmSync = realRm;
    ok(threw === null, '★ 标记写不进去也不抛', threw);
    ok(r === false, '仍如实返回 false');
    process.env.CX_STATE_DIR = savedState;
    try { fs.rmSync(EPHE_ROOT, { force: true }); } catch (_) {}
  }

  console.log('');
  if (skips.length) console.log('跳过 ' + skips.length + ' 项：' + skips.join(' / '));
  if (fails.length) {
    console.log('== 失败 ' + fails.length + ' 项 / 通过 ' + pass + ' 项 ==');
    fails.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  console.log('== 全部通过（' + pass + ' 项）==');
})().catch((e) => { console.error('FATAL: ' + ((e && e.stack) || e)); process.exit(1); });
