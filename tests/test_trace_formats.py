import gzip
import json
from pathlib import Path
import random
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from trace_formats import chrome_spans, perf_spans
from violinoscope import read_file


class Formats(unittest.TestCase):
    def test_chrome_jsonl_keeps_each_document_and_its_call_tree(self):
        events = [{'ph':'X', 'name':'Root', 'ts':0, 'dur':10},
                  {'ph':'X', 'name':'Child', 'ts':2, 'dur':1}]
        doc = {'traceEvents': events}
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'recording.jsonl.gz'
            with gzip.open(path, 'wt') as stream:
                stream.write('\n' + json.dumps(doc) + '\n\n' + json.dumps(events))
            first, child, second, other = read_file(str(path))
            self.assertNotEqual(first['trace'], second['trace'])
            for root, leaf in [(first, child), (second, other)]:
                self.assertEqual(root['attrs']['job.name'], path.stem)
                self.assertEqual((leaf['trace'], leaf['parent']), (root['trace'], root['id']))
            # Reformatting the original document must not change its identity.
            with gzip.open(path, 'wt') as stream:
                json.dump(doc, stream, indent=2)
            self.assertEqual(list(read_file(str(path))), [first, child])

    def test_chrome_nesting_precision_and_aggregate_counters(self):
        doc = {'beginningOfTime':1700000000000000,'traceEvents':[
            {'ph':'X','name':'Child','ts':1.001,'dur':2.002},
            {'ph':'X','name':'Root','ts':0,'dur':10},
            {'ph':'X','name':'Total Root','ts':0,'dur':10,'args':{'count':1}},
            {'ph':'B','name':'Duration','ts':5}, {'ph':'E','ts':7},
        ]}
        spans = list(chrome_spans(doc,'one.json'))
        self.assertEqual([s['name'] for s in spans],['Root','Child','Duration'])
        self.assertEqual(spans[1]['start']-spans[0]['start'],1001)
        self.assertEqual(spans[1]['end']-spans[1]['start'],2002)
        self.assertEqual(spans[1]['parent'],spans[0]['id'])
        self.assertEqual(spans[0]['attrs']['job.name'],'one')
        self.assertNotEqual(spans[0]['trace'], next(chrome_spans(doc,'two.json'))['trace'])

    def test_chrome_threads_and_unfinished_events(self):
        spans = list(chrome_spans([{'ph':'X','name':'Root','ts':0,'dur':10,'tid':1},
                                  {'ph':'X','name':'Other','ts':1,'dur':2,'tid':2}]))
        self.assertEqual([s['parent'] for s in spans],['',''])
        with self.assertRaisesRegex(ValueError,'unfinished'):
            list(chrome_spans([{'ph':'B','name':'Start','ts':0}]))

    def test_chrome_rounds_absolute_endpoints_to_nanoseconds(self):
        for events in [
            [dict(ph='B', ts=1.0006), dict(ph='E', ts=1.0012)],
            [dict(ph='X', ts=1.0006, dur=0.0006)],
        ]:
            span, = chrome_spans(events)
            self.assertEqual((span['start'], span['end']), (1000, 1001))
        with self.assertRaisesRegex(ValueError, 'negative duration'):
            list(chrome_spans([dict(ph='X', ts=1, dur=-0.0001)]))

    def check_chrome_stack(self, seed, mixed):
        rng = random.Random(seed)
        events, completed, expected = [], [], {}
        stacks = [[], []]
        now = 0

        def emit(tid, begin):
            stack = stacks[tid]
            if begin:
                name = f'call {len(expected)}'
                expected[name] = (stack[-1][0] if stack else None, now, None)
                complete = mixed and rng.randrange(2)
                stack.append((name, complete))
                if not complete:
                    events.append(dict(ph='B', tid=tid, ts=now, name=name))
            else:
                name, complete = stack.pop()
                caller, start, _ = expected[name]
                expected[name] = (caller, start, now)
                if complete:
                    completed.append(dict(ph='X', tid=tid, ts=start, dur=now-start, name=name))
                else:
                    events.append(dict(ph='E', tid=tid, ts=now))

        for _ in range(60):
            tid = rng.randrange(2)
            emit(tid, not stacks[tid] or rng.random() < 0.48)
            # Distinct timestamps give complete events an unambiguous containment tree.
            now += 1 if mixed else rng.randrange(2)
        for tid, stack in enumerate(stacks):
            while stack:
                emit(tid, False)
                if mixed:
                    now += 1
        rng.shuffle(completed)
        spans = list(chrome_spans(completed + events))
        names = {s['id']: s['name'] for s in spans}
        actual = {s['name']: (names.get(s['parent']), s['start']//1000, s['end']//1000)
                  for s in spans}
        self.assertEqual(actual, expected, f'seed {seed}')

    def test_chrome_event_stack_with_shared_boundaries(self):
        for seed in range(250):
            self.check_chrome_stack(seed, mixed=False)

    def test_chrome_shuffled_mixed_events(self):
        for seed in range(2000):
            self.check_chrome_stack(seed, mixed=True)

    def test_chrome_mixed_complete_and_duration_events(self):
        events = [dict(ph='B', name='Outer', ts=0), dict(ph='B', name='Inner', ts=2),
                  dict(ph='E', ts=8), dict(ph='E', ts=10),
                  dict(ph='X', name='Middle', ts=1, dur=8),
                  dict(ph='X', name='Leaf', ts=3, dur=1)]
        spans = list(chrome_spans(events))
        names = {s['id']: s['name'] for s in spans}
        self.assertEqual({s['name']: names.get(s['parent']) for s in spans},
                         {'Outer': None, 'Middle': 'Outer', 'Inner': 'Middle', 'Leaf': 'Inner'})

    def test_perf_periods_coalesce_common_stack_and_ignore_wall_gaps(self):
        text = '''clang++ 100/101 1.000000: 1000000 cpu-clock:u:
            aa leaf+0x10 (/clang)
            bb main (/clang)

clang++ 100/101 2.000000: 2000000 cpu-clock:u:
            cc other (void (*)(int)) (/clang)
            bb main (/clang)

clang++ 100/102 2.500000: 500000 task-clock:u:
            dd worker (/clang)
'''
        spans = list(perf_spans(text.splitlines()))
        root,main,leaf,other,worker_root,worker = spans
        self.assertEqual(root['end']-root['start'],3000000)
        self.assertEqual(main['end']-main['start'],3000000)
        self.assertEqual(leaf['name'],'leaf')
        self.assertEqual(leaf['end'],other['start'])
        self.assertEqual(leaf['parent'],main['id'])
        self.assertEqual(other['name'],'other (void (*)(int))')
        self.assertNotEqual(worker_root['trace'],root['trace'])
        self.assertEqual(worker_root['attrs']['profile.kind'],'sampled_cpu')

    def test_perf_rejects_cycles_and_malformed_samples(self):
        with self.assertRaisesRegex(ValueError,'not cycles'):
            list(perf_spans(['clang 1/1 1.000: 123 cycles:u:']))
        with self.assertRaisesRegex(ValueError,'unrecognized'):
            list(perf_spans(['unrecognized input']))


if __name__ == '__main__':
    unittest.main()
