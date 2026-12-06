import { describe, it, expect, afterEach } from 'vitest';
import {
  BUILT_IN_RUNWAY_FIXES,
  fixFromNumbers,
  fixRunwayDesignator,
  parseRunwayFixes,
  parseRunwayNumber,
  reciprocalNumber,
  runwayFixesFor,
} from '../utils/runwayFixes';
import { getAirportRealRunways, setRunwayFixes, setRunwaysDatabase, loadAirportsFromJson, getAirportByIcao } from '../data/airports';
import { runwaysFromRaw } from '../utils/weatherService';
import { generateMilitaryFlightPlan } from '../utils/routeGenerator';
import { getNeutralWeather } from '../utils/weatherService';
import { generateMsfs2024PlnXml } from '../utils/msfsExporter';
import type { Airport } from '../types/flightDesk';

afterEach(() => {
  setRunwayFixes({});
  setRunwaysDatabase({});
});

describe('runway number fixes', () => {
  it('knows the number of the other end of a runway', () => {
    expect(reciprocalNumber(12)).toBe(30);
    expect(reciprocalNumber(30)).toBe(12);
    expect(reciprocalNumber(36)).toBe(18);
    expect(reciprocalNumber(18)).toBe(36);
    expect(reciprocalNumber(1)).toBe(19);
    expect(reciprocalNumber(19)).toBe(1);
  });

  it('reads a runway number from what the pilot types', () => {
    expect(parseRunwayNumber('12')).toBe(12);
    expect(parseRunwayNumber(' 09L ')).toBe(9);
    expect(parseRunwayNumber('11/29')).toBe(11);
    expect(parseRunwayNumber('0')).toBe(null);
    expect(parseRunwayNumber('37')).toBe(null);
    expect(parseRunwayNumber('abc')).toBe(null);
    expect(parseRunwayNumber('')).toBe(null);
  });

  it('a fix for one end gives the other end too', () => {
    expect(fixFromNumbers(12, 11)).toEqual({ '12': '11', '30': '29' });
    expect(fixFromNumbers(9, 8)).toEqual({ '09': '08', '27': '26' });
    expect(fixFromNumbers(36, 35)).toEqual({ '36': '35', '18': '17' });
  });

  it('changes the number of a designator and keeps its side letter; other designators stay', () => {
    const map = fixFromNumbers(9, 8);
    expect(fixRunwayDesignator('09L', map)).toBe('08L');
    expect(fixRunwayDesignator('27R', map)).toBe('26R');
    expect(fixRunwayDesignator('09', map)).toBe('08');
    expect(fixRunwayDesignator('9', map)).toBe('08');
    expect(fixRunwayDesignator('18', map)).toBe('18');
    expect(fixRunwayDesignator('E', map)).toBe('E');
    expect(fixRunwayDesignator('H1', map)).toBe('H1');
    expect(fixRunwayDesignator('09L', undefined)).toBe('09L');
    expect(fixRunwayDesignator('', map)).toBe('');
  });

  it('the fix of the pilot replaces the built-in one for the same airfield', () => {
    expect(runwayFixesFor('EPKS', {})).toEqual(BUILT_IN_RUNWAY_FIXES.EPKS);
    expect(runwayFixesFor('epks', {})).toEqual(BUILT_IN_RUNWAY_FIXES.EPKS);
    expect(runwayFixesFor('EPKS', { EPKS: { '12': '13', '30': '31' } })).toEqual({ '12': '13', '30': '31' });
    expect(runwayFixesFor('EPLK', {})).toBeUndefined();
  });

  it('reads stored fixes, dropping anything that is not an airfield code with numbers from 01 to 36', () => {
    expect(parseRunwayFixes({ epks: { '12': '11', '30': '29' } })).toEqual({ EPKS: { '12': '11', '30': '29' } });
    expect(parseRunwayFixes({ EPKS: { '12': '11', '99': '01', '3': '4', '30': 'x' } })).toEqual({ EPKS: { '12': '11' } });
    expect(parseRunwayFixes({ '../x': { '12': '11' }, TOOLONG: { '12': '11' } })).toEqual({});
    expect(parseRunwayFixes({ EPKS: 'no' })).toEqual({});
    expect(parseRunwayFixes(null)).toEqual({});
    expect(parseRunwayFixes([])).toEqual({});
    expect(parseRunwayFixes('{}')).toEqual({});
  });
});

describe('runway data with the fixes', () => {
  const epks: Airport = {
    ident: 'EPKS', icao: 'EPKS', name: 'Poznan-Krzesiny', elevationFt: 279,
    magDecl: '6.1° East', longestRunwayFt: 8202, latitude: 52.3317, longitude: 16.9664, military: true,
  };
  const db = {
    // The data of the app: 12/30 (MSFS has 11/29)
    EPKS: [{ le: '12', he: '30', leHdg: 117.9, heHdg: 297.9, lengthFt: 8202 }],
    EPXX: [
      { le: '09L', he: '27R', leHdg: 90, heHdg: 270 },
      { le: '09R', he: '27L', leHdg: 90, heHdg: 270 },
    ],
  } as never;

  it('EPKS has the numbers of MSFS (11/29) without the pilot doing anything, with the same headings', () => {
    setRunwaysDatabase(db);
    const rows = getAirportRealRunways('EPKS')!;
    expect(rows.map((r) => [r.le, r.he])).toEqual([['11', '29']]);
    const named = runwaysFromRaw(rows, 6.1);
    expect(named.map((r) => r.name)).toEqual(['RWY 11', 'RWY 29']);
    // Only the names changed: the surveyed heading (117.9 true, about 112 magnetic) is the same
    expect(Math.round(named[0].magHeadingDeg)).toBe(112);
    expect(Math.round(named[1].magHeadingDeg)).toBe(292);
  });

  it('a fix of the pilot is used for another airfield, with the side letters kept, and replaces the built-in one', () => {
    setRunwaysDatabase(db);
    setRunwayFixes({ EPXX: fixFromNumbers(9, 8) });
    expect(getAirportRealRunways('EPXX')!.flatMap((r) => [r.le, r.he])).toEqual(['08L', '26R', '08R', '26L']);
    expect(getAirportRealRunways('EPKS')!.map((r) => [r.le, r.he])).toEqual([['11', '29']]);
    setRunwayFixes({ EPKS: fixFromNumbers(12, 13) });
    expect(getAirportRealRunways('EPKS')!.map((r) => [r.le, r.he])).toEqual([['13', '31']]);
    // Taken away again: back to the built-in one for EPKS and the data for the others
    setRunwayFixes({});
    expect(getAirportRealRunways('EPKS')!.map((r) => [r.le, r.he])).toEqual([['11', '29']]);
    expect(getAirportRealRunways('EPXX')!.flatMap((r) => [r.le, r.he])).toEqual(['09L', '27R', '09R', '27L']);
  });

  it('shows the fixed numbers in a plan and in the MSFS 2024 file, never the runway MSFS does not have', () => {
    setRunwaysDatabase(db);
    const wx = getNeutralWeather(epks);
    for (let i = 0; i < 6; i++) {
      const plan = generateMilitaryFlightPlan(epks, 'low_level_mtr', 'short', undefined, wx, undefined, 'fighter_jet');
      const names = plan.waypoints.map((w) => w.name).join(' | ');
      expect(names).toMatch(/RWY (11|29)/);
      expect(names).not.toMatch(/RWY (12|30)/);
      const xml = generateMsfs2024PlnXml(plan);
      const numbers = [...xml.matchAll(/<RunwayNumberFP>(\d+)<\/RunwayNumberFP>/g)].map((m) => m[1]);
      expect(numbers.length).toBeGreaterThan(0);
      for (const n of numbers) expect(['11', '29']).toContain(n);
    }
  });

  it('the airport entry follows when a fix is set (its runway list is kept once worked out)', () => {
    setRunwaysDatabase(db);
    loadAirportsFromJson([{ ident: 'EPKS', name: 'Poznan-Krzesiny', latitude: 52.3317, longitude: 16.9664, elevationFt: 279, magDecl: '6.1° East' }], false);
    expect(getAirportByIcao('EPKS')?.runwayDesignator).toBe('11/29');
    setRunwayFixes({ EPKS: fixFromNumbers(12, 13) });
    expect(getAirportByIcao('EPKS')?.runwayDesignator).toBe('13/31');
  });
});
