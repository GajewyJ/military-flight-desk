import './mobile.css';
import type { MobilePlan, MobileState } from '../utils/mobileData';
import { LAYERS, LAYER_ORDER, type LayerId } from '../utils/webMap';
import { MapView } from './mapView';
import { DEFAULT_UNITS, banner, nextCards, statCells, titles, type Connection } from './viewModel';

/**
 * The mobile page: opened on a phone from the QR code of the app. It connects to the app on the PC, gets the route and then
 * the live snapshots, and shows a moving map (heading up), the numbers and the next three waypoints. Read-only: it sends
 * nothing back. All the figures come from the app; this page only writes them out.
 */

const params = new URLSearchParams(location.search);
const key = params.get('k') ?? sessionStorage.getItem('mfd.key') ?? '';
if (key) sessionStorage.setItem('mfd.key', key);

const app = document.getElementById('app') as HTMLElement;

if (!key) {
  app.innerHTML = '<div class="gate"><h1>MFD Mobile</h1><p>Open this page from the QR code (or the address) shown in the app on your PC: Mobile button, top bar.</p></div>';
} else {
  start();
}

function start() {
  app.innerHTML = `
    <main class="app">
      <header class="bar">
        <span id="dot" class="dot dot-wait" aria-hidden="true"></span>
        <div class="titles"><b id="title">MFD Mobile</b><small id="subtitle"></small></div>
        <span id="clock" class="clock"></span>
      </header>
      <section class="stats" id="stats" aria-label="Flight data"></section>
      <div class="alert" id="alert" role="status" aria-live="polite"></div>
      <section class="mapbox">
        <canvas id="tiles" aria-hidden="true"></canvas>
        <canvas id="map" aria-label="Moving map"></canvas>
        <div class="map-buttons">
          <button id="btn-orient" type="button">HDG UP</button>
          <button id="btn-layer" type="button">CHART</button>
          <button id="btn-zoom-in" type="button" aria-label="Zoom in">+</button>
          <button id="btn-zoom-out" type="button" aria-label="Zoom out">&minus;</button>
          <button id="btn-recenter" type="button" class="hidden">RECENTRE</button>
        </div>
        <div class="map-note hidden" id="map-note"></div>
        <div class="banner hidden" id="banner" role="status"></div>
      </section>
      <section class="next" id="next" aria-label="Next waypoints"></section>
    </main>`;

  const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const dot = el('dot');
  const alertBox = el('alert');
  const bannerBox = el('banner');
  const note = el('map-note');
  const btnOrient = el<HTMLButtonElement>('btn-orient');
  const btnLayer = el<HTMLButtonElement>('btn-layer');
  const btnRecenter = el<HTMLButtonElement>('btn-recenter');

  let plan: MobilePlan | null = null;
  let state: MobileState | null = null;
  let receivedAt = 0;
  let connection: Connection = 'connecting';

  const map = new MapView(el<HTMLCanvasElement>('tiles'), el<HTMLCanvasElement>('map'), () => renderControls());
  map.start();
  const resize = () => map.resize();
  window.addEventListener('resize', resize);
  new ResizeObserver(resize).observe(el('map'));

  // ----- the connection -----------------------------------------------------------------------------------------------
  let source: EventSource | null = null;
  let retry = 0;

  function connect() {
    window.clearTimeout(retry);
    source?.close();
    const es = new EventSource(`api/stream?k=${encodeURIComponent(key)}`);
    source = es;
    es.addEventListener('open', () => {
      connection = 'live';
      render();
    });
    es.addEventListener('plan', (e) => {
      try {
        plan = JSON.parse((e as MessageEvent).data) as MobilePlan;
        map.setPlan(plan);
        render();
      } catch {
        /* a damaged message is skipped */
      }
    });
    es.addEventListener('state', (e) => {
      try {
        state = JSON.parse((e as MessageEvent).data) as MobileState;
        receivedAt = Date.now();
        map.setState(state);
        render();
      } catch {
        /* a damaged message is skipped */
      }
    });
    es.onerror = () => {
      connection = 'lost';
      render();
      // The browser tries again by itself unless the answer was an error (a key that is not valid): find out which it is
      if (es.readyState === EventSource.CLOSED) {
        es.close();
        fetch(`api/plan?k=${encodeURIComponent(key)}`)
          .then((r) => {
            if (r.status === 403) {
              connection = 'denied';
              render();
            } else {
              retry = window.setTimeout(connect, 3000);
            }
          })
          .catch(() => {
            retry = window.setTimeout(connect, 3000);
          });
      }
    };
  }

  // ----- buttons ------------------------------------------------------------------------------------------------------
  btnOrient.addEventListener('click', () => map.setHeadingUp(!map.isHeadingUp()));
  btnLayer.addEventListener('click', () => {
    const next = LAYER_ORDER[(LAYER_ORDER.indexOf(map.getLayer()) + 1) % LAYER_ORDER.length] as LayerId;
    map.setLayer(next);
    try {
      localStorage.setItem('mfd.layer', next);
    } catch {
      /* not remembered */
    }
  });
  el('btn-zoom-in').addEventListener('click', () => map.zoomBy(0.5));
  el('btn-zoom-out').addEventListener('click', () => map.zoomBy(-0.5));
  btnRecenter.addEventListener('click', () => map.recenter());
  try {
    const saved = localStorage.getItem('mfd.layer') as LayerId | null;
    if (saved && saved in LAYERS) map.setLayer(saved);
  } catch {
    /* no storage */
  }

  // ----- the page -----------------------------------------------------------------------------------------------------
  function renderControls() {
    btnOrient.textContent = map.isHeadingUp() ? 'HDG UP' : 'N UP';
    btnLayer.textContent = LAYERS[map.getLayer()].label;
    btnRecenter.classList.toggle('hidden', map.isFollowing());
    const m = map.status().mode;
    note.classList.toggle('hidden', m !== 'chart-offline');
    note.textContent = m === 'chart-offline' ? 'MAP TILES NOT REACHABLE: plain chart. Trying again...' : '';
  }

  function render() {
    const units = plan?.units ?? DEFAULT_UNITS;
    const t = titles(plan);
    el('title').textContent = t.title;
    el('subtitle').textContent = t.subtitle;

    const b = banner(connection, state, Date.now(), receivedAt);
    dot.className = `dot ${connection === 'live' && !b ? 'dot-live' : b?.level === 'error' ? 'dot-bad' : 'dot-wait'}`;
    bannerBox.classList.toggle('hidden', !b);
    bannerBox.textContent = b?.text ?? '';
    bannerBox.classList.toggle('error', b?.level === 'error');

    // The numbers
    const stats = el('stats');
    const cells = statCells(state, units);
    if (stats.childElementCount !== cells.length) {
      stats.innerHTML = cells
        .map((c) => `<div class="cell" id="cell-${c.id}"><small>${c.label}</small><b></b><i></i></div>`)
        .join('');
    }
    for (const c of cells) {
      const cell = document.getElementById(`cell-${c.id}`) as HTMLElement;
      (cell.querySelector('b') as HTMLElement).textContent = c.value;
      (cell.querySelector('i') as HTMLElement).textContent = c.unit;
      cell.dataset.tone = c.tone;
    }

    // The last alert that was spoken, as text
    alertBox.textContent = state?.alert ?? '';
    alertBox.classList.toggle('hidden', !state?.alert);

    // The next waypoints
    const next = el('next');
    if (state?.routeComplete) {
      next.innerHTML = '<div class="complete"><b>ROUTE COMPLETE</b><span>Fly the landing circuit</span></div>';
    } else {
      const cards = nextCards(state, units);
      next.innerHTML = cards.length
        ? cards
            .map(
              (c) => `
        <article class="card${c.isFirst ? ' first' : ''}">
          <div class="name"><b></b><small>${c.kind === 'arrival' ? 'ARRIVAL' : c.kind === 'ip' ? 'IP' : ''}</small></div>
          <div class="dist"><b>${c.dist}</b><i>${c.distUnit}</i></div>
          <div class="rows">
            <span>ETE <b>${c.ete}</b></span>
            <span>CRS <b>${c.course}&deg;</b></span>
            <span>${c.after ? `THEN <b>${c.after}&deg;</b>` : ''}</span>
            <span>ALT <b>${c.alt}</b> ${c.altUnit}</span>
          </div>
        </article>`
            )
            .join('')
        : '<div class="complete"><span>No waypoints ahead</span></div>';
      // Names are put in as text, whatever they contain
      next.querySelectorAll<HTMLElement>('.card .name b').forEach((n, i) => (n.textContent = cards[i].name));
    }
    renderControls();
  }

  setInterval(() => {
    el('clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    render();
  }, 1000);

  // Keep the screen awake where the browser allows it (needs a secure page; over plain HTTP most browsers do not)
  const wake = async () => {
    try {
      const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<unknown> } };
      await nav.wakeLock?.request('screen');
    } catch {
      /* not allowed here */
    }
  };
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void wake();
  });
  void wake();

  render();
  connect();
}
