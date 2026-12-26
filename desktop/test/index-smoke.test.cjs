'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

// Реальный index.js под фейковым electron: окно, claim/run, state, watch.
// Этот файл обязан падать на любой ошибке запуска главного процесса.
test('index.js поднимается под фейковым electron', () => {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'helpers', 'index-harness.cjs')], {
    encoding: 'utf8',
    timeout: 60000,
  });
  assert.strictEqual(r.status, 0, (r.stderr || '') + (r.stdout || ''));
  assert.match(r.stdout, /HARNESS OK/);
});
