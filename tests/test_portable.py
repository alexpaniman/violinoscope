import base64
import gzip
import json
import os
from contextlib import redirect_stderr
from io import StringIO
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import layouts
import report_io
import violinoscope
from tools.write_page import read_report, refresh
from trace_store import BlockStore, grouped_traces


class Portable(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.root = {'traceId':'0123456789abcdef0123456789abcdef', 'spanId':'0123456789abcdef',
                     'name':'Request', 'startTimeUnixNano':'1000000000', 'endTimeUnixNano':'1100000000'}
        self.doc = {'resourceSpans':[{'resource':{'attributes':[{'key':'dataset.name','value':{'stringValue':'Example'}}]},
                                   'scopeSpans':[{'spans':[self.root]}]}]}

    def run_cli(self, *args):
        return subprocess.run([sys.executable, str(ROOT/'violinoscope.py'), *args], cwd=self.folder,
                              capture_output=True, text=True)

    def test_chunks_respect_size_and_unit_boundaries(self):
        def ranges(*sizes):
            records = [{'blocks': [(0, n)], 'link_block': None} for n in sizes]
            return list(violinoscope.tree_chunks(records, byte_limit=1000))

        self.assertEqual(ranges(), [])
        self.assertEqual(ranges(400,600,1,2000,300,800), [(0,2),(2,3),(3,4),(4,5),(5,6)])
        self.assertEqual(ranges(*([1]*201)), [(0,200),(200,201)])

    def test_timeline_requires_contiguous_subtrees(self):
        rows = [('root',-1,0,50,0), ('first',0,0,20,0), ('second',0,20,30,0), ('child',1,5,10,0)]
        with self.assertRaisesRegex(ValueError, 'Noncontiguous span subtree'):
            violinoscope.encode_tree(rows, 0.05, {}, {}, 0, {}, [].extend)

    def test_tree_batches_preserve_global_parents_and_lane_flags(self):
        rows = [('root', -1, 0, 100, 0), ('task', 0, 10, 110, 1),
                ('child', 1, 20, 10, 0), ('child', 0, 50, 25, 2)]
        with BlockStore() as store:
            blocks = store.append_rows(rows, batch_size=2)
            self.assertEqual(len(blocks), 2)
            names = {'other': 0}
            flat = []
            timeline = violinoscope.encode_tree(store.rows(blocks), 0.1, {'task': 3}, {(5, 1): 2}, 5, names,
                                                flat.extend, batch_size=3)
        self.assertEqual(list(names), ['other', 'root', 'task', 'child'])
        self.assertEqual(flat, [1,-1,0,100,0, 2,0,10,110,2049, 3,1,20,10,0, 3,0,50,25,2])
        self.assertEqual(timeline, [0, 120000, 1, 3, 2, 2])

    def test_streamed_tree_batches_keep_one_array_and_share_only_the_chunk_dictionary(self):
        labels = {}
        rows = [('root', -1, 0, 6, 0), ('ns::a', 0, 1.001, 1, 0), ('δ', 0, 3, 3, 0)]
        with report_io.tree_chunk(self.folder, 4, labels) as append:
            for i, size in enumerate((1, 2, 3)):
                def encode(emit):
                    return violinoscope.encode_tree(rows, .006, {}, {}, i, labels, emit, batch_size=size)
                append(encode, [1,2,2], 'line\n"two" </script>')
        path = self.folder/'trees-0004.js'
        data = gzip.decompress(report_io.compressed_chunk(path, 4, 3, False))
        self.assertEqual(data, gzip.decompress(report_io.compressed_chunk(path, 4, 3, True)))
        chunk = json.loads(data)
        self.assertEqual(chunk['names'], ['root','ns::a','δ'])
        self.assertEqual(chunk['trees'], [{'rows': [0,-1,0,6,0,1,0,1.001,1,0,2,0,3,3,0],
                                           'links': [1,2,2], 'text': 'line\n"two" </script>',
                                           'timeline': [0,None,1]}]*3)
        path.write_bytes(path.read_bytes()[:-1])
        with self.assertRaisesRegex(ValueError, 'Incomplete span chunk'):
            report_io.compressed_chunk(path, 4, 3, False)

    def test_literal_and_glob_input_paths_with_equals(self):
        for i, name in enumerate(['run=[1].json', 'run=1.json', 'other.json'], 1):
            span = {**self.root, 'traceId': f'{i:032x}'}
            (self.folder/name).write_text(json.dumps(span))
        for pattern, count in [('run=[1].json', 1), ('M=run=[1].json', 1),
                               ('./run=*.json', 2), ('M=run=*.json', 2), ('run=*.json', 3)]:
            with self.subTest(pattern=pattern):
                result = self.run_cli(pattern, '-o', 'view')
                self.assertEqual(result.returncode, 0, result.stderr)
                summary = (self.folder/'view/data/summary.js').read_text().split('=', 1)[1]
                units = json.loads(summary.strip().rstrip(';'))['units']
                self.assertEqual(sorted(u['t'] for u in units), [f'{i:032x}' for i in range(1, count+1)])
                if pattern.startswith('M='):
                    self.assertTrue(all(u['ds']=='M' for u in units))

    def test_regenerate_directory_with_a_different_unit(self):
        spans = self.folder/'spans.json'
        spans.write_text(json.dumps(self.root))
        layout = {'format': 'violinoscope-layout', 'version': 5, 'unit': 'Request',
                  'tree': {'id': 'Request', 'span': 'Request'}}
        (self.folder/'layout.json').write_text(json.dumps(layout))
        result = self.run_cli('spans.json', '--layout', 'layout.json', '--split-data', '-o', 'view')
        self.assertEqual(result.returncode, 0, result.stderr)
        summary = self.folder/'view/data/summary.js'
        before = summary.read_bytes()
        spans.write_text(json.dumps({**self.root, 'name': 'Different unit'}))
        result = self.run_cli('spans.json', '--layout', 'layout.json', '--split-data', '-o', 'view')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(summary.read_bytes(), before)
        result = self.run_cli('spans.json', '--split-data', '-o', 'view')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.folder/'view/data/layout.js').read_text().strip(), 'window.EXPLORER_LAYOUT=null;')

    def test_icon_travels_with_the_viewer(self):
        (self.folder/'trace.json').write_text(json.dumps(self.doc))
        icon = base64.b64encode((ROOT/'web/favicon.svg').read_bytes()).decode('ascii')
        for args, output in [([], 'violinoscope.html'), (['--split-data', '-o', 'view'], 'view/index.html')]:
            result = self.run_cli('trace.json', *args)
            self.assertEqual(result.returncode, 0, result.stderr)
            head = (self.folder/output).read_text().partition('</head>')[0]
            self.assertEqual(head.count('rel="icon"'), 1)
            self.assertIn(f'href="data:image/svg+xml;base64,{icon}"', head)

    def test_offline_default_and_layout(self):
        file = self.folder/'spans.json'
        file.write_text(json.dumps(self.doc))
        preset = {'format':'violinoscope-layout','version':1,'unit':'Request','name':'Overview',
                  'paths':[['Request']], 'names':{'s0':'A </script><script>alert(1)</script>'}}
        (self.folder/'layout.json').write_text(json.dumps(preset))
        result = self.run_cli(str(file), '--layout', 'layout.json')
        self.assertEqual(result.returncode, 0, result.stderr)
        html = (self.folder/'violinoscope.html').read_text()
        self.assertNotIn('<script src=', html)
        self.assertNotIn('fonts.googleapis', html)
        self.assertNotIn('A </script>', html)
        self.assertIn('A <\\/script>', html)
        self.assertIn('"ds":"Example"', html)
        self.assertIn('"name":"Overview"', html)
        self.assertFalse((self.folder/'data').exists())

    def test_explicit_dataset_overrides_resource(self):
        file = self.folder/'spans.json'
        file.write_text(json.dumps(self.doc))
        result = self.run_cli('Override='+str(file))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('"ds":"Override"', (self.folder/'violinoscope.html').read_text())

    def test_fragmented_trace_joins_by_recording_without_crossing_datasets(self):
        def fragment(name, span, dataset):
            resource = {'attributes':[{'key':'dataset.name','value':{'stringValue':dataset}}]}
            data = {'resourceSpans':[{'resource':resource, 'scopeSpans':[{'spans':[span]}]}]}
            (self.folder/name).write_text(json.dumps(data))

        child = {**self.root, 'name':'Child', 'spanId':'2222222222222222', 'parentSpanId':self.root['spanId']}
        fragment('one.jsonl', self.root, 'Left')
        fragment('two.jsonl', child, 'Left')
        fragment('other.jsonl', self.root, 'Right')
        for inputs in [('two.jsonl','other.jsonl','one.jsonl'), ('*.jsonl',),
                       ('Left=one.jsonl','Right=other.jsonl','Left=two.jsonl'),
                       ('Left=one.jsonl','two.jsonl','other.jsonl')]:
            with self.subTest(inputs=inputs):
                result = self.run_cli(*inputs, '--unit', 'Request')
                self.assertEqual(result.returncode, 0, result.stderr)
                chunks = []
                summary,_ = read_report(self.folder/'violinoscope.html',chunks.append)
                self.assertEqual([u['ds'] for u in summary['units']], ['Left', 'Right'])
                self.assertEqual([len(t['rows']) for t in chunks[0]['trees']], [10, 5])
                self.assertEqual(chunks[0]['names'], ['Request','Child'])

    def test_services_in_one_recording_share_a_trace(self):
        child = {**self.root, 'name':'Child', 'spanId':'2222222222222222', 'parentSpanId':self.root['spanId']}
        resources = [{'resource':{'attributes':[{'key':'service.name','value':{'stringValue':service}}]},
                      'scopeSpans':[{'spans':[span]}]} for service,span in [('db',child),('web',self.root)]]
        (self.folder/'services.json').write_text(json.dumps({'resourceSpans':resources}))
        result = self.run_cli('services.json')
        self.assertEqual(result.returncode, 0, result.stderr)
        chunks = []
        summary,_ = read_report(self.folder/'violinoscope.html',chunks.append)
        self.assertEqual([u['ds'] for u in summary['units']], ['web'])
        self.assertEqual(chunks[0]['names'], ['Request','Child'])

    def test_partial_recording_labels_remain_trace_local_and_unambiguous(self):
        def fragment(span, name=None):
            tags = [{'key':'service.name','value':{'stringValue':'web'}}]
            if name:
                tags.append({'key':'dataset.name','value':{'stringValue':name}})
            return json.dumps({'resourceSpans':[{'resource':{'attributes':tags},
                                                 'scopeSpans':[{'spans':[span]}]}]})

        child = dict(self.root, name='Child', spanId='2222222222222222', parentSpanId=self.root['spanId'])
        other = dict(self.root, traceId='22222222222222222222222222222222')
        path = self.folder/'services.jsonl'
        for root, nested in [(fragment(self.root,'Run'),fragment(child)),
                             (fragment(self.root),fragment(child,'Run'))]:
            for first,last in [(root,nested),(nested,root)]:
                path.write_text('\n'.join([first,fragment(other),last]))
                result = self.run_cli(path.name,'--unit','Request')
                self.assertEqual(result.returncode,0,result.stderr)
                chunks = []
                summary,_ = read_report(self.folder/'violinoscope.html',chunks.append)
                self.assertEqual([u['ds'] for u in summary['units']], ['Run','web'])
                self.assertEqual([len(t['rows']) for t in chunks[0]['trees']],[10,5])

        # A service with no label cannot resolve a trace shared by two runs.
        path = self.folder/'Left.jsonl'
        path.write_text('\n'.join([fragment(self.root,'Left'),fragment(child),fragment(self.root,'Right')]))
        result = self.run_cli(path.name,'--unit','Request')
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertIn('keeping unlabelled spans separate',result.stderr)
        chunks = []
        summary,_ = read_report(self.folder/'violinoscope.html',chunks.append)
        self.assertEqual([u['ds'] for u in summary['units']], ['Left','Right'])
        self.assertEqual([len(t['rows']) for t in chunks[0]['trees']],[5,5])

    def test_resolved_fragments_preserve_duplicate_order_across_disk_batches(self):
        def items():
            for i,(name,ident) in enumerate([(None,'a'),('Run','b'),('Run','a'),(None,'c'),(None,'a')]):
                yield name,dict(trace='t', id=ident, start=i, end=i+1)

        for size in (1,2,3,5,50):
            result = list(grouped_traces(items(), batch_size=size, resolve=lambda key:key or 'Run'))
            [(name,spans,count)] = result
            self.assertEqual((name,list(spans),count,spans['a']['start']),('Run',['a','b','c'],5,4))

    def test_reject_wrong_unit_and_corrupt_lines(self):
        (self.folder/'spans.json').write_text(json.dumps(self.doc))
        (self.folder/'wrong.json').write_text(json.dumps({'unit':'Other','layout':{'v':4}}))
        result = self.run_cli('spans.json','--layout','wrong.json')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Layout is for', result.stderr)
        (self.folder/'broken.jsonl').write_text(json.dumps(self.doc)+'\n{invalid}\n')
        result = self.run_cli('broken.jsonl')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('broken.jsonl:2:', result.stderr)

    def test_reject_layout_cycle(self):
        with self.assertRaisesRegex(ValueError, 'cycle'):
            layouts.decode({'unit':'Request','layout':{'v':4,'groups':[['g1','Loop',['Request\x01A']]],
                            'parents':[['g1','Request\x01A\x01B']]}})

    def test_tempo_and_jaeger(self):
        spans = list(violinoscope.spans_from_document({'batches':self.doc['resourceSpans']}))
        self.assertEqual(spans[0]['dataset'], 'Example')
        spans = list(violinoscope.spans_from_document({'trace':self.doc}))
        self.assertEqual(spans[0]['name'], 'Request')
        trace = {'processes':{'p':{'serviceName':'Service'}},'spans':[{'traceID':'1','spanID':'2','processID':'p',
                 'operationName':'Request','startTime':1000,'duration':100,'references':[{'refType':'FOLLOWS_FROM','spanID':'3'}]}]}
        span = list(violinoscope.from_jaeger_trace(trace))[0]
        self.assertEqual(span['dataset'], 'Service')
        self.assertEqual(span['links'], [('3','reference')])

    def test_interleaved_fragments_keep_order_last_value_and_original_count(self):
        def span(trace, ident, start=1):
            return dict(trace=trace, id=ident, start=start, end=start+1, attrs={'name': 'a\n😀b'})
        spans = [span('B', 'x'), span('A', 'x'), span('A', 'y'), span('B', 'z'),
                 span('B', 'x', 7), span('C', 'w'), span('A', 'x', 9)]
        for size in (1, 2, 3, 7, 100):
            result = list(grouped_traces(((s['trace'],s) for s in spans), batch_size=size))
            self.assertEqual([(t, list(rows), n) for t, rows, n in result],
                             [('B', ['x', 'z'], 3), ('A', ['x', 'y'], 3), ('C', ['w'], 1)])
            self.assertEqual(result[0][1]['x'], spans[4])
            self.assertEqual(result[1][1]['x'], spans[6])

    def test_streaming_html_failure_preserves_previous_report(self):
        data = self.folder / 'data'
        data.mkdir()
        violinoscope.write_js(data/'summary.js', 'EXPLORER_SUMMARY', {'units': [{'k': 0}, {'k': 1}]})
        violinoscope.write_js(data/'layout.js', 'EXPLORER_LAYOUT', None)
        violinoscope.write_chunk(data, {'chunk': 0, 'names': ['Request'], 'trees': [{'rows': [0,-1,0,1,0]}]})
        target = self.folder / 'index.html'
        target.write_text('old report')
        with self.assertRaises(FileNotFoundError):
            violinoscope.write_page(self.folder)
        self.assertEqual(target.read_text(), 'old report')
        self.assertEqual(set(self.folder.iterdir()), {data, target})

    @unittest.skipUnless(os.name == 'posix', 'POSIX file modes')
    def test_refresh_keeps_permissions_on_html_and_split_recordings(self):
        (self.folder/'trace.json').write_text(json.dumps(self.doc))
        for output in ('report.html', 'report'):
            args = ['trace.json', '-o', output]
            if output == 'report':
                args.append('--split-data')
            first = self.run_cli(*args)
            self.assertEqual(first.returncode, 0, first.stderr)
            dest = self.folder/output
            modes = {dest: 0o640} if dest.is_file() else {
                dest/'index.html': 0o644, dest/'data/trees-0000.js': 0o600}
            for path, mode in modes.items():
                path.chmod(mode)
            second = self.run_cli(*args)
            self.assertEqual(second.returncode, 0, second.stderr)
            for path, mode in modes.items():
                self.assertEqual(path.stat().st_mode & 0o777, mode)

    def test_failed_directory_rebuild_restores_files_and_success_removes_stale_text(self):
        source = self.folder/'many.jsonl'
        output = self.folder/'out'
        data = output/'data'
        spans = [{**self.root, 'traceId':f'{i+1:032x}', 'attributes':[
            {'key':'db.query.text','value':{'stringValue':'old query text'}}]} for i in range(201)]
        source.write_text('\n'.join(map(json.dumps,spans)))
        args = [str(source), '--split-data', '-o', str(output)]
        first = self.run_cli(*args, '--with-text')
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertIn('old query text', (data/'trees-0001.js').read_text())
        (data/'trees-9999.js').write_text('unrelated')
        (output/'notes.txt').write_text('keep')

        def contents():
            return {p.relative_to(output): p.read_bytes() for p in output.rglob('*') if p.is_file()}

        previous = contents()
        source.write_text(source.read_text().replace('Request','Changed'))
        tree_chunk = violinoscope.tree_chunk
        replace = Path.replace

        def interrupt_write(folder, number, symbols):
            if number == 1:
                raise OSError('simulated disk full')
            return tree_chunk(folder,number,symbols)

        def interrupt_install(path, other):
            if path.name == 'summary.js' and path.parent != data and path.parent.name == 'data':
                raise OSError('simulated rename failure')
            return replace(path,other)

        for failure in (patch.object(violinoscope,'tree_chunk',interrupt_write),
                        patch.object(Path,'replace',interrupt_install)):
            errors = StringIO()
            with failure, patch.object(sys,'argv',['violinoscope.py',*args]), redirect_stderr(errors):
                with self.assertRaises(SystemExit):
                    violinoscope.main()
            self.assertIn('simulated', errors.getvalue())
            self.assertEqual(contents(), previous)
        source.write_text(json.dumps(self.root))
        latest = self.run_cli(*args)
        self.assertEqual(latest.returncode, 0, latest.stderr)
        self.assertFalse((data/'trees-0001.js').exists())
        self.assertNotIn('old query text', (data/'trees-0000.js').read_text())
        self.assertEqual((data/'trees-9999.js').read_text(),'unrelated')
        self.assertEqual((output/'notes.txt').read_text(),'keep')

    def test_directory_refresh_checks_chunk_identity_and_tree_count(self):
        (self.folder/'source.json').write_text(json.dumps(self.root))
        result = self.run_cli('source.json','-o','report')
        self.assertEqual(result.returncode,0,result.stderr)
        folder = self.folder/'report'
        target = folder/'index.html'
        original = target.read_bytes()
        chunk = folder/'data/trees-0000.js'
        valid = chunk.read_text()
        for text in (valid[:110], valid.replace('[0]=','[2]='), valid.replace('"chunk":0','"chunk":1'),
                     valid.replace('"trees":[','"trees":[{"rows":[0,-1,0,1,0]},')):
            with self.subTest(data=text[:100]):
                chunk.write_text(text)
                with self.assertRaises(ValueError):
                    report_io.write_page(folder)
                self.assertEqual(target.read_bytes(),original)
        for invalid in ([1],[0,2],[0,1,0],[-1]):
            with self.assertRaises(ValueError):
                report_io.chunk_sizes({'units':[{'k':k} for k in invalid]})

    def test_refresh_portable_report_from_its_recording(self):
        source = self.folder / 'sample.html'
        (self.folder / 'trace.json').write_text(json.dumps(self.doc))
        title = 'Trace <!-- <script> </script> / α'
        result = self.run_cli('trace.json', '--title', title, '-o', 'sample.html')
        self.assertEqual(result.returncode, 0, result.stderr)
        original = source.read_text()
        # A previous viewer stored the same metadata as a script assignment.
        prefix, marker, tail = original.partition('<script type="application/json" id="recording-summary">')
        self.assertTrue(marker)
        payload, _, suffix = tail.partition('</script>')
        self.assertNotIn('<', payload)
        self.assertEqual(json.loads(payload)['meta']['title'], title)
        legacy = prefix + '<script>window.EXPLORER_SUMMARY=' + payload + ';</script>' + suffix
        source.write_text(legacy.replace('</head>', '<script data-v="old">obsolete()</script></head>', 1))
        refresh(source, source)
        self.assertEqual(source.read_text(), original)
        chunks = []
        summary, layout = read_report(source, chunks.append)
        self.assertEqual(summary['meta']['title'], title)
        self.assertIsNone(layout)
        self.assertEqual(chunks[0]['names'], ['Request'])
        # A partial upload cannot replace the original on refresh.
        bad = self.folder / 'incomplete.html'
        bad.write_text(original.split('data-chunk="0"')[0])
        with self.assertRaises(ValueError):
            refresh(bad, source)
        self.assertEqual(source.read_text(), original)

    def test_large_collector_batches_and_legacy_cycles(self):
        large = {**self.root, 'attributes':[{'key':'large','value':{'stringValue':'x'*100000}}]}
        doc = {'resourceSpans':[{'scopeSpans':[{'spans':[large]}]}]}
        file = self.folder/'large.jsonl'
        file.write_text('\n'+json.dumps(doc)+'\n'+json.dumps(doc)+'\n')
        self.assertEqual(len(list(violinoscope.read_file(str(file)))), 2)
        with self.assertRaisesRegex(ValueError, 'cycle'):
            layouts.decode({'unit':'Request','layout':{'groups':[
                ['g1','First',['Request\x01A'],{'parent':'g2'}],
                ['g2','Second',['Request\x01B'],{'parent':'g1'}]]}})

    def test_different_roots_require_a_unit(self):
        first = self.doc['resourceSpans'][0]['scopeSpans'][0]['spans']
        first.append({**self.root, 'name':'Another operation','spanId':'123456789abcdef0'})
        file = self.folder/'roots.json'
        file.write_text(json.dumps(self.doc))
        result = self.run_cli(str(file))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('choose --unit', result.stderr)
        first[-1]['status'] = {'code':'STATUS_CODE_ERROR'}
        file.write_text(json.dumps(self.doc))
        result = self.run_cli(str(file))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('choose --unit', result.stderr)

    def test_labels_and_warmup_do_not_depend_on_query_text(self):
        file = self.folder/'labels.jsonl'
        spans = []
        for i, label in enumerate(['00001-q42-warmup.sql', '00001-q42.sql']):
            spans.append({**self.root,'traceId':f'{i+1:032x}', 'attributes':[
                {'key':'query.name','value':{'stringValue':label}},
                {'key':'db.query.text','value':{'stringValue':'redacted'}}]})
        file.write_text('\n'.join(map(json.dumps,spans)))
        result = self.run_cli(str(file),'--label-attr','query.name','--skip-label',r'.*-warmup\.sql$',
                              '--label-regex',r'^\d+-(?P<label>q\d+)')
        self.assertEqual(result.returncode,0,result.stderr)
        html=(self.folder/'violinoscope.html').read_text()
        self.assertIn('"l":"q42"',html)
        self.assertIn('"datasets":[["labels",1]]',html)

    def test_flow_attributes_are_configurable(self):
        child = {**self.root,'spanId':'fedcba9876543210','parentSpanId':self.root['spanId'],'name':'Job',
                 'attributes':[{'key':'custom.flow','value':{'stringValue':'async'}}]}
        root, child = violinoscope.from_otlp_span(self.root), violinoscope.from_otlp_span(child)
        from collections import defaultdict
        children = defaultdict(list, {root['id']:[child]})
        self.assertEqual(violinoscope.analyze_unit(root, children, 'custom.flow')['tree'][1][4], 1)

    def test_spawn_wait_and_nanoseconds(self):
        from collections import defaultdict
        job = {**self.root, 'spanId':'fedcba9876543210', 'parentSpanId':self.root['spanId'], 'name':'Job',
               'startTimeUnixNano':'1000000001', 'endTimeUnixNano':'1050000002',
               'attributes':[{'key':'parent.relation','value':{'stringValue':'spawn'}}]}
        wait = {**self.root, 'spanId':'abcdef0123456789', 'parentSpanId':self.root['spanId'], 'name':'Wait',
                'startTimeUnixNano':'1020000000', 'links':[{'traceId':self.root['traceId'], 'spanId':job['spanId'],
                    'attributes':[{'key':'link.relation','value':{'stringValue':'depends_on'}}]}]}
        root, job, wait = map(violinoscope.from_otlp_span, [self.root,job,wait])
        analyzed = violinoscope.analyze_unit(root, defaultdict(list,{root['id']:[job,wait]}))
        self.assertEqual(analyzed['tree'][1][2:], (0.001,50000.001,5))
        self.assertEqual(analyzed['tree'][2][4],0)
        self.assertEqual(analyzed['links'],[2,1,1])

    def test_cross_trace_and_legacy_link_attributes(self):
        from collections import defaultdict
        doc = {**self.root,'links':[{'traceId':'f'*32,'spanId':self.root['spanId'],
              'attributes':[{'key':'span.link.relation','value':{'stringValue':'depends_on'}}]}]}
        span = violinoscope.from_otlp_span(doc)
        result = violinoscope.analyze_unit(span,defaultdict(list))
        self.assertEqual(result['tree'][0][4],8)
        self.assertEqual(result['links'],[])
        self.assertEqual(violinoscope.from_otlp_span(doc,'custom')['links'][0][1],'')

    def test_overlapping_units_use_their_own_enclosing_request_labels(self):
        spans = []
        for i, label in enumerate(['q1', 'q2']):
            parent = {**self.root, 'spanId':f'{i+2:016x}', 'name':'Envelope',
                      'attributes':[{'key':'query.name','value':{'stringValue':label}}]}
            unit = {**self.root, 'spanId':f'{i+4:016x}', 'parentSpanId':parent['spanId']}
            spans.extend([parent, unit])
        path = self.folder/'overlap.jsonl'
        path.write_text('\n'.join(map(json.dumps,spans)))
        result = self.run_cli(str(path),'--unit','Request','--label-attr','query.name','-o','out')
        self.assertEqual(result.returncode,0,result.stderr)
        text = (self.folder/'out/data/summary.js').read_text()
        summary = json.loads(text.split('=',1)[1].rstrip().rstrip(';'))
        self.assertEqual([u['l'] for u in summary['units']],['q1','q2'])
        self.assertEqual([u['ms'] for u in summary['units']],[100,100])
