#!/usr/bin/env node
/* ============================================================================
 * d123-multi-option-structure.test.cjs — D-123 多选题选项结构与题型位
 * ----------------------------------------------------------------------------
 * 真机证据（2026-12-08 实测，政治课 265696927，11.3 底部卷子 doHomeWorkNew）：
 *   18 个 .TiMu.newTiMu，题型分布 single:6 / multi:6 / judge:6。
 *   单选/判断（data="0"）：
 *     <li class="font-cxsecret before-after" onclick="addChoice(this)"
 *         role="radio" aria-label="A …"><span class="num_option" data="A">
 *   多选（data="1"）：
 *     <li class="before-after-checkbox" onclick="addMultipleChoice(this,1)"
 *         role="checkbox" aria-label="A …">          ← 没有 num_option、没有 data
 *
 * 旧代码只查 li.font-cxsecret.before-after ⇒ 多选 opts.length===0
 * ⇒ quizScan 里 !opts.length 就 continue ⇒ blocks 只有 12/18，6 道多选从未作答。
 *
 * 本测试锁：
 *   G1 多选题的选项能被解析出来（走 ul.Zy_ulTop > li 兜底）
 *   G2 多选的字母来自 aria-label（不是 num_option）
 *   G3 题型优先读题块 data 属性（data=1 → multi，data=0 + 判断题干 → judge）
 *   G4 单选行为不被改坏（仍只认 font-cxsecret.before-after，字母仍来自 num_option）
 * ==========================================================================*/
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-d123-'));
process.env.CX_STATE_DIR = TMP;

const ROOT = path.join(__dirname, '..');
const { installProbeExpression, SELECTORS } = require(path.join(ROOT, 'engine', 'src', 'learn', 'selectors.js'));
const { CONFIG, mergeConfig } = require(path.join(ROOT, 'engine', 'src', 'core', 'config.js'));

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) pass += 1;
  else { fail += 1; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}

/* ---------------------------------------------------------------------------
 * 最小 DOM 桩：足够跑探针里的 querySelectorAll / closest / getBoundingClientRect。
 * ★ 刻意不引 jsdom：本仓库零依赖，探针也只用极少数 DOM 能力。
 * ------------------------------------------------------------------------- */
function makeEl(tag, attrs, children, text) {
  const a = attrs || {};
  const el = {
    tagName: String(tag).toUpperCase(),
    className: a.class || '',
    id: a.id || '',
    _text: text || '',
    children: children || [],
    parentElement: null,
    _attrs: a,
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(a, k) ? String(a[k]) : null; },
    setAttribute(k, v) { a[k] = v; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(a, k); },
    get innerText() { return this._allText(); },
    get textContent() { return this._allText(); },
    _allText() { return (this._text || '') + this.children.map((c) => c._allText()).join(' '); },
    getBoundingClientRect() { return { width: 600, height: 40, top: 0, left: 0, right: 600, bottom: 40 }; },
    querySelectorAll(sel) { return queryAll(this, sel); },
    querySelector(sel) { const r = queryAll(this, sel); return r.length ? r[0] : null; },
    closest(sel) { let c = this; while (c) { if (matches(c, sel)) return c; c = c.parentElement; } return null; },
  };
  children = children || [];
  children.forEach((c) => { c.parentElement = el; });
  return el;
}

/* 极简选择器匹配：只支持本测试用到的几种（tag / .cls / tag.cls.a.b / [attr] / tag > li） */
function matches(el, sel) {
  sel = String(sel).trim();
  if (!sel) return false;
  const parts = sel.split(/\s+/);
  const last = parts[parts.length - 1];
  return matchSimple(el, last);
}
function matchSimple(el, s) {
  s = s.trim();
  if (!s) return true;
  /* ★ 逗号分隔的并列选择器（真探针里 quizQuestionSel 就是 '.TiMu.newTiMu, .TiMu'）：
     任一命中即算命中。夹具不处理它，blocks 永远是 0 —— 这是夹具的错，不是被测代码的错。 */
  if (s.indexOf(',') >= 0) {
    return s.split(',').some((part) => matchSimple(el, part));
  }
  /* 去伪类 */
  s = s.replace(/:[a-z-]+(\([^)]*\))?/g, '');
  const m = s.match(/^([a-zA-Z*][a-zA-Z0-9-]*)?((?:\.[A-Za-z0-9_-]+)*)((?:\[[^\]]+\])*)$/);
  if (!m) return false;
  const [, tag, classes, attrs] = m;
  if (tag && tag !== '*' && el.tagName !== tag.toUpperCase()) return false;
  if (classes) {
    const want = classes.split('.').filter(Boolean);
    const have = String(el.className || '').split(/\s+/).filter(Boolean);
    if (!want.every((w) => have.indexOf(w) >= 0)) return false;
  }
  if (attrs) {
    const list = attrs.match(/\[[^\]]+\]/g) || [];
    for (const a of list) {
      const inner = a.slice(1, -1);
      const eq = inner.indexOf('=');
      if (eq < 0) { if (!el.hasAttribute(inner)) return false; }
      else {
        const k = inner.slice(0, eq).trim();
        const v = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
        if (el.getAttribute(k) !== v) return false;
      }
    }
  }
  return true;
}
function queryAll(root, sel) {
  const out = [];
  const wantDirect = sel.indexOf('>') >= 0;
  const lastSel = wantDirect ? sel.split('>').pop() : sel;
  const walk = (n) => {
    for (const c of n.children) {
      if (matchSimple(c, lastSel)) out.push(c);
      walk(c);
    }
  };
  walk(root);
  return out;
}

/* —— 按真机 HTML 造三个题块 —— */
function buildQuiz() {
  const mk = (dataAttr, kind) => {
    const ul = makeEl('ul', { class: 'Zy_ulTop w-top fl' });
    const lis = ['A', 'B', 'C', 'D'].map((L) => {
      if (kind === 'multi') {
        /* 真机多选：class=before-after-checkbox，无 num_option，字母在 aria-label */
        return makeEl('li', {
          class: 'before-after-checkbox',
          role: 'checkbox',
          onclick: 'addMultipleChoice(this,1)',
          'aria-label': L + ' 选项' + L,
        }, [], L + ' 选项' + L);
      }
      /* 真机单选/判断：class=font-cxsecret before-after，字母在 span.num_option[data] */
      const num = makeEl('span', { class: 'num_option', data: L }, [], L);
      return makeEl('li', {
        class: 'font-cxsecret before-after',
        role: 'radio',
        onclick: 'addChoice(this)',
        'aria-label': L + ' 选项' + L,
      }, [num], L + ' 选项' + L);
    });
    lis.forEach((li) => { li.parentElement = ul; });
    ul.children = lis;
    const title = makeEl('div', { class: 'Zy_TItle clearfix' }, [
      makeEl('span', { class: 'newZy_TItle' }, [], kind === 'multi' ? '【多选题】' : (kind === 'judge' ? '【判断题】' : '【单选题】')),
    ], '');
    title.children[0].parentElement = title;
    const blk = makeEl('div', { class: 'TiMu newTiMu', data: dataAttr }, [title, ul], '');
    title.parentElement = blk; ul.parentElement = blk;
    return blk;
  };
  return [mk('0', 'single'), mk('1', 'multi'), mk('0', 'judge')];
}

/* 全局 document / window 桩，供探针源码使用 */
const BLOCKS = buildQuiz();
const body = makeEl('div', { id: 'body' }, BLOCKS, '');
body.children = BLOCKS;
BLOCKS.forEach((b) => { b.parentElement = body; });

global.window = { __CX_SEL: null, __CX_KWS: null, __CX_PATTERN: null, location: { href: 'https://mooc1.chaoxing.com/mooc-ans/work/doHomeWorkNew' } };
global.document = {
  querySelectorAll(sel) {
    if (sel === '.TiMu.newTiMu' || sel === '.TiMu') return BLOCKS.slice();
    return queryAll(body, sel);
  },
  querySelector(sel) { const r = this.querySelectorAll(sel); return r.length ? r[0] : null; },
  body,
  getElementById() { return null; },
  title: '章节测验',
};
global.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1' });
global.window.getComputedStyle = global.getComputedStyle;
global.window.document = global.document;
global.window.location = global.location;
/* Node 22+ 的 global.navigator 是只读 getter，不能赋值；探针用不到它，跳过。 */
global.location = { href: 'https://mooc1.chaoxing.com/mooc-ans/work/doHomeWorkNew', host: 'mooc1.chaoxing.com', hostname: 'mooc1.chaoxing.com', pathname: '/mooc-ans/work/doHomeWorkNew', search: '', protocol: 'https:' };
global.document.location = global.location;

(async () => {
  /* 装探针（真源码） */
  const inst = installProbeExpression(mergeConfig(CONFIG, {}));
  /* eslint-disable no-eval */
  eval(inst);

  /* =========================================================================
   * G1 · 多选题选项必须解析出来
   * =======================================================================*/
  const probe = global.window.__cx.probeAll();
  const q = probe.quiz || {};
  ok('G1.1 探针认出这是一份作业卷', q.present === true && q.kind === 'chapter_work', JSON.stringify({ present: q.present, kind: q.kind }));
  ok('G1.2 三个题块全部进 blocks（多选不再被丢）', (q.blocks || []).length === 3, '实际 ' + (q.blocks || []).length);
  const multiBlk = (q.blocks || []).find((b) => b.kind === 'multi');
  ok('G1.3 多选题的选项解析出 4 个', !!multiBlk && (multiBlk.options || []).length === 4, multiBlk ? JSON.stringify((multiBlk.options || []).map((o) => o.letter)) : '没有 multi 块');
  ok('G1.4 多选题选项字母是 A/B/C/D', !!multiBlk && (multiBlk.options || []).map((o) => o.letter).join('') === 'ABCD', multiBlk ? (multiBlk.options || []).map((o) => o.letter).join('') : '');

  /* =========================================================================
   * G2 · 多选字母来自 aria-label
   * =======================================================================*/
  ok('G2.1 多选题选项文本带得到（不是空串）', !!multiBlk && (multiBlk.options || []).every((o) => String(o.label || '').length > 0),
    multiBlk ? JSON.stringify((multiBlk.options || []).map((o) => o.label)) : '');

  /* =========================================================================
   * G3 · 题型优先读 data 属性
   * =======================================================================*/
  const kinds = (q.blocks || []).map((b) => b.kind);
  ok('G3.1 data="1" 判成 multi', kinds[1] === 'multi', '实际 ' + kinds[1]);
  ok('G3.2 data="0" + 【判断题】判成 judge', kinds[2] === 'judge', '实际 ' + kinds[2]);
  ok('G3.3 data="0" + 【单选题】判成 single', kinds[0] === 'single', '实际 ' + kinds[0]);
  ok('G3.4 题型分布 = 单选1/多选1/判断1', JSON.stringify(kinds.slice().sort()) === JSON.stringify(['judge', 'multi', 'single']), JSON.stringify(kinds));

  /* =========================================================================
   * G4 · 单选路径没被改坏
   * =======================================================================*/
  const singleBlk = (q.blocks || []).find((b) => b.kind === 'single');
  ok('G4.1 单选题仍解析出 4 个选项', !!singleBlk && (singleBlk.options || []).length === 4, singleBlk ? String((singleBlk.options || []).length) : '');
  ok('G4.2 单选题字母仍正确', !!singleBlk && (singleBlk.options || []).map((o) => o.letter).join('') === 'ABCD', singleBlk ? (singleBlk.options || []).map((o) => o.letter).join('') : '');

  /* =========================================================================
   * G5 · 选择器表自洽（防止改了一个忘另一个）
   * =======================================================================*/
  ok('G5.1 主选项选择器仍存在', !!SELECTORS.quizOptionClass);
  ok('G5.2 多选兜底选择器已登记', String(SELECTORS.quizOptionFallbackSel || '').indexOf('Zy_ulTop') >= 0, String(SELECTORS.quizOptionFallbackSel));
  const src = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'learn', 'selectors.js'), 'utf8');
  ok('G5.3 题型判据读 data 属性', /getAttribute\('data'\)/.test(src));
  ok('G5.4 多选字母回退到 aria-label', /aria-label/.test(src) && /rawLetter/.test(src));

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\n' + '='.repeat(66));
  console.log('D-123 多选题结构：' + (fail === 0 ? '全部通过' : '有失败') + '  ' + pass + ' 通过 / ' + fail + ' 失败');
  if (fail) { console.log('失败项:'); fails.forEach((f) => console.log('  · ' + f)); }
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL ' + ((e && e.stack) || e)); process.exit(1); });
