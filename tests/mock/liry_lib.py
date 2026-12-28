# -*- coding: utf-8 -*-
"""Helpers for Liry Code PC mock test-suite (static UI/localization checks)."""
import io
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
JS_DIR = os.path.join(ROOT, 'app', 'src', 'main', 'assets', 'ui', 'js')
CSS_DIR = os.path.join(ROOT, 'app', 'src', 'main', 'assets', 'ui', 'css')
HTML = os.path.join(ROOT, 'app', 'src', 'main', 'assets', 'ui', 'index.html')
RUST = os.path.join(ROOT, 'tauri', 'src', 'main.rs')

CYR = re.compile(r'[\u0400-\u04FF]')

# JS files shipped by the UI (order of script tags in index.html matters too)
KEY_JS = [
    'pcboot.js', 'gate.js', 'util.js', 'native.js', 'desktop.js', 'store.js',
    'render.js', 'chat.js', 'chatx.js', 'files.js', 'term.js', 'pickers.js',
    'settings.js', 'app.js', 'liry.js', 'winter.js', 'voicechat.js',
    'widgets.js', 'icons.js', 'icons2.js', 'activity.js', 'motion.js',
]

KEY_CSS = [
    'app.css', 'lc.css', 'flat.css', 'chatx.css', 'glass.css', 'liry.css',
]

# PC selectors that must exist after the desktop layer is applied
DESKTOP_SELECTORS = [
    '#app #pane-chat{', '#app #pane-news{', '#app #pane-files{', '#app #pane-side{',
    '[data-tab="news"] #app #pane-news{display:flex !important',
    '[data-tab="news"] #app #pane-chat{display:none !important',
    '[data-pc-files="0"] #app #pane-files{display:none', '[data-pc-side="0"] #app #pane-side{display:none',
    '#pc-sessions{', '#pane-side .tsub{padding-top:14px',
    '.pc-grip{', '.pc-grip.lf:before{left:0 !important', '.pc-grip.rt:before{left:auto !important;right:0 !important',
    '.pc-kbd{', '.status-line.pending-line{display:none',
    '.voice-dock{', '.pc-tgl.on{background:var(--fg)',
    '.plus-menu{position:fixed !important', '.plus-row{',
    '.lc-drop-root{display:flex', '.lc-sheet.lc-drop{position:relative',
    'pcPanelL', 'pcPanelR', 'pcTglPop', 'pcSendPop', 'pcBreathe',
    'makeGrip(', "'sess',1", "'files',1", "'side',-1",
    'colAnim', 'applyWidths', 'WLIM={sess:[180,320]',
    'kbdBtn',
]


APP_CSS_SELECTORS = [
    '.effort-pop{', '.effort-sw{', '.effort-switches{',
    '.voice-min-btn{', '.voice-rec-dot{animation:pcRecPulse',
    '.cx-head{', '.cx-bar{', '.cx-cards{', '.cx-rows{', '.cx-chart{', '.cx-mini{',
    '.mcp-list{', '.mcp-dot{', '.mcp-row{', '.mcp-dot.on{',
    '.model-ctx{', '.msg-tps-tip{', '.pc-tip{', '.part.pc-type{', 'pcTypeIn',
    '.pc-s-prof{padding:12px', '.pc-s-prof .pc-s-set{',
    '.voice-min-btn{',
]


RUST_MARKERS = [
    'fn switch_layout(app', 'layout_toggle_hotkey', 'VK_OEM_3', '"win:kbd"', '"win:lang"', 'current_layout_lang', 'kill_stale_cores()',
    '"pickFile" =>', 'Choose agent (.md)', 'opencode/agent', '.maximized(true)',
    'fn copy_dir_all', 'state.join("data")', 'XDG_CONFIG_HOME", state.join("config")',
    '"startVoiceInput"', 'fn asr_start', 'SherpaOnnxCreateOnlineRecognizer',
    'voice_capture_start', 'fn switch_layout', '.maximized(true)',
]


# UI surfaces: english and russian forms that must both exist in the JS bundle
LOCALIZATION_SURFACES = [
    ('app.js', 'Terminal', 'Терминал'),
    ('app.js', 'Changes', 'Изменения'),
    ('chat.js', 'Context', 'Контекст'),
    ('pickers.js', 'MCP', 'MCP'),
    ('desktop.js', 'Settings', 'Настройки'),
    ('desktop.js', 'Local project', 'Локальный проект'),
    ('chat.js', 'Message Liry…', 'Сообщение Лири…'),
    ('chat.js', 'New chat', 'Новый чат'),
    ('files.js', 'This session', 'Эта сессия'),
    ('files.js', 'Git status', 'Статус Git'),
    ('files.js', 'No changes in this session yet', 'В этой сессии пока нет изменений'),
    ('files.js', 'Working tree is clean', 'Рабочее дерево чистое'),
    ('files.js', 'Create', 'Создать'),
    ('files.js', 'New file', 'Новый файл'),
    ('files.js', 'New folder', 'Новая папка'),
    ('files.js', 'Folder', 'Папка'),
    ('files.js', 'File', 'Файл'),
    ('files.js', 'Rename', 'Переименовать'),
    ('files.js', 'Delete', 'Удалить'),
    ('term.js', 'Clear log', 'Очистить журнал'),
    ('term.js', 'running…', 'выполняется...'),
    ('pickers.js', 'Add agent', 'Добавить агента'),
    ('pickers.js', 'Connect a provider', 'Подключить провайдера'),
    ('pickers.js', 'Search providers', 'Поиск провайдеров'),
    ('pickers.js', 'New project', 'Новый проект'),
    ('pickers.js', 'Find bugs', 'Найти ошибки'),
    ('settings.js', 'Language', 'Язык'),
    ('settings.js', 'Text animation', 'Анимация текста'),
    ('chat.js', 'Reasoning effort', 'Уровень рассуждений'),
    ('chat.js', 'Persistent', 'Постоянный режим'),
    ('store.js', 'New session', 'Новая сессия'),
    ('store.js', 'Free', 'Бесплатные'),
    ('liry.js', 'Thought', 'Думала'),
    ('liry.js', 'Ran a command', 'Запустила команду'),
    ('liry.js', 'Sleeping', 'Спит'),
]

# things that must be GONE (removed features / regressions)
FORBIDDEN = [
    ('app/src/main/assets/ui/js/chat.js', 'FAST_SYS'),
    ('app/src/main/assets/ui/js/chat.js', "'pcFast'"),
    ('app/src/main/assets/ui/js/desktop.js', 'pcFast'),
    ('app/src/main/assets/ui/js/desktop.js', 'FastShimmer'),
    ('app/src/main/assets/ui/js/pickers.js', "curEffort=O.store.get('effort'"),
    ('app/src/main/assets/ui/js/desktop.js', 'giveBack'),
]

TR_RE = re.compile(r"(?:O\.tr|[^A-Za-z0-9_.]tr)\(\s*'((?:[^'\\]|\\.)*)'\s*,\s*'((?:[^'\\]|\\.)*)'\s*\)")


def read(path):
    with io.open(path, 'r', encoding='utf-8') as fh:
        return fh.read()


def js_files():
    return [f for f in os.listdir(JS_DIR) if f.endswith('.js')]


def css_files():
    return [f for f in os.listdir(CSS_DIR) if f.endswith('.css')]


def tr_pairs():
    """Extract every O.tr/tr('en','ru') pair from the UI bundle."""
    out = []
    for f in js_files():
        t = read(os.path.join(JS_DIR, f))
        for m in TR_RE.finditer(t):
            en, ru = m.group(1), m.group(2)
            line = t.count('\n', 0, m.start()) + 1
            out.append((f, line, en, ru))
    return out


def has_cyrillic(s):
    return bool(CYR.search(s))


def node_available():
    """node is used for --check smoke tests when present."""
    try:
        import subprocess
        subprocess.check_call(['node', '--version'], stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE)
        return True
    except Exception:
        return False
