import { app, ipcMain, type BrowserWindow } from 'electron';
import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { hostNetworks, selectNetworks } from '../../server/src/network';
import type { HostOptions, HostStatus } from '../src/types';

export function installHost(window: () => BrowserWindow | null, register: typeof ipcMain.handle) {
  let child: ChildProcess | undefined;
  let state: HostStatus = { phase: 'idle' };
  let exiting = false;
  let updating = false;
  const publish = (next: HostStatus) => {
    state = next;
    const win = window();
    if (win && !win.isDestroyed()) win.webContents.send('host:changed', next);
  };
  const stop = () => {
    if (!child || state.phase === 'stopping') return;
    publish({ phase: 'stopping', name: state.name });
    if (child.connected) child.send('shutdown', () => {});
  };
  const start = (input: HostOptions) => {
    if (child || exiting || updating) return;
    const fail = (message: string) => publish({ phase: 'error', message, name: state.name });
    const name = input.name?.trim();
    const password = input.password?.trim();
    if (!name || name.length > 48 || typeof password !== 'string' || password.length > 96 ||
        (password && !/^[!-~]{12,96}$/.test(password))) {
      return fail('Укажите название. Пароль можно оставить пустым или ввести 12–96 латинских букв, цифр и знаков без пробелов.');
    }
    if (input.addresses !== undefined && !Array.isArray(input.addresses)) return fail('Выберите сеть.');
    const addresses = input.addresses;
    try { selectNetworks(addresses); } catch { return fail('Сеть изменилась. Откройте настройки снова.'); }
    const server = path.join(__dirname, 'server.cjs');
    const media = app.isPackaged ? path.join(process.resourcesPath, 'host/livekit-server.exe')
      : [path.resolve(__dirname, '../../host/livekit-server.exe'), path.resolve(__dirname, '../../server/bin/livekit-server.exe')]
        .find(p => fs.existsSync(p));
    if (!media || !fs.existsSync(media) || !fs.existsSync(server)) {
      return fail('Для запуска сервера распакуйте полную сборку Spoke 1.4 или новее.');
    }
    const base = path.join(app.getPath('userData'), 'host');
    publish({ phase: 'starting', name });
    try {
      fs.mkdirSync(base, { recursive: true });
      // Reuse the installed Electron runtime. No shell, console, secrets in arguments or extra renderer.
      const proc = fork(server, ['--embedded'], {
        execPath: process.execPath, execArgv: [], cwd: base, windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', VC_BASE_DIR: base, SPOKE_MEDIA_EXE: media },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      child = proc;
      let error = '';
      proc.on('error', () => { error = 'Не удалось запустить сервер.'; });
      proc.on('message', (msg: HostStatus & { event: string }) => {
        if (proc !== child) return;
        if (state.phase === 'running' && msg.event === 'changed') {
          publish({ ...state, name: msg.name, invite: msg.invite,
            ownerInvite: msg.ownerInvite, expires: msg.expires });
          return;
        }
        if (state.phase !== 'starting') return;
        if (msg.event === 'failed') error = msg.message || 'Ошибка запуска.';
        if (msg.event === 'ready') publish({ phase: 'running', name: msg.name || name, invite: msg.invite,
          ownerInvite: msg.ownerInvite, expires: msg.expires,
          addresses: msg.addresses, publicMode: msg.publicMode, warning: msg.warning });
      });
      proc.once('close', () => {
        if (proc !== child) return;
        child = undefined;
        if (state.phase === 'stopping') publish({ phase: 'idle', name: state.name });
        else fail(error || 'Сервер остановился. Проверьте сеть и доступность портов.');
        if (exiting) app.quit();
      });
      proc.send({ name, password, addresses, internet: input.internet === true, upnp: input.upnp === true, renew: input.renew === true });
    } catch { fail('Не удалось запустить сервер. Проверьте доступ к папке приложения.'); }
  };

  function handle(channel: string, callback: (input: HostOptions) => unknown) {
    register(channel, (event, input) => {
      const win = window();
      if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
        throw new Error('Только главное окно может управлять сервером.');
      return callback(input);
    });
  }
  handle('host:networks', () => hostNetworks());
  handle('host:status', () => state);
  handle('host:start', start);
  handle('host:stop', stop);
  app.on('before-quit', event => {
    if (!child) return;
    event.preventDefault();
    exiting = true;
    stop();
  });
  return {
    async stopForUpdate() {
      updating = true;
      if (!child) return;
      const proc = child;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          proc.off('close', closed);
          reject(new Error('Не удалось остановить сервер. Сначала остановите свой сервер вручную.'));
        }, 30000);
        const closed = () => { clearTimeout(timer); resolve(); };
        proc.once('close', closed);
        stop();
      });
    },
    cancelUpdate() { updating = false; },
  };
}
