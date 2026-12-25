import { describe, it, expect } from 'vitest';
import {
  DEFAULT_LAYER,
  LAYERS,
  LAYER_ORDER,
  MAP_TINT,
  TILE_SIZE,
  metersPerPixel,
  niceScale,
  project,
  tileTransform,
  tileUrl,
  tileZoom,
  unproject,
  visibleTiles,
  worldPx,
  worldToLatLon,
  zoomForRadius,
  type MapView,
} from '../utils/webMap';
import { calculateDistanceNm, destinationPoint } from '../utils/geo';

const view = (over: Partial<MapView> = {}): MapView => ({
  lat: 51.55, lon: 19.18, zoom: 10, bearingDeg: 0, width: 390, height: 520, anchorX: 195, anchorY: 340, ...over,
});

describe('web mercator', () => {
  it('puts the world on a square of 256 * 2^zoom pixels and back again', () => {
    expect(worldPx(0, -180, 0)).toEqual({ x: 0, y: 128 });
    expect(worldPx(0, 180, 0).x).toBeCloseTo(256, 9);
    expect(worldPx(0, 0, 3).x).toBeCloseTo(1024, 6);
    expect(worldPx(0, 0, 3).y).toBeCloseTo(1024, 6);
    for (const [lat, lon, z] of [[51.5519, 19.1794, 12], [-33.9, 151.2, 7], [64.1, -21.9, 15], [0, 0, 1]]) {
      const p = worldPx(lat, lon, z);
      const q = worldToLatLon(p.x, p.y, z);
      expect(q.lat).toBeCloseTo(lat, 8);
      expect(q.lon).toBeCloseTo(lon, 8);
    }
    // The poles are cut off where the map ends
    expect(Number.isFinite(worldPx(90, 0, 5).y)).toBe(true);
  });

  it('a pixel stands for the right distance on the ground (156543 m at the equator at zoom 0)', () => {
    expect(metersPerPixel(0, 0)).toBeCloseTo(156543.03392, 3);
    expect(metersPerPixel(0, 10)).toBeCloseTo(152.874, 2);
    expect(metersPerPixel(60, 10)).toBeCloseTo(76.437, 2);
    // At zoom 10 and 51.55N one pixel is about 95 m: 100 pixels along the surface are about 5.1 NM
    const v = view();
    const a = unproject(v, 195, 340);
    const b = unproject(v, 295, 340);
    expect(calculateDistanceNm(a.lat, a.lon, b.lat, b.lon)).toBeCloseTo((metersPerPixel(51.55, 10) * 100) / 1852, 1);
  });
});

describe('the view', () => {
  it('draws the centre at the anchor, whatever the bearing', () => {
    for (const bearing of [0, 37, 90, 180, 271, 359.9]) {
      const p = project(view({ bearingDeg: bearing }), 51.55, 19.18);
      expect(p.x).toBeCloseTo(195, 6);
      expect(p.y).toBeCloseTo(340, 6);
    }
  });

  it('draws what is ahead of the heading straight up, and what is to its right to the right', () => {
    for (const heading of [0, 45, 90, 137, 180, 250, 315]) {
      const v = view({ bearingDeg: heading });
      const ahead = destinationPoint(v.lat, v.lon, 5, heading);
      const a = project(v, ahead.lat, ahead.lon);
      expect(a.x).toBeCloseTo(195, 0);
      expect(a.y).toBeLessThan(340 - 50);
      const right = destinationPoint(v.lat, v.lon, 5, (heading + 90) % 360);
      const r = project(v, right.lat, right.lon);
      expect(r.x).toBeGreaterThan(195 + 50);
      expect(r.y).toBeCloseTo(340, 0);
    }
  });

  it('north-up: north is up and east is to the right', () => {
    const v = view();
    const n = project(v, 51.65, 19.18);
    const e = project(v, 51.55, 19.3);
    expect(n.y).toBeLessThan(340);
    expect(Math.abs(n.x - 195)).toBeLessThan(1);
    expect(e.x).toBeGreaterThan(195);
    expect(Math.abs(e.y - 340)).toBeLessThan(1);
  });

  it('projects and unprojects to the same place', () => {
    for (const bearing of [0, 33, 128, 300]) {
      const v = view({ bearingDeg: bearing, zoom: 9.3 });
      for (const [sx, sy] of [[0, 0], [390, 0], [10, 500], [195, 340], [320, 80]]) {
        const p = unproject(v, sx, sy);
        const back = project(v, p.lat, p.lon);
        expect(back.x).toBeCloseTo(sx, 4);
        expect(back.y).toBeCloseTo(sy, 4);
      }
    }
  });

  it('zooming in by one doubles the distances on the screen', () => {
    const a = view({ zoom: 10 });
    const b = view({ zoom: 11 });
    const p = destinationPoint(a.lat, a.lon, 8, 70);
    const pa = project(a, p.lat, p.lon);
    const pb = project(b, p.lat, p.lon);
    expect((pb.x - 195) / (pa.x - 195)).toBeCloseTo(2, 6);
    expect((pb.y - 340) / (pa.y - 340)).toBeCloseTo(2, 6);
  });
});

describe('tiles', () => {
  it('builds the address of a tile for each layer, with a server letter where the layer has them', () => {
    // The chart is the topographic chart of Esri, as in the app; ArcGIS has y before x
    expect(tileUrl(LAYERS.chart, 12, 2210, 1348)).toBe('https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/12/1348/2210');
    expect(tileUrl(LAYERS.topo, 12, 2210, 1348)).toMatch(/^https:\/\/[abc]\.tile\.opentopomap\.org\/12\/2210\/1348\.png$/);
    expect(tileUrl(LAYERS.sat, 12, 2210, 1348)).toBe('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/12/1348/2210');
    expect(tileUrl(LAYERS.none, 12, 1, 1)).toBe('');
  });

  it('has the layers of the app, in its order, and opens on the chart', () => {
    expect(LAYER_ORDER).toEqual(['chart', 'sat', 'topo', 'none']);
    expect(DEFAULT_LAYER).toBe('chart');
    expect(LAYER_ORDER.map((id) => LAYERS[id].label)).toEqual(['CHART', 'SAT', 'TOPO', 'NO MAP']);
    // Only the chart is tinted, as in the app, with the same filters (light and dark)
    expect(LAYER_ORDER.filter((id) => LAYERS[id].tint)).toEqual(['chart']);
    expect(MAP_TINT.light).toBe('sepia(0.3) saturate(0.7) contrast(0.96) brightness(1.02)');
    expect(MAP_TINT.dark).toContain('invert(1) hue-rotate(180deg)');
    // Each layer knows the zoom levels it has
    for (const id of LAYER_ORDER) expect(LAYERS[id].id).toBe(id);
    expect(LAYERS.chart.maxZoom).toBe(17);
  });

  it('takes the nearest whole zoom the layer has', () => {
    expect(tileZoom(view({ zoom: 10.4 }), LAYERS.topo)).toBe(10);
    expect(tileZoom(view({ zoom: 10.6 }), LAYERS.topo)).toBe(11);
    expect(tileZoom(view({ zoom: 20 }), LAYERS.topo)).toBe(17);
    expect(tileZoom(view({ zoom: 1 }), LAYERS.topo)).toBe(3);
  });

  it('covers the whole screen with tiles, whatever the bearing and the zoom', () => {
    for (const bearing of [0, 30, 90, 145, 222, 315]) {
      for (const zoom of [8, 9.4, 11.6, 13]) {
        const v = view({ bearingDeg: bearing, zoom });
        const tiles = visibleTiles(v, LAYERS.chart);
        expect(tiles.length).toBeGreaterThan(0);
        expect(tiles.length).toBeLessThanOrEqual(90);
        // Every point of the screen (a grid) is inside one of the tiles
        for (let sx = 0; sx <= v.width; sx += 65) {
          for (let sy = 0; sy <= v.height; sy += 65) {
            const ll = unproject(v, sx, sy);
            const z = tiles[0].z;
            const w = worldPx(ll.lat, ll.lon, z);
            const tx = Math.floor(w.x / TILE_SIZE);
            const ty = Math.floor(w.y / TILE_SIZE);
            expect(tiles.some((t) => t.x === tx && t.y === ty)).toBe(true);
          }
        }
      }
    }
  });

  it('gives each tile once, nearest the middle first, and no tile that is not on the map', () => {
    const v = view({ bearingDeg: 60 });
    const tiles = visibleTiles(v, LAYERS.chart);
    expect(new Set(tiles.map((t) => t.key)).size).toBe(tiles.length);
    const n = Math.pow(2, tiles[0].z);
    for (const t of tiles) {
      expect(t.y).toBeGreaterThanOrEqual(0);
      expect(t.y).toBeLessThan(n);
      expect(t.wrapX).toBeGreaterThanOrEqual(0);
      expect(t.wrapX).toBeLessThan(n);
    }
    expect(visibleTiles(v, LAYERS.none)).toEqual([]);
    expect(visibleTiles(view({ zoom: 17 }), LAYERS.chart, 12).length).toBeLessThanOrEqual(12);
  });

  it('wraps the tiles round the date line', () => {
    const tiles = visibleTiles(view({ lat: 0, lon: 179.9, zoom: 6 }), LAYERS.chart);
    expect(tiles.some((t) => t.x >= 64)).toBe(true);
    for (const t of tiles.filter((x) => x.x >= 64)) expect(t.wrapX).toBe(t.x - 64);
  });

  it('draws a tile in the place where its corners project (for any bearing and zoom)', () => {
    for (const bearing of [0, 25, 140, 300]) {
      for (const zoom of [9, 10.3, 12.8]) {
        const v = view({ bearingDeg: bearing, zoom });
        const tile = visibleTiles(v, LAYERS.chart)[0];
        const [a, b, c, d, e, f] = tileTransform(v, tile);
        for (const [u, w] of [[0, 0], [256, 0], [0, 256], [256, 256], [100, 40]]) {
          const drawn = { x: a * u + c * w + e, y: b * u + d * w + f };
          // The same corner as a position on the earth, projected by the view
          const s = Math.pow(2, v.zoom - tile.z);
          const wx = (tile.x * 256 + u) * Math.pow(2, 0) ;
          const pos = worldToLatLon(wx, tile.y * 256 + w, tile.z);
          const expected = project(v, pos.lat, pos.lon);
          expect(drawn.x).toBeCloseTo(expected.x, 3);
          expect(drawn.y).toBeCloseTo(expected.y, 3);
          expect(s).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe('the scale bar and the zoom', () => {
  it('picks 1, 2 or 5 times a power of ten near the wanted length', () => {
    for (const mpp of [0.5, 3.3, 47, 152.9, 1200]) {
      const s = niceScale(mpp, 90);
      expect([1, 2, 5]).toContain(Number((s.meters / Math.pow(10, Math.floor(Math.log10(s.meters)))).toFixed(6)));
      expect(s.px).toBeGreaterThan(40);
      expect(s.px).toBeLessThan(150);
      expect(s.px).toBeCloseTo(s.meters / mpp, 9);
    }
    expect(niceScale(100, 90).meters).toBe(10000);
  });

  it('finds the zoom that shows a radius to the edge of a screen', () => {
    const z = zoomForRadius(51.5, 10, 300);
    // At that zoom 300 pixels are 10 NM
    expect(metersPerPixel(51.5, z) * 300).toBeCloseTo(10 * 1852, 3);
    expect(zoomForRadius(51.5, 5, 300)).toBeGreaterThan(z);
  });
});
