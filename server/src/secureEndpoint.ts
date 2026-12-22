import { protect, unprotect } from './vault.js';
import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import { generate } from 'selfsigned';
import type { CertificateFiles, ServerConfig } from './config.js';

export function checkPorts(config: ServerConfig): void {
  const tcp = [config.apiPort, config.livekitPort, config.tcpPort];
  if (config.turn) {
    const port = config.turn.port ?? 443;
    tcp.push(port === config.apiPort ? (config.turn.internalPort ?? 5349) : port);
    if (port === config.apiPort && config.turn.domain?.toLowerCase() === config.tls?.domain?.toLowerCase()) {
      throw new Error('Для одного порта укажите для TURN отдельное имя. Для входа можно использовать IP.');
    }
  }
  if (new Set(tcp).size !== tcp.length ||
      [...tcp, config.udpPort].some(p => !Number.isInteger(p) || p < 1 || p > 65535)) {
    throw new Error('Проверьте номера портов в server-config.json. У каждой службы TCP должен быть свой порт.');
  }
}

function loadCertificate(base: string, spec: CertificateFiles) {
  const { domain } = spec;
  if (!domain || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain)) {
    throw new Error('Для своего сертификата задайте DNS-имя в domain.');
  }
  const certFile = path.resolve(base, spec.certFile);
  const keyFile = path.resolve(base, spec.keyFile);
  const cert = fs.readFileSync(certFile, 'utf8');
  const key = fs.readFileSync(keyFile, 'utf8');
  const x = new X509Certificate(cert);
  if (!x.checkHost(domain) || Date.parse(x.validFrom) > Date.now() || Date.parse(x.validTo) < Date.now()) {
    throw new Error(`Проверьте имя и срок действия сертификата ${domain}.`);
  }
  tls.createSecureContext({ cert, key }); // Also catches a mismatched private key before opening ports.
  return { domain: domain.toLowerCase(), certFile, keyFile, cert, key };
}

// Clients authenticate this leaf by the fingerprint in the invite. Nothing is installed in Windows.
async function localCertificate(base: string) {
  const directory = path.join(base, 'vc-tls');
  const file = path.join(directory, 'identity.private.json');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(file)) {
    const pair = await generate([{ name: 'commonName', value: 'Spoke private server' }], {
      algorithm: 'sha256', keyType: 'ec', curve: 'P-256',
      notBeforeDate: new Date(Date.now() - 3_600_000),
      notAfterDate: new Date(Date.now() + 3 * 365 * 86400_000),
      extensions: [
        { name: 'basicConstraints', cA: false },
        { name: 'keyUsage', digitalSignature: true },
        { name: 'extKeyUsage', serverAuth: true },
        { name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }, { type: 2, value: 'localhost' }] },
      ],
    });
    fs.writeFileSync(file, JSON.stringify({ cert: pair.cert, protectedKey: protect({ key: pair.private }) }), { flag: 'wx', mode: 0o600, flush: true });
  }
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  const cert: string = record.cert;
  const { key } = record.protectedKey ? unprotect<{ key: string }>(record.protectedKey) : record;
  if (!record.protectedKey) {
    tls.createSecureContext({ cert, key });
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ cert, protectedKey: protect({ key }) }), { flag: 'wx', flush: true });
    fs.renameSync(tmp, file);
  }
  const x = new X509Certificate(cert);
  if (Date.parse(x.validTo) <= Date.now() || Date.parse(x.validFrom) > Date.now()) {
    throw new Error('Проверьте часы. Если сертификат истёк, перенесите vc-tls в резервную копию и раздайте новые инвайты.');
  }
  tls.createSecureContext({ cert, key });
  return { cert, key, fingerprint: x.fingerprint256.replace(/:/g, '').toLowerCase() };
}

export async function resolveSecurity(base: string, config: ServerConfig) {
  checkPorts(config);
  const turn = config.turn ? loadCertificate(base, config.turn) : undefined;
  const turnPort = config.turn?.port ?? 443;
  const sharedPort = turn && config.apiPort === turnPort;
  const credentials = config.tls ? loadCertificate(base, config.tls) : await localCertificate(base);
  const fingerprint = 'fingerprint' in credentials ? credentials.fingerprint : '';
  return {
    options: { cert: credentials.cert, key: credentials.key, minVersion: 'TLSv1.2' as const },
    fingerprint,
    domain: config.tls?.domain.toLowerCase(),
    turn: turn ? {
      domain: turn.domain, certFile: turn.certFile, keyFile: turn.keyFile,
      port: turnPort, internalPort: sharedPort ? config.turn?.internalPort ?? 5349 : null,
      context: sharedPort ? tls.createSecureContext({ cert: turn.cert, key: turn.key }) : null,
    } : undefined,
    invite(host: string, lan?: string, password = config.password) {
      const params = new URLSearchParams({ p: password });
      if (fingerprint || host === '127.0.0.1') {
        params.set('fp', fingerprint || new X509Certificate(credentials.cert).fingerprint256.replace(/:/g, '').toLowerCase());
      }
      if (lan) {
        const [first, ...others] = lan.split(',');
        params.set('lan', first);
        if (others.length) params.set('via', others.join(','));
      }
      return `vcs://${host}:${config.apiPort}?${params}#k=${config.mediaKey}`;
    },
  };
}

export type SecureEndpoint = Awaited<ReturnType<typeof resolveSecurity>>;

// With a shared TLS port, a dedicated TURN DNS name selects the local TURN listener via SNI.
// The HTTP server only receives already authenticated TLS sockets from this process.
export function createEndpoints(security: SecureEndpoint, handler: http.RequestListener) {
  const { turn, options } = security;
  if (!turn?.internalPort || !turn.context) {
    const httpServer = https.createServer(options, handler);
    return { httpServer, listener: httpServer };
  }
  const httpServer = http.createServer(handler);
  const context = tls.createSecureContext(options);
  const listener = tls.createServer({
    ...options,
    handshakeTimeout: 10_000,
    SNICallback: (hostname, done) => done(null, hostname.toLowerCase() === turn.domain ? turn.context! : context),
  }, socket => {
    const name = (socket as tls.TLSSocket & { servername?: string }).servername;
    if (!name || name.toLowerCase() !== turn.domain) {
      httpServer.emit('connection', socket);
      return;
    }
    const target = net.connect({ host: '127.0.0.1', port: turn.internalPort! });
    const close = () => { target.destroy(); socket.destroy(); };
    socket.once('error', close).once('close', close);
    target.once('error', close).once('close', close);
    target.setTimeout(120_000, close);
    socket.pipe(target).pipe(socket);
  });
  return { httpServer, listener };
}
