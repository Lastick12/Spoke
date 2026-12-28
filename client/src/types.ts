export type TransportMode = 'auto' | 'tcp';
export type Route = TransportMode | 'relay';
export interface Badge {id:string;name:string;color:string;separate:boolean;rights:string[];icon?:string}
export type PresenceStatus = 'online' | 'away' | 'dnd' | 'invisible';
export type InterfaceTheme = 'dark' | 'light' | 'amoled';
export type InterfaceDensity = 'comfortable' | 'compact';
export type NotificationCue = 'join' | 'leave' | 'stream';
export interface ServerSession {
  chatVersion?: number;
  secureRoles?:boolean; ticket?:string; room?:string;
  baseUrl: string;
  serverName: string;
  password: string;
  fingerprint?: string;
  lan?: string;
  mediaKey?: string;
  protocolVersion: number;
  management?: boolean;
  role?: "owner" | "admin" | "guest";
  guestPassword?: string;
  savedAddress: string;
  hostId?: string;
  inviteAddress: string;
  turn: string | null;
}
export type InputMode = 'vad' | 'ptt';
export type VideoCodecChoice = 'h264' | 'av1' | 'vp8' | 'vp9';
export type ShareResolution = '720p' | '1080p' | '1440p' | 'native';
export type ShareScenario = 'game' | 'cinema';
export type DenoiserEngine = 'gtcrn' | 'rnnoise' | 'webrtc' | 'off';

export interface UpdateManifest {
  version: string;
  buildId: string;
  builtAt: string;
  sha256: string;
  sizeBytes: number;
  notes?: string;
  signature: string;
}

export type UpdateSource = 'server' | 'github';
export type StreamQualityMode = 'auto' | 'high' | 'medium' | 'low';

export interface RoomChatMessage {
  id: string;
  roomId: string;
  identity: string;
  name: string;
  time: number;
  text: string;
  image?: string;
  hasImage?: boolean;
  expired?: boolean;
  replyTo?: string;
  reactions?: Record<string, string[]>;
}

export interface GithubUpdateCheckResult {
  ok: boolean;
  available: boolean;
  manifest?: UpdateManifest;
  upToDate?: boolean;
  latestVersion?: string;
  error?: string;
}

export interface ParticipantPresence {
  badges?:string[]; rank?:number;
  role?: ServerSession['role'];
  mic?: boolean;
  screen?: boolean;
  identity: string;
  name: string;
  roomId: string | null;
  muted: boolean;
  deafened: boolean;
  streaming: boolean;
  streamTitle?: string | null;
  avatarColor?: string | null;
  avatar?: string;
  animatedAvatar?: string;
  banner?: string;
  about?: string;
  customStatus?: string;
  status?: PresenceStatus;
  speaking: boolean;
}

export interface RoomInfo {
  category?:string;
  limit?:number; allowed?:string[]; bitrate?:number;
  id: string;
  name: string;
  isDefault?: boolean;
  participants: ParticipantPresence[];
}

export interface SavedServer {
  id: string;
  hostId?: string;
  label: string;
  address: string;
  password: string;
  fingerprint?: string;
  lan?: string;
  mediaKey?: string;
  fallback?: boolean;
}

export interface GlobalProfile {
  about: string;
  customStatus: string;
  avatar?: string;
  animatedAvatar?: string;
  banner?: string;
  bannerType?: 'image/webp' | 'image/gif';
}

export type ProfileFields = GlobalProfile & {
  displayName: string;
  avatarColor: string;
  profileStatus: PresenceStatus;
};

export interface UserSettings {
  identity: string;
  displayName: string;
  avatarColor: string;
  profileStatus: PresenceStatus;
  globalProfile?: GlobalProfile;
  serverProfiles?: Record<string, Partial<ProfileFields>>;
  railOrder?: string[];
  themeBrightness: number;
  accentColor: string;
  density: InterfaceDensity;
  backgroundImage: string;
  backgroundVisibility: number;
  backgroundBlur: number;
  notificationSounds: Partial<Record<NotificationCue, string>>;
  serverAddress: string;
  fingerprint?: string;
  lan?: string;
  mediaKey?: string;
  password: string;
  savedServers: SavedServer[];
  autoConnect: boolean;
  launchAtStartup: boolean;
  minimizeToTray: boolean;
  checkGithubUpdates: boolean;
  inputDeviceId: string;
  outputDeviceId: string;
  denoiser: DenoiserEngine;
  inputGainPct: number; // 0..400
  highPassEnabled: boolean;
  compressorEnabled: boolean;
  clarityEqEnabled: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  inputMode: InputMode;
  vadThreshold: number; // 0..100
  muteHotkey: string;
  deafenHotkey: string;
  pttKey: string;
  transportMode: TransportMode;
  devMode: boolean;
  preferredDenoiser?: Exclude<DenoiserEngine, 'off'>;
  audioPresetVersion?: number;
  voiceOnly: boolean;
  soundEffects: boolean;
  userVolumes: Record<string, number>; // identity -> 0..200
  streamVolumes: Record<string, number>; // identity -> 0..200
  volumeBeforeMute: Record<string, number>; // voice:<identity> or stream:<identity>
  sharePreset: {
    resolution: ShareResolution;
    fps: 30 | 60;
    bitrateMbps: 2 | 4 | 6 | 8 | 12 | 15;
    codec: VideoCodecChoice;
    scenario: ShareScenario;
    withAudio: boolean;
    isolateWindowAudio: boolean;
  };
}

export interface DesktopSourceItem {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  thumbnail: string;
  appIcon: string | null;
}

export interface NetDiagnostics {
  rttMs: number | null;
  packetLossPct: number | null;
  protocol: 'UDP' | 'TCP' | 'TURN/TLS' | '—';
  audioLossPct?: number | null;
  jitterMs?: number | null;
  videoBitrateKbps: number | null;
  connectionState: 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
}

export interface TrayStatePayload {
  inVoice: boolean;
  roomName: string | null;
  muted: boolean;
  deafened: boolean;
  minimizeToTray: boolean;
}

export interface HostOptions {
  id?: string;
  resume?: boolean;
  name?: string;
  password?: string;
  addresses?: string[];
  internet?: boolean;
  upnp?: boolean;
  autoStart?: boolean;
  discoverable?: boolean;
  renew?: boolean;
}

export interface HostStatus {
  id: string;
  fingerprint?: string;
  phase: 'idle' | 'starting' | 'running' | 'stopping' | 'error';
  name?: string;
  invite?: string;
  ownerInvite?: string;
  expires?: number;
  addresses?: string[];
  selectedNetworks?: string[];
  warning?: string;
  publicMode?: boolean;
  internet?: boolean;
  upnp?: boolean;
  autoStart?: boolean;
  discoverable?: boolean;
  message?: string;
}

export interface NearbyServer { name: string; fingerprint: string; address: string; port: number }
export interface HostStats {
  users: number; inVoice: number; rooms: number; streams: number; uptime: number;
  cpu: number; memory: number; incoming: number; outgoing: number; samples: number;
}
export interface VcElectronAPI {
  hostStats: (id: string) => Promise<HostStats | null>;
  discover: () => Promise<NearbyServer[]>;
  backupHost: (id: string, password: string) => Promise<boolean>;
  restoreHost: (password: string) => Promise<string | null>;
  diagnostics: (stats: NetDiagnostics, lobby: boolean) => Promise<boolean>;
  hostNetworks: () => Promise<{ name: string; address: string; kind: string }[]>;
  prove: (nonce:string) => Promise<{pub:string;proof:string}>;
  copyInvite: (value: string) => Promise<void>;
  openExternal: (url: string) => Promise<boolean>;
  copyImage: (png: string) => Promise<boolean>;
  hostStatus: () => Promise<HostStatus[]>;
  startHost: (options: HostOptions) => Promise<string | undefined>;
  stopHost: (id?: string) => Promise<void>;
  deleteHost: (id: string) => Promise<void>;
  onHost: (cb: (status: HostStatus[]) => void) => () => void;
  trustEndpoint: (base: string, fingerprint?: string, lan?: string) => Promise<string>;
  retainEndpoints: (urls: string[]) => Promise<void>;
  loadSettings: () => Promise<Partial<UserSettings> | null>;
  saveSettings: (data: Partial<UserSettings>) => Promise<boolean>;
  updateHotkeys: (cfg: {
    mute: string;
    deafen: string;
    ptt: string;
    inputMode: InputMode;
  }) => Promise<{ ok: boolean; errors: string[] }>;
  updateTrayState: (state: TrayStatePayload) => Promise<boolean>;
  setAutostart: (enabled: boolean) => Promise<boolean>;
  capturePttOnce: () => Promise<string | null>;
  getLocalBuildInfo: () => Promise<{ version: string; buildId: string; isPackaged: boolean }>;
  verifyUpdate: (manifest: UpdateManifest) => Promise<boolean>;
  checkGithubUpdate: () => Promise<GithubUpdateCheckResult>;
  applyUpdate: (payload: {
    source?: UpdateSource;
    packageUrl?: string;
    password?: string;
    manifest: UpdateManifest;
  }) => Promise<{ ok: boolean; error?: string }>;
  startNativeLoopback: (options?: {
    targetSourceId?: string;
    isolateWindow?: boolean;
  }) => Promise<{ ok: boolean; mode?: 'window-pid' | 'system-exclude'; pid?: number; error?: string }>;
  stopNativeLoopback: () => Promise<boolean>;
  onLoopbackPcm: (cb: (chunk: Uint8Array) => void) => () => void;
  getDesktopSources: () => Promise<DesktopSourceItem[]>;
  prepareScreenShare: (payload: { sourceId: string; withAudio: boolean }) => Promise<boolean>;
  onToggleMute: (cb: () => void) => () => void;
  onToggleDeafen: (cb: () => void) => () => void;
  onWake: (cb: () => void) => () => void;
  onPttState: (cb: (pressed: boolean) => void) => () => void;
}

declare global {
  interface Window {
    vcAPI?: VcElectronAPI;
  }
}
