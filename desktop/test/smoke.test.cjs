'use strict';
const { test } = require('node:test');
const assert = require('node:assert');

// Каждый модуль main-процесса должен загружаться в обычном node (electron там
// нет) и конструироваться со стабами: ловит потерянные импорты уровня конструктора
// (бывший кейс: Piper не импортирован в tts.js — падало только в рантайме).

const dummyPrefs = {
  data: {},
  get: () => '',
  put: () => {},
  putFlag: () => {},
  flag: () => true,
};

test('модули загружаются и конструируются без electron', () => {
  const { Paths } = require('../main/paths.js');
  const paths = new Paths('C:\\tmp\\liry-test-userdata', 'C:\\Users\\test');

  const { Server } = require('../main/server.js');
  const server = new Server({ prefs: dummyPrefs, paths, assetsDir: '.', corePath: () => '', logFile: 'server.log' });
  assert.ok(server.state);

  const { Tts } = require('../main/tts.js');
  const tts = new Tts(() => {});
  assert.ok(tts.ttsStatus(), 'ttsStatus отдаёт объект');
  assert.strictEqual(tts.speak(''), -1, 'пустая фраза не ставится в очередь');
  assert.strictEqual(tts.speak('привет') > 0, true, 'фраза получает id');
  tts.stop();

  const { Asr } = require('../main/asr.js');
  const asr = new Asr(() => {}, () => {});
  assert.strictEqual(asr.active, false);

  const { Notifier } = require('../main/notifier.js');
  const notifier = new Notifier(dummyPrefs, () => {}, null);
  notifier.beep('done'); // не должно бросить

  const { OpenApp } = require('../main/openapp.js');
  const openapp = new OpenApp(paths, () => 'u', () => {});
  assert.strictEqual(openapp.launch(''), false);

  const { LocalModel } = require('../main/localmodel.js');
  const lm = new LocalModel(paths, () => 'u', 'repo/test');
  lm.stop(); // не должно бросить

  const { UiServer } = require('../main/ui-server.js');
  const ui = new UiServer({ uiDir: '.', paths, getUid: () => 'u', previewDir: '.', respDir: '.', resolveMedia: () => null });

  const { Bridge } = require('../main/bridge.js');
  const bridge = new Bridge({
    prefs: dummyPrefs, paths, server, net: {}, tts, asr, notifier, openapp, localModel: lm,
    uiPort: 0, previewDir: '.', respDir: '.', mediaDir: '.', assetsDir: '.',
    appVersion: '0', appCode: 0, emit: () => {}, hideWindow: () => {}, setNativeTheme: () => {},
    clipboardWrite: () => {}, clipboardRead: () => '', pickDialogs: { pickFile: () => {}, pickPath: () => {} },
    resolveImagePayload: async () => ({ bytes: Buffer.alloc(0), mime: 'image/png' }),
    toast: () => {}, isOnline: () => true, coreVersion: () => '', logFile: '',
  });
  assert.strictEqual(typeof bridge.state(), 'string');

  ui.close();
  server.stopLoop();
});
