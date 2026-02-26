import * as satellite from "satellite.js";

const EARTH_RADIUS_KM = 6371;

//convert lat, lon, alt to 3D coordinates
export function getSatelliteCartesian(lat, lon, alt) {
  const phi = (90 - lat) * (Math.PI / 180);
  const theta = (lon + 180) * (Math.PI / 180);
  const radius = EARTH_RADIUS_KM + alt;

  const x = radius * Math.sin(phi) * Math.cos(theta);
  const y = radius * Math.cos(phi);
  const z = radius * Math.sin(phi) * Math.sin(theta);

  return { x, y, z };
}

/**
 * Calculate Apogee and Perigee altitudes (km)
 * meanMotion: revolutions per day
 * eccentricity: orbital eccentricity
 */
export function calculateApogeePerigee(meanMotion, eccentricity) {
  const MU = 398600.4418; // Earth's gravitational constant (km^3/s^2)
  const secondsInDay = 86400;

  // Convert mean motion from rev/day to rad/s
  const n = (meanMotion * 2 * Math.PI) / secondsInDay;

  // Semi-major axis a = (MU / n^2)^(1/3)
  const a = Math.pow(MU / (n * n), 1 / 3);

  const apogeeRadius = a * (1 + eccentricity);
  const perigeeRadius = a * (1 - eccentricity);

  const apogeeAlt = apogeeRadius - EARTH_RADIUS_KM;
  const perigeeAlt = perigeeRadius - EARTH_RADIUS_KM;

  return { apogeeAlt, perigeeAlt };
}

// Full day propagation: 24h of points
export function propagateFullDay(tle1, tle2, stepMinutes = 1) {
  const satrec = satellite.twoline2satrec(tle1, tle2);
  const { apogeeAlt, perigeeAlt } = calculateApogeePerigee(satrec.no * (1440 / (2 * Math.PI)), satrec.ecco);
  const start = new Date();
  const path = [];

  // 24 hours = 1440 minutes
  for (let i = 0; i <= 1440; i += stepMinutes) {
    const time = new Date(start.getTime() + i * 60 * 1000);
    const pv = satellite.propagate(satrec, time);

    if (!pv.position) continue;

    const gmst = satellite.gstime(time);
    const gd = satellite.eciToGeodetic(pv.position, gmst);

    const latitude = satellite.radiansToDegrees(gd.latitude);
    const longitude = satellite.radiansToDegrees(gd.longitude);
    const altitude = gd.height;
    const cartesian = getSatelliteCartesian(latitude, longitude, altitude);

    path.push({
      time: time.toISOString(),
      latitude,
      longitude,
      altitude,
      positionEci: pv.position,
      velocityEci: pv.velocity,
      cartesian,
    });
  }

  return { path, apogeeAlt, perigeeAlt };
}
