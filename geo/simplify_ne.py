#!/usr/bin/env python3
"""Simplify Natural Earth 10m countries for web: Douglas-Peucker via shapely,
keep only name + ADM0_A3 code, round coords, write + gzip."""
import json, gzip, shutil, os, sys
from shapely.geometry import shape, mapping

TOL = float(sys.argv[1]) if len(sys.argv) > 1 else 0.01  # degrees (~1.1km)
ND  = 4                                                   # coord decimals

src = json.load(open('ne_countries_10m.geojson', encoding='utf-8'))

def round_coords(o):
    if isinstance(o, (list, tuple)):
        if o and isinstance(o[0], (int, float)):
            return [round(o[0], ND), round(o[1], ND)]
        return [round_coords(x) for x in o]
    return o

out = {'type': 'FeatureCollection', 'features': []}
for f in src['features']:
    geom = shape(f['geometry']).simplify(TOL, preserve_topology=True)
    if geom.is_empty:
        continue
    gj = mapping(geom)
    gj = {'type': gj['type'], 'coordinates': round_coords(gj['coordinates'])}
    out['features'].append({
        'type': 'Feature',
        'properties': {'n': f['properties'].get('NAME', ''),
                       'ab': f['properties'].get('ADM0_A3', '')},
        'geometry': gj,
    })

json.dump(out, open('countries.min.geojson', 'w'), separators=(',', ':'))
with open('countries.min.geojson', 'rb') as i, gzip.open('countries.min.geojson.gz', 'wb', 9) as o:
    shutil.copyfileobj(i, o)

print(f'tol={TOL}  features={len(out["features"])}')
print(f'  raw : {os.path.getsize("countries.min.geojson")//1024} KB')
print(f'  gzip: {os.path.getsize("countries.min.geojson.gz")//1024} KB')
