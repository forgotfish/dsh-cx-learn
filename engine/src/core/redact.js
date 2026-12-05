'use strict';
/* ============================================================================
 * redact.js —— 落盘前的「就地脱敏」（D-106）
 * ============================================================================
 *
 * 【为什么还要这一层】
 *   `repro.js` 已经做得很干净：导出复现包时用**白名单投影**，URL/cookie/姓名根本没机会进包。
 *   但那是**导出时**的防线。落盘的文件本身（`diagnostics/*.json`、`learn.json`、
 *   `latest.png`、`result.json`）是**明文躺着**的，而现实里最常见的泄露不是"导出包"，
 *   是有人直接把 .state 目录打包发出去、或者把 json 贴进 issue 里问"这啥意思"。
 *
 *   所以再加一层：**写盘时就脱敏**。原则与 repro.js 一致 ——
 *     · 保留诊断价值（knowledgeid / objectid 这类结构标识要留）；
 *     · 抹掉会话票据（enc / cpi / openc / token / sign / 各种 session-ish 参数）；
 *     · 抹掉本机绝对路径里的用户名；
 *   绝不试图"聪明地猜"哪个字段敏感，而是**按参数名清单逐项打码**，并保留参数名本身
 *   （看得见"这里有过 enc"，但看不到它的值 —— 这才是能排查又不泄露的形态）。
 *
 * 【红线】
 *   · 只做字符串替换，不改结构、不删字段（删字段会让下一个人以为是采集失败）；
 *   · 同一输入永远同一输出（可回归）；
 *   · 不做任何网络请求、不读写其它文件。
 * ==========================================================================*/

/** 会话/票据类参数名（小写比对）。命中就打码，参数名保留。 */
const SECRET_PARAMS = [
  'enc', 'cpi', 'openc', 'token', 'access_token', 'refresh_token', 'ticket',
  'sign', 'signature', 'sig', 'auth', 'authorization', 'session', 'sessionid',
  'jsessionid', 'sid', 'uid', 'uuid', 'userid', 'user_id', 'clazzid', 'classid',
  'fid', 'pwd', 'password', 'passwd', 'secret', 'key', 'appkey', 'app_key',
  'nonce', 'timestamp', 'ts', 'expires', 'expire', 'verificationcode', 'captcha',
  'phone', 'mobile', 'email', 'idcard', 'studentid', 'student_id', 'name',
];

/** 打码后的固定占位（一眼能看出「这里被脱敏了」，而不是"空值") */
const MASK = '***';

/**
 * 脱敏一条 URL 的 query 部分。
 * @param {string} url
 * @returns {string}
 */
function redactUrl(url) {
  const s = String(url == null ? '' : url);
  if (!s) return '';
  const qi = s.indexOf('?');
  if (qi < 0) return redactPath(s);
  const head = s.slice(0, qi);
  const tail = s.slice(qi + 1);
  const hashIdx = tail.indexOf('#');
  const query = hashIdx >= 0 ? tail.slice(0, hashIdx) : tail;
  const frag = hashIdx >= 0 ? tail.slice(hashIdx) : '';
  const parts = query.split('&').map((kv) => {
    if (!kv) return kv;
    const eq = kv.indexOf('=');
    if (eq < 0) return kv;
    const k = kv.slice(0, eq);
    const low = k.toLowerCase();
    if (SECRET_PARAMS.indexOf(low) >= 0) return k + '=' + MASK;
    /* 值本身像票据（32+ 位无分隔的 hex/base64）也打码，即使参数名不认识 */
    const v = kv.slice(eq + 1);
    if (/^[A-Za-z0-9_\-+/=]{32,}$/.test(decodeURIComponentSafe(v))) return k + '=' + MASK;
    return kv;
  });
  return redactPath(head) + '?' + parts.join('&') + frag;
}

function decodeURIComponentSafe(v) {
  try { return decodeURIComponent(v); } catch (_) { return v; }
}

/** 本机绝对路径里抹掉用户名（Windows 与 POSIX 两种形态） */
function redactPath(p) {
  let s = String(p == null ? '' : p);
  /* C:\Users\<name>\... → C:\Users\<user>\... */
  s = s.replace(/([A-Za-z]:\\Users\\)([^\\\/]+)/gi, '$1<user>');
  /* /home/<name>/ 、 /Users/<name>/ → <user> */
  s = s.replace(/(\/(?:home|Users)\/)([^\/]+)/g, '$1<user>');
  return s;
}

/**
 * 深度脱敏一个对象（不改原对象，返回新对象）。
 *
 * 规则：
 *   · string 且看起来像 URL → redactUrl
 *   · string 且看起来像本机路径 → redactPath
 *   · key 命中 SECRET_PARAMS（自身是值，不是 URL 参数）→ MASK
 *   · 其它原样；数组/对象递归
 *
 * @param {*} value
 * @param {number} [depth] 保护上限，避免异常深的对象
 * @returns {*}
 */
function redactDeep(value, depth) {
  const d = Number(depth) || 0;
  if (d > 8) return value;
  if (value == null) return value;
  if (typeof value === 'string') {
    if (/^(https?:)?\/\//i.test(value)) return redactUrl(value);
    if (/^[A-Za-z]:\\|^\/(?:home|Users)\//.test(value)) return redactPath(value);
    return value;
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, d + 1));
  const out = {};
  for (const k of Object.keys(value)) {
    const low = String(k).toLowerCase();
    const v = value[k];
    /* 这些字段本身是"标识"：留着才有诊断价值（repro 导出时会 hash 它们）；
       但如果值是长票据字符串，仍然打码。 */
    const isIdField = ['knowledgeid', 'objectid', 'cardid', 'chapterid', 'courseid', 'clazzid'].indexOf(low) >= 0;
    if (!isIdField && SECRET_PARAMS.indexOf(low) >= 0) {
      /* 空值别写成 ***（那会让人以为"有值被藏了"） */
      out[k] = (v === '' || v == null) ? v : MASK;
      continue;
    }
    if (typeof v === 'string' && !isIdField && /^[A-Za-z0-9_\-+/=]{40,}$/.test(v)) {
      out[k] = MASK;
      continue;
    }
    out[k] = redactDeep(v, d + 1);
  }
  return out;
}

module.exports = { redactUrl, redactPath, redactDeep, SECRET_PARAMS, MASK };
