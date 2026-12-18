#!/usr/bin/env node
/* 读取平台「阅读总时长」——直接量，不用等次日。
 * 依据 RRRRUDDDD/chaoxing-gui api/course_tools.py::_parse_read_tips：
 *   mooc-ans/api/work?type=read 的页面文本里有「您的阅读总时长 X 分钟」。 */
const { createCdpAdapter } = require('../engine/src/browser/cdp.js');

const COURSE_ID = process.argv[2] || '254618566';
const CLAZZ_ID = process.argv[3] || '154477467';
const CHAPTER_ID = process.argv[4] || '';
const ENC = process.argv[5] || '';
const UTENC = process.argv[6] || '';

const TARGET = 'https://mooc1.chaoxing.com/mooc-ans/api/work?api=1&workId=&jobid='
  + '&needRedirect=true&type=read&knowledgeid=' + encodeURIComponent(CHAPTER_ID)
  + '&ut=s&isphone=false&clazzId=' + encodeURIComponent(CLAZZ_ID)
  + '&enc=' + encodeURIComponent(ENC) + '&utenc=' + encodeURIComponent(UTENC)
  + '&courseid=' + encodeURIComponent(COURSE_ID);

const cfg = {
  cdp: { host: '127.0.0.1', port: 58040, attachTimeoutMs: 15000, navTimeoutMs: 30000, autoRestart: false, maxRestarts: 0, restartBackoffMs: 1000 },
  chromium: { executablePath: process.env.CX_CHROMIUM || '', headless: true, profileDir: process.env.CX_PROFILE_DIR || '', extraArgs: [] },
  detect: { allowAttachFallback: true, maxRetries: 1, messagePattern: '', retryJitterMs: 0, retryWaitMs: 0, urlPattern: '' },
  video: { progressDoneRatio: 0.9 },
};

(async () => {
  const adapter = createCdpAdapter(cfg);
  try {
    await adapter.ensureBrowser();
    await adapter.navigate('https://mooc1.chaoxing.com/visit/interaction');
    await new Promise((r) => setTimeout(r, 5000));
    const frames = await adapter.getFrameDocuments();
    const top = frames.find((f) => f.isTop) || frames[0];
    const text = await adapter.evalInFrame(top.frameId, `fetch(${JSON.stringify(TARGET)}, { credentials: 'include' })
      .then((r) => r.text()).catch((e) => 'ERR:' + String((e && e.message) || e))`);
    const s = String(text || '');
    console.log('响应长度 :', s.length);
    const m1 = /您的阅读总时长\s*[:：]?\s*([\d,]+(?:\.\d+)?)\s*分钟/.exec(s);
    const m2 = /阅读总时长达到\s*([\d,]+(?:\.\d+)?)\s*分钟/.exec(s);
    console.log('您的阅读总时长 :', m1 ? m1[1] : '(未匹配)');
    console.log('阅读总时长达到 :', m2 ? m2[1] : '(未匹配)');
    if (!m1 && !m2) {
      console.log('含「阅读」片段 :', (s.match(/阅读[^<>]{0,40}/g) || []).slice(0, 12));
      console.log('预览 :', s.slice(0, 500).replace(/\s+/g, ' '));
    }
  } catch (e) {
    console.log('失败:', String((e && e.message) || e));
  } finally {
    try { await adapter.close(); } catch (_) {}
  }
})();
