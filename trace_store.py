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


def grouped_traces(stream, batch_size=50000):
    """Yield (trace ID, spans by ID, input count), one complete trace at a time.

    Preserve the position of the first observation of each span and the value
    of the last, including duplicates on opposite sides of a batch boundary.
    """
    fragments = defaultdict(list)
    batch = defaultdict(list)

    def flush(store):
        for trace, spans in batch.items():
            fragments[trace].append(store.append(spans))
        batch.clear()

    with BlockStore() as store:
        for n, span in enumerate(stream, 1):
            if span['end'] < span['start']:
                raise ValueError(f"Span {span['id']} ends before it starts")
            batch[span['trace']].append(span)
            if n % batch_size == 0:
                flush(store)
        if not fragments:
            for trace in list(batch):
                spans = batch.pop(trace)
                yield trace, {s['id']: s for s in spans}, len(spans)
            return
        flush(store)
        for trace, offsets in fragments.items():
            by_id = {}
            count = 0
            for offset in offsets:
                spans = store.read(offset)
                count += len(spans)
                for s in spans:
                    by_id[s['id']] = s
            yield trace, by_id, count
