import { clipboard, ClipboardItem } from 'electron';
import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  powerMonitor,
  net,
  protocol,
  session,
  safeStorage,
  shell,
  Tray,
} from 'electron';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { settingsStore } from './settingsStore';
import { installHost } from './host';
import { installServerTrust } from './trust';
import {
  fetchGithubAsset,
  GITHUB_MANIFEST_URL,
  GITHUB_PACKAGE_URL,
  readPatch,
  signedUpdate,
  verifyManifestSignature,
} from './patchSecurity';
import type { UpdateManifest } from '../src/types';
import installerScript from './apply-update.ps1';

// Register custom secure scheme so WASM (RNNoise), AudioWorklet, and WebRTC work identically in packaged builds
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'vcapp',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

interface PendingShare {
  sourceId: string;
  expires: number;
}

interface HotkeyConfig {
  mute: string;
  deafen: string;
  ptt: string;
  inputMode: 'vad' | 'ptt';
}

interface TrayState {
  inVoice: boolean;
  roomName: string | null;
  muted: boolean;
  deafened: boolean;
  minimizeToTray: boolean;
}

let mainWindow: BrowserWindow | null = null;
const streamWindows = new WeakSet<Electron.WebContents>();
let tray: Tray | null = null;
let isQuitting = false;
let pendingShare: PendingShare | null = null;
let trayState: TrayState = {
  inVoice: false,
  roomName: null,
  muted: false,
  deafened: false,
  minimizeToTray: true,
};
let currentHotkeys: HotkeyConfig = {
  mute: 'F7',
  deafen: 'F8',
  ptt: 'Mouse4',
  inputMode: 'vad',
};
let pttPressed = false;
let uiohookStarted = false;

function buildAppIcon(): Electron.NativeImage {
  return nativeImage.createFromPath(path.join(__dirname, '../assets/icons/app-64.png'));
}

function buildTrayIcon(): Electron.NativeImage {
  const scheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  const state = trayState.deafened || trayState.muted ? 'muted' : trayState.inVoice ? 'active' : 'idle';
  return nativeImage.createFromPath(path.join(__dirname, `../assets/icons/tray-${scheme}-${state}-32.png`));
}

function showMainWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function refreshTray(): void {
  if (!tray) return;
  tray.setImage(buildTrayIcon());

  const statusLine = trayState.inVoice
    ? `В комнате: ${trayState.roomName || 'Голос'}${trayState.deafened ? ' (звук выкл.)' : trayState.muted ? ' (микрофон выключен)' : ''}`
    : 'Не в голосовой комнате';
  tray.setToolTip(`Spoke - ${statusLine}`);

  const menu = Menu.buildFromTemplate([
    { label: 'Открыть Spoke', click: () => showMainWindow() },
    { type: 'separator' },
    {
      label: 'Выключить микрофон (Mute)',
      type: 'checkbox',
      checked: trayState.muted,
      click: () => mainWindow?.webContents.send('hotkey:toggle-mute'),
    },
    {
      label: 'Выключить звук (Deafen)',
      type: 'checkbox',
      checked: trayState.deafened,
      click: () => mainWindow?.webContents.send('hotkey:toggle-deafen'),
    },
    { type: 'separator' },
    {
      label: 'Выйти полностью',
      click: () => {
        isQuitting = true;
        stopActiveLoopback();
        globalShortcut.unregisterAll();
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function initTray(): void {
  if (tray) return;
  tray = new Tray(buildTrayIcon());
  nativeTheme.on('updated', refreshTray);
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
  refreshTray();
}

// Lazy-loaded uiohook-napi so missing hook permissions never crash the app
interface UiohookLike {
  on: (event: string, listener: (e: { keycode?: number; button?: number }) => void) => void;
  off?: (event: string, listener: (e: { keycode?: number; button?: number }) => void) => void;
  removeListener?: (event: string, listener: (e: { keycode?: number; button?: number }) => void) => void;
  start: () => void;
  stop: () => void;
}
let uiohook: UiohookLike | null = null;
let UiohookKeyMap: Record<string, number> = {};
let UiohookReverseMap: Record<number, string> = {};
let pttCaptureCallback: ((keyName: string | null) => void) | null = null;

interface LoopbackCaptureInstance {
  readonly lastError: string | null;
  start: (processId: number, cb: (chunk: Buffer) => void) => void;
  startSystemAudio: (cb: (chunk: Buffer) => void, excludeProcessId?: number) => void;
  stop: () => void;
}
let activeLoopback: LoopbackCaptureInstance | null = null;

function resolveWindowPidFromSourceId(sourceId?: string): Promise<number | null> {
  if (!sourceId || !sourceId.startsWith('window:')) return Promise.resolve(null);
  const parts = sourceId.split(':');
  const hwndStr = parts[1];
  if (!hwndStr || !/^\d+$/.test(hwndStr)) return Promise.resolve(null);

  const psExe = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  const psCode = [
    `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class VcWinPid { [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid); }'`,
    `$pidOut = [uint32]0`,
    `[VcWinPid]::GetWindowThreadProcessId([IntPtr]::new([int64]${hwndStr}), [ref]$pidOut) | Out-Null`,
    `Write-Output $pidOut`,
  ].join('\n');
  const encoded = Buffer.from(psCode, 'utf16le').toString('base64');

  return new Promise((resolve) => {
    execFile(
      psExe,
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 3000 },
      (err, stdout) => {
        if (err) {
          resolve(null);
          return;
        }
        const parsed = Number.parseInt(String(stdout || '').trim(), 10);
        if (Number.isFinite(parsed) && parsed > 0 && parsed !== process.pid) {
          resolve(parsed);
        } else {
          resolve(null);
        }
      },
    );
  });
}

function stopActiveLoopback(): void {
  if (!activeLoopback) return;
  const inst = activeLoopback;
  activeLoopback = null;
  try {
    inst.stop();
  } catch (err) {
    console.warn('[Loopback] stop error:', err);
  }
}

function initUiohook(): void {
  if (uiohookStarted) return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('uiohook-napi') as { uIOhook: UiohookLike; UiohookKey: Record<string, number> };
    uiohook = mod.uIOhook;
    UiohookKeyMap = mod.UiohookKey || {};
    UiohookReverseMap = {};
    for (const [k, code] of Object.entries(UiohookKeyMap)) {
      if (typeof code === 'number' && !UiohookReverseMap[code]) {
        UiohookReverseMap[code] = k;
      }
    }

    const matchPttKey = (keycode?: number): boolean => {
      if (!keycode || currentHotkeys.inputMode !== 'ptt') return false;
      const target = currentHotkeys.ptt;
      if (!target || target.startsWith('Mouse')) return false;
      const expected = resolveUiohookKeycode(target);
      return expected !== null && keycode === expected;
    };

    const matchPttMouse = (button?: number): boolean => {
      if (!button || currentHotkeys.inputMode !== 'ptt') return false;
      if (currentHotkeys.ptt === 'Mouse4') return button === 4;
      if (currentHotkeys.ptt === 'Mouse5') return button === 5;
      if (currentHotkeys.ptt === 'MouseMiddle') return button === 3;
      return false;
    };

    const setPtt = (active: boolean) => {
      if (pttPressed === active) return;
      pttPressed = active;
      mainWindow?.webContents.send('hotkey:ptt-state', active);
    };

    uiohook.on('keydown', (e) => {
      if (pttCaptureCallback && typeof e.keycode === 'number') {
        const cb = pttCaptureCallback;
        pttCaptureCallback = null;
        const name = UiohookReverseMap[e.keycode] || null;
        cb(name === 'Escape' ? null : name);
        return;
      }
      if (matchPttKey(e.keycode)) setPtt(true);
    });
    uiohook.on('keyup', (e) => {
      if (matchPttKey(e.keycode)) setPtt(false);
    });
    uiohook.on('mousedown', (e) => {
      if (pttCaptureCallback && (e.button === 3 || e.button === 4 || e.button === 5)) {
        const cb = pttCaptureCallback;
        pttCaptureCallback = null;
        const name = e.button === 3 ? 'MouseMiddle' : e.button === 4 ? 'Mouse4' : 'Mouse5';
        cb(name);
        return;
      }
      if (matchPttMouse(e.button)) setPtt(true);
    });
    uiohook.on('mouseup', (e) => {
      if (matchPttMouse(e.button)) setPtt(false);
    });

    uiohook.start();
    uiohookStarted = true;
  } catch (err) {
    console.warn('[VC] uiohook-napi unavailable, PTT global hold disabled:', err);
  }
}

function resolveUiohookKeycode(name: string): number | null {
  const aliases: Record<string, string> = {
    Backquote: 'Backquote',
    '`': 'Backquote',
    CapsLock: 'CapsLock',
    Tab: 'Tab',
    Space: 'Space',
    AltLeft: 'Alt',
    AltRight: 'AltRight',
    ControlLeft: 'Ctrl',
    ControlRight: 'CtrlRight',
    ShiftLeft: 'Shift',
    ShiftRight: 'ShiftRight',
    Insert: 'Insert',
    Delete: 'Delete',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    Backspace: 'Backspace',
    ArrowUp: 'ArrowUp',
    ArrowDown: 'ArrowDown',
    ArrowLeft: 'ArrowLeft',
    ArrowRight: 'ArrowRight',
  };
  const key = aliases[name] || name;
  if (typeof UiohookKeyMap[key] === 'number') return UiohookKeyMap[key];
  const upper = key.toUpperCase();
  if (typeof UiohookKeyMap[upper] === 'number') return UiohookKeyMap[upper];
  // Match case-insensitively across entire UiohookKey table (F1-F24, Numpad0-9, etc.)
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(UiohookKeyMap)) {
    if (k.toLowerCase() === lower && typeof v === 'number') return v;
  }
  return null;
}

function registerToggleHotkeys(cfg: HotkeyConfig): { ok: boolean; errors: string[] } {
  const changedKey = cfg.ptt !== currentHotkeys.ptt;
  currentHotkeys = { ...cfg };
  if ((changedKey || cfg.inputMode !== 'ptt') && pttPressed) {
    pttPressed = false;
    mainWindow?.webContents.send('hotkey:ptt-state', false);
  }

  globalShortcut.unregisterAll();
  const errors: string[] = [];

  if (cfg.mute && cfg.mute.trim()) {
    try {
      const ok = globalShortcut.register(cfg.mute.trim(), () => {
        mainWindow?.webContents.send('hotkey:toggle-mute');
      });
      if (!ok) errors.push(`Не удалось назначить клавишу Mute (${cfg.mute})`);
    } catch {
      errors.push(`Некорректная клавиша Mute (${cfg.mute})`);
    }
  }

  if (cfg.deafen && cfg.deafen.trim()) {
    try {
      const ok = globalShortcut.register(cfg.deafen.trim(), () => {
        mainWindow?.webContents.send('hotkey:toggle-deafen');
      });
      if (!ok) errors.push(`Не удалось назначить клавишу Deafen (${cfg.deafen})`);
    } catch {
      errors.push(`Некорректная клавиша Deafen (${cfg.deafen})`);
    }
  }

  if (cfg.inputMode === 'ptt') {
    initUiohook();
    if (!uiohookStarted) errors.push('Не удалось включить голос по кнопке. Выберите активацию голосом.');
  }

  return { ok: errors.length === 0, errors };
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    show: !process.argv.includes('--start-hidden'),
    width: 1200,
    height: 760,
    minWidth: 920,
    minHeight: 600,
    backgroundColor: '#0e1117',
    autoHideMenuBar: true,
    icon: buildAppIcon(),
    title: 'Spoke - Голосовой чат',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false, sandbox: true,
      backgroundThrottling: true,
    },
  });

  mainWindow.removeMenu();
  mainWindow.setMenuBarVisibility(false);
  if (!app.isPackaged) {
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.control && input.shift && input.code === 'KeyI') {
        mainWindow?.webContents.toggleDevTools();
        event.preventDefault();
      }
    });
  }
  mainWindow.webContents.on('will-navigate', event => event.preventDefault());
  mainWindow.webContents.on('will-redirect', event => event.preventDefault());
  mainWindow.webContents.on('did-create-window', win => {
    streamWindows.add(win.webContents);
    win.removeMenu();
    win.setMenuBarVisibility(false);
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.webContents.on('will-redirect', event => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });

  // Allow clean resizable Pop-out windows for streams on a second monitor
  mainWindow.webContents.setWindowOpenHandler(({ frameName, url }) => {
    if (url === 'about:blank' && /^vc-popout-\d+$/.test(frameName)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1120,
          height: 650,
          minWidth: 420,
          minHeight: 260,
          backgroundColor: '#07090d',
          autoHideMenuBar: true,
          icon: buildAppIcon(),
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false, sandbox: true,
            backgroundThrottling: false,
          },
        },
      };
    }
    return { action: 'deny' };
  });

  const devUrl = !app.isPackaged && process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadURL('vcapp://app/index.html');
  }

  mainWindow.on('close', (e) => {
    if (!isQuitting && trayState.minimizeToTray) {
      e.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Allow autoplay audio, and enable GPU video encode for smooth 60fps screen share
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-features', 'MediaFoundationVideoEncodeAccelerator,PlatformHEVCEncoderSupport');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.on('before-quit', () => {
    isQuitting = true;
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    const releasePtt = () => {
      pttPressed = false;
      mainWindow?.webContents.send('hotkey:ptt-state', false);
    };
    powerMonitor.on('suspend', releasePtt);
    powerMonitor.on('resume', () => {
      releasePtt();
      mainWindow?.webContents.send('system:wake');
    });
    const dev = !app.isPackaged && process.env.VITE_DEV_SERVER_URL;
    const trusted = (url: string) => {
      try {
        const u = new URL(url);
        return (u.protocol === 'vcapp:' && u.host === 'app' && u.pathname === '/index.html') ||
          (!!dev && u.origin === new URL(dev).origin);
      } catch { return false; }
    };
    const isMain = (wc: Electron.WebContents | null) =>
      !!wc && wc === mainWindow?.webContents && trusted(wc.getURL());
    const handle: typeof ipcMain.handle = (channel, handler) => ipcMain.handle(channel, (event, ...args) => {
      if (!isMain(event.sender) || event.senderFrame !== event.sender.mainFrame || !trusted(event.senderFrame.url))
        throw new Error('Запрос разрешён только главному окну Spoke.');
      return handler(event, ...args);
    });
    const hosting = installHost(() => mainWindow, handle);
    const trustEndpoint = installServerTrust(session.defaultSession, hosting.localPort);
    handle('server:retain', (_, urls: string[]) => {
      if (Array.isArray(urls) && urls.length <= 2 && urls.every(url => typeof url === 'string')) trustEndpoint.retain(urls);
    });
    handle('server:trust', (event, base: string, fingerprint?: string, lan?: string) => {
      if (event.sender !== mainWindow?.webContents) throw new Error('Недоступно в дочернем окне.');
      return trustEndpoint.prepare(base, fingerprint, lan);
    });
    const distRoot = path.resolve(__dirname, '../dist');
    protocol.handle('vcapp', (request) => {
      let relPath: string;
      const reqUrl = new URL(request.url);
      try {
        relPath = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '');
      } catch {
        return new Response('Bad Request', { status: 400 });
      }
      if (!relPath) relPath = 'index.html';
      const target = path.resolve(distRoot, relPath);
      const rel = path.relative(distRoot, target);
      if (reqUrl.hostname !== 'app' || rel.startsWith('..') || path.isAbsolute(rel)) {
        return new Response('Forbidden', { status: 403 });
      }
      return net.fetch(pathToFileURL(target).toString());
    });

    const allowed = new Set(['media', 'display-capture', 'audioCapture', 'speaker-selection']);
    const mayFullscreen = (wc: Electron.WebContents | null) =>
      isMain(wc) || !!(wc && streamWindows.has(wc) && wc.getURL() === 'about:blank');
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
      if (permission === 'fullscreen') return callback(details.isMainFrame && mayFullscreen(wc));
      callback(isMain(wc) && details.isMainFrame && allowed.has(permission) &&
        !(permission === 'media' && (!('mediaTypes' in details) || details.mediaTypes?.includes('video'))));
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission, origin, details) => {
      if (permission === 'fullscreen') return mayFullscreen(wc);
      if (isMain(wc) && allowed.has(permission) && details.mediaType !== 'video') {
        return origin === 'vcapp://app' || origin === 'vcapp://app/' || trusted(origin) ||
          (!!dev && origin === new URL(dev).origin);
      }
      return false;
    });

    // Custom display media handler for Windows screen/window capture + loopback system audio
    session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
      const prepared = pendingShare;
      pendingShare = null;
      if (!prepared || prepared.expires < Date.now() || !request.frame ||
          request.frame !== mainWindow?.webContents.mainFrame || !trusted(request.frame.url)) return callback({});
      try {
        const sources = await desktopCapturer.getSources({
          types: ['screen', 'window'],
          thumbnailSize: { width: 1, height: 1 },
        });
        const chosen = sources.find(s => s.id === prepared.sourceId);
        callback(chosen ? { video: chosen } : {});
      } catch (err) {
        console.error('[VC] setDisplayMediaRequestHandler error:', err);
        callback({});
      }
    });

    handle('invite:copy', (_event, value: unknown) => {
      if (typeof value !== 'string' || value.length > 16384 || !/^vcs:\/\/[^\s\x00-\x1f]+$/i.test(value)) {
        throw new Error('Некорректное приглашение');
      }
      return clipboard.writeText(value);
    });
    handle('app:copy-image', async (_event, value: unknown) => {
      if (typeof value !== 'string' || value.length > 14 * 1024 * 1024 || !value.startsWith('data:image/png;base64,')) return false;
      const bytes = Buffer.from(value.slice(22), 'base64');
      if (bytes.length < 24 || bytes.readUInt32BE(16) > 1600 || bytes.readUInt32BE(20) > 1600) return false;
      const image = nativeImage.createFromBuffer(bytes);
      if (image.isEmpty()) return false;
      await clipboard.write([new ClipboardItem({'image/png':new Blob([new Uint8Array(bytes)],{type:'image/png'})})]);
      return true;
    });
    handle('app:open-external', async (_event, value: unknown) => {
      if (typeof value !== 'string' || value.length > 2048) return false;
      try {
        const parsed = new URL(value);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
        await shell.openExternal(parsed.href);
        return true;
      } catch {
        return false;
      }
    });
    const keyFile = path.join(app.getPath('userData'), 'device.dpapi');
    function device() {
      if (!fs.existsSync(keyFile)) {
        const key = crypto.generateKeyPairSync('ed25519').privateKey.export({format:'pem',type:'pkcs8'}).toString();
        fs.writeFileSync(keyFile, safeStorage.encryptString(key), {flag:'wx'});
      }
      const key = crypto.createPrivateKey(safeStorage.decryptString(fs.readFileSync(keyFile)));
      const pub = crypto.createPublicKey(key).export({format:'der',type:'spki'});
      return { key, pub, identity: crypto.createHash('sha256').update(pub).digest('hex') };
    }
    const settings = settingsStore(app.getPath('userData'));
    app.on('before-quit', settings.flush);
    handle('settings:load', () => ({ ...settings.load(), identity: device().identity }));
    handle('device:proof', (_, nonce:string) => {
      if (!/^[a-f0-9]{64}:[a-z0-9.-]{1,253}$/.test(nonce)) throw Error('Invalid challenge');
      const {key,pub}=device();
      return {pub:pub.toString('base64'), proof:crypto.sign(null,Buffer.from('Spoke/1.7/'+nonce),key).toString('base64')};
    });
    handle('settings:save', (_e, data: Record<string, unknown>) => settings.save(data));

    handle('hotkeys:update', (_e, cfg: HotkeyConfig) => registerToggleHotkeys(cfg));
    handle('tray:update-state', (_e, nextState: TrayState) => {
      if (nextState.inVoice !== trayState.inVoice) mainWindow?.webContents.setBackgroundThrottling(!nextState.inVoice);
      trayState = { ...trayState, ...nextState };
      refreshTray();
      return true;
    });
    handle('app:set-autostart', (_e, enabled: boolean) => {
      try {
        if (app.isPackaged) {
          app.setLoginItemSettings({ openAtLogin: Boolean(enabled) });
        }
        return true;
      } catch {
        return false;
      }
    });
    handle('hotkeys:capture-ptt-once', () => {
      initUiohook();
      if (!uiohookStarted) return Promise.resolve(null);
      return new Promise<string | null>((resolve) => {
        const timer = setTimeout(() => {
          pttCaptureCallback = null;
          resolve(null);
        }, 8000);
        pttCaptureCallback = (keyName) => {
          clearTimeout(timer);
          resolve(keyName);
        };
      });
    });

    const buildInfo = () => {
      try {
        const infoPath = path.resolve(__dirname, '../dist/build-info.json');
        if (fs.existsSync(infoPath)) {
          const parsed = JSON.parse(fs.readFileSync(infoPath, 'utf8').replace(/^\uFEFF/, '')) as {
            version?: string;
            buildId?: string;
          };
          return {
            version: parsed.version || app.getVersion(),
            buildId: parsed.buildId || 'dev',
            isPackaged: app.isPackaged,
          };
        }
      } catch {
        // ignore
      }
      return { version: app.getVersion(), buildId: 'dev', isPackaged: app.isPackaged };
    };
    handle('app:diagnostics', async (_, stats:Record<string,unknown>, lobby:boolean) => {
      const field = (key:string, allowed:string[]) => allowed.find(value=>stats?.[key]===value) ?? null;
      const report = {
        version:buildInfo().version, windows:os.release(), uptimeSeconds:Math.floor(process.uptime()),
        lobby:lobby===true, protocol:field('protocol',['UDP','TCP','TURN/TLS']),
        voice:field('connectionState',['connected','reconnecting','disconnected','connecting']),
        ...Object.fromEntries(['rttMs','jitterMs','audioLossPct','packetLossPct','videoBitrateKbps'].map(key =>
          [key, Number.isFinite(stats?.[key]) ? stats[key] : null])),
      };
      const target = await dialog.showSaveDialog(mainWindow!,{title:'Сохранить отчёт о связи',
        defaultPath:'Spoke-network.json',filters:[{name:'Отчёт Spoke',extensions:['json']}]});
      if (target.canceled || !target.filePath) return false;
      await fs.promises.writeFile(target.filePath,JSON.stringify(report,null,2));
      return true;
    });
    handle('update:get-build-info', buildInfo);
    handle('update:verify', (_, manifest: UpdateManifest) => signedUpdate(manifest, buildInfo()));
    handle('update:check-github', async () => {
      const localInfo = buildInfo();
      try {
        const res = await fetchGithubAsset(net.fetch, GITHUB_MANIFEST_URL, 10000, `Spoke/${localInfo.version}`);
        if (res.status === 404) {
          return { ok: false, available: false, error: 'На GitHub не найден файл обновления.' };
        }
        if (!res.ok) {
          return { ok: false, available: false, error: 'Не удалось связаться с GitHub.' };
        }
        const raw = await res.text();
        if (raw.length > 16384) {
          return { ok: false, available: false, error: 'Некорректный файл обновления.' };
        }
        const manifest = JSON.parse(raw.replace(/^\uFEFF/, '')) as UpdateManifest;
        if (!verifyManifestSignature(manifest)) {
          return { ok: false, available: false, error: 'Подпись обновления не прошла проверку.' };
        }
        if (localInfo.isPackaged && signedUpdate(manifest, localInfo)) {
          return { ok: true, available: true, manifest, latestVersion: manifest.version };
        }
        return { ok: true, available: false, upToDate: true, latestVersion: manifest.version };
      } catch {
        return { ok: false, available: false, error: 'Нет доступа к GitHub.' };
      }
    });
    let applying = false;

    handle(
      'update:apply',
      async (
        _e,
        payload: { source?: 'server' | 'github'; packageUrl?: string; password?: string; manifest: UpdateManifest },
      ): Promise<{ ok: boolean; error?: string }> => {
        if (!app.isPackaged) {
          return { ok: false, error: 'Автообновление работает только в собранном Spoke.exe' };
        }
        if (applying || _e.sender !== mainWindow?.webContents || !signedUpdate(payload.manifest, buildInfo())) {
          return { ok: false, error: 'Обновление не подписано, устарело или уже устанавливается.' };
        }
        applying = true;
        try {
          let res: Response;
          if (payload.source === 'github') {
            res = await fetchGithubAsset(net.fetch, GITHUB_PACKAGE_URL, 90000, `Spoke/${buildInfo().version}`);
          } else {
            const endpoint = new URL(payload.packageUrl || '');
            if (endpoint.protocol !== 'https:' || !trustEndpoint.trusted(endpoint) ||
                endpoint.pathname !== '/api/update/package' || endpoint.search || endpoint.username || endpoint.password) {
              throw new Error('Неверный адрес обновления.');
            }
            res = await net.fetch(endpoint.href, {
              headers: { 'X-VC-Password': payload.password || '' },
              redirect: 'error',
              signal: AbortSignal.timeout(60000),
            });
          }
          const buf = await readPatch(res, payload.manifest);
          const stamp = crypto.randomUUID();
          const zipPath = path.join(os.tmpdir(), `vc-patch-${stamp}.zip`);
          const psPath = path.join(os.tmpdir(), `vc-apply-${stamp}.ps1`);
          const cfgPath = path.join(os.tmpdir(), `vc-apply-${stamp}.json`);
          fs.writeFileSync(zipPath, buf, { flag: 'wx' });

          const appDir = path.resolve(__dirname, '..');
          const exePath = app.getPath('exe');
          fs.writeFileSync(psPath, installerScript, { encoding: 'utf8', flag: 'wx' });
          fs.writeFileSync(
            cfgPath,
            JSON.stringify({
              ParentPid: process.pid,
              ZipPath: zipPath,
              AppDir: appDir,
              ExePath: exePath,
              ExpectedSha: payload.manifest.sha256,
            }),
            { encoding: 'utf8', flag: 'wx' },
          );

          await hosting.stopForUpdate();
          const psExe = path.join(
            process.env.SystemRoot || 'C:\\Windows',
            'System32',
            'WindowsPowerShell',
            'v1.0',
            'powershell.exe',
          );

          // Launch via Start-Process so the updater detaches through ShellExecuteEx and survives app.quit() on Windows.
          const launcher =
            "Start-Process -FilePath $env:SPOKE_PS_EXE -WindowStyle Hidden -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File',$env:SPOKE_PS_FILE,'-ConfigPath',$env:SPOKE_CFG_FILE)";
          await new Promise<void>((resolve, reject) => {
            execFile(
              psExe,
              ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', launcher],
              {
                windowsHide: true,
                timeout: 15000,
                env: {
                  ...process.env,
                  SPOKE_PS_EXE: psExe,
                  SPOKE_PS_FILE: psPath,
                  SPOKE_CFG_FILE: cfgPath,
                },
              },
              (err) => (err ? reject(err) : resolve()),
            );
          });

          isQuitting = true;
          stopActiveLoopback();
          globalShortcut.unregisterAll();
          tray?.destroy();
          tray = null;
          setTimeout(() => app.quit(), 150);
          return { ok: true };
        } catch (err) {
          hosting.cancelUpdate();
          applying = false;
          return { ok: false, error: err instanceof Error ? err.message : 'Ошибка загрузки обновления' };
        }
      },
    );

    handle('desktop:get-sources', async () => {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 320, height: 180 },
        fetchWindowIcons: true,
      });
      return sources
        .filter((s) => s.name && s.name.trim().length > 0)
        .map((s) => ({
          id: s.id,
          name: s.name,
          kind: s.id.startsWith('screen:') ? 'screen' : 'window',
          thumbnail: s.thumbnail.toDataURL(),
          appIcon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
        }));
    });

    handle('desktop:prepare-share', (_e, payload: PendingShare) => {
      pendingShare = { sourceId: payload.sourceId, expires: Date.now() + 10000 };
      return true;
    });

    handle(
      'loopback:start',
      async (
        _e,
        options?: { targetSourceId?: string; isolateWindow?: boolean },
      ): Promise<{ ok: boolean; mode?: 'window-pid' | 'system-exclude'; pid?: number; error?: string }> => {
        stopActiveLoopback();
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const mod = require('loopback-capture') as {
            LoopbackCapture: new () => LoopbackCaptureInstance;
          };
          const capture = new mod.LoopbackCapture();
          const onChunk = (chunk: Buffer) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('loopback:pcm', chunk);
            }
          };

          const source = options?.targetSourceId;
          if (!source || !/^(window|screen):/.test(source)) throw new Error('Выберите источник звука.');
          if (source.startsWith('window:') && options?.isolateWindow !== false) {
            const targetPid = await resolveWindowPidFromSourceId(source);
            if (!targetPid) throw new Error('Окно больше недоступно.');
            capture.start(targetPid, onChunk);
            activeLoopback = capture;
            return { ok: true, mode: 'window-pid', pid: targetPid };
          }
          // Only an explicit system capture may listen to the entire computer.
          capture.startSystemAudio(onChunk, process.pid);
          activeLoopback = capture;
          return { ok: true, mode: 'system-exclude' };
        } catch (err) {
          stopActiveLoopback();
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      },
    );

    handle('loopback:stop', () => {
      stopActiveLoopback();
      return true;
    });

    initTray();
    createWindow();
  });

  app.on('will-quit', () => {
    stopActiveLoopback();
    globalShortcut.unregisterAll();
    tray?.destroy();
    tray = null;
    if (uiohookStarted && uiohook) {
      try {
        uiohook.stop();
      } catch {
        // ignore
      }
      uiohookStarted = false;
    }
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
