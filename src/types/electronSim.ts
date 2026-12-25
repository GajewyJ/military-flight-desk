export interface SaveDialogResult {
  success?: boolean;
  canceled?: boolean;
  filePath?: string;
  filename?: string;
  error?: string;
}

/** One reading of the user's aircraft from the simulator (see electron/simLink.cjs). */
export interface SimSample {
  lat: number;
  lon: number;
  /** Altitude above mean sea level (ft). */
  altMslFt: number;
  /** Height above the ground (ft), the radar altitude. */
  aglFt: number;
  headingTrueDeg: number;
  groundSpeedKts: number;
  iasKts: number;
  vsFpm: number;
  onGround: boolean;
  /** Time of the reading (ms since 1970). */
  t: number;
}

/** off: switched off; waiting: switched on, the simulator is not running yet; unavailable: not part of this build. */
export type SimLinkState = 'off' | 'waiting' | 'connected' | 'unavailable';

export interface SimLinkStatus {
  status: SimLinkState;
  detail: string;
}

export interface SimLinkAPI {
  setEnabled: (on: boolean) => Promise<SimLinkStatus>;
  getStatus: () => Promise<SimLinkStatus>;
  /** Returns a function that stops listening. */
  onSample: (callback: (sample: SimSample) => void) => () => void;
  onStatus: (callback: (status: SimLinkStatus) => void) => () => void;
}

/** The mobile page for a phone (see electron/mobileServer.cjs). */
export interface MobileStatus {
  running: boolean;
  port: number;
  /** Phones connected now. */
  clients: number;
  addresses: Array<{ address: string; name: string }>;
  /** The key that is part of the address. */
  token: string;
  /** The address to open on the phone, one for each network address of the PC. */
  urls: Array<{ address: string; name: string; url: string }>;
}

export type MobileResult = { ok: true; status: MobileStatus } | { ok: false; error: string };

export interface MobileAPI {
  start: () => Promise<MobileResult>;
  stop: () => Promise<MobileResult>;
  status: () => Promise<MobileResult>;
  newKey: () => Promise<MobileResult>;
  publishPlan: (plan: unknown) => void;
  publishState: (state: unknown) => void;
  onStatus: (callback: (status: MobileStatus) => void) => () => void;
}

/** What is kept in the library: saved missions and the history of flown flights. */
export type LibraryKind = 'missions' | 'flights';

export interface LibraryEntry {
  id: string;
  meta: Record<string, unknown>;
}

export type LibraryResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export interface LibraryAPI {
  list: (kind: LibraryKind) => Promise<LibraryResult<{ items: LibraryEntry[] }>>;
  read: (kind: LibraryKind, id: string) => Promise<LibraryResult<{ data: unknown }>>;
  write: (kind: LibraryKind, id: string, meta: Record<string, unknown>, data: unknown) => Promise<LibraryResult>;
  remove: (kind: LibraryKind, id: string) => Promise<LibraryResult>;
}

export interface ElectronSimAPI {
  isElectron: boolean;
  saveFileDialog: (
    defaultFilename: string,
    content: string,
    extension?: string,
    filterName?: string
  ) => Promise<SaveDialogResult>;
  savePdfDialog: (
    defaultFilename: string,
    pdfBase64: string
  ) => Promise<SaveDialogResult>;
  showItemInFolder: (filePath: string) => Promise<{ success: boolean; error?: string }>;
  /** Missing in builds without the live simulator link. */
  simLink?: SimLinkAPI;
  /** Missing in builds without the library. */
  library?: LibraryAPI;
  /** Missing in builds without the mobile page. */
  mobile?: MobileAPI;
}

declare global {
  interface Window {
    electronSim?: ElectronSimAPI;
  }
}
