import { app, ipcMain, type BrowserWindow } from 'electron';
import { fork, type ChildProcess } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { hostNetworks, selectNetworks } from '../../server/src/network';
import type { HostOptions, HostStatus } from '../src/types';

type Ports = { apiPort: number; livekitPort: number; tcpPort: number; udpPort: number };
type Profile = {
  id: string;
  base: string;
  ports: Ports;
  status: HostStatus;
  child?: ChildProcess;
};

const DEFAULT_PORTS: Ports = { apiPort: 7890, livekitPort: 7880, tcpPort: 7881, udpPort: 7882 };

function validPorts(value: Partial<Ports>) {
  return ['apiPort', 'livekitPort', 'tcpPort', 'udpPort'].every(key => {
    const port = value[key as keyof Ports];
    return typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535;
  });
}

function tcpFree(port: number, host: string) {
  return new Promise<boolean>(resolve => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen(port, host, () => server.close(() => resolve(true)));
  });
}

function udpFree(port: number, host: string) {
  return new Promise<boolean>(resolve => {
    const socket = dgram.createSocket('udp4');
    socket.unref();
    socket.once('error', () => resolve(false));
    socket.bind(port, host, () => socket.close(() => resolve(true)));
  });
}

export function installHost(window: () => BrowserWindow | null, register: typeof ipcMain.handle) {
  const profiles = new Map<string, Profile>();
  const deleting = new Set<string>();
  const root = path.join(app.getPath('userData'), 'hosts');
  const legacy = path.join(app.getPath('userData'), 'host');
  let exiting = false;
  let updating = false;
  let creating = false;

  const send = () => {
    const win = window();
    if (win && !win.isDestroyed()) win.webContents.send('host:changed', statuses());
  };
  const statuses = () => [...profiles.values()].map(profile => ({ ...profile.status }));
  const publish = (profile: Profile, patch: Partial<HostStatus>) => {
    profile.status = { ...profile.status, ...patch, id: profile.id };
    send();
  };
  const launchPath = (base: string) => path.join(base, 'host-launch.json');
  const saveLaunch = (profile: Profile) => {
    const { selectedNetworks, internet, upnp, autoStart, fingerprint } = profile.status;
    const target = launchPath(profile.base);
    const temporary = target + '.' + process.pid + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify({ addresses: selectedNetworks, internet, upnp, autoStart, fingerprint }, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, target);
  };

  fs.mkdirSync(root, { recursive: true });
  if (fs.existsSync(legacy) && !fs.existsSync(path.join(root, 'default'))) {
    try { fs.renameSync(legacy, path.join(root, 'default')); } catch { /* Keep the legacy directory untouched if migration is unavailable. */ }
  }
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-z0-9-]+$/i.test(entry.name)) continue;
    const base = path.join(root, entry.name);
    try {
      const config = JSON.parse(fs.readFileSync(path.join(base, 'server-config.json'), 'utf8').replace(/^\uFEFF/, '')) as Partial<Ports> & { serverName?: string };
      if (!validPorts(config)) continue;
      let saved: { addresses?: string[]; internet?: boolean; upnp?: boolean; autoStart?: boolean; fingerprint?: string } = {};
      try { saved = JSON.parse(fs.readFileSync(launchPath(base), 'utf8')); } catch { /* Defaults for profiles created by older versions. */ }
      profiles.set(entry.name, {
        id: entry.name, base,
        ports: { apiPort: config.apiPort!, livekitPort: config.livekitPort!, tcpPort: config.tcpPort!, udpPort: config.udpPort! },
        status: {
          id: entry.name, phase: 'idle', name: config.serverName || 'Мой сервер',
          fingerprint: saved.fingerprint,
          selectedNetworks: Array.isArray(saved.addresses) ? saved.addresses.filter(value => typeof value === 'string') : undefined,
          internet: saved.internet === true, upnp: saved.upnp !== false, autoStart: saved.autoStart === true,
        },
      });
    } catch { /* A damaged or unrelated directory must not prevent other hosts from opening. */ }
  }

  async function allocatePorts(): Promise<Ports> {
    const reserved = new Set<number>();
    const addresses = [...new Set(['127.0.0.1', ...hostNetworks().map(network => network.address)])];
    for (const profile of profiles.values()) Object.values(profile.ports).forEach(port => reserved.add(port));
    for (let apiPort = DEFAULT_PORTS.apiPort; apiPort <= 65000; apiPort += 20) {
      const candidate = { apiPort, livekitPort: apiPort - 10, tcpPort: apiPort - 9, udpPort: apiPort - 8 };
      if (Object.values(candidate).some(port => reserved.has(port))) continue;
      const free = await Promise.all(addresses.flatMap(address => [
        tcpFree(candidate.apiPort, address), tcpFree(candidate.livekitPort, address),
        tcpFree(candidate.tcpPort, address), udpFree(candidate.udpPort, address),
      ]));
      if (free.every(Boolean)) return candidate;
    }
    throw new Error('Не удалось найти свободные порты для нового сервера.');
  }

  const stop = (id?: string) => {
    for (const profile of profiles.values()) {
      if (id && profile.id !== id) continue;
      if (!profile.child || profile.status.phase === 'stopping') continue;
      publish(profile, { phase: 'stopping', message: undefined });
      if (profile.child.connected) profile.child.send('shutdown', () => {});
    }
  };

  const waitForStop = (profile: Profile) => {
    const child = profile.child;
    if (!child) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.off('close', closed);
        reject(new Error('Не удалось остановить сервер «' + (profile.status.name || profile.id) + '».'));
      }, 30000);
      const closed = () => { clearTimeout(timer); resolve(); };
      child.once('close', closed);
    });
  };

  async function start(input: HostOptions) {
    if (exiting || updating) throw new Error('Сейчас нельзя запустить сервер.');
    const existing = input.id ? profiles.get(input.id) : undefined;
    if (input.id && deleting.has(input.id)) throw new Error('Сервер удаляется.');
    if (input.id && !existing) throw new Error('Сохранённый сервер не найден.');
    if (existing?.child || existing?.status.phase === 'starting' || existing?.status.phase === 'stopping' || creating) return;
    const resume = input.resume === true && Boolean(existing);
    const name = (resume ? existing?.status.name : input.name)?.trim() || 'Мой сервер';
    const password = resume ? '' : input.password?.trim() || '';
    if (!name || name.length > 48 || password.length > 96 || (password && !/^[!-~]{12,96}$/.test(password))) {
      throw new Error('Укажите название. Пароль можно оставить пустым или ввести 12–96 латинских букв, цифр и знаков без пробелов.');
    }
    const addresses = input.addresses !== undefined ? input.addresses : existing?.status.selectedNetworks;
    if (addresses !== undefined && !Array.isArray(addresses)) throw new Error('Выберите сеть.');
    try { selectNetworks(addresses); } catch { throw new Error('Сеть изменилась. Выберите доступную сеть снова.'); }
    const internet = input.internet ?? existing?.status.internet ?? false;
    const upnp = input.upnp ?? existing?.status.upnp ?? true;
    const autoStart = input.autoStart ?? existing?.status.autoStart ?? false;
    const server = path.join(__dirname, 'server.cjs');
    const media = app.isPackaged ? path.join(process.resourcesPath, 'host/livekit-server.exe')
      : [path.resolve(__dirname, '../../host/livekit-server.exe'), path.resolve(__dirname, '../../server/bin/livekit-server.exe')]
        .find(p => fs.existsSync(p));
    if (!media || !fs.existsSync(media) || !fs.existsSync(server)) {
      throw new Error('Для запуска сервера распакуйте полную сборку Spoke 1.4 или новее.');
    }

    let profile = existing;
    creating = !profile;
    try {
      if (!profile) {
        const id = crypto.randomUUID();
        const base = path.join(root, id);
        const ports = await allocatePorts();
        fs.mkdirSync(base, { recursive: true });
        fs.writeFileSync(path.join(base, 'server-config.json'), JSON.stringify({ serverName: name, ...ports }, null, 2), { flag: 'wx', mode: 0o600 });
        profile = { id, base, ports, status: { id, phase: 'idle', name } };
        profiles.set(id, profile);
      }
      const current = profile;
      publish(current, {
        phase: 'starting', name, message: undefined, invite: undefined, ownerInvite: undefined,
        selectedNetworks: addresses, internet, upnp, autoStart,
      });
      saveLaunch(current);
      // Reuse Electron as Node. Secrets stay in the child profile and are never passed in arguments.
      const proc = fork(server, ['--embedded'], {
        execPath: process.execPath, execArgv: [], cwd: current.base, windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', VC_BASE_DIR: current.base, SPOKE_MEDIA_EXE: media },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      current.child = proc;
      let error = '';
      proc.on('error', () => { error = 'Не удалось запустить сервер.'; });
      proc.on('message', (msg: HostStatus & { event: string }) => {
        if (proc !== current.child) return;
        if (current.status.phase === 'running' && msg.event === 'changed') {
          publish(current, { name: msg.name, invite: msg.invite, ownerInvite: msg.ownerInvite, expires: msg.expires });
          return;
        }
        if (current.status.phase !== 'starting') return;
        if (msg.event === 'failed') error = msg.message || 'Ошибка запуска.';
        if (msg.event === 'ready') {
          publish(current, {
            phase: 'running', name: msg.name || name, invite: msg.invite, ownerInvite: msg.ownerInvite,
            fingerprint: msg.fingerprint, expires: msg.expires, addresses: msg.addresses,
            publicMode: msg.publicMode, warning: msg.warning,
          });
          try { saveLaunch(current); } catch { /* The launch settings are already on disk. */ }
        }
      });
      proc.once('close', () => {
        if (proc !== current.child) return;
        current.child = undefined;
        if (current.status.phase === 'stopping') publish(current, { phase: 'idle', invite: undefined, ownerInvite: undefined, addresses: undefined, warning: undefined });
        else publish(current, { phase: 'error', message: error || 'Сервер остановился. Проверьте сеть и доступность портов.', invite: undefined, ownerInvite: undefined });
      });
      proc.send({ name, password, addresses, internet, upnp, renew: input.renew === true, resume: resume === true });
      return current.id;
    } finally { creating = false; }
  }

  function handle<T>(channel: string, callback: (input: T) => unknown) {
    register(channel, (event, input) => {
      const win = window();
      if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
        throw new Error('Только главное окно может управлять сервером.');
      }
      return callback(input);
    });
  }
  handle('host:networks', () => hostNetworks());
  handle('host:status', () => statuses());
  handle('host:start', (input: HostOptions) => start(input));
  handle('host:stop', (id?: string) => stop(id));
  handle('host:delete', async (id: string) => {
    const profile = profiles.get(id);
    if (!profile || !id || deleting.has(id) || exiting || updating) throw new Error('Сервер недоступен.');
    deleting.add(id);
    try {
      if (profile.child) {
        stop(id);
        await waitForStop(profile);
      }
      // Only a known, stopped profile directly inside this client's hosts folder.
      const base = profile.base;
      if (profile.child || path.dirname(base) !== root || path.basename(base) !== id ||
          fs.lstatSync(root).isSymbolicLink() || fs.lstatSync(base).isSymbolicLink() ||
          fs.realpathSync(base) !== path.join(fs.realpathSync(root), id)) {
        throw new Error('Не удалось проверить папку сервера.');
      }
      fs.rmSync(base, { recursive: true, maxRetries: 2 });
      profiles.delete(id);
      send();
    } finally { deleting.delete(id); }
  });

  const stopAll = async () => {
    const waits = [...profiles.values()].filter(profile => profile.child).map(waitForStop);
    stop();
    await Promise.all(waits);
  };
  app.on('before-quit', event => {
    if (![...profiles.values()].some(profile => profile.child)) return;
    event.preventDefault();
    if (exiting) return;
    exiting = true;
    void stopAll().then(() => app.quit()).catch(() => { exiting = false; });
  });
  setImmediate(() => {
    for (const profile of profiles.values()) {
      if (profile.status.autoStart) void start({ id: profile.id, resume: true }).catch(() => undefined);
    }
  });

  return {
    localPort(fingerprint: string) {
      for (const profile of profiles.values()) {
        if (profile.status.phase === 'running' && profile.status.fingerprint === fingerprint) return profile.ports.apiPort;
      }
    },
    async stopForUpdate() {
      updating = true;
      await stopAll();
    },
    cancelUpdate() { updating = false; },
  };
}
