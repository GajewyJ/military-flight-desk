import { describe, it, expect } from 'vitest';
import { generateMilitaryFlightPlan } from '../utils/routeGenerator';
import { getNeutralWeather } from '../utils/weatherService';
import { findTrainingGround } from '../data/trainingGrounds';
import { trackingRoute, ARRIVAL_FIX_NM } from '../utils/exportCommon';
import { completeProgress, computeProgress, trackLeg, type LiveProgress } from '../utils/liveFlight';
import { initialAlertState, nextAlerts, type AlertState } from '../utils/alerts';
import { routeDistanceNm } from '../utils/altitudeProfile';
import { calculateBearingDeg, calculateDistanceNm, destinationPoint } from '../utils/geo';
import type { Airport, GeneratedFlightPlan } from '../types/flightDesk';
import type { SimSample } from '../types/electronSim';

const eplk: Airport = {
  ident: 'EPLK', icao: 'EPLK', name: '32nd Tactical Air Base', elevationFt: 633,
  magDecl: '5.2° East', longestRunwayFt: 9843, latitude: 51.5519, longitude: 19.1794, military: true,
};
const weather = () => getNeutralWeather(eplk);
const plans = (): GeneratedFlightPlan[] => [
  generateMilitaryFlightPlan(eplk, 'low_level_mtr', 'medium', undefined, weather(), undefined, 'fighter_jet'),
  generateMilitaryFlightPlan(eplk, 'low_level_mtr', 'short', undefined, weather(), undefined, 'cargo'),
  generateMilitaryFlightPlan(eplk, 'range_strafe', 'short', undefined, weather(), undefined, 'fighter_jet', findTrainingGround('nowa-deba')!),
  generateMilitaryFlightPlan(eplk, 'cargo_drop', 'short', undefined, weather(), undefined, 'cargo', findTrainingGround('nowa-deba')!),
];
const say = { dist: (nm: number) => `${Math.round(nm)} miles`, alt: (ft: number) => `${Math.round(ft)} feet` };

describe('trackingRoute', () => {
  it('is the plan up to the arrival fix, 6 NM from the airfield, and nothing of the landing circuit', () => {
    for (const p of plans()) {
      const t = trackingRoute(p);
      expect(t).not.toBe(p);
      const last = t.waypoints[t.waypoints.length - 1];
      expect(last.name).toBe('ARRIVAL FIX');
      expect(Math.abs(calculateDistanceNm(eplk.latitude, eplk.longitude, last.lat, last.lon) - ARRIVAL_FIX_NM)).toBeLessThan(0.15);
      // The same waypoints as the plan up to the fix, the rest of the plan untouched
      t.waypoints.slice(0, -1).forEach((w, i) => expect(w).toBe(p.waypoints[i]));
      expect(p.waypoints[p.waypoints.length - 1].name).toBe('EPLK');
      expect(t.waypoints.length).toBeLessThan(p.waypoints.length);
      // The same plan object gives the same route
      expect(trackingRoute(p)).toBe(t);
      // Times and distances of the fix fit between its neighbours
      const a = t.waypoints[t.waypoints.length - 2];
      expect(last.cumulativeTimeSeconds).toBeGreaterThanOrEqual(a.cumulativeTimeSeconds);
      expect(last.cumulativeDistNm).toBeGreaterThanOrEqual(a.cumulativeDistNm);
    }
  });

  it('follows a plan with no way home to cut as it is', () => {
    const p = plans()[0];
    const bare = { ...p, waypoints: [p.waypoints[0], p.waypoints[1], p.waypoints[p.waypoints.length - 1]] };
    expect(trackingRoute(bare)).toBe(bare);
  });
});

/** The whole flight along the full plan: take-off, corridor, way home, the landing circuit and the landing. */
function flyWholePlan(plan: GeneratedFlightPlan) {
  const tracked = trackingRoute(plan);
  const w = plan.waypoints;
  const legs: number[] = [];
  const complete: boolean[] = [];
  const spoken: string[] = [];
  const dist: number[] = [];
  let prev: number | undefined;
  let alertState: AlertState = initialAlertState();
  let now = 0;
  // As the app does it: once the arrival fix is reached the route stays complete
  let done = false;
  const feed = (lat: number, lon: number, over: Partial<SimSample> = {}) => {
    const sample: SimSample = { lat, lon, altMslFt: 3000, aglFt: 2000, headingTrueDeg: 0, groundSpeedKts: 300, iasKts: 300, vsFpm: 0, onGround: false, t: now, ...over };
    let progress = computeProgress(tracked, sample, prev) as LiveProgress;
    if (progress.routeComplete) done = true;
    if (done) progress = completeProgress(tracked, progress);
    prev = progress.legIndex;
    legs.push(progress.legIndex);
    complete.push(progress.routeComplete);
    dist.push(routeDistanceNm(tracked, progress));
    now += 1000;
    const r = nextAlerts(alertState, { plan: tracked, sample, progress, nowMs: now, say });
    alertState = r.state;
    for (const a of r.alerts) spoken.push(a.kind);
  };
  // Standing at the end of the runway, then the whole plan including the circuit and the landing
  feed(w[0].lat, w[0].lon, { onGround: true, groundSpeedKts: 0, aglFt: 0 });
  for (let i = 1; i < w.length; i++) {
    const brg = calculateBearingDeg(w[i - 1].lat, w[i - 1].lon, w[i].lat, w[i].lon);
    const len = calculateDistanceNm(w[i - 1].lat, w[i - 1].lon, w[i].lat, w[i].lon);
    for (let d = 0; d < len; d += 0.3) {
      const p = destinationPoint(w[i - 1].lat, w[i - 1].lon, d, brg);
      feed(p.lat, p.lon, { headingTrueDeg: brg });
    }
  }
  return { tracked, legs, complete, spoken, dist };
}

describe('tracking a flight that flies the landing circuit', () => {
  for (const [i, p] of plans().entries()) {
    it(`plan ${i + 1}: never goes back to the departure legs, completes at the arrival fix and stays there`, () => {
      const f = flyWholePlan(p);
      const last = f.tracked.waypoints.length - 1;
      // The leg never goes backwards, and ends on the last leg
      for (let k = 1; k < f.legs.length; k++) expect(f.legs[k]).toBeGreaterThanOrEqual(f.legs[k - 1]);
      expect(f.legs[f.legs.length - 1]).toBe(last);
      // It is complete at the arrival fix, and stays complete through the whole circuit
      const first = f.complete.indexOf(true);
      expect(first).toBeGreaterThan(0);
      expect(f.complete.slice(first).every(Boolean)).toBe(true);
      expect(f.complete.slice(0, first).some(Boolean)).toBe(false);
      // The distance along the route never goes past the end of the tracked route, nor back
      const total = f.tracked.waypoints[last].cumulativeDistNm;
      for (const d of f.dist) expect(d).toBeLessThanOrEqual(total + 1e-6);
      for (let k = 1; k < f.dist.length; k++) expect(f.dist[k]).toBeGreaterThanOrEqual(f.dist[k - 1] - 1e-6);
      // "Route complete" is said once
      expect(f.spoken.filter((k) => k === 'route_end').length).toBe(1);
    });
  }

  it('starts on the first legs when the aircraft stands on the ground at the airfield', () => {
    for (const p of plans()) {
      const f = flyWholePlan(p);
      expect(f.legs[0]).toBeLessThanOrEqual(2);
    }
  });
});

describe('the end of the route', () => {
  it('stays complete through the landing circuit, however far the circuit lies from the last leg', () => {
    // Many plans: fighter and cargo, every length, with a circuit of its own each time
    let checked = 0;
    for (const cls of ['fighter_jet', 'cargo'] as const) {
      for (const duration of ['short', 'medium', 'long'] as const) {
        for (let i = 0; i < 8; i++) {
          const p = generateMilitaryFlightPlan(eplk, 'low_level_mtr', duration, undefined, weather(), undefined, cls);
          const f = flyWholePlan(p);
          const last = f.tracked.waypoints.length - 1;
          checked++;
          for (let k = 1; k < f.legs.length; k++) expect(f.legs[k]).toBeGreaterThanOrEqual(f.legs[k - 1]);
          for (let k = 1; k < f.dist.length; k++) expect(f.dist[k]).toBeGreaterThanOrEqual(f.dist[k - 1] - 1e-6);
          expect(f.legs[f.legs.length - 1]).toBe(last);
          const first = f.complete.indexOf(true);
          expect(first).toBeGreaterThan(0);
          expect(f.complete.slice(first).every(Boolean)).toBe(true);
        }
      }
    }
    expect(checked).toBe(48);
  });

  it('keeps the last leg when the aircraft is near the airfield, where the first legs are', () => {
    const p = plans()[0];
    const t = trackingRoute(p);
    const last = t.waypoints.length - 1;
    const field = { lat: eplk.latitude, lon: eplk.longitude };
    // Around the airfield at 1 to 5 NM, in every direction: always the last leg, never a departure leg
    for (let r = 1; r <= 5; r += 2) {
      for (let brg = 0; brg < 360; brg += 30) {
        const pos = destinationPoint(field.lat, field.lon, r, brg);
        expect(trackLeg(t.waypoints, pos.lat, pos.lon, last, { onGround: false, headingTrueDeg: brg })).toBe(last);
      }
    }
  });

  it('is found anew only when the aircraft is far from the route (a flight restarted somewhere else)', () => {
    const p = plans()[0];
    const t = trackingRoute(p);
    const last = t.waypoints.length - 1;
    const mid = t.waypoints[Math.floor(last / 2)];
    // Right on a mid-route leg, far from the last one: found there
    const found = trackLeg(t.waypoints, mid.lat, mid.lon, last);
    expect(found).toBeLessThan(last);
  });

  it('completeProgress: no next leg, no distance from the track, no radar check, and the end of the route as the distance', () => {
    const p = plans()[0];
    const t = trackingRoute(p);
    const w = t.waypoints;
    const here = w[w.length - 1];
    const sample: SimSample = { lat: here.lat, lon: here.lon, altMslFt: 2500, aglFt: 400, headingTrueDeg: 0, groundSpeedKts: 250, iasKts: 250, vsFpm: 0, onGround: false, t: 0 };
    const raw = computeProgress(t, sample, w.length - 1) as LiveProgress;
    expect(raw.routeComplete).toBe(true);
    const done = completeProgress(t, { ...raw, offTrack: true, crossTrackNm: 7, aglState: 'critical', monitored: true });
    expect(done).toMatchObject({ routeComplete: true, offTrack: false, crossTrackNm: 0, aglState: 'none', monitored: false, tooHigh: false });
    expect(done.legIndex).toBe(w.length - 1);
    expect(done.routeDistNm).toBe(here.cumulativeDistNm);
    expect(routeDistanceNm(t, done)).toBe(here.cumulativeDistNm);
  });
});
