"""Adapters for local profilers. Timestamps returned here are integer nanoseconds."""
from array import array
from collections import defaultdict
from decimal import Decimal
from functools import lru_cache
import hashlib
import re
from pathlib import Path


def chrome_spans(document, source='', ordinal=0):
    """Chrome complete/duration events, including Clang -ftime-trace."""
    events = document if isinstance(document, list) else document['traceEvents']
    epoch = int(document.get('beginningOfTime', 0)) * 1000 if isinstance(document, dict) else 0
    # Span IDs restart in each document. Keep the original trace ID for
    # single-document recordings and the source filename for every label.
    identity = f'{ordinal}:{source}' if ordinal else source
    trace = hashlib.sha256(identity.encode()).hexdigest()[:32]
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


def perf_profiles(lines, source=''):
    """Read perf script -F comm,pid,tid,time,period,event,ip,sym,dso.

    Each thread is a sampled CPU-time unit. Periods, not wall-clock gaps, determine
    width. Only nanosecond cpu-clock/task-clock events are accepted.
    """
    header = re.compile(r'^\s*(.*?)\s+(\d+)(?:/|\s+)(\d+)\s+([\d.]+):\s+(\d+)\s+([^\s]+):\s*(.*)$')
    time_separator = re.compile(r':\s')
    frame = re.compile(r'^\s*([0-9a-fA-F]+)\s+(.+)\s+\((.*)\)\s*$')
    suffix = re.compile(r'\+0x[0-9a-fA-F]+(?:/0x[0-9a-fA-F]+)?$')
    threads, symbols = defaultdict(list), {}

    # Samples repeatedly visit the same instruction. Bound the raw text
    # cache even if every address is different in a large recording.
    @lru_cache(maxsize=65536)
    def frame_id(line):
        match = frame.match(line)
        if not match:
            return None
        name = suffix.sub('', match.group(2))
        return symbols.setdefault(name, len(symbols))

    current = None
    for number,line in enumerate(lines,1):
        match = time_separator.search(line) and header.match(line)
        if match:
            comm,pid,tid,time,period,event,tail = match.groups()
            if event.split(':')[0] not in ('cpu-clock','task-clock'):
                raise ValueError(f'{source}:{number}: perf needs cpu-clock or task-clock samples, not {event}')
            # Threads can interleave and samples can arrive out of order.
            # Keep one copy of each symbol and four bytes per frame.
            current = [int(Decimal(time)*10**9),int(period),array('I'),comm]
            threads[pid,tid].append(current)
            if tail.strip():
                symbol = frame_id(tail)
                if symbol is not None:
                    current[2].append(symbol)
        else:
            symbol = frame_id(line)
            if symbol is None and (not line.strip() or line.lstrip().startswith('#')):
                continue
            if current is None or symbol is None:
                raise ValueError(f'{source}:{number}: unrecognized perf script line')
            current[2].append(symbol)
    if not threads:
        raise ValueError('No perf samples found')
    names = list(symbols)
    frame_id.cache_clear()
    del symbols
    multiple = len(threads)>1
    for pid,tid in list(threads):
        samples = threads.pop((pid,tid))
        trace = hashlib.sha256(f'{source}:{pid}:{tid}'.encode()).hexdigest()[:32]
        samples.sort(key=lambda s:s[0])
        start = samples[0][0]
        label = Path(source).name.removesuffix('.gz').removesuffix('.perf.txt') if source else samples[0][3]
        if multiple or not source:
            label += f' ({pid}/{tid})'
        attrs = {'trace.format':'perf', 'profile.kind':'sampled_cpu', 'job.name':label}
        rows = SampledCalls(samples, names)
        del samples
        root = {'trace':trace,'id':'0000000000000001','parent':'','name':rows.names[0],
                'start':start,'end':start+rows.durations[0],'attrs':attrs,'error':False,'message':'','links':[]}
        yield root, rows
        del rows


class SampledCalls:
    """Parent-first calls. Keep integer clocks packed until a row is consumed."""

    def __init__(self, samples, symbols):
        names = self.names = ['Sampled CPU']
        parents = self.parents = array('i', [-1])
        starts = self.starts = array('Q', [0])
        durations = self.durations = array('Q', [0])
        active = []
        elapsed = 0

        def close(depth):
            while len(active) > depth:
                i = active.pop()
                durations[i] = elapsed - starts[i]

        for _, period, frames, _ in samples:
            # perf writes leaf first. Hold common callers open between samples.
            path = [symbols[i] for i in reversed(frames)] or ['[unknown]']
            common = 0
            limit = min(len(active), len(path))
            while common < limit and names[active[common]] == path[common]:
                common += 1
            close(common)
            for name in path[common:]:
                parents.append(active[-1] if active else 0)
                starts.append(elapsed)
                durations.append(0)
                active.append(len(names))
                names.append(name)
            elapsed += period
            if elapsed >= 1 << 64:
                raise ValueError('Sampled CPU time exceeds the 64-bit nanosecond clock')
        close(0)
        durations[0] = elapsed

    def __len__(self):
        return len(self.names)

    def __iter__(self):
        return zip(self.names, self.parents, self.starts, self.durations)


def profile_spans(root, rows):
    """Expose the compact profile as spans for mixed inputs and named subunits."""
    yield root
    # Every call uses the thread's sampled clock and recording label, even
    # when --unit selects that call instead of the synthetic thread root.
    for i, (name, parent, start, duration) in enumerate(rows):
        if not i:
            continue
        yield {**root, 'id':f'{i+1:016x}', 'parent':f'{parent+1:016x}',
               'name':name, 'start':root['start']+start, 'end':root['start']+start+duration}


def perf_spans(lines, source=''):
    for root, rows in perf_profiles(lines, source):
        yield from profile_spans(root, rows)
