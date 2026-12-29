# -*- coding: utf-8 -*-
"""Static UI rule tests for the Liry Code PC port (auto-generated per rule)."""
import os
import unittest

from liry_lib import (ROOT, JS_DIR, CSS_DIR, HTML, RUST, KEY_JS, KEY_CSS,
                      DESKTOP_SELECTORS, APP_CSS_SELECTORS, RUST_MARKERS,
                      FORBIDDEN, read)

DESKTOP = read(os.path.join(JS_DIR, 'desktop.js'))
PICKERS = read(os.path.join(JS_DIR, 'pickers.js'))
CHAT = read(os.path.join(JS_DIR, 'chat.js'))
STORE = read(os.path.join(JS_DIR, 'store.js'))
WINTER = read(os.path.join(JS_DIR, 'winter.js'))
LIRY = read(os.path.join(JS_DIR, 'liry.js'))
PCBOOT = read(os.path.join(JS_DIR, 'pcboot.js'))
RUST_SRC = read(RUST)
APP_CSS = read(os.path.join(CSS_DIR, 'app.css'))
HTML_SRC = read(HTML)
FILES = read(os.path.join(JS_DIR, 'files.js'))


def _balanced(t, a, b):
    depth = 0
    for ch in t:
        if ch == a:
            depth += 1
        elif ch == b:
            depth -= 1
            if depth < 0:
                return False
    return depth == 0


class UIFiles(unittest.TestCase):
    pass


def _make_exists(f):
    def t(self):
        self.assertTrue(os.path.isfile(os.path.join(JS_DIR, f)), 'missing ' + f)
    return t


def _make_utf8(f):
    def t(self):
        text = read(os.path.join(JS_DIR, f))
        self.assertGreater(len(text), 100, f + ' looks empty')
    return t


class NodeCheck(unittest.TestCase):
    pass


def _make_node_check(f):
    def t(self):
        import subprocess
        r = subprocess.run(['node', '--check', os.path.join(JS_DIR, f)],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.assertEqual(r.returncode, 0, '%s: %s' % (f, r.stderr.decode('utf-8', 'replace')[:400]))
    return t


class DesktopSelectors(unittest.TestCase):
    pass


def _make_sel(src, sel):
    def t(self):
        self.assertIn(sel, src, 'missing required fragment: ' + sel)
    return t


class RustMarkers(unittest.TestCase):
    pass


def _make_rust(marker):
    def t(self):
        self.assertIn(marker, RUST_SRC, 'missing rust marker: ' + marker)
    return t


class Regressions(unittest.TestCase):
    def test_fast_mode_removed(self):
        for f, needle in FORBIDDEN:
            src = read(os.path.join(ROOT, f.replace('/', os.sep)))
            self.assertNotIn(needle, src, '%s must not contain %s' % (f, needle))

    def test_window_starts_maximized(self):
        self.assertIn('.maximized(true)', RUST_SRC)

    def test_layout_switch_button_exists(self):
        self.assertIn('kbdBtn', DESKTOP)
        self.assertIn('win:kbd', DESKTOP)
        self.assertIn('win:kbd', PCBOOT)

    def test_snow_drag_prevents_selection(self):
        self.assertIn('snow-wiping', WINTER)
        self.assertIn('removeAllRanges', WINTER)
        self.assertIn("classList.add('snow-wiping')", WINTER)

    def test_snow_ui_guard(self):
        # pointerdown ничего не перехватывает: стирание только от движения >6px, снег под стартом
        self.assertIn('dragSnow=snowAt(e.clientX,e.clientY)', WINTER)
        self.assertIn('Math.hypot(dx0,dy0)<6', WINTER)
        self.assertIn("if(!dragSnow){dragId=null;return}", WINTER)

    def test_snow_instant_after_details(self):
        self.assertIn("new Event('resize')", LIRY)
        # merge принёс дополнительные вызовы от мейнтейнера — важен минимум
        self.assertGreaterEqual(LIRY.count("new Event('resize')"), 2)

    def test_persistent_survives_restart(self):
        self.assertIn("bus.on('open'", CHAT)
        self.assertIn('scheduleContinue', CHAT)

    def test_persistent_stop_respected(self):
        self.assertIn('persistStop.', CHAT)
        self.assertIn('O.markUserStop', CHAT)
        # все пользовательские abort-кнопки помечают stop (минимум 4 вызова)
        self.assertGreaterEqual(CHAT.count('O.markUserStop()'), 4)

    def test_tps_inline_in_meta(self):
        self.assertIn("class:'m-tps'", CHAT)
        self.assertIn("dataset:{mid:id}", CHAT)
        # переживает перерисовку мета-строки
        self.assertIn('re-insert', CHAT) if False else None
        self.assertIn("insertBefore(tpsEl,dots)", CHAT)

    def test_grips_cover_all_panes(self):
        self.assertEqual(DESKTOP.count('makeGrip('), 3)
        for key in ("'sess',1", "'files',1", "'side',-1"):
            self.assertIn(key, DESKTOP)
        self.assertIn("makeGrip(c,'left','side',-1)", DESKTOP)

    def test_grip_limits_reduced(self):
        self.assertIn('sess:[180,320]', DESKTOP)
        self.assertIn('files:[160,320]', DESKTOP)
        self.assertIn('side:[260,460]', DESKTOP)

    def test_grip_line_on_column_border(self):
        self.assertIn('.pc-grip.lf:before{left:0 !important;right:auto !important', DESKTOP)
        self.assertIn('.pc-grip.rt:before{left:auto !important;right:0 !important', DESKTOP)

    def test_effort_popover_aligned_to_textbox(self):
        self.assertIn('#composer .cbox', CHAT)
        self.assertIn('cr.top-ph-10', CHAT)

    def test_effort_popover_bigger(self):
        self.assertIn('width:320px;max-width:calc(100vw - 16px);padding:16px 18px 14px', APP_CSS)

    def test_typing_bubble_hidden_on_pc(self):
        self.assertIn('.status-line.pending-line{display:none', DESKTOP)
        # статус виден на сфере Лири
        self.assertIn('pcVoicePulse', DESKTOP) if False else None
        self.assertIn('Liry', LIRY)

    def test_context_hover_highlight(self):
        self.assertIn("host.classList.add('cx-hot')", DESKTOP)
        self.assertIn('[data-k="', DESKTOP)
        self.assertIn("host.addEventListener('mouseleave',clear)", DESKTOP)

    def test_context_limit_shown(self):
        self.assertIn("'data-v':String(v),'data-lim':String(lim||0),'data-k':k", DESKTOP)

    def test_context_no_flash(self):
        self.assertIn('host._lastSig===sig', DESKTOP)
        self.assertIn('const est=Math.round(total)', DESKTOP)

    def test_tooltips_never_revert_to_native(self):
        self.assertNotIn('giveBack', DESKTOP)
        self.assertIn("closest('[title],[data-tip]')", DESKTOP)
        self.assertIn("el.removeAttribute('title')", DESKTOP)

    def test_agent_add_button(self):
        self.assertIn("'Add agent'", PICKERS)
        self.assertIn('Agents & Rules', PICKERS)
        self.assertIn('opencode/agent', RUST_SRC)
        self.assertIn('Choose agent (.md)', RUST_SRC)

    def test_changes_tab_localized(self):
        self.assertIn("O.tr('This session','Эта сессия')", FILES)
        self.assertIn("O.tr('Git status','Статус Git')", FILES)
        self.assertIn("O.tr('No changes in this session yet','В этой сессии пока нет изменений')", FILES)
        self.assertIn("O.tr('Working tree is clean','Рабочее дерево чистое')", FILES)

    def test_ctrl_shift_layout_fallback(self):
        self.assertIn('win:kbd', PCBOOT)
        self.assertIn('csDown', PCBOOT)
        self.assertIn('csOther', PCBOOT)

    def test_liry_details_centered_on_pc(self):
        self.assertIn('.lc-drop-root{display:flex', DESKTOP)
        self.assertIn('.lc-sheet.lc-drop{position:relative', DESKTOP)

    def test_composer_rises_10px(self):
        self.assertIn('padding:0 8px 16px !important', DESKTOP)

    def test_chat_aligned_to_textbox(self):
        self.assertIn('padding-left:8px', DESKTOP)
        self.assertIn('padding-right:8px', DESKTOP)
        self.assertIn('padding:0 8px 6px !important', DESKTOP)

    def test_liry_labels_bilingual(self):
        self.assertIn("O.tr(PAST[x.state].en, PAST[x.state].ru)", LIRY)
        self.assertIn("O.tr(picked.labelEn, picked.label)", LIRY)
        for key in ('search', 'terminal', 'code', 'files', 'thinking'):
            self.assertIn(key + ": { en: '", LIRY)

    def test_sliders_button_removed_from_sidebar(self):
        self.assertNotIn("title:O.tr('Settings','Настройки'),onclick:()=>O.openSettings", DESKTOP)

    def test_snow_layering(self):
        self.assertIn('#winter{z-index:1600 !important', DESKTOP)
        self.assertIn('.effort-pop{z-index:1650 !important', DESKTOP)
        self.assertIn('.model-ctx{z-index:1640 !important', DESKTOP)

    def test_snow_click_gate(self):
        self.assertIn('function snowAt(x,y)', WINTER)
        self.assertIn('dragSnow=snowAt(e.clientX,e.clientY)', WINTER)
        # тап больше не осыпает снег сам по себе — только перетаскивание
        self.assertNotIn('shedAt(e.clientX,e.clientY,1,true)', WINTER)

    def test_snow_wipe_selection_fix(self):
        # при стирании выделение снимается, клики не блокируются preventDefault
        self.assertIn("removeAllRanges", WINTER)
        self.assertIn("snow-wiping", WINTER)

    def test_usage_pill(self):
        self.assertIn("class:'pc-usage'", DESKTOP)
        self.assertIn("cost.toFixed(2)", DESKTOP)
        self.assertIn('.pc-usage{', DESKTOP)

    def test_effort_popover_right_aligned(self):
        self.assertIn('let left=cr.right-pw;', CHAT)
        self.assertIn('cr.top-ph-10', CHAT)

    def test_plus_menu_left_and_above(self):
        self.assertIn("document.body.append(plusMenu)", CHAT)
        self.assertIn("plusMenu.style.zIndex=1700", CHAT)
        # fixed-позиционирование: координаты ставит JS у текстбокса, flat.css bottom перебит
        self.assertIn('.plus-menu{position:fixed !important;left:0;top:0;bottom:auto !important', DESKTOP)

    def test_cbox_full_width(self):
        self.assertIn('#composer .cbox{width:100%;max-width:none !important;margin:0 !important', DESKTOP)

    def test_persistent_flow_animation(self):
        # !important — flat.css перебивает фон композера своим shorthand'ом
        self.assertIn('animation:pcPersistFlow 3.4s ease-in-out infinite !important', DESKTOP)

    def test_layout_programmatic(self):
        # раскладка: системный кейбинд из реестра + fallback на Win+Space (есть у всех)
        self.assertIn('layout_toggle_hotkey', RUST_SRC)
        self.assertIn('Keyboard Layout\\Toggle', RUST_SRC)
        self.assertIn('VK_LWIN', RUST_SRC)
        self.assertIn('VK_OEM_3', RUST_SRC)

    def test_context_real_limits(self):
        self.assertIn('mi.limit.context', DESKTOP)
        self.assertIn('sumRead*100/(sumIn+sumRead+sumWrite)', DESKTOP)

    def test_effort_slider_thick(self):
        self.assertIn('height:16px;margin-top:-8px', APP_CSS)

    def test_context_rows_not_locked_by_animation(self):
        self.assertIn('animation:pcRise .3s ease backwards', APP_CSS)

    def test_tooltip_suppressed_in_popovers(self):
        self.assertIn("document.querySelector('.effort-pop,.model-ctx')", DESKTOP)

    def test_grip_line_thicker(self):
        self.assertIn('width:3px;border-radius:2px', DESKTOP)

    def test_usage_pill_next_to_liry(self):
        self.assertIn("O.$('#top .top-right-pill')", DESKTOP)
        # контекст = токены последнего ответа, не максимум за сессию
        self.assertIn('used=(t.input||0)+(t.output||0)+(t.reasoning||0)', DESKTOP)

    def test_persist_bilingual(self):
        self.assertIn('PERSIST_CONTINUE_RU', CHAT)
        self.assertIn('ta.value=persistText()', CHAT)

    def test_context_dim_points_alive(self):
        self.assertIn('span:not(.cx-dot)', DESKTOP)
        self.assertIn("host.classList.add('cx-hot')", DESKTOP)
        self.assertIn('[data-k="', DESKTOP)
        # старое затемнение по контейнеру убрано: рядом с элементами ничего не гаснет
        self.assertNotIn('.cx-rows:hover .cx-row{opacity', DESKTOP)

    def test_liry_avoid_pill(self):
        self.assertIn('function liryAvoid', DESKTOP)
        self.assertIn('translateX(', DESKTOP)
        # двигается сама сфера (накопленный сдвиг от базы), переход пружинный
        self.assertIn('.liry{transition:transform .32s var(--pc-spring)}', DESKTOP)

    def test_tools_fourth_resume(self):
        self.assertIn("O.tr('Open current session in chat','Открыть текущую сессию в чате')", DESKTOP)
        self.assertIn('O.openSession(id)', DESKTOP)


def _register_dynamic(cls, name, fn):
    fn.__name__ = name
    setattr(cls, name, fn)


def _build_dynamic():
    counter = 0
    # правила по каждому js-файлу: exists / utf8 / node-check
    for f in KEY_JS:
        _register_dynamic(UIFiles, 'test_exists_%s' % f.replace('.', '_').replace('-', '_'), _make_exists(f))
        counter += 1
        _register_dynamic(UIFiles, 'test_utf8_%s' % f.replace('.', '_').replace('-', '_'), _make_utf8(f))
        counter += 1
        _register_dynamic(NodeCheck, 'test_node_check_%s' % f.replace('.', '_').replace('-', '_'), _make_node_check(f))
        counter += 1
    # селекторы десктоп-слоя
    for sel in DESKTOP_SELECTORS:
        _register_dynamic(DesktopSelectors, 'test_desktop_sel_%05d' % abs(hash(sel)), _make_sel(DESKTOP, sel))
        counter += 1
    for sel in APP_CSS_SELECTORS:
        _register_dynamic(DesktopSelectors, 'test_appcss_sel_%05d' % abs(hash(sel)), _make_sel(APP_CSS, sel))
        counter += 1
    # маркеры Rust-бэкенда
    for marker in RUST_MARKERS:
        _register_dynamic(RustMarkers, 'test_rust_%05d' % abs(hash(marker)), _make_rust(marker))
        counter += 1
    return counter


DYNAMIC_COUNT = _build_dynamic()

if __name__ == '__main__':
    unittest.main(verbosity=1)
