#!/usr/bin/env python3
"""
enrich_descriptions.py
Pre-fetches Wikipedia descriptions for all sites and bakes them into sites.js.
Run once after apply_photos.py. After this, game.js needs zero API calls.
"""

import re, json, os, time, urllib.request, urllib.parse
import sys

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')

UA    = 'MonumentGuessr/1.0 (educational; taylorreeseward@gmail.com)'
DELAY = 0.5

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

def fetch_description(wiki):
    slug = urllib.parse.quote(wiki.replace(' ', '_'), safe='')
    req  = urllib.request.Request(
        f'https://en.wikipedia.org/api/rest_v1/page/summary/{slug}',
        headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=15) as r:
        data = json.loads(r.read())
    return trim(data.get('extract', ''))

def trim(text, max_chars=260):
    if not text:
        return ''
    # Strip parentheticals, tidy whitespace
    clean = re.sub(r'\s*\([^)]{0,120}\)', '', text)
    clean = re.sub(r'\s+', ' ', clean).strip()
    if len(clean) <= max_chars:
        return clean
    cut = clean[:max_chars]
    dot = cut.rfind('.')
    return clean[:dot + 1] if dot > max_chars * 0.5 else cut.rstrip() + '...'

def patch(path, descriptions):
    with open(path, encoding='utf-8') as f:
        lines = f.readlines()
    with open(path + '.bak3', 'w', encoding='utf-8') as f:
        f.writelines(lines)

    updated, hits = [], 0
    for line in lines:
        wk = re.search(r'wiki:\s*"([^"]+)"', line)
        if wk and wk.group(1) in descriptions:
            desc = descriptions[wk.group(1)].replace('\\', '\\\\').replace('"', '\\"')
            # Remove existing description field if any
            line = re.sub(r',\s*description:\s*"(?:[^"\\]|\\.)*"', '', line)
            # Insert before closing }
            line = re.sub(r'(\s*\},?\s*)$',
                          lambda m: f', description: "{desc}" }},{chr(10)}',
                          line.rstrip())
            hits += 1
        updated.append(line)

    with open(path, 'w', encoding='utf-8') as f:
        f.writelines(updated)
    return hits

def main():
    base  = os.path.dirname(os.path.abspath(__file__))
    path  = os.path.join(base, 'sites.js')
    cache = os.path.join(base, 'descriptions.json')

    sites = parse_sites(path)

    # Resume support
    results = {}
    if os.path.exists(cache):
        with open(cache, encoding='utf-8') as f:
            results = json.load(f)
        print(f'Resuming — {len(results)}/{len(sites)} already fetched\n')

    total = len(sites)
    for i, site in enumerate(sites):
        wiki      = site['wiki']
        safe_name = site['name'].encode('ascii', 'replace').decode()

        if wiki in results:
            print(f'[{i+1:3}/{total}] skip  {safe_name}')
            continue

        print(f'[{i+1:3}/{total}] {safe_name} ... ', end='', flush=True)
        try:
            desc = fetch_description(wiki)
            results[wiki] = desc
            preview = desc[:60].encode('ascii', 'replace').decode()
            print(f'OK  "{preview}..."')
        except Exception as e:
            results[wiki] = ''
            print(f'ERROR: {e}')

        with open(cache, 'w', encoding='utf-8') as f:
            json.dump(results, f, indent=2, ensure_ascii=False)

        time.sleep(DELAY)

    hits = patch(path, {k: v for k, v in results.items() if v})
    print(f'\nDone: {hits}/{total} descriptions baked into sites.js')

if __name__ == '__main__':
    main()
