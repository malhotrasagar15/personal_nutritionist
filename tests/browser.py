"""Minimal headless Chrome driver over a pipe, plus a local file server. Standard library only."""
import base64
import functools
import http.server
import json
import os
import select
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def serve(folder=ROOT):
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=str(folder)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f'http://127.0.0.1:{server.server_port}'


class Browser:
    def __init__(self, width=390, height=844):
        self.dir = tempfile.mkdtemp(prefix='chrome-test-')
        r_in, self.w = os.pipe()
        self.r, w_out = os.pipe()

        def wire():
            a, b = os.dup(r_in), os.dup(w_out)
            os.dup2(a, 3)
            os.dup2(b, 4)
        chrome = next(filter(None, map(shutil.which, ['google-chrome', 'chromium', 'chromium-browser'])))
        self.proc = subprocess.Popen([chrome, '--headless=new', '--remote-debugging-pipe', '--no-first-run', '--disable-gpu', f'--user-data-dir={self.dir}', 'about:blank'],
                                     preexec_fn=wire, close_fds=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        os.close(r_in)
        os.close(w_out)
        self.buf, self.n, self.session, self.events = b'', 0, None, []
        target = next(t for t in self.send('Target.getTargets')['targetInfos'] if t['type'] == 'page')
        self.session = self.send('Target.attachToTarget', targetId=target['targetId'], flatten=True)['sessionId']
        for d in ('Page', 'Runtime', 'Log', 'Network', 'DOM'):
            self.send(f'{d}.enable')
        self.send('Emulation.setDeviceMetricsOverride', width=width, height=height, deviceScaleFactor=1, mobile=True)

    def _read(self, timeout):
        end = time.time() + timeout
        while b'\0' not in self.buf:
            if not select.select([self.r], [], [], max(0, end - time.time()))[0]:
                raise TimeoutError('no answer from browser')
            self.buf += os.read(self.r, 1 << 20)
        msg, self.buf = self.buf.split(b'\0', 1)
        return json.loads(msg)

    def send(self, method, timeout=60, **params):
        self.n += 1
        msg = {'id': self.n, 'method': method, 'params': params}
        if self.session:
            msg['sessionId'] = self.session
        os.write(self.w, json.dumps(msg).encode() + b'\0')
        while True:
            m = self._read(timeout)
            if m.get('id') == self.n:
                if 'error' in m:
                    raise RuntimeError(f"{method}: {m['error']['message']}")
                return m['result']
            if m.get('method') == 'Page.javascriptDialogOpening':
                self.n += 1
                os.write(self.w, json.dumps({'id': self.n, 'method': 'Page.handleJavaScriptDialog', 'params': {'accept': True}, 'sessionId': self.session}).encode() + b'\0')
                self.n -= 1
            self.events.append(m)

    def js(self, code, timeout=60):
        r = self.send('Runtime.evaluate', timeout=timeout, expression=code, awaitPromise=True, returnByValue=True, userGesture=True)
        if 'exceptionDetails' in r:
            raise RuntimeError(r['exceptionDetails'].get('exception', {}).get('description', 'script error'))
        return r['result'].get('value')

    def wait(self, code, timeout=8):
        end = time.time() + timeout
        while time.time() < end:
            try:
                if v := self.js(f'Promise.resolve({code}).then(v => v instanceof Node ? true : v)'):
                    return v
            except RuntimeError:
                pass
            time.sleep(0.1)
        raise TimeoutError(code)

    def open(self, url):
        self.send('Page.navigate', url=url)

    def click(self, selector):
        self.wait(f'!!document.querySelector({json.dumps(selector)})', 10)
        self.js(f'document.querySelector({json.dumps(selector)}).click()')

    def fill(self, selector, value):
        self.wait(f'!!document.querySelector({json.dumps(selector)})', 10)
        self.js(f'(()=>{{const e=document.querySelector({json.dumps(selector)});e.value={json.dumps(str(value))};for(const t of ["input","change"])e.dispatchEvent(new Event(t,{{bubbles:true}}))}})()')

    def upload(self, selector, path):
        node = self.send('DOM.querySelector', nodeId=self.send('DOM.getDocument')['root']['nodeId'], selector=selector)['nodeId']
        self.send('DOM.setFileInputFiles', files=[str(path)], nodeId=node)

    def shot(self, path, full=False):
        Path(path).write_bytes(base64.b64decode(self.send('Page.captureScreenshot', format='png', captureBeyondViewport=full)['data']))

    def problems(self):
        out = []
        for e in self.events:
            p = e.get('params', {})
            if e.get('method') == 'Runtime.exceptionThrown':
                d = p['exceptionDetails']
                out.append(d.get('exception', {}).get('description') or d['text'])
            elif e.get('method') == 'Log.entryAdded' and p['entry']['level'] == 'error':
                out.append(f"{p['entry']['text']} {p['entry'].get('url', '')}")
        return out

    def close(self):
        self.proc.terminate()
        self.proc.wait(10)
        shutil.rmtree(self.dir, ignore_errors=True)
