'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', '..', 'app', 'src', 'main', 'assets', 'ui', 'js', 'pcboot.js');

function makeEnv(opts = {}) {
  const calls = [];
  const listeners = {};
  class FakeXHR {
    open(m, u, async) { this.m = m; this.u = u; this.async = async; }
    setRequestHeader() {}
    send(body) {
      calls.push({ url: this.u, body });
      if (this.u === '/_rpc/claim') this.responseText = JSON.stringify({ key: 'k1', methods: ['state'] });
      else if (this.u === '/_rpc/run') this.responseText = JSON.stringify({ v: 'ok' });
      else this.responseText = '{}';
    }
  }
  class FakeES {
    constructor(url) { this.url = url; listeners.es = this; }
    emit(obj) { this.onmessage && this.onmessage({ data: JSON.stringify(obj) }); }
  }
  const doc = { documentElement: { setAttribute() {}, hasAttribute: () => false } };
  const ctx = {
    window: {}, document: doc, location: { hostname: opts.host || '127.0.0.1' },
    XMLHttpRequest: FakeXHR, EventSource: FakeES, console,
  };
  ctx.window = ctx;
  ctx.window.addEventListener = () => {};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(SRC, 'utf8'), ctx);
  return { ctx, calls, listeners };
}

test('pcboot: в Tauri-окружении создаёт OCG.claim/run через sync XHR', () => {
  const { ctx, calls } = makeEnv();
  assert.ok(ctx.OCG, 'OCG определён');
  const claim = JSON.parse(ctx.OCG.claim());
  assert.strictEqual(claim.key, 'k1');
  assert.deepStrictEqual(claim.methods, ['state']);
  const res = JSON.parse(ctx.OCG.run('k1', 'state', []));
  assert.strictEqual(res.v, 'ok');
  assert.ok(calls.some((c) => c.url === '/_rpc/claim'));
  assert.ok(calls.some((c) => c.url === '/_rpc/run'));
});

test('pcboot: события SSE доходят до window.OCEvent, LiryDesktop.send шлёт канал', () => {
  const { ctx, calls, listeners } = makeEnv();
  const got = [];
  ctx.OCEvent = (n, d) => got.push([n, d]);
  listeners.es.emit({ name: 'server', data: { ready: true } });
  assert.strictEqual(JSON.stringify(got[0]), JSON.stringify(['server', { ready: true }]));
  // канал _ld доставляет в LiryDesktop.on
  const chimes = [];
  ctx.LiryDesktop.on('chime', (p) => chimes.push(p));
  listeners.es.emit({ name: '_ld', data: { channel: 'chime', payload: { b64: 'AA==', rate: 44100 } } });
  assert.strictEqual(chimes.length, 1);
  ctx.LiryDesktop.send('tts:started', { gen: 1, id: 2 });
  assert.ok(calls.some((c) => c.url === '/_rpc/ld' && c.body.includes('tts:started')));
});

test('pcboot: в Electron/Android (window.OCG уже есть) — no-op', () => {
  const existing = { claim: () => 'orig' };
  const doc = { documentElement: { setAttribute() { throw new Error('must not set'); }, hasAttribute: () => false } };
  const ctx = { window: null, document: doc, location: { hostname: '127.0.0.1' }, XMLHttpRequest: class {}, EventSource: class {}, console };
  ctx.window = ctx; ctx.OCG = existing;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(SRC, 'utf8'), ctx);
  assert.strictEqual(ctx.OCG.claim(), 'orig');
});
