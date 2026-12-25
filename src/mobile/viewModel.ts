import type { MobileNext, MobilePlan, MobileState } from '../utils/mobileData';
import { altValue, distValue, speedValue, unitLabels, type Units } from '../utils/units';

/**
 * What the mobile page writes: the numbers of a snapshot as text in the units of the app, the cards of the next waypoints,
 * and what to say when something is not as it should be (no connection, no data, the simulator not running). No drawing
 * here, so it can be tested.
 */

export const DEFAULT_UNITS: Units = { altitude: 'ft', speed: 'kt', distance: 'nm', pressure: 'inhg' };

/** No snapshot for this long (ms): the PC or the app is not sending. */
export const STALE_MS = 4000;

const pad3 = (n: number) => String(((Math.round(n) % 360) + 360) % 360).padStart(3, '0');

export const heading3 = pad3;

/** 12:05 for seconds, 1:02:05 over an hour, -- when not known. */
export function formatEte(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return '--:--';
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

/** A distance with one decimal under 10, else whole: 3.4, 12. */
export function formatDistance(nm: number, units: Units): string {
  const v = distValue(nm, units);
  return v < 10 ? v.toFixed(1) : String(Math.round(v));
}

const thousands = (n: number) => Math.round(n).toLocaleString('en-US');

export interface StatCell {
  id: 'gs' | 'alt' | 'agl' | 'hdg' | 'vs' | 'xtk';
  label: string;
  value: string;
  unit: string;
  /** For colouring: ok, caution or warning. */
  tone: 'ok' | 'caution' | 'warning';
}

/** The numbers over the map. */
export function statCells(state: MobileState | null, units: Units): StatCell[] {
  const l = unitLabels(units);
  const blank = '--';
  const live = state && state.flying;
  const tone = (): StatCell['tone'] => 'ok';
  const cells: StatCell[] = [
    { id: 'gs', label: 'GS', value: live ? String(Math.round(speedValue(state.gsKts, units))) : blank, unit: l.spd, tone: tone() },
    { id: 'alt', label: 'ALT', value: live ? thousands(altValue(state.altMslFt, units)) : blank, unit: l.alt, tone: tone() },
    {
      id: 'agl',
      label: 'RADAR',
      value: live ? thousands(altValue(state.aglFt, units)) : blank,
      unit: l.alt,
      tone: live && state.aglState === 'critical' ? 'warning' : live && state.aglState === 'low' ? 'caution' : 'ok',
    },
    { id: 'hdg', label: 'HDG', value: live ? pad3(state.headingMag) : blank, unit: '\u00b0M', tone: tone() },
    {
      id: 'vs',
      label: 'VS',
      value: live ? `${state.vsFpm > 0 ? '+' : ''}${thousands(altValue(state.vsFpm, units))}` : blank,
      unit: units.altitude === 'm' ? 'm/min' : 'fpm',
      tone: tone(),
    },
    {
      id: 'xtk',
      label: 'XTK',
      value: live && state.next.length > 0 ? `${formatDistance(Math.abs(state.xtkNm), units)}${state.xtkNm >= 0 ? 'R' : 'L'}` : blank,
      unit: l.dist,
      tone: live && state.offTrack ? 'caution' : 'ok',
    },
  ];
  return cells;
}

export interface NextCard {
  name: string;
  kind: MobileNext['kind'];
  /** Distance and time to it. */
  dist: string;
  distUnit: string;
  ete: string;
  /** The course to fly to it and the heading to fly after it. */
  course: string;
  after: string | null;
  alt: string;
  altUnit: string;
  isFirst: boolean;
}

export function nextCards(state: MobileState | null, units: Units): NextCard[] {
  if (!state || !state.flying) return [];
  const l = unitLabels(units);
  return state.next.map((n, i) => ({
    name: n.name,
    kind: n.kind,
    dist: formatDistance(n.distNm, units),
    distUnit: l.dist,
    ete: formatEte(n.eteSec),
    course: pad3(n.courseMag),
    after: n.headingAfterMag === null ? null : pad3(n.headingAfterMag),
    alt: thousands(altValue(n.altFt, units)),
    altUnit: l.alt,
    isFirst: i === 0,
  }));
}

export type Connection = 'connecting' | 'live' | 'lost' | 'denied';

export interface Banner {
  text: string;
  /** Where it is serious: nothing to see (connecting, lost) or only the simulator is missing. */
  level: 'none' | 'info' | 'error';
}

/** What to tell the pilot when there is no live picture; null when everything is as it should be. */
export function banner(connection: Connection, state: MobileState | null, now: number, receivedAt: number): Banner | null {
  if (connection === 'denied') return { text: 'This address is no longer valid. Scan the QR code in the app again.', level: 'error' };
  if (connection === 'connecting') return { text: 'Connecting to the PC...', level: 'info' };
  if (connection === 'lost') return { text: 'No connection to the PC. Is the app running and is this phone on the same network?', level: 'error' };
  if (!state || now - receivedAt > STALE_MS) return { text: 'No data from the app.', level: 'error' };
  if (state.link === 'off') return { text: 'The live link to the simulator is switched off in the app (LIVE button).', level: 'info' };
  if (state.link === 'waiting') return { text: 'Waiting for Microsoft Flight Simulator...', level: 'info' };
  if (!state.flying) return { text: 'Connected. Waiting for the aircraft.', level: 'info' };
  return null;
}

/** The title and the line under it. */
export function titles(plan: MobilePlan | null): { title: string; subtitle: string } {
  return plan ? { title: plan.title, subtitle: plan.subtitle } : { title: 'MFD Mobile', subtitle: 'No flight plan in the app yet' };
}
