const state = {
  sites: [],
  round: 0,
  guess: null,
  scores: [],
  distances: [],
  hintLevel: 0,
  testing: false,
  phase: 'guessing',
  map: null,
  guessMarker: null,
  targetMarker: null,
  revealLine: null,
};

// ── Daily seed ─────────────────────────────────────────────────────────────

function getTodayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function hashSeed(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(31, h) + str.charCodeAt(i) | 0;
  }
  return h;
}

function seededPick(sites, seed, count) {
  const used = new Set();
  const result = [];
  let s = seed;
  while (result.length < count) {
    s = Math.imul(s ^ (s >>> 16), 0x45d9f3b);
    s = Math.imul(s ^ (s >>> 16), 0x45d9f3b);
    s ^= (s >>> 16);
    const idx = Math.abs(s) % sites.length;
    if (!used.has(idx)) {
      used.add(idx);
      result.push(sites[idx]);
    }
  }
  return result;
}

// ── Site info (image + description) ────────────────────────────────────────

function trimExtract(text, max = 250) {
  if (!text) return '';
  const clean = text.replace(/\s*\([^)]{0,100}\)/g, '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const dot = cut.lastIndexOf('.');
  return dot > max * 0.55 ? clean.slice(0, dot + 1) : cut.trimEnd() + '…';
}

function stripHtml(html) {
  const el = document.createElement('div');
  el.innerHTML = html;
  return el.textContent || '';
}

// JSONP loader — bypasses CORS entirely, works from file:// with no issues
function fetchSiteInfoJsonp(title) {
  return new Promise((resolve) => {
    const cb = `_wg_${Date.now()}`;
    const script = document.createElement('script');
    const done = (result) => {
      delete window[cb];
      if (script.parentNode) script.remove();
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => done({ imageUrl: null, description: '' }), 8000);

    window[cb] = (data) => {
      try {
        const page = Object.values(data.query.pages)[0];
        const imageUrl = page.thumbnail
          ? page.thumbnail.source.replace(/\/\d+px-/, '/900px-')
          : null;
        done({ imageUrl, description: trimExtract(stripHtml(page.extract || '')) });
      } catch {
        done({ imageUrl: null, description: '' });
      }
    };

    script.onerror = () => done({ imageUrl: null, description: '' });
    // 320 is always accepted; we then rewrite the URL to a larger size
    script.src =
      `https://en.wikipedia.org/w/api.php?action=query` +
      `&titles=${encodeURIComponent(title)}` +
      `&prop=pageimages|extracts&exintro=1&exsentences=3` +
      `&format=json&pithumbsize=320&callback=${cb}`;
    document.head.appendChild(script);
  });
}

async function fetchSiteInfo(site) {
  // Fast path: everything pre-baked — zero network calls
  if (site.photo && site.description) {
    return { imageUrl: site.photo, description: site.description };
  }
  // Photo baked, description needs fetching
  if (site.photo) {
    const desc = await fetchDescriptionOnly(site.wiki);
    return { imageUrl: site.photo, description: desc };
  }

  // Try fetch() — works when served over HTTP/HTTPS
  try {
    const slug = site.wiki.replace(/ /g, '_');
    const resp = await fetch(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(slug)}`
    );
    if (resp.ok) {
      const data = await resp.json();
      const imageUrl = data.thumbnail
        ? data.thumbnail.source.replace(/\/\d+px-/, '/900px-')
        : null;
      if (imageUrl) return { imageUrl, description: trimExtract(data.extract || '') };
    }
  } catch { /* fall through */ }

  // JSONP fallback — no CORS, works from file:// or anywhere
  return fetchSiteInfoJsonp(site.wiki);
}

async function fetchDescriptionOnly(title) {
  try {
    const slug = title.replace(/ /g, '_');
    const resp = await fetch(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(slug)}`
    );
    if (resp.ok) {
      const data = await resp.json();
      return trimExtract(data.extract || '');
    }
  } catch { /* fall through */ }
  return '';
}

// ── Hint ───────────────────────────────────────────────────────────────────

function getRegionHint(country) {
  const c = country.toLowerCase();
  if (/usa|canada|mexico|cuba|guatemala|panama|costa rica|honduras|nicaragua|belize/.test(c)) return 'North or Central America';
  if (/peru|bolivia|chile|brazil|argentina|ecuador|colombia|venezuela|uruguay|paraguay/.test(c)) return 'South America';
  if (/uk|united kingdom|france|spain|italy|germany|greece|croatia|czech|hungary|poland|estonia|latvia|lithuania|austria|belgium|norway|sweden|finland|denmark|iceland|netherlands|portugal|switzerland|romania|bulgaria|montenegro|bosnia|north macedonia|serbia|slovenia|slovakia|ukraine|malta|ireland|vatican|luxembourg/.test(c)) return 'Europe';
  if (/turkey/.test(c))                                    return 'Turkey';
  if (/russia/.test(c))                                    return 'Russia';
  if (/egypt|morocco|tunisia|algeria|libya|sudan|senegal|mali|ethiopia|kenya|tanzania|uganda|rwanda|zimbabwe|zambia|botswana|namibia|mozambique|madagascar|nigeria|ghana|south africa/.test(c)) return 'Africa';
  if (/jordan|israel|jerusalem|palestine|iran|iraq|saudi|united arab emirates|uae|qatar|oman|kuwait|bahrain|lebanon|syria|yemen/.test(c)) return 'the Middle East';
  if (/uzbekistan|kazakhstan|turkmenistan|tajikistan|kyrgyzstan/.test(c)) return 'Central Asia';
  if (/india|sri lanka|nepal|bhutan|bangladesh|pakistan|afghanistan|maldives/.test(c)) return 'South Asia';
  if (/china|japan|korea|cambodia|vietnam|laos|myanmar|indonesia|thailand|malaysia|singapore|philippines|taiwan|hong kong|mongolia|brunei/.test(c)) return 'East or Southeast Asia';
  if (/australia|new zealand|polynesia|fiji|samoa|tahiti|papua|tonga/.test(c)) return 'Oceania';
  return 'somewhere in the world';
}

// Progressive hint tiers — each escalates how much it reveals and lowers the cap.
// (A free opening clue is shown automatically before any of these and costs nothing.)
const HINT_TIERS = [
  { label: 'Region',  cap: 75 },
  { label: 'Country', cap: 25 },
];

function hintText(site, level) {
  if (level === 1) return getRegionHint(site.country);
  return site.country;
}

// Strip the site name, country and any place-words from text so a description
// can be shown without giving away the location. Used for the free clue teaser
// and the cap-50 "Description" hint.
function scrubPlaces(text, site) {
  if (!text) return '';
  let t = ' ' + text + ' ';
  const terms = new Set();
  const add = s => { s = (s || '').trim(); if (s.length > 2) terms.add(s); };
  add(site.name);
  add(site.wiki.replace(/_/g, ' '));
  site.country.split(/[\/,&]/).forEach(add);
  // Individual words of the name longer than 3 chars catch embedded city/region names
  site.name.split(/[\s,()]+/).forEach(w => { if (w.length > 3) add(w); });
  // Longest first so "South Africa" is removed before "Africa"
  [...terms].sort((a, b) => b.length - a.length).forEach(term => {
    const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    t = t.replace(new RegExp(`\\b${esc}\\b`, 'gi'), '');
  });
  // Tidy dangling connectives and punctuation left behind by removals
  t = t.replace(/\b(in|of|near|on|at|from)\s+(the\s+)?(\s|[,.;])/gi, '$3')
       .replace(/\(\s*\)/g, '')
       .replace(/\s{2,}/g, ' ')
       .replace(/\s+([,.;:])/g, '$1')
       .replace(/[,.;:]\s*([,.;:])/g, '$1')
       .replace(/^[\s,;.]+/, '')
       .trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function firstSentence(t) {
  if (!t) return '';
  const m = t.match(/^.*?[.!?](\s|$)/);
  let s = (m ? m[0] : t).trim();
  if (s.length > 170) s = s.slice(0, 167).trimEnd() + '…';
  return s;
}

// ── Free opening clue (no cost, no location) ────────────────────────────────

function showFreeClue(site) {
  const box = document.getElementById('clue-box');
  if (!box) return;
  const type = site.type || 'Landmark';
  let teaser = site.clue;
  if (!teaser) {
    const scrubbed = firstSentence(scrubPlaces(site._description || '', site));
    teaser = scrubbed || 'A noteworthy place — can you pin it on the map?';
  }
  box.innerHTML =
    `<span class="clue-tag">Clue</span>` +
    `<span class="clue-type">${type}</span>` +
    `<span class="clue-text">${teaser}</span>`;
  box.style.display = 'flex';
}

function useHint() {
  if (state.phase !== 'guessing' || state.hintLevel >= HINT_TIERS.length) return;
  state.hintLevel++;
  const site = state.sites[state.round];
  const tier = HINT_TIERS[state.hintLevel - 1];

  const box = document.getElementById('hint-box');
  const line = document.createElement('div');
  line.className = 'hint-line';
  line.innerHTML = `<span class="hint-tag">${tier.label}</span><span>${hintText(site, state.hintLevel)}</span>`;
  box.appendChild(line);
  box.style.display = 'flex';

  updateHintButton();
}

function updateHintButton() {
  const btn = document.getElementById('hint-btn');
  if (state.hintLevel >= HINT_TIERS.length) { btn.style.display = 'none'; return; }
  const next = HINT_TIERS[state.hintLevel];
  btn.style.display = 'block';
  btn.disabled = false;
  btn.textContent = `Hint ${state.hintLevel + 1}: ${next.label} · caps at ${next.cap} pts`;
}

// ── Map helpers ────────────────────────────────────────────────────────────

// Great-circle interpolation, antimeridian-safe
function greatCircle(lat1, lng1, lat2, lng2, steps = 100) {
  const D2R = Math.PI / 180, R2D = 180 / Math.PI;
  const φ1 = lat1*D2R, λ1 = lng1*D2R, φ2 = lat2*D2R, λ2 = lng2*D2R;
  const Δσ = 2 * Math.asin(Math.sqrt(
    Math.sin((φ2-φ1)/2)**2 + Math.cos(φ1)*Math.cos(φ2)*Math.sin((λ2-λ1)/2)**2));
  const pts = Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    if (Δσ < 1e-10) return [lat1, lng1];
    const A = Math.sin((1-t)*Δσ)/Math.sin(Δσ), B = Math.sin(t*Δσ)/Math.sin(Δσ);
    const x = A*Math.cos(φ1)*Math.cos(λ1) + B*Math.cos(φ2)*Math.cos(λ2);
    const y = A*Math.cos(φ1)*Math.sin(λ1) + B*Math.cos(φ2)*Math.sin(λ2);
    const z = A*Math.sin(φ1) + B*Math.sin(φ2);
    return [Math.atan2(z, Math.sqrt(x*x+y*y))*R2D, Math.atan2(y,x)*R2D];
  });
  // Unwrap longitudes so line doesn't jump across the antimeridian
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i-1][1];
    let lng = pts[i][1];
    while (lng - prev > 180) lng -= 360;
    while (prev - lng > 180) lng += 360;
    pts[i][1] = lng;
  }
  return pts;
}

function scoreToColor(score) {
  if (score >= 90) return '#22c55e';
  if (score >= 65) return '#f7c948';
  if (score >= 35) return '#f97316';
  return '#ef4444';
}

function clearReveal() {
  if (state.guessMarker)  { state.guessMarker.remove();  state.guessMarker  = null; }
  if (state.targetMarker) { state.targetMarker.remove(); state.targetMarker = null; }
  if (state.revealLine)   { state.revealLine.remove();   state.revealLine   = null; }
}

const GUESS_ICON = () => L.divIcon({
  className: 'pin-wrap',
  html: '<div class="map-pin map-pin--guess"></div>',
  iconSize: [22, 22], iconAnchor: [11, 22],
});
const TARGET_ICON = () => L.divIcon({
  className: 'pin-wrap',
  html: '<div class="map-pin map-pin--target"></div>',
  iconSize: [26, 26], iconAnchor: [13, 26],
});

// ── Map setup ──────────────────────────────────────────────────────────────

function setupMap() {
  state.map = L.map('globe-container', {
    center: [20, 0],
    zoom: 2,
    minZoom: 2,
    maxZoom: 12,
    worldCopyJump: true,
    zoomControl: false,
  });

  L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    { attribution: '© Esri', maxZoom: 19 }
  ).addTo(state.map);

  state.map.on('click', handleMapClick);

  // Recalculate size once flex layout settles + on resize
  setTimeout(() => state.map.invalidateSize(), 60);
  window.addEventListener('resize', () => state.map.invalidateSize());

  loadBoundaries();
  state.map.on('zoomend moveend', refreshBoundaries);
}

// ── Admin boundaries (world countries + US states) ──────────────────────────
// Hosted as gzipped GeoJSON on S3, browser-cached. White outlines + labels,
// no cities, zoom-gated and non-interactive so they never block guess taps.

const GEO_BASE = 'https://monumentguessr-photos.s3.us-east-1.amazonaws.com/geo';

const boundaries = {
  countriesLayer: null, statesLayer: null,
  countryLabelData: [], stateLabelData: [],
  labelGroup: null,
};

function featureBox(feature) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  (function scan(c) {
    if (typeof c[0] === 'number') {
      if (c[0] < minX) minX = c[0]; if (c[0] > maxX) maxX = c[0];
      if (c[1] < minY) minY = c[1]; if (c[1] > maxY) maxY = c[1];
    } else c.forEach(scan);
  })(feature.geometry.coordinates);
  return { lat: (minY + maxY) / 2, lng: (minX + maxX) / 2,
           w: maxX - minX, bbox: [minX, minY, maxX, maxY] };
}

async function fetchGeo(name) {
  const r = await fetch(`${GEO_BASE}/${name}.geojson`);
  return r.json();
}

// 3-letter code baked into properties (ADM0_A3); fall back to first 3 of name
function countryAbbr(f) {
  const ab = f.properties && f.properties.ab;
  if (ab && /^[A-Za-z]{3}$/.test(ab)) return ab.toUpperCase();
  return ((f.properties && f.properties.n) || '').replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase();
}

async function loadBoundaries() {
  boundaries.labelGroup = L.layerGroup().addTo(state.map);

  // Country borders — global, always visible
  try {
    const countries = await fetchGeo('countries');
    boundaries.countriesLayer = L.geoJSON(countries, {
      style: { color: '#ffffff', weight: 1, opacity: 0.5,
               fill: false, interactive: false },
      interactive: false,
      renderer: L.canvas({ padding: 0.5 }),
    }).addTo(state.map);
    boundaries.countryLabelData = countries.features.map(f => ({
      ...featureBox(f), text: countryAbbr(f),
    }));
  } catch (e) { console.warn('countries load failed', e); }

  // US state borders — zoom-gated
  try {
    const states = await fetchGeo('states');
    boundaries.statesLayer = L.geoJSON(states, {
      style: { color: '#ffffff', weight: 0.6, opacity: 0.4,
               fill: false, interactive: false },
      interactive: false,
      renderer: L.canvas({ padding: 0.5 }),
    });
    boundaries.stateLabelData = states.features.map(f => ({
      ...featureBox(f), text: f.properties.ab,
    }));
  } catch (e) { console.warn('states load failed', e); }

  refreshBoundaries();
}

function makeLabel(d, cls) {
  return L.marker([d.lat, d.lng], {
    interactive: false, keyboard: false,
    icon: L.divIcon({ className: '', html: `<span class="map-label ${cls}">${d.text}</span>` }),
  });
}

function refreshBoundaries() {
  if (!boundaries.labelGroup) return;
  const z = state.map.getZoom();
  const m = state.map;

  // US state borders show at z >= 5 (countries are always on)
  if (boundaries.statesLayer) {
    if (z >= 5) { if (!m.hasLayer(boundaries.statesLayer)) boundaries.statesLayer.addTo(m); }
    else if (m.hasLayer(boundaries.statesLayer)) m.removeLayer(boundaries.statesLayer);
  }

  // Labels: rebuild for current viewport only
  boundaries.labelGroup.clearLayers();
  if (z < 3) return;
  const view = m.getBounds();

  // Country labels (z 3+), capped. Skip antimeridian-spanning bboxes.
  if (z < 6) {
    let n = 0;
    for (const d of boundaries.countryLabelData) {
      if (d.text && d.w < 90 && view.contains([d.lat, d.lng])) {
        boundaries.labelGroup.addLayer(makeLabel(d, 'map-label--country'));
        if (++n > 40) break;
      }
    }
  }

  // US state abbreviations (z >= 5)
  if (z >= 5) {
    for (const d of boundaries.stateLabelData) {
      if (d.text && d.w < 90 && view.contains([d.lat, d.lng])) {
        boundaries.labelGroup.addLayer(makeLabel(d, 'map-label--state'));
      }
    }
  }
}

// ── Round management ───────────────────────────────────────────────────────

async function startRound(i) {
  state.round = i;
  state.guess = null;
  state.phase = 'guessing';

  if (state.testing) state.sites[i] = pickRandomSite();

  clearReveal();
  if (state.guessMarker) { state.guessMarker.remove(); state.guessMarker = null; }
  state.map.setView([20, 0], 2);
  state.hintLevel = 0;

  document.getElementById('round-badge').textContent =
    state.testing ? `Test · Round ${i + 1}` : `Round ${i + 1} of 5`;
  const hintBox = document.getElementById('hint-box');
  hintBox.innerHTML = '';
  hintBox.style.display = 'none';
  const clueBox = document.getElementById('clue-box');
  clueBox.innerHTML = '';
  clueBox.style.display = 'none';
  document.getElementById('confirm-btn').disabled = true;
  document.getElementById('confirm-btn').style.display = 'block';
  document.getElementById('next-btn').style.display = 'none';
  document.getElementById('reveal-section').style.display = 'none';
  document.getElementById('site-description').style.display = 'none';
  document.getElementById('site-photo').style.opacity = '0';
  document.getElementById('photo-loading').style.display = 'flex';
  document.getElementById('photo-loading').textContent = 'Loading';
  updateHintButton();

  const site = state.sites[i];
  const { imageUrl, description } = await fetchSiteInfo(site);

  // Cache description on the site object for use in confirmGuess
  site._description = description;

  // Free opening clue — shown automatically, costs no points, gives no location
  if (state.phase === 'guessing' && state.round === i) showFreeClue(site);

  const img = document.getElementById('site-photo');
  const loader = document.getElementById('photo-loading');
  if (imageUrl) {
    img.onload  = () => { loader.style.display = 'none'; img.style.opacity = '1'; };
    img.onerror = () => { loader.textContent = 'Photo unavailable'; };
    img.src = imageUrl;
  } else {
    loader.textContent = 'Photo unavailable';
  }
}

function handleMapClick(e) {
  if (state.phase !== 'guessing') return;
  const { lat, lng } = e.latlng;
  state.guess = { lat, lng };
  if (state.guessMarker) state.guessMarker.remove();
  state.guessMarker = L.marker([lat, lng], { icon: GUESS_ICON() }).addTo(state.map);
  document.getElementById('confirm-btn').disabled = false;
}

function confirmGuess() {
  if (!state.guess || state.phase !== 'guessing') return;
  state.phase = 'revealed';

  const site     = state.sites[state.round];
  const dist     = Scoring.haversineKm(state.guess.lat, state.guess.lng, site.lat, site.lng);
  const rawScore = Scoring.calcScore(dist, site.radius);
  const score    = Math.min(rawScore, Scoring.capForHints(state.hintLevel));

  state.distances.push(dist);
  state.scores.push(score);

  // Draw great-circle line + target marker
  const color = scoreToColor(score);
  const gcPts = greatCircle(state.guess.lat, state.guess.lng, site.lat, site.lng);
  state.revealLine   = L.polyline(gcPts,         { color, weight: 2.5, opacity: 0.9 }).addTo(state.map);
  state.targetMarker = L.marker([site.lat, site.lng], { icon: TARGET_ICON() }).addTo(state.map);

  // Fit map to show both points with padding
  const bounds = L.latLngBounds([[state.guess.lat, state.guess.lng], [site.lat, site.lng]]);
  state.map.fitBounds(bounds, { padding: [60, 60], maxZoom: 8, animate: true });

  // Hide hint button + hint/clue boxes
  document.getElementById('hint-btn').style.display = 'none';
  document.getElementById('hint-box').style.display = 'none';
  document.getElementById('clue-box').style.display = 'none';

  // Reveal panel
  const capNote = state.hintLevel > 0 ? ` (${state.hintLevel} hint${state.hintLevel > 1 ? 's' : ''})` : '';
  document.getElementById('site-name').textContent        = site.name;
  document.getElementById('site-country').textContent     = site.country;
  document.getElementById('dist-display').textContent     = Scoring.formatDist(dist);
  document.getElementById('round-score').textContent      = `+${score}${capNote}`;
  document.getElementById('total-score').textContent      = state.scores.reduce((a, b) => a + b, 0);
  document.getElementById('reveal-section').style.display = 'block';

  const descEl = document.getElementById('site-description');
  if (site._description) {
    descEl.textContent = site._description;
    descEl.style.display = 'block';
  } else {
    descEl.style.display = 'none';
  }

  document.getElementById('confirm-btn').style.display = 'none';
  const nextBtn = document.getElementById('next-btn');
  nextBtn.style.display = 'block';
  nextBtn.textContent = state.testing ? 'Next Site →'
                      : state.round < 4 ? 'Next Round →' : 'See Results →';
}

function nextRound() {
  if (state.testing) { startRound(state.round + 1); return; }
  if (state.round < 4) {
    startRound(state.round + 1);
  } else {
    showSummary();
  }
}

// ── Summary ────────────────────────────────────────────────────────────────

function showSummary() {
  const total = state.scores.reduce((a, b) => a + b, 0);
  const saved = {
    date: getTodayStr(),
    total,
    scores: state.scores,
    distances: state.distances,
    sites: state.sites.map(s => s.name),
  };
  localStorage.setItem('monumentguessr-daily', JSON.stringify(saved));
  updateStats(total);
  renderSummary(saved);
  document.getElementById('game-screen').style.display = 'none';
  document.getElementById('summary-screen').style.display = 'flex';
}

function renderSummary(saved) {
  document.getElementById('final-score').textContent = `${saved.total} / 500`;
  const pct = saved.total / 500;
  document.getElementById('result-msg').textContent =
    pct === 1   ? 'Perfect score!'  :
    pct >= 0.9  ? 'Outstanding!'    :
    pct >= 0.75 ? 'Impressive!'     :
    pct >= 0.5  ? 'Solid effort!'   :
    pct >= 0.25 ? 'Keep exploring!' : 'Better luck tomorrow!';

  const list = document.getElementById('round-list');
  list.innerHTML = '';
  saved.sites.forEach((name, i) => {
    const score = saved.scores[i];
    const bar   = score >= 90 ? '🟩' : score >= 70 ? '🟨' : score >= 40 ? '🟧' : '🟥';
    const row   = document.createElement('div');
    row.className = 'round-row';
    row.innerHTML = `
      <span class="rr-bar">${bar}</span>
      <span class="rr-name">${name}</span>
      <span class="rr-dist">${Scoring.formatDist(saved.distances[i])}</span>
      <span class="rr-pts">${score} pts</span>
    `;
    list.appendChild(row);
  });
}

function flashShareBtn(msg) {
  const btn = document.getElementById('share-btn');
  if (!btn) return;
  btn.textContent = msg;
  setTimeout(() => { btn.textContent = 'Share Result'; }, 2000);
}

function legacyCopy(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
    document.body.appendChild(ta);
    ta.focus(); ta.select();
    ta.setSelectionRange(0, text.length); // iOS
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}

async function shareResult() {
  const saved = JSON.parse(localStorage.getItem('monumentguessr-daily') || 'null');
  if (!saved || !Array.isArray(saved.scores)) return;
  const bars = saved.scores.map(s => s >= 90 ? '🟩' : s >= 70 ? '🟨' : s >= 40 ? '🟧' : '🟥');
  const text = `MonumentGuessr ${saved.date}\n${saved.total}/500\n${bars.join('')}\nmonumentguessr.com`;

  // 1. Native share sheet — ideal on mobile (the primary platform)
  if (navigator.share) {
    try { await navigator.share({ title: 'MonumentGuessr', text }); return; }
    catch (e) { if (e && e.name === 'AbortError') return; /* user dismissed */ }
  }

  // 2. Async Clipboard API — secure contexts (https)
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try { await navigator.clipboard.writeText(text); flashShareBtn('Copied!'); return; }
    catch { /* fall through */ }
  }

  // 3. Legacy execCommand copy — http / older browsers
  flashShareBtn(legacyCopy(text) ? 'Copied!' : 'Press & hold to copy');
}

function updateStats(total) {
  const stats = JSON.parse(localStorage.getItem('monumentguessr-stats') || '{}');
  stats.gamesPlayed = (stats.gamesPlayed || 0) + 1;
  stats.totalScore  = (stats.totalScore  || 0) + total;
  stats.bestScore   = Math.max(stats.bestScore || 0, total);
  localStorage.setItem('monumentguessr-stats', JSON.stringify(stats));
}

// ── Init ───────────────────────────────────────────────────────────────────

function init() {
  setupMap();
  setupTestToggle();

  const seed = hashSeed(getTodayStr());
  state.sites = seededPick(SITES, seed, 5);

  // Direct entry to testing mode via URL
  if (location.hash === '#test') { enterTestMode(); return; }

  const saved = JSON.parse(localStorage.getItem('monumentguessr-daily') || 'null');
  if (saved && saved.date === getTodayStr()) {
    state.scores    = saved.scores;
    state.distances = saved.distances;
    renderSummary(saved);
    document.getElementById('game-screen').style.display = 'none';
    document.getElementById('summary-screen').style.display = 'flex';
    document.getElementById('already-played-msg').style.display = 'block';
    return;
  }

  // Show splash/rules; game begins when the player taps Play
  document.getElementById('splash-screen').style.display = 'flex';
}

function startGame() {
  document.getElementById('splash-screen').style.display = 'none';
  state.map.invalidateSize();
  startRound(0);
}

// ── Testing mode ────────────────────────────────────────────────────────────
// Unlimited random rounds; bypasses daily seed + already-played lock.
// Trigger: tap the round badge 5× quickly, or load with #test.

function pickRandomSite() {
  return SITES[Math.floor(Math.random() * SITES.length)];
}

function enterTestMode() {
  state.testing = true;
  state.scores = [];
  state.distances = [];
  document.getElementById('splash-screen').style.display = 'none';
  document.getElementById('summary-screen').style.display = 'none';
  document.getElementById('game-screen').style.display = '';
  document.body.classList.add('testing');
  state.map.invalidateSize();
  startRound(0);
}

let _badgeTaps = 0, _badgeTimer = null;
function registerTestTap(el) {
  if (!el) return;
  el.addEventListener('click', () => {
    _badgeTaps++;
    clearTimeout(_badgeTimer);
    _badgeTimer = setTimeout(() => { _badgeTaps = 0; }, 1500);
    if (_badgeTaps >= 5) {
      _badgeTaps = 0;
      if (!state.testing) enterTestMode();
      else location.href = location.pathname; // exit test mode → clean reload
    }
  });
}
function setupTestToggle() {
  registerTestTap(document.getElementById('round-badge'));      // during a game
  registerTestTap(document.querySelector('#summary-card h1'));  // from results screen
}

// ── Photo lightbox (pinch / drag / double-tap / wheel zoom) ──────────────────

const lb = {
  scale: 1, x: 0, y: 0,
  startX: 0, startY: 0,
  pointers: new Map(),
  startDist: 0, startScale: 1, startMidX: 0, startMidY: 0,
  moved: false, lastTap: 0,
};

function lbImg()   { return document.getElementById('lightbox-img'); }
function lbApply() { lbImg().style.transform = `translate(${lb.x}px, ${lb.y}px) scale(${lb.scale})`; }
function lbReset() { lb.scale = 1; lb.x = 0; lb.y = 0; lbApply(); }

function lbDist() {
  const p = [...lb.pointers.values()];
  return Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
}
function lbMid() {
  const p = [...lb.pointers.values()];
  return { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 };
}
function lbClamp(s) { return Math.min(6, Math.max(1, s)); }

function openPhoto() {
  const src = document.getElementById('site-photo').src;
  if (!src) return;
  lbImg().src = src;
  document.getElementById('photo-lightbox').style.display = 'flex';
  lbReset();
}

function closePhoto(e) {
  if (e) e.stopPropagation();
  document.getElementById('photo-lightbox').style.display = 'none';
}

function setupLightbox() {
  const stage = document.getElementById('lightbox-stage');
  const img = lbImg();
  if (!stage) return;

  stage.addEventListener('pointerdown', e => {
    stage.setPointerCapture(e.pointerId);
    lb.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    lb.moved = false;
    img.style.transition = 'none';
    if (lb.pointers.size === 1) {
      lb.startX = e.clientX - lb.x;
      lb.startY = e.clientY - lb.y;
    } else if (lb.pointers.size === 2) {
      lb.startDist = lbDist();
      lb.startScale = lb.scale;
      const m = lbMid();
      lb.startMidX = m.x - lb.x;
      lb.startMidY = m.y - lb.y;
    }
  });

  stage.addEventListener('pointermove', e => {
    if (!lb.pointers.has(e.pointerId)) return;
    lb.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (lb.pointers.size === 2) {
      lb.scale = lbClamp(lb.startScale * lbDist() / lb.startDist);
      const m = lbMid();
      lb.x = m.x - lb.startMidX;
      lb.y = m.y - lb.startMidY;
      lb.moved = true;
      lbApply();
    } else if (lb.pointers.size === 1 && lb.scale > 1) {
      lb.x = e.clientX - lb.startX;
      lb.y = e.clientY - lb.startY;
      lb.moved = true;
      lbApply();
    }
  });

  const onUp = e => {
    const wasTap = !lb.moved && lb.pointers.size === 1;
    const target = e.target;
    lb.pointers.delete(e.pointerId);

    if (lb.pointers.size === 1) {
      const p = [...lb.pointers.values()][0];
      lb.startX = p.x - lb.x;
      lb.startY = p.y - lb.y;
    }
    if (lb.pointers.size === 0 && lb.scale <= 1) { lb.x = 0; lb.y = 0; lbApply(); }

    if (wasTap) {
      const now = Date.now();
      if (target === img && now - lb.lastTap < 300) {     // double-tap → toggle zoom
        img.style.transition = 'transform 0.18s ease';
        if (lb.scale > 1) lbReset();
        else { lb.scale = 2.5; lbApply(); }
        lb.lastTap = 0;
      } else if (target !== img && lb.scale <= 1) {        // tap backdrop → close
        closePhoto();
      } else {
        lb.lastTap = now;
      }
    }
  };
  stage.addEventListener('pointerup', onUp);
  stage.addEventListener('pointercancel', e => { lb.pointers.delete(e.pointerId); });

  stage.addEventListener('wheel', e => {
    e.preventDefault();
    img.style.transition = 'none';
    lb.scale = lbClamp(lb.scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
    if (lb.scale === 1) { lb.x = 0; lb.y = 0; }
    lbApply();
  }, { passive: false });
}

function init2() { init(); setupLightbox(); }
document.addEventListener('DOMContentLoaded', init2);
