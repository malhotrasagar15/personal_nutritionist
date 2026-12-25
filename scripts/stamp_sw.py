#!/usr/bin/env python3
"""Write a content hash into docs/sw.js so installed copies pick up new files.

Run after changing anything in docs/. With --check, only report whether it is current.
"""
import hashlib
import re
import sys
from pathlib import Path

DOCS = Path(__file__).resolve().parent.parent / 'docs'
SW = DOCS / 'sw.js'


def main():
    digest = hashlib.sha256()
    text = re.sub(r"const VERSION = '.*?'", "const VERSION = ''", SW.read_text())
    digest.update(text.encode())
    for path in sorted(p for p in DOCS.rglob('*') if p.is_file() and p != SW and 'vendor' not in p.parts):
        digest.update(path.relative_to(DOCS).as_posix().encode() + path.read_bytes())
    stamped = text.replace("const VERSION = ''", f"const VERSION = '{digest.hexdigest()[:12]}'")
    if '--check' in sys.argv:
        sys.exit(0 if stamped == SW.read_text() else 'sw.js is out of date: run scripts/stamp_sw.py')
    SW.write_text(stamped)


if __name__ == '__main__':
    main()
