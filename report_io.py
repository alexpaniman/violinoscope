"""Write and refresh offline reports one recording chunk at a time."""
import base64
from contextlib import contextmanager
import gzip
import io
import json
from pathlib import Path
import re
import stat
import tempfile


@contextmanager
def report_output(target):
    """Build privately. Only a complete report may replace the previous one."""
    target = Path(target)
    single = target.name.lower().endswith(('.html', '.htm'))
    if not single:
        target.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.violinoscope-', dir=None if single else target) as folder:
        stage = Path(folder)
        (stage / 'data').mkdir()
        yield stage, target if single else None
        if not single:
            _install(stage, target)


def _keep_permissions(staged, dest):
    """Keep regular-file access on refresh without following a replaced symlink."""
    try:
        mode = dest.lstat().st_mode
    except FileNotFoundError:
        return
    if stat.S_ISREG(mode):
        staged.chmod(mode & 0o777)


def _install(stage, target):
    """Replace generated files only. Restore the last report on a failed rename."""
    data = target / 'data'
    data.mkdir(exist_ok=True)
    backup = stage / 'previous'
    backup.mkdir()
    files = sorted((stage / 'data').glob('trees-*.js'))
    files.extend([stage / 'data' / 'layout.js', stage / 'data' / 'summary.js', stage / 'index.html'])
    # An obsolete chunk can still contain text from an earlier --with-text
    # export. Require both the generated filename and assignment prefix.
    obsolete = []
    for path in data.glob('trees-*.js'):
        if (stage / 'data' / path.name).exists() or path.is_symlink() or not path.is_file():
            continue
        if re.fullmatch(r'trees-[0-9]{4,}\.js', path.name):
            with path.open('rb') as f:
                if f.read(80).lstrip().startswith(b'(window.EXPLORER_CHUNKS'):
                    obsolete.append(path)
    installed = []
    try:
        for path in files:
            dest = target / path.relative_to(stage)
            if dest.is_dir():
                raise IsADirectoryError(str(dest))
            previous = None
            if dest.exists() or dest.is_symlink():
                _keep_permissions(path, dest)
                previous = dest.replace(backup / dest.name)
            installed.append((dest, previous))
            path.replace(dest)
        for dest in obsolete:
            installed.append((dest, dest.replace(backup / dest.name)))
    except BaseException:
        for dest, old in reversed(installed):
            if old:
                old.replace(dest)
            else:
                dest.unlink(missing_ok=True)
        raise


def chunk_header(k):
    return f'(window.EXPLORER_CHUNKS = window.EXPLORER_CHUNKS || {{}})[{k}]='


@contextmanager
def chunk_file(data, k):
    with (data / f'trees-{k:04d}.js').open('w', encoding='utf-8', newline='\n') as f:
        f.write(chunk_header(k))
        yield f
        f.write(';\n')


def compact(value):
    return json.dumps(value, separators=(',', ':'))


def write_chunk(data, chunk):
    """Repackage an existing chunk without interpreting its fields."""
    with chunk_file(data, chunk['chunk']) as f:
        f.write(compact(chunk))


@contextmanager
def tree_chunk(data, k, symbols):
    """Stream new trees with the symbol table last, in first-use order."""
    with chunk_file(data, k) as f:
        f.write('{"chunk":' + str(k) + ',"trees":[')
        first = True

        def append(encode, links, text):
            nonlocal first
            f.write('{"rows":[' if first else ',{"rows":[')
            first = False
            separator = ''

            def rows(batch):
                nonlocal separator
                f.write(separator + compact(batch)[1:-1])
                separator = ','

            timeline = encode(rows)
            f.write('],"timeline":' + compact(timeline) + ',"links":' + compact(links) +
                    ',"text":' + compact(text) + '}')

        yield append
        f.write('],"names":' + compact(list(symbols)) + '}')


def chunk_sizes(summary):
    """The recorded part numbers, in order, determine all tree offsets."""
    sizes = []
    for unit in summary['units']:
        k = unit['k']
        if type(k) is not int or k < 0 or k not in (len(sizes) - 1, len(sizes)):
            raise ValueError('Expected consecutive part numbers in the unit list')
        if k == len(sizes):
            sizes.append(0)
        sizes[k] += 1
    return sizes


def check_chunk(chunk, number):
    if not isinstance(chunk, dict) or type(chunk.get('chunk')) is not int or chunk['chunk'] != number:
        raise ValueError(f'Chunk number disagrees with part {number}')
    trees = chunk.get('trees')
    if not isinstance(trees, list) or not isinstance(chunk.get('names'), list):
        raise ValueError(f'Invalid recording data in part {number}')
    for tree in trees:
        rows = tree.get('rows') if isinstance(tree, dict) else None
        if not isinstance(rows, list) or not rows or len(rows) % 5:
            raise ValueError(f'Invalid span rows in part {number}')
    return len(trees)


def metadata_json(path):
    header, _, payload = path.read_text(encoding='utf-8').partition('=')
    if header.strip() != 'window.EXPLORER_' + path.stem.upper():
        raise ValueError(f'Invalid metadata in {path}')
    return payload.rstrip().removesuffix(';')


def metadata(path):
    return json.loads(metadata_json(path))


def compressed_chunk(path, k, size, validate):
    if validate:
        # A supplied directory may have been produced by a different version.
        header, marker, payload = path.read_bytes().partition(b']=')
        if not marker or not header.endswith(f'[{k}'.encode('ascii')):
            raise ValueError(f'Invalid span chunk in {path}')
        payload = payload.rstrip().removesuffix(b';')
        try:
            count = check_chunk(json.loads(payload), k)
        except ValueError as error:
            raise ValueError(f'Invalid span chunk in {path}: {error}') from error
        if count != size:
            raise ValueError(f'Expected {size} span trees in {path}, got {count}')
        return gzip.compress(payload, compresslevel=6, mtime=0)

    # For files just written by chunk_file the assignment and trailing
    # semicolon are known. Stream the JSON even when one thread is huge.
    prefix = chunk_header(k).encode('ascii')
    remaining = path.stat().st_size - len(prefix) - 2
    out = io.BytesIO()
    with path.open('rb') as src, gzip.GzipFile(fileobj=out, mode='wb', compresslevel=6, mtime=0) as archive:
        if remaining <= 0 or src.read(len(prefix)) != prefix:
            raise ValueError(f'Invalid span chunk in {path}')
        while remaining:
            block = src.read(min(remaining, 1024 * 1024))
            if not block:
                raise ValueError(f'Incomplete span chunk in {path}')
            archive.write(block)
            remaining -= len(block)
        if src.read(2) != b';\n':
            raise ValueError(f'Incomplete span chunk in {path}')
    return out.getvalue()


def embedded_chunks(data, validate=True):
    """Encode one chunk at a time. Validate externally supplied files on refresh."""
    sizes = chunk_sizes(metadata(data / 'summary.js'))
    if validate:
        metadata(data / 'layout.js')
    for k, size in enumerate(sizes):
        compressed = compressed_chunk(data / f'trees-{k:04d}.js', k, size, validate)
        encoded = base64.b64encode(compressed).decode('ascii')
        yield f'<script type="application/octet-stream" data-chunk="{k}" data-gzip>\n{encoded}</script>\n'


def write_page(out, split_data=False, output=None, *, validate=True):
    """Stream code, styles and data to an atomic, self-contained report."""
    web = Path(__file__).resolve().parent / 'web'
    page = (web / 'index.html').read_text()
    icon = base64.b64encode((web / 'favicon.svg').read_bytes()).decode('ascii')
    page = page.replace('href="favicon.svg"', f'href="data:image/svg+xml;base64,{icon}"')

    def script(code, marker=''):
        code = re.sub(r'</(script)', r'<\\/\1', code, flags=re.I)
        return f'<script{marker}>\n{code}</script>'

    def inline(match):
        src = match[1]
        if src.startswith('data/'):
            if split_data:
                return match[0]
            path = Path(out) / src
            if src == 'data/summary.js':
                # Parse large unit lists as data. Compiling them as JavaScript
                # delays the first frame and reinterprets some object keys.
                payload = metadata_json(path).replace('<', r'\u003c')
                return f'<script type="application/json" id="recording-summary">{payload}</script>'
            return script(path.read_text(encoding='utf-8'))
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
                    f.writelines(embedded_chunks(Path(out) / 'data', validate))
                f.write(inline(match))
                pos = match.end()
            f.write(page[pos:])
        _keep_permissions(temporary, target)
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)


def write_js(path, name, value):
    with open(path, 'w', encoding='utf-8') as f:
        f.write(f'window.{name}=')
        json.dump(value, f, separators=(',', ':'))
        f.write(';\n')
