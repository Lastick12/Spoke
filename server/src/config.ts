import { protect, unprotect } from './vault.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface RoomDefinition {
  id: string;
  name: string;
  isDefault?: boolean;
}

export interface CertificateFiles {
  domain: string;
  certFile: string;
  keyFile: string;
}

export interface ServerConfig {
  serverName: string;
  password: string;
  owner: string;
  admin: string;
  mediaKey: string;
  expires: number;
  bindIp: string;
  apiPort: number;
  livekitPort: number;
  tcpPort: number;
  udpPort: number;
  apiKey: string;
  apiSecret: string;
  tls?: CertificateFiles;
  turn?: CertificateFiles & { port?: number; internalPort?: number };
  rooms: RoomDefinition[];
}

const DEFAULT_ROOMS: RoomDefinition[] = [
  { id: 'main', name: 'Основная', isDefault: true },
  { id: 'gaming', name: 'Игровая', isDefault: true },
  { id: 'streams', name: 'Демки и кино', isDefault: true },
  { id: 'afk', name: 'АФК', isDefault: true },
];

function generateShortPassword(): string {
  return crypto.randomBytes(16).toString('base64url');
}

export function getConfigPath(baseDir: string): string {
  return path.join(baseDir, 'server-config.json');
}

const cache = new WeakMap<ServerConfig, { snapshot: string; blob: string }>();
const secret = () => crypto.randomBytes(32).toString('base64url');

export function renewAccess(config: ServerConfig, password?: string) {
  config.password = password || generateShortPassword();
  config.owner = secret();
  config.admin = secret();
  config.mediaKey = secret();
  config.apiSecret = secret();
  config.expires = Date.now() + 7 * 86400_000;
}

export function loadOrCreateConfig(baseDir: string) {
  const configPath = getConfigPath(baseDir);
  const created = !fs.existsSync(configPath);
  const parsed: Partial<ServerConfig> & { protectedSecrets?: string } = created ? {} :
    JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
  const keys = parsed.protectedSecrets ? unprotect<Pick<ServerConfig, 'password' | 'admin' | 'owner' | 'apiKey' | 'apiSecret' | 'mediaKey' | 'expires'>>(parsed.protectedSecrets) : undefined;
  const config: ServerConfig = {
    serverName: parsed.serverName || 'Голосовой сервер',
    bindIp: parsed.bindIp || 'auto',
    apiPort: parsed.apiPort || 7890,
    livekitPort: parsed.livekitPort || 7880,
    tcpPort: parsed.tcpPort || 7881,
    udpPort: parsed.udpPort || 7882,
    tls: parsed.tls, turn: parsed.turn,
    rooms: Array.isArray(parsed.rooms) && parsed.rooms.length ? parsed.rooms : [...DEFAULT_ROOMS],
    apiKey: keys?.apiKey || 'vc_' + crypto.randomBytes(8).toString('hex'),
    apiSecret: keys?.apiSecret || '', password: keys?.password || '',
    admin: keys?.admin || '', owner: keys?.owner || '', mediaKey: keys?.mediaKey || '', expires: keys?.expires || 0,
  };
  if (!keys || !Number.isFinite(config.expires) || config.expires <= Date.now()) {
    // Migrate old hosts with a fresh API secret. Never trust a previous runtime YAML.
    renewAccess(config, !keys && !parsed.apiSecret ? parsed.password : undefined);
  }
  saveConfig(configPath, config);
  return { config, created, configPath };
}

export function saveConfig(configPath: string, config: ServerConfig) {
  const { password, admin, owner, mediaKey, apiKey, apiSecret, expires, ...settings } = config;
  const keys = { password, admin, owner, mediaKey, apiKey, apiSecret, expires };
  const snapshot = JSON.stringify(keys);
  const old = cache.get(config);
  const blob = old?.snapshot === snapshot ? old.blob : protect(keys);
  cache.set(config, { snapshot, blob });
  const tmp = configPath + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ ...settings, protectedSecrets: blob }, null, 2),
    { mode: 0o600, flush: true, flag: 'wx' });
  fs.renameSync(tmp, configPath);
}
