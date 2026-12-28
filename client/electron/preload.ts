import { contextBridge, ipcRenderer } from 'electron';

export interface HotkeyUpdatePayload {
  mute: string;
  deafen: string;
  ptt: string;
  inputMode: 'vad' | 'ptt';
}

export interface DesktopSourceDTO {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  thumbnail: string;
  appIcon: string | null;
}

import type { HostOptions, HostStatus } from '../src/types';
const api = {
  onWake: (cb: () => void) => {
    const wake = () => cb();
    ipcRenderer.on('system:wake', wake);
    return () => { ipcRenderer.removeListener('system:wake', wake); };
  },
  hostStats: (id: string) => ipcRenderer.invoke('host:stats', id),
  discover: () => ipcRenderer.invoke('host:discover'),
  backupHost: (id: string, password: string) => ipcRenderer.invoke('host:backup', {id, password}),
  restoreHost: (password: string) => ipcRenderer.invoke('host:restore', password),
  diagnostics: (stats: object, lobby: boolean) => ipcRenderer.invoke('app:diagnostics', stats, lobby),
  hostNetworks: () => ipcRenderer.invoke('host:networks'),
  prove: (nonce:string) => ipcRenderer.invoke('device:proof',nonce),
  copyInvite: (value: string) => ipcRenderer.invoke('invite:copy', value),
  openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke('app:open-external', url),
  copyImage: (png: string): Promise<boolean> => ipcRenderer.invoke('app:copy-image', png),
  hostStatus: (): Promise<HostStatus[]> => ipcRenderer.invoke('host:status'),
  startHost: (options: HostOptions): Promise<string | undefined> => ipcRenderer.invoke('host:start', options),
  stopHost: (id?: string): Promise<void> => ipcRenderer.invoke('host:stop', id),
  deleteHost: (id: string): Promise<void> => ipcRenderer.invoke('host:delete', id),
  onHost: (cb: (status: HostStatus[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: HostStatus[]) => cb(state);
    ipcRenderer.on('host:changed', listener);
    return () => { ipcRenderer.removeListener('host:changed', listener); };
  },
  trustEndpoint: (base: string, fingerprint?: string, lan?: string): Promise<string> =>
    ipcRenderer.invoke('server:trust', base, fingerprint, lan),
  retainEndpoints: (urls: string[]): Promise<void> => ipcRenderer.invoke('server:retain', urls),
  loadSettings: (): Promise<Record<string, unknown> | null> => ipcRenderer.invoke('settings:load'),
  saveSettings: (data: Record<string, unknown>): Promise<boolean> => ipcRenderer.invoke('settings:save', data),
  updateHotkeys: (cfg: HotkeyUpdatePayload): Promise<{ ok: boolean; errors: string[] }> =>
    ipcRenderer.invoke('hotkeys:update', cfg),
  updateTrayState: (state: {
    inVoice: boolean;
    roomName: string | null;
    muted: boolean;
    deafened: boolean;
    minimizeToTray: boolean;
  }): Promise<boolean> => ipcRenderer.invoke('tray:update-state', state),
  setAutostart: (enabled: boolean): Promise<boolean> => ipcRenderer.invoke('app:set-autostart', enabled),
  capturePttOnce: (): Promise<string | null> => ipcRenderer.invoke('hotkeys:capture-ptt-once'),
  getLocalBuildInfo: (): Promise<{ version: string; buildId: string; isPackaged: boolean }> =>
    ipcRenderer.invoke('update:get-build-info'),
  verifyUpdate: (manifest: import('../src/types').UpdateManifest): Promise<boolean> =>
    ipcRenderer.invoke('update:verify', manifest),
  checkGithubUpdate: (): Promise<import('../src/types').GithubUpdateCheckResult> =>
    ipcRenderer.invoke('update:check-github'),
  applyUpdate: (payload: {
    source?: 'server' | 'github';
    packageUrl?: string;
    password?: string;
    manifest: import('../src/types').UpdateManifest;
  }): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('update:apply', payload),
  startNativeLoopback: (options?: {
    targetSourceId?: string;
    isolateWindow?: boolean;
  }): Promise<{ ok: boolean; mode?: 'window-pid' | 'system-exclude'; pid?: number; error?: string }> =>
    ipcRenderer.invoke('loopback:start', options),
  stopNativeLoopback: (): Promise<boolean> => ipcRenderer.invoke('loopback:stop'),
  onLoopbackPcm: (cb: (chunk: Uint8Array) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, chunk: Uint8Array) => cb(chunk);
    ipcRenderer.on('loopback:pcm', handler);
    return () => ipcRenderer.removeListener('loopback:pcm', handler);
  },
  getDesktopSources: (): Promise<DesktopSourceDTO[]> => ipcRenderer.invoke('desktop:get-sources'),
  prepareScreenShare: (payload: { sourceId: string; withAudio: boolean }): Promise<boolean> =>
    ipcRenderer.invoke('desktop:prepare-share', payload),
  onToggleMute: (cb: () => void): (() => void) => {
    const handler = () => cb();
    ipcRenderer.on('hotkey:toggle-mute', handler);
    return () => ipcRenderer.removeListener('hotkey:toggle-mute', handler);
  },
  onToggleDeafen: (cb: () => void): (() => void) => {
    const handler = () => cb();
    ipcRenderer.on('hotkey:toggle-deafen', handler);
    return () => ipcRenderer.removeListener('hotkey:toggle-deafen', handler);
  },
  onPttState: (cb: (pressed: boolean) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, pressed: boolean) => cb(pressed);
    ipcRenderer.on('hotkey:ptt-state', handler);
    return () => ipcRenderer.removeListener('hotkey:ptt-state', handler);
  },
};

contextBridge.exposeInMainWorld('vcAPI', api);
