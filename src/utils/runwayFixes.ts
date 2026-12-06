import type { RawRunwayItem } from '../data/airports';

/**
 * Runway numbers as the simulator has them. The runway data of the app (OurAirports) sometimes has a number that the
 * simulator does not: for EPKS it says 12/30, MSFS has 11/29. A flight plan with a runway the simulator does not have
 * gets another runway (MSFS picked 29 for it). A fix says, per airfield, which number to use instead, and the reciprocal
 * end follows (12 to 11 also makes 30 into 29). Only the numbers change: the headings, and so the route, stay.
 */

/** Per airfield (ICAO): the number in the data (two digits) -> the number in the simulator (two digits). */
export type RunwayFixes = Record<string, Record<string, string>>;

/** Fixes that are known and built in. A fix of the pilot for the same airfield replaces them. */
export const BUILT_IN_RUNWAY_FIXES: RunwayFixes = {
  EPKS: { '12': '11', '30': '29' },
};

const pad2 = (n: number) => String(n).padStart(2, '0');

/** The number of the other end of a runway: 12 is 30, 36 is 18. */
export function reciprocalNumber(n: number): number {
  return ((n + 17) % 36) + 1;
}

/** The runway number (1 to 36) in text like "12", "09L" or "11/29" (the first number), or null. */
export function parseRunwayNumber(text: string): number | null {
  const m = /^\s*(\d{1,2})\s*[LRC]?\s*(?:\/.*)?$/i.exec(text);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return n >= 1 && n <= 36 ? n : null;
}

/** The fix for "the app says `from`, the simulator says `to`": both ends. */
export function fixFromNumbers(from: number, to: number): Record<string, string> {
  return { [pad2(from)]: pad2(to), [pad2(reciprocalNumber(from))]: pad2(reciprocalNumber(to)) };
}

/** A designator with the fix applied: the number changes, the side letter stays (09L is 08L). Compass designators stay. */
export function fixRunwayDesignator(designator: string, map: Record<string, string> | undefined): string {
  if (!map || !designator) return designator;
  const m = /^(\d{1,2})([A-Za-z]?)$/.exec(designator.trim());
  if (!m) return designator;
  const to = map[pad2(parseInt(m[1], 10))];
  return to ? `${to}${m[2]}` : designator;
}

/** The fix that applies to an airfield: that of the pilot, else the built-in one. */
export function runwayFixesFor(icao: string, user: RunwayFixes): Record<string, string> | undefined {
  const key = icao.trim().toUpperCase();
  return user[key] ?? BUILT_IN_RUNWAY_FIXES[key];
}

export function fixRunwayItems(items: RawRunwayItem[], map: Record<string, string> | undefined): RawRunwayItem[] {
  if (!map) return items;
  return items.map((r) => ({ ...r, le: fixRunwayDesignator(r.le, map), he: fixRunwayDesignator(r.he, map) }));
}

/** The fixes from stored settings: only airfield codes with number pairs that are numbers from 01 to 36. */
export function parseRunwayFixes(value: unknown): RunwayFixes {
  const out: RunwayFixes = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [icao, map] of Object.entries(value as Record<string, unknown>)) {
    const key = icao.trim().toUpperCase();
    if (!/^[A-Z0-9]{3,4}$/.test(key) || !map || typeof map !== 'object' || Array.isArray(map)) continue;
    const clean: Record<string, string> = {};
    for (const [from, to] of Object.entries(map as Record<string, unknown>)) {
      if (/^\d{2}$/.test(from) && typeof to === 'string' && /^\d{2}$/.test(to)) {
        const a = parseInt(from, 10);
        const b = parseInt(to, 10);
        if (a >= 1 && a <= 36 && b >= 1 && b <= 36) clean[from] = to;
      }
    }
    if (Object.keys(clean).length > 0) out[key] = clean;
  }
  return out;
}
