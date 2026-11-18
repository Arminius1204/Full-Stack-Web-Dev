/* Ledgerleaf – Geolocation layer.
   Turns the device's coordinates into a GST state code (offline, no map API),
   so the app can decide between CGST+SGST (intra-state) and IGST (inter-state).
   The lookup uses the nearest of 171 anchor towns; it is approximate near state
   borders, which is why the user can always override the state by hand. */
(function (global) {
  'use strict';

  // [stateCode, lat, lon] – capitals and major towns spread across each state/UT.
  const ANCHORS = [
    ['01', 34.08, 74.80], ['01', 32.73, 74.86], ['01', 33.73, 75.15], ['01', 33.28, 75.35],
    ['38', 34.15, 77.58], ['38', 34.56, 76.13], ['38', 33.0, 78.6],
    ['02', 31.10, 77.17], ['02', 32.22, 76.32], ['02', 32.24, 77.19], ['02', 31.70, 76.93],
    ['03', 30.90, 75.85], ['03', 31.63, 74.87], ['03', 31.33, 75.58], ['03', 30.34, 76.39], ['03', 30.21, 74.95],
    ['04', 30.73, 76.78],
    ['05', 30.32, 78.03], ['05', 29.95, 78.16], ['05', 29.22, 79.51], ['05', 29.58, 80.22], ['05', 30.73, 79.07],
    ['06', 28.46, 77.03], ['06', 29.15, 75.72], ['06', 30.38, 76.78], ['06', 28.41, 77.32], ['06', 29.39, 76.97], ['06', 28.89, 76.61],
    ['07', 28.61, 77.21], ['07', 28.70, 77.10],
    ['08', 26.91, 75.79], ['08', 26.24, 73.02], ['08', 24.58, 73.71], ['08', 28.02, 73.31], ['08', 25.18, 75.83], ['08', 26.92, 70.90],
    ['09', 26.85, 80.95], ['09', 28.54, 77.39], ['09', 26.45, 80.33], ['09', 25.32, 82.97], ['09', 27.18, 78.01],
    ['09', 28.98, 77.71], ['09', 26.76, 83.37], ['09', 25.44, 81.85], ['09', 28.37, 79.43], ['09', 25.45, 78.57],
    ['10', 25.59, 85.14], ['10', 24.79, 85.00], ['10', 26.12, 85.39], ['10', 25.24, 86.98], ['10', 25.78, 87.47], ['10', 26.80, 84.50],
    ['11', 27.33, 88.61],
    ['12', 27.08, 93.60], ['12', 27.59, 91.86], ['12', 28.07, 95.33], ['12', 27.90, 96.20],
    ['13', 25.67, 94.11], ['13', 25.91, 93.73], ['13', 26.30, 94.50],
    ['14', 24.82, 93.94], ['14', 24.40, 93.70],
    ['15', 23.73, 92.72], ['15', 22.90, 92.75],
    ['16', 23.83, 91.29], ['16', 23.40, 91.60],
    ['17', 25.58, 91.89], ['17', 25.51, 90.22],
    ['18', 26.14, 91.74], ['18', 27.47, 94.91], ['18', 24.83, 92.78], ['18', 26.63, 92.80], ['18', 26.47, 90.27], ['18', 26.75, 94.20],
    ['19', 22.57, 88.36], ['19', 26.73, 88.40], ['19', 23.52, 87.31], ['19', 25.00, 88.14], ['19', 22.33, 87.32], ['19', 26.32, 89.45], ['19', 24.10, 88.25],
    ['20', 23.34, 85.31], ['20', 22.80, 86.20], ['20', 23.80, 86.43], ['20', 24.48, 86.70], ['20', 24.00, 84.07],
    ['21', 20.30, 85.82], ['21', 20.46, 85.88], ['21', 21.47, 83.97], ['21', 19.31, 84.79], ['21', 18.81, 82.71], ['21', 21.93, 86.73], ['21', 22.25, 84.85],
    ['22', 21.25, 81.63], ['22', 22.08, 82.14], ['22', 19.08, 82.02], ['22', 23.12, 83.20], ['22', 21.19, 81.28],
    ['23', 23.26, 77.41], ['23', 22.72, 75.86], ['23', 23.18, 79.99], ['23', 26.22, 78.18], ['23', 24.53, 81.30], ['23', 23.83, 78.74], ['23', 22.06, 78.94], ['23', 24.60, 80.80],
    ['24', 23.02, 72.57], ['24', 21.17, 72.83], ['24', 22.30, 70.80], ['24', 22.30, 73.18], ['24', 23.25, 69.67], ['24', 21.52, 70.46], ['24', 24.17, 72.43],
    ['26', 20.27, 73.01], ['26', 20.41, 72.83],
    ['27', 19.08, 72.88], ['27', 18.52, 73.86], ['27', 21.15, 79.09], ['27', 19.88, 75.34], ['27', 20.00, 73.79],
    ['27', 16.70, 74.24], ['27', 20.93, 77.75], ['27', 17.68, 75.91], ['27', 19.15, 77.31], ['27', 21.00, 75.56],
    ['29', 12.97, 77.59], ['29', 12.30, 76.64], ['29', 15.36, 75.12], ['29', 12.91, 74.85], ['29', 17.33, 76.83],
    ['29', 15.85, 74.50], ['29', 14.47, 75.92], ['29', 13.34, 77.10], ['29', 15.14, 76.92], ['29', 16.83, 75.71],
    ['30', 15.50, 73.83], ['30', 15.27, 74.12],
    ['31', 10.57, 72.64],
    ['32', 9.93, 76.27], ['32', 8.52, 76.94], ['32', 11.25, 75.78], ['32', 10.52, 76.21], ['32', 11.87, 75.37], ['32', 9.59, 76.52],
    ['33', 13.08, 80.27], ['33', 11.00, 76.96], ['33', 9.93, 78.12], ['33', 10.80, 78.69], ['33', 11.66, 78.15],
    ['33', 8.71, 77.76], ['33', 12.52, 78.21], ['33', 12.92, 79.13], ['33', 10.37, 77.98],
    ['34', 11.94, 79.81],
    ['35', 11.62, 92.73], ['35', 9.15, 92.80],
    ['36', 17.39, 78.49], ['36', 17.97, 79.60], ['36', 18.67, 78.10], ['36', 19.67, 78.53], ['36', 17.25, 80.15], ['36', 16.75, 78.00],
    ['37', 16.51, 80.65], ['37', 17.69, 83.22], ['37', 13.63, 79.42], ['37', 15.83, 78.04], ['37', 14.68, 77.60],
    ['37', 14.44, 79.99], ['37', 16.30, 80.44], ['37', 18.30, 83.90], ['37', 15.50, 80.05]
  ];

  const INDIA_BOUNDS = { minLat: 6, maxLat: 37.5, minLon: 68, maxLon: 98 };

  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371, rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  function stateFromCoords(lat, lon) {
    const b = INDIA_BOUNDS;
    if (lat < b.minLat || lat > b.maxLat || lon < b.minLon || lon > b.maxLon) {
      return { inIndia: false };
    }
    let best = null;
    for (const [code, aLat, aLon] of ANCHORS) {
      const d = haversineKm(lat, lon, aLat, aLon);
      if (!best || d < best.km) best = { code, km: d };
    }
    if (best.km > 450) return { inIndia: false };
    return { inIndia: true, stateCode: best.code, stateName: global.LL.STATES[best.code], nearestKm: Math.round(best.km) };
  }

  const ERRORS = {
    1: { code: 'denied', title: 'Location permission denied',
      help: 'Ledgerleaf will not ask again by itself. Pick your state from the list, or re-allow location from the padlock icon in the address bar.' },
    2: { code: 'unavailable', title: 'Location unavailable',
      help: 'Your device could not work out a position (GPS/Wi-Fi off or no signal). Choose the state manually.' },
    3: { code: 'timeout', title: 'Location request timed out',
      help: 'It took longer than 12 seconds. Try again near a window or choose the state manually.' }
  };

  /** Resolves { lat, lon, accuracy, at, ...stateFromCoords } or rejects with { code, title, help }. */
  function locate() {
    return new Promise((resolve, reject) => {
      if (!('geolocation' in navigator)) {
        reject({ code: 'unsupported', title: 'Geolocation not supported',
          help: 'This browser has no Geolocation API. Choose the state manually.' });
        return;
      }
      if (global.isSecureContext === false) {
        reject({ code: 'insecure', title: 'Needs a secure page',
          help: 'Browsers only share location on https:// or localhost. Open the app via a local server.' });
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const { latitude: lat, longitude: lon, accuracy } = pos.coords;
          resolve(Object.assign({ lat, lon, accuracy: Math.round(accuracy), at: Date.now() }, stateFromCoords(lat, lon)));
        },
        (err) => reject(ERRORS[err.code] || { code: 'error', title: 'Location error', help: err.message }),
        { enableHighAccuracy: false, timeout: 12000, maximumAge: 5 * 60 * 1000 }
      );
    });
  }

  /** Current permission state via the Permissions API, where supported. */
  async function permissionState(onChange) {
    try {
      if (!navigator.permissions || !navigator.permissions.query) return 'unknown';
      const status = await navigator.permissions.query({ name: 'geolocation' });
      if (onChange) status.onchange = () => onChange(status.state);
      return status.state; // granted | denied | prompt
    } catch (_) { return 'unknown'; }
  }

  global.LL = global.LL || {};
  Object.assign(global.LL, { locate, stateFromCoords, permissionState, haversineKm });
})(window);
