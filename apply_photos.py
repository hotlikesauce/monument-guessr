#!/usr/bin/env python3
"""
apply_photos.py
Reads photos.json and patches sites.js to add a `photo` field to each site.
Run this after scrape_photos.py finishes.
"""

import re, json, os, shutil

def main():
    base = os.path.dirname(os.path.abspath(__file__))

    with open(os.path.join(base, 'photos.json')) as f:
        photos = json.load(f)

    sites_path = os.path.join(base, 'sites.js')
    shutil.copy(sites_path, sites_path + '.bak')

    with open(sites_path, encoding='utf-8') as f:
        lines = f.readlines()

    updated, hits = [], 0
    for line in lines:
        wk = re.search(r'wiki:\s*"([^"]+)"', line)
        if wk and wk.group(1) in photos:
            url = photos[wk.group(1)]
            # Insert photo field: wiki: "X" }  →  wiki: "X", photo: "url" }
            line = re.sub(r'(wiki:\s*"[^"]+")(\s*\})', f'\\1, photo: "{url}" }}', line)
            hits += 1
        updated.append(line)

    with open(sites_path, 'w', encoding='utf-8') as f:
        f.writelines(updated)

    print(f'Updated {hits} sites in sites.js  (backup → sites.js.bak)')

if __name__ == '__main__':
    main()
