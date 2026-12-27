# -*- coding: utf-8 -*-
"""Runner for the Liry Code PC mock test-suite.

Usage:
  python tests/mock/run.py            # run everything, print summary
  python tests/mock/run.py --count    # print the number of tests and exit
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))


def main():
    ci = '--ci' in sys.argv
    verbosity = 1 if ci else 2
    loader = unittest.TestLoader()
    suite = unittest.TestSuite()
    for mod in ('test_ui_rules', 'test_localization'):
        try:
            suite.addTests(loader.loadTestsFromModule(__import__(mod)))
        except Exception as e:  # noqa
            print('[mock] failed to load %s: %r' % (mod, e))
            raise
    count = suite.countTestCases()
    if '--count' in sys.argv:
        print('mock tests: %d' % count)
        return 0
    print('[mock] running %d tests...' % count)
    runner = unittest.TextTestRunner(verbosity=verbosity, stream=sys.stderr)
    result = runner.run(suite)
    print('[mock] pass=%d fail=%d err=%d of %d' % (
        result.testsRun - len(result.failures) - len(result.errors),
        len(result.failures), len(result.errors), result.testsRun))
    if ci:
        print('MOCK_CI_OK' if result.wasSuccessful() else 'MOCK_CI_FAIL')
    return 0 if result.wasSuccessful() else 1


if __name__ == '__main__':
    sys.exit(main())
