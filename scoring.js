const Scoring = {
  haversineKm(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const toRad = x => x * Math.PI / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  },

  // 100 pts at 0km, half points at ~1000km, near 0 past 5000km
  calcScore(distKm) {
    const k = Math.LN2 / 1000;
    return Math.max(0, Math.round(100 * Math.exp(-k * distKm)));
  },

  // Max points achievable given how many hints were used: 0→100, 1→50, 2→25, 3→10
  HINT_CAPS: [100, 50, 25, 10],

  capForHints(hintLevel) {
    return this.HINT_CAPS[Math.min(hintLevel, 3)];
  },

  formatDist(km) {
    if (km < 1) return `${Math.round(km * 1000)} m`;
    if (km < 10) return `${km.toFixed(1)} km`;
    return `${Math.round(km).toLocaleString()} km`;
  }
};
