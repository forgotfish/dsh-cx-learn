'use strict';
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const args = process.argv.slice(2);
if (args.length !== 1 || args[0].startsWith('-')) {
  console.error('用法：node scripts/replay-chapter.cjs <场景ID>');
  process.exit(2);
}
const root = path.resolve(__dirname, '..');
const result = spawnSync(process.execPath, ['engine/chapter-flow.test.cjs'], {
  cwd: root,
  stdio: 'inherit',
  env: Object.assign({}, process.env, { CX_CHAPTER_SCENARIOS: args[0] }),
});
if (result.error) {
  console.error('章节场景回放启动失败：' + result.error.message);
  process.exit(1);
}
process.exit(result.status === null ? 1 : result.status);
