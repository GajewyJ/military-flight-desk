export interface MobileAddress {
  address: string;
  name: string;
}

export interface MobileStatus {
  running: boolean;
  port: number;
  clients: number;
  addresses: MobileAddress[];
  token: string;
  urls: Array<MobileAddress & { url: string }>;
}

export interface MobileServerOptions {
  http: any;
  fs: any;
  path: any;
  os: any;
  staticDir: string;
  loadToken?: () => string | null | undefined;
  saveToken?: (token: string) => void;
  onChange?: (status: MobileStatus) => void;
  log?: (message: string) => void;
}

export interface MobileServer {
  start(options?: { port?: number; host?: string }): Promise<MobileStatus>;
  stop(): Promise<MobileStatus>;
  status(): MobileStatus;
  newToken(): MobileStatus;
  setPlan(plan: unknown): boolean;
  setState(state: unknown): boolean;
}

export function createMobileServer(opts: MobileServerOptions): MobileServer;
export function rankAddresses(interfaces: Record<string, Array<{ address: string; family: string | number; internal: boolean }> | undefined>): MobileAddress[];
export const DEFAULT_PORT: number;
export const MAX_CLIENTS: number;
export const MAX_PAYLOAD: number;
