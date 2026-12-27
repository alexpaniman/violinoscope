import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


CHECK = Path(__file__).resolve().parents[1] / 'tools' / 'check_workload.py'


class Workloads(unittest.TestCase):
    def setUp(self):
        report = dict(renderer='2d', units=20, spans=800, columns=3,
                      roles={'A': 'left'}, index={'paths': 100})
        run = dict(browser='147', report=report, paths=['Parse'], group=None)
        self.data = dict(renderer='default', density=1, continuous=True, stress=False, suggest=False,
                         extended=False, steps=12, edits=1, query=['P'], group=None, repeatPath=False,
                         runs=[run, copy.deepcopy(run)], summaryMs=dict(
                             addViolin=dict(n=2, p50=14, p95=16),
                             addViolinFull=dict(n=2, p50=70, p95=90),
                             zoomPhasesFrameGap=dict(n=22, p50=18, p95=25)))

    def run_check(self, *args, before=None):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'new.json'
            path.write_text(json.dumps(self.data))
            command = [sys.executable, CHECK, path, *args]
            if before is not None:
                old = path.with_name('before.json')
                old.write_text(json.dumps(before))
                command.extend(['--compare', old])
            return subprocess.run(command, capture_output=True, text=True)

    def test_completion_and_first_response_are_separate(self):
        result = self.run_check('--p95', 'addViolin=16', '--p95', 'addViolinFull=85')
        self.assertEqual(result.returncode, 1)
        self.assertIn('OK 16 ms', result.stdout)
        self.assertIn('OVER 85 ms', result.stdout)

    def test_changed_renderer_and_coalesced_events(self):
        old = copy.deepcopy(self.data)
        for run in old['runs']:
            run['report']['renderer'] = 'webgl'
        old['summaryMs']['zoomPhasesFrameGap'].update(n=20, p95=28)
        result = self.run_check('--p95', 'zoomPhasesFrameGap=25', before=old)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('webgl to 2d', result.stdout)
        self.assertIn('-3.0', result.stdout)

    def test_find_queries_must_match(self):
        old = copy.deepcopy(self.data)
        self.data['find'] = None
        self.assertEqual(self.run_check(before=old).returncode, 0)
        self.data['find'] = 'Function'
        old['find'] = 'Function 304'
        self.assertIn('differ in find', self.run_check(before=old).stderr)

    def test_mismatched_results_and_limits_do_not_pass(self):
        old = copy.deepcopy(self.data)
        for run in old['runs']:
            run['paths'] = ['Other']
        self.assertIn('differ in chosen', self.run_check(before=old).stderr)
        old['runs'][0]['paths'] = ['Parse']
        self.assertIn('Inconsistent chosen', self.run_check(before=old).stderr)
        for value in ('missing=10', 'addViolin=nan', 'addViolin=inf', 'addViolin=-1'):
            self.assertEqual(self.run_check('--p95', value).returncode, 2, value)
        self.data['summaryMs']['addViolinFull']['p95'] = float('nan')
        self.assertEqual(self.run_check().returncode, 2)

    def test_control_cycles_must_match_even_when_scrolling_is_continuous(self):
        baseline = copy.deepcopy(self.data)
        for key in ('displayCycles', 'durationCycles'):
            with self.subTest(key=key):
                self.data[key] = 0
                self.assertEqual(self.run_check(before=baseline).returncode, 0)
                self.data[key] = 1
                self.assertEqual(self.run_check(before=baseline).returncode, 2)
                del self.data[key]

    def test_group_and_scroll_comparisons_require_equivalent_work(self):
        self.data['group'] = 'Parse'
        for run in self.data['runs']:
            run['group'] = dict(paths=20, selectors=3, columns=7, points=140, travel=0)
            run['wide'] = dict(columns=77, points=800, travel=2000, end=1999.9)
        old = copy.deepcopy(self.data)
        for run in old['runs']:
            run['wide']['end'] = 2000
        self.assertEqual(self.run_check(before=old).returncode, 0)
        for key, field in [('group', 'selectors'), ('group', 'columns'), ('wide', 'points'), ('wide', 'travel')]:
            with self.subTest(key=key, field=field):
                changed = copy.deepcopy(old)
                for run in changed['runs']:
                    run[key][field] += 1
                self.assertEqual(self.run_check(before=changed).returncode, 2)

    def test_invalid_summaries_and_missing_samples(self):
        self.data['continuous'] = False
        old = copy.deepcopy(self.data)
        old['summaryMs']['addViolin']['n'] = 1
        self.assertEqual(self.run_check(before=old).returncode, 2)
        for invalid in [dict(n=1.5, p50=1, p95=1), dict(n=1, p50=1, p95=2, max=1)]:
            self.data['summaryMs']['addViolin'] = invalid
            self.assertEqual(self.run_check().returncode, 2)
        self.data['summaryMs'] = [1]
        self.assertEqual(self.run_check().returncode, 2)

    def test_comparisons_require_the_same_engine(self):
        old = copy.deepcopy(self.data)
        self.data['engine'] = 'chromium'
        self.data['startClock'] = 'event'
        self.assertEqual(self.run_check(before=old).returncode, 0)
        self.data['startClock'] = 'capture'
        self.assertIn('differ in startClock', self.run_check(before=old).stderr)
        self.data['engine'] = 'webkit'
        self.assertIn('WebKit 147', self.run_check().stdout)
        self.assertIn('differ in engine', self.run_check(before=old).stderr)

    def test_memory_diagnostics_stay_separate_from_uninterrupted_edits(self):
        old = copy.deepcopy(self.data)
        self.data['memoryEvery'] = 1
        for run in self.data['runs']:
            run['editMiB'] = [dict(edit=1, usedSize=35.1, backingStorageSize=21.4, nodes=4200)]
        result = self.run_check()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('Run 2 · edit 1 · heap 35.1 MiB · backing storage 21.4 MiB · 4,200 DOM nodes', result.stdout)
        self.assertIn('differ in memoryEvery', self.run_check(before=old).stderr)
