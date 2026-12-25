#!/usr/bin/env python3
"""Run the unit tests in headless Chrome: python3 tests/run.py [-v]"""
import json
import sys

from browser import Browser, serve

server, url = serve()
b = Browser()
try:
    b.open(f'{url}/tests/index.html')
    out = b.wait('window.testResults', 240)
finally:
    b.close()
for r in out['results']:
    print('FAIL' if r['error'] else 'ok  ', r['name'], f"({r['ms']} ms)", r['error'] or '')
if '-v' in sys.argv:
    print(json.dumps(out['stats'], indent=1))
sys.exit(any(r['error'] for r in out['results']))
