import { FlightWaypoint, GeneratedFlightPlan } from '../types/flightDesk';
import { calculateBearingDeg, calculateDistanceNm, destinationPoint } from './geo';

const LOW_LEVEL_TYPES = ['MTR_ENTRY', 'CHECKPOINT', 'IP', 'EGRESS', 'RANGE', 'DROP'];

/**
 * Cruise altitude (MSL) for plans whose low-level altitudes come from terrain data:
 * the highest low-level waypoint. Returns null for other plans so the caller falls back to
 * parsing assignedAltitude. (assignedAltitude is free text and may contain no number at all.)
 */
export function lowLevelCruiseAltitudeFt(plan: GeneratedFlightPlan): number | null {
  if (!plan.terrainSource) return null;
  const alts = plan.waypoints
    .filter((w) => LOW_LEVEL_TYPES.includes(w.type) && !w.name.startsWith('TNG'))
    .map((w) => w.altFt)
    .filter((a) => Number.isFinite(a));
  return alts.length > 0 ? Math.max(...alts) : null;
}

/** How the exported flight plan files end (the same choice for MSFS 2020, MSFS 2024 and Little Navmap). */
export interface PlanExportOptions {
  /**
   * End the route on its way back to the airfield, about 6 NM out, before the landing circuit, instead of with the circuit
   * over the airfield. Default true.
   * These sorties take off and land at the same airfield, so a route that ends with the landing circuit starts and
   * ends in the same place, which confuses the flight tracking of the simulator and Little Navmap (nearest leg, next
   * waypoint and remaining distance cannot tell the take-off from the landing). Ending out on the way home avoids that;
   * the pilot flies the circuit and lands, and the simulator still names the airfield as the destination of the plan.
   */
  endBeforeAirfield?: boolean;
}

/** The exported route ends this far (NM) from the airfield on the way home: near enough to see it and fly the circuit from there. */
export const ARRIVAL_FIX_NM = 6;

/**
 * Where the route of a plan leaves the low-level corridor for the airfield, the point to end an exported route at: the
 * route of the plan up to the egress, then along the way home until it first comes within ARRIVAL_FIX_NM of the airfield,
 * where a last fix (ARRIVAL FIX) is put on the planned route itself. Null when the plan has no way home to cut (the
 * route then ends at the airfield as before).
 */
function routeBeforeCircuit(plan: GeneratedFlightPlan): FlightWaypoint[] | null {
  const w = plan.waypoints;
  const field = plan.operatingAirbase;
  const dist = (p: { lat: number; lon: number }) => calculateDistanceNm(field.latitude, field.longitude, p.lat, p.lon);

  // The egress: the last waypoint before the landing circuit (the recovery waypoints and the touchdown and rollout)
  let e = w.length - 1;
  while (e > 0 && (w[e].type === 'ARR' || w[e].type === 'RECOVERY')) e--;
  if (e < 2 || e === w.length - 1) return null;
  // Already near the airfield: the route ends there
  if (dist(w[e]) <= ARRIVAL_FIX_NM) return w.slice(0, e + 1);

  for (let i = e + 1; i < w.length && w[i].type !== 'ARR'; i++) {
    if (dist(w[i]) > ARRIVAL_FIX_NM) continue;
    // The planned route crosses the circle of ARRIVAL_FIX_NM between w[i - 1] and w[i]
    const a = w[i - 1];
    const b = w[i];
    const da = dist(a);
    const db = dist(b);
    const legNm = calculateDistanceNm(a.lat, a.lon, b.lat, b.lon);
    const brg = calculateBearingDeg(a.lat, a.lon, b.lat, b.lon);
    const at = (t: number) => destinationPoint(a.lat, a.lon, legNm * t, brg);
    // The point of the leg that is exactly ARRIVAL_FIX_NM from the airfield (a leg may curve past it, so not by proportion)
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 24; k++) {
      const mid = (lo + hi) / 2;
      if (dist(at(mid)) > ARRIVAL_FIX_NM) lo = mid;
      else hi = mid;
    }
    const t = da > db ? hi : 1;
    const pos = at(t);
    const altFt = Math.round(a.altFt + (b.altFt - a.altFt) * t);
    const fix: FlightWaypoint = {
      ...b,
      id: `${b.id}-arrival-fix`,
      name: 'ARRIVAL FIX',
      ident: 'ARRFIX',
      type: 'CHECKPOINT',
      lat: pos.lat,
      lon: pos.lon,
      altFt,
      altDisplay: `${altFt.toLocaleString('en-US')} ft MSL`,
      aglFt: undefined,
      legDistNm: Math.round(legNm * t * 10) / 10,
      bearingTrueDeg: Math.round(brg),
      cumulativeDistNm: Math.round((a.cumulativeDistNm + legNm * t) * 10) / 10,
      legEteSeconds: Math.round(b.legEteSeconds * t),
      cumulativeTimeSeconds: Math.round(a.cumulativeTimeSeconds + b.legEteSeconds * t),
      remarks: 'Last fix of the flight plan, on the way home. Fly the landing circuit from here.',
    };
    return [...w.slice(0, i), fix];
  }
  return w.slice(0, e + 1);
}

/**
 * The waypoints to write into an exported flight plan: the whole plan, or (by default) the plan up to the way home before
 * the landing circuit. The first one is always the airfield the flight starts at; `endsAtAirport` tells if the last one is
 * the airfield too. `destination` is the airfield at the end of the plan: MSFS 2020 needs the destination airport as the
 * last waypoint of a plan (a plan without it does not open correctly), so that file ends with it after the arrival fix;
 * Little Navmap and MSFS 2024 (which names the destination in the header) end with the arrival fix.
 */
export function exportWaypoints(
  plan: GeneratedFlightPlan,
  options?: PlanExportOptions
): { waypoints: FlightWaypoint[]; endsAtAirport: boolean; destination: FlightWaypoint } {
  const destination = plan.waypoints[plan.waypoints.length - 1];
  const cut = options?.endBeforeAirfield === false ? null : routeBeforeCircuit(plan);
  return cut ? { waypoints: cut, endsAtAirport: false, destination } : { waypoints: plan.waypoints, endsAtAirport: true, destination };
}

const trackingCache = new WeakMap<GeneratedFlightPlan, GeneratedFlightPlan>();

/**
 * The route that is followed while flying: the plan up to the ARRIVAL FIX on the way home, before the landing circuit (the
 * same route the flight plan files have), as a plan of its own. The live tracking, the altitude profile and the debrief use
 * it. The landing circuit (overhead, break, downwind, final) lies on top of the departure around the airfield, so following
 * it as part of the route mixes up the start and the end of the flight; the pilot flies the circuit by eye. A plan with no
 * way home to cut is followed as it is.
 */
export function trackingRoute(plan: GeneratedFlightPlan): GeneratedFlightPlan {
  const known = trackingCache.get(plan);
  if (known) return known;
  const cut = routeBeforeCircuit(plan);
  const route = cut ? { ...plan, waypoints: cut } : plan;
  trackingCache.set(plan, route);
  return route;
}

/** Returns `base`, or `base` with a numeric suffix if it was already used (keeps within maxLen). */
export function uniqueIdent(base: string, used: Set<string>, maxLen: number): string {
  let candidate = base.slice(0, maxLen);
  for (let n = 2; used.has(candidate) && n < 100; n++) {
    const suffix = String(n);
    candidate = base.slice(0, maxLen - suffix.length) + suffix;
  }
  used.add(candidate);
  return candidate;
}
