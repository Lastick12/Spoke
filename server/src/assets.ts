import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ServerConfig } from './config.js';

export type AssetKind = 'avatar' | 'server' | 'role' | 'banner' | 'gif';

const limits = {
  avatar: { width: 256, height: 256, bytes: 64 * 1024 },
  server: { width: 128, height: 128, bytes: 20 * 1024 },
  role: { width: 64, height: 64, bytes: 20 * 1024 },
  banner: { width: 960, height: 240, bytes: 100 * 1024 },
  gif: { width: 512, height: 512, bytes: 512 * 1024 },
} as const;
const bannerGifLimit = { width: 1024, height: 576, bytes: 1024 * 1024 } as const;

function uint24LE(data: Buffer, offset: number): number {
  return data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16);
}

export function webPDimensions(data: Buffer): { width: number; height: number; animated: boolean } | null {
  if (data.length < 20 || data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WEBP') return null;
  if (data.readUInt32LE(4) + 8 > data.length) return null;
  let offset = 12;
  let canvas: { width: number; height: number; animated: boolean } | null = null;
  while (offset + 8 <= data.length) {
    const type = data.toString('ascii', offset, offset + 4);
    const size = data.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (size > data.length - start) return null;
    if (type === 'VP8X' && size >= 10) {
      canvas = {
        width: uint24LE(data, start + 4) + 1,
        height: uint24LE(data, start + 7) + 1,
        animated: (data[start] & 2) !== 0,
      };
    } else if (type === 'VP8 ' && size >= 10 && data[start + 3] === 0x9d && data[start + 4] === 0x01 && data[start + 5] === 0x2a) {
      return {
        width: data.readUInt16LE(start + 6) & 0x3fff,
        height: data.readUInt16LE(start + 8) & 0x3fff,
        animated: canvas?.animated ?? false,
      };
    } else if (type === 'VP8L' && size >= 5 && data[start] === 0x2f) {
      const bits = data.readUInt32LE(start + 1);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >>> 14) & 0x3fff) + 1,
        animated: canvas?.animated ?? false,
      };
    }
    offset = start + size + (size & 1);
  }
  return canvas;
}

function decodeBase64(value: string, maxBytes: number): Buffer {
  if (!value || value.length % 4 !== 0 || value.length > Math.ceil(maxBytes / 3) * 4 + 4 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw new Error('Некорректные данные изображения.');
  const data = Buffer.from(value, 'base64');
  if (data.toString('base64') !== value || data.length > maxBytes) throw new Error('Изображение превышает допустимый размер.');
  return data;
}

function isGifHeader(data: Buffer): boolean {
  if (data.length < 13) return false;
  const sig = data.toString('ascii', 0, 6);
  return sig === 'GIF87a' || sig === 'GIF89a';
}

export function validateAsset(data: Buffer, kind: AssetKind): 'webp' | 'gif' {
  const limit = limits[kind];
  if (kind === 'gif' || (kind === 'banner' && isGifHeader(data))) {
    const gifLimit = kind === 'banner' ? bannerGifLimit : limits.gif;
    if (data.length > gifLimit.bytes) throw new Error('Изображение превышает допустимый размер.');
    if (!isGifHeader(data)) throw new Error('Нужен файл GIF.');
    const width = data.readUInt16LE(6);
    const height = data.readUInt16LE(8);
    if (!width || !height || width > gifLimit.width || height > gifLimit.height) {
      throw new Error(`GIF должен быть не больше ${gifLimit.width} × ${gifLimit.height}.`);
    }
    return 'gif';
  }
  if (data.length > limit.bytes) throw new Error('Изображение превышает допустимый размер.');
  const dimensions = webPDimensions(data);
  if (!dimensions || dimensions.animated || dimensions.width !== limit.width || dimensions.height !== limit.height) {
    throw new Error(kind === 'banner' ? 'Баннер должен быть WebP 960 × 240 или GIF.' : `Нужен статичный WebP ${limit.width} × ${limit.height}.`);
  }
  return 'webp';
}

export function validateChatWebP(base64: string, maxWidth = 1600, maxHeight = 1600, maxBytes = 220 * 1024): string {
  const data = decodeBase64(base64, maxBytes);
  const dimensions = webPDimensions(data);
  if (!dimensions || dimensions.animated || !dimensions.width || !dimensions.height ||
      dimensions.width > maxWidth || dimensions.height > maxHeight) {
    throw new Error(`Изображение должно быть WebP не больше ${maxWidth} × ${maxHeight} и ${Math.round(maxBytes / 1024)} КБ.`);
  }
  return base64;
}

export function saveAsset(baseDir: string, kind: AssetKind, encoded: string): string {
  const maxDecode = kind === 'banner' ? bannerGifLimit.bytes : limits[kind].bytes;
  const data = decodeBase64(encoded, maxDecode);
  const extension = validateAsset(data, kind);
  const token = crypto.createHash('sha256').update(data).digest('hex') + '.' + extension;
  const directory = path.join(baseDir, 'profile-assets');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, token);
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 });
  }
  return token;
}

export function readAsset(baseDir: string, token: string): { file: string; size: number; type: string } | null {
  if (!/^[a-f0-9]{64}\.(webp|gif)$/.test(token)) return null;
  const file = path.join(baseDir, 'profile-assets', token);
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > bannerGifLimit.bytes) return null;
    return { file, size: stat.size, type: token.endsWith('.gif') ? 'image/gif' : 'image/webp' };
  } catch {
    return null;
  }
}

export function sweepAssets(baseDir: string, config: ServerConfig): void {
  const used = new Set<string>();
  if (config.serverIcon) used.add(config.serverIcon);
  if (config.ownerStyle.icon) used.add(config.ownerStyle.icon);
  for (const badge of config.badges) if (badge.icon) used.add(badge.icon);
  for (const profile of Object.values(config.profiles)) {
    for (const token of [profile.avatar, profile.animatedAvatar, profile.banner]) if (token) used.add(token);
  }
  const directory = path.join(baseDir, 'profile-assets');
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.isFile() && /^[a-f0-9]{64}\.(webp|gif)$/.test(entry.name) && !used.has(entry.name)) {
      try { fs.unlinkSync(path.join(directory, entry.name)); } catch { /* Another request may be replacing it. */ }
    }
  }
}
