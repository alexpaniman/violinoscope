#!/usr/bin/env python3
"""Synthetic example with four recordings and three paths to Run rules."""
import argparse
import json
from pathlib import Path
import random
import subprocess
import sys
import tempfile


HERE = Path(__file__).resolve().parent
PROJECTS = ('Main', 'Next', 'Lab', 'Fork')


def recording(project):
    """The same query runs once per input. Only Fork verifies its plan."""
    for q in range(1, 65):
        rng = random.Random(q)
        start = 1_700_000_000_000 + 1000 * q

        def span(ident, name, begin, end, parent=1):
            return dict(traceId=f'{q:032x}', spanId=f'{ident:016x}', name=name,
                        parentSpanId=f'{parent:016x}' if parent else '',
                        startTimeUnixNano=str((start + begin) * 1_000_000),
                        endTimeUnixNano=str((start + end) * 1_000_000))

        parse = rng.randint(4, 12)
        rewrite = rng.randint(3, 7)
        fold = rng.randint(6, 14)
        push = rng.randint(10, 32)
        join = rng.randint(8, 24)
        if project in ('Lab', 'Fork'):
            push //= 2
        cost = rng.randint(12, 38)
        verify = rng.randint(5, 12) if project == 'Fork' else 0
        emit = rng.randint(6, 16)

        # Fork runs the rules alongside Optimize, just after the cost model.
        rules_start = parse + rewrite + (cost if project == 'Fork' else 0)
        rules_end = rules_start + fold + push + join
        cost_start = parse + rewrite if project == 'Fork' else rules_end
        finish = max(cost_start + cost, rules_end)
        unit = span(1, 'Compile query', 0, finish + verify + emit, None)
        unit['attributes'] = [dict(key='query.name', value=dict(stringValue=f'Query {q:02d}'))]
        yield unit
        yield span(2, 'Parse', 0, parse)
        yield span(3, 'Optimize', parse, cost_start + cost)
        yield span(4, 'Rewrite', parse, rules_end if project in ('Main', 'Next') else parse + rewrite, 3)
        parent = {'Main': 4, 'Next': 4, 'Lab': 3, 'Fork': 1}[project]
        yield span(5, 'Run rules', rules_start, rules_end, parent)
        yield span(6, 'Fold constants', rules_start, rules_start + fold, 5)
        yield span(7, 'Push predicates', rules_start + fold, rules_start + fold + push, 5)
        yield span(8, 'Reorder joins', rules_end - join, rules_end, 5)
        yield span(9, 'Run cost model', cost_start, cost_start + cost, 3)
        if verify:
            yield span(10, 'Verify plan', finish, finish + verify)
        yield span(11, 'Emit code', finish + verify, finish + verify + emit)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('-o', '--output', default='out-compilers.html')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        inputs = []
        for project in PROJECTS:
            path = Path(tmp) / (project + '.jsonl')
            path.write_text(''.join(json.dumps(s) + '\n' for s in recording(project)))
            inputs.append(f'{project}={path}')
        subprocess.run([sys.executable, HERE.parents[1] / 'violinoscope.py', *inputs,
                        '--title', 'Synthetic compiler example · Setup and violin modes',
                        '--unit', 'Compile query', '--label-attr', 'query.name', '--timeline', 'unit',
                        '--group-by', 'dataset', '--left', 'Main,Next', '--right', 'Lab,Fork',
                        '--layout', HERE / 'compilers.layout.json', '-o', args.output], check=True)


if __name__ == '__main__':
    main()
