import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

// Only WebRTC signaling is public. LiveKit's administrative HTTP API stays on loopback.
export function isSignalPath(pathname: string, upgrade: boolean): boolean {
  return upgrade ? /^\/rtc(?:\/v1)?\/?$/.test(pathname) : /^\/rtc(?:\/v1)?\/validate$/.test(pathname);
}

function upstream(req: IncomingMessage, port: number, upgrade: boolean) {
  const headers: http.OutgoingHttpHeaders = { host: `127.0.0.1:${port}` };
  for (const name of ['authorization', 'origin', 'user-agent', 'sec-websocket-key',
    'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions']) {
    if (req.headers[name]) headers[name] = req.headers[name];
  }
  if (upgrade) {
    headers.upgrade = 'websocket';
    headers.connection = 'Upgrade';
  }
  const parsed = new URL(req.url || '/', 'https://localhost');
  return http.request({ host: '127.0.0.1', port, path: parsed.pathname + parsed.search, method: 'GET', headers, agent: false });
}

export function relayValidation(req: IncomingMessage, res: ServerResponse, port: number) {
  const proxy = upstream(req, port, false);
  proxy.setTimeout(5000, () => proxy.destroy());
  proxy.on('response', r => {
    res.writeHead(r.statusCode ?? 502, {
      'Access-Control-Allow-Origin': 'vcapp://app',
      'Content-Type': 'text/plain',
      'Cache-Control': 'no-store',
    });
    r.on('error', () => res.destroy());
    r.pipe(res);
  });
  proxy.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  proxy.end();
}

export function relaySignal(req: IncomingMessage, client: Duplex, head: Buffer, port: number) {
  const proxy = upstream(req, port, true);
  let paired: Duplex | undefined;
  const close = () => { client.destroy(); paired?.destroy(); proxy.destroy(); };
  const timer = setTimeout(close, 8_000);
  client.once('error', close);
  client.once('close', () => { clearTimeout(timer); paired?.destroy(); proxy.destroy(); });
  proxy.once('error', close);
  proxy.once('response', response => {
    clearTimeout(timer);
    response.resume();
    client.end(`HTTP/1.1 ${response.statusCode || 502} Signal failed\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  });
  proxy.once('upgrade', (res, socket, upstreamHead) => {
    clearTimeout(timer);
    paired = socket;
    if (client.destroyed) return close();
    socket.on('error', close);
    socket.on('close', () => client.destroy());
    let header = 'HTTP/1.1 101 Switching Protocols\r\n';
    for (let i = 0; i < res.rawHeaders.length; i += 2) {
      header += `${res.rawHeaders[i]}: ${res.rawHeaders[i + 1]}\r\n`;
    }
    client.write(header + '\r\n');
    if (upstreamHead.length) client.write(upstreamHead);
    if (head.length) socket.write(head);
    socket.pipe(client).pipe(socket);
  });
  proxy.end();
}
