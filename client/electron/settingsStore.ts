import { safeStorage } from 'electron';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';

const bulky = ['backgroundImage','globalProfile','serverProfiles','notificationSounds'] as const;
const continuous = new Set(['inputGainPct','vadThreshold','userVolumes','streamVolumes','volumeBeforeMute',
  'accentColor','backgroundBlur','backgroundVisibility','themeBrightness']);
type Data = Record<string, unknown>;

// Keep large fields in separate, encrypted, immutable files. Switch the index
// atomically, then retire only the files it used to reference.
export function settingsStore(root: string) {
  const file = path.join(root, 'vc-settings.json');
  const media = path.join(root, 'profile-media');
  const asset = (id: string) => {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid profile file');
    return path.join(media, id + '.dpapi');
  };
  let saved: Data | undefined;
  let refs: Record<string, string> = {};
  let dirty = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let waiting: ((ok: boolean) => void)[] = [];

  function load(): Data {
    if (saved) return saved;
    if (!fs.existsSync(file)) return saved = {};
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const data = typeof raw.protectedSettings === 'string'
      ? JSON.parse(safeStorage.decryptString(Buffer.from(raw.protectedSettings, 'base64'))) : raw;
    const index = data.mediaFiles ?? {};
    for (const key of bulky) {
      if (index[key]) {
        data[key] = JSON.parse(safeStorage.decryptString(fs.readFileSync(asset(index[key]))));
        refs[key] = index[key];
      } else if (data[key]) dirty.add(key);
    }
    delete data.mediaFiles;
    return saved = data;
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!dirty.size || !saved) return true;
    const created: string[] = [];
    let ok = false;
    try {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows storage unavailable');
      const next = { ...refs };
      const data = { ...saved };
      for (const key of bulky) {
        const value = data[key];
        delete data[key];
        if (!dirty.has(key)) continue;
        delete next[key];
        if (value && (typeof value !== 'object' || Object.keys(value).length)) {
          fs.mkdirSync(media, {recursive:true});
          const id = randomUUID();
          fs.writeFileSync(asset(id), safeStorage.encryptString(JSON.stringify(value)), {flag:'wx'});
          created.push(id);
          next[key] = id;
        }
      }
      const protectedSettings = safeStorage.encryptString(JSON.stringify({ ...data, mediaFiles: next })).toString('base64');
      fs.writeFileSync(file + '.tmp', JSON.stringify({protectedSettings}), 'utf8');
      fs.renameSync(file + '.tmp', file);
      const old = refs;
      refs = next;
      dirty.clear();
      ok = true;
      for (const key of bulky) {
        if (old[key] && old[key] !== refs[key]) {
          try { fs.unlinkSync(asset(old[key])); } catch { /* an orphan is harmless */ }
        }
      }
    } catch {
      for (const id of created) try { fs.unlinkSync(asset(id)); } catch { /* best effort */ }
    }
    for (const resolve of waiting) resolve(ok);
    waiting = [];
    return ok;
  }

  function save(patch: Data) {
    saved = {...load(), ...patch};
    const keys = Object.keys(patch);
    if (!keys.length) return true;
    keys.forEach(key => dirty.add(key));
    if (!keys.every(k => continuous.has(k))) return flush();
    clearTimeout(timer);
    timer = setTimeout(flush, 375);
    return new Promise<boolean>(resolve => waiting.push(resolve));
  }
  return { load, save, flush };
}
