import type { HostStatus, SavedServer, ServerSession, UserSettings } from './types';
import { normalizeServerUrl } from './settings';

type Target = Pick<SavedServer, 'address' | 'fingerprint' | 'hostId'> | ServerSession;

export function sameServer(a: Target, b: Target) {
  if (a.fingerprint || b.fingerprint) return !!a.fingerprint && a.fingerprint === b.fingerprint;
  const address = (s: Target) => 'savedAddress' in s ? s.savedAddress : normalizeServerUrl(s.address);
  return !!address(a) && address(a) === address(b);
}

export function belongsTo(server: Target, host: HostStatus) {
  return server.hostId === host.id || !!(host.fingerprint && server.fingerprint === host.fingerprint);
}

export const hostKey = (id: string) => 'host:' + id;
export const savedKey = (server: SavedServer) => server.hostId ? hostKey(server.hostId) : 'server:' + server.id;
export const railKeys = (settings: UserSettings) => settings.railOrder ?? settings.savedServers.map(savedKey);

export type ServerEntry = {
  key: string;
  name: string;
  host?: HostStatus;
  saved?: SavedServer;
};

export function serverLibrary(settings: UserSettings, hosts: HostStatus[]) {
  const entries = new Map<string, ServerEntry>();
  for (const host of hosts) {
    const key = hostKey(host.id);
    entries.set(key, { key, host, name: host.name || 'Мой сервер' });
  }
  for (const saved of settings.savedServers) {
    const key = savedKey(saved);
    const own = entries.get(key);
    entries.set(key, { key, saved, name: saved.label, ...own });
  }
  const pinned = [...new Set(railKeys(settings))].flatMap(key => entries.get(key) || []);
  return { entries, pinned };
}
