# EDGAR Bridge, daily public data. Author: E.Trousselle. MIT License.
"""Shared helpers: polite downloads and files kept between runs."""
import json
import os
import threading
import time
import urllib.error
import urllib.request

OUT = os.environ.get('OUT', 'out')
OWNER = os.environ.get('GITHUB_REPOSITORY_OWNER', 'local')
AGENT = f'edgar-bridge-mcp data job {OWNER}@users.noreply.github.com'


class Pace:
    """Spaces requests across threads. The SEC allows 10 a second; this stays below."""

    def __init__(self, per_second):
        self.gap, self.next, self.lock = 1 / per_second, 0.0, threading.Lock()

    def wait(self):
        with self.lock:
            now = time.monotonic()
            at = max(now, self.next)
            self.next = at + self.gap
        time.sleep(max(0, at - now))


def get(url, pace, tries=4, missing_ok=False):
    for attempt in range(tries):
        pace.wait()
        try:
            request = urllib.request.Request(url, headers={'User-Agent': AGENT})
            with urllib.request.urlopen(request, timeout=40) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code in (403, 404) and missing_ok:
                return None
            if attempt == tries - 1 or e.code == 404:
                raise
            time.sleep((30 if e.code in (403, 429) else 2) * (attempt + 1))
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if attempt == tries - 1:
                raise
            time.sleep(2 * (attempt + 1))


def load(name, default):
    try:
        with open(os.path.join(OUT, name), encoding='utf-8') as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def save(name, data):
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, name), 'w', encoding='utf-8') as f:
        if isinstance(data, str):
            f.write(data)
        else:
            json.dump(data, f, ensure_ascii=False, separators=(',', ':'))


def clean(text, limit=120):
    return ' '.join(str(text or '').replace('|', '/').split())[:limit]
