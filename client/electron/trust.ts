import { X509Certificate } from 'node:crypto';
import { connect, createServer, isIPv4 } from 'node:net';
import tls from 'node:tls';
import { networkInterfaces } from 'node:os';

// A hint is never a URL. Ignore unrelated networks, broadcast addresses and gateways on other subnets.
export function nearby(ip: string, interfaces = networkInterfaces()) {
  if (!isIPv4(ip)) return false;
  const vpn = (v: string) => v.startsWith('26.') ? 'radmin' : /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(v) ? 'tailscale' : '';
  const tunnel = vpn(ip);
  if (tunnel) return Object.values(interfaces).some(entries => entries?.some(e =>
    !e.internal && e.family === 'IPv4' && vpn(e.address) === tunnel));
  if (!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) return false;
  const bits = (v: string) => v.split('.').reduce((n, octet) => (n << 8) | Number(octet), 0);
  const target = bits(ip);
  return Object.values(interfaces).some(entries => entries?.some(entry => {
    if (entry.internal || entry.family !== 'IPv4') return false;
    const mask = bits(entry.netmask);
    const host = target & ~mask;
    return mask !== 0 && (bits(entry.address) & mask) === (target & mask) &&
      (mask >= -2 || (host !== 0 && host !== ~mask));
  }));
}
import type { Session } from 'electron';

function matches(cert: X509Certificate, pin: string) {
  const now = Date.now();
  return cert.fingerprint256.replace(/:/g, '').toLowerCase() === pin &&
    Date.parse(cert.validFrom) <= now && now < Date.parse(cert.validTo);
}

// Check the leaf before Chromium caches a failed first try for this hostname. This probe sends
// no application bytes. The exact pin replaces CA validation only on this disposable socket.
function checkPin(url: URL, pin: string, domain?: string, timeout = 5500) {
  return new Promise<string>((resolve, reject) => {
    const socket = tls.connect({
      host: url.hostname, port: Number(url.port || 443), minVersion: 'TLSv1.2',
      servername: domain, rejectUnauthorized: !!domain,
    });
    const deadline = setTimeout(() => socket.destroy(new Error('timeout')), timeout);
    socket.once('error', () => reject(new Error('Нет защищённого соединения. Проверьте адрес хоста.')));
    socket.once('close', () => {
      clearTimeout(deadline);
      reject(new Error('Сервер закрыл соединение.'));
    });
    socket.once('secureConnect', () => {
      try {
        const peer = socket.getPeerX509Certificate();
        if (peer && (domain ? socket.authorized : matches(peer, pin))) {
          resolve(peer.fingerprint256.replace(/:/g, '').toLowerCase());
        }
        else reject(new Error('Отпечаток сертификата не совпал. Запросите новое приглашение у хоста.'));
      } finally { socket.destroy(); }
    });
  });
}

function loopbackOrigin(pin: string, port: number) {
  // Keep DNS labels below 64 bytes. Chromium resolves *.localhost internally.
  return new URL('https://spoke-' + pin.slice(0, 32) + '.' + pin.slice(32) + '.localhost:' + port);
}

// Only needed for a second certificate on the same remote IPv4. Chromium's
// certificate verifier has no port parameter. Forward opaque TLS bytes to the
// already verified fixed endpoint, preserving end-to-end pinning and direct ICE.
function forwardTls(address: string, port: number): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve, reject) => {
    const sockets = new Set<import('node:net').Socket>();
    const listener = createServer(client => {
      sockets.add(client);
      const peer = connect({ host: address, port });
      const close = () => { sockets.delete(client); peer.destroy(); client.destroy(); };
      client.on('error', close).on('close', close);
      peer.on('error', close).on('close', close);
      client.pipe(peer).pipe(client);
    });
    listener.maxConnections = 16;
    listener.unref();
    listener.on('error', reject);
    listener.listen(0, '127.0.0.1', () => {
      const bound = listener.address();
      if (bound && typeof bound !== 'string') resolve({ port: bound.port, close() {
        listener.close();
        for (const client of sockets) client.destroy();
      } });
      else { listener.close(); reject(new Error('Не удалось создать локальное соединение.')); }
    });
  });
}

// Never relax Chromium's hostname policy to accept another server's certificate.
export function installServerTrust(session: Session, localPort: (fingerprint: string) => number | undefined) {
  const policies = new Map<string, { pin: string; confirmed: boolean }>();
  const origins = new Set<string>();
  const forwarded = new Map<string, ReturnType<typeof forwardTls>>();
  const remotePins = new Map<string, string>();
  let retained: string[] = [];
  const timers = new Map<string, NodeJS.Timeout>();
  function scheduleRelease(key: string, origin: string, close: () => void) {
    clearTimeout(timers.get(key));
    timers.delete(key);
    if (retained.includes(origin)) return;
    // Allow time for login or a one-off voice probe to finish.
    timers.set(key, setTimeout(() => {
      close();
      forwarded.delete(key);
      timers.delete(key);
      origins.delete(origin);
    }, 30_000).unref());
  }
  const retain = (urls: string[]) => {
    retained = urls;
    for (const [key, connection] of forwarded) {
      void connection.then(({ port, close }) =>
        scheduleRelease(key, loopbackOrigin(remotePins.get(key)!, port).origin, close), () => {});
    }
  };
  session.setCertificateVerifyProc(({ hostname, certificate }, done) => {
    const policy = policies.get(hostname);
    if (!policy?.pin) return done(-3); // Chromium PKI, including normal public HTTPS domains.
    try {
      const cert = new X509Certificate(certificate.data);
      if (matches(cert, policy.pin)) {
        policy.confirmed = true;
        return done(0);
      }
    } catch { /* malformed peer certificate */ }
    done(-2);
  });
  const bind = (url: URL, pin: string) => {
    const known = policies.get(url.hostname);
    if (known && known.pin !== pin) throw new Error('Сертификат сервера изменился. Уточните адрес у хоста и перезапустите Spoke.');
    if (!known) policies.set(url.hostname, { pin, confirmed: !pin });
    origins.add(url.origin);
    return url.origin;
  };
  const route = async (url: URL, pin: string) => {
    const key = url.origin;
    const known = policies.get(url.hostname);
    if (remotePins.has(key) && remotePins.get(key) !== pin) {
      throw new Error('Сертификат сервера изменился. Уточните адрес у хоста.');
    }
    if (!known || known.pin === pin || !pin || !isIPv4(url.hostname) || origins.has(key)) return bind(url, pin);
    let connection = forwarded.get(key);
    if (!connection) {
      remotePins.set(key, pin);
      connection = forwardTls(url.hostname, Number(url.port || 443));
      forwarded.set(key, connection);
      void connection.catch(() => forwarded.delete(key));
    }
    const { port, close } = await connection;
    const origin = bind(loopbackOrigin(pin, port), pin);
    scheduleRelease(key, origin, close);
    return origin;
  };
  const prepare = async (base: string, fingerprint = '', lan?: string) => {
    const url = new URL(base);
    if (url.origin !== base || url.protocol !== 'https:' ||
        (fingerprint && (!/^[a-f0-9]{64}$/.test(fingerprint) ||
        (!isIPv4(url.hostname) && url.hostname !== 'localhost')))) {
      throw new Error('Проверьте адрес и отпечаток в приглашении.');
    }
    // Chromium keys certificate verification by hostname alone. Each local server
    // gets its own loopback-only name, never used in invites or saved addresses.
    const port = fingerprint && localPort(fingerprint);
    if (port || (fingerprint && ['localhost', '127.0.0.1'].includes(url.hostname))) {
      const local = new URL('https://127.0.0.1');
      local.port = String(port || url.port || 443);
      await checkPin(local, fingerprint);
      return bind(loopbackOrigin(fingerprint, Number(local.port || 443)), fingerprint);
    }
    if (url.hostname.endsWith('.localhost')) throw new Error('Используйте исходное приглашение сервера.');
    const domain = !isIPv4(url.hostname) && url.hostname !== 'localhost' ? url.hostname : undefined;
    // Prefer a matching local network, then a shared overlay, finally the original address.
    const options = typeof lan === 'string' ? [...new Set(lan.split(',').slice(0, 6))] : [];
    for (const address of options) {
      if (!nearby(address) || (!fingerprint && !domain)) continue;
      const local = new URL(base);
      local.hostname = address;
      try {
        // Same address ranges are common in unrelated homes. No HTTP or password before verification.
        const pin = await checkPin(local, fingerprint, domain, 1500);
        return await route(local, pin);
      } catch { /* unreachable, another household or stale DHCP lease: try the original host */ }
    }
    if (fingerprint) await checkPin(url, fingerprint);
    return route(url, fingerprint);
  };
  return { prepare, retain, trusted: (url: URL) => origins.has(url.origin) && policies.get(url.hostname)?.confirmed === true };
}
