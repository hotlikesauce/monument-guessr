#!/usr/bin/env python3
"""Round coordinates + strip props to shrink GeoJSON for web delivery."""
import json, os

# Full state name -> USPS abbreviation
ABBR = {
  'Alabama':'AL','Alaska':'AK','Arizona':'AZ','Arkansas':'AR','California':'CA',
  'Colorado':'CO','Connecticut':'CT','Delaware':'DE','District of Columbia':'DC',
  'Florida':'FL','Georgia':'GA','Hawaii':'HI','Idaho':'ID','Illinois':'IL',
  'Indiana':'IN','Iowa':'IA','Kansas':'KS','Kentucky':'KY','Louisiana':'LA',
  'Maine':'ME','Maryland':'MD','Massachusetts':'MA','Michigan':'MI','Minnesota':'MN',
  'Mississippi':'MS','Missouri':'MO','Montana':'MT','Nebraska':'NE','Nevada':'NV',
  'New Hampshire':'NH','New Jersey':'NJ','New Mexico':'NM','New York':'NY',
  'North Carolina':'NC','North Dakota':'ND','Ohio':'OH','Oklahoma':'OK','Oregon':'OR',
  'Pennsylvania':'PA','Rhode Island':'RI','South Carolina':'SC','South Dakota':'SD',
  'Tennessee':'TN','Texas':'TX','Utah':'UT','Vermont':'VT','Virginia':'VA',
  'Washington':'WA','West Virginia':'WV','Wisconsin':'WI','Wyoming':'WY','Puerto Rico':'PR',
}

def round_coords(obj, nd=4):
    if isinstance(obj, list):
        if obj and isinstance(obj[0], (int, float)):
            return [round(obj[0], nd), round(obj[1], nd)]
        return [round_coords(x, nd) for x in obj]
    return obj

# States: keep only abbreviation
s = json.load(open('states.geojson'))
for f in s['features']:
    name = f['properties'].get('name', '')
    f['properties'] = {'ab': ABBR.get(name, '')}
    f['geometry']['coordinates'] = round_coords(f['geometry']['coordinates'])
json.dump(s, open('states.min.geojson', 'w'), separators=(',', ':'))

# Counties: keep only name
c = json.load(open('counties.geojson'))
for f in c['features']:
    f['properties'] = {'n': f['properties'].get('NAME', '')}
    f['geometry']['coordinates'] = round_coords(f['geometry']['coordinates'])
json.dump(c, open('counties.min.geojson', 'w'), separators=(',', ':'))

for fn in ['states.min.geojson', 'counties.min.geojson']:
    print(f'{fn}: {os.path.getsize(fn)//1024} KB')
