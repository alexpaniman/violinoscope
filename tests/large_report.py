#!/usr/bin/env python3
"""Make a repeatable scaling fixture from the bundled Clang sample, entirely offline."""
import argparse
import base64
import gzip
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import violinoscope as viewer


def example(with_trees):
    page = (ROOT / 'docs/clang.html').read_text()
    summary, layout, chunks = None, None, {}
    for attrs, body in re.findall(r'<script([^>]*)>(.*?)</script>', page, re.S):
        if not attrs and body.strip().startswith('window.EXPLORER_SUMMARY='):
            summary = json.loads(body.split('=', 1)[1].strip().rstrip(';'))
        elif not attrs and body.strip().startswith('window.EXPLORER_LAYOUT='):
            layout = json.loads(body.split('=', 1)[1].strip().rstrip(';'))
        elif with_trees and 'data-chunk=' in attrs:
            number = int(re.search(r'data-chunk="(\d+)"', attrs)[1])
            chunks[number] = json.loads(gzip.decompress(base64.b64decode(body)))
    if not summary or not layout or (with_trees and not chunks):
        raise ValueError('Expected the self-contained Clang example')
    return summary, layout, chunks


def clang_data():
    summary, layout, chunks = example(True)
    # Unify the per-chunk dictionaries so the same immutable trees can be
    # reused across output chunk boundaries without copying all their rows.
    names, trees = {}, []
    for k in range(len(chunks)):
        chunk = chunks[k]
        lookup = [names.setdefault(name, len(names)) for name in chunk['names']]
        for tree in chunk['trees']:
            rows = tree['rows']
            for i in range(0, len(rows), 5):
                rows[i] = lookup[rows[i]]
            trees.append(tree)
    assert len(trees) == len(summary['units'])
    return summary, layout, list(names), trees


def sample_tree(tree, stride):
    """Keep regular samples of calls with all ancestors and original clocks."""
    rows = tree['rows']
    if tree.get('links') or any(flag & 1 for flag in rows[4::5]):
        raise ValueError('This scaling variant needs the synchronous Clang fixture')
    keep = {0}
    for r in range(1, len(rows)//5, stride):
        while r not in keep:
            keep.add(r)
            r = rows[5*r+1]
    ids = {-1: -1}
    result = []
    for new, old in enumerate(sorted(keep)):
        ids[old] = new
        name, parent, start, duration, flags = rows[5*old:5*old+5]
        result.extend((name, ids[parent], start, duration, flags))
    return {'rows': result, 'links': [], 'text': tree.get('text', '')}


def write_chunk(data, k, names, trees):
    payload = {'chunk': k, 'names': names, 'trees': trees}
    with (data / f'trees-{k:04d}.js').open('w') as stream:
        stream.write(f'(window.EXPLORER_CHUNKS = window.EXPLORER_CHUNKS || {{}})[{k}]=')
        stream.write(json.dumps(payload, separators=(',', ':')))
        stream.write(';\n')



def finish(out, summary, layout):
    data = out / 'data'
    viewer.write_js(data / 'summary.js', 'EXPLORER_SUMMARY', summary)
    viewer.write_js(data / 'layout.js', 'EXPLORER_LAYOUT', layout)
    viewer.write_page(out)



def build(out, copies, unique_every=0, stride=1):
    summary, layout, names, original = clang_data()
    meta, inputs = summary['meta'], summary['units']
    time_step = int(max(u['at'] + u['ms'] for u in inputs)) + 1
    meta['title'] = f'Clang scaling fixture · {copies} copies'
    if stride > 1:
        original = [sample_tree(tree, stride) for tree in original]
        meta['title'] += f' · every {stride}th call plus ancestors'
    # Make the entire recording visible in both the timeline and the picker.
    meta['right'] = [name for name, _ in meta['datasets'] if name not in meta['left']]
    for dataset in meta['datasets']:
        dataset[1] *= copies
    for run in meta['runs']:
        run['units'] *= copies
    data = out / 'data'
    data.mkdir(exist_ok=True, parents=True)
    units, trees = [], []
    size = meta['chunk']

    def flush(k):
        chunk_names = names.copy()
        if unique_every:
            # Vary terminal names without changing timing, nesting or the
            # surrounding Clang phases. Rename only private copies of rows.
            for j, tree in enumerate(trees):
                rows = tree['rows'].copy()
                for r in range(unique_every, len(rows)//5, unique_every):
                    if 5*(r+1) < len(rows) and rows[5*r+6] == r:
                        continue
                    name = names[rows[5*r]]
                    rows[5*r] = len(chunk_names)
                    chunk_names.append(f'{name} · {k*size+j}/{r}')
                trees[j] = {**tree, 'rows': rows}
        write_chunk(data, k, chunk_names, trees)
        trees.clear()

    for copy in range(copies):
        for unit, tree in zip(inputs, original):
            k = len(units) // size
            units.append({**unit, 't': f"{copy:04x}{unit['t'][4:]}", 'l': f"{unit['l']} · {copy+1}",
                          'at': round(unit['at'] + copy*time_step, 6), 'k': k})
            trees.append(tree)
            if len(trees) == size:
                flush(k)
    if trees:
        flush(units[-1]['k'])
    summary['units'] = units
    finish(out, summary, layout)
    print(f"{len(units):,} units, {sum(len(t['rows'])//5 for t in original)*copies:,} spans in {out / 'index.html'}")


def build_stacks(out, units, stacks):
    """Synthetic CPU-shaped profiles with long shared prefixes and repeated symbols.

    Adjacent samples share their common caller frames just as in a perf export.
    Every stack appears at least once. Subsequent samples revisit the same
    population, so path count can be varied separately from recording length.
    """
    summary, layout, _ = example(False)
    unit = 'Sampled CPU'
    layout['unit'] = layout['layout']['unit'] = unit
    layout['layout']['main'].update(id=unit, span=unit)
    meta = summary['meta']
    counts = [('A', (units+1)//2), ('B', units//2)]
    meta.update(sampled_cpu=True, unit=unit, title='Synthetic nested stacks', datasets=counts,
                left=['A'], right=['B'], runs=[dict(id=k, label='', at=0, units=n) for k,n in counts])
    summary['units'] = []
    data = out / 'data'
    data.mkdir(exist_ok=True, parents=True)
    prefixes = [
        ['Frontend', 'ParseDeclarationOrFunctionDefinition', 'ParseClass'],
        ['Frontend', 'InstantiateClass', 'ParseFunctionDefinition'],
        ['Frontend', 'ParseDeclarationOrFunctionDefinition', 'InstantiateFunction'],
        ['Frontend', 'ParseFunctionDefinition', 'ParseClass'],
        ['Backend', 'Optimizer', 'ModuleToPostOrderCGSCCPassAdaptor', 'InlinerPass'],
        ['Backend', 'Optimizer', 'ModuleToPostOrderCGSCCPassAdaptor', 'PassManager<Function>'],
        ['Backend', 'Optimizer', 'ModuleToFunctionPassAdaptor', 'OptFunction'],
        ['Backend', 'CodeGenPasses', 'OptFunction', 'RunPass'],
    ]
    seed = 917371

    def choose(n):
        nonlocal seed
        seed = seed * 16807 % 2147483647
        return seed % n

    symbols = [f'Function {i}' for i in range(32768)]
    paths = []
    for i in range(stacks):
        chain = prefixes[i % len(prefixes)].copy()
        while len(chain) < 24:
            depth = len(chain)
            if depth == 10 or (depth == 11 and i % 5 == 1):
                chain.append('Allocate')
            elif depth == 14 and i % 7 == 3:
                chain.append('ParseClass')
            else:
                chain.append(symbols[choose(len(symbols))])
        paths.append(chain)

    names, trees, spans = {unit: 0}, [], 0
    for i in range(units):
        k, group = i // meta['chunk'], 'AB'[i % 2]
        t, rows = 0, [0, -1, 0, 0, 0]
        previous, positions = [], [0]*24
        for j in range(14):
            index = i*14+j
            current = paths[index if index < stacks else choose(stacks)]
            period = 1000 + choose(24)*100
            same = 0
            while same < len(previous) and previous[same] == current[same]:
                rows[positions[same]*5+3] += period
                same += 1
            for d in range(same, len(current)):
                positions[d] = len(rows)//5
                name = names.setdefault(current[d], len(names))
                rows.extend((name, positions[d-1] if d else 0, t, period, 0))
            previous = current
            t += period
        rows[3] = t
        trees.append({'rows': rows, 'links': [], 'text': ''})
        spans += len(rows)//5
        summary['units'].append(dict(ds=group, g=group, t=f'{i+1:032x}', l=f'worker #{i//2}',
                                     fp='', ms=t/1000, k=k, at=i*53, cpu=None))
        if len(trees) == meta['chunk'] or i == units-1:
            write_chunk(data, k, list(names), trees)
            names, trees = {unit: 0}, []
    finish(out, summary, layout)
    print(f"{units:,} units, {spans:,} spans, {stacks:,} stacks in {out / 'index.html'}")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('out', type=Path, help='A new output directory')
    parser.add_argument('--copies', type=int, help='Repeat the bundled Clang sample (default 12)')
    parser.add_argument('--stacks', type=int, help='Generate this many synthetic CPU call stacks instead')
    parser.add_argument('--units', type=int, help='Number of synthetic CPU profiles (default 31000)')
    parser.add_argument('--stride', type=int, default=1,
                        help='Keep every Nth call and its ancestors to test more units at a similar span count')
    parser.add_argument('--unique-every', type=int, default=0,
                        help='Give every Nth row a unique name when it is a leaf (default 0, disabled)')
    args = parser.parse_args()
    if args.out.exists() and any(args.out.iterdir()):
        parser.error('Use a new or empty directory')
    if args.stacks is not None:
        size = 31000 if args.units is None else args.units
        if size < 2 or not 1 <= args.stacks <= size*14:
            parser.error('Use at least two units and a stack count from 1 to 14 times the unit count')
        if args.copies is not None or args.unique_every or args.stride != 1:
            parser.error('Use --copies, --unique-every or --stride only with Clang recordings')
        build_stacks(args.out, size, args.stacks)
        sys.exit(0)
    if args.units is not None:
        parser.error('Use --units with --stacks')
    if args.copies is not None and args.copies < 1:
        parser.error('Choose at least one copy')
    if args.unique_every < 0:
        parser.error('Choose a non-negative interval')
    if args.stride < 1:
        parser.error('Choose a positive stride')
    build(args.out, args.copies or 12, args.unique_every, args.stride)
