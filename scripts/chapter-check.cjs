'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const env = Object.assign({}, process.env, {
  CX_CHAPTER_TRACE: process.env.CX_CHAPTER_TRACE || '0',
});
const result = spawnSync(process.execPath, ['engine/chapter-flow.test.cjs'], {
  cwd: root,
  stdio: 'inherit',
  env,
});

if (result.error) {
  console.error('章节快速回归启动失败：' + result.error.message);
  process.exit(1);
}
process.exit(result.status === null ? 1 : result.status);
