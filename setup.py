"""Prepare and verify the extension's local runtime. Python 3.9+, no pip."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parent
ASSETS = json.loads((ROOT / 'assets.json').read_text(encoding='utf-8'))


def valid(path, meta):
    if not path.is_file() or path.stat().st_size != meta['size']:
        return False
    digest = hashlib.sha256()
    with path.open('rb') as src:
        for chunk in iter(lambda: src.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest() == meta['sha256']


def install(path, meta, source):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
            temp = Path(out.name)
            with source as src:
                for chunk in iter(lambda: src.read(1024 * 1024), b''):
                    if out.tell() + len(chunk) > meta['size']:
                        raise ValueError('unexpected size')
                    out.write(chunk)
        if not valid(temp, meta):
            raise ValueError('size or SHA-256 mismatch')
        temp.replace(path)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--download', action='store_true', help='fetch pinned public resources')
    mode.add_argument('--check', action='store_true', help='verify local files only')
    mode.add_argument('--from-dir', type=Path, help='offline source containing models/ and vendor/')
    args = parser.parse_args()
    failed = False
    for name, meta in ASSETS.items():
        path = ROOT / 'extension' / name
        if valid(path, meta):
            print('OK', name)
            continue
        if args.check:
            print('Missing or invalid:', name, file=sys.stderr)
            failed = True
            continue
        print('Preparing', name, flush=True)
        try:
            source = (args.from_dir / name).open('rb') if args.from_dir else urllib.request.urlopen(meta['url'], timeout=120)
            install(path, meta, source)
        except (OSError, ValueError, EOFError) as error:
            print(f'{name}: {error}', file=sys.stderr)
            failed = True
    return int(failed)


if __name__ == '__main__':
    sys.exit(main())
