import { useCallback, useEffect, useRef, useState } from 'react';
import type { GeneratedFlightPlan } from '../types/flightDesk';
import type { MobileStatus } from '../types/electronSim';
import type { Units } from '../utils/units';
import { buildMobilePlan, buildMobileState, type MobileState } from '../utils/mobileData';
import type { LiveFlightView } from './useLiveFlight';

const AUTO_KEY = 'mfd.mobile.auto';
/** The phone gets a snapshot at least this often (ms), even when nothing changed, so it can tell the app is alive. */
const HEARTBEAT_MS = 1000;

function readAuto(): boolean {
  try {
    return window.localStorage.getItem(AUTO_KEY) === '1';
  } catch {
    return false;
  }
}

export interface MobileLink {
  /** False in the browser and in builds without the mobile page. */
  available: boolean;
  status: MobileStatus | null;
  running: boolean;
  busy: boolean;
  error: string | null;
  autoStart: boolean;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  newKey: () => Promise<void>;
  setAutoStart: (on: boolean) => void;
}

function linkOf(live: LiveFlightView | null): MobileState['link'] {
  if (!live || !live.enabled) return 'off';
  return live.status.status === 'connected' ? 'connected' : live.status.status === 'waiting' ? 'waiting' : 'off';
}

/**
 * The mobile page for a phone (Windows app only): starts and stops the server in the main process and, while it runs, hands it
 * the route and, about every second, a snapshot of the flight (the numbers the app has worked out for the live link).
 */
export function useMobileLink(args: { plan: GeneratedFlightPlan | null; live: LiveFlightView | null; units: Units }): MobileLink {
  const { plan, live, units } = args;
  const api = typeof window !== 'undefined' ? window.electronSim?.mobile : undefined;
  const [status, setStatus] = useState<MobileStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [autoStart, setAutoState] = useState<boolean>(readAuto);
  const running = status?.running === true;

  const latest = useRef({ plan, live, units });
  latest.current = { plan, live, units };
  const lastSent = useRef(0);

  const publishState = useCallback(() => {
    if (!api) return;
    const { plan: p, live: l } = latest.current;
    lastSent.current = Date.now();
    api.publishState(
      buildMobileState({
        plan: p,
        sample: l?.enabled ? l.sample : null,
        progress: l?.enabled ? l.progress : null,
        link: linkOf(l),
        alert: l?.lastAlert ?? null,
        voice: !!l && l.voice.available && l.voice.enabled,
        now: Date.now(),
      })
    );
  }, [api]);

  // The status of the server, as the main process reports it
  useEffect(() => {
    if (!api) return;
    const off = api.onStatus((s) => setStatus(s));
    api.status().then((r) => {
      if (r.ok) setStatus(r.status);
    });
    return off;
  }, [api]);

  // The route, when the server runs and whenever the plan or the units change
  useEffect(() => {
    if (!api || !running || !plan) return;
    api.publishPlan(buildMobilePlan(plan, units));
  }, [api, running, plan, units]);

  // A snapshot with every new reading, and a heartbeat in between
  useEffect(() => {
    if (!api || !running) return;
    publishState();
  }, [api, running, publishState, plan, live?.sample, live?.progress, live?.lastAlert, live?.enabled, live?.status.status, live?.voice.enabled]);
  useEffect(() => {
    if (!api || !running) return;
    const id = window.setInterval(() => {
      if (Date.now() - lastSent.current > HEARTBEAT_MS - 100) publishState();
    }, HEARTBEAT_MS);
    return () => window.clearInterval(id);
  }, [api, running, publishState]);

  const call = useCallback(
    async (fn: () => Promise<{ ok: true; status: MobileStatus } | { ok: false; error: string }>) => {
      setBusy(true);
      setError(null);
      try {
        const r = await fn();
        if (r.ok) setStatus(r.status);
        else setError(r.error);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed');
      } finally {
        setBusy(false);
      }
    },
    []
  );

  const start = useCallback(async () => {
    if (api) await call(() => api.start());
  }, [api, call]);
  const stop = useCallback(async () => {
    if (api) await call(() => api.stop());
  }, [api, call]);
  const newKey = useCallback(async () => {
    if (api) await call(() => api.newKey());
  }, [api, call]);

  const setAutoStart = useCallback((on: boolean) => {
    setAutoState(on);
    try {
      window.localStorage.setItem(AUTO_KEY, on ? '1' : '0');
    } catch {
      /* the choice is just not remembered */
    }
  }, []);

  // Started by itself when the pilot chose so
  const autoDone = useRef(false);
  useEffect(() => {
    if (!api || autoDone.current) return;
    autoDone.current = true;
    if (readAuto()) void start();
  }, [api, start]);

  return { available: !!api, status, running, busy, error, autoStart, start, stop, newKey, setAutoStart };
}
