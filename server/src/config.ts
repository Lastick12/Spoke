import { defaults, type Badge } from './roles.js';
import { protect, unprotect } from './vault.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface RoomDefinition {
  id: string;
  name: string;
  isDefault?: boolean;
  category?: string;
  allowed?: string[];
  limit?: number;
  bitrate?: number;
}

export interface CertificateFiles {
  domain: string;
  certFile: string;
  keyFile: string;
}

export type Role = 'owner' | 'admin' | 'guest';
export interface Restriction {
  identity: string; name: string; role: Role; ip?: string;
  banned?: boolean; mic?: boolean; screen?: boolean;
}
export type PresenceStatus = 'online' | 'away' | 'dnd' | 'invisible';
export interface StoredProfile {
  about?: string;
  customStatus?: string;
  status?: PresenceStatus;
  avatarColor?: string;
  avatar?: string;
  animatedAvatar?: string;
  banner?: string;
}
export interface ServerConfig {
  ownerId?: string;
  ownerStyle: Badge;
  categories: string[];
  badges: Badge[];
  members: Record<string,string[]>;
  days: 0 | 7 | 30;
  restrictions: Restriction[];
  history: { time: number; actor: Role; action: string; target: string }[];
  expired?: string[];
  serverName: string;
  serverIcon?: string;
  profiles: Record<string, StoredProfile>;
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
  config.expires = expiry(config.days);
}

export const expiry = (days: number) => days ? Date.now() + days * 86400_000 : 0;
export const digest = (s: string) => crypto.createHash('sha256').update(s).digest();

export function loadOrCreateConfig(baseDir: string) {
  const configPath = getConfigPath(baseDir);
  const created = !fs.existsSync(configPath);
  const parsed: Partial<ServerConfig> & { protectedSecrets?: string } = created ? {} :
    JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
  const keys = parsed.protectedSecrets ? unprotect<Pick<ServerConfig, 'password' | 'admin' | 'owner' | 'apiKey' | 'apiSecret' | 'mediaKey' | 'expires' | 'expired' | 'ownerId'>>(parsed.protectedSecrets) : undefined;
  const config: ServerConfig = {
    ownerId:keys?.ownerId,
    ownerStyle:parsed.ownerStyle??{id:'owner',name:'Владелец',color:'#ffcd76',separate:true,rights:[]},
    categories:parsed.categories??[],
    badges: parsed.badges ?? structuredClone(defaults), members: parsed.members ?? {},
    days: parsed.days === 0 || parsed.days === 30 ? parsed.days : 7,
    restrictions: parsed.restrictions ?? [], history: parsed.history ?? [], expired: keys?.expired,
    serverName: parsed.serverName || 'Голосовой сервер',
    serverIcon: parsed.serverIcon,
    profiles: parsed.profiles ?? {},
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
  if (!keys || !Number.isFinite(config.expires) || (config.expires !== 0 && config.expires <= Date.now())) {
    if (keys) config.expired = [keys.password, keys.admin, keys.owner].map(v => digest(v).toString('hex'));
    // Migrate old hosts with a fresh API secret. Never trust a previous runtime YAML.
    renewAccess(config, !keys && !parsed.apiSecret ? parsed.password : undefined);
  }
  saveConfig(configPath, config);
  return { config, created, configPath };
}

export function saveConfig(configPath: string, config: ServerConfig) {
  const { password, admin, owner, mediaKey, apiKey, apiSecret, expires, expired, ownerId, ...settings } = config;
  const keys = { password, admin, owner, mediaKey, apiKey, apiSecret, expires, expired, ownerId };
  const snapshot = JSON.stringify(keys);
  const old = cache.get(config);
  const blob = old?.snapshot === snapshot ? old.blob : protect(keys);
  cache.set(config, { snapshot, blob });
  const tmp = configPath + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify({ ...settings, protectedSecrets: blob }, null, 2),
      { mode: 0o600, flush: true, flag: 'wx' });
    fs.renameSync(tmp, configPath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}
