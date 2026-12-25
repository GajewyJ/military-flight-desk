import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { MobileLink } from '../hooks/useMobileLink';
import { qrEncode, qrSvgPath } from '../utils/qr';

interface MobileDialogProps {
  open: boolean;
  onClose: () => void;
  mobile: MobileLink;
}

const small =
  'h-7 px-2.5 bg-panel text-ink border border-rule-strong font-mono text-[11px] font-semibold hover:bg-inset cursor-pointer disabled:opacity-50 disabled:cursor-default';

/**
 * The mobile page: start it, and a phone on the same network opens the address (or scans the QR code) and sees a moving map that
 * turns with the aircraft, the live numbers and the next three waypoints. It only shows; nothing the phone does changes anything.
 */
export const MobileDialog: React.FC<MobileDialogProps> = ({ open, onClose, mobile }) => {
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [choice, setChoice] = useState(0);
  const [copied, setCopied] = useState(false);
  const [sure, setSure] = useState(false);

  const urls = mobile.status?.urls ?? [];
  const current = urls[Math.min(choice, Math.max(0, urls.length - 1))];

  const qr = useMemo(() => {
    if (!current) return null;
    try {
      return qrSvgPath(qrEncode(current.url));
    } catch {
      return null;
    }
  }, [current]);

  useEffect(() => {
    if (!open) return;
    setCopied(false);
    setSure(false);
    const previouslyFocused = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      previouslyFocused?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    if (!sure) return;
    const t = window.setTimeout(() => setSure(false), 3000);
    return () => window.clearTimeout(t);
  }, [sure]);

  if (!open) return null;

  const copy = async () => {
    if (!current) return;
    try {
      await navigator.clipboard.writeText(current.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* the address can be selected and copied by hand */
    }
  };

  return (
    <div
      className="fixed inset-0 z-[1000] flex items-center justify-center p-4 bg-ink/40"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby="mobile-title" className="sheet w-full max-w-lg max-h-[90vh] flex flex-col text-ink">
        <div className="px-3 pt-2 pb-2 border-b-2 border-ink">
          <h2 id="mobile-title" className="cond text-[16px] font-bold">
            Mobile page
          </h2>
          <p className="mt-0.5 text-[11px] text-ink-2">
            A moving map that turns with the aircraft, the live numbers and the next three waypoints, on your phone.
          </p>
        </div>

        <div className="p-3 overflow-y-auto space-y-3 text-[12px]">
          {!mobile.running && (
            <>
              <p className="text-ink-2">
                Start it, then scan the QR code with your phone, or type the address. The phone and this PC must be on the same network
                (the same Wi-Fi). The phone only watches: nothing it does changes the app or the simulator.
              </p>
              <button type="button" onClick={mobile.start} disabled={mobile.busy} className={small}>
                {mobile.busy ? 'STARTING...' : 'START'}
              </button>
              <p className="text-[11px] text-ink-3">
                The first time, Windows asks whether to allow this app on the network: choose <b>Private networks</b> (your home network).
              </p>
            </>
          )}

          {mobile.running && (
            <>
              {urls.length === 0 ? (
                <p className="text-alert">
                  This PC has no network address a phone could use. Connect it to the Wi-Fi or the network of the phone, then stop and start again.
                </p>
              ) : (
                <div className="flex flex-col items-center gap-2">
                  {qr && (
                    <svg
                      viewBox={`0 0 ${qr.size} ${qr.size}`}
                      width={208}
                      height={208}
                      role="img"
                      aria-label="QR code with the address of the mobile page"
                      shapeRendering="crispEdges"
                      className="border border-rule-strong"
                    >
                      <rect width={qr.size} height={qr.size} fill="#fff" />
                      <path d={qr.path} fill="#000" />
                    </svg>
                  )}
                  <div className="w-full">
                    <label className="text-ink-2" htmlFor="mobile-url">
                      Address
                    </label>
                    <div className="flex gap-1 mt-0.5">
                      <input
                        id="mobile-url"
                        readOnly
                        value={current?.url ?? ''}
                        onFocus={(e) => e.currentTarget.select()}
                        className="flex-1 min-w-0 h-7 px-1.5 bg-inset text-ink border border-rule-strong font-mono text-[11px]"
                      />
                      <button type="button" onClick={copy} className={small}>
                        {copied ? 'COPIED' : 'COPY'}
                      </button>
                    </div>
                    {urls.length > 1 && (
                      <div className="mt-1.5">
                        <label className="text-ink-2" htmlFor="mobile-net">
                          Network
                        </label>
                        <select
                          id="mobile-net"
                          value={Math.min(choice, urls.length - 1)}
                          onChange={(e) => setChoice(Number(e.target.value))}
                          className="ml-2 h-7 bg-inset text-ink border border-rule-strong font-mono text-[11px]"
                        >
                          {urls.map((u, i) => (
                            <option key={u.address} value={i}>
                              {u.address} ({u.name})
                            </option>
                          ))}
                        </select>
                        <p className="mt-0.5 text-[11px] text-ink-3">Several networks were found: take the one the phone is on (usually 192.168...).</p>
                      </div>
                    )}
                  </div>
                </div>
              )}

              <p className="font-mono" role="status">
                {mobile.status?.clients ? `${mobile.status.clients} phone${mobile.status.clients > 1 ? 's' : ''} connected` : 'No phone connected yet'}
                {mobile.status ? ` \u00b7 port ${mobile.status.port}` : ''}
              </p>

              <div className="flex flex-wrap gap-1">
                <button type="button" onClick={mobile.stop} disabled={mobile.busy} className={small}>
                  STOP
                </button>
                <button
                  type="button"
                  disabled={mobile.busy}
                  onClick={() => {
                    if (!sure) setSure(true);
                    else {
                      setSure(false);
                      void mobile.newKey();
                    }
                  }}
                  className={small}
                  title="Makes a new key: the old QR code and address stop working and the phones that are connected are dropped"
                >
                  {sure ? 'SURE? PHONES ARE DROPPED' : 'NEW KEY'}
                </button>
              </div>
            </>
          )}

          {mobile.error && <p className="text-alert">{mobile.error}</p>}

          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={mobile.autoStart} onChange={(e) => mobile.setAutoStart(e.target.checked)} />
            <span>Start the mobile page when the app starts</span>
          </label>

          <ul className="text-[11px] text-ink-3 list-disc pl-4 space-y-0.5">
            <li>The map needs internet on the phone. Without it, the page shows a plain chart with range rings; the route and the aircraft stay.</li>
            <li>Nothing leaves your network, and the address has a secret key: only the QR code or the full address opens the page.</li>
            <li>If the page does not open: both on the same Wi-Fi? Guest networks often keep devices apart. Does the firewall allow the app on private networks?</li>
            <li>Set the phone not to switch the screen off while you fly: pages cannot keep it on over a plain address.</li>
          </ul>
        </div>

        <div className="flex items-center justify-end p-2 border-t-2 border-ink">
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="h-7 px-3 bg-ink text-on-ink border border-rule-strong font-mono text-[11px] font-semibold cursor-pointer"
          >
            CLOSE
          </button>
        </div>
      </div>
    </div>
  );
};
