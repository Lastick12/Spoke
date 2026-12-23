import type { ParticipantPresence, ProfileFields, SavedServer, ServerSession, UserSettings } from './types';
import { post } from './network/endpoints';

// A pinned server may be reached over LAN, a tunnel or its public address.
export function profileKey(server: SavedServer | ServerSession) {
  return server.fingerprint ? 'fp:' + server.fingerprint :
    'url:' + ('savedAddress' in server ? server.savedAddress : server.address);
}

export function globalFields(settings: UserSettings): ProfileFields {
  return {
    displayName: settings.displayName, avatarColor: settings.avatarColor, profileStatus: settings.profileStatus,
    about: '', customStatus: '', ...settings.globalProfile,
  };
}

export function fieldsFor(settings: UserSettings, key?: string): ProfileFields {
  const fields = globalFields(settings);
  return key ? { ...fields, ...settings.serverProfiles?.[key] } : fields;
}

export function globalPatch(fields: ProfileFields): Partial<UserSettings> {
  const { displayName, avatarColor, profileStatus, ...globalProfile } = fields;
  return { displayName, avatarColor, profileStatus, globalProfile };
}

export function serverPatch(settings: UserSettings, key: string, fields?: ProfileFields): Partial<UserSettings> {
  const serverProfiles = { ...settings.serverProfiles };
  delete serverProfiles[key];
  if (fields) {
    const shared = globalFields(settings);
    const diff: Partial<ProfileFields> = {};
    for (const k of ['displayName', 'avatarColor', 'profileStatus', 'about', 'customStatus'] as const) {
      if (fields[k] !== shared[k]) Object.assign(diff, { [k]: fields[k] });
    }
    // A GIF and its still frame must always inherit together.
    if ((fields.avatar || '') !== (shared.avatar || '') || (fields.animatedAvatar || '') !== (shared.animatedAvatar || '')) {
      diff.avatar = fields.avatar || '';
      diff.animatedAvatar = fields.animatedAvatar || '';
    }
    if ((fields.banner || '') !== (shared.banner || '')) {
      diff.banner = fields.banner || '';
      diff.bannerType = fields.bannerType || 'image/webp';
    }
    if (Object.keys(diff).length) serverProfiles[key] = diff;
  }
  return { serverProfiles, ...(!settings.globalProfile ? { globalProfile: { about: '', customStatus: '' } } : {}) };
}

// Inline edits follow the scope of the field the user is looking at.
export function editVisibleProfile(settings: UserSettings, session: ServerSession, changes: Partial<ProfileFields>) {
  const key = profileKey(session);
  const local = settings.serverProfiles?.[key];
  const shared = globalFields(settings);
  const fields = fieldsFor(settings, key);
  for (const k of Object.keys(changes) as (keyof ProfileFields)[]) {
    if (changes[k] === fields[k]) continue;
    const group = k === 'bannerType' ? 'banner' : k === 'animatedAvatar' ? 'avatar' : k;
    if (!local || !(group in local)) Object.assign(shared, { [k]: changes[k] });
  }
  const patch = globalPatch(shared);
  if (!local) return patch;
  return { ...patch, ...serverPatch({ ...settings, ...patch }, key, { ...shared, ...local, ...changes }) };
}

async function sameImage(encoded: string, token: string) {
  const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return token.split('.')[0] === Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
}

// Only send changed fields, after the coordinator has issued a live session ticket.
export async function publishProfile(session: ServerSession, profile: ProfileFields,
  remote: ParticipantPresence, signal: AbortSignal) {
  const ticket = session.ticket;
  if (!ticket) return;
  const patch: Record<string, string> = {};
  if (profile.profileStatus !== (remote.status || 'online')) patch.status = profile.profileStatus;
  if (profile.avatarColor !== remote.avatarColor) patch.avatarColor = profile.avatarColor;
  for (const k of ['about', 'customStatus'] as const) {
    if (profile[k] !== (remote[k] || '')) patch[k] = profile[k];
  }
  for (const k of ['avatar', 'animatedAvatar', 'banner'] as const) {
    const data = profile[k] || '', token = remote[k] || '';
    if (!data && !token) continue;
    if (data && token && await sameImage(data, token)) continue;
    patch[k] = data;
  }
  if (Object.keys(patch).length && !signal.aborted && ticket === session.ticket) {
    await post(session.baseUrl, '/api/profile', { ticket, ...patch }, signal);
  }
}
