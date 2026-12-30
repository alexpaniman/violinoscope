"""Declarative, reproducible report inputs. No trace-derived naming or grouping."""
import hashlib
import json
import re
from pathlib import Path


def sha256(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def tool_sha256():
    root = Path(__file__).resolve().parent
    files = sorted([*root.glob('*.py'), *root.joinpath('web').glob('*')])
    return hashlib.sha256(json.dumps([(str(p.relative_to(root)), sha256(p)) for p in files if p.is_file()]).encode()).hexdigest()


# Older reports called additional series outlines or markers.
VIEW_SIDES = ('left', 'right', 'extra', 'markers', 'leftOutlines', 'rightOutlines')


def validate_matching(config, datasets, unit):
    def path_key(path, minimum=2):
        if (not isinstance(path, list) or len(path) < minimum or path[0] != unit or
                not all(isinstance(s, str) and s.strip() for s in path)):
            raise ValueError('Each path must start at the report unit and end at a span')
        return tuple(path)

    if not isinstance(config, dict) or set(config) - datasets:
        raise ValueError('Path matches must use a declared dataset')
    for spec in config.values():
        if (not isinstance(spec, dict) or set(spec) - {'only', 'rules', 'admitted', 'subtrees'}
                or not isinstance(spec.get('only', False), bool)):
            raise ValueError('Invalid path matching options')
        if 'subtrees' in spec:
            if not spec.get('only') or 'admitted' in spec or not isinstance(spec['subtrees'], list):
                raise ValueError('Choose a single format for the matched path filter')
            boundaries = set()
            for entry in spec['subtrees']:
                if (not isinstance(entry, dict) or set(entry) != {'from', 'keep'}
                        or not isinstance(entry['keep'], bool)):
                    raise ValueError('Each matched subtree needs a path and a boolean keep value')
                path = path_key(entry['from'])
                if path in boundaries:
                    raise ValueError('Duplicate matched subtree')
                boundaries.add(path)
        rules = spec.get('rules', [])
        admitted = spec.get('admitted', [])
        if not isinstance(rules, list) or not isinstance(admitted, list):
            raise ValueError('Path matches must be a list')
        seen = set()
        for rule in rules + admitted:
            if not isinstance(rule, dict) or set(rule) not in ({'from', 'to'}, {'from', 'to', 'promoteTo'}):
                raise ValueError('Each match needs a recorded and a shared path')
            if 'promoteTo' in rule and rule['to'] is not None:
                raise ValueError('Only a skipped span can specify a parent for its children')
            if rule['to'] is not None:
                path_key(rule['to'])
            if 'promoteTo' in rule:
                path_key(rule['promoteTo'], 1)
            source = path_key(rule['from'])
            if source in seen:
                raise ValueError('A recorded path has two destinations')
            seen.add(source)


def configure(args):
    if not args.report:
        return None
    path = Path(args.report).resolve()
    spec = json.loads(path.read_text())
    allowed = {'format', 'version', 'title', 'unit', 'layout', 'inputs', 'views', 'options',
               'provenance', 'paired', 'pathMatching', 'mixedViolinsOnly'}
    if not isinstance(spec, dict) or set(spec) - allowed or spec.get('format') != 'violinoscope-report' or spec.get('version') not in (1, 2):
        raise ValueError('Unsupported report manifest')
    if args.inputs or args.jaeger:
        raise ValueError('--report declares its own inputs')
    resolve = lambda name: str((path.parent / name).resolve())
    if not isinstance(spec.get('inputs'), list) or not spec['inputs']:
        raise ValueError('Report needs inputs')
    # The converter needs local paths. Portable reports need only the
    # dataset metadata and checksums, even when a path was relative.
    args.report_paths = {}
    inputs = []
    for item in spec['inputs']:
        if not isinstance(item, dict) or set(item) - {'id', 'path', 'name', 'label', 'sha256', 'workload', 'color'}:
            raise ValueError('Invalid report input')
        identity = item.get('id')
        if not isinstance(identity, str) or not identity or any(c in identity for c in '=,') or identity in args.report_paths:
            raise ValueError('Duplicate or invalid dataset identity')
        for field in ('name', 'workload'):
            if field in item and (not isinstance(item[field], str) or not item[field].strip()):
                raise ValueError('Invalid dataset ' + field)
        if 'color' in item and (not isinstance(item['color'], str) or not re.fullmatch(r'#[0-9a-fA-F]{6}', item['color'])):
            raise ValueError('Dataset color must be a six-digit hex color')
        metadata = item.copy()
        filename = resolve(metadata.pop('path'))
        digest = sha256(filename)
        if item.get('sha256', digest) != digest:
            raise ValueError(f'Input hash mismatch: {identity}')
        args.report_paths[identity] = filename
        inputs.append({**metadata, 'sha256': digest})
        if 'name' in item:
            args.name.append(identity + '=' + item['name'])
        if 'label' in item:
            args.run_label.append(identity + '=' + item['label'])
    ids = args.report_paths.keys()
    if spec['version'] == 2:
        names = [item.get('name', item['id']) for item in inputs]
        if len(set(names)) != len(names):
            raise ValueError('Use a unique display name for each dataset')
    views, view_ids = spec.get('views', []), set()
    if not isinstance(views, list) or not views:
        raise ValueError('Report needs explicit dataset views')
    for view in views:
        if not isinstance(view, dict) or set(view) - {'id', 'name', 'flameMode', *VIEW_SIDES}:
            raise ValueError('Invalid report view')
        if not isinstance(view.get('id'), str) or not view['id'] or view['id'] in view_ids or not isinstance(view.get('name'), str):
            raise ValueError('Duplicate or invalid view identity')
        if view.get('flameMode', 'merged') not in ('merged', 'compare'):
            raise ValueError('Invalid flame graph mode')
        if view.get('flameMode') == 'compare' and not (view.get('left') and view.get('right')):
            raise ValueError('A comparison needs two filled sides')
        view_ids.add(view['id'])
        members = []
        for side in VIEW_SIDES:
            if not isinstance(view.get(side, []), list):
                raise ValueError('Invalid view datasets')
            members.extend(view.get(side, []))
        if not members or any(not isinstance(x, str) or x not in ids for x in members) or len(set(members)) != len(members):
            raise ValueError('Missing, duplicate or unknown view dataset')
    options = spec.get('options', {})
    if not isinstance(options, dict) or set(options) - {'label_attr', 'label_regex', 'skip_label', 'skip_text', 'with_text', 'timeline'}:
        raise ValueError('Unsupported report option')
    for key, value in options.items():
        if (key == 'with_text' and not isinstance(value, bool)) or (key != 'with_text' and not isinstance(value, str)):
            raise ValueError('Invalid report option ' + key)
        setattr(args, key, value)
    if args.timeline not in ('auto', 'unit', 'wall'):
        raise ValueError('Invalid timeline arrangement')
    args.group_by = 'dataset'
    for key in ('unit', 'title', 'layout'):
        if key in spec:
            if not isinstance(spec[key], str) or not spec[key]:
                raise ValueError('Invalid report ' + key)
            setattr(args, key, resolve(spec[key]) if key == 'layout' else spec[key])
    if args.layout is None:
        raise ValueError('Report needs an explicit layout')
    if views:
        args.left = ','.join(views[0].get('left', []))
        args.right = ','.join(views[0].get('right', []))
    for key in ('paired', 'mixedViolinsOnly'):
        if key in spec and not isinstance(spec[key], bool):
            raise ValueError(f'Invalid {key} setting')
    if 'pathMatching' in spec:
        validate_matching(spec['pathMatching'], ids, args.unit)
    return {**({'pathMatching': spec['pathMatching']} if 'pathMatching' in spec else {}),
            'manifest_sha256': sha256(path), 'layout_sha256': sha256(args.layout), 'tool_sha256': tool_sha256(),
            'inputs': inputs, 'views': views, 'paired': spec.get('paired', False),
            'mixedViolinsOnly': spec.get('mixedViolinsOnly', False),
            'provenance': spec.get('provenance', {})}


def check_units(report, units):
    if not report:
        return
    from collections import Counter
    cohorts = {item['id']: Counter() for item in report['inputs']}
    workloads = {item['id']: item.get('workload', '') for item in report['inputs']}
    for u in units:
        dataset = u['ds']
        cohorts[dataset][workloads[dataset], u['match']] += 1
    for identity, cohort in cohorts.items():
        if not cohort:
            raise ValueError('No successful units in report dataset ' + identity)
    if report['paired']:
        for view in report['views']:
            members = [m for side in ('left', 'right') for m in view.get(side, [])]
            if len(members) < 2:
                continue
            reference = cohorts[members[0]]
            if any(key is None for _, key in reference) or any(cohorts[m] != reference for m in members[1:]):
                raise ValueError('Query identities or repeat counts differ or are missing in paired view ' + view['id'])
