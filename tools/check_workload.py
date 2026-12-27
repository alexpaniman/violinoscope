#!/usr/bin/env python3
"""Summarize tests/workload_bench.py results and check optional p95 limits in ms."""
import argparse
import json
import math
from pathlib import Path


def read(path):
    data = json.loads(path.read_text())
    runs = data['runs']
    if not runs or not isinstance(data['summaryMs'], dict) or not data['summaryMs']:
        raise ValueError(f'No measurements in {path}')
    for action, sample in data['summaryMs'].items():
        if not (type(sample['n']) is int and sample['n'] > 0 and
                0 <= sample['p50'] <= sample['p95'] <= sample.get('max', sample['p95']) < math.inf):
            raise ValueError(f'Invalid measurement for {action} in {path}')
    return data


def plot_size(plot):
    # Subpixel rounding at the end of a scroll can differ between runs.
    # Require the same amount of content and the same requested distance.
    if plot is not None:
        return plot['columns'], plot['points'], plot['travel']


def conditions(data):
    # A view can choose a different renderer after a code change. Report it,
    # but compare the requested mode. Native wheel coalescing can vary too.
    options = {k: data[k] for k in ('renderer', 'density', 'continuous', 'stress', 'suggest',
                                    'extended', 'steps', 'edits', 'query', 'group', 'repeatPath')}
    runs = data['runs']
    options['runs'] = len(runs)
    options['engine'] = data.get('engine', 'chromium')
    options['startClock'] = data.get('startClock', 'event')
    options['memoryEvery'] = data.get('memoryEvery', 0)
    options['displayCycles'] = data.get('displayCycles', 0)
    options['durationCycles'] = data.get('durationCycles', 0)
    options['find'] = data.get('find') or None
    options['actions'] = {name: None if data['continuous'] else sample['n']
                          for name, sample in data['summaryMs'].items()}
    for run in runs:
        report = run['report']
        group = run['group']
        actual = dict(browser=run['browser'], spans=report['spans'], units=report['units'],
                      columns=report['columns'], roles=report['roles'], paths=report['index']['paths'],
                      chosen=run['paths'], wide=plot_size(run.get('wide')),
                      grouped=group and (group['paths'], group['selectors'], plot_size(group)))
        for key, value in actual.items():
            if options.setdefault(key, value) != value:
                raise ValueError(f'Inconsistent {key} across runs')
    return options


def budget(value):
    action, _, amount = value.partition('=')
    try:
        ms = float(amount)
    except ValueError:
        ms = math.nan
    if not action or not 0 <= ms < math.inf:
        raise argparse.ArgumentTypeError('Expected ACTION=MS with a nonnegative finite limit')
    return action, ms


def check(data, before, limits):
    current = conditions(data)
    samples = data['summaryMs']
    if before is not None:
        prior = conditions(before)
        changed = [key for key, value in current.items() if prior[key] != value]
        if changed:
            raise ValueError('Workloads differ in ' + ', '.join(changed))
    missing = limits.keys() - samples.keys()
    if missing:
        raise ValueError('No measurements for ' + ', '.join(sorted(missing)))

    def renderer(result):
        return ', '.join(sorted({run['report']['renderer'] or 'none' for run in result['runs']}))

    modes = (renderer(before) + ' to ' if before else '') + renderer(data)
    engine = {'chromium': 'Chromium', 'webkit': 'WebKit', 'firefox': 'Firefox'}[current['engine']]
    runs = '1 run' if current['runs'] == 1 else f"{current['runs']} runs"
    print(f"{engine} {current['browser']} · {current['spans']:,} spans · {runs} · {modes} · from {current['startClock']}")
    if current['memoryEvery']:
        print('Memory diagnostic with forced garbage collection between edits')
        for index, run in enumerate(data['runs'], 1):
            for sample in run['editMiB']:
                print(f"Run {index} · edit {sample['edit']} · heap {sample['usedSize']} MiB · "
                      f"backing storage {sample['backingStorageSize']} MiB · {sample['nodes']:,} DOM nodes")
    title = f"{'Action':<27} {'N':>5} {'Median ms':>10} {'p95 ms':>10}"
    print(title + (f"{'Old p95':>10} {'Change ms':>11}" if before else ''))
    passed = True
    for action, sample in samples.items():
        p95 = sample['p95']
        row = f"{action:<27} {sample['n']:>5} {sample['p50']:>10.1f} {p95:>10.1f}"
        if before:
            old = before['summaryMs'][action]['p95']
            row += f" {old:>9.1f} {p95 - old:>+11.1f}"
        if action in limits:
            ok = p95 <= limits[action]
            row += f"  {'OK' if ok else 'OVER'} {limits[action]:g} ms"
            passed &= ok
        print(row)
    return passed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('results', type=Path)
    parser.add_argument('--compare', type=Path, help='Earlier result on the same machine and workload')
    parser.add_argument('--p95', type=budget, action='append', metavar='ACTION=MS', default=[],
                        help='Fail if this action exceeds the limit, repeat for additional actions')
    args = parser.parse_args()
    limits = dict(args.p95)
    if len(limits) != len(args.p95):
        parser.error('Specify one limit per action')
    try:
        return 0 if check(read(args.results), args.compare and read(args.compare), limits) else 1
    except (OSError, KeyError, TypeError, ValueError) as error:
        parser.error(str(error))


if __name__ == '__main__':
    raise SystemExit(main())
