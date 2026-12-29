"""Prepare and verify the extension's local runtime. Python 3.9+, standard library for the default models."""
import argparse
import hashlib
import json
import io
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


OPTIONAL = json.loads((ROOT / 'optional-assets.json').read_text(encoding='utf-8'))


def download(meta):
    if 'json' in meta:
        return io.BytesIO(json.dumps(meta['json']).encode())
    if 'spm' in meta:
        try:
            import sentencepiece
        except ImportError as error:
            raise ValueError('English MT conversion requires: python -m pip install sentencepiece') from error
        with urllib.request.urlopen(meta['spm'], timeout=120) as f:
            raw = f.read(2000000)
        if hashlib.sha256(raw).hexdigest() != meta['source_sha256']:
            raise ValueError('unexpected SentencePiece source')
        model = sentencepiece.SentencePieceProcessor(model_proto=raw)
        vocab = [[model.id_to_piece(i), model.get_score(i)] for i in range(model.get_piece_size())]
        result = {'type': 'unigram', 'unk_id': model.unk_id(), 'vocab': vocab}
        return io.BytesIO(json.dumps(result, ensure_ascii=False).encode())
    if 'url' not in meta:
        raise ValueError('not hosted; use --from-dir with a compatible local model pack')
    return urllib.request.urlopen(meta['url'], timeout=120)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--download', action='store_true', help='fetch pinned public resources')
    mode.add_argument('--check', action='store_true', help='verify local files only')
    mode.add_argument('--from-dir', type=Path, help='offline source containing models/ and vendor/')
    parser.add_argument('--with-models', nargs='+', default=[],
                        choices=['paraformer', 'seaco', 'punct', 'mt-en', 'mt-ja', 'all'],
                        help='additional models; some require --from-dir')
    args = parser.parse_args()
    selected = set(args.with_models)
    assets = dict(ASSETS)
    for name, meta in OPTIONAL.items():
        if 'all' in selected or selected.intersection(meta['groups']):
            assets[name] = meta
    failed = False
    for name, meta in assets.items():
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
            source = (args.from_dir / name).open('rb') if args.from_dir else download(meta)
            install(path, meta, source)
        except (OSError, ValueError, EOFError) as error:
            print(f'{name}: {error}', file=sys.stderr)
            failed = True
    return int(failed)


if __name__ == '__main__':
    sys.exit(main())
