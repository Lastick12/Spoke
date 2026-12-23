// Node coordinates two real Electron launches with the same isolated userData directory.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const dgram = require('node:dgram');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

if (!process.versions.electron) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'spoke-host-lifecycle-'));
  const profile = path.join(temporary, 'profile');
  const electron = require('../client/node_modules/electron');
  const run = phase => new Promise((resolve, reject) => {
    const child = spawn(electron, [__filename], {
      env: { ...process.env, VC_TEST_PROFILE: profile, VC_TEST_PHASE: String(phase), ELECTRON_RUN_AS_NODE: undefined },
      stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true,
    });
    const timer = setTimeout(() => { child.kill(); reject(new Error('Host lifecycle phase timed out')); }, 150000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('Electron phase ' + phase + ' exited with ' + code)); });
  });
  const tcpFree = port => new Promise(resolve => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen(port, '0.0.0.0', () => server.close(() => resolve(true)));
  });
  const udpFree = port => new Promise(resolve => {
    const socket = dgram.createSocket('udp4');
    socket.unref();
    socket.once('error', () => resolve(false));
    socket.bind(port, '0.0.0.0', () => socket.close(() => resolve(true)));
  });
  (async () => {
    try {
      await run(1);
      for (const id of fs.readdirSync(path.join(profile, 'hosts'))) {
        const config = JSON.parse(fs.readFileSync(path.join(profile, 'hosts', id, 'server-config.json'), 'utf8'));
        for (const port of [config.apiPort, config.livekitPort, config.tcpPort]) assert.equal(await tcpFree(port), true, 'TCP port left after full quit: ' + port);
        assert.equal(await udpFree(config.udpPort), true, 'UDP port left after full quit: ' + config.udpPort);
      }
      console.log('PASS full quit releases every host port');
      await run(2);
      fs.rmSync(temporary, { recursive: true, force: true });
      console.log('PASS persistent hub, migration, multiple hosts and one-click rehost');
    } catch (error) {
      console.error('FAIL', error.message);
      console.error('Temporary profile retained:', temporary);
      process.exitCode = 1;
    }
  })();
  return;
}

const { app } = require('electron');
const profile = process.env.VC_TEST_PROFILE;
const phase = Number(process.env.VC_TEST_PHASE);
app.setPath('userData', profile);
for (const flag of ['use-fake-device-for-media-stream', 'use-fake-ui-for-media-stream', 'mute-audio', 'no-proxy-server', 'allow-loopback-in-peer-connection']) {
  app.commandLine.appendSwitch(flag);
}
app.disableHardwareAcceleration();
process.argv.push('--start-hidden');
delete process.env.VITE_DEV_SERVER_URL;
fs.mkdirSync(profile, { recursive: true });
if (phase === 1) {
  fs.writeFileSync(path.join(profile, 'vc-settings.json'), JSON.stringify({
    displayName: '', identity: 'host-lifecycle-user', minimizeToTray: false, soundEffects: false, autoConnect: false,
  }));
  const legacy = path.join(profile, 'host');
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, 'server-config.json'), JSON.stringify({
    serverName: 'Перенесённый сервер', apiPort: 28310, livekitPort: 28311, tcpPort: 28312, udpPort: 28313,
  }));
}
const ready = new Promise(resolve => {
  app.once('browser-window-created', (_event, window) => {
    window.webContents.on('console-message', ({ level, message }) => {
      if (level === 'error' && !message.includes('Electron Security Warning')) console.log('renderer:', message.split('?')[0].slice(0, 180));
    });
    window.webContents.once('did-finish-load', () => resolve(window));
  });
});
require(path.join(process.env.VC_TEST_APP || path.join(__dirname, '../client'), 'dist-electron/main.cjs'));

const timeout = setTimeout(() => { console.error('Electron phase timed out'); app.exit(1); }, 130000);
runPhase().then(() => {
  clearTimeout(timeout);
  app.quit();
}, error => {
  clearTimeout(timeout);
  console.error('FAIL', error.stack || error.message);
  app.exit(1);
});

async function runPhase() {
  const window = await ready;
  const js = code => window.webContents.executeJavaScript(code, true);
  const until = async (condition, label, timeoutMs = 25000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await js('(async () => Boolean(await (' + condition + ')))()')) return;
      await delay(120);
    }
    throw new Error('Timeout: ' + label + '; UI: ' + await js("document.querySelector('.error-box')?.textContent || document.body.innerText.slice(0,180)"));
  };
  const statuses = () => js('window.vcAPI.hostStatus()');
  const running = id => `(await window.vcAPI.hostStatus()).find(host => host.id === ${JSON.stringify(id)})?.phase === 'running'`;
  const idle = id => `(await window.vcAPI.hostStatus()).find(host => host.id === ${JSON.stringify(id)})?.phase === 'idle'`;
  await until("document.querySelector('.hub-shell')", 'server hub');
  if (phase === 1) {
    await until("document.querySelector('.name-dialog input')", 'one-time display name');
    await js(`(() => { const input = document.querySelector('.name-dialog input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Host tester');
      input.dispatchEvent(new Event('input', {bubbles:true})); })()`);
    await js("document.querySelector('.name-dialog button[type=submit]').click()");
    await until("!document.querySelector('.name-dialog')", 'save display name');
  }
  assert.equal(await js("!!document.querySelector('.name-dialog')"), false, 'Display name must be requested only once');
  assert.equal(await js("!!document.querySelector('#vc-address')"), false, 'Hub must not open as a login form');
  let hosts = await statuses();

  if (phase === 1) {
    assert.equal(hosts.length, 1);
    assert.equal(hosts[0].id, 'default');
    assert.equal(hosts[0].name, 'Перенесённый сервер');
    assert.equal(hosts[0].autoStart, false);
    assert.equal(fs.existsSync(path.join(profile, 'host')), false);
    console.log('PASS legacy host migrated without replacing its name or ports');

    const networks = await js('window.vcAPI.hostNetworks()');
    const addresses = networks.length ? [networks[0].address] : [];
    const secondId = await js(`window.vcAPI.startHost({name:'Второй сервер',password:'',addresses:${JSON.stringify(addresses)},internet:false,upnp:true,autoStart:true})`);
    assert.ok(secondId && secondId !== 'default');
    await until(running(secondId), 'second host starts');
    await js("window.vcAPI.startHost({id:'default',resume:true})");
    await until(running('default'), 'legacy host resumes');
    hosts = await statuses();
    assert.equal(hosts.length, 2);
    assert.ok(hosts.every(host => host.phase === 'running'));
    const firstConfig = JSON.parse(fs.readFileSync(path.join(profile, 'hosts', 'default', 'server-config.json'), 'utf8'));
    const secondConfig = JSON.parse(fs.readFileSync(path.join(profile, 'hosts', secondId, 'server-config.json'), 'utf8'));
    const firstPorts = [firstConfig.apiPort, firstConfig.livekitPort, firstConfig.tcpPort, firstConfig.udpPort];
    const secondPorts = [secondConfig.apiPort, secondConfig.livekitPort, secondConfig.tcpPort, secondConfig.udpPort];
    assert.ok(firstPorts.every(port => !secondPorts.includes(port)));
    assert.equal(firstConfig.apiPort, 28310);
    assert.equal(firstConfig.serverName, 'Перенесённый сервер');
    const second = hosts.find(host => host.id === secondId);
    assert.deepEqual(second.selectedNetworks, addresses);
    assert.equal(second.autoStart, true);
    const launch = JSON.parse(fs.readFileSync(path.join(profile, 'hosts', secondId, 'host-launch.json'), 'utf8'));
    assert.equal(JSON.stringify(launch).includes('password'), false);
    assert.ok(new URL(second.invite).searchParams.get('p'));
    console.log('PASS two independent hosts run together with separate ports');

    const before = second.invite;
    await js(`window.vcAPI.stopHost(${JSON.stringify(secondId)})`);
    await until(idle(secondId), 'second host stops');
    await js(`window.vcAPI.startHost({id:${JSON.stringify(secondId)},resume:true})`);
    await until(running(secondId), 'second host resumes without password');
    const resumed = (await statuses()).find(host => host.id === secondId);
    const oldUrl = new URL(before), newUrl = new URL(resumed.invite);
    assert.equal(newUrl.searchParams.get('p'), oldUrl.searchParams.get('p'));
    assert.equal(newUrl.searchParams.get('fp'), oldUrl.searchParams.get('fp'));
    assert.deepEqual(resumed.selectedNetworks, addresses);
    console.log('PASS stop and rehost retain invitation, network and secrets');
    return;
  }

  assert.equal(hosts.length, 2);
  const second = hosts.find(host => host.id !== 'default');
  assert.ok(second);
  await until(running(second.id), 'explicit auto-start after full quit', 30000);
  assert.equal((await statuses()).find(host => host.id === 'default').phase, 'idle');
  assert.equal(await js("document.querySelectorAll('.host-resume').length"), 1);
  await js("document.querySelector('.host-resume').click()");
  await until(running('default'), 'one-click rehost from hub');
  assert.equal(await js("!!document.querySelector('.host-form')"), false, 'One-click rehost must not open the setup form');
  assert.equal((await statuses()).find(host => host.id === 'default').autoStart, false);
  console.log('PASS full restart restores both profiles; only opted-in host auto-starts');

  await js("document.querySelector('.hub-server-row .hub-host-action').click()");
  await until("document.querySelector('.app-shell') && document.querySelector('.room-item')", 'enter rehosted server', 30000);
  await until("document.querySelector('.server-sub')?.textContent.includes('В сети')", 'rehosted lobby');
  await js("document.querySelector('.room-item').click()");
  await until("document.querySelector('.voice-status-state')?.textContent.includes('Голос подключён')", 'voice after one-click rehost', 30000);
  console.log('PASS login, lobby and voice after full application restart');
}
