#!/usr/bin/env python3
"""Refresh the viewer from web/ using a report directory or a portable HTML file."""
import argparse
import base64
import gzip
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import report_io  # noqa: E402


class ReportReader(HTMLParser):
    """Read the embedded JSON and pass one decoded chunk at a time to the caller."""

    def __init__(self, consume):
        super().__init__()
        self.consume = consume
        self.attrs = None
        self.metadata = {}
        self.count = 0
        self.sizes = []

    def handle_starttag(self, tag, attrs):
        if tag == 'script':
            self.attrs = dict(attrs)

    def handle_endtag(self, tag):
        if tag == 'script':
            self.attrs = None

    def handle_data(self, text):
        # HTMLParser delivers a script's raw text when its closing tag arrives.
        if self.attrs is None or 'data-v' in self.attrs:
            return
        if self.attrs.get('id') == 'recording-summary':
            self.metadata['SUMMARY'] = json.loads(text)
        elif 'data-chunk' in self.attrs:
            if int(self.attrs['data-chunk']) != self.count or 'data-gzip' not in self.attrs:
                raise ValueError('Expected consecutive compressed chunks')
            if self.consume:
                chunk = json.loads(gzip.decompress(base64.b64decode(text)))
                self.sizes.append(report_io.check_chunk(chunk, self.count))
                self.consume(chunk)
            self.count += 1
        else:
            # Older portable files embedded the summary as an assignment too.
            match = re.match(r'\s*window\.EXPLORER_(SUMMARY|LAYOUT)\s*=', text)
            if match:
                self.metadata[match[1]] = json.loads(text[match.end():].strip().rstrip(';'))


def read_report(path, consume=None):
    reader = ReportReader(consume)
    with path.open(encoding='utf-8') as page:
        for line in page:
            reader.feed(line)
    reader.close()
    if reader.metadata.keys() != {'SUMMARY', 'LAYOUT'}:
        raise ValueError('Expected a self-contained Violinoscope report')
    summary = reader.metadata['SUMMARY']
    sizes = report_io.chunk_sizes(summary)
    if reader.count != len(sizes):
        raise ValueError('Missing or extra recording chunks')
    if consume and reader.sizes != sizes:
        raise ValueError('Recording tree counts disagree with the unit list')
    return summary, reader.metadata['LAYOUT']


def refresh(path, output):
    # Reuse the normal writer and its atomic replacement. Never carry over
    # scripts or markup from a previous viewer, only the saved data.
    with tempfile.TemporaryDirectory() as folder:
        data = Path(folder) / 'data'
        data.mkdir()
        summary, layout = read_report(path, lambda chunk: report_io.write_chunk(data, chunk))
        report_io.write_js(data / 'summary.js', 'EXPLORER_SUMMARY', summary)
        report_io.write_js(data / 'layout.js', 'EXPLORER_LAYOUT', layout)
        report_io.write_page(folder, output=output, validate=False)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('-o', '--output', type=Path, help='HTML destination, required for HTML input')
    args = parser.parse_args()
    try:
        if args.source.is_dir():
            report_io.write_page(args.source, output=args.output)
        elif args.output:
            refresh(args.source, args.output)
        else:
            parser.error('For portable reports, specify an HTML file with --output')
    except (ValueError, KeyError, TypeError, OSError, EOFError) as error:
        parser.exit(1, f'error: {error}\n')
