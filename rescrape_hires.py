#!/usr/bin/env python3
"""Re-fetch every site photo at high resolution and overwrite the same S3 keys.
Because keys/URLs are unchanged, sites.js needs no edits.

Method: REST summary -> thumbnail URL -> rewrite width down a ladder until one
returns 200 (largest available up to 1600px). Re-encode to the key's existing
format so content-type stays correct.
"""
import json, os, re, io, time, tempfile, subprocess, sys
import urllib.request, urllib.error
from PIL import Image

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')

BUCKET = 'monumentguessr-photos'
REGION = 'us-east-1'
UA     = {'User-Agent': 'MonumentGuessr/1.0 (taylorreeseward@gmail.com)'}
LADDER = [1600, 1280, 1024, 800]
CT     = {'.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp','.gif':'image/gif'}

def fetch(url):
    return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30).read()

def rest_thumb(title):
    slug = urllib.parse.quote(title.replace(' ', '_'), safe='')
    d = json.loads(fetch(f'https://en.wikipedia.org/api/rest_v1/page/summary/{slug}'))
    return d.get('thumbnail', {}).get('source')

def best_image(thumb_url):
    """Try ladder widths; return (bytes, width) of largest that loads."""
    for w in LADDER:
        url = re.sub(r'/\d+px-', f'/{w}px-', thumb_url)
        try:
            data = fetch(url)
            im = Image.open(io.BytesIO(data)); im.load()
            return data, im.width, im
        except urllib.error.HTTPError as e:
            if e.code in (400, 404):
                continue
            raise
    # last resort: the thumb as-is
    data = fetch(thumb_url)
    im = Image.open(io.BytesIO(data)); im.load()
    return data, im.width, im

def reencode(im, ext):
    buf = io.BytesIO()
    if ext in ('.jpg', '.jpeg'):
        im.convert('RGB').save(buf, 'JPEG', quality=88, optimize=True, progressive=True)
    elif ext == '.png':
        im.save(buf, 'PNG', optimize=True)
    elif ext == '.webp':
        im.save(buf, 'WEBP', quality=88)
    else:
        im.convert('RGB').save(buf, 'JPEG', quality=88)
    return buf.getvalue()

def upload(data, key, ext):
    with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as f:
        f.write(data); tmp = f.name
    try:
        r = subprocess.run(
            ['aws','s3','cp',tmp,f's3://{BUCKET}/{key}',
             '--content-type',CT.get(ext,'image/jpeg'),
             '--cache-control','public,max-age=604800','--region',REGION],
            capture_output=True, text=True)
        return r.returncode == 0
    finally:
        os.unlink(tmp)

def main():
    import urllib.parse
    base = os.path.dirname(os.path.abspath(__file__))
    photos = json.load(open(os.path.join(base, 'photos.json'), encoding='utf-8'))

    done_path = os.path.join(base, 'rescrape_done.json')
    done = json.load(open(done_path)) if os.path.exists(done_path) else {}

    total = len(photos)
    for i, (wiki, url) in enumerate(photos.items()):
        safe = wiki.encode('ascii','replace').decode()
        if wiki in done:
            print(f'[{i+1:3}/{total}] skip {safe}'); continue
        # key = path after the bucket host
        key = urllib.parse.unquote(url.split('.amazonaws.com/')[-1])
        ext = os.path.splitext(key)[-1].lower() or '.jpg'
        print(f'[{i+1:3}/{total}] {safe} ... ', end='', flush=True)
        try:
            thumb = rest_thumb(wiki)
            if not thumb:
                print('no thumb'); continue
            raw, w, im = best_image(thumb)
            out = reencode(im, ext)
            if upload(out, key, ext):
                done[wiki] = w
                print(f'{w}px  {len(out)//1024}KB')
            else:
                print('upload failed')
        except Exception as e:
            print(f'ERR {e}')
        json.dump(done, open(done_path,'w'))
        time.sleep(0.4)

    widths = sorted(done.values())
    if widths:
        print(f'\nDone {len(done)}/{total}. width min={widths[0]} median={widths[len(widths)//2]} max={widths[-1]}')

if __name__ == '__main__':
    import urllib.parse
    main()
