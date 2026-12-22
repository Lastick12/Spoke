import crypto from 'node:crypto';
import type { UpdateManifest } from '../src/types';
import { publicKey } from './update-key.json';

export function signedUpdate(manifest: UpdateManifest, current: { version: string; buildId: string }) {
  try {
    const { version, buildId, builtAt, sha256, sizeBytes, notes, signature } = manifest;
    if (typeof signature !== 'string' || typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version) ||
        typeof buildId !== 'string' || !/^\d{8}-\d{6}$/.test(buildId) ||
        !/^\d{8}-\d{6}$/.test(current.buildId) || buildId <= current.buildId ||
        typeof builtAt !== 'string' || !Number.isFinite(Date.parse(builtAt)) ||
        typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) ||
        !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > 32 * 1024 * 1024 ||
        (notes !== undefined && (typeof notes !== 'string' || notes.length > 2000))) return false;
    const before = current.version.split('.').map(Number);
    const after = version.split('.').map(Number);
    const changed = after.findIndex((v, i) => v !== before[i]);
    if (changed !== -1 && after[changed] < before[changed]) return false;
    const body = JSON.stringify(['VC-Windows-x64-v1', version, buildId, builtAt, sha256, sizeBytes, notes || '']);
    return crypto.verify(null, Buffer.from(body), publicKey, Buffer.from(signature, 'base64'));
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
