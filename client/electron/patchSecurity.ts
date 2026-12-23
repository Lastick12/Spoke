import crypto from 'node:crypto';
import type { UpdateManifest } from '../src/types';
import { publicKey } from './update-key.json';

export const GITHUB_MANIFEST_URL = 'https://github.com/Lastick12/Spoke/releases/latest/download/manifest.json';
export const GITHUB_PACKAGE_URL = 'https://github.com/Lastick12/Spoke/releases/latest/download/client-patch.zip';

const ALLOWED_GITHUB_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

export function isAllowedGithubUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (!ALLOWED_GITHUB_HOSTS.has(url.hostname.toLowerCase())) return null;
    return url;
  } catch {
    return null;
  }
}

export async function fetchGithubAsset(
  fetcher: (input: string, init?: RequestInit) => Promise<Response>,
  initialUrl: string,
  timeoutMs: number,
  userAgent = 'Spoke',
): Promise<Response> {
  let current = isAllowedGithubUrl(initialUrl);
  if (!current) throw new Error('Недопустимый адрес обновления.');
  const signal = AbortSignal.timeout(timeoutMs);
  for (let hop = 0; hop < 5; hop++) {
    const res = await fetcher(current.href, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'User-Agent': userAgent, Accept: 'application/octet-stream, application/json' },
      signal,
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      void res.body?.cancel().catch(() => undefined);
      if (!loc) throw new Error('Некорректное перенаправление при загрузке обновления.');
      const next = isAllowedGithubUrl(new URL(loc, current).href);
      if (!next) throw new Error('Перенаправление обновления на недоверенный адрес отклонено.');
      current = next;
      continue;
    }
    return res;
  }
  throw new Error('Слишком много перенаправлений при загрузке обновления.');
}

export function verifyManifestSignature(manifest: UpdateManifest) {
  try {
    const { version, buildId, builtAt, sha256, sizeBytes, notes, signature } = manifest;
    if (typeof signature !== 'string' || typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version) ||
        typeof buildId !== 'string' || !/^\d{8}-\d{6}$/.test(buildId) ||
        typeof builtAt !== 'string' || !Number.isFinite(Date.parse(builtAt)) ||
        typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) ||
        !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > 32 * 1024 * 1024 ||
        (notes !== undefined && (typeof notes !== 'string' || notes.length > 2000))) return false;
    const body = JSON.stringify(['VC-Windows-x64-v1', version, buildId, builtAt, sha256, sizeBytes, notes || '']);
    return crypto.verify(null, Buffer.from(body), publicKey, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

export function signedUpdate(manifest: UpdateManifest, current: { version: string; buildId: string }) {
  try {
    if (!verifyManifestSignature(manifest)) return false;
    if (!/^\d{8}-\d{6}$/.test(current.buildId) || manifest.buildId <= current.buildId) return false;
    const before = current.version.split('.').map(Number);
    const after = manifest.version.split('.').map(Number);
    const changed = after.findIndex((v, i) => v !== before[i]);
    if (changed !== -1 && after[changed] < before[changed]) return false;
    return true;
  } catch {
    return false;
  }
}

export async function readPatch(response: Response, manifest: UpdateManifest): Promise<Buffer> {
  const size = manifest.sizeBytes;
  const length = response.headers.get('content-length');
  if (!response.ok || !response.body || (length && Number(length) !== size)) {
    throw new Error('Сервер вернул неполное обновление. Повторите попытку.');
  }
  const reader = response.body.getReader();
  const bytes = Buffer.alloc(size);
  let offset = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > size) throw new Error('Размер обновления не совпадает с подписанным.');
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally { await reader.cancel().catch(() => undefined); }
  if (offset !== size || crypto.createHash('sha256').update(bytes).digest('hex') !== manifest.sha256) {
    throw new Error('Контрольная сумма обновления не совпала. Установка отменена.');
  }
  return bytes;
}
