import { X509Certificate } from 'node:crypto';
import { isIPv4 } from 'node:net';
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

// Electron verifies certificates by host, not port. Bind a host to one trust policy per run
// so a second invitation cannot silently replace a previously verified identity.
export function installServerTrust(session: Session) {
  const policies = new Map<string, { pin: string; confirmed: boolean }>();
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
  const bind = (hostname: string, pin: string) => {
    const known = policies.get(hostname);
    if (known?.pin === pin) return;
    if (known) throw new Error('Сертификат сервера изменился. Уточните адрес у хоста и перезапустите Spoke.');
    policies.set(hostname, { pin, confirmed: !pin });
  };
  const prepare = async (base: string, fingerprint = '', lan?: string) => {
    const url = new URL(base);
    if (url.origin !== base || url.protocol !== 'https:' ||
        (fingerprint && (!/^[a-f0-9]{64}$/.test(fingerprint) ||
        (!isIPv4(url.hostname) && url.hostname !== 'localhost')))) {
      throw new Error('Проверьте адрес и отпечаток в приглашении.');
    }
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
        bind(address, pin);
        return local.origin;
      } catch { /* unreachable, another household or stale DHCP lease: try the original host */ }
    }
    if (fingerprint) await checkPin(url, fingerprint);
    bind(url.hostname, fingerprint);
    return base;
  };
  return { prepare, trusted: (host: string) => policies.get(host)?.confirmed === true };
}
