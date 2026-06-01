#!/usr/bin/env python3
"""
enrich_unesco.py
Fetches all UNESCO World Heritage Sites from the official WHC API,
matches them to our sites.js entries by coordinate proximity,
and patches in the official short_description + unesco_id fields.

Run AFTER scrape_photos.py + apply_photos.py.
"""

import re, json, os, math, urllib.request, urllib.parse
import sys

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')

UA = 'MonumentGuessr/1.0 (educational; taylorreeseward@gmail.com)'
MATCH_RADIUS_KM = 50  # max distance to consider a coordinate match

# ── Haversine ──────────────────────────────────────────────────────────────

def haversine(lat1, lng1, lat2, lng2):
    R = 6371
    d = lambda a, b: (b - a) * math.pi / 180
    a = (math.sin(d(lat1, lat2) / 2) ** 2
         + math.cos(lat1 * math.pi / 180)
         * math.cos(lat2 * math.pi / 180)
         * math.sin(d(lng1, lng2) / 2) ** 2)
    return R * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))

# ── Fetch all UNESCO sites ─────────────────────────────────────────────────

def fetch_unesco_sites():
    """Pull all WHC sites from the UNESCO API (paginated)."""
    all_sites = []
    page = 1
    print('Fetching UNESCO WHC API', end='', flush=True)
    while True:
        params = urllib.parse.urlencode({
            'format': 'json',
            'order': 'id',
            'page': page,
        })
        url = f'https://whc.unesco.org/api/sites/?{params}'
        req = urllib.request.Request(url, headers={'User-Agent': UA})
        with urllib.request.urlopen(req, timeout=30) as r:
            data = json.loads(r.read())

        results = data.get('results', [])
        if not results:
            break
        all_sites.extend(results)
        print(f'.', end='', flush=True)

        if not data.get('next'):
            break
        page += 1

    print(f' {len(all_sites)} sites loaded')
    return all_sites

# ── Parse our sites.js ────────────────────────────────────────────────────

def parse_sites(path):
    with open(path, encoding='utf-8') as f:
        content = f.read()
    sites = []
    for line in content.splitlines():
        nm = re.search(r'name:\s*"([^"]+)"', line)
        la = re.search(r'lat:\s*([-\d.]+)', line)
        ln = re.search(r'lng:\s*([-\d.]+)', line)
        wk = re.search(r'wiki:\s*"([^"]+)"', line)
        if nm and la and ln and wk:
            sites.append({
                'name': nm.group(1),
                'lat': float(la.group(1)),
                'lng': float(ln.group(1)),
                'wiki': wk.group(1),
            })
    return sites

# ── Match by coordinates ───────────────────────────────────────────────────

def find_best_match(our_site, unesco_sites):
    best, best_dist = None, float('inf')
    for u in unesco_sites:
        try:
            ulat = float(u.get('latitude') or 0)
            ulng = float(u.get('longitude') or 0)
        except (ValueError, TypeError):
            continue
        if ulat == 0 and ulng == 0:
            continue
        dist = haversine(our_site['lat'], our_site['lng'], ulat, ulng)
        if dist < best_dist:
            best_dist = dist
            best = u
    if best_dist <= MATCH_RADIUS_KM:
        return best, best_dist
    return None, best_dist

# ── Clean description ──────────────────────────────────────────────────────

def clean_desc(raw):
    if not raw:
        return ''
    # Strip HTML tags
    text = re.sub(r'<[^>]+>', '', raw)
    # Collapse whitespace
    text = re.sub(r'\s+', ' ', text).strip()
    # Truncate to ~280 chars at a sentence boundary
    if len(text) <= 280:
        return text
    cut = text[:280]
    dot = cut.rfind('.')
    return text[:dot + 1] if dot > 150 else cut.rstrip() + '…'

# ── Patch sites.js ────────────────────────────────────────────────────────

def patch_sites_js(path, matches):
    """
    matches: dict of wiki -> { description, unesco_id }
    Adds/replaces  description: "..."  and  unesco_id: N  on each matched line.
    """
    with open(path, encoding='utf-8') as f:
        lines = f.readlines()

    # Make backup
    with open(path + '.bak2', 'w', encoding='utf-8') as f:
        f.writelines(lines)

    updated = []
    for line in lines:
        wk = re.search(r'wiki:\s*"([^"]+)"', line)
        if wk and wk.group(1) in matches:
            m = matches[wk.group(1)]
            desc = m['description'].replace('\\', '\\\\').replace('"', '\\"')
            uid  = m['unesco_id']

            # Remove any existing description/unesco_id fields first
            line = re.sub(r',\s*description:\s*"[^"]*"', '', line)
            line = re.sub(r',\s*unesco_id:\s*\d+', '', line)

            # Insert before closing }
            insert = f', description: "{desc}", unesco_id: {uid}'
            line = re.sub(r'(\s*\},?\s*)$', lambda m2: insert + m2.group(0), line.rstrip()) + '\n'

        updated.append(line)

    with open(path, 'w', encoding='utf-8') as f:
        f.writelines(updated)

# ── Main ──────────────────────────────────────────────────────────────────

def main():
    base = os.path.dirname(os.path.abspath(__file__))
    sites_path = os.path.join(base, 'sites.js')

    our_sites   = parse_sites(sites_path)
    unesco_list = fetch_unesco_sites()

    print(f'\nMatching {len(our_sites)} sites against {len(unesco_list)} UNESCO records...\n')

    matches   = {}
    unmatched = []

    for site in our_sites:
        unesco, dist = find_best_match(site, unesco_list)
        safe = site['name'].encode('ascii', 'replace').decode()
        if unesco:
            desc = clean_desc(
                unesco.get('short_description') or
                unesco.get('justification', '')[:500]
            )
            matches[site['wiki']] = {
                'description': desc,
                'unesco_id':   unesco.get('id_number', 0),
            }
            uid = unesco.get('id_number', '?')
            print(f"  OK  {safe}")
            print(f"      → {unesco.get('site','').encode('ascii','replace').decode()} (#{uid}, {dist:.0f} km)")
        else:
            unmatched.append(site['name'])
            print(f"  --  {safe}  (closest: {dist:.0f} km, no match)")

    print(f'\nMatched: {len(matches)}/{len(our_sites)}')
    if unmatched:
        print(f'Unmatched: {", ".join(u.encode("ascii","replace").decode() for u in unmatched)}')

    patch_sites_js(sites_path, matches)
    print('\nsites.js updated with UNESCO descriptions and IDs.')
    print('Backup saved to sites.js.bak2')

if __name__ == '__main__':
    main()
