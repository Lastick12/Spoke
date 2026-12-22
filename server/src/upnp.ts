import dgram from 'node:dgram';

export interface UpnpGateway {
  controlUrl: string;
  serviceType: string;
  location: string;
}

export interface UpnpMappingSpec {
  port: number;
  protocol: 'TCP' | 'UDP';
  description: string;
}

export interface UpnpSession {
  gateway: UpnpGateway;
  externalIp: string | null;
  mapped: UpnpMappingSpec[];
  failed: { spec: UpnpMappingSpec; reason: string }[];
  cleanup: () => Promise<void>;
}

export function isPrivateOrCgnatIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (!isValidIpv4(ip) || parts[0] >= 224) return true;
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 26) return true; // Radmin virtual
  return false;
}

function isValidIpv4(ip: string): boolean {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d+$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

function isLanIpv4(ip: string): boolean {
  if (!isValidIpv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[ch] || ch));
}

async function readTextLimited(res: Response, maxBytes = 64 * 1024): Promise<string> {
  const cl = Number(res.headers.get('content-length'));
  if (Number.isFinite(cl) && cl > maxBytes) throw new Error('Response too large');
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new Error('Response too large');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8');
}

export async function fetchPublicIpv4Http(): Promise<string | null> {
  const endpoints = [
    'https://api.ipify.org',
    'https://ifconfig.me/ip',
    'https://icanhazip.com',
  ];
  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'vc-server/1.0' },
        signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) continue;
      const text = (await res.text()).trim();
      if (isValidIpv4(text)) return text;
    } catch {
      // try next provider
    }
  }
  return null;
}

function discoverSsdpLocations(timeoutMs = 2600): Promise<string[]> {
  return new Promise((resolve) => {
    const locations = new Set<string>();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    const targets = [
      'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
      'urn:schemas-upnp-org:device:InternetGatewayDevice:2',
      'urn:schemas-upnp-org:service:WANIPConnection:1',
      'urn:schemas-upnp-org:service:WANPPPConnection:1',
    ];

    const finish = () => {
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve(Array.from(locations));
    };

    const timer = setTimeout(finish, timeoutMs);

    socket.on('error', () => {
      clearTimeout(timer);
      finish();
    });

    socket.on('message', (msg, rinfo) => {
      const text = msg.toString('utf8');
      const match = text.match(/^LOCATION:\s*(.+)$/im);
      if (match?.[1]) {
        try {
          const u = new URL(match[1].trim());
          if (u.protocol === 'http:' && !u.username && !u.password && isLanIpv4(u.hostname) && u.hostname === rinfo.address) {
            locations.add(u.toString());
          }
        } catch {
          // ignore malformed SSDP LOCATION
        }
      }
    });

    socket.bind(0, () => {
      for (const st of targets) {
        const payload = Buffer.from(
          [
            'M-SEARCH * HTTP/1.1',
            'HOST: 239.255.255.250:1900',
            'MAN: "ssdp:discover"',
            'MX: 2',
            `ST: ${st}`,
            '',
            '',
          ].join('\r\n'),
        );
        socket.send(payload, 0, payload.length, 1900, '239.255.255.250', () => {});
      }
    });
  });
}

function parseControlUrl(xml: string, location: string): UpnpGateway | null {
  const baseUrl = new URL(location);
  const serviceRegex = /<service>([\s\S]*?)<\/service>/gi;
  let match: RegExpExecArray | null;
  while ((match = serviceRegex.exec(xml)) !== null) {
    const block = match[1];
    const stMatch = block.match(/<serviceType>([^<]+)<\/serviceType>/i);
    const ctrlMatch = block.match(/<controlURL>([^<]+)<\/controlURL>/i);
    if (!stMatch || !ctrlMatch) continue;
    const serviceType = stMatch[1].trim();
    if (!/^urn:schemas-upnp-org:service:WAN(?:IP|PPP)Connection:[12]$/.test(serviceType)) continue;
    try {
      const resolved = new URL(ctrlMatch[1].trim(), baseUrl);
      if (resolved.protocol !== 'http:' || resolved.origin !== baseUrl.origin || resolved.username || resolved.password) continue;
      return { controlUrl: resolved.toString(), serviceType, location };
    } catch {
      continue;
    }
  }
  return null;
}

async function soapRequest(
  gateway: UpnpGateway,
  action: string,
  innerXml: string,
): Promise<{ ok: boolean; status: number; body: string }> {
  const envelope = [
    '<?xml version="1.0"?>',
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">',
    '<s:Body>',
    `<u:${action} xmlns:u="${gateway.serviceType}">`,
    innerXml,
    `</u:${action}>`,
    '</s:Body>',
    '</s:Envelope>',
  ].join('');

  const res = await fetch(gateway.controlUrl, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'text/xml; charset="utf-8"',
      SOAPAction: `"${gateway.serviceType}#${action}"`,
    },
    body: envelope,
    signal: AbortSignal.timeout(4000),
  });
  const body = await readTextLimited(res, 64 * 1024);
  return { ok: res.ok, status: res.status, body };
}

export async function discoverUpnpGateway(): Promise<UpnpGateway | null> {
  const locations = await discoverSsdpLocations();
  for (const location of locations) {
    try {
      const res = await fetch(location, { redirect: 'error', signal: AbortSignal.timeout(3000) });
      if (!res.ok) continue;
      const xml = await readTextLimited(res, 64 * 1024);
      const gw = parseControlUrl(xml, location);
      if (gw) return gw;
    } catch {
      // try next discovered device
    }
  }
  return null;
}

export async function getGatewayExternalIp(gateway: UpnpGateway): Promise<string | null> {
  try {
    const res = await soapRequest(gateway, 'GetExternalIPAddress', '');
    if (!res.ok) return null;
    const match = res.body.match(/<NewExternalIPAddress>([^<]+)<\/NewExternalIPAddress>/i);
    if (match?.[1] && isValidIpv4(match[1].trim())) {
      return match[1].trim();
    }
  } catch {
    // ignore
  }
  return null;
}

async function addMapping(
  gateway: UpnpGateway,
  localIp: string,
  spec: UpnpMappingSpec,
  leaseDurationSec: number,
): Promise<{ ok: boolean; reason?: string }> {
  const xml = [
    '<NewRemoteHost></NewRemoteHost>',
    `<NewExternalPort>${spec.port}</NewExternalPort>`,
    `<NewProtocol>${spec.protocol}</NewProtocol>`,
    `<NewInternalPort>${spec.port}</NewInternalPort>`,
    `<NewInternalClient>${localIp}</NewInternalClient>`,
    '<NewEnabled>1</NewEnabled>',
    `<NewPortMappingDescription>${escapeXml(spec.description)}</NewPortMappingDescription>`,
    `<NewLeaseDuration>${leaseDurationSec}</NewLeaseDuration>`,
  ].join('');

  try {
    const res = await soapRequest(gateway, 'AddPortMapping', xml);
    if (res.ok) return { ok: true };
    // Never leave permanent port mappings behind.
    if (res.body.includes('725')) return { ok: false, reason: 'Роутер не поддерживает временные правила.' };
    const errDesc = res.body.match(/<errorDescription>([^<]+)<\/errorDescription>/i)?.[1];
    return { ok: false, reason: errDesc || `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'SOAP error' };
  }
}

async function deleteMapping(gateway: UpnpGateway, spec: UpnpMappingSpec): Promise<void> {
  const xml = [
    '<NewRemoteHost></NewRemoteHost>',
    `<NewExternalPort>${spec.port}</NewExternalPort>`,
    `<NewProtocol>${spec.protocol}</NewProtocol>`,
  ].join('');
  try {
    await soapRequest(gateway, 'DeletePortMapping', xml);
  } catch {
    // ignore
  }
}

export async function setupUpnpPortForwarding(
  localIp: string,
  specs: UpnpMappingSpec[],
): Promise<UpnpSession | null> {
  const gateway = await discoverUpnpGateway();
  if (!gateway) return null;

  const externalIp = await getGatewayExternalIp(gateway);
  const mapped: UpnpMappingSpec[] = [];
  const failed: { spec: UpnpMappingSpec; reason: string }[] = [];

  for (const spec of specs) {
    const res = await addMapping(gateway, localIp, spec, 1800);
    if (res.ok) {
      mapped.push(spec);
    } else {
      failed.push({ spec, reason: res.reason || 'Отклонено роутером' });
    }
  }

  // Periodically renew UPnP leases every 15 minutes
  const renewTimer =
    mapped.length > 0
      ? setInterval(() => {
          for (const spec of mapped) {
            void addMapping(gateway, localIp, spec, 1800).then((result) => {
              if (!result.ok) console.warn(`[UPnP] Не продлён проброс ${spec.port}/${spec.protocol}: ${result.reason}`);
            });
          }
        }, 15 * 60 * 1000)
      : null;

  const cleanup = async (): Promise<void> => {
    if (renewTimer) clearInterval(renewTimer);
    await Promise.all(mapped.map((spec) => deleteMapping(gateway, spec)));
  };

  return { gateway, externalIp, mapped, failed, cleanup };
}
