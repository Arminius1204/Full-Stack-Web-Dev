/* Ledgerleaf Field Companion – Geolocation, wrapped in Promises.

   Options chosen for a sales rep standing at a shop counter:
   enableHighAccuracy: true (setting, default on) – shops in a market sit 10–30 m apart, so a
                       coarse Wi-Fi/cell fix (100 m+) would pin the bill to the wrong shop.
   timeout: 10000 ms   – a rep should not wait more than ~10 s at the counter; after that the
                       entry is saved as "location pending" instead of blocking the sale.
   maximumAge: 60000 ms – a fix from the last minute is still the same shop, and re-using it
                       saves battery and answers instantly indoors. */

export const GEO_OPTIONS = { timeout: 10000, maximumAge: 60000 };

export const GEO_ERRORS = {
  1: { code: 'PERMISSION_DENIED', title: 'Location permission denied',
    help: 'You blocked location for this app. Enter the coordinates manually or save the entry as "location pending". To allow it again, use the padlock icon in the address bar.' },
  2: { code: 'POSITION_UNAVAILABLE', title: 'Position unavailable',
    help: 'The phone could not get a fix (GPS off, indoors or no signal). Step outside, try again, or save as "location pending".' },
  3: { code: 'TIMEOUT', title: 'Location timed out',
    help: 'No fix within 10 seconds. Try again near the shop entrance or save as "location pending".' }
};

function toError(err) {
  if (err && GEO_ERRORS[err.code]) return Object.assign({ raw: err.message }, GEO_ERRORS[err.code]);
  return { code: 'ERROR', title: 'Location error', help: (err && err.message) || 'Unknown error' };
}

function toFix(pos, source) {
  return { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: Math.round(pos.coords.accuracy), at: pos.timestamp || Date.now(), source };
}

/** One-shot position. Resolves { lat, lon, accuracy, at, source } or rejects with { code, title, help }. */
export function getPosition(highAccuracy = true) {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject({ code: 'UNSUPPORTED', title: 'Geolocation not supported', help: 'This browser has no Geolocation API. Enter the coordinates manually.' });
      return;
    }
    if (window.isSecureContext === false) {
      reject({ code: 'INSECURE', title: 'Needs https or localhost', help: 'Open the app from http://localhost (node server.js).' });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve(toFix(pos, 'gps')),
      (err) => reject(toError(err)),
      { enableHighAccuracy: highAccuracy, ...GEO_OPTIONS }
    );
  });
}

/** Continuous tracking. Returns the watch id; call stopTracking(id) to end it. */
export function startTracking(onFix, onError, highAccuracy = true) {
  if (!('geolocation' in navigator)) { onError({ code: 'UNSUPPORTED', title: 'Geolocation not supported', help: '' }); return null; }
  return navigator.geolocation.watchPosition(
    (pos) => onFix(toFix(pos, 'watch')),
    (err) => onError(toError(err)),
    { enableHighAccuracy: highAccuracy, timeout: 15000, maximumAge: 0 }
  );
}
export function stopTracking(id) { if (id != null) navigator.geolocation.clearWatch(id); }

/** Great-circle distance in metres (Haversine). */
export function haversine(lat1, lon1, lat2, lon2) {
  const Rm = 6371000, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * Rm * Math.asin(Math.sqrt(a));
}

/** Current permission state via the Permissions API, where available. */
export async function permissionState() {
  try {
    if (!navigator.permissions) return 'unknown';
    return (await navigator.permissions.query({ name: 'geolocation' })).state;
  } catch (_) { return 'unknown'; }
}

export function validCoords(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180 && !(lat === 0 && lon === 0);
}
