#!/usr/bin/env python3
"""
scrape_photos.py — Download UNESCO site photos from Wikipedia → upload to S3.
Resumes automatically if interrupted. Run: python scrape_photos.py
"""

import re, json, os, time, tempfile, subprocess
import urllib.request, urllib.parse, urllib.error
import sys

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')

BUCKET     = 'monumentguessr-photos'
REGION     = 'us-east-1'
PREFIX     = 'photos'
DELAY      = 1.5
RETRY_WAIT = 30
UA         = 'MonumentGuessr/1.0 (educational; taylorreeseward@gmail.com)'

# ── Parse sites.js ─────────────────────────────────────────────────────────

def parse_sites(path):
    with open(path, encoding='utf-8') as f:
        content = f.read()
    sites = []
    for line in content.splitlines():
        nm = re.search(r'name:\s*"([^"]+)"', line)
        wk = re.search(r'wiki:\s*"([^"]+)"', line)
        if nm and wk:
            sites.append({'name': nm.group(1), 'wiki': wk.group(1)})
    return sites

# ── Get raw thumbnail URL (no size bumping here) ────────────────────────────

def wiki_image_url(title):
    slug = urllib.parse.quote(title.replace(' ', '_'), safe='')

    # REST v1 summary — no pithumbsize restriction in this endpoint
    try:
        req = urllib.request.Request(
            f'https://en.wikipedia.org/api/rest_v1/page/summary/{slug}',
            headers={'User-Agent': UA})
        with urllib.request.urlopen(req, timeout=20) as r:
            data = json.loads(r.read())
        if 'thumbnail' in data:
            return data['thumbnail']['source']
    except Exception:
        pass

    # Action API fallback — 320 is always a valid pithumbsize
    for attempt in range(3):
        try:
            params = urllib.parse.urlencode({
                'action': 'query', 'titles': title,
                'prop': 'pageimages', 'format': 'json', 'pithumbsize': '320',
            })
            req = urllib.request.Request(
                f'https://en.wikipedia.org/w/api.php?{params}',
                headers={'User-Agent': UA})
            with urllib.request.urlopen(req, timeout=20) as r:
                data = json.loads(r.read())
            page = next(iter(data['query']['pages'].values()))
            if 'thumbnail' in page:
                return page['thumbnail']['source']
            return None
        except urllib.error.HTTPError as e:
            if e.code == 429 and attempt < 2:
                print(f'rate-limited, waiting {RETRY_WAIT}s ... ', end='', flush=True)
                time.sleep(RETRY_WAIT)
            else:
                return None
        except Exception:
            return None
    return None

# ── Download: try 800px, fall back to original if CDN rejects it ────────────

EXT_MAP = {'.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
           '.png': 'image/png',  '.webp': 'image/webp', '.gif': 'image/gif'}

def ext_of(url):
    e = os.path.splitext(url.split('?')[0])[-1].lower()
    return e if e in EXT_MAP else '.jpg'

def download(base_url):
    large_url = re.sub(r'/\d+px-', '/800px-', base_url)
    for url in ([large_url, base_url] if large_url != base_url else [base_url]):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA})
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.read(), url
        except urllib.error.HTTPError as e:
            if e.code in (400, 404) and url == large_url:
                continue  # try original size
            raise
    raise Exception('download failed for both sizes')

# ── S3 upload ───────────────────────────────────────────────────────────────

def upload(data, key, content_type):
    with tempfile.NamedTemporaryFile(delete=False, suffix=os.path.splitext(key)[-1]) as f:
        f.write(data); tmp = f.name
    try:
        r = subprocess.run(
            ['aws', 's3', 'cp', tmp, f's3://{BUCKET}/{key}',
             '--content-type', content_type, '--region', REGION],
            capture_output=True, text=True)
        return r.returncode == 0
    finally:
        os.unlink(tmp)

def public_url(key):
    return (f'https://{BUCKET}.s3.{REGION}.amazonaws.com/'
            f'{urllib.parse.quote(key, safe="/")}')

# ── Main ───────────────────────────────────────────────────────────────────

def main():
    base  = os.path.dirname(os.path.abspath(__file__))
    sites = parse_sites(os.path.join(base, 'sites.js'))
    out   = os.path.join(base, 'photos.json')

    results = {}
    if os.path.exists(out):
        with open(out) as f:
            results = json.load(f)
        if results:
            print(f'Resuming — {len(results)}/{len(sites)} already done\n')

    total = len(sites)
    for i, site in enumerate(sites):
        wiki      = site['wiki']
        safe_name = site['name'].encode('ascii', 'replace').decode()

        if wiki in results:
            print(f'[{i+1:3}/{total}] skip  {safe_name}')
            continue

        print(f'[{i+1:3}/{total}] {safe_name} ... ', end='', flush=True)

        try:
            base_url = wiki_image_url(wiki)
            if not base_url:
                print('no image found')
                time.sleep(DELAY); continue

            data, used_url = download(base_url)
            ext = ext_of(used_url)
            key = f'{PREFIX}/{wiki}{ext}'

            if upload(data, key, EXT_MAP[ext]):
                results[wiki] = public_url(key)
                size_kb = len(data) // 1024
                flag = '' if used_url == re.sub(r'/\d+px-', '/800px-', base_url) else ' (original size)'
                print(f'OK {size_kb} KB{flag}')
            else:
                print('S3 upload failed')

        except Exception as e:
            print(f'ERROR: {e}')

        with open(out, 'w') as f:
            json.dump(results, f, indent=2)

        time.sleep(DELAY)

    print(f'\n{"="*50}')
    print(f'Done: {len(results)}/{total} photos uploaded')
    print(f'Next: python apply_photos.py')

if __name__ == '__main__':
    main()
