import { describe, it, expect, afterEach } from 'vitest';
import { createMobileServer, rankAddresses, MAX_CLIENTS, MAX_PAYLOAD, type MobileServer } from '../../electron/mobileServer.cjs';

// The real modules of Node, loaded in a way that needs no type packages
const load = async (name: string): Promise<any> => {
  const specifier = `node:${name}`;
  return import(/* @vite-ignore */ specifier);
};

interface Env {
  http: any; fs: any; path: any; os: any; dir: string; secretFile: string;
}

async function makeEnv(): Promise<Env> {
  const [http, fs, path, os] = await Promise.all([load('http'), load('fs'), load('path'), load('os')]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mfd-mobile-'));
  const dir = path.join(root, 'dist');
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'mobile.html'), '<html>mobile page</html>');
  fs.writeFileSync(path.join(dir, 'index.html'), '<html>desktop page</html>');
  fs.writeFileSync(path.join(dir, 'assets', 'app.js'), 'console.log(1)');
  fs.writeFileSync(path.join(dir, 'assets', 'notes.txt'), 'not a web file');
  fs.writeFileSync(path.join(dir, '.secret.js'), 'hidden');
  const secretFile = path.join(root, 'secret.js');
  fs.writeFileSync(secretFile, 'outside the folder');
  return { http, fs, path, os, dir, secretFile };
}

const running: MobileServer[] = [];
afterEach(async () => {
  while (running.length) await running.pop()!.stop();
});

async function startServer(env: Env, tokenStore: { value: string | null } = { value: null }, onChange?: (s: unknown) => void) {
  const server = createMobileServer({
    ...env,
    staticDir: env.dir,
    loadToken: () => tokenStore.value,
    saveToken: (t) => {
      tokenStore.value = t;
    },
    onChange,
  });
  running.push(server);
  const st = await server.start({ port: 0, host: '127.0.0.1' });
  return { server, st, base: `http://127.0.0.1:${st.port}`, key: st.token, tokenStore };
}

const get = (env: Env, url: string): Promise<{ status: number; body: string; headers: Record<string, string> }> =>
  new Promise((resolve, reject) => {
    env.http
      .get(url, (res: any) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
      })
      .on('error', reject);
  });

/** An open event stream: what has arrived so far, and a way to wait for some text. */
function openStream(env: Env, url: string) {
  let text = '';
  let closed = false;
  let status = 0;
  let req: any;
  const ready = new Promise<void>((resolve, reject) => {
    req = env.http.get(url, (res: any) => {
      status = res.statusCode;
      res.setEncoding('utf8');
      res.on('data', (c: string) => (text += c));
      res.on('close', () => (closed = true));
      resolve();
    });
    req.on('error', reject);
  });
  const waitFor = async (needle: string, ms = 2000) => {
    const t0 = Date.now();
    while (!text.includes(needle)) {
      if (Date.now() - t0 > ms) throw new Error(`"${needle}" did not arrive; got: ${text}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  return { ready, waitFor, text: () => text, status: () => status, isClosed: () => closed, close: () => req.destroy() };
}

describe('mobile server: keys and files', () => {
  it('gives the page only with the key, and says how to get in without it', async () => {
    const env = await makeEnv();
    const { base, key } = await startServer(env);
    expect((await get(env, `${base}/`)).status).toBe(403);
    expect((await get(env, `${base}/?k=wrong`)).status).toBe(403);
    expect((await get(env, `${base}/?k=${key.slice(0, 10)}`)).status).toBe(403);
    const ok = await get(env, `${base}/?k=${key}`);
    expect(ok.status).toBe(200);
    expect(ok.body).toBe('<html>mobile page</html>');
    expect(ok.headers['content-type']).toContain('text/html');
    expect(ok.headers['cache-control']).toBe('no-store');
    expect((await get(env, `${base}/mobile.html?k=${key}`)).status).toBe(200);
    expect((await get(env, `${base}/`)).body).toContain('QR code');
  });

  it('serves the files of the web build without the key, and nothing else', async () => {
    const env = await makeEnv();
    const { base } = await startServer(env);
    const js = await get(env, `${base}/assets/app.js`);
    expect(js.status).toBe(200);
    expect(js.body).toBe('console.log(1)');
    expect(js.headers['content-type']).toContain('javascript');
    expect(js.headers['x-content-type-options']).toBe('nosniff');
    // Not the desktop page, not unknown kinds of file, not hidden files, not a missing one
    for (const p of ['/index.html', '/assets/notes.txt', '/.secret.js', '/assets/missing.js']) expect((await get(env, `${base}${p}`)).status).toBe(404);
  });

  it('never leaves the folder, however the path is written', async () => {
    const env = await makeEnv();
    const { base } = await startServer(env);
    for (const p of ['/assets/../../secret.js', '/..%2fsecret.js', '/%2e%2e/secret.js', '/assets/%2e%2e/%2e%2e/secret.js', '/..\\secret.js', '/assets/app.js%00.png']) {
      const r = await get(env, `${base}${p}`);
      expect([400, 403, 404]).toContain(r.status);
      expect(r.body).not.toContain('outside the folder');
    }
    // Only GET
    const post: number = await new Promise((resolve) => {
      const req = env.http.request(`${base}/assets/app.js`, { method: 'POST' }, (res: any) => resolve(res.statusCode));
      req.end();
    });
    expect(post).toBe(405);
  });

  it('keeps the key between starts, and a new key stops the old address', async () => {
    const env = await makeEnv();
    const store = { value: null as string | null };
    const first = await startServer(env, store);
    expect(store.value).toBe(first.key);
    expect(first.key).toMatch(/^[0-9a-f]{32}$/);
    await first.server.stop();
    // Started again with the same store: the same key
    const second = await startServer(env, store);
    expect(second.key).toBe(first.key);
    // A key that is not valid in the store is replaced
    const third = await startServer(env, { value: 'nonsense' });
    expect(third.key).toMatch(/^[0-9a-f]{32}$/);

    const stream = openStream(env, `${second.base}/api/stream?k=${second.key}`);
    await stream.ready;
    await stream.waitFor('retry: 2000');
    const st = second.server.newToken();
    expect(st.token).not.toBe(second.key);
    expect(store.value).toBe(st.token);
    expect((await get(env, `${second.base}/?k=${second.key}`)).status).toBe(403);
    expect((await get(env, `${second.base}/?k=${st.token}`)).status).toBe(200);
    // The phone that was connected is dropped
    const t0 = Date.now();
    while (!stream.isClosed() && Date.now() - t0 < 2000) await new Promise((r) => setTimeout(r, 10));
    expect(stream.isClosed()).toBe(true);
  });
});

describe('mobile server: the data', () => {
  it('gives the plan on request, with the key', async () => {
    const env = await makeEnv();
    const { server, base, key } = await startServer(env);
    expect((await get(env, `${base}/api/plan?k=${key}`)).status).toBe(204);
    expect((await get(env, `${base}/api/plan`)).status).toBe(403);
    server.setPlan({ v: 1, title: 'VIPER 11' });
    const r = await get(env, `${base}/api/plan?k=${key}`);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ v: 1, title: 'VIPER 11' });
    expect((await get(env, `${base}/api/other?k=${key}`)).status).toBe(404);
  });

  it('streams the plan and the state to a phone, the latest on connection and every change after', async () => {
    const env = await makeEnv();
    const changes: Array<{ clients: number; running: boolean }> = [];
    const { server, base, key } = await startServer(env, undefined, (s) => changes.push({ clients: (s as { clients: number }).clients, running: (s as { running: boolean }).running }));
    expect((await get(env, `${base}/api/stream`)).status).toBe(403);

    server.setPlan({ v: 1, title: 'A' });
    server.setState({ v: 1, t: 1 });
    const phone = openStream(env, `${base}/api/stream?k=${key}`);
    await phone.ready;
    expect(phone.status()).toBe(200);
    await phone.waitFor('event: state');
    expect(phone.text()).toContain('retry: 2000');
    expect(phone.text()).toContain('event: plan\ndata: {"v":1,"title":"A"}\n\n');
    expect(phone.text()).toContain('event: state\ndata: {"v":1,"t":1}\n\n');
    expect(server.status().clients).toBe(1);

    server.setState({ v: 1, t: 2 });
    await phone.waitFor('{"v":1,"t":2}');
    server.setPlan({ v: 1, title: 'B' });
    await phone.waitFor('{"v":1,"title":"B"}');

    // A second phone, then both leave
    const phone2 = openStream(env, `${base}/api/stream?k=${key}`);
    await phone2.ready;
    await phone2.waitFor('event: state');
    expect(server.status().clients).toBe(2);
    phone.close();
    phone2.close();
    const t0 = Date.now();
    while (server.status().clients > 0 && Date.now() - t0 < 2000) await new Promise((r) => setTimeout(r, 10));
    expect(server.status().clients).toBe(0);
    // The app was told about every change
    expect(changes.map((c) => c.clients)).toContain(2);
    expect(changes[changes.length - 1].clients).toBe(0);
  });

  it('takes a limited number of phones', async () => {
    const env = await makeEnv();
    const { server, base, key } = await startServer(env);
    const streams = [];
    for (let i = 0; i < MAX_CLIENTS; i++) {
      const s = openStream(env, `${base}/api/stream?k=${key}`);
      await s.ready;
      streams.push(s);
    }
    expect(server.status().clients).toBe(MAX_CLIENTS);
    expect((await get(env, `${base}/api/stream?k=${key}`)).status).toBe(503);
    for (const s of streams) s.close();
  });
});

describe('mobile server: what the app hands in', () => {
  it('passes on objects, and refuses anything else or anything far too big', async () => {
    const env = await makeEnv();
    const { server, base, key } = await startServer(env);
    expect(server.setPlan({ v: 1 })).toBe(true);
    expect(server.setState({ v: 1, t: 1 })).toBe(true);
    for (const bad of [null, undefined, 'text', 5, true]) {
      expect(server.setPlan(bad)).toBe(false);
      expect(server.setState(bad)).toBe(false);
    }
    expect(server.setState({ big: 'x'.repeat(MAX_PAYLOAD + 10) })).toBe(false);
    expect(server.setPlan({ big: 'x'.repeat(MAX_PAYLOAD + 10) })).toBe(false);
    // What was refused did not replace what was there
    const r = await get(env, `${base}/api/plan?k=${key}`);
    expect(JSON.parse(r.body)).toEqual({ v: 1 });
  });
});

describe('mobile server: start and stop', () => {
  it('stops listening and drops the phones, and starts again', async () => {
    const env = await makeEnv();
    const { server, base, key } = await startServer(env);
    const phone = openStream(env, `${base}/api/stream?k=${key}`);
    await phone.ready;
    await phone.waitFor('retry');
    const stopped = await server.stop();
    expect(stopped).toMatchObject({ running: false, port: 0, clients: 0, urls: [] });
    await expect(get(env, `${base}/?k=${key}`)).rejects.toThrow();
    const again = await server.start({ port: 0, host: '127.0.0.1' });
    expect(again.running).toBe(true);
    expect(again.token).toBe(key);
  });

  it('takes the next port when the first one is in use', async () => {
    const env = await makeEnv();
    const net = await load('net');
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()));
    const taken = blocker.address().port;
    const server = createMobileServer({ ...env, staticDir: env.dir });
    running.push(server);
    const st = await server.start({ port: taken, host: '127.0.0.1' });
    expect(st.port).toBeGreaterThan(taken);
    expect(st.port).toBeLessThanOrEqual(taken + 20);
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  });

  it('lists the addresses the phone can use, with an address of this network in the urls', async () => {
    const env = await makeEnv();
    const { st } = await startServer(env);
    expect(Array.isArray(st.addresses)).toBe(true);
    for (const u of st.urls) expect(u.url).toBe(`http://${u.address}:${st.port}/?k=${st.token}`);
  });
});

describe('rankAddresses', () => {
  const v4 = (address: string, internal = false) => ({ address, family: 'IPv4', internal });
  it('puts home networks first, then 10.x, then 172.16-31, and leaves out loopback, IPv6 and link-local', () => {
    const list = rankAddresses({
      Loopback: [v4('127.0.0.1', true)],
      VPN: [v4('172.20.4.9')],
      Ethernet: [v4('10.0.0.5'), { address: 'fe80::1', family: 'IPv6', internal: false }],
      'Wi-Fi': [v4('192.168.1.23')],
      Odd: [v4('169.254.10.3'), v4('100.64.0.2')],
    });
    expect(list.map((a) => a.address)).toEqual(['192.168.1.23', '10.0.0.5', '172.20.4.9', '100.64.0.2']);
    expect(list[0].name).toBe('Wi-Fi');
    // Newer Node reports the family as a number
    expect(rankAddresses({ A: [{ address: '192.168.0.2', family: 4, internal: false }, { address: '::1', family: 6, internal: true }] }).map((a) => a.address)).toEqual(['192.168.0.2']);
    expect(rankAddresses({})).toEqual([]);
  });
});
