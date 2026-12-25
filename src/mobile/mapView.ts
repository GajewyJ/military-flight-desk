import type { MobilePlan, MobileState } from '../utils/mobileData';
import { destinationPoint } from '../utils/geo';
import { unitLabels, type Units } from '../utils/units';
import {
  DEFAULT_LAYER,
  LAYERS,
  MAP_TINT,
  TILE_SIZE,
  metersPerPixel,
  niceScale,
  project,
  tileTransform,
  tileUrl,
  unproject,
  visibleTiles,
  worldPx,
  worldToLatLon,
  zoomForRadius,
  type LayerId,
  type MapView as View,
} from '../utils/webMap';

/**
 * The moving map of the mobile page: two canvases on top of each other, one that draws the map tiles (when the phone has
 * internet; the chart is tinted like in the app, which is why the tiles have a canvas of their own) and one on top with the route,
 * the fixes and the aircraft, turned so that the heading of the aircraft is up (or north up, by choice). Without internet, or with the map
 * switched off, it draws the same on a plain chart with range rings: the route and the aircraft are what matters.
 * No library: the maths is in utils/webMap.ts (tested), this file only draws.
 */

const COLORS = {
  background: '#0c110e',
  grid: 'rgba(160, 190, 160, 0.16)',
  ring: 'rgba(160, 190, 160, 0.28)',
  text: '#d7e3d4',
  textDim: '#8fa08c',
  route: '#ff7a2f',
  routeCasing: 'rgba(8, 10, 8, 0.85)',
  circuit: 'rgba(255, 190, 140, 0.75)',
  passed: '#7b6a5c',
  next: '#ffffff',
  fix: '#ffd9bf',
  arrival: '#58d68d',
  airfield: '#9ad1ff',
  aircraft: '#ffffff',
  aircraftEdge: '#0c110e',
};

const MAX_CACHE = 320;
const TILES_OFFLINE_AFTER_FAILS = 6;
const TILES_RETRY_MS = 15000;
const MAX_EXTRAPOLATE_S = 2.5;

type TileState = { img: HTMLImageElement; ok: boolean; failed: boolean; at: number };

export interface MapStatus {
  /** What the map shows: the tiles of a layer, or the plain chart (no map chosen, or no internet). */
  mode: 'tiles' | 'chart-offline' | 'chart';
}

const clampLat = (lat: number) => Math.max(-85, Math.min(85, lat));
const angleDiff = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;

export class MapView {
  /** The canvas on top: route, fixes, aircraft, scale. */
  private ctx: CanvasRenderingContext2D;
  /** The canvas below: the map tiles, or the plain chart. */
  private bg: CanvasRenderingContext2D;
  private dpr = 1;
  private width = 300;
  private height = 300;
  private plan: MobilePlan | null = null;
  private state: MobileState | null = null;
  private receivedAt = 0;
  private lat = 51.5;
  private lon = 19.2;
  private hdg = 0;
  private zoom = 10;
  private userZoomed = false;
  private following = true;
  private headingUp = true;
  private layer: LayerId = DEFAULT_LAYER;
  private tiles = new Map<string, TileState>();
  private failsInRow = 0;
  private offlineSince = 0;
  private lastFrame = 0;
  private raf = 0;
  private running = false;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinchDistance = 0;
  private units: Units = { altitude: 'ft', speed: 'kt', distance: 'nm', pressure: 'inhg' };

  constructor(private tileCanvas: HTMLCanvasElement, private canvas: HTMLCanvasElement, private onChange: () => void = () => {}) {
    const ctx = canvas.getContext('2d');
    const bg = tileCanvas.getContext('2d');
    if (!ctx || !bg) throw new Error('No canvas');
    this.ctx = ctx;
    this.bg = bg;
    this.attachPointer();
    this.resize();
  }

  // ----- what the page tells it ---------------------------------------------------------------------------------------

  setPlan(plan: MobilePlan | null) {
    this.plan = plan;
    if (plan) {
      this.units = plan.units;
      // Before there is an aircraft the map shows the airfield
      if (!this.state?.flying) {
        this.lat = plan.airfield.lat;
        this.lon = plan.airfield.lon;
      }
    }
  }

  setState(state: MobileState) {
    this.state = state;
    if (!state.flying) return;
    const now = performance.now();
    // From the second reading on the heading is smoothed from where it is drawn
    if (!this.receivedAt) this.hdg = state.headingTrue;
    this.receivedAt = now;
    if (!this.userZoomed) this.zoom = this.defaultZoom(state.lat);
  }

  setLayer(id: LayerId) {
    this.layer = id;
    this.failsInRow = 0;
    this.offlineSince = 0;
    this.onChange();
  }

  getLayer(): LayerId {
    return this.layer;
  }

  setHeadingUp(on: boolean) {
    this.headingUp = on;
    this.onChange();
  }

  isHeadingUp(): boolean {
    return this.headingUp;
  }

  isFollowing(): boolean {
    return this.following;
  }

  recenter() {
    this.following = true;
    this.userZoomed = false;
    if (this.state?.flying) this.zoom = this.defaultZoom(this.state.lat);
    this.onChange();
  }

  zoomBy(delta: number) {
    this.zoom = Math.max(4, Math.min(17, this.zoom + delta));
    this.userZoomed = true;
  }

  status(): MapStatus {
    if (this.layer === 'none') return { mode: 'chart' };
    return { mode: this.offlineSince ? 'chart-offline' : 'tiles' };
  }

  // ----- size and loop ------------------------------------------------------------------------------------------------

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(3, window.devicePixelRatio || 1);
    this.width = Math.max(50, Math.round(rect.width));
    this.height = Math.max(50, Math.round(rect.height));
    for (const c of [this.canvas, this.tileCanvas]) {
      c.width = Math.round(this.width * this.dpr);
      c.height = Math.round(this.height * this.dpr);
    }
    if (!this.userZoomed && this.state?.flying) this.zoom = this.defaultZoom(this.state.lat);
  }

  start() {
    if (this.running) return;
    this.running = true;
    const loop = (t: number) => {
      if (!this.running) return;
      // About 20 pictures a second are enough for a map that moves at the speed of an aircraft, and spare the battery
      if (t - this.lastFrame >= 48 && !document.hidden) {
        this.lastFrame = t;
        this.draw(t);
      }
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  // ----- the picture --------------------------------------------------------------------------------------------------

  /** A zoom that shows about 8 NM ahead of the aircraft, in steps of half a zoom level. */
  private defaultZoom(lat: number): number {
    const z = zoomForRadius(lat, 8, this.height * 0.66);
    return Math.max(8, Math.min(14, Math.round(z * 2) / 2));
  }

  private currentView(now: number): { view: View; aircraft: { lat: number; lon: number; hdg: number } | null } {
    const s = this.state;
    let aircraft: { lat: number; lon: number; hdg: number } | null = null;
    if (s?.flying) {
      // Between two readings the aircraft is moved on along its heading at its ground speed, so the map moves smoothly
      const dt = Math.min(MAX_EXTRAPOLATE_S, Math.max(0, (now - this.receivedAt) / 1000));
      const p = s.gsKts > 20 && !s.onGround ? destinationPoint(s.lat, s.lon, (s.gsKts * dt) / 3600, s.headingTrue) : { lat: s.lat, lon: s.lon };
      this.hdg = (this.hdg + angleDiff(this.hdg, s.headingTrue) * 0.25 + 360) % 360;
      aircraft = { lat: p.lat, lon: p.lon, hdg: this.hdg };
      if (this.following) {
        this.lat = p.lat;
        this.lon = p.lon;
      }
    }
    const view: View = {
      lat: clampLat(this.lat),
      lon: this.lon,
      zoom: this.zoom,
      bearingDeg: this.headingUp && aircraft ? aircraft.hdg : 0,
      width: this.width,
      height: this.height,
      anchorX: this.width / 2,
      anchorY: this.following && aircraft ? this.height * 0.68 : this.height / 2,
    };
    return { view, aircraft };
  }

  draw(now: number) {
    const { ctx, bg, dpr } = this;
    const { view, aircraft } = this.currentView(now);
    bg.setTransform(dpr, 0, 0, dpr, 0, 0);
    bg.fillStyle = COLORS.background;
    bg.fillRect(0, 0, this.width, this.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    const layer = LAYERS[this.layer];
    const useTiles = layer.url !== '' && !this.tilesOffline(now);
    if (useTiles) this.drawTiles(view, now);
    else this.drawChart(view, aircraft);
    // The chart is tinted like in the app (a dark version for a phone in dark mode); the route and the aircraft are not
    const dark = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
    this.tileCanvas.style.filter = useTiles && layer.tint ? (dark ? MAP_TINT.dark : MAP_TINT.light) : '';

    this.drawRoute(view);
    this.drawAircraft(view, aircraft);
    this.drawScale(view);
    this.drawNorth(view);
    if (useTiles) this.drawAttribution(layer.attribution);
  }

  private tilesOffline(now: number): boolean {
    if (!this.offlineSince) return false;
    if (now - this.offlineSince > TILES_RETRY_MS) {
      // Time to try again: forget the failures; if the tiles still do not come it falls back again after a few
      this.offlineSince = 0;
      this.failsInRow = 0;
      for (const [key, t] of this.tiles) if (t.failed) this.tiles.delete(key);
      this.onChange();
      return false;
    }
    return true;
  }

  private getTile(layerId: LayerId, z: number, x: number, y: number, key: string, now: number, load: boolean): TileState | null {
    const known = this.tiles.get(key);
    if (known) return known;
    if (!load) return null;
    const url = tileUrl(LAYERS[layerId], z, x, y);
    if (!url) return null;
    const img = new Image();
    const tile: TileState = { img, ok: false, failed: false, at: now };
    img.onload = () => {
      tile.ok = true;
      this.failsInRow = 0;
      if (this.offlineSince) {
        this.offlineSince = 0;
        this.onChange();
      }
    };
    img.onerror = () => {
      tile.failed = true;
      this.failsInRow++;
      if (this.failsInRow >= TILES_OFFLINE_AFTER_FAILS && !this.offlineSince) {
        this.offlineSince = performance.now();
        this.onChange();
      }
    };
    img.src = url;
    this.tiles.set(key, tile);
    // The oldest tiles go when there are too many
    if (this.tiles.size > MAX_CACHE) {
      const oldest = this.tiles.keys().next().value;
      if (oldest !== undefined) this.tiles.delete(oldest);
    }
    return tile;
  }

  private drawTiles(view: View, now: number) {
    const { bg: ctx, dpr } = this;
    const layer = LAYERS[this.layer];
    const tiles = visibleTiles(view, layer);
    for (const t of tiles) {
      const tile = this.getTile(this.layer, t.z, t.wrapX, t.y, t.key, now, true);
      const [a, b, c, d, e, f] = tileTransform(view, t);
      if (tile?.ok) {
        ctx.setTransform(dpr * a, dpr * b, dpr * c, dpr * d, dpr * e, dpr * f);
        // A hair larger than the tile: no seam between tiles when the map is turned
        ctx.drawImage(tile.img, 0, 0, TILE_SIZE, TILE_SIZE, -0.3, -0.3, TILE_SIZE + 0.6, TILE_SIZE + 0.6);
        continue;
      }
      // Not loaded yet: the part of a tile of a coarser zoom that is already there, enlarged
      for (let up = 1; up <= 3 && t.z - up >= layer.minZoom; up++) {
        const pz = t.z - up;
        const px = Math.floor(t.wrapX / 2 ** up);
        const py = Math.floor(t.y / 2 ** up);
        const parent = this.getTile(this.layer, pz, px, py, `${this.layer}/${pz}/${px}/${py}`, now, false);
        if (!parent?.ok) continue;
        const part = TILE_SIZE / 2 ** up;
        const sx = (t.wrapX - px * 2 ** up) * part;
        const sy = (t.y - py * 2 ** up) * part;
        ctx.setTransform(dpr * a, dpr * b, dpr * c, dpr * d, dpr * e, dpr * f);
        ctx.drawImage(parent.img, sx, sy, part, part, -0.3, -0.3, TILE_SIZE + 0.6, TILE_SIZE + 0.6);
        break;
      }
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** The plain chart: a grid of latitude and longitude lines and range rings round the aircraft, in the units of the app. */
  private drawChart(view: View, aircraft: { lat: number; lon: number } | null) {
    const ctx = this.bg;
    ctx.lineWidth = 1;
    // Grid lines every nice number of degrees
    const corners = [unproject(view, 0, 0), unproject(view, this.width, 0), unproject(view, 0, this.height), unproject(view, this.width, this.height)];
    const lats = corners.map((c) => c.lat);
    const lons = corners.map((c) => c.lon);
    const span = Math.max(Math.max(...lats) - Math.min(...lats), Math.max(...lons) - Math.min(...lons));
    const step = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10].find((s) => span / s <= 9) ?? 10;
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath();
    for (let la = Math.floor(Math.min(...lats) / step) * step; la <= Math.max(...lats) + step; la += step) {
      const a = project(view, la, Math.min(...lons) - step);
      const b = project(view, la, Math.max(...lons) + step);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    for (let lo = Math.floor(Math.min(...lons) / step) * step; lo <= Math.max(...lons) + step; lo += step) {
      const a = project(view, Math.min(...lats) - step, lo);
      const b = project(view, Math.max(...lats) + step, lo);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();

    // Range rings round the aircraft (or the middle of the map): 1, 2, 5, 10... in NM or km
    const centre = aircraft ?? { lat: view.lat, lon: view.lon };
    const c = project(view, centre.lat, centre.lon);
    const unitNm = this.units.distance === 'km' ? 1 / 1.852 : 1;
    const nmPerPx = (metersPerPixel(centre.lat, view.zoom) / 1852);
    // A round number of the unit of distance (NM or km) that is about 70 pixels
    const ringStep = niceScale(nmPerPx / unitNm, 70).meters;
    ctx.strokeStyle = COLORS.ring;
    ctx.fillStyle = COLORS.textDim;
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    const maxRadiusPx = Math.hypot(this.width, this.height);
    for (let k = 1; k <= 12; k++) {
      const rPx = (k * ringStep * unitNm) / nmPerPx;
      if (rPx > maxRadiusPx) break;
      ctx.beginPath();
      ctx.arc(c.x, c.y, rPx, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillText(`${Math.round(k * ringStep * 100) / 100} ${unitLabels(this.units).dist}`, c.x, c.y - rPx - 3);
    }
  }

  private drawRoute(view: View) {
    const plan = this.plan;
    if (!plan) return;
    const { ctx } = this;
    const line = (pts: Array<[number, number]>) => {
      ctx.beginPath();
      pts.forEach(([la, lo], i) => {
        const p = project(view, la, lo);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
    };
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // The landing circuit, thin and dashed: it is flown by eye
    if (plan.circuit.length > 1) {
      ctx.setLineDash([6, 6]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = COLORS.circuit;
      line(plan.circuit);
      ctx.setLineDash([]);
    }
    // The route: dark outline first, so it shows on any map
    ctx.lineWidth = 6;
    ctx.strokeStyle = COLORS.routeCasing;
    line(plan.route);
    ctx.lineWidth = 3;
    ctx.strokeStyle = COLORS.route;
    line(plan.route);

    // The fixes: what is passed is grey, the next one is white and named, the main ones are named
    const nextName = this.state?.next[0]?.name;
    const complete = this.state?.routeComplete === true;
    const nextIndex = nextName ? plan.waypoints.findIndex((w) => w.name === nextName) : -1;
    ctx.font = 'bold 11px system-ui, sans-serif';
    ctx.textAlign = 'left';
    plan.waypoints.forEach((w, i) => {
      const p = project(view, w.lat, w.lon);
      if (p.x < -30 || p.y < -30 || p.x > this.width + 30 || p.y > this.height + 30) return;
      const passed = complete || (nextIndex >= 0 && i < nextIndex);
      const isNext = i === nextIndex;
      const r = isNext ? 7 : w.kind === 'turn' ? 3 : 4.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = isNext ? COLORS.next : passed ? COLORS.passed : w.kind === 'arrival' ? COLORS.arrival : w.kind === 'dep' ? COLORS.airfield : COLORS.fix;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = COLORS.aircraftEdge;
      ctx.stroke();
      const named = isNext || w.kind === 'arrival' || w.kind === 'ip' || (w.kind === 'fix' && i > 0 && Math.abs(i - nextIndex) <= 2);
      if (named && w.kind !== 'dep') this.label(w.name, p.x + r + 4, p.y + 4, isNext ? COLORS.next : COLORS.text);
    });

    // The airfield
    const af = project(view, plan.airfield.lat, plan.airfield.lon);
    ctx.beginPath();
    ctx.arc(af.x, af.y, 6, 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = COLORS.airfield;
    ctx.stroke();
    this.label(plan.airfield.ident, af.x + 10, af.y + 4, COLORS.airfield);
  }

  /** Text with a dark outline, readable on any map. */
  private label(text: string, x: number, y: number, color: string) {
    const { ctx } = this;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(8, 10, 8, 0.85)';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  private drawAircraft(view: View, aircraft: { lat: number; lon: number; hdg: number } | null) {
    if (!aircraft) return;
    const { ctx } = this;
    const p = project(view, aircraft.lat, aircraft.lon);
    // In heading-up mode it points up; in north-up mode it points to the heading
    const rot = ((aircraft.hdg - view.bearingDeg) * Math.PI) / 180;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(rot);
    ctx.beginPath();
    ctx.moveTo(0, -15);
    ctx.lineTo(10, 12);
    ctx.lineTo(0, 7);
    ctx.lineTo(-10, 12);
    ctx.closePath();
    ctx.fillStyle = COLORS.aircraft;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = COLORS.aircraftEdge;
    ctx.stroke();
    ctx.restore();
  }

  private drawScale(view: View) {
    const { ctx } = this;
    const mpp = metersPerPixel(view.lat, view.zoom);
    const km = this.units.distance === 'km';
    const unitMeters = km ? 1000 : 1852;
    const s = niceScale(mpp / unitMeters, 90);
    const px = s.px;
    const x = 12;
    const y = this.height - 14;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(8,10,8,0.85)';
    ctx.beginPath();
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x, y);
    ctx.lineTo(x + px, y);
    ctx.lineTo(x + px, y - 4);
    ctx.stroke();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = COLORS.text;
    ctx.stroke();
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'left';
    this.label(`${Math.round(s.meters * 100) / 100} ${km ? 'km' : 'NM'}`, x, y - 8, COLORS.text);
  }

  /** A small compass arrow top left that turns with the map: it always points to the north. */
  private drawNorth(view: View) {
    const { ctx } = this;
    const x = 28;
    const y = 30;
    const b = (-view.bearingDeg * Math.PI) / 180;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(b);
    ctx.beginPath();
    ctx.moveTo(0, -14);
    ctx.lineTo(7, 8);
    ctx.lineTo(0, 3);
    ctx.lineTo(-7, 8);
    ctx.closePath();
    ctx.fillStyle = 'rgba(12,17,14,0.8)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = COLORS.text;
    ctx.stroke();
    ctx.restore();
    ctx.font = 'bold 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    this.label('N', x, y + 24, COLORS.text);
  }

  private drawAttribution(text: string) {
    const { ctx } = this;
    ctx.font = '9px system-ui, sans-serif';
    ctx.textAlign = 'right';
    this.label(text, this.width - 6, this.height - 5, COLORS.textDim);
  }

  // ----- touch --------------------------------------------------------------------------------------------------------

  private attachPointer() {
    const c = this.canvas;
    c.style.touchAction = 'none';
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (this.pointers.size === 2) this.pinchDistance = this.pointerDistance();
    });
    c.addEventListener('pointermove', (e) => {
      const prev = this.pointers.get(e.pointerId);
      if (!prev) return;
      const cur = { x: e.offsetX, y: e.offsetY };
      this.pointers.set(e.pointerId, cur);
      if (this.pointers.size === 1) this.pan(cur.x - prev.x, cur.y - prev.y);
      else if (this.pointers.size === 2) {
        const d = this.pointerDistance();
        if (this.pinchDistance > 0 && d > 0) this.zoomBy(Math.log2(d / this.pinchDistance));
        this.pinchDistance = d;
      }
    });
    const end = (e: PointerEvent) => {
      this.pointers.delete(e.pointerId);
      this.pinchDistance = 0;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoomBy(e.deltaY < 0 ? 0.5 : -0.5);
      },
      { passive: false }
    );
  }

  private pointerDistance(): number {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }

  /** Dragging the map moves it, and stops it following the aircraft until it is recentred. */
  private pan(dx: number, dy: number) {
    const { view } = this.currentView(performance.now());
    const centre = worldPx(view.lat, view.lon, view.zoom);
    const b = (view.bearingDeg * Math.PI) / 180;
    // The screen movement in the world: turn back by the bearing
    const wx = dx * Math.cos(b) - dy * Math.sin(b);
    const wy = dx * Math.sin(b) + dy * Math.cos(b);
    const next = worldToLatLon(centre.x - wx, centre.y - wy, view.zoom);
    if (this.following) {
      this.following = false;
      this.onChange();
    }
    this.lat = clampLat(next.lat);
    this.lon = next.lon;
  }
}
