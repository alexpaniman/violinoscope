import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import layouts
import reports


class Reports(unittest.TestCase):
    def test_dataset_path_matches(self):
        rule = {'from': ['R', 'wrapper', 'step'], 'to': ['R', 'step']}
        reports.validate_matching({'main': {'only': True, 'rules': [rule]}}, {'main'}, 'R')
        skip = {'from': ['R', 'wrapper'], 'to': None}
        reports.validate_matching({'main': {'only': True, 'rules': [skip], 'admitted': [rule]}}, {'main'}, 'R')
        reports.validate_matching({'main': {'rules': [dict(skip, promoteTo=['R'])]}}, {'main'}, 'R')
        boundary = {'from': skip['from'], 'keep': False}
        reports.validate_matching({'main': {'only': True, 'subtrees': [boundary], 'rules': [skip]}}, {'main'}, 'R')
        for config in ({'other': {}}, {'main': {'rules': [rule, rule]}},
                       {'main': {'subtrees': []}},
                       {'main': {'only': True, 'subtrees': [], 'admitted': []}},
                       {'main': {'only': True, 'subtrees': [boundary, boundary]}},
                       {'main': {'only': True, 'subtrees': [dict(boundary, keep=1)]}},
                       {'main': {'only': True, 'subtrees': [dict(boundary, **{'from': ['R']})]}},
                       {'main': {'rules': [dict(skip, promoteTo=[])]}},
                       {'main': {'rules': [dict(skip, promoteTo=['Other'])]}},
                       {'main': {'rules': [dict(rule, promoteTo=['R'])]}},
                       {'main': {'rules': [rule], 'admitted': [rule]}},
                       {'main': {'rules': [{'from': ['R'], 'to': ['S', 'step']}]}},
                       {'main': {'only': 1}}):
            with self.assertRaises(ValueError):
                reports.validate_matching(config, {'main'}, 'R')

    def test_portable_validation_agrees(self):
        base = {'format': 'violinoscope-layout', 'version': 5, 'unit': 'R', 'name': 'Human',
                'tree': {'id': 'R', 'span': 'R', 'children': [{'id': 'keep', 'group': 'G', 'scope': ['A'],
                    'children': [{'id': 'a', 'span': 'A', 'sources': ['A', 'A2'], 'hidden': False}]}]},
                'view': {'mode': 'ms', 'stat': 'total', 'linear': True, 'range': [0, 500], 'axisMs': [0, 200]}}
        cases = [base]
        for bad in ('missing-id', 'duplicate-id', 'empty-sources', 'bad-view', 'bad-stat'):
            doc = copy.deepcopy(base)
            if bad == 'missing-id':
                del doc['tree']['children'][0]['id']
            elif bad == 'duplicate-id':
                doc['tree']['children'][0]['id'] = 'R'
            elif bad == 'empty-sources':
                doc['tree']['children'][0]['children'][0]['sources'] = []
            elif bad == 'bad-stat':
                doc['view']['stat'] = 'variance'
            else:
                doc['view']['axisMs'] = [10, 1]
            cases.append(doc)
        cases.extend(dict(base, view=value) for value in (None, False, '', 0, []))
        script = """const fs=require('fs'),vm=require('vm'),c={window:{TX:{}}};
        for(const f of ['definition-model','tree-model','layout-files'])vm.runInNewContext(fs.readFileSync('web/'+f+'.js','utf8'),c);
        process.stdout.write(JSON.stringify(JSON.parse(fs.readFileSync(0,'utf8')).map(d=>{try{return c.window.TX.layoutFiles.decode(d)}catch(e){return null}})));"""
        js = json.loads(subprocess.run(['node', '-e', script], input=json.dumps(cases), text=True,
                        cwd=ROOT, check=True, capture_output=True).stdout)
        for i, doc in enumerate(cases):
            if i == 0:
                self.assertEqual(layouts.decode(doc), js[i])
            else:
                with self.assertRaises(ValueError):
                    layouts.decode(doc)
                self.assertIsNone(js[i])
        old = {'format': 'violinoscope-layout', 'version': 4, 'unit': 'R', 'tree': {'span': 'R', 'children': [{'span': 'Keep'}]}}
        identity = layouts.decode(old)['layout']['main']['children'][0]['id']
        old['tree']['children'].insert(0, {'span': 'Unrelated'})
        self.assertEqual(layouts.decode(old)['layout']['main']['children'][1]['id'], identity)

    def test_pairing_uses_the_viewer_query_identity(self):
        report = {'paired': True, 'inputs': [{'id': 'M'}, {'id': 'A'}],
                  'views': [{'id': 'pair', 'left': ['M'], 'right': ['A']}]}
        cases = [
            (['q', 'q'], ['q', 'q'], '', True),
            (['q', 'q'], ['q'], '', False),
            (['q'], ['q'], 'other workload', False),
            (['deadbeef01'], ['deadbeef02'], '', False),
            ([None], [None], '', False),
        ]
        for left, right, workload, accepted in cases:
            with self.subTest(left=left, right=right, workload=workload):
                report['inputs'][1]['workload'] = workload
                units = [{'ds': ds, 'l': 'same display label', 'match': key}
                         for ds, keys in [('M', left), ('A', right)] for key in keys]
                if accepted:
                    reports.check_units(report, units)
                else:
                    with self.assertRaisesRegex(ValueError, 'paired view pair'):
                        reports.check_units(report, units)

    def test_extra_recordings_are_independent_of_pairing(self):
        for role in ('extra', 'leftOutlines', 'rightOutlines', 'markers'):
            report = {'paired': True, 'inputs': [{'id': key} for key in ('A', 'B', 'C')],
                      'views': [{'id': 'pair', 'left': ['A'], 'right': ['B'], role: ['C']}]}
            units = [{'ds': key, 'match': 'same' if key != 'C' else 'unrelated'} for key in ('A', 'B', 'C')]
            reports.check_units(report, units)
            units[1]['match'] = 'mismatch'
            with self.assertRaisesRegex(ValueError, 'paired view pair'):
                reports.check_units(report, units)

    def test_declarative_report_and_rejections(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            span = {'name': 'R', 'traceId': '1' * 32, 'spanId': '2' * 16,
                    'startTimeUnixNano': '1000000000', 'endTimeUnixNano': '1010000000',
                    'attributes': [{'key': 'query.name', 'value': {'stringValue': 'q1'}}]}
            raw = {'resourceSpans': [{'scopeSpans': [{'spans': [span]}]}]}
            (path / 'run=[1].json').write_text(json.dumps(raw))
            (path / 'run=1.json').write_text('[]')  # Would match if the literal path were expanded as a glob.
            preset = {'format': 'violinoscope-layout', 'version': 5, 'unit': 'R', 'name': 'Human',
                      'tree': {'id': 'R', 'span': 'R'}, 'view': {'axisMs': [0, 15], 'linear': True}}
            (path / 'layout.json').write_text(json.dumps(preset))
            spec = {'format': 'violinoscope-report', 'version': 1, 'unit': 'R', 'layout': 'layout.json',
                    'inputs': [{'id': 'M', 'path': 'run=[1].json'}, {'id': 'P', 'path': 'run=[1].json'}],
                    'views': [{'id': 'case', 'name': 'Case', 'left': ['M'], 'right': ['P']}],
                    'paired': True, 'options': {'label_attr': 'query.name'}}
            def render(doc):
                (path / 'report.json').write_text(json.dumps(doc))
                return subprocess.run([sys.executable, str(ROOT / 'violinoscope.py'), '--report', str(path / 'report.json'),
                    '-o', str(path / 'report.html')], capture_output=True, text=True)
            result = render(spec)
            self.assertEqual(result.returncode, 0, result.stderr)
            original = (path / 'report.html').read_bytes()
            self.assertIn(b'"s":"2222222222222222"', original)
            self.assertNotIn(str(path.resolve()).encode(), original)
            self.assertNotIn(b'run=[1].json', original)
            self.assertIn(reports.sha256(path / 'run=[1].json').encode(), original)
            for kind in ('identity', 'display-name', 'view', 'hash', 'mixedViolinsOnly', 'cohort'):
                bad = copy.deepcopy(spec)
                if kind == 'identity':
                    bad['inputs'][1]['id'] = 'M'
                elif kind == 'display-name':
                    bad['version'] = 2
                    bad['inputs'][0]['name'] = bad['inputs'][1]['id']
                elif kind == 'view':
                    bad['views'][0]['left'] = ['Unknown']
                elif kind == 'hash':
                    bad['inputs'][0]['sha256'] = '0' * 64
                elif kind == 'mixedViolinsOnly':
                    bad[kind] = 'false'
                else:
                    span['attributes'][0]['value']['stringValue'] = 'q2'
                    (path / 'other.json').write_text(json.dumps(raw))
                    bad['inputs'][1]['path'] = 'other.json'
                self.assertNotEqual(render(bad).returncode, 0, kind)
                self.assertEqual((path / 'report.html').read_bytes(), original)
