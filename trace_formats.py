"""Adapters for local profilers. Timestamps returned here are integer nanoseconds."""
from collections import defaultdict
from decimal import Decimal
import hashlib
import re
from pathlib import Path


def chrome_spans(document, source=''):
    """Chrome complete/duration events, including Clang -ftime-trace."""
    events = document if isinstance(document, list) else document['traceEvents']
    epoch = int(document.get('beginningOfTime', 0)) * 1000 if isinstance(document, dict) else 0
    trace = hashlib.sha256(source.encode()).hexdigest()[:32]
    threads, stacks = defaultdict(list), defaultdict(list)
    def counter(event):
        # Clang's aggregate counters on artificial threads are not occurrences.
        return event.get('name', '').startswith('Total ') and 'count' in event.get('args', {})

    for order, event in enumerate(events):
        key = (event.get('pid', 0), event.get('tid', 0))
        phase = event.get('ph')
        caller = None  # Complete events only record their interval.
        if phase == 'B':
            stack = stacks[key]
            parent = stack[-1][2] if stack else -1
            stack.append((order, event, parent if counter(event) else order))
            continue
        if phase == 'E':
            stack = stacks[key]
            if not stack:
                raise ValueError('Chrome trace has an unmatched end event')
            end = Decimal(str(event['ts']))
            order, event, enclosing = stack.pop()
            if enclosing != order:
                continue
            caller = stack[-1][2] if stack else -1
        elif phase != 'X' or counter(event):
            continue
        start = Decimal(str(event['ts']))
        if phase == 'X':
            end = start + Decimal(str(event.get('dur', 0)))
        if end < start:
            raise ValueError('Chrome trace has a negative duration')
        a, b = epoch + int(start * 1000), epoch + int(end * 1000)
        threads[key].append((a, b, order, caller, event))
    if any(stacks.values()):
        raise ValueError('Chrome trace has an unfinished duration event')
    index = 0
    for events in threads.values():
        parents, begin_ids = [], {}
        for a,b,order,caller,event in sorted(events, key=lambda e:(e[0],-e[1],e[2])):
            while parents and (a >= parents[-1][1] or b > parents[-1][1]):
                parents.pop()
            index += 1
            ident = f'{index:016x}'
            parent, _, enclosing_begin = parents[-1] if parents else ('', 0, -1)
            if caller is not None:
                # Keep an intervening complete event only when it is inside the
                # recorded caller. Equal timestamps alone cannot identify that caller.
                if enclosing_begin != caller:
                    parent = begin_ids.get(caller, '')
                begin_ids[order] = ident
                enclosing_begin = order
            detail = event.get('args', {}).get('detail')
            attrs = {'trace.format':'chrome'}
            if detail:
                attrs['job.name'] = str(detail)
            if not parent and source:
                attrs['job.name'] = Path(source).stem
            yield {'trace':trace, 'id':ident, 'parent':parent,
                   'name':event.get('name', 'Unnamed'), 'start':a, 'end':b, 'attrs':attrs,
                   'error':False, 'message':'', 'links':[]}
            parents.append((ident,b,enclosing_begin))


def perf_spans(lines, source=''):
    """Read perf script -F comm,pid,tid,time,period,event,ip,sym,dso.

    Each thread is a sampled CPU-time unit. Periods, not wall-clock gaps, determine
    width. Only nanosecond cpu-clock/task-clock events are accepted.
    """
    header = re.compile(r'^\s*(.*?)\s+(\d+)(?:/|\s+)(\d+)\s+([\d.]+):\s+(\d+)\s+([^\s]+):\s*(.*)$')
    frame = re.compile(r'^\s*([0-9a-fA-F]+)\s+(.+)\s+\((.*)\)\s*$')
    threads = defaultdict(list)
    current = None
    for number,line in enumerate(lines,1):
        match = header.match(line)
        if match:
            comm,pid,tid,time,period,event,tail = match.groups()
            if event.split(':')[0] not in ('cpu-clock','task-clock'):
                raise ValueError(f'{source}:{number}: perf needs cpu-clock or task-clock samples, not {event}')
            current = [int(Decimal(time)*10**9),int(period),[],comm]
            threads[pid,tid].append(current)
            if tail.strip():
                match = frame.match(tail)
                if match: current[2].append(match.group(2))
        elif line.strip() and not line.lstrip().startswith('#'):
            match = frame.match(line)
            if current is None or not match:
                raise ValueError(f'{source}:{number}: unrecognized perf script line')
            current[2].append(match.group(2))
    if not threads:
        raise ValueError('No perf samples found')
    for (pid,tid),samples in threads.items():
        trace = hashlib.sha256(f'{source}:{pid}:{tid}'.encode()).hexdigest()[:32]
        samples.sort(key=lambda s:s[0])
        spans, active, time = [], [], samples[0][0]
        label = Path(source).name.removesuffix('.gz').removesuffix('.perf.txt') if source else samples[0][3]
        if len(threads) > 1 or not source:
            label += f' ({pid}/{tid})'
        attrs = {'trace.format':'perf', 'profile.kind':'sampled_cpu', 'job.name':label}
        root = {'trace':trace,'id':'0000000000000001','parent':'','name':'Sampled CPU',
                'start':time,'end':time,'attrs':attrs,'error':False,'message':'','links':[]}
        for _,period,frames,_ in samples:
            # perf writes leaf first. Symbol offsets are samples of the same function.
            path = [re.sub(r'\+0x[0-9a-fA-F]+(?:/0x[0-9a-fA-F]+)?$', '', s) for s in reversed(frames)] or ['[unknown]']
            common = 0
            while common < min(len(active),len(path)) and active[common]['name'] == path[common]: common += 1
            active = active[:common]
            for name in path[common:]:
                span = {**root,'attrs':{},'id':f'{len(spans)+2:016x}', 'parent':active[-1]['id'] if active else root['id'],
                        'name':name,'start':time,'end':time}
                spans.append(span); active.append(span)
            time += period
            for span in active: span['end'] = time
        root['end'] = time
        yield root
        yield from spans
