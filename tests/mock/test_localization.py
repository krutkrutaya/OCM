# -*- coding: utf-8 -*-
"""Localization tests: every O.tr/tr pair, key UI surfaces, no untranslated leftovers."""
import os
import re
import unittest

from liry_lib import (ROOT, JS_DIR, read, tr_pairs, js_files,
                      CYR, LOCALIZATION_SURFACES, KEY_JS)

PAIRS = tr_pairs()
BUNDLE = {}
for f in js_files():
    BUNDLE[f] = read(os.path.join(JS_DIR, f))
ALL_BUNDLE = '\n'.join(BUNDLE.values())

FILES_JS = BUNDLE['files.js']
CHAT_JS = BUNDLE['chat.js']
DESKTOP_JS = BUNDLE['desktop.js']
LIRY_JS = BUNDLE['liry.js']
STORE_JS = BUNDLE['store.js']


class TrPairs(unittest.TestCase):
    pass


def _make_pair_tests(f, line, en, ru, idx):
    base = 'test_pair_%s_L%d_%s' % (f.replace('.', '_'), line, re.sub(r'[^A-Za-z0-9]', '', en)[:24] or 'x')

    def t_en(self):
        self.assertTrue(en.strip(), '%s:%d: empty EN in O.tr' % (f, line))
    def t_ru(self):
        self.assertTrue(ru.strip(), '%s:%d: empty RU in O.tr' % (f, line))
    def t_scripts(self):
        if CYR.search(ru):
            self.assertFalse(CYR.search(en),
                '%s:%d: EN side contains Cyrillic: %r' % (f, line, en))
    def t_diff(self):
        if CYR.search(ru) and not CYR.search(en):
            self.assertNotEqual(en, ru, '%s:%d: EN == RU' % (f, line))
    return [t_en, t_ru, t_scripts, t_diff]


def _build_pair_tests():
    count = 0
    for (f, line, en, ru) in PAIRS:
        base = 'test_%s_L%d_%s' % (f.replace('.', '_'), line, re.sub(r'[^A-Za-z0-9]', '', en)[:24] or 'x')
        tests = _make_pair_tests(f, line, en, ru, 0)
        for i, fn in enumerate(tests):
            name = '%s_%04d' % (base, i)
            if len(name) > 180:
                name = name[:180]
            _register(TrPairs, name, fn)
            count += 1
    return count


def _register(cls, name, fn):
    fn.__name__ = name
    setattr(cls, name, fn)


PAIR_COUNT = _build_pair_tests()


class Surfaces(unittest.TestCase):
    pass


def _make_surface(f, en, ru):
    def t(self):
        self.assertIn(en, ALL_BUNDLE, 'missing EN: %r (expected in %s)' % (en, f))
        self.assertIn(ru, ALL_BUNDLE, 'missing RU: %r (expected in %s)' % (ru, f))
    return t


def _build_surfaces():
    count = 0
    for (f, en, ru) in LOCALIZATION_SURFACES:
        _register(Surfaces, 'test_surface_%05d_en' % abs(hash((f, en, ru))),
                  _make_surface(f, en, ru))
        count += 1
    return count


SURFACE_COUNT = _build_surfaces()


class NoLeftovers(unittest.TestCase):
    """Видимые поверхности ПК-порта не должны содержать «сырой» русский вне O.tr."""

    def test_changes_tab(self):
        for s in ("O.tr('This session','Эта сессия')", "O.tr('Git status','Статус Git')",
                  "O.tr('No changes in this session yet','В этой сессии пока нет изменений')",
                  "O.tr('Working tree is clean','Рабочее дерево чистое')", "O.tr('Diff unavailable','Diff недоступен')"):
            self.assertIn(s, FILES_JS, 'unwrapped RU string in files.js: ' + s)

    def test_term_tab(self):
        for s in ("O.tr('Clear log','Очистить журнал')", "O.tr('running…','выполняется...')"):
            self.assertIn(s, BUNDLE['term.js'], 'missing wrapped O.tr in term.js: ' + s)
        self.assertNotIn("title:'Очистить журнал'", BUNDLE['term.js'])

    def test_status_labels_bilingual(self):
        # русские подписи статусов живут только внутри пар с английской версией
        self.assertIn("'Работаю'", CHAT_JS)
        self.assertIn("'Working'", CHAT_JS)
        self.assertIn("'Writing a reply'", CHAT_JS)

    def test_liry_steps_bilingual(self):
        self.assertIn("O.tr(PAST[x.state].en, PAST[x.state].ru)", LIRY_JS)

    def test_fast_gone(self):
        self.assertNotIn('FAST_SYS', ALL_BUNDLE)
        self.assertNotIn('pcFast', ALL_BUNDLE)
        self.assertNotIn('FastShimmer', ALL_BUNDLE)

    def test_dead_effort_card_gone(self):
        self.assertNotIn("curEffort=O.store.get('effort'", BUNDLE['pickers.js'])

    def test_pc_persist_prompts_bilingual_source(self):
        self.assertIn('PERSIST_CONTINUE', CHAT_JS)
        self.assertIn('PERSIST_SYS', CHAT_JS)


if __name__ == '__main__':
    unittest.main(verbosity=1)
