import { describe, it, expect } from 'vitest';
import { generateMilitaryFlightPlan } from '../utils/routeGenerator';
import { getNeutralWeather } from '../utils/weatherService';
import {
  generateMsfs2020PlnXml,
  generateMsfs2024PlnXml,
  msfsPlnFilename,
  parseRunwayFor2024,
} from '../utils/msfsExporter';
import { generateLittleNavmapXml } from '../utils/littleNavmapExporter';
import { uniqueIdent, lowLevelCruiseAltitudeFt, exportWaypoints, ARRIVAL_FIX_NM } from '../utils/exportCommon';
import { findTrainingGround } from '../data/trainingGrounds';
import { calculateDistanceNm, pointToPolylineDistanceNm, pointToSegmentDistanceNm } from '../utils/geo';
import { generateKneeboardPdf } from '../utils/kneeboardPdfExporter';
import type { Airport } from '../types/flightDesk';

const eplk: Airport = {
  ident: 'EPLK', icao: 'EPLK', name: '32nd Tactical Air Base', elevationFt: 633,
  magDecl: '5.2° East', longestRunwayFt: 9843, latitude: 51.5519, longitude: 19.1794, military: true,
};

describe('exportCommon', () => {
  it('uniqueIdent adds numeric suffixes within the length limit', () => {
    const used = new Set<string>();
    expect(uniqueIdent('DWIND', used, 5)).toBe('DWIND');
    expect(uniqueIdent('DWIND', used, 5)).toBe('DWIN2');
    expect(uniqueIdent('DWIND', used, 5)).toBe('DWIN3');
  });
});

describe('exports of a low-level plan', () => {
  it('has unique user waypoint idents in MSFS and Little Navmap files', () => {
    for (let i = 0; i < 10; i++) {
      const p = generateMilitaryFlightPlan(eplk, 'low_level_mtr', 'medium');
      const msfs = [...generateMsfs2020PlnXml(p).matchAll(/<ATCWaypoint id="([^"]+)">\s*<ATCWaypointType>User/g)].map((m) => m[1]);
      expect(new Set(msfs).size).toBe(msfs.length);
      const lnm = [...generateLittleNavmapXml(p).matchAll(/<Ident>([^<]*)<\/Ident>\s*<Type>USER/g)].map((m) => m[1]);
      expect(new Set(lnm).size).toBe(lnm.length);
    }
  });

  it('uses the highest low-level waypoint as cruise altitude when terrain data is flagged, never 15,000 ft', () => {
    const p = generateMilitaryFlightPlan(eplk, 'low_level_mtr', 'medium', undefined, getNeutralWeather(eplk));
    const flagged = { ...p, terrainSource: 'ESTIMATED' as const, assignedAltitude: 'Low-level (terrain data unavailable, verify AGL)' };
    const expected = lowLevelCruiseAltitudeFt(flagged);
    expect(expected).not.toBe(null);
    const xml = generateMsfs2020PlnXml(flagged);
    expect(xml).toContain(`<CruisingAlt>${expected}</CruisingAlt>`);
    expect(xml).not.toContain('<CruisingAlt>15000</CruisingAlt>');
  });
});

describe('MSFS 2024 export', () => {
  const userIdents = (xml: string) =>
    [...xml.matchAll(/<ATCWaypoint id="([^"]+)">\s*<ATCWaypointType>User/g)].map((m) => m[1]);

  it('uses the 2024 EFB layout, not the 2020 one', () => {
    const p = generateMilitaryFlightPlan(eplk, 'low_level_mtr', 'medium');
    const xml = generateMsfs2024PlnXml(p);
    expect(xml).toContain('<SimBase.Document>');
    expect(xml).not.toContain('AceXML');
    expect(xml).toContain('<DepartureID>EPLK</DepartureID>');
    expect(xml).toContain('<DestinationID>EPLK</DestinationID>');
    expect(xml).toContain('<AppVersionMajor>12</AppVersionMajor>');
    for (const tag of ['Title', 'Descr', 'FPType', 'CruisingAlt', 'AppVersion']) {
      expect(xml).toContain(`<${tag}>`);
    }
    // Airports are not waypoints in the 2024 file.
    expect(xml).not.toContain('<ATCWaypointType>Airport');
  });

  it('follows the same rules as 2020: same waypoints, idents, cruise altitude and title', () => {
    for (let i = 0; i < 10; i++) {
      const p = generateMilitaryFlightPlan(eplk, 'low_level_mtr', 'medium');
      const x20 = generateMsfs2020PlnXml(p);
      const x24 = generateMsfs2024PlnXml(p);
      expect(userIdents(x24)).toEqual(userIdents(x20));
      // Every waypoint between the airfield and the end of the route (the last fix before the airfield counts too)
      const route = exportWaypoints(p);
      expect(userIdents(x24).length).toBe(route.endsAtAirport ? p.waypoints.length - 2 : route.waypoints.length - 1);
      expect(x24.match(/<CruisingAlt>[^<]*<\/CruisingAlt>/)![0]).toBe(x20.match(/<CruisingAlt>[^<]*<\/CruisingAlt>/)![0]);
      expect(x24.match(/<Title>[^<]*<\/Title>/)![0]).toBe(x20.match(/<Title>[^<]*<\/Title>/)![0]);
    }
  });

  it('gives every user waypoint a unique ident of at most 8 characters, a position and an ICAO block', () => {
    for (let i = 0; i < 10; i++) {
      const p = generateMilitaryFlightPlan(eplk, 'low_level_mtr', 'long');
      const xml = generateMsfs2024PlnXml(p);
      const ids = userIdents(xml);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) {
        expect(id.length).toBeLessThanOrEqual(8);
        expect(xml).toContain(`<ICAOIdent>${id}</ICAOIdent>`);
      }
      const positions = [...xml.matchAll(/<WorldPosition>([^<]+)<\/WorldPosition>/g)].map((m) => m[1]);
      expect(positions.length).toBe(ids.length);
      for (const pos of positions) expect(pos).toMatch(/^[NS]\d{2}° \d{2}' \d{2}\.\d{2}", [EW]\d{3}° \d{2}' \d{2}\.\d{2}", [+-]\d{6}\.00$/);
    }
  });

  it('also works for cargo and Touch & Go plans', () => {
    const cargo = generateMilitaryFlightPlan(eplk, 'low_level_mtr', 'medium', undefined, undefined, undefined, 'cargo');
    expect(userIdents(generateMsfs2024PlnXml(cargo))).toEqual(userIdents(generateMsfs2020PlnXml(cargo)));
    const epks: Airport = {
      ident: 'EPKS', icao: 'EPKS', name: 'Krzesiny', elevationFt: 279,
      magDecl: '4.8° East', longestRunwayFt: 8202, latitude: 52.3317, longitude: 16.9664, military: true,
    };
    const tng = generateMilitaryFlightPlan(eplk, 'lltr_tng', 'medium', epks, getNeutralWeather(eplk), getNeutralWeather(epks));
    const xml = generateMsfs2024PlnXml(tng);
    expect(userIdents(xml)).toEqual(userIdents(generateMsfs2020PlnXml(tng)));
    expect(userIdents(xml)).toContain('TNG');
  });

  it('writes the active runway as departure and arrival details', () => {
    const p = generateMilitaryFlightPlan(eplk, 'low_level_mtr', 'short', undefined, {
      ...getNeutralWeather(eplk),
      activeRunway: '27L',
    });
    const xml = generateMsfs2024PlnXml(p);
    expect(xml).toMatch(/<DepartureDetails>\s*<RunwayNumberFP>27<\/RunwayNumberFP>\s*<RunwayDesignatorFP>LEFT<\/RunwayDesignatorFP>\s*<\/DepartureDetails>/);
    expect(xml).toMatch(/<ArrivalDetails>\s*<RunwayNumberFP>27<\/RunwayNumberFP>\s*<RunwayDesignatorFP>LEFT<\/RunwayDesignatorFP>\s*<\/ArrivalDetails>/);
  });

  it('parses runway names', () => {
    expect(parseRunwayFor2024('27L')).toEqual({ number: '27', designator: 'LEFT' });
    expect(parseRunwayFor2024('09R')).toEqual({ number: '9', designator: 'RIGHT' });
    expect(parseRunwayFor2024('RWY 36')).toEqual({ number: '36', designator: undefined });
    expect(parseRunwayFor2024('18C')).toEqual({ number: '18', designator: 'CENTER' });
    expect(parseRunwayFor2024('')).toBe(null);
    expect(parseRunwayFor2024('H1')).toBe(null);
    expect(parseRunwayFor2024('45')).toBe(null);
  });

  it('names the 2024 file differently so both versions fit in one folder', () => {
    const p = generateMilitaryFlightPlan(eplk, 'low_level_mtr', 'short');
    expect(msfsPlnFilename(p, '2024')).toBe(msfsPlnFilename(p, '2020').replace('.pln', '_MSFS2024.pln'));
  });
});

describe('kneeboard pdf', () => {
  it('builds a short paginated document without doubled runway labels or an invented frequency', () => {
    for (const profile of ['low_level_mtr', 'lltr_tng'] as const) {
      const p = generateMilitaryFlightPlan(eplk, profile, 'long', profile === 'lltr_tng' ? { ...eplk, ident: 'EPKS', icao: 'EPKS', military: true } : undefined);
      const doc = generateKneeboardPdf(p);
      expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(1);
      expect(doc.getNumberOfPages()).toBeLessThan(4);
      const raw = doc.output();
      expect(raw.includes('RWY RWY')).toBe(false);
      expect(raw.includes('128.700')).toBe(false);
    }
  });

  it('builds the same document in the night theme, with a route chart and a stamp', () => {
    const p = generateMilitaryFlightPlan(eplk, 'low_level_mtr', 'medium');
    const day = generateKneeboardPdf(p, 'day');
    const night = generateKneeboardPdf(p, 'night');
    expect(night.getNumberOfPages()).toBe(day.getNumberOfPages());
    const raw = night.output();
    expect(raw.includes('SIMULATION')).toBe(true);
    expect(raw.includes('NAVIGATION LOG')).toBe(true);
  });

  it('shows metric units and prints in black on white when asked', () => {
    const p = generateMilitaryFlightPlan(eplk, 'low_level_mtr', 'medium');
    const metric = { altitude: 'm', speed: 'kmh', distance: 'km', pressure: 'hpa' } as const;
    const doc = generateKneeboardPdf(p, { print: true, units: metric });
    const raw = doc.output();
    expect(raw.includes('LEG KM')).toBe(true);
    expect(raw.includes('LEG NM')).toBe(false);
    expect(raw.includes('SPEED KM/H')).toBe(true);
    expect(raw.includes(' m MSL')).toBe(true);
    expect(doc.getNumberOfPages()).toBeLessThan(4);
  });
});

describe('flight plan files end on the way home, before the landing circuit', () => {
  const home = eplk;
  const plans = () => [
    generateMilitaryFlightPlan(home, 'low_level_mtr', 'medium', undefined, getNeutralWeather(home), undefined, 'fighter_jet'),
    generateMilitaryFlightPlan(home, 'low_level_mtr', 'short', undefined, getNeutralWeather(home), undefined, 'cargo'),
    generateMilitaryFlightPlan(home, 'range_strafe', 'short', undefined, getNeutralWeather(home), undefined, 'fighter_jet', findTrainingGround('nowa-deba')!),
    generateMilitaryFlightPlan(home, 'cargo_drop', 'short', undefined, getNeutralWeather(home), undefined, 'cargo', findTrainingGround('nowa-deba')!),
  ];
  const airportCount = (xml: string) => (xml.match(/<ATCWaypointType>Airport<\/ATCWaypointType>/g) ?? []).length;
  const field = (p: { operatingAirbase: { latitude: number; longitude: number } }, w: { lat: number; lon: number }) =>
    calculateDistanceNm(p.operatingAirbase.latitude, p.operatingAirbase.longitude, w.lat, w.lon);

  it('cuts the route about 6 NM from the airfield, on the planned way home, before the landing circuit', () => {
    for (const p of plans()) {
      const r = exportWaypoints(p);
      expect(r.endsAtAirport).toBe(false);
      expect(r.waypoints[0]).toEqual(p.waypoints[0]);
      const last = r.waypoints[r.waypoints.length - 1];
      expect(Math.abs(field(p, last) - ARRIVAL_FIX_NM)).toBeLessThan(0.15);
      // No touchdown, and once the route has turned for home it never comes closer to the airfield than the arrival fix
      for (const w of r.waypoints.slice(1)) expect(w.type).not.toBe('ARR');
      const far = r.waypoints.reduce((best, w, i) => (field(p, w) > field(p, r.waypoints[best]) ? i : best), 0);
      for (const w of r.waypoints.slice(far)) expect(field(p, w)).toBeGreaterThan(ARRIVAL_FIX_NM - 0.6);
      // The last fix lies on the route of the plan, not beside it
      expect(pointToPolylineDistanceNm(last, p.waypoints)).toBeLessThan(0.2);
      expect(last.name).toBe('ARRIVAL FIX');
      expect(last.ident).toBe('ARRFIX');
    }
  });

  it('keeps the whole plan or the first leg of the way home as it was planned', () => {
    for (const p of plans()) {
      const r = exportWaypoints(p);
      // Everything but the last fix is a waypoint of the plan, in order
      r.waypoints.slice(0, -1).forEach((w, i) => expect(w).toBe(p.waypoints[i]));
      const whole = exportWaypoints(p, { endBeforeAirfield: false });
      expect(whole.endsAtAirport).toBe(true);
      expect(whole.waypoints).toBe(p.waypoints);
      expect(whole.destination).toBe(p.waypoints[p.waypoints.length - 1]);
      expect(exportWaypoints(p).destination).toBe(p.waypoints[p.waypoints.length - 1]);
      expect(exportWaypoints(p, {}).endsAtAirport).toBe(false);
    }
  });

  it('the route does not come back over the start: its last leg is well away from where the flight begins', () => {
    for (const p of plans()) {
      const r = exportWaypoints(p);
      const w = r.waypoints;
      const start = { lat: p.waypoints[0].lat, lon: p.waypoints[0].lon };
      expect(pointToSegmentDistanceNm(start, w[w.length - 2], w[w.length - 1])).toBeGreaterThan(4.5);
      expect(calculateDistanceNm(start.lat, start.lon, w[w.length - 1].lat, w[w.length - 1].lon)).toBeGreaterThan(4.5);
    }
  });

  it('ends at the airfield when the plan has no way home to cut', () => {
    const p = plans()[0];
    const bare = { ...p, waypoints: [p.waypoints[0], p.waypoints[1], p.waypoints[p.waypoints.length - 1]] };
    expect(exportWaypoints(bare).endsAtAirport).toBe(true);
  });

  it('MSFS 2020: the route goes to the arrival fix and the file ends with the destination airport, as MSFS needs to open it', () => {
    for (const p of plans()) {
      const r = exportWaypoints(p);
      const xml = generateMsfs2020PlnXml(p);
      // The departure airport and the destination airport, nothing else is an airport
      expect(airportCount(xml)).toBe(2);
      const waypoints = [...xml.matchAll(/<ATCWaypoint id="([^"]+)">\s*<ATCWaypointType>(\w+)<\/ATCWaypointType>/g)];
      expect(waypoints.length).toBe(r.waypoints.length + 1);
      expect(waypoints[0][2]).toBe('Airport');
      expect(waypoints[waypoints.length - 1][2]).toBe('Airport');
      expect(waypoints[waypoints.length - 1][1]).toBe('EPLK');
      // Just before the airport comes the arrival fix, a user waypoint
      expect(waypoints[waypoints.length - 2][1]).toBe('ARRFIX');
      expect(waypoints[waypoints.length - 2][2]).toBe('User');
      expect(xml).toContain('<DepartureID>EPLK</DepartureID>');
      expect(xml).toContain('<DestinationID>EPLK</DestinationID>');
      // Nothing of the landing circuit inside the arrival fix, and no touchdown (the departure has its own downwind and overhead fixes)
      for (const id of ['TDZ', 'PERCH', 'SFINL', 'TACBK']) expect(waypoints.some((w) => w[1] === id)).toBe(false);
    }
  });

  it('MSFS 2020: ends on the airfield as before when asked to', () => {
    for (const p of plans()) {
      const xml = generateMsfs2020PlnXml(p, { endBeforeAirfield: false });
      expect(airportCount(xml)).toBe(2);
      const waypoints = [...xml.matchAll(/<ATCWaypoint id="([^"]+)">\s*<ATCWaypointType>(\w+)<\/ATCWaypointType>/g)];
      expect(waypoints.length).toBe(p.waypoints.length);
      expect(waypoints[waypoints.length - 1][2]).toBe('Airport');
    }
  });

  it('MSFS 2024: the route ends with the arrival fix, or with the last fix before the airfield when asked to end there', () => {
    for (const p of plans()) {
      const r = exportWaypoints(p);
      const count = (xml: string) => (xml.match(/<ATCWaypointType>User<\/ATCWaypointType>/g) ?? []).length;
      expect(count(generateMsfs2024PlnXml(p))).toBe(r.waypoints.length - 1);
      expect(count(generateMsfs2024PlnXml(p, { endBeforeAirfield: false }))).toBe(p.waypoints.length - 2);
      expect(generateMsfs2024PlnXml(p)).toContain('<DestinationID>EPLK</DestinationID>');
      expect(generateMsfs2024PlnXml(p)).toContain('id="ARRFIX"');
    }
  });

  it('Little Navmap: one airport at the start, the arrival fix as the last (user) waypoint', () => {
    for (const p of plans()) {
      const r = exportWaypoints(p);
      // Only the waypoint list (the aircraft section has a Type and a name too)
      const wpsOf = (x: string) => x.slice(x.indexOf('<Waypoints>'), x.indexOf('</Waypoints>'));
      const xml = wpsOf(generateLittleNavmapXml(p));
      const types = [...xml.matchAll(/<Type>(\w+)<\/Type>/g)].map((m) => m[1]);
      expect(types.length).toBe(r.waypoints.length);
      expect(types[0]).toBe('AIRPORT');
      expect(types.slice(1).every((t) => t === 'USER')).toBe(true);
      const names = [...xml.matchAll(/<Name>([^<]*)<\/Name>/g)].map((m) => m[1]);
      expect(names[names.length - 1]).toBe('ARRIVAL FIX');

      const old = wpsOf(generateLittleNavmapXml(p, { endBeforeAirfield: false }));
      const oldTypes = [...old.matchAll(/<Type>(\w+)<\/Type>/g)].map((m) => m[1]);
      expect(oldTypes.length).toBe(p.waypoints.length);
      expect(oldTypes[oldTypes.length - 1]).toBe('AIRPORT');
    }
  });
});
