import { describe, it, expect } from 'vitest';
import { generateMilitaryFlightPlan } from '../utils/routeGenerator';
import { getNeutralWeather } from '../utils/weatherService';
import { findTrainingGround } from '../data/trainingGrounds';
import { trackingRoute } from '../utils/exportCommon';
import { completeProgress, computeProgress, type LiveProgress } from '../utils/liveFlight';
import { buildMobilePlan, buildMobileState, nextWaypoints } from '../utils/mobileData';
import { calculateBearingDeg, calculateDistanceNm, destinationPoint } from '../utils/geo';
import type { Airport, GeneratedFlightPlan } from '../types/flightDesk';
import type { SimSample } from '../types/electronSim';

const eplk: Airport = {
  ident: 'EPLK', icao: 'EPLK', name: '32nd Tactical Air Base', elevationFt: 633,
  magDecl: '5.2° East', longestRunwayFt: 9843, latitude: 51.5519, longitude: 19.1794, military: true,
};
const units = { altitude: 'ft', speed: 'kt', distance: 'nm', pressure: 'inhg' } as const;
const lowLevel = (): GeneratedFlightPlan =>
  generateMilitaryFlightPlan(eplk, 'low_level_mtr', 'medium', undefined, getNeutralWeather(eplk), undefined, 'fighter_jet');

const sampleAt = (lat: number, lon: number, over: Partial<SimSample> = {}): SimSample => ({
  lat, lon, altMslFt: 3000, aglFt: 1700, headingTrueDeg: 90, groundSpeedKts: 450, iasKts: 440, vsFpm: 0, onGround: false, t: 0, ...over,
});

/** Mid-leg position on a leg of the tracked route that has at least three fixes after it. */
function midLeg(plan: GeneratedFlightPlan) {
  const t = trackingRoute(plan);
  const k = t.waypoints.findIndex((w, i) => i > 4 && i < t.waypoints.length - 4 && w.type === 'CHECKPOINT' && w.legDistNm > 10);
  const a = t.waypoints[k - 1];
  const b = t.waypoints[k];
  const half = calculateDistanceNm(a.lat, a.lon, b.lat, b.lon) / 2;
  const brg = calculateBearingDeg(a.lat, a.lon, b.lat, b.lon);
  const pos = destinationPoint(a.lat, a.lon, half, brg);
  return { t, k, pos, brg };
}

describe('buildMobilePlan', () => {
  it('has the route up to the arrival fix, the landing circuit apart, and every waypoint with a kind', () => {
    const plan = lowLevel();
    const m = buildMobilePlan(plan, units);
    const t = trackingRoute(plan);
    expect(m.v).toBe(1);
    expect(m.title).toBe(plan.callsign);
    expect(m.subtitle).toContain('EPLK');
    expect(m.airfield).toEqual({ ident: 'EPLK', lat: eplk.latitude, lon: eplk.longitude });
    expect(m.route.length).toBe(t.waypoints.length);
    expect(m.waypoints.length).toBe(t.waypoints.length);
    expect(m.waypoints[m.waypoints.length - 1]).toMatchObject({ name: 'ARRIVAL FIX', kind: 'arrival' });
    expect(m.waypoints[0].kind).toBe('dep');
    expect(m.waypoints.some((w) => w.kind === 'ip')).toBe(true);
    expect(m.waypoints.some((w) => w.kind === 'turn')).toBe(true);
    // The circuit starts where the route ends and has the rest of the plan
    expect(m.circuit[0]).toEqual(m.route[m.route.length - 1]);
    expect(m.circuit.length).toBe(1 + plan.waypoints.length - (t.waypoints.length - 1));
    expect(m.units).toEqual(units);
    // JSON-safe and small
    expect(JSON.stringify(JSON.parse(JSON.stringify(m)))).toBe(JSON.stringify(m));
    expect(JSON.stringify(m).length).toBeLessThan(20000);
  });

  it('works for range and drop-zone plans', () => {
    const g = findTrainingGround('nowa-deba')!;
    for (const [profile, cls] of [['range_strafe', 'fighter_jet'], ['cargo_drop', 'cargo']] as const) {
      const p = generateMilitaryFlightPlan(eplk, profile, 'short', undefined, getNeutralWeather(eplk), undefined, cls, g);
      const m = buildMobilePlan(p, units);
      expect(m.route.length).toBeGreaterThan(5);
      expect(m.waypoints.length).toBe(m.route.length);
    }
  });
});

describe('nextWaypoints', () => {
  it('gives the next three fixes with distance, time, course, the heading after each and the altitude', () => {
    const plan = lowLevel();
    const { t, k, pos } = midLeg(plan);
    const s = sampleAt(pos.lat, pos.lon);
    const progress = computeProgress(t, s, k) as LiveProgress;
    const next = nextWaypoints(t, s, progress);
    expect(next.length).toBe(3);
    expect(next[0].name).toBe(t.waypoints[k].name);
    expect(next[1].name).toBe(t.waypoints[k + 1].name);
    expect(next[2].name).toBe(t.waypoints[k + 2].name);
    // Distances add up along the route
    expect(next[0].distNm).toBeCloseTo(progress.distToNextNm, 6);
    expect(next[1].distNm).toBeCloseTo(next[0].distNm + t.waypoints[k + 1].legDistNm, 6);
    expect(next[2].distNm).toBeCloseTo(next[1].distNm + t.waypoints[k + 2].legDistNm, 6);
    // Time from the ground speed: 450 kt
    expect(next[0].eteSec).toBe(Math.round((next[0].distNm / 450) * 3600));
    // Courses are whole degrees from 0 to 359; the first is the direct bearing, the others the course of the planned leg
    for (const n of next) expect(Number.isInteger(n.courseMag) && n.courseMag >= 0 && n.courseMag < 360).toBe(true);
    expect(next[1].courseMag).toBe(Math.round(t.waypoints[k + 1].bearingMagDeg) % 360);
    expect(next[0].headingAfterMag).toBe(Math.round(t.waypoints[k + 1].bearingMagDeg) % 360);
    expect(next[0].altFt).toBe(t.waypoints[k].altFt);
  });

  it('has no time when the aircraft stands still, fewer fixes at the end of the route, and nothing once the route is complete', () => {
    const plan = lowLevel();
    const { t, k, pos } = midLeg(plan);
    const slow = sampleAt(pos.lat, pos.lon, { groundSpeedKts: 5 });
    expect(nextWaypoints(t, slow, computeProgress(t, slow, k) as LiveProgress)[0].eteSec).toBe(null);

    const last = t.waypoints.length - 1;
    const near = destinationPoint(t.waypoints[last].lat, t.waypoints[last].lon, 4, (t.waypoints[last].bearingTrueDeg + 180) % 360);
    const s = sampleAt(near.lat, near.lon);
    const progress = computeProgress(t, s, last) as LiveProgress;
    const next = nextWaypoints(t, s, progress);
    expect(next.length).toBe(1);
    expect(next[0].name).toBe('ARRIVAL FIX');
    expect(next[0].headingAfterMag).toBe(null);

    const done = completeProgress(t, { ...progress, routeComplete: true });
    expect(nextWaypoints(t, s, done)).toEqual([]);
  });
});

describe('buildMobileState', () => {
  it('without a reading of the aircraft it only has the link, and without a plan only the aircraft', () => {
    const idle = buildMobileState({ plan: null, sample: null, progress: null, link: 'waiting', alert: null, voice: true, now: 5 });
    expect(idle).toMatchObject({ v: 1, t: 5, link: 'waiting', flying: false, next: [], voice: true });
    const plan = lowLevel();
    const bare = buildMobileState({ plan: null, sample: sampleAt(51, 19), progress: null, link: 'connected', alert: null, voice: false, now: 6 });
    expect(bare).toMatchObject({ flying: true, lat: 51, lon: 19, gsKts: 450, next: [], routeComplete: false });
    const noProgress = buildMobileState({ plan, sample: sampleAt(51, 19), progress: null, link: 'connected', alert: null, voice: false, now: 6 });
    expect(noProgress.next).toEqual([]);
  });

  it('has the aircraft, the heading in magnetic degrees, the check against the plan and the next fixes', () => {
    const plan = lowLevel();
    const { t, k, pos } = midLeg(plan);
    const s = sampleAt(pos.lat, pos.lon, { headingTrueDeg: 100, aglFt: 1100, vsFpm: -200 });
    const progress = computeProgress(t, s, k) as LiveProgress;
    const m = buildMobileState({ plan, sample: s, progress, link: 'connected', alert: 'Low altitude, 1100 feet', voice: true, now: 99 });
    expect(m).toMatchObject({
      v: 1, t: 99, link: 'connected', flying: true, lat: pos.lat, lon: pos.lon, headingTrue: 100, gsKts: 450,
      aglFt: 1100, vsFpm: -200, aglState: 'low', alert: 'Low altitude, 1100 feet', voice: true, routeComplete: false,
    });
    // 100 true with 5.2 east declination is 95 magnetic
    expect(m.headingMag).toBe(95);
    expect(m.next.length).toBe(3);
    expect(m.plannedMslFt).not.toBe(null);
    expect(typeof m.xtkNm).toBe('number');
    expect(JSON.stringify(m).length).toBeLessThan(2000);
  });
});
