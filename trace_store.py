"""Temporary storage for the two orderings the converter needs.

Input spans can interleave and arrive in several files. The converter needs
complete traces in first-seen order, then complete units in display order.
Keep offsets across these passes instead of retaining every span dictionary.
"""
from collections import defaultdict
import json
import tempfile


class BlockStore:
    """Write all records, then read them in any order. Small reports stay in memory."""

    def __init__(self):
        self.file = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024)
        self.reading = False

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.file.close()

    def append(self, value):
        if self.reading:
            raise RuntimeError('Cannot append after starting the read pass')
        start = self.file.tell()
        length = self.file.write(json.dumps(value, separators=(',', ':')).encode())
        return start, length

    def read(self, position):
        self.reading = True
        start, length = position
        self.file.seek(start)
        return json.loads(self.file.read(length))


def grouped_traces(stream, batch_size=50000, resolve=None):
    """Group (recording and trace key, span) pairs without retaining all spans.

    Preserve the position of the first observation of each span and the value
    of the last, including duplicates on opposite sides of a batch boundary.

    A recording label may arrive after an unlabelled service in the same
    trace. Resolve provisional keys once all labels are known. Split a
    fragment whenever its key changes within a trace, so even alternately
    labelled duplicates retain their input order after resolution.
    """
    fragments, batch, current = [], [], {}

    def flush(store):
        for key, spans in batch:
            fragments.append((key, store.append(spans)))
        batch.clear()
        current.clear()

    with BlockStore() as store:
        for n, (key, span) in enumerate(stream, 1):
            if span['end'] < span['start']:
                raise ValueError(f"Span {span['id']} ends before it starts")
            trace = span['trace']
            part = current.get(trace)
            if part is None or part[0] != key:
                current[trace] = part = (key, [])
                batch.append(part)
            part[1].append(span)
            if n % batch_size == 0:
                flush(store)
        spilled = bool(fragments)
        if spilled:
            flush(store)
        groups = defaultdict(list)
        for key, fragment in fragments or batch:
            groups[resolve(key) if resolve else key].append(fragment)
        fragments.clear()
        batch.clear()
        current.clear()
        for trace in list(groups):
            by_id = {}
            count = 0
            for block in groups.pop(trace):
                spans = store.read(block) if spilled else block
                count += len(spans)
                for s in spans:
                    by_id[s['id']] = s
            yield trace, by_id, count
