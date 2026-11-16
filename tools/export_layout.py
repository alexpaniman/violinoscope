#!/usr/bin/env python3
"""Export a saved report's preset without modifying its HTML.

For an old report, --freeze-legacy-scopes captures its original name-containment
rule once from its own recording. The resulting v5 preset carries that scope.
"""
import argparse
import base64
import gzip
import json
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import layouts


def extract(text):
    match = re.search(r'window\.EXPLORER_LAYOUT\s*=\s*', text)
    if not match:
        raise ValueError('Report has no embedded preset')
    doc, _ = json.JSONDecoder().raw_decode(text[match.end():])
    return layouts.decode(doc)


def freeze(doc, text):
    edges = {}
    for encoded in re.findall(r'<script[^>]*data-chunk="\d+"[^>]*data-gzip[^>]*>\s*([^<]+)</script>', text):
        chunk = json.loads(gzip.decompress(base64.b64decode(encoded)))
        for tree in chunk['trees']:
            rows, names = tree['rows'], chunk['names']
            for at in range(0, len(rows), 5):
                parent = rows[at + 1]
                if parent >= 0:
                    edges.setdefault(names[rows[5 * parent]], set()).add(names[rows[at]])
    if not edges:
        raise ValueError('No embedded recording found for legacy scope migration')
    closure = {}
    def below(name):
        if name not in closure:
            seen, stack = set(), list(edges.get(name, ()))
            while stack:
                n = stack.pop()
                if n not in seen:
                    seen.add(n)
                    stack.extend(edges.get(n, ()))
            closure[name] = seen
        return closure[name]
    def frontier(n):
        return n.get('sources', [n['span']]) if 'span' in n else sum((frontier(c) for c in n['children']), [])
    def visit(n):
        if 'group' in n and 'scope' not in n:
            members = sorted(set(frontier(n)))
            scope = [name for name in members if not any(name != other and name in below(other) and other not in below(name) for other in members)]
            if scope and scope != members:
                n['scope'] = scope
        for c in n['children']:
            visit(c)
    visit(doc['layout']['main'])
    for n in doc['layout']['projections']:
        visit(n)


def portable(doc):
    layouts.validate_tree(doc['unit'], doc['layout'])
    return {'format': 'violinoscope-layout', 'version': 5, 'unit': doc['unit'], 'name': doc['name'],
            **({'nextId': doc['layout']['nextId']} if 'nextId' in doc['layout'] else {}),
            **({'view': doc['view']} if 'view' in doc else {}),
            'tree': doc['layout']['main'], 'projections': doc['layout']['projections']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('report', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--freeze-legacy-scopes', action='store_true')
    args = parser.parse_args()
    try:
        text = args.report.read_text()
        doc = extract(text)
        if args.freeze_legacy_scopes:
            freeze(doc, text)
        args.output.write_text(json.dumps(portable(doc), ensure_ascii=False, indent=2) + '\n')
    except (ValueError, OSError, KeyError, TypeError) as error:
        parser.error(str(error))


if __name__ == '__main__':
    main()
