// Харнесс: исполняет настоящий desktop/main/index.js с фейковым electron.
// Ловит то, что не видят node --check и юниты модулей: ReferenceError в
// createWindow/watch, забытые связки (net.port), отсутствие событий.
// Запускается дочерним процессом из index-smoke.test.cjs.
'use strict';
const Module = require('module');
const path = require('path');
const fs = require('fs');
const os = require('os');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'liry-idx-'));
const errors = [];
const winState = { loadURL: null, sent: [], ipc: {}, app: null, tray: null };

function makeWin() {
  const listeners = {};
  return {
    webContents: {
      send(ch, ...a) { winState.sent.push([ch, ...a]); },
      on(ev, cb) { (listeners[ev] = listeners[ev] || []).push(cb); },
      setWindowOpenHandler() {},
      getZoomFactor() { return 1; },
      setZoomFactor() {},
      reload() {},
      executeJavaScript() {},
    },
    loadURL(u) { winState.loadURL = u; },
    on() {}, once() {},
    show() {}, hide() {}, focus() {},
    maximize() {}, unmaximize() {},
    isMaximized() { return false; },
    getBounds() { return { width: 1280, height: 820, x: 0, y: 0 }; },
    setTitleBarOverlay() {},
    isDestroyed() { return false; },
  };
}

const fakeApp = {
  isQuitting: false,
  setName() {},
  requestSingleInstanceLock() { return true; },
  on() {},
  whenReady() { return Promise.resolve(); },
  getPath(n) {
    if (n === 'userData') return userData;
    if (n === 'home') return os.homedir();
    return userData;
  },
  getVersion() { return '0.0.0-test'; },
  quit() {},
};

const fakeElectron = {
  app: fakeApp,
  BrowserWindow: function () { winState.app = makeWin(); return winState.app; },
  ipcMain: { on(ch, cb) { winState.ipc[ch] = cb; } },
  dialog: { showErrorBox(t, m) { errors.push(t + ': ' + m); }, showOpenDialog() { return Promise.resolve({ canceled: true }); } },
  clipboard: { writeText() {}, readText() { return ''; } },
  nativeTheme: { themeSource: 'system' },
  Tray: function () { return { setToolTip() {}, setContextMenu() {}, on() {} }; },
  Menu: { setApplicationMenu() {}, buildFromTemplate() { return { popup() {} }; } },
  session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
  shell: { openExternal() {} },
  utilityProcess: { fork() { throw new Error('utilityProcess in harness'); } },
};

const origLoad = Module._load;
Module._load = function (req, parent, isMain) {
  if (req === 'electron') return fakeElectron;
  return origLoad.apply(this, arguments);
};

process.on('uncaughtException', (e) => { console.error('HARNESS uncaught:', e && e.stack || e); process.exit(2); });

function fail(msg) { console.error('HARNESS FAIL: ' + msg); process.exit(1); }

(async () => {
  require(path.join(__dirname, '..', '..', 'main', 'index.js'));
  // ждём createWindow (ui.start асинхронный)
  for (let i = 0; i < 100 && !winState.loadURL; i++) await new Promise((r) => setTimeout(r, 50));
  if (!winState.loadURL) fail('окно не создано: ' + (errors[0] || 'нет loadURL'));
  if (!/^http:\/\/127\.0\.0\.1:\d+\/index\.html$/.test(winState.loadURL)) fail('loadURL странный: ' + winState.loadURL);
  if (errors.length) fail('ошибки createWindow: ' + errors.join(' | '));

  // мост: claim + run state()
  const claim = winState.ipc['ocg:claim'];
  if (!claim) fail('нет обработчика ocg:claim');
  let claimOut = null;
  claim({ returnValue: null, set returnValue(v) { claimOut = v; } });
  const claimRes = claimOut || null;
  if (!claimRes || !claimRes.key || !Array.isArray(claimRes.methods) || claimRes.methods.length < 60) fail('claim без ключа/методов');
  const run = winState.ipc['ocg:run'];
  let runOut = null;
  run({ returnValue: null, set returnValue(v) { runOut = v; } }, { key: claimRes.key, name: 'state', args: '[]' });
  if (!runOut || typeof runOut.v !== 'string') fail('bridge.state не вернул строку');
  const state = JSON.parse(runOut.v);
  if (state.installed !== true) fail('state.installed != true');

  // watch: поднимаем ready и ждём событие 'server' в UI
  // (доступ к server только через замыкание index.js — эмулируем через повторный
  //  claim-run: невозможно; поэтому ждём событие после 'start' если ядро есть.
  //  В харнессе ядра нет — проверяем что таймер watch не падает: ждём 1.3с.)
  await new Promise((r) => setTimeout(r, 1300));
  // лог запуска должен содержать boot complete
  const log = fs.readFileSync(path.join(userData, 'startup.log'), 'utf8');
  if (!/boot complete/.test(log)) fail('startup.log без boot complete: ' + log.slice(-300));
  if (/uncaught|createWindow failed/.test(log)) fail('в startup.log ошибка: ' + log.slice(-300));

  console.log('HARNESS OK: окно ' + winState.loadURL + ', методов ' + claimRes.methods.length + ', state.ok');
  process.exit(0);
})().catch((e) => fail(e && e.stack || e));
