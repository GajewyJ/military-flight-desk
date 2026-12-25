import type { FlightWaypoint, GeneratedFlightPlan } from '../types/flightDesk';
import type { SimSample } from '../types/electronSim';
import { calculateBearingDeg, parseMagDecl, trueToMag } from './geo';
import { trackingRoute } from './exportCommon';
import { plannedAglAt, type AglState, type LiveProgress } from './liveFlight';
import type { Units } from './units';

/**
 * What the phone gets (the mobile page, see mobile.html): the route once when it connects (and when the plan changes), and
 * a small snapshot of the flight about once a second. The phone only shows what the app has worked out; it calculates nothing,
 * so it cannot disagree with the PC. Plain JSON: heights in feet, speeds in knots, distances in NM; the units of the app
 * travel with the plan so the phone shows the same ones.
 */

export type MobileWaypointKind = 'dep' | 'fix' | 'turn' | 'ip' | 'arrival';

export interface MobileWaypoint {
  name: string;
  kind: MobileWaypointKind;
  lat: number;
  lon: number;
  altFt: number;
}

export interface MobilePlan {
  v: 1;
  title: string;
  subtitle: string;
  airfield: { ident: string; lat: number; lon: number };
  /** The route that is flown and tracked: up to the arrival fix. */
  route: Array<[number, number]>;
  /** The rest of the plan, the landing circuit, from the arrival fix on (drawn thin: it is flown by eye). */
  circuit: Array<[number, number]>;
  waypoints: MobileWaypoint[];
  units: Units;
}

export interface MobileNext {
  name: string;
  kind: MobileWaypointKind;
  /** Distance to it along the route (NM) and the time at the present ground speed. */
  distNm: number;
  eteSec: number | null;
  /** Magnetic course to fly to it: straight at the first one, the planned course of the leg for the others. */
  courseMag: number;
  /** Magnetic heading to fly after it (the next leg), null at the last fix. */
  headingAfterMag: number | null;
  altFt: number;
  aglFt: number | null;
}

export interface MobileState {
  v: 1;
  /** When the snapshot was made (ms since 1970). */
  t: number;
  /** The link to the simulator (switched off, waiting for MSFS, connected). */
  link: 'off' | 'waiting' | 'connected';
  /** There is a reading of the aircraft to show. */
  flying: boolean;
  lat: number;
  lon: number;
  headingTrue: number;
  headingMag: number;
  gsKts: number;
  iasKts: number;
  altMslFt: number;
  aglFt: number;
  vsFpm: number;
  onGround: boolean;
  /** Distance from the planned track (NM), positive to the right, and whether that is "off track". */
  xtkNm: number;
  offTrack: boolean;
  aglState: AglState;
  plannedMslFt: number | null;
  plannedAglFt: number | null;
  routeComplete: boolean;
  next: MobileNext[];
  /** The last alert that was spoken, as text. */
  alert: string | null;
  voice: boolean;
}

const MAX_NEXT = 3;

function kindOf(wp: FlightWaypoint, index: number, count: number): MobileWaypointKind {
  if (wp.name === 'ARRIVAL FIX') return 'arrival';
  if (index === 0 || wp.type === 'DEP' || wp.type === 'ARR') return 'dep';
  if (wp.type === 'IP') return 'ip';
  if (/^TURN\b/.test(wp.name)) return 'turn';
  return index === count - 1 ? 'arrival' : 'fix';
}

const toWaypoint = (wp: FlightWaypoint, index: number, count: number): MobileWaypoint => ({
  name: wp.name,
  kind: kindOf(wp, index, count),
  lat: wp.lat,
  lon: wp.lon,
  altFt: wp.altFt,
});

/** The route and the waypoints for the phone. */
export function buildMobilePlan(plan: GeneratedFlightPlan, units: Units): MobilePlan {
  const tracked = trackingRoute(plan);
  const wps = tracked.waypoints;
  // The tracked route is the plan up to the arrival fix; what the plan has after that point is the landing circuit
  const cut = tracked !== plan;
  const circuitStart = cut ? wps.length - 1 : plan.waypoints.length;
  const fix = wps[wps.length - 1];
  return {
    v: 1,
    title: plan.callsign,
    subtitle: `${plan.operatingAirbase.ident} \u00b7 ${plan.missionProfile.replace(/_/g, ' ')}`,
    airfield: { ident: plan.operatingAirbase.ident, lat: plan.operatingAirbase.latitude, lon: plan.operatingAirbase.longitude },
    route: wps.map((w) => [w.lat, w.lon] as [number, number]),
    circuit: cut ? [[fix.lat, fix.lon] as [number, number], ...plan.waypoints.slice(circuitStart).map((w) => [w.lat, w.lon] as [number, number])] : [],
    waypoints: wps.map((w, i) => toWaypoint(w, i, wps.length)),
    units,
  };
}

/** The next fixes with the basic navigation data: distance, time, course, the heading after it, altitude. */
export function nextWaypoints(plan: GeneratedFlightPlan, sample: SimSample, progress: LiveProgress): MobileNext[] {
  if (progress.routeComplete) return [];
  const wps = plan.waypoints;
  const decl = parseMagDecl(plan.operatingAirbase.magDecl);
  const out: MobileNext[] = [];
  let dist = progress.distToNextNm;
  for (let k = 0; k < MAX_NEXT; k++) {
    const i = progress.legIndex + k;
    const wp = wps[i];
    if (!wp) break;
    if (k > 0) dist += wp.legDistNm;
    const direct = trueToMag(calculateBearingDeg(sample.lat, sample.lon, wp.lat, wp.lon), decl);
    out.push({
      name: wp.name,
      kind: kindOf(wp, i, wps.length),
      distNm: dist,
      eteSec: sample.groundSpeedKts >= 30 ? Math.round((dist / sample.groundSpeedKts) * 3600) : null,
      courseMag: k === 0 ? Math.round(direct) % 360 : Math.round(wp.bearingMagDeg) % 360,
      headingAfterMag: wps[i + 1] ? Math.round(wps[i + 1].bearingMagDeg) % 360 : null,
      altFt: wp.altFt,
      aglFt: plannedAglAt(wp),
    });
  }
  return out;
}

export interface MobileStateInput {
  /** The plan (the route that is flown is taken from it, see trackingRoute); null when there is none. */
  plan: GeneratedFlightPlan | null;
  sample: SimSample | null;
  progress: LiveProgress | null;
  link: MobileState['link'];
  alert: string | null;
  voice: boolean;
  now: number;
}

/** The snapshot of the flight; without a reading of the aircraft only the state of the link. */
export function buildMobileState(input: MobileStateInput): MobileState {
  const { plan, sample, progress, link, alert, voice, now } = input;
  const idle: MobileState = {
    v: 1, t: now, link, flying: false, lat: 0, lon: 0, headingTrue: 0, headingMag: 0, gsKts: 0, iasKts: 0, altMslFt: 0, aglFt: 0,
    vsFpm: 0, onGround: false, xtkNm: 0, offTrack: false, aglState: 'none', plannedMslFt: null, plannedAglFt: null,
    routeComplete: false, next: [], alert, voice,
  };
  if (!sample) return idle;
  const decl = plan ? parseMagDecl(plan.operatingAirbase.magDecl) : 0;
  const base: MobileState = {
    ...idle,
    flying: true,
    lat: sample.lat,
    lon: sample.lon,
    headingTrue: sample.headingTrueDeg,
    headingMag: Math.round(trueToMag(sample.headingTrueDeg, decl)) % 360,
    gsKts: sample.groundSpeedKts,
    iasKts: sample.iasKts,
    altMslFt: sample.altMslFt,
    aglFt: sample.aglFt,
    vsFpm: sample.vsFpm,
    onGround: sample.onGround,
  };
  if (!plan || !progress) return base;
  const tracked = trackingRoute(plan);
  return {
    ...base,
    xtkNm: progress.crossTrackNm,
    offTrack: progress.offTrack,
    aglState: progress.aglState,
    plannedMslFt: progress.plannedMslFt,
    plannedAglFt: progress.plannedAglFt,
    routeComplete: progress.routeComplete,
    next: nextWaypoints(tracked, sample, progress),
  };
}
