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
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
  const udpFree = port => new Promise(resolve => {
    const socket = dgram.createSocket('udp4');
    socket.unref();
    socket.once('error', () => resolve(false));
    socket.bind(port, '127.0.0.1', () => socket.close(() => resolve(true)));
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

const { app, desktopCapturer, nativeImage } = require('electron');
if (process.env.VC_TEST_MULTI) {
  require('electron').clipboard.write = async ([item]) => {
    const blob = await item.getType('image/png');
    assert.equal(Buffer.from(await blob.arrayBuffer()).readUInt32BE(0),0x89504e47);
  };
  desktopCapturer.getSources = async () => [{
    id: 'window:1:0', name: 'Тестовое окно', thumbnail: nativeImage.createEmpty(),
  }];
}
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
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Саша');
      input.dispatchEvent(new Event('input', {bubbles:true})); })()`);
    await js("document.querySelector('.name-dialog [data-save-profile]').click()");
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
    // Reproduce a second Spoke process listening only on a specific address.
    // A wildcard bind can succeed on Windows even while loopback is busy.
    const occupied = net.createServer(socket => socket.destroy());
    await new Promise((resolve, reject) => {
      occupied.once('error', error => error.code === 'EADDRINUSE' ? resolve() : reject(error));
      occupied.listen(7890, '127.0.0.1', resolve);
    });
    let secondId;
    try {
      secondId = await js(`window.vcAPI.startHost({name:'Второй сервер',password:'',addresses:${JSON.stringify(addresses)},internet:false,upnp:true,autoStart:true})`);
    } finally {
      if (occupied.listening) await new Promise(resolve => occupied.close(resolve));
    }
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
    assert.notEqual(secondConfig.apiPort, 7890, 'new host must skip a busy loopback port');
    console.log('PASS busy loopback port skipped, selected', secondConfig.apiPort);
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

  // Host rows can change order after restarting the app.
  const hostRow = name => `[...document.querySelectorAll('.hub-server-row')].find(row =>
    row.querySelector('strong')?.textContent === ${JSON.stringify(name)})`;
  const migratedRow = hostRow('Перенесённый сервер');
  await until(`${migratedRow}?.querySelector('.hub-host-action:not(.host-resume):enabled')`, 'rehosted server ready in hub');
  if (process.env.VC_TEST_MULTI) await js(`(() => {
    window.testSockets = [];
    window.WebSocket = new Proxy(window.WebSocket, {construct(target,args) {
      const sock = Reflect.construct(target,args);
      if(new URL(sock.url).pathname === '/ws') testSockets.push(sock);
      return sock;
    }});
  })()`);
  await js(`${migratedRow}.querySelector('.hub-host-action').click()`);
  await until("document.querySelector('.app-shell') && document.querySelector('.room-item')", 'enter rehosted server', 30000);
  await until("document.querySelector('.server-sub')?.textContent.includes('В сети')", 'rehosted lobby');
  if (process.env.VC_TEST_MULTI) {
    await js(`(() => {
      window.testPeers = [];
      window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
        construct(target, args) {
          const peer = Reflect.construct(target, args);
          window.testPeers.push(peer);
          return peer;
        }
      });
    })()`);
  }
  await js("document.querySelector('.room-item').click()");
  await until("document.querySelector('.voice-status-state')?.textContent.includes('Голос подключён')", 'voice after one-click rehost', 30000);
  console.log('PASS login, lobby and voice after full application restart');
  const clientSettings = await js('window.vcAPI.loadSettings()');
  assert.ok(clientSettings.savedServers.some(server => server.hostId === 'default'), 'current login must retain its host id');

  await js("document.querySelector('.server-home').click()");
  await until("document.querySelector('.hub-active-call')?.textContent.includes('Голос подключён')", 'hub preserves active voice');
  assert.equal(await js("!!document.querySelector('.voice-status-state')"), false);
  await js("document.querySelector('.hub-call-return').click()");
  await until("document.querySelector('.voice-status-state')?.textContent.includes('Голос подключён')", 'return to the same voice session');
  console.log('PASS hub and return preserve the active voice connection');

  assert.equal(await js("getComputedStyle(document.querySelector('.server-home')).width"), '44px');
  await js("document.querySelector('.add-server').click()");
  await until("document.querySelector('.add-server-dialog') && document.querySelector('.hub-active-call')", 'add dialog opens directly over the hub');
  assert.equal(await js("getComputedStyle(document.querySelector('.hub-logo')).width"), '44px');
  assert.equal(await js("document.querySelector('.hub-logo').getAttribute('aria-current')"), 'true');
  assert.equal(await js("getComputedStyle(document.querySelector('.hub-add')).width"), '44px');
  await js("document.querySelector('.add-server-dialog .modal-header button').click()");
  await js("document.querySelector('.hub-call-return').click()");
  await until("document.querySelector('.voice-status-state')?.textContent.includes('Голос подключён')", 'return after direct add dialog');
  console.log('PASS rail sizes and direct add dialog from an active server');

  await js("document.querySelector('.server-home').click()");
  await until("document.querySelector('.hub-active-call')", 'reopen hub');
  if (process.env.VC_TEST_MULTI) {
    await multiServer({ window, js, until, statuses, running, hostRow, second, profile });
  }
  await js(`${hostRow(second.name)}.querySelector('.hub-stop-host').click()`);
  await js("document.querySelector('.host-stop-confirm').click()");
  await until(idle(second.id), 'stop second host from hub');
  assert.equal(await js(`(async () => ${running('default')})()`), true, 'current host must keep running');
  await until("document.querySelector('.hub-active-call')?.textContent.includes('Голос подключён')", 'voice survives another host stop');
  console.log('PASS hub stops only the selected host and preserves the current call');

  await js(`${migratedRow}.querySelector('.hub-stop-host').click()`);
  await js("document.querySelector('.host-stop-confirm').click()");
  await until(idle('default'), 'stop current host from hub');
  await until("!document.querySelector('.hub-active-call')", 'current session closes with its host');
  console.log('PASS stopping the current host closes its client session');
}

async function multiServer({ window, js, until, statuses, running, hostRow, second, profile }) {
  const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const edit = (selector, value) => js(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  const snapshot = async name => {
    if (!process.env.VC_TEST_SCREENS) return;
    await delay(220);
    window.webContents.invalidate();
    await window.webContents.capturePage();
    await delay(250);
    const shot = await window.webContents.capturePage();
    fs.mkdirSync(process.env.VC_TEST_SCREENS, {recursive:true});
    fs.writeFileSync(path.join(process.env.VC_TEST_SCREENS, name + '.png'), shot.toPNG());
  };
  const names = ['Перенесённый сервер', second.name, 'Клуб друзей', 'Вечер кино', 'Игровая'];
  const opened = name => until(`document.querySelector('.server-title strong')?.textContent === ${JSON.stringify(name)}
    && document.querySelector('.server-sub').textContent.includes('В сети')`, 'open ' + name, 9000);
  const titleOrder = () => js("Array.from(document.querySelectorAll('.rail-server'), el => el.title.split(' · ')[0])");
  const railClick = name => js(`[...document.querySelectorAll('.rail-server')].find(el => el.title.split(' · ')[0] === ${JSON.stringify(name)}).click()`);
  const hub = async () => {
    await click('.server-home');
    await until("document.querySelector('.hub-active-call')", 'persistent call');
  };
  await click('.hub-call-return');
  await opened(names[0]);
  const before = await js('testPeers.length');
  const sockets = await js('testSockets.length');
  await js('testSockets.at(-1).close()');
  await until('testSockets.length > '+sockets+' && testSockets.at(-1).readyState===1','new control socket');
  await opened(names[0]);
  require('electron').powerMonitor.emit('resume');
  await delay(1100);
  assert.equal(await js('testPeers.length'),before);
  await until("(await window.vcAPI.hostStats('default'))?.inVoice===1",'voice restored on live host',9500);
  console.log('PASS lobby reconnect and resume without interrupting WebRTC');
  // The fake microphone still publishes a real WebRTC track. The check must
  // silence the sender without changing the user's mute preference.
  const mic = "testPeers.flatMap(pc=>pc.getSenders()).find(s=>s.track?.kind==='audio'&&s.track.readyState==='live').track";
  const sound = async () => {
    await click('.dock-btns button[aria-label="Настройки"]');
    await until("document.querySelector('.dsp-box button')", 'sound settings');
  };
  await sound();
  await snapshot('audio');
  await edit('.settings-find input','отчет');
  await until("document.querySelector('.settings-find button')","search settings");
  await click('.settings-find button');
  await until("document.querySelector('.network-export')","diagnostics");
  const {dialog} = require('electron');
  const report = path.join(profile,'report.json');
  dialog.showSaveDialog = async()=>({canceled:false,filePath:report});
  await click('.network-export');
  await until("document.querySelector('.network-settings').textContent.includes('Отчёт сохранён')",'report');
  const stats = JSON.parse(fs.readFileSync(report,'utf8'));
  assert.equal(stats.voice,'connected');
  assert.equal(stats.lobby,true);
  assert.deepEqual(Object.keys(stats).sort(),['version','windows','uptimeSeconds','lobby','voice','protocol','rttMs','jitterMs','audioLossPct','packetLossPct','videoBitrateKbps'].sort());
  console.log('PASS settings search and diagnostic export with allowed fields only');
  await click('.settings-nav button');
  await click('.dsp-box button');
  await until("!" + mic + ".enabled", 'test blocks microphone publication', 4000);
  await click('.dsp-box button');
  await until(mic + ".enabled", 'return to call after test', 4000);
  await click('.preferences .modal-header button');
  await click('.call-actions button');
  await sound();
  await click('.dsp-box button');
  await delay(350);
  assert.equal(await js(mic + ".enabled"), false);
  await click('.preferences .modal-header button');
  await until("!" + mic + ".enabled", 'mute preserved');
  await click('.call-actions button');
  await sound();
  await click('.settings-stack .segmented button:last-child');
  await until("!"+mic+".enabled",'push-to-talk closed by default');
  window.webContents.send('hotkey:ptt-state',true);
  await until(mic+'.enabled','push to talk opens');
  await click('.dsp-box button');
  await until("!"+mic+".enabled",'push-to-talk cannot leak mic test');
  require('electron').powerMonitor.emit('suspend');
  await click('.dsp-box button');
  await delay(150);
  assert.equal(await js(mic+'.enabled'),false);
  await click('.settings-stack .segmented button:first-child');
  await until(mic+'.enabled','return to voice activation');
  await click('.preferences .modal-header button');
  console.log('PASS isolated microphone test, mute, PTT and release on suspend');
  await click('.chat-toggle-btn');
  await until("document.querySelector('.room-chat textarea')",'room chat');
  const message = async text => {
    await js(`(() => {
      const field = document.querySelector('.room-chat textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field, ${JSON.stringify(text)});
      field.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await click('.room-chat-send');
  };
  await message('Собираемся в восемь?');
  await until("document.querySelector('.room-chat-text')",'first message');
  await click('.chat-buttons [title="Реакция"]');
  await click('.chat-reactions button');
  await until("document.querySelector('.chat-reactions [aria-pressed=true]')",'react to message');
  await click('.chat-buttons [title="Ответить"]');
  await js(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 600; canvas.height = 300;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#3943ab'; ctx.fillRect(0,0,600,300);
    ctx.fillStyle = 'white'; ctx.font = 'bold 42px sans-serif'; ctx.fillText('Spoke',220,170);
    const file = new File([await new Promise(r=>canvas.toBlob(r))],'test.png',{type:'image/png'});
    const dt = new DataTransfer(); dt.items.add(file);
    document.querySelector('.room-chat').dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));
  })()`);
  await until("document.querySelector('.room-chat-preview img')",'drag image');
  await message('Да, сегодня!');
  await until("document.querySelector('.chat-quote') && document.querySelector('.room-chat-img-btn img')?.naturalWidth===300",'thumbnail and reply',6000);
  await snapshot('chat');
  const beforeChatReconnect = await js('testSockets.length');
  await js('testSockets.at(-1).close()');
  await until('testSockets.length > '+beforeChatReconnect+' && document.querySelector(".room-chat-img-btn")','restore chat history');
  await until("(await window.vcAPI.hostStats('default'))?.samples===1",'media stats after reconnect',10500);
  console.log('PASS live chat recovery and media traffic report');
  await click('.room-chat-img-btn');
  await until("document.querySelector('.room-chat-lightbox img')?.naturalWidth===600",'original');
  await click('.chat-copy');
  await until("document.querySelector('.chat-copy')?.textContent.includes('Скопировано')",'copy original',4000);
  await click('.room-chat-lightbox .icon-btn');
  await click('.chat-buttons [title="Удалить сообщение"]');
  await click('.chat-confirm button');
  await until("document.querySelectorAll('.room-chat-msg').length===1",'delete');
  await click('.chat-toggle-btn');
  console.log('PASS current room chat, reaction, reply, preview, original, mocked clipboard and delete');
  // The only video source in this test is a tiny generated canvas.
  await js(`(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 180;
    const ctx = canvas.getContext('2d');
    window.draw = setInterval(() => {
      ctx.fillStyle = '#283444'; ctx.fillRect(0,0,320,180);
      ctx.fillStyle = 'white'; ctx.fillRect(Date.now()/20%300,40,20,20);
    },100);
    window.synthetic = canvas.captureStream(10);
    navigator.mediaDevices.getDisplayMedia = async () => synthetic;
  })()`);
  await click('.share-action');
  await until("document.querySelector('.source-card')", 'virtual screen');
  await click('.source-card');
  await js("document.querySelector('.share-audio-box input:checked')?.click()");
  await until("!document.querySelector('.share-audio-box input:checked')", 'test without desktop audio');
  await click('.modal-footer .btn-primary');
  await until("document.querySelector('.share-action[aria-pressed=true]')", 'start virtual screen');
  await click('.stream-banner .btn-primary');
  await until("document.querySelector('.stream-stage video')", 'viewer');
  await click('.stream-stage [aria-label="Увеличить"]');
  await until("document.querySelector('.zoom-reset')?.textContent==='150%'", 'zoom');
  await click('.zoom-reset');
  await click('.stream-stage [aria-label="Во весь экран"]');
  await until("document.fullscreenElement?.classList.contains('stream-stage')", 'fullscreen', 5000);
  await delay(350);
  window.webContents.sendInputEvent({type:'keyDown', keyCode:'Escape'});
  window.webContents.sendInputEvent({type:'keyUp', keyCode:'Escape'});
  await until("!document.fullscreenElement", 'exit via Escape', 3500);
  await delay(350);
  await js("document.querySelector('.stream-video-wrap').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
  await until("document.querySelector('.is-fullscreen')", 'double click', 3500);
  await click('.stream-stage [aria-label="Выйти из полного экрана"]');
  await until("!document.fullscreenElement", 'restore');
  await click('.stream-banner button');
  console.log('PASS fullscreen, Escape, double click, zoom and restore');
  await hub();
  const peers = await js("testPeers.length");
  assert.ok(peers > 0);
  for (const name of names.slice(2)) {
    const id = await js(`window.vcAPI.startHost({name:${JSON.stringify(name)},internet:false,upnp:false,autoStart:false})`);
    await until(running(id), 'start ' + name);
  }
  assert.deepEqual(await titleOrder(), [names[0]], 'unvisited hosts stay off rail');
  for (const name of names.slice(1)) {
    await until(`${hostRow(name)}?.querySelector('.hub-host-action:enabled')`, 'ready ' + name);
    await js(`${hostRow(name)}.querySelector('.hub-host-action').click()`);
    await opened(name);
    assert.ok(await js("document.querySelector('.voice-status-room')?.textContent.includes('Перенесённый сервер')"));
    assert.equal(await js("!!document.querySelector('.room-item.active')"), false);
    if (name !== names.at(-1)) await hub();
  }
  assert.deepEqual(await titleOrder(),names);
  assert.equal(await js("testPeers.length"),peers);
  assert.ok(await js("testPeers.some(pc => pc.connectionState === 'connected') && !testPeers.some(pc => pc.connectionState === 'closed')"));
  assert.equal(await js("document.querySelectorAll('.rail-voice').length"), 1);
  assert.ok(await js("synthetic.getVideoTracks()[0].readyState === 'live' && !!document.querySelector('.voice-actions .btn-danger')"));
  await click('.voice-actions .btn-danger');
  await until("!document.querySelector('.voice-actions .btn-danger')", 'stop screen from another tab');
  await js("clearInterval(draw);synthetic.getTracks().forEach(t => t.stop())");
  console.log('PASS five hosts, one uninterrupted media connection and live screen');
  window.setContentSize(1200,760);
  await snapshot('other');
  const editor = async () => {
    await click('.dock-btns button[aria-label="Настройки"]');
    await click('.settings-nav button:nth-child(5)');
    await until("document.querySelector('.profile-settings')",'profile editor');
  };
  const rename = async name => {
    await edit('.profile-settings input[type=text]', name);
    await click('[data-save-profile]');
    await click('.modal-header .icon-btn');
    await until(`document.querySelector('.user-info-btn strong')?.textContent === ${JSON.stringify(name)}`, 'profile sync ' + name, 5000);
  };
  await editor();
  await rename('Алексей');
  await editor();
  await click('.profile-tabs button:last-child');
  await snapshot('profiles');
  await rename('Сокол');
  await click('.voice-status-room');
  await opened(names[0]);
  await until("document.querySelector('.user-info-btn strong')?.textContent === 'Алексей'", 'global name on original call');
  await editor();
  await rename('Алексей Т');
  await railClick(names[4]);
  await opened(names[4]);
  await until("document.querySelector('.user-info-btn strong')?.textContent === 'Сокол'", 'preserved server override');
  await editor();
  await click('.profile-tabs button:last-child');
  await click('.profile-reset');
  await click('.modal-header .icon-btn');
  await until("document.querySelector('.user-info-btn strong')?.textContent === 'Алексей Т'", 'reset to global profile');
  console.log('PASS global changes, independent override and reset');
  assert.deepEqual(await titleOrder(),names);
  await js("document.querySelector('.rail-server').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',altKey:true,bubbles:true}))");
  const sorted = [names[1],names[0],...names.slice(2)];
  await until("document.querySelector('.rail-server').title.startsWith('Второй')",'reorder');
  await hub();
  assert.deepEqual(await titleOrder(),sorted);
  await snapshot('hub');
  await js("document.querySelector('.rail-server').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:49,clientY:100}))");
  await until("document.querySelector('.server-context')", 'server context menu');
  await snapshot('menu');
  await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
  await js(`${hostRow(second.name)}.querySelector('.server-pin').click()`);
  await until("document.querySelectorAll('.rail-server').length===4", 'unpin without deleting');
  await js(`${hostRow(second.name)}.querySelector('.server-pin').click()`);
  await until("document.querySelectorAll('.rail-server').length===5", 'restore pin');
  assert.equal(await js("Math.round(document.querySelector('.rail-indicator').getBoundingClientRect().top)"),
    await js("Math.round(document.querySelector('.server-home').getBoundingClientRect().top + 6)"));
  const last = (await statuses()).find(s=>s.name===names[4]);
  const archive = path.join(profile,'test.spoke');
  dialog.showSaveDialog = async()=>({canceled:false,filePath:archive});
  dialog.showOpenDialog = async()=>({canceled:false,filePaths:[archive]});
  await js('window.vcAPI.stopHost('+JSON.stringify(last.id)+')');
  await until(`(await window.vcAPI.hostStatus()).find(h=>h.id===${JSON.stringify(last.id)})?.phase==='idle'`,'stopped for export');
  const pwd = JSON.stringify(require('crypto').randomBytes(18).toString('hex'));
  assert.ok(await js(`window.vcAPI.backupHost(${JSON.stringify(last.id)},${pwd})`));
  assert.ok(!fs.readFileSync(archive).includes(Buffer.from(last.name)));
  await assert.rejects(js('window.vcAPI.restoreHost("intentionally-wrong")'), /пароль/);
  await assert.rejects(js(`window.vcAPI.restoreHost(${pwd})`),/уже есть/);
  await js(`${hostRow(last.name)}.querySelector('.host-delete').click()`);
  await snapshot('delete');
  await click('.host-delete-confirm');
  await until(`!(await window.vcAPI.hostStatus()).some(s => s.id === ${JSON.stringify(last.id)})`, 'delete test host');
  await until("document.querySelectorAll('.rail-server').length===4", 'unpin deleted host');
  assert.equal(fs.existsSync(path.join(profile,'hosts',last.id)), false);
  assert.ok(!(await js('window.vcAPI.loadSettings()')).savedServers.some(s=>s.hostId===last.id));
  const imported = await js(`window.vcAPI.restoreHost(${pwd})`);
  const copy=(await statuses()).find(h=>h.id===imported);
  assert.ok(copy.id!==last.id && copy.name===last.name && !copy.internet && !copy.autoStart && copy.phase==='idle');
  await js(`window.vcAPI.startHost({id:${JSON.stringify(imported)},resume:true})`);
  await until(running(imported),'restart imported host');
  const restarted=(await statuses()).find(h=>h.id===imported);
  assert.ok(restarted.fingerprint===last.fingerprint && new URL(restarted.invite).hash===new URL(last.invite).hash &&
    new URL(restarted.invite).searchParams.get('p')===new URL(last.invite).searchParams.get('p'));
  console.log('PASS encrypted backup, bad password, duplicate refusal, restore and original invitations');
  await railClick(names[2]);
  await opened(names[2]);
  assert.equal(await js('testPeers.length'),peers);
  await click('.room-item');
  await until("document.querySelector('.voice-status-room')?.textContent.includes('Клуб друзей') && document.querySelector('.voice-status-state').textContent.includes('Голос подключён')", 'explicit transfer into same room id');
  assert.ok(await js('testPeers.length')>peers);
  await snapshot('call');
  await railClick(names[0]);
  await opened(names[0]);
  await click('.room-item');
  await until("document.querySelector('.voice-status-room')?.textContent.includes('Перенесённый сервер') && document.querySelector('.voice-status-state').textContent.includes('Голос подключён')",'voice return');
  await hub();
  console.log('PASS stable manual order, delete local test host, explicit cross-server voice switch');
}
