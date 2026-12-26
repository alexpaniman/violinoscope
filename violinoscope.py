#!/usr/bin/env python3
"""Turn traces or sampled CPU profiles into a self-contained interactive HTML report.

  python3 violinoscope.py before.jsonl after.jsonl --unit "Handle request" -o report.html
  python3 violinoscope.py baseline=old.json candidate=new.json --layout layout.json

Inputs: OTLP/Jaeger JSON, Chrome/Clang traces, and perf script .perf.txt exports.
Use files, directories, globs, or NAME=PATH. Without --unit, trace roots
are the units of work. Dataset names come from resources or input filenames.
"""
import argparse
import base64
import glob
import gzip
import hashlib
import heapq
import itertools
import json
import os
import re
import sys
import time
import tempfile
from pathlib import Path

import layouts
import reports
from trace_formats import chrome_spans, perf_profiles, perf_spans, profile_spans
from trace_store import BlockStore, grouped_traces
import urllib.parse
import urllib.request
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
PAGE_UNITS = 500       # the page's time frames are on a 1/PAGE_UNITS grid of each unit's span
CHUNK = 200            # maximum units per span tree file
CHUNK_BYTES = 8 * 1024 * 1024  # target size of packed inputs before interning names
TEXT_LIMIT = 4000      # characters of query text kept per unit, with --with-text

OTLP_STATUS_ERROR = {2, 'STATUS_CODE_ERROR'}


# ---------------------------------------------------------------------------------------------------------------
# Reading spans. Every format becomes dicts with: trace, id, parent, name, start, end (ns), attrs, error, message.

def b64_or_hex(value):
    if not value:
        return ''
    if re.fullmatch(r'[0-9a-fA-F]+', value) and len(value) in (16, 32):
        return value.lower()
    try:
        return base64.b64decode(value).hex()
    except ValueError:
        return value


def otlp_value(v):
    for key in ('stringValue', 'boolValue', 'doubleValue'):
        if key in v:
            return v[key]
    if 'intValue' in v:
        return int(v['intValue'])
    if 'arrayValue' in v:
        return [otlp_value(x) for x in v['arrayValue'].get('values', [])]
    return None


def from_otlp_span(s, relation_attr="link.relation"):
    status = s.get('status') or {}
    trace = b64_or_hex(s.get('traceId', ''))
    links = []
    for link in s.get('links', []):
        attrs = {a['key']: otlp_value(a.get('value', {})) for a in link.get('attributes', [])}
        relation = attrs.get(relation_attr, attrs.get('span.link.relation', '') if relation_attr == 'link.relation' else '')
        target = b64_or_hex(link.get('spanId', ''))
        target_trace = b64_or_hex(link.get('traceId', ''))
        if target_trace and target_trace != trace:
            target = target_trace + ':' + target
        links.append((target, relation))
    return {
        'trace': trace, 'id': b64_or_hex(s.get('spanId', '')),
        'parent': b64_or_hex(s.get('parentSpanId', '')), 'name': s.get('name', ''),
        'start': int(s.get('startTimeUnixNano', 0)), 'end': int(s.get('endTimeUnixNano', 0)),
        'attrs': {a['key']: otlp_value(a.get('value', {})) for a in s.get('attributes', [])},
        'error': status.get('code') in OTLP_STATUS_ERROR, 'message': status.get('message', ''),
        'links': links,
    }


def from_jaeger_trace(trace):
    for s in trace.get('spans', []):
        parent = next((r['spanID'] for r in s.get('references', []) if r.get('refType') == 'CHILD_OF'), '')
        tags = {t['key']: t.get('value') for t in s.get('tags', [])}
        start = int(s['startTime']) * 1000
        error = tags.get('error') in (True, 'true') or tags.get('otel.status_code') == 'ERROR'
        yield {
            'trace': s['traceID'].lower().rjust(32, '0'), 'id': s['spanID'].lower(), 'parent': parent.lower(),
            'name': s.get('operationName', ''), 'start': start, 'end': start + int(s.get('duration', 0)) * 1000,
            'attrs': tags, 'error': error, 'message': tags.get('otel.status_description', ''),
            'dataset': tags.get('dataset.name') or trace.get('processes', {}).get(s.get('processID'), {}).get('serviceName'),
            'recording': tags.get('dataset.name'),
            # OpenTracing FOLLOWS_FROM does not require the predecessor to finish.
            'links': [(r['spanID'].lower(), 'reference') for r in s.get('references', []) if r.get('refType') == 'FOLLOWS_FROM'],
        }


def spans_from_document(doc, relation_attr="link.relation", source='', chrome_documents=None):
    if chrome_documents is None:
        chrome_documents = itertools.count()
    if (isinstance(doc, dict) and 'traceEvents' in doc) or (isinstance(doc, list) and doc and isinstance(doc[0], dict) and 'ph' in doc[0]):
        yield from chrome_spans(doc, source, next(chrome_documents))
        return
    if isinstance(doc, dict) and 'batches' in doc:  # Tempo's trace-by-ID JSON
        doc = {'resourceSpans': doc['batches']}
    if isinstance(doc, dict) and isinstance(doc.get('trace'), dict):
        yield from spans_from_document(doc['trace'], relation_attr, source, chrome_documents)
        return
    if isinstance(doc, dict) and 'resourceSpans' in doc:
        for rs in doc['resourceSpans']:
            resource = {a['key']: otlp_value(a.get('value', {})) for a in rs.get('resource', {}).get('attributes', [])}
            for ss in rs.get('scopeSpans', rs.get('instrumentationLibrarySpans', [])):
                for s in ss.get('spans', []):
                    span = from_otlp_span(s, relation_attr)
                    span["dataset"] = resource.get("dataset.name") or resource.get("service.name")
                    span["recording"] = resource.get("dataset.name")
                    yield span
    elif isinstance(doc, dict) and 'data' in doc and isinstance(doc['data'], list):
        for trace in doc['data']:
            yield from from_jaeger_trace(trace)
    elif isinstance(doc, dict) and 'spanId' in doc:
        yield from_otlp_span(doc, relation_attr)
    elif isinstance(doc, list):
        for item in doc:
            yield from spans_from_document(item, relation_attr, source, chrome_documents)


def is_perf(path):
    return path.removesuffix('.gz').endswith(('.perf', '.perf.txt'))


def input_file(path):
    opener = gzip.open if path.endswith('.gz') else open
    return opener(path, 'rt', encoding='utf-8')


def read_file(path, relation_attr="link.relation"):
    source = os.path.realpath(path)
    with input_file(path) as f:
        if is_perf(path):
            yield from perf_spans(f, source)
            return
        read_any = False
        number = 0
        # A file can contain both arrays of Chrome recordings and JSON Lines.
        chrome_documents = itertools.count()
        # A single line can contain an entire recording. Avoid retaining the
        # source string while walking its spans or the batch while reading the next.
        for line in f:
            number += 1
            if line.isspace():
                continue
            try:
                doc = json.loads(line)
            except json.JSONDecodeError as error:
                if read_any:
                    raise ValueError(f"{path}:{number}: invalid JSON: {error.msg}") from error
                # The first document can be formatted across multiple lines.
                f.seek(0)
                doc = json.load(f)
            del line
            yield from spans_from_document(doc, relation_attr, source, chrome_documents)
            del doc
            read_any = True
        if not read_any:
            raise ValueError(f"{path}: expected a JSON document")


def fetch_jaeger(url, service, operation, lookback_s, limit):
    end = int(time.time() * 1e6)
    query = {'service': service, 'limit': limit, 'start': end - int(lookback_s * 1e6), 'end': end}
    if operation:
        query['operation'] = operation
    request = url.rstrip('/') + '/api/traces?' + urllib.parse.urlencode(query)
    print(f'fetching {request}', file=sys.stderr)
    with urllib.request.urlopen(request, timeout=600) as r:
        doc = json.load(r)
    traces = doc.get('data', [])
    if len(traces) >= limit:
        print(f'warning: got {len(traces)} traces, the --limit; there may be more', file=sys.stderr)
    return spans_from_document(doc)


def fingerprint(text):
    t = '\n'.join(line for line in text.split('\n') if not line.lstrip().startswith('--'))
    t = re.sub(r"'(?:[^'\\]|\\.)*'", '?', t)
    t = re.sub(r'"(?:[^"\\]|\\.)*"', '?', t)
    t = re.sub(r'\b\d+(?:\.\d+)?\b', '?', t)
    t = re.sub(r'\s+', ' ', t).strip().lower()
    return hashlib.sha1(t.encode()).hexdigest()[:12]


def failure_reason(message):
    """The innermost error of a reply's issues (warnings have severity 2; no severity means fatal)."""
    reasons = []
    for line in message.split('\n'):
        line = line.strip()
        m = re.match(r'message: "(.*)"$', line)
        if m:
            reasons.append([m.group(1), 0])
        m = re.match(r'severity: (\d)', line)
        if m and reasons:
            reasons[-1][1] = int(m.group(1))
    errors = [r for r, severity in reasons if severity < 2]
    return errors[-1] if errors else (message.strip().split('\n')[0][:200] if message else '')


# ---------------------------------------------------------------------------------------------------------------
# One unit of work: its root span and everything under it, in tree order.

def micros(ns):
    """Keep nanoseconds without expanding whole-microsecond recordings with '.0'."""
    return ns // 1000 if ns % 1000 == 0 else ns / 1000


def analyze_unit(root, children, flow_attr="span.flow", parent_attr="parent.relation"):
    lo, hi = root['start'], root['end']
    inside, stack = [], [(root, -1)]
    row_of = {}
    while stack:
        s, parent_row = stack.pop()
        if s["id"] in row_of:
            raise ValueError(f"Cyclic span tree in trace {root['trace']}")
        row_of[s["id"]] = len(inside)
        inside.append((s, parent_row))
        row = len(inside) - 1
        kids = children.get(s['id'])
        if kids:
            for k in sorted(kids, key=lambda x: x['start'], reverse=True):
                stack.append((k, row))
    # Flags: 1 separate flow, 2 error, 4 explicit spawn, 8 missing causal prerequisite.
    tree = []
    for s, parent_row in inside:
        spawn = s['attrs'].get(parent_attr) == 'spawn'
        missing = any(rel in ('depends_on', 'follows_from') and to not in row_of for to, rel in s.get('links', []))
        flags = (5 if spawn else int(s['attrs'].get(flow_attr) == 'async')) | (2 if s['error'] else 0) | (8 if missing else 0)
        tree.append((s['name'], parent_row, micros(s['start'] - lo), micros(s['end'] - s['start']), flags))
    # Links between its spans, as rows: from, to, and 1 for depends_on, 2 for follows_from, 0 else.
    links = [x for row, (s, _) in enumerate(inside) for to, rel in s.get('links', []) if to in row_of
             for x in (row, row_of[to], {'depends_on': 1, 'follows_from': 2}.get(rel, 0))]
    return {'total_ms': (hi - lo) / 1e6, 'start_ns': lo, 'tree': tree, 'links': links, 'spans': [s for s, _ in inside]}


def timeline_index(tree, unit_ms, tracks, lane_of, unit):
    """Unit extent in nanoseconds, main depth, then sparse (track, lane, depth count) triples."""
    ancestors = []
    lanes = {}
    lo = hi = main_depth = 0
    for row, (name, parent, start, duration, flags) in enumerate(tree):
        # Both producers emit preorder. Timeline folds a subtree by skipping
        # contiguous rows, so reject an intervening branch at the source.
        while ancestors and ancestors[-1][0] != parent:
            ancestors.pop()
        if row and not ancestors:
            raise ValueError('Noncontiguous span subtree')
        if parent < 0:
            track, lane, depth = -1, 0, 0
        elif flags & 1:
            track, lane, depth = tracks[name], lane_of[unit, row], 0
        else:
            _, track, lane, parent_depth = ancestors[-1]
            depth = parent_depth + 1
        ancestors.append((row, track, lane, depth))
        if track < 0:
            main_depth = max(main_depth, depth)
        else:
            lanes[track, lane] = max(lanes.get((track, lane), 0), depth + 1)
        lo = min(lo, round(start * 1000))
        hi = max(hi, round((start + duration) * 1000))
    return [lo, None if hi == round(unit_ms * 1e6) else hi, main_depth,
            *(v for (track, lane), count in sorted(lanes.items()) for v in (track, lane, count))]


def first_attr(spans, key):
    for s in spans:
        if key in s['attrs']:
            return s['attrs'][key]
    return None


def failure_detail(spans, root):
    """The deepest failed span's message: what went wrong, rather than that the unit failed."""
    failed = [s for s in spans if s['error'] and s['message']]
    return failed[-1]['message'] if failed else root['message']


# ---------------------------------------------------------------------------------------------------------------

def build(args):
    with BlockStore() as trees:
        unit, records, failures, runs = collect(args, trees)
        write_bundle(args, unit, records, failures, runs, trees)


def trace_units(args, spans_by_id):
    """Yield the chosen units and their label lookup order from one complete trace."""
    children = defaultdict(list)
    for span in spans_by_id.values():
        children[span['parent']].append(span)
    for root in spans_by_id.values():
        if args.unit:
            if root['name'] != args.unit:
                continue
        elif root['parent'] and root['parent'] in spans_by_id:
            continue
        rec = analyze_unit(root, children, args.flow_attr, args.parent_relation_attr)
        context, ancestor = [root], spans_by_id.get(root['parent'])
        visited = {root['id']}
        while ancestor and ancestor['id'] not in visited:
            visited.add(ancestor['id'])
            context.append(ancestor)
            ancestor = spans_by_id.get(ancestor['parent'])
        spans = rec.pop('spans')
        if root['error']:
            rec['reason'] = failure_reason(failure_detail(spans, root))
        context.extend(s for s in spans if s['id'] != root['id'])
        yield root, rec, context


def sampled_units(args, root, rows):
    """Consume one profile's parent-first rows, keeping the general unit semantics."""
    if any(i and (not duration or args.unit == name)
           for i, (name, _, _, duration) in enumerate(rows)):
        # Retain general span ordering for tied zero samples and allow a
        # symbol with the unit's own name.
        yield from trace_units(args, {s['id']: s for s in profile_spans(root, rows)})
        return
    for i, (name, parent, start, duration) in enumerate(rows):
        rows[i] = name, parent, micros(start), micros(duration), 0
    rec = {'start_ns': root['start'], 'total_ms': (root['end']-root['start'])/1e6,
           'tree': rows, 'links': []}
    yield root, rec, [root]


def input_spans(args, sources):
    """Join fragments by recording, even when separate arguments name it.

    A service name labels an otherwise unnamed unit. It cannot partition a
    distributed trace since its parent and child may be different services.
    """
    for fallback, paths, explicit in sources:
        if paths is None:
            stream = fetch_jaeger(args.jaeger, args.service, args.operation, args.lookback, args.limit)
        else:
            stream = (s for path in paths for s in read_file(path, args.link_relation_attr))
        for span in stream:
            recording = span.pop('recording', None)
            if explicit:
                span['dataset'] = recording = fallback
            yield (recording or fallback, span['trace']), span


def input_traces(args, sources):
    """Yield the recording, span count and candidate units of each complete trace."""
    if args.unit in (None, 'Sampled CPU') and all(paths and all(map(is_perf, paths)) for _, paths, _ in sources):
        # A sampled thread belongs to one source file. There are no
        # cross-file fragments, so keep its compact, parent-first rows.
        seen = set()
        for fallback, paths, _ in sources:
            for path in paths:
                source = os.path.realpath(path)
                if (fallback, source) in seen:
                    continue
                seen.add((fallback, source))
                with input_file(path) as stream:
                    for root, rows in perf_profiles(stream, source):
                        yield fallback, len(rows), sampled_units(args, root, rows)
                        del rows
        return
    for (recording, _), spans, count in grouped_traces(input_spans(args, sources)):
        yield recording, count, trace_units(args, spans)


def input_sources(args):
    """Resolve labels, globs and literal names once, in command-line order."""
    manifest = getattr(args, 'report_config', None)
    sources = [(item['id'], [item['path']], True) for item in manifest['inputs']] if manifest else []
    def input_paths(pattern):
        return [pattern] if os.path.exists(pattern) else sorted(glob.glob(pattern))

    for item in args.inputs:
        name, separator, pattern = item.partition('=')
        # A bare NAME=glob names a dataset. An explicit path may contain '=' itself.
        paths = input_paths(item) if not separator or os.path.dirname(name) or os.path.exists(item) else []
        if paths or not separator:
            name, pattern = '', item
        else:
            paths = input_paths(pattern)
        expanded = []
        for p in paths or [pattern]:
            expanded += sorted(os.path.join(p, f) for f in os.listdir(p)) if os.path.isdir(p) else [p]
        sources.append((name or os.path.splitext(os.path.basename(pattern.rstrip('/')))[0], expanded, bool(name)))
    if args.jaeger:
        sources.append(('jaeger', None, False))
    return sources


def collect(args, trees):
    label_regex = re.compile(args.label_regex) if args.label_regex else None
    records, failures = [], []
    unit_names = Counter()
    seen_units = set()
    counts = defaultdict(Counter)
    for fallback, count, candidates in input_traces(args, input_sources(args)):
        totals = counts[fallback]
        totals['spans'] += count
        totals['traces'] += 1
        for root, rec, context in candidates:
            trace_id = root['trace']
            text = first_attr(context, args.text_attr) if args.text_attr else None
            text = text if isinstance(text, str) else ''
            label_value = first_attr(context, args.label_attr) if args.label_attr else None
            label_value = str(label_value) if label_value is not None else ''
            if args.skip_label and re.search(args.skip_label, label_value):
                continue
            group, label = None, label_value or None
            if not label and root['attrs'].get('trace.format'):
                label = first_attr(context, 'job.name') or fallback
            label_source = label_value if args.label_attr else text
            if label_regex and label_source:
                m = label_regex.search(label_source)
                if m:
                    group, label = m.groupdict().get('group'), m.groupdict().get('label')
            if args.skip_text and re.search(args.skip_text, text or ''):
                continue
            if args.group_by.startswith('attr:'):
                value = first_attr(context, args.group_by[5:])
                group = str(value) if value is not None else None
            elif args.group_by == 'dataset':
                group = None
            fp = fingerprint(text) if text else ''
            dataset = root.get('dataset') or fallback
            key = (dataset, trace_id, root['id'])
            if key in seen_units:
                continue
            seen_units.add(key)
            totals['units'] += 1
            unit_names[root['name']] += 1
            base = {'dataset': dataset, 'group': group or dataset, 'label': label or (fp[:8] or root['id'][:8]),
                    'match': label or fp or None,
                    'sampled': root['attrs'].get('profile.kind') == 'sampled_cpu',
                    'trace': trace_id, 'span': root['id'], 'fp': fp}
            if root['error']:
                failures.append(dict(base, reason=rec['reason']))
                continue
            tree = rec.pop('tree')
            # Only flow starts need a global pass for lane assignment.
            rec['flows'] = [(i, name, start, dur) for i, (name, parent, start, dur, flags) in enumerate(tree)
                            if parent >= 0 and flags & 1]
            rec['block'] = trees.append([tree, rec.pop('links')])
            del tree
            rec.update(base)
            cpu = root['attrs'].get(args.cpu_attr) if args.cpu_attr else None
            rec['cpu_ms'] = cpu / 1000 if isinstance(cpu, (int, float)) else None
            if args.with_text:
                rec['text'] = text[:TEXT_LIMIT]
            records.append(rec)
    for name, totals in counts.items():
        print(f"{name}: {totals['spans']} spans, {totals['traces']} traces, {totals['units']} units", file=sys.stderr)
    if not records:
        sys.exit(f'no units found: no span is named {args.unit!r}' if args.unit else 'no units found')
    root_names = set(unit_names)
    if not args.unit and len(root_names) > 1:
        raise ValueError('Multiple root span names; choose --unit: ' + ', '.join(sorted(root_names)))
    runs = list(dict.fromkeys(r['dataset'] for r in records + failures))
    unit = args.unit or unit_names.most_common(1)[0][0]
    return unit, records, failures, runs


def tree_chunks(records, byte_limit=CHUNK_BYTES):
    """Half-open ranges of whole units. A single oversized unit gets its own chunk."""
    first = size = 0
    for i, record in enumerate(records):
        length = record['block'][1]
        if i > first and (i-first >= CHUNK or size+length > byte_limit):
            yield first, i
            first, size = i, 0
        size += length
    if first < len(records):
        yield first, len(records)


def write_bundle(args, unit, records, failures, runs, store):
    out = args.output
    os.makedirs(os.path.join(out, 'data'), exist_ok=True)
    records.sort(key=lambda r: (r['dataset'], r['group'], natural(r['label']), r['trace'], r['span']))

    # Store only whole milliseconds in the epoch. Keep the remainder in
    # each relative offset so even the earliest start retains its nanoseconds.
    epoch = min((r['start_ns'] for r in records), default=0) // 1_000_000 * 1_000_000
    ranges = list(tree_chunks(records))
    units = []
    for k, (first, last) in enumerate(ranges):
        for r in records[first:last]:
            units.append({
                'ds': r['dataset'], 'g': r['group'], 'l': r['label'], 'fp': r['fp'], 't': r['trace'], 's': r['span'],
                'match': r['match'],
                'ms': round(r['total_ms'], 6), 'cpu': None if r['cpu_ms'] is None else round(r['cpu_ms'], 6),
                'k': k, 'at': round((r['start_ns'] - epoch) / 1e6, 6),
            })

    # Asynchronous spans, other than a unit's root, go to a track per name, as Perfetto puts them, and within it to
    # lanes across all units: each takes the lowest lane free when it starts, so two share a lane only when they do
    # not overlap. Times are (run, nanoseconds), as runs are shown one after another. Tracks are ordered by where in
    # a unit their spans usually start.
    run_index = {name: k for k, name in enumerate(runs)}
    flows, offsets = defaultdict(list), defaultdict(list)
    for i, r in enumerate(records):
        run, base = run_index[r['dataset']], r['start_ns'] - epoch
        for row, name, start, dur in r.pop('flows'):
            start_ns = base + round(start * 1000)
            flows[name].append(((run, start_ns), (run, start_ns + round(dur * 1000)), i, row))
            offsets[name].append(start)
    lane_of, tracks = {}, []
    for name in sorted(flows, key=lambda n: (sorted(offsets[n])[len(offsets[n]) // 2], n)):
        busy, free, lanes = [], [], 0
        for start, end, i, row in sorted(flows[name]):
            while busy and busy[0][0] <= start:
                heapq.heappush(free, heapq.heappop(busy)[1])
            lane = heapq.heappop(free) if free else lanes
            lanes = max(lanes, lane + 1)
            heapq.heappush(busy, (end, lane))
            lane_of[(i, row)] = lane
        tracks.append({'name': name, 'lanes': lanes})
    if tracks:
        print(f'{sum(len(f) for f in flows.values())} asynchronous spans in tracks ' + ', '.join(f"{t['name']} ({t['lanes']})" for t in tracks), file=sys.stderr)
    del flows, offsets

    # The runs in the order given, each with when it started and its label.
    labels = dict(n.split('=', 1) for n in args.run_label)
    unknown = sorted(set(labels) - set(runs))
    if unknown:
        sys.exit(f"--run-label for no input: {', '.join(unknown)} (inputs: {', '.join(runs)})")
    starts = {}
    counts = Counter()
    for u in units:
        name, at = u['ds'], u['at']
        starts[name] = min(at, starts.get(name, at))
        counts[name] += 1
    run_rows = [{'id': name, 'label': labels.get(name, ''), 'at': starts[name], 'units': counts[name]}
                for name in runs if name in counts]
    meta = {
        'title': args.title or unit, 'unit': unit, 'generated': time.strftime('%Y-%m-%d %H:%M'),
        'units': PAGE_UNITS, 'chunk': CHUNK, 'epoch_ms': epoch // 1000000, 'jaeger': args.jaeger_link or (args.jaeger if args.jaeger else ''),
        'datasets': sorted(counts.items()),
        'left': args.left.split(',') if args.left else [], 'right': args.right.split(',') if args.right else [],
        'with_text': bool(args.with_text),
        'sampled_cpu': all(r.get('sampled', False) for r in records),
        'timeline': args.timeline,
        'names': dict(n.split('=', 1) for n in args.name),
        'async_tracks': tracks,
        'runs': run_rows,
        'report': getattr(args, 'report_config', None),
    }
    summary = {
        'meta': meta,
        'units': units,
        'failures': [{'ds': f['dataset'], 'g': f['group'], 'l': f['label'], 't': f['trace'], 'reason': f['reason']} for f in failures],
    }
    reports.check_units(getattr(args, 'report_config', None), units)
    doc = None
    if args.layout:
        doc = layouts.decode(json.loads(Path(args.layout).read_text()))
        if doc['unit'] != unit:
            raise ValueError(f"Layout is for {doc['unit']!r}, not {unit!r}")
        doc['saved'] = hashlib.sha256(json.dumps(doc, sort_keys=True).encode()).hexdigest()
    write_js(os.path.join(out, 'data', 'summary.js'), 'EXPLORER_SUMMARY', summary)
    write_js(os.path.join(out, 'data', 'layout.js'), 'EXPLORER_LAYOUT', doc)
    track_ids = {track["name"]: i for i, track in enumerate(tracks)}
    for k, (first, last) in enumerate(ranges):
        chunk_names, chunk_index = [], {}
        trees = []
        for i, r in enumerate(records[first:last], first):
            rows = []
            tree, links = store.read(r['block'])
            for row, (name, parent, start, dur, flags) in enumerate(tree):
                if name not in chunk_index:
                    chunk_index[name] = len(chunk_names)
                    chunk_names.append(name)
                # Low bits retain flow/error/causal flags; bits 10+ store the separate-flow lane.
                rows += [chunk_index[name], parent, start, dur, flags | (lane_of.get((i, row), 0) << 10)]
            index = timeline_index(tree, units[i]['ms'], track_ids, lane_of, i)
            trees.append({'rows': rows, 'timeline': index, 'links': links, 'text': r.get('text', '')})
            del tree, rows
        write_chunk(Path(out) / 'data', {'chunk': k, 'names': chunk_names, 'trees': trees})
        del trees

    write_page(out, split_data=args.split_data, output=getattr(args, 'html_output', None))
    print(f"{len(records)} units of {unit}, {len(failures)} failed -> {getattr(args, 'html_output', None) or out + '/index.html'}", file=sys.stderr)


def write_chunk(data, chunk):
    k = chunk['chunk']
    with (data / f'trees-{k:04d}.js').open('w', encoding='utf-8') as f:
        f.write(f'(window.EXPLORER_CHUNKS = window.EXPLORER_CHUNKS || {{}})[{k}]=')
        f.write(json.dumps(chunk, separators=(',', ':')))
        f.write(';\n')


def embedded_chunks(data):
    """Encode one chunk at a time. Ignore stale chunks from earlier conversions."""
    summary = json.loads((data / 'summary.js').read_text().split('=', 1)[1].rstrip().rstrip(';'))
    count = max((u['k'] for u in summary['units']), default=-1) + 1
    del summary
    for k in range(count):
        path = data / f'trees-{k:04d}.js'
        _, marker, payload = path.read_bytes().partition(b']=')
        if not marker or not payload.strip():
            raise ValueError(f'Invalid span chunk in {path}')
        compressed = gzip.compress(payload.rstrip(b'; \t\r\n'), compresslevel=6, mtime=0)
        encoded = base64.b64encode(compressed).decode('ascii')
        yield f'<script type="application/octet-stream" data-chunk="{k}" data-gzip>\n{encoded}</script>\n'


def write_page(out, split_data=False, output=None):
    """Stream code, styles and data to an atomic, self-contained report."""
    web = Path(HERE) / 'web'
    page = (web / 'index.html').read_text()

    def script(code, marker=''):
        code = re.sub(r'</(script)', r'<\\/\1', code, flags=re.I)
        return f'<script{marker}>\n{code}</script>'

    def inline(match):
        src = match[1]
        if src.startswith('data/'):
            return match[0] if split_data else script((Path(out) / src).read_text())
        return script((web / src).read_text(), f' data-v="{src[:-3]}"')

    page = re.sub(r'<link rel="stylesheet" href="([^"]+)">',
                  lambda m: f'<style data-v>\n{(web / m[1]).read_text()}</style>', page)
    target = Path(output) if output else Path(out) / 'index.html'
    target.parent.mkdir(parents=True, exist_ok=True)
    f = tempfile.NamedTemporaryFile('w', dir=target.parent, delete=False, encoding='utf-8')
    temporary = Path(f.name)
    try:
        with f:
            pos = 0
            for match in re.finditer(r'<script src="([^"]+)"></script>', page):
                f.write(page[pos:match.start()])
                if match[1] == 'core.js' and not split_data:
                    f.writelines(embedded_chunks(Path(out) / 'data'))
                f.write(inline(match))
                pos = match.end()
            f.write(page[pos:])
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)


def natural(s):
    return [int(p) if p.isdigit() else p for p in re.split(r'(\d+)', s or '')]


def write_js(path, name, value):
    with open(path, 'w') as f:
        f.write(f'window.{name}=')
        json.dump(value, f, separators=(',', ':'))
        f.write(';\n')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('inputs', nargs='*', help='[NAME=]file, directory or glob')
    ap.add_argument('-o', '--output', default='violinoscope.html', help='HTML file (default: violinoscope.html), or a directory')
    ap.add_argument('--layout', help='Saved layout JSON to use as the report’s default')
    ap.add_argument('--report', help='Report manifest declaring stable inputs, layout and dataset views')
    ap.add_argument('--timeline', choices=['auto', 'unit', 'wall'], default='auto', help='Initial timeline arrangement (auto uses unit order for overlaps or long idle gaps)')
    ap.add_argument('--split-data', action='store_true', help='Keep data in separate files (requires directory output)')
    ap.add_argument('--parent-relation-attr', default='parent.relation', help='Child attribute marking independent work with value spawn')
    ap.add_argument('--flow-attr', default='span.flow', help='Legacy attribute marking a separate flow with value async')
    ap.add_argument('--link-relation-attr', default='link.relation', help='Link attribute naming depends_on or follows_from')
    ap.add_argument('--unit', help="the span that is one unit of work (default: each trace's root)")
    ap.add_argument('--title', help='the page title (default: the unit span\'s name)')
    ap.add_argument('--left', help='groups for the left half of each violin, comma-separated (default: the largest group)')
    ap.add_argument('--right', help='groups for the right half (default: the rest)')
    ap.add_argument('--group-by', default='label', metavar='label|dataset|attr:KEY',
                    help='what makes a group: the group in --label-regex (falling back to the input), the input, '
                         'or an attribute on the unit, an ancestor, or its children')
    ap.add_argument('--text-attr', default='db.query.text', metavar='KEY',
                    help='the attribute holding query text, for --label-regex, --skip-text, --with-text and fingerprints')
    ap.add_argument('--label-attr', metavar='KEY', help='Attribute supplying the unit label, independently of query text')
    ap.add_argument('--skip-label', metavar='REGEX', help='Leave out units whose --label-attr value matches')
    ap.add_argument('--label-regex', metavar='REGEX', help='Named groups group and label read from --label-attr, or query text')
    ap.add_argument('--cpu-attr', metavar='KEY', help="an attribute of the unit's span with its CPU time in microseconds")
    ap.add_argument('--skip-text', metavar='REGEX', help='leave out units whose query text matches, e.g. warm-up runs')
    ap.add_argument('--name', action='append', default=[], metavar='GROUP=LABEL', help='display name of a group or an input')
    ap.add_argument('--run-label', action='append', default=[], metavar='INPUT=LABEL',
                    help='a note on an input, such as the build it ran on, shown with its run')
    ap.add_argument('--with-text', action='store_true', help='keep query text for the drill-down (off by default: it may be sensitive)')
    ap.add_argument('--jaeger', help='Jaeger query service to fetch traces from, e.g. http://host:16686')
    ap.add_argument('--service', help='Service name to search for with --jaeger')
    ap.add_argument('--operation', default='', help='Jaeger operation to search for (default: any)')
    ap.add_argument('--lookback', type=float, default=3600, help='seconds of history to fetch from Jaeger')
    ap.add_argument('--limit', type=int, default=2000)
    ap.add_argument('--jaeger-link', help='Jaeger UI base URL for trace links in the page')
    args = ap.parse_args()
    try:
        args.report_config = reports.configure(args)
    except (ValueError, OSError, KeyError, TypeError) as error:
        ap.error(str(error))
    if not (args.inputs or args.jaeger or args.report_config):
        ap.error('give span files or --jaeger')
    if args.group_by not in ('label', 'dataset') and not args.group_by.startswith('attr:'):
        ap.error('--group-by is label, dataset or attr:KEY')
    if args.skip_label and not args.label_attr:
        ap.error('--skip-label requires --label-attr')
    if args.jaeger and not args.service:
        ap.error('--jaeger requires --service')
    try:
        if args.output.lower().endswith(('.html', '.htm')):
            if args.split_data:
                ap.error('--split-data requires directory output')
            args.html_output = args.output
            with tempfile.TemporaryDirectory(prefix='violinoscope-') as folder:
                args.output = folder
                build(args)
        else:
            build(args)
    except (ValueError, OSError, KeyError, TypeError) as error:
        ap.exit(1, f'error: {error}\n')


if __name__ == '__main__':
    main()
