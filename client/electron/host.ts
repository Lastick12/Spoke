import { Worker } from 'node:worker_threads';
import type { ArchiveJob } from '../../server/src/backup';
import { findLan } from '../../server/src/discovery';
import { app, dialog, ipcMain, type BrowserWindow } from 'electron';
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
  let paused: Profile[] = [];
  let creating = false;
  let copying: string | undefined;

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
    const { selectedNetworks, internet, upnp, autoStart, discoverable, fingerprint } = profile.status;
    const target = launchPath(profile.base);
    const temporary = target + '.' + process.pid + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify({ addresses: selectedNetworks, internet, upnp, autoStart, discoverable, fingerprint }, null, 2), { mode: 0o600 });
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
      let saved: { addresses?: string[]; internet?: boolean; upnp?: boolean; autoStart?: boolean; discoverable?: boolean; fingerprint?: string } = {};
      try { saved = JSON.parse(fs.readFileSync(launchPath(base), 'utf8')); } catch { /* Defaults for profiles created by older versions. */ }
      profiles.set(entry.name, {
        id: entry.name, base,
        ports: { apiPort: config.apiPort!, livekitPort: config.livekitPort!, tcpPort: config.tcpPort!, udpPort: config.udpPort! },
        status: {
          id: entry.name, phase: 'idle', name: config.serverName || 'Мой сервер',
          fingerprint: saved.fingerprint,
          selectedNetworks: Array.isArray(saved.addresses) ? saved.addresses.filter(value => typeof value === 'string') : undefined,
          internet: saved.internet === true, upnp: saved.upnp !== false, autoStart: saved.autoStart === true, discoverable: saved.discoverable === true,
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
    if (copying && copying === input.id) throw new Error('Создаётся резервная копия.');
    if (input.id && deleting.has(input.id)) throw new Error('Сервер удаляется.');
    if (input.id && !existing) throw new Error('Сохранённый сервер не найден.');
    if (existing?.child || existing?.status.phase === 'starting' || existing?.status.phase === 'stopping' || creating) return;
    const resume = input.resume === true && Boolean(existing);
    const name = (resume ? existing?.status.name : input.name)?.trim() || 'Мой сервер';
    const password = resume ? '' : input.password?.trim() || '';
    if (!name || name.length > 48 || password.length > 96 || (password && !/^[!-~]{12,96}$/.test(password))) {
      throw new Error('Укажите название. Пароль можно оставить пустым или ввести 12–96 латинских букв, цифр и знаков без пробелов.');
    }
    const addresses = resume ? existing?.status.selectedNetworks : input.addresses;
    if (addresses !== undefined && !Array.isArray(addresses)) throw new Error('Выберите сеть.');
    try { selectNetworks(addresses); } catch { throw new Error('Сеть изменилась. Выберите доступную сеть снова.'); }
    const internet = input.internet ?? existing?.status.internet ?? false;
    const upnp = input.upnp ?? existing?.status.upnp ?? true;
    const autoStart = input.autoStart ?? existing?.status.autoStart ?? false;
    const discoverable = (input.discoverable ?? existing?.status.discoverable) === true;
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
        selectedNetworks: addresses, internet, upnp, autoStart, discoverable,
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
      proc.send({ name, password, discoverable, addresses, internet, upnp, renew: input.renew === true, resume: resume === true });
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
  let search: ReturnType<typeof findLan> | undefined;
  handle('host:discover', () => search ??= findLan().finally(() => { search = undefined; }));
  handle('host:stats', (id:string) => {
    const child = profiles.get(id)?.child;
    if (!child?.connected) return null;
    return new Promise(resolve => {
      const finish = (stats:unknown) => {
        clearTimeout(timer);
        child.off('message',receive);
        resolve(stats);
      };
      const receive = (msg:any) => { if (msg?.event === 'stats') finish(msg.stats); };
      const timer = setTimeout(()=>finish(null),2000);
      child.on('message',receive);
      child.send('stats', err=>{if(err) finish(null);});
    });
  });
  const worker = (job:ArchiveJob) => new Promise<{ok?:boolean; duplicate?:boolean; name?:string; fingerprint?:string}>(resolve=>{
    const task = new Worker(path.join(__dirname,'server.cjs'),{workerData:job,execArgv:[]});
    task.once('message',resolve);
    task.once('error',()=>resolve({}));
    task.once('exit',()=>resolve({}));
  });
  const filters = [{name:'Резервная копия Spoke',extensions:['spoke']}];
  handle('host:backup', async ({id,password}:{id:string;password:string})=>{
    const profile=profiles.get(id);
    if (!profile || profile.child || deleting.has(id) || updating || copying || creating) throw new Error('Сначала остановите сервер.');
    copying=id;
    try {
      const result = await dialog.showSaveDialog(window()!,{filters,title:'Сохранить сервер',
        defaultPath:'Spoke-'+new Date().toISOString().replace(/[:.]/g,'-')+'.spoke'});
      if(result.canceled || !result.filePath) return false;
      const file=result.filePath;
      if (!file.toLowerCase().endsWith('.spoke') || fs.existsSync(file)) throw new Error('Выберите новое имя файла с расширением .spoke.');
      const saved=await worker({type:'spoke-archive',base:profile.base,file,password});
      if(!saved.ok) throw new Error('Не удалось создать копию. Проверьте папку, размер и доступ к данным сервера.');
      return true;
    } finally {copying=undefined;}
  });
  handle('host:restore', async (password:string)=>{
    if (creating || updating || exiting || copying) throw new Error('Дождитесь окончания операции.');
    creating=true;
    let stage='';
    try {
      const result=await dialog.showOpenDialog(window()!,{filters,title:'Выберите копию сервера',properties:['openFile']});
      if(result.canceled || !result.filePaths[0]) return null;
      const id=crypto.randomUUID();
      const ports=await allocatePorts();
      const base=path.join(root,id);
      const fingerprints=statuses().map(p=>p.fingerprint || '');
      stage=fs.mkdtempSync(path.join(root,'.import-'));
      const restored=await worker({type:'spoke-archive',file:result.filePaths[0],base:stage,password,restore:{ports,fingerprints}});
      if(restored.duplicate) throw new Error('Этот сервер уже есть на компьютере. Существующие данные не изменены.');
      if(!restored.ok || !restored.name || !restored.fingerprint) throw new Error('Проверьте пароль и целостность копии.');
      const profile:Profile={id,base:stage,ports,status:{id,name:restored.name,phase:'idle',
        fingerprint:restored.fingerprint,internet:false,autoStart:false,upnp:false,discoverable:false}};
      saveLaunch(profile);
      fs.renameSync(stage,base);
      stage='';
      profile.base=base;
      profiles.set(id,profile);
      send();
      return id;
    } finally {
      creating=false;
      if(stage && path.dirname(stage)===root && path.basename(stage).startsWith('.import-'))
        fs.rmSync(stage,{recursive:true,force:true,maxRetries:2});
    }
  });
  handle('host:networks', () => hostNetworks());
  handle('host:status', () => statuses());
  handle('host:start', (input: HostOptions) => start(input));
  handle('host:stop', (id?: string) => stop(id));
  handle('host:delete', async (id: string) => {
    const profile = profiles.get(id);
    if (!profile || !id || copying === id || deleting.has(id) || exiting || updating) throw new Error('Сервер недоступен.');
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
  const resumeHost = (profile: Profile) => {
    void start({ id: profile.id, resume: true }).catch(err =>
      publish(profile, {phase:'error', message:err.message || 'Не удалось запустить сервер.'}));
  };
  setImmediate(() => {
    for (const profile of profiles.values()) if (profile.status.autoStart) resumeHost(profile);
  });

  return {
    localPort(fingerprint: string) {
      for (const profile of profiles.values()) {
        if (profile.status.phase === 'running' && profile.status.fingerprint === fingerprint) return profile.ports.apiPort;
      }
    },
    async stopForUpdate() {
      if (creating || copying) throw new Error('Сначала дождитесь окончания операции с сервером.');
      paused = [...profiles.values()].filter(p => p.status.phase === 'running' || p.status.phase === 'starting');
      updating = true;
      await stopAll();
    },
    cancelUpdate() {
      updating = false;
      for (const p of paused.splice(0)) {
        if (p.child) p.child.once('close', () => resumeHost(p));
        else resumeHost(p);
      }
    },
  };
}
