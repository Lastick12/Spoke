import os from 'node:os';

export interface NetworkCandidate {
  name: string;
  address: string;
  kind: 'radmin' | 'tailscale' | 'zerotier' | 'lan' | 'virtual' | 'loopback';
  priority: number;
}

function isTailscaleIp(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function classifyInterface(name: string, address: string): { kind: NetworkCandidate['kind']; priority: number } {
  const lower = name.toLowerCase();

  if (address === '127.0.0.1') {
    return { kind: 'loopback', priority: 100 };
  }
  if (address.startsWith('26.') || lower.includes('radmin')) {
    return { kind: 'radmin', priority: 1 };
  }
  if (isTailscaleIp(address) || lower.includes('tailscale')) {
    return { kind: 'tailscale', priority: 2 };
  }
  if (lower.includes('zerotier')) {
    return { kind: 'zerotier', priority: 3 };
  }
  if (
    address.startsWith('169.254.') ||
    lower.includes('vethernet') ||
    lower.includes('wsl') ||
    lower.includes('hyper-v') ||
    lower.includes('vmware') ||
    lower.includes('virtualbox') ||
    lower.includes('docker') ||
    lower.includes('loopback')
  ) {
    return { kind: 'virtual', priority: 50 };
  }
  return { kind: 'lan', priority: 10 };
}

export function detectNetworkCandidates(): NetworkCandidate[] {
  const ifaces = os.networkInterfaces();
  const candidates: NetworkCandidate[] = [];

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      if (entry.address.startsWith('169.254.')) continue;
      const { kind, priority } = classifyInterface(name, entry.address);
      candidates.push({
        name,
        address: entry.address,
        kind,
        priority,
      });
    }
  }

  candidates.sort((a, b) => a.priority - b.priority || a.address.localeCompare(b.address));
  return candidates;
}

// Only advertise addresses which can be checked against a client-side interface.
export function hostNetworks() {
  const available = detectNetworkCandidates().filter(c => c.kind !== 'virtual' &&
    (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(c.address) ||
     (c.kind === 'radmin' && c.address.startsWith('26.')) ||
     (c.kind === 'tailscale' && isTailscaleIp(c.address))));
  return available.sort((a,b) => Number(b.kind === 'lan') - Number(a.kind === 'lan'))
    .filter((c,i,all) => all.findIndex(n => n.address === c.address) === i);
}

export function selectNetworks(addresses?: string[]) {
  const choices = hostNetworks();
  if (!addresses) return choices.slice(0, 6);
  if (!addresses.length || addresses.length > 6 ||
      addresses.some(ip => !choices.some(c => c.address === ip))) {
    throw new Error('Выберите доступную сеть. Возможно, подключение изменилось.');
  }
  return choices.filter(c => addresses.includes(c.address));
}

export function pickBindIp(
  preferred: string,
  mode?: 'radmin' | 'tailscale' | 'lan',
): { ip: string; source: string; candidates: NetworkCandidate[] } {
  const candidates = detectNetworkCandidates();

  if (preferred && preferred !== 'auto') {
    return { ip: preferred, source: 'config/cli', candidates };
  }

  if (mode) {
    const matched = candidates.find((c) => c.kind === mode);
    if (matched) {
      return { ip: matched.address, source: `${matched.kind} (${matched.name})`, candidates };
    }
    if (mode === 'tailscale' || mode === 'radmin') {
      throw new Error(`Интерфейс ${mode} не найден. Запустите VPN или выберите другой режим сервера.`);
    }
  }

  if (candidates.length > 0) {
    const best = candidates[0];
    return { ip: best.address, source: `${best.kind} (${best.name})`, candidates };
  }

  return { ip: '127.0.0.1', source: 'loopback fallback', candidates };
}
