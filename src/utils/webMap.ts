/**
 * The maths of the moving map on the phone (see src/mobile/mapView.ts): web-mercator tiles, a view that can be turned to the
 * heading of the aircraft, and which tiles cover the screen. Pure, so it can be tested without a screen.
 *
 * A view has a centre (lat, lon), a zoom (a number, not only whole: the tiles are scaled), a bearing (the direction that is
 * drawn up: the heading in heading-up mode, 0 for north-up), the size of the screen and the anchor: the point of the screen
 * where the centre is drawn (the aircraft, in the lower part of the screen so that more of what is ahead is seen).
 */

export const TILE_SIZE = 256;
const MAX_LAT = 85.0511287798;
const toRad = (d: number) => (d * Math.PI) / 180;

export interface MapView {
  lat: number;
  lon: number;
  zoom: number;
  /** Degrees, clockwise from north: the direction drawn up the screen. */
  bearingDeg: number;
  width: number;
  height: number;
  anchorX: number;
  anchorY: number;
}

export type LayerId = 'topo' | 'chart' | 'sat' | 'none';

export interface MapLayer {
  id: LayerId;
  label: string;
  /** Tile address with {z} {x} {y} and {s} (a server letter); empty for no map. */
  url: string;
  servers: string[];
  minZoom: number;
  maxZoom: number;
  attribution: string;
  /** Tinted towards the khaki of the paper, as in the app (see MAP_TINT). */
  tint: boolean;
}

/** The same layers as the map of the desktop app, in the same order, and "no map": the route and the aircraft on a plain chart. */
export const LAYERS: Record<LayerId, MapLayer> = {
  chart: {
    id: 'chart',
    label: 'CHART',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    servers: [''],
    minZoom: 3,
    maxZoom: 17,
    attribution: 'Tiles \u00a9 Esri, HERE, Garmin, OpenStreetMap contributors',
    tint: true,
  },
  sat: {
    id: 'sat',
    label: 'SAT',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    servers: [''],
    minZoom: 3,
    maxZoom: 18,
    attribution: 'Imagery \u00a9 Esri, Maxar, Earthstar Geographics',
    tint: false,
  },
  topo: {
    id: 'topo',
    label: 'TOPO',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    servers: ['a', 'b', 'c'],
    minZoom: 3,
    maxZoom: 17,
    attribution: '\u00a9 OpenStreetMap contributors, SRTM | OpenTopoMap (CC-BY-SA)',
    tint: false,
  },
  none: { id: 'none', label: 'NO MAP', url: '', servers: [''], minZoom: 0, maxZoom: 0, attribution: '', tint: false },
};

export const LAYER_ORDER: LayerId[] = ['chart', 'sat', 'topo', 'none'];

/** The map the page opens on: the chart, as in the app. */
export const DEFAULT_LAYER: LayerId = 'chart';

/** The tint of the chart tiles: the same filters as the map of the app, for a light screen and a dark one (night). */
export const MAP_TINT = {
  light: 'sepia(0.3) saturate(0.7) contrast(0.96) brightness(1.02)',
  dark: 'invert(1) hue-rotate(180deg) brightness(0.74) saturate(0.6) sepia(0.3) contrast(0.95)',
};

export function tileUrl(layer: MapLayer, z: number, x: number, y: number): string {
  if (!layer.url) return '';
  const s = layer.servers[Math.abs(x + y) % layer.servers.length];
  return layer.url.replace('{s}', s).replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
}

const worldSize = (zoom: number) => TILE_SIZE * Math.pow(2, zoom);

/** Position in the world in pixels (at the given zoom), x to the east and y to the south, from the north-west corner. */
export function worldPx(lat: number, lon: number, zoom: number): { x: number; y: number } {
  const size = worldSize(zoom);
  const phi = toRad(Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)));
  return {
    x: ((lon + 180) / 360) * size,
    y: ((1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2) * size,
  };
}

export function worldToLatLon(x: number, y: number, zoom: number): { lat: number; lon: number } {
  const size = worldSize(zoom);
  const n = Math.PI - (2 * Math.PI * y) / size;
  return {
    lat: (180 / Math.PI) * Math.atan(Math.sinh(n)),
    lon: (x / size) * 360 - 180,
  };
}

/** Where a position is on the screen. */
export function project(view: MapView, lat: number, lon: number): { x: number; y: number } {
  const c = worldPx(view.lat, view.lon, view.zoom);
  const p = worldPx(lat, lon, view.zoom);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  const b = toRad(view.bearingDeg);
  return {
    x: view.anchorX + dx * Math.cos(b) + dy * Math.sin(b),
    y: view.anchorY - dx * Math.sin(b) + dy * Math.cos(b),
  };
}

/** The position that is at a point of the screen. */
export function unproject(view: MapView, sx: number, sy: number): { lat: number; lon: number } {
  const c = worldPx(view.lat, view.lon, view.zoom);
  const b = toRad(view.bearingDeg);
  const ax = sx - view.anchorX;
  const ay = sy - view.anchorY;
  return worldToLatLon(c.x + ax * Math.cos(b) - ay * Math.sin(b), c.y + ax * Math.sin(b) + ay * Math.cos(b), view.zoom);
}

export interface TileRef {
  z: number;
  /** As asked for (can be outside the world when the map is turned near its edge) and as the server knows it. */
  x: number;
  y: number;
  wrapX: number;
  key: string;
}

/** The tile zoom for a view: the nearest whole zoom the layer has. */
export function tileZoom(view: MapView, layer: MapLayer): number {
  return Math.max(layer.minZoom, Math.min(layer.maxZoom, Math.round(view.zoom)));
}

/** The tiles that cover the screen, whatever the bearing, at most `limit` (the nearest to the anchor first). */
export function visibleTiles(view: MapView, layer: MapLayer, limit = 90): TileRef[] {
  if (!layer.url) return [];
  const z = tileZoom(view, layer);
  const scale = Math.pow(2, z - view.zoom) / TILE_SIZE;
  const c = worldPx(view.lat, view.lon, view.zoom);
  const b = toRad(view.bearingDeg);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [sx, sy] of [[0, 0], [view.width, 0], [0, view.height], [view.width, view.height]]) {
    const ax = sx - view.anchorX;
    const ay = sy - view.anchorY;
    const wx = (c.x + ax * Math.cos(b) - ay * Math.sin(b)) * scale;
    const wy = (c.y + ax * Math.sin(b) + ay * Math.cos(b)) * scale;
    minX = Math.min(minX, wx);
    maxX = Math.max(maxX, wx);
    minY = Math.min(minY, wy);
    maxY = Math.max(maxY, wy);
  }
  const n = Math.pow(2, z);
  const tiles: TileRef[] = [];
  for (let ty = Math.max(0, Math.floor(minY)); ty <= Math.min(n - 1, Math.floor(maxY)); ty++) {
    for (let tx = Math.floor(minX); tx <= Math.floor(maxX); tx++) {
      const wrapX = ((tx % n) + n) % n;
      tiles.push({ z, x: tx, y: ty, wrapX, key: `${layer.id}/${z}/${wrapX}/${ty}` });
    }
  }
  // Nearest the centre of the screen first: they are the ones to load first, and the ones kept if there are too many
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  tiles.sort((p, q) => Math.hypot(p.x + 0.5 - cx, p.y + 0.5 - cy) - Math.hypot(q.x + 0.5 - cx, q.y + 0.5 - cy));
  return tiles.slice(0, limit);
}

/**
 * The transform that draws a tile (its 256 by 256 pixels) in place: [a, b, c, d, e, f] for the canvas, as in
 * context.setTransform(a, b, c, d, e, f).
 */
export function tileTransform(view: MapView, tile: TileRef): [number, number, number, number, number, number] {
  const s = Math.pow(2, view.zoom - tile.z);
  const c = worldPx(view.lat, view.lon, view.zoom);
  const ox = tile.x * TILE_SIZE * s - c.x;
  const oy = tile.y * TILE_SIZE * s - c.y;
  const b = toRad(view.bearingDeg);
  const cos = Math.cos(b);
  const sin = Math.sin(b);
  return [s * cos, -s * sin, s * sin, s * cos, view.anchorX + ox * cos + oy * sin, view.anchorY - ox * sin + oy * cos];
}

/** Metres on the ground that one pixel of the screen stands for. */
export function metersPerPixel(lat: number, zoom: number): number {
  return (156543.03392 * Math.cos(toRad(lat))) / Math.pow(2, zoom);
}

/** A round length (1, 2 or 5 times a power of ten, in metres) that is about `targetPx` pixels long, and its length in pixels. */
export function niceScale(metersPerPx: number, targetPx = 90): { meters: number; px: number } {
  const raw = metersPerPx * targetPx;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / pow;
  const meters = (norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10) * pow;
  return { meters, px: meters / metersPerPx };
}

/** The zoom that shows about `radiusNm` NM from the anchor to the nearest edge of the screen. */
export function zoomForRadius(lat: number, radiusNm: number, pixels: number): number {
  const meters = radiusNm * 1852;
  return Math.log2((156543.03392 * Math.cos(toRad(lat)) * pixels) / meters);
}
