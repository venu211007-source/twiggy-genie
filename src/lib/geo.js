// Distance and delivery-time maths.
import { config } from '../config.js';

// City centres. A user without exact coordinates is placed at their city's centre.
export const CITY_CENTRES = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  pune: { lat: 18.5204, lng: 73.8567 },
};

const ALIASES = { bangalore: 'bengaluru', bombay: 'mumbai', 'new delhi': 'delhi', madras: 'chennai' };

export function normaliseCity(city = '') {
  const key = String(city).trim().toLowerCase();
  const canonical = ALIASES[key] || key;
  if (!CITY_CENTRES[canonical]) return null;
  return canonical.charAt(0).toUpperCase() + canonical.slice(1);
}

export function cityCentre(city) {
  const name = normaliseCity(city);
  return name ? CITY_CENTRES[name.toLowerCase()] : null;
}

// Great-circle distance in kilometres (haversine formula).
export function distanceKm(a, b) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Brief: delivery ETA = prep time + distance-based travel time.
// Travel = pickup buffer + distance at the rider's average city speed.
export function travelMinutes(km) {
  const { riderSpeedKmh, pickupBufferMin } = config.rules;
  return Math.round(pickupBufferMin + (km / riderSpeedKmh) * 60);
}

export function deliveryEta({ prepMinutes, from, to }) {
  const km = distanceKm(from, to);
  return { distance_km: Math.round(km * 10) / 10, travel_minutes: travelMinutes(km), eta_minutes: prepMinutes + travelMinutes(km) };
}
