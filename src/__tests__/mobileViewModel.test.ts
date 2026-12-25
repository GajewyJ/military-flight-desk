import { describe, it, expect } from 'vitest';
import { STALE_MS, banner, formatDistance, formatEte, heading3, nextCards, statCells, titles, DEFAULT_UNITS } from '../mobile/viewModel';
import type { MobilePlan, MobileState } from '../utils/mobileData';

const state = (over: Partial<MobileState> = {}): MobileState => ({
  v: 1, t: 1, link: 'connected', flying: true, lat: 51.5, lon: 19.2, headingTrue: 100, headingMag: 95, gsKts: 451.4, iasKts: 440,
  altMslFt: 2860, aglFt: 1480, vsFpm: -240, onGround: false, xtkNm: 0.84, offTrack: false, aglState: 'ok', plannedMslFt: 2900,
  plannedAglFt: 1500, routeComplete: false, alert: null, voice: true,
  next: [
    { name: 'TURN 3', kind: 'turn', distNm: 3.44, eteSec: 27, courseMag: 270, headingAfterMag: 245, altFt: 3000, aglFt: 1500 },
    { name: 'CP ATLAS', kind: 'fix', distNm: 14.1, eteSec: 112, courseMag: 245, headingAfterMag: 5, altFt: 2800, aglFt: null },
    { name: 'ARRIVAL FIX', kind: 'arrival', distNm: 26.9, eteSec: 215, courseMag: 5, headingAfterMag: null, altFt: 2000, aglFt: null },
  ],
  ...over,
});
const plan = { v: 1, title: 'VIPER 41', subtitle: 'EPLK \u00b7 low level mtr', units: DEFAULT_UNITS } as unknown as MobilePlan;

describe('numbers as text', () => {
  it('writes the time as minutes and seconds, or hours', () => {
    expect(formatEte(27)).toBe('0:27');
    expect(formatEte(112)).toBe('1:52');
    expect(formatEte(3725)).toBe('1:02:05');
    expect(formatEte(null)).toBe('--:--');
    expect(formatEte(Number.NaN)).toBe('--:--');
    expect(formatEte(-5)).toBe('0:00');
  });

  it('writes headings with three digits', () => {
    expect(heading3(5)).toBe('005');
    expect(heading3(95)).toBe('095');
    expect(heading3(360)).toBe('000');
    expect(heading3(-10)).toBe('350');
  });

  it('writes distances with one decimal under 10, and in the units of the app', () => {
    expect(formatDistance(3.44, DEFAULT_UNITS)).toBe('3.4');
    expect(formatDistance(14.1, DEFAULT_UNITS)).toBe('14');
    expect(formatDistance(10, { ...DEFAULT_UNITS, distance: 'km' })).toBe('19');
    expect(formatDistance(2, { ...DEFAULT_UNITS, distance: 'km' })).toBe('3.7');
  });
});

describe('the numbers over the map', () => {
  it('has speed, altitude, radar altitude, heading, vertical speed and the distance from the track', () => {
    const cells = statCells(state(), DEFAULT_UNITS);
    expect(cells.map((c) => c.id)).toEqual(['gs', 'alt', 'agl', 'hdg', 'vs', 'xtk']);
    const by = Object.fromEntries(cells.map((c) => [c.id, c]));
    expect(by.gs).toMatchObject({ value: '451', unit: 'kt', tone: 'ok' });
    expect(by.alt).toMatchObject({ value: '2,860', unit: 'ft' });
    expect(by.agl).toMatchObject({ value: '1,480', unit: 'ft', tone: 'ok' });
    expect(by.hdg).toMatchObject({ value: '095', unit: '\u00b0M' });
    expect(by.vs).toMatchObject({ value: '-240', unit: 'fpm' });
    expect(by.xtk).toMatchObject({ value: '0.8R', unit: 'NM', tone: 'ok' });
  });

  it('colours the radar altitude and the track as the app does', () => {
    const low = statCells(state({ aglState: 'low' }), DEFAULT_UNITS).find((c) => c.id === 'agl');
    const critical = statCells(state({ aglState: 'critical', aglFt: 500 }), DEFAULT_UNITS).find((c) => c.id === 'agl');
    const off = statCells(state({ offTrack: true, xtkNm: -4.2 }), DEFAULT_UNITS).find((c) => c.id === 'xtk');
    expect(low?.tone).toBe('caution');
    expect(critical?.tone).toBe('warning');
    expect(off).toMatchObject({ value: '4.2L', tone: 'caution' });
  });

  it('uses the units of the app: metres, km/h, kilometres', () => {
    const metric = { altitude: 'm', speed: 'kmh', distance: 'km', pressure: 'hpa' } as const;
    const by = Object.fromEntries(statCells(state(), metric).map((c) => [c.id, c]));
    expect(by.gs).toMatchObject({ value: '836', unit: 'km/h' });
    expect(by.alt).toMatchObject({ value: '872', unit: 'm' });
    expect(by.vs.unit).toBe('m/min');
    expect(by.xtk).toMatchObject({ value: '1.6R', unit: 'km' });
  });

  it('shows dashes when there is no aircraft', () => {
    for (const c of statCells(null, DEFAULT_UNITS)) expect(c.value).toBe('--');
    for (const c of statCells(state({ flying: false }), DEFAULT_UNITS)) expect(c.value).toBe('--');
  });
});

describe('the next waypoints', () => {
  it('makes a card for each with distance, time, course, the heading after it and the altitude', () => {
    const cards = nextCards(state(), DEFAULT_UNITS);
    expect(cards.length).toBe(3);
    expect(cards[0]).toMatchObject({ name: 'TURN 3', dist: '3.4', distUnit: 'NM', ete: '0:27', course: '270', after: '245', alt: '3,000', isFirst: true });
    expect(cards[1]).toMatchObject({ name: 'CP ATLAS', dist: '14', ete: '1:52', course: '245', after: '005', isFirst: false });
    expect(cards[2]).toMatchObject({ kind: 'arrival', after: null });
    expect(nextCards(null, DEFAULT_UNITS)).toEqual([]);
    expect(nextCards(state({ flying: false }), DEFAULT_UNITS)).toEqual([]);
  });
});

describe('what the page says when something is missing', () => {
  const now = 100000;
  it('is quiet when all is well', () => {
    expect(banner('live', state(), now, now - 500)).toBe(null);
  });

  it('says what is wrong, in order of how basic it is', () => {
    expect(banner('denied', state(), now, now)?.text).toMatch(/Scan the QR code/);
    expect(banner('connecting', null, now, 0)?.level).toBe('info');
    expect(banner('lost', state(), now, now)?.level).toBe('error');
    expect(banner('live', null, now, 0)?.text).toMatch(/No data/);
    expect(banner('live', state(), now, now - STALE_MS - 1)?.text).toMatch(/No data/);
    expect(banner('live', state({ link: 'off' }), now, now)?.text).toMatch(/switched off/);
    expect(banner('live', state({ link: 'waiting' }), now, now)?.text).toMatch(/Waiting for Microsoft Flight Simulator/);
    expect(banner('live', state({ flying: false }), now, now)?.text).toMatch(/Waiting for the aircraft/);
  });

  it('has the title of the plan, or says there is none', () => {
    expect(titles(plan)).toEqual({ title: 'VIPER 41', subtitle: 'EPLK \u00b7 low level mtr' });
    expect(titles(null).subtitle).toMatch(/No flight plan/);
  });
});
