import type { DenoiserEngine, UserSettings } from './types';

function makeIdentity(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `u_${rand}`;
}

export const AVATAR_PALETTE = [
  '#5865f2',
  '#3b82f6',
  '#06b6d4',
  '#10b981',
  '#f59e0b',
  '#f97316',
  '#ec4899',
  '#8b5cf6',
] as const;

export function pickAvatarColorForIdentity(identity: string): string {
  let hash = 0;
  for (let i = 0; i < identity.length; i++) {
    hash = (hash * 31 + identity.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

export const DEFAULT_SETTINGS: UserSettings = {
  identity: makeIdentity(),
  displayName: '',
  avatarColor: '#5865f2',
  profileStatus: 'online',
  theme: 'dark',
  accentColor: '#5865f2',
  density: 'comfortable',
  backgroundImage: '',
  backgroundDim: 35,
  backgroundBlur: 0,
  notificationSounds: {},
  serverAddress: '',
  password: '',
  savedServers: [],
  autoConnect: false,
  launchAtStartup: false,
  minimizeToTray: true,
  inputDeviceId: 'default',
  outputDeviceId: 'default',
  denoiser: 'gtcrn',
  inputGainPct: 100,
  highPassEnabled: true,
  compressorEnabled: true,
  clarityEqEnabled: false,
  echoCancellation: true,
  autoGainControl: false,
  inputMode: 'vad',
  vadThreshold: 12,
  muteHotkey: 'F7',
  deafenHotkey: 'F8',
  pttKey: 'Mouse4',
  transportMode: 'auto',
  devMode: false,
  voiceOnly: false,
  soundEffects: true,
  userVolumes: {},
  streamVolumes: {},
  sharePreset: {
    resolution: '1080p',
    fps: 60,
    bitrateMbps: 6,
    codec: 'h264',
    scenario: 'game',
    withAudio: true,
    isolateWindowAudio: true,
  },
};

const STORAGE_KEY = 'vc_client_settings_v1';

function migrateDenoiser(saved: Partial<UserSettings> & { rnnoiseEnabled?: boolean }): DenoiserEngine {
  if (
    saved.denoiser === 'gtcrn' ||
    saved.denoiser === 'rnnoise' ||
    saved.denoiser === 'webrtc' ||
    saved.denoiser === 'off'
  ) {
    return saved.denoiser;
  }
  if (saved.rnnoiseEnabled === false) return 'webrtc';
  return 'gtcrn';
}

export async function loadUserSettings(): Promise<UserSettings> {
  let saved: (Partial<UserSettings> & { rnnoiseEnabled?: boolean }) | null = null;
  try {
    if (window.vcAPI) {
      saved = (await window.vcAPI.loadSettings()) as (Partial<UserSettings> & { rnnoiseEnabled?: boolean }) | null;
    } else {
      const raw = localStorage.getItem(STORAGE_KEY);
      saved = raw ? (JSON.parse(raw) as Partial<UserSettings> & { rnnoiseEnabled?: boolean }) : null;
    }
  } catch {
    saved = null;
  }

  const identity = saved?.identity || makeIdentity();
  return {
    ...DEFAULT_SETTINGS,
    ...(saved || {}),
    denoiser: saved ? migrateDenoiser(saved) : DEFAULT_SETTINGS.denoiser,
    identity,
    avatarColor: saved?.avatarColor || pickAvatarColorForIdentity(identity),
    profileStatus: ['online','away','dnd','invisible'].includes(saved?.profileStatus || '') ? saved!.profileStatus! : 'online',
    theme: ['dark','light','amoled'].includes(saved?.theme || '') ? saved!.theme! : 'dark',
    accentColor: /^#[0-9a-f]{6}$/i.test(saved?.accentColor || '') ? saved!.accentColor! : DEFAULT_SETTINGS.accentColor,
    density: saved?.density === 'compact' ? 'compact' : 'comfortable',
    backgroundImage: /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/.test(saved?.backgroundImage || '') ? saved!.backgroundImage! : '',
    backgroundDim: Math.max(0, Math.min(80, Number(saved?.backgroundDim ?? 35))),
    backgroundBlur: Math.max(0, Math.min(20, Number(saved?.backgroundBlur ?? 0))),
    notificationSounds: { ...(saved?.notificationSounds || {}) },
    savedServers: Array.isArray(saved?.savedServers) ? saved.savedServers : [],
    userVolumes: { ...(saved?.userVolumes || {}) },
    streamVolumes: { ...(saved?.streamVolumes || {}) },
    sharePreset: {
      ...DEFAULT_SETTINGS.sharePreset,
      ...(saved?.sharePreset || {}),
    },
  };
}

export async function saveUserSettings(settings: UserSettings): Promise<void> {
  try {
    if (window.vcAPI) {
      await window.vcAPI.saveSettings(settings);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    }
  } catch (err) {
    console.warn('[Settings] Failed to persist:', err);
  }
}

// All invitations require encrypted transport, including local networks.
export function normalizeServerUrl(input: string): string {
  const value = input.trim();
  if (!value || /[\s\\?#@]/.test(value)) return '';
  try {
    const explicit = /^https?:\/\//i.test(value);
    const url = new URL(explicit ? value : `https://${value}`);
    if (!url.hostname || url.username || url.password || url.pathname !== '/' ||
        url.search || url.hash || url.port === '0' || url.hostname.includes(':')) return '';
    if (url.protocol !== 'https:') return '';
    if (!explicit) {
      url.port = value.match(/:(\d+)\/?$/)?.[1] || '7890';
    }
    return url.origin;
  } catch {
    return '';
  }
}

export function buildInviteString(address: string, password: string, fingerprint?: string, lan?: string, mediaKey?: string): string {
  const url = new URL(normalizeServerUrl(address));
  const secure = url.protocol === 'https:';
  const params = new URLSearchParams({ p: password.trim() });
  if (secure && lan) {
    const [first, ...others] = lan.split(',');
    params.set('lan', first);
    if (others.length) params.set('via', others.join(','));
  }
  if (secure && fingerprint) params.set('fp', fingerprint);
  return `${secure ? 'vcs' : 'vc'}://${url.hostname}:${url.port || (secure ? 443 : 80)}?${params}${mediaKey ? "#k=" + mediaKey : ""}`;
}

export function parseInviteString(raw: string): { address: string; password: string; fingerprint?: string; lan?: string; mediaKey?: string;room?:string } | null {
  const value = raw.trim();
  if (!/^vcs?:\/\//i.test(value)) return null;
  try {
    const secure = /^vcs:/i.test(value);
    const parsed = new URL(value.replace(/^vcs?:/i, 'https:'));
    if (!parsed.hostname || parsed.username || parsed.password || parsed.pathname !== '/' || !secure || (parsed.hash && !/^#k=[A-Za-z0-9_-]{43}$/.test(parsed.hash))) return null;
    const port = parsed.port || (/:\d+(?:\/|\?|$)/.test(value.split('?')[0]) ? '443' : '7890');
    const address = normalizeServerUrl(`${secure ? 'https' : 'http'}://${parsed.hostname}:${port}`);
    const fingerprint = parsed.searchParams.get('fp')?.toLowerCase() || undefined;
    if (!address || (fingerprint && (!secure || !/^[0-9a-f]{64}$/.test(fingerprint)))) return null;
    const password = parsed.searchParams.get('p') || parsed.searchParams.get('password') || '';
    const lan = secure ? [parsed.searchParams.get('lan'), parsed.searchParams.get('via')]
      .filter(Boolean).join(',').split(',').slice(0, 6).join(',') || undefined : undefined;
    return { address, password, fingerprint, lan, ...(parsed.searchParams.get('room')?{room:parsed.searchParams.get('room')!}:{}), mediaKey: parsed.hash.slice(3) || undefined };
  } catch {
    return null;
  }
}
