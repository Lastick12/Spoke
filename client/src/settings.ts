import type { DenoiserEngine, InterfaceTheme, UserSettings } from './types';
import { normalizeThemeBrightness } from './appearance';

type StoredUserSettings = Partial<UserSettings> & {
  rnnoiseEnabled?: boolean;
  theme?: InterfaceTheme;
  backgroundDim?: number;
};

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
  themeBrightness: 75,
  accentColor: '#5865f2',
  density: 'comfortable',
  backgroundImage: '',
  backgroundVisibility: 35,
  backgroundBlur: 0,
  notificationSounds: {},
  serverAddress: '',
  password: '',
  savedServers: [],
  autoConnect: false,
  launchAtStartup: false,
  minimizeToTray: true,
  checkGithubUpdates: true,
  inputDeviceId: 'default',
  outputDeviceId: 'default',
  denoiser: 'rnnoise',
  inputGainPct: 100,
  highPassEnabled: true,
  compressorEnabled: true,
  clarityEqEnabled: false,
  echoCancellation: false,
  autoGainControl: false,
  audioPresetVersion: 2,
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
  volumeBeforeMute: {},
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

function migrateDenoiser(saved: StoredUserSettings): DenoiserEngine {
  if ((saved.audioPresetVersion ?? 1) < 2 && (!saved.denoiser || saved.denoiser === 'gtcrn')) {
    return 'rnnoise';
  }
  if (
    saved.denoiser === 'gtcrn' ||
    saved.denoiser === 'rnnoise' ||
    saved.denoiser === 'webrtc' ||
    saved.denoiser === 'off'
  ) {
    return saved.denoiser;
  }
  if (saved.rnnoiseEnabled === false) return 'webrtc';
  return 'rnnoise';
}

function migrateBackgroundVisibility(saved: StoredUserSettings | null) {
  const value = Number(saved?.backgroundVisibility);
  if (Number.isFinite(value)) return Math.max(0, Math.min(60, Math.round(value)));
  const legacyDim = Number(saved?.backgroundDim);
  if (!Number.isFinite(legacyDim)) return DEFAULT_SETTINGS.backgroundVisibility;
  return Math.max(15, Math.min(60, Math.round(15 + (80 - legacyDim) / 80 * 45)));
}

export async function loadUserSettings(): Promise<UserSettings> {
  let saved: StoredUserSettings | null = null;
  try {
    if (window.vcAPI) {
      saved = (await window.vcAPI.loadSettings()) as StoredUserSettings | null;
    } else {
      const raw = localStorage.getItem(STORAGE_KEY);
      saved = raw ? (JSON.parse(raw) as StoredUserSettings) : null;
    }
  } catch {
    throw new Error('Не удалось открыть профиль. Проверьте доступ к файлам и учётную запись Windows. Данные не перезаписаны.');
  }

  const identity = saved?.identity || makeIdentity();
  const legacyAudio = Boolean(saved && (saved.audioPresetVersion ?? 1) < 2);
  return {
    ...DEFAULT_SETTINGS,
    ...(saved || {}),
    denoiser: saved ? migrateDenoiser(saved) : DEFAULT_SETTINGS.denoiser,
    echoCancellation: legacyAudio ? false : (saved?.echoCancellation ?? DEFAULT_SETTINGS.echoCancellation),
    audioPresetVersion: 2,
    identity,
    avatarColor: saved?.avatarColor || pickAvatarColorForIdentity(identity),
    profileStatus: ['online','away','dnd','invisible'].includes(saved?.profileStatus || '') ? saved!.profileStatus! : 'online',
    themeBrightness: saved?.themeBrightness != null
      ? normalizeThemeBrightness(saved.themeBrightness)
      : saved?.theme === 'light' ? 0 : saved?.theme === 'amoled' ? 100 : 75,
    accentColor: /^#[0-9a-f]{6}$/i.test(saved?.accentColor || '') ? saved!.accentColor! : DEFAULT_SETTINGS.accentColor,
    density: saved?.density === 'compact' ? 'compact' : 'comfortable',
    backgroundImage: /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/.test(saved?.backgroundImage || '') ? saved!.backgroundImage! : '',
    backgroundVisibility: migrateBackgroundVisibility(saved),
    backgroundBlur: Math.max(0, Math.min(20, Number(saved?.backgroundBlur ?? 0))),
    notificationSounds: { ...(saved?.notificationSounds || {}) },
    savedServers: Array.isArray(saved?.savedServers) ? saved.savedServers : [],
    userVolumes: { ...(saved?.userVolumes || {}) },
    streamVolumes: { ...(saved?.streamVolumes || {}) },
    volumeBeforeMute: { ...(saved?.volumeBeforeMute || {}) },
    checkGithubUpdates: saved?.checkGithubUpdates !== false,
    sharePreset: {
      ...DEFAULT_SETTINGS.sharePreset,
      ...(saved?.sharePreset || {}),
    },
  };
}

let persisted = false;
export async function saveUserSettings(settings: UserSettings, patch: Partial<UserSettings>): Promise<boolean> {
  try {
    if (window.vcAPI) {
      // The first save carries all defaults and migrations. Later slider changes
      // don't copy a background, avatar, banner or sound file through IPC.
      const ok = await window.vcAPI.saveSettings(persisted ? patch : settings);
      persisted = ok;
      return ok;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    return true;
  } catch {
    persisted = false;
    return false;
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
