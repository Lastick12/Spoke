// Run using Electron. Tests use an isolated profile, virtual media and a private local SFU.
const { app, desktopCapturer, nativeImage } = require('electron');
const { fixture, root } = require('./server-fixture.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const direct = !!process.env.VC_TEST_DIRECT;
const vc = fixture(28220, {}, direct);
const spare = process.env.VC_TEST_BACKUP ? fixture(28230, { serverName: 'Резерв' }) : null;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-profile-'));
app.setPath('userData', profile);
for (const flag of ['use-fake-device-for-media-stream', 'use-fake-ui-for-media-stream', 'mute-audio', 'no-proxy-server',
  'allow-loopback-in-peer-connection']) {
  app.commandLine.appendSwitch(flag);
}
app.disableHardwareAcceleration();
// Use synthetic sources so smoke tests never enumerate the user's windows.
desktopCapturer.getSources = async () => ['window', 'screen'].map(kind => ({
  id: kind + ':1:0', name: kind === 'window' ? 'Тестовое окно' : 'Тестовый экран',
  thumbnail: nativeImage.createEmpty(),
}));
process.argv.push('--start-hidden');
delete process.env.VITE_DEV_SERVER_URL;
const snapshots = path.join(root, '.test-runs', 'screens');
fs.mkdirSync(snapshots, { recursive: true });
fs.writeFileSync(path.join(profile, 'vc-settings.json'), JSON.stringify({
  displayName: 'User', muteHotkey: '', deafenHotkey: '', identity: 'demo-1',
  minimizeToTray: false, soundEffects: false, devMode: !!process.env.VC_TEST_DEV,
}));
const ready = new Promise(resolve => {
  app.once('browser-window-created', (_e, window) => {
    window.webContents.on('console-message', ({ level, message }) => {
      if (['warning', 'error'].includes(level) && !message.includes('Electron Security Warning')) {
        const safe = message.split('?')[0].replace(/[a-zA-Z0-9._-]{64,}/g, '<redacted>');
        console.log('renderer:', safe.slice(0, 170));
      }
    });
    window.webContents.once('did-finish-load', () => resolve(window));
  });
});
require(path.join(process.env.VC_TEST_APP || path.join(root, 'client'), 'dist-electron/main.cjs'));

async function run() {
  const hosted = !!process.env.VC_TEST_HOST;
  if (!hosted) await vc.start();
  await spare?.start();
  const window = await ready;
  const js = code => window.webContents.executeJavaScript(code, true);
  const title = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const click = selector => js(`(() => { const target = ${title(selector)}; if (!target) throw new Error('Missing click target: ' + ${JSON.stringify(selector)}); target.click(); })()`);
  const until = async (condition, name, timeout = 12000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await js('Boolean(' + condition + ')')) return;
      await delay(120);
    }
    const error = await js("document.querySelector('.error-box')?.textContent || document.querySelector('.network-notice')?.textContent");
    throw new Error('Timeout ' + name + ' / ' + String(error || 'no UI error').split('?')[0].slice(0, 180));
  };
  const capture = async name => {
    await delay(220);
    window.webContents.invalidate();
    await window.webContents.capturePage(undefined, { stayHidden: false });
    await delay(250);
    const shot = await window.webContents.capturePage();
    if (!shot.isEmpty()) fs.writeFileSync(path.join(snapshots, name + '.png'), shot.toPNG());
  };
  const fill = (selector, value) => js(`(() => {
    const input = ${title(selector)};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', {bubbles:true}));
  })()`);
  const check = async tcp => {
    if (tcp) {
      await click('.segmented button:last-child');
      await until(title('.segmented button:last-child.active'), 'TCP mode');
    }
    await click('.voice-check');
    await delay(120);
    await until("!document.querySelector('.connect-form .spin')", 'end of probe', 43000);
    const result = await js("document.querySelector('.join-feedback')?.textContent");
    if (!result?.includes('Тестовый звук получен')) throw new Error('Audio probe: ' + await js("document.querySelector('.error-box')?.textContent"));
    console.log('PASS', tcp ? 'TCP' : 'Auto', result);
    if (tcp) assert.match(result, /TCP/);
  };
  await until(title('.hub-shell'), 'server hub');
  const openJoin = async () => {
    if (await js("!!document.querySelector('#vc-address')")) return;
    await click('.hub-add');
    await click('.add-choice-join');
    await until(title('#vc-address'), 'invite dialog');
  };
  if (hosted) {
    const status = () => js('window.vcAPI.hostStatus().then(items => items[0])');
    window.setContentSize(1000, 650);
    assert.deepEqual(await js('window.vcAPI.hostStatus()'), []);
    assert.deepEqual(fs.readdirSync(path.join(profile,'hosts')), []);
    assert.ok((await js("document.querySelector('.hub-version').textContent")).includes(require('../client/package.json').version));
    await capture('17-login');
    await click('.hub-add');
    await click('.add-choice-host');
    await until(title('.host-start'), 'server form');
    await capture('10-host');
    assert.equal(await js("document.querySelector('.host-public').checked"), false);
    await fill('.host-form input[type=text]', 'Клуб');
    await click('.host-start');
    await until(title('.host-join'), 'start server', 18000);
    const first = await status();
    assert.equal(first.name, 'Клуб');
    assert.equal(first.publicMode, false);
    const invite = new URL(first.invite);
    const hints = [invite.searchParams.get('lan'), invite.searchParams.get('via')].filter(Boolean).join(',').split(',').filter(Boolean);
    assert.equal(hints.join(','), first.addresses.join(','));
    console.log('PASS automatic networks:', hints.length);
    await capture('11-running');
    await click('.host-panel .modal-header button');
    await openJoin();
    for (const address of hints) {
      const url = new URL(first.invite);
      url.hostname = address;
      url.searchParams.delete('lan');
      url.searchParams.delete('via');
      await fill('#vc-address', url.href);
      await check(false);
    }
    await click('.join-dialog .modal-header button');
    await click('.hub-row-actions button[title="Настройки и приглашение"]');
    await until(title('.host-join'), 'running host controls');
    await click('.host-join');
    await until(title('.room-item'), 'host lobby');
    await click('.room-item');
    await until("document.querySelector('.voice-status-state')?.textContent.includes('Голос подключён')", 'host voice', 30000);
    window.setContentSize(1280,760);
    await capture('12-call');
    await click('.members .member-row');
    await until(title('.person-card'),'profile');
    await click('.person-card button');
    window.setContentSize(960,640);
    await delay(200);
    assert.ok(await js("document.querySelector('.call-dock').getBoundingClientRect().bottom<=innerHeight+1"));
    window.setContentSize(1280,760);
    await js("document.querySelectorAll('.room-item')[1].dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}))");
    assert.ok(!await js("document.querySelector('.room-popup').textContent.includes('Создать комнату')"));
    await click('.room-popup .mod-danger');
    await until(title('.delete-room'),'direct room confirmation');
    assert.equal(await js("!!document.querySelector('.manage')"),false);
    await click('.delete-room .btn-danger');
    await until("document.querySelectorAll('.room-item').length===3",'room removed');
    await click('.server-title');
    await click('.manage-open');
    await until(title('.manage input[type=text]'), 'manage server');
    await fill('.manage input[type=text]', 'Клуб друзей');
    await click('.manage form button');
    await until("document.querySelector('.server-title strong')?.textContent === 'Клуб друзей'", 'live rename');
    await click('.manage-tabs button:nth-child(6)');
    await until(title('.role-list'), 'roles');
    await fill('.manage fieldset input[type=text]','Друзья');
    await click('.manage fieldset .btn-primary');
    await until("document.querySelector('.role-list')?.textContent.includes('Друзья')",'new role');
    await click('.role-list button:first-child');
    await fill('.manage fieldset input[type=text]','Капитан');
    await click('.manage fieldset .btn-primary');
    await until("document.querySelector('.members summary')?.textContent.includes('Капитан')",'owner rename');
    await capture('17-roles');
    console.log('PASS profile, room menu, owner style');
    await click('.manage-tabs button:nth-child(3)');
    await click('.manage .hig-card .segmented button:last-child');
    await until("document.querySelector('.manage p')?.textContent.includes('до отзыва')", 'unlimited');
    await click('.manage .mod-danger');
    await click('.manage .btn-danger');
    await until("!document.querySelector('.manage') && document.querySelector('.server-sub')?.textContent.includes('В сети')", 'rotate and rejoin', 20000);
    const changed = await status();
    assert.equal(changed.expires, 0);
    assert.ok(new URL(changed.invite).hash !== invite.hash);
    await delay(2400);
    await click('.room-item');
    await until("document.querySelector('.voice-status-state')?.textContent.includes('Голос подключён')", 'voice after rotation', 30000);
    console.log('PASS management, live rotation and voice');
    await click('.server-home');
    await until(title('.hub-stop-host'), 'hub host controls');
    await click('.hub-stop-host');
    await click('.host-stop-confirm');
    await until(title('.hub-shell'), 'leave own server');
    for(let i=0;i<80 && (await status()).phase!=='idle';i++) await delay(150);
    assert.equal((await status()).phase, 'idle');
    console.log('PASS host voice and shutdown');
    if (!hints.length) return;
    await click('.hub-row-actions button[title="Настройки и приглашение"]');
    await until(title('.host-form .segmented'), 'saved host settings');
    await click('.host-form .segmented button:last-child');
    await until(title('.host-choice'), 'adapter list');
    await js("document.querySelectorAll('.host-choice input').forEach((el,i) => {if (i && el.checked) el.click()})");
    await click('.host-start');
    await until(title('.host-join'), 'manual start', 18000);
    const second = await status();
    assert.equal(second.addresses.length,1);
    assert.ok(new URL(second.invite).searchParams.get('fp') === invite.searchParams.get('fp'));
    await click('.host-stop');
    await click('.host-confirm');
    await until(title('.host-start'), 'manual stop');
    assert.equal((await status()).phase, 'idle');
    console.log('PASS manual network and restart');
    if (process.env.VC_TEST_QUIT) {
      await click('.host-renew');
      await click('.host-start');
      await until(title('.host-join'), 'start before app quit', 18000);
      const fresh = new URL((await status()).invite);
      assert.ok(fresh.hash && fresh.hash !== invite.hash);
      assert.ok(fresh.searchParams.get('p') !== invite.searchParams.get('p'));
      console.log('PASS invite rotation before app quit');
    }
    return;
  }
  if (process.env.VC_TEST_UDP) {
    await js(`(() => {
      const prototype = RTCPeerConnection.prototype;
      const add = prototype.addIceCandidate;
      const desc = prototype.setRemoteDescription;
      window.testAllowedTcp = false;
      window.testLogs = [];
      window.mediaPeers = [];
      window.hasPublicRoute = false;
      window.lanHint = ${JSON.stringify(direct ? new URL(vc.invite).searchParams.get('lan') : null)};
      const local = prototype.setLocalDescription;
      prototype.setLocalDescription = function(value) {
        window.testLogs.push('local:' + (value.sdp?.split('\\r\\n').filter(l=>l.startsWith('a=candidate:')).map(l=>l.split(' ')[2]).join(',') || 'empty'));
        return local.call(this, value);
      };
      const stats = prototype.getStats;
      prototype.getStats = async function(...args) {
        const report = await stats.apply(this,args);
        for(const s of report.values()) if (s.type==='transport' && s.selectedCandidatePairId) {
          const pair = report.get(s.selectedCandidatePairId);
          const a = report.get(pair.localCandidateId), b = report.get(pair.remoteCandidateId);
          window.mediaPeers.push(b.address || b.ip || 'unknown');
          window.testLogs.push('pair:' + [a.protocol, a.candidateType, b.protocol, b.candidateType].join('-'));
        }
        return report;
      };
      prototype.addIceCandidate = function(candidate) {
        window.testLogs.push('add:' + candidate?.candidate.split(' ')[2]);
        if (candidate?.candidate?.includes(' 203.0.113.7 ')) window.hasPublicRoute = true;
        if (window.lanHint && candidate?.candidate && candidate.candidate.split(' ')[4] !== window.lanHint) return Promise.resolve();
        if (!window.testAllowedTcp && / tcp /i.test(candidate?.candidate || '')) return Promise.resolve();
        return add.call(this, candidate);
      };
      prototype.setRemoteDescription = function(value) {
        window.testLogs.push('sdp:' + value.type);
        if (value.sdp?.includes(' 203.0.113.7 ')) window.hasPublicRoute = true;
        if (window.lanHint && value.sdp) value = {type: value.type, sdp: value.sdp.split('\\r\\n').filter(l=>!l.startsWith('a=candidate:') || l.split(' ')[4] === window.lanHint).join('\\r\\n')};
        if (!window.testAllowedTcp && value.sdp) value = {type: value.type, sdp: value.sdp.split('\\r\\n').filter(l => !(l.startsWith('a=candidate:') && / tcp /i.test(l))).join('\\r\\n')};
        return desc.call(this, value);
      };
    })()`);
  }
  window.setContentSize(1000, 650);
  const developer = !!process.env.VC_TEST_DEV;
  const plain = async () => assert.doesNotMatch(await js("document.body.innerText"),
    /GTCRN|RNNoise|WebRTC|Noise Gate|Push-to-Talk|TCP|UDP|TURN|HTTP|Opus|битрейт|кодек|кбит|джиттер/i);
  if (!developer) await plain();
  await capture('01-login');
  if (spare) {
    await openJoin();
    await fill('#vc-address', spare.invite.replace('127.0.0.1', 'localhost'));
    await click('.connect-form button[type=submit]');
    await until("document.querySelector('.server-sub')?.textContent.includes('В сети')", 'backup saved');
    await click('.server-title'); await click('.server-bar button[title="Выйти с сервера"]');
    await until(title('.spare'), 'saved backup');
    await click('.spare');
    await until(title('.spare.marked'), 'opt in backup');
    await openJoin();
    await fill('#vc-address', vc.invite.split('&fp=')[0] + '&fp=' + '0'.repeat(64));
    await click('.connect-form button[type=submit]');
    await until(title('.error-box'), 'reject invalid pin');
    assert.equal(await js("!!document.querySelector('.app-shell')"), false);
    console.log('PASS invalid certificate fingerprint rejected');
  }
  if (direct) {
    const hint = new URL(vc.invite).searchParams.get('lan');
    const selected = await js(`window.vcAPI.trustEndpoint("https://203.0.113.7:28220", "${vc.pin}", "${hint}")`);
    assert.ok(selected === 'https://' + hint + ':28220', 'Expected verified LAN route');
    console.log('PASS Direct invite selects LAN without NAT reflection');
  }
  await openJoin();
  await fill('#vc-address', vc.invite);
  await check(false);
  if (process.env.VC_TEST_UDP) {
    if (developer) {
    assert.match(await js("document.querySelector('.join-feedback')?.textContent"), /UDP/);
    } else await plain();
    await js('window.testAllowedTcp = true');
    console.log('UDP candidates', await js('window.testLogs.splice(0).join(",")'));
  }
  if (developer) {
  try { await check(true); } finally {
    if (process.env.VC_TEST_UDP) console.log('TCP candidates', await js('window.testLogs.splice(0).join(",")'));
  }
  await capture('02-probe');
  await click('.segmented button:first-child');
  } else await capture('02-probe');
  await click('.connect-form button[type=submit]');
  await until(title('.app-shell'), 'lobby');
  await until("document.querySelector('.server-sub')?.textContent.includes('В сети')", 'lobby WSS');
  console.log('PASS login and lobby');
  await capture('03-rooms');
  const inVoice = "document.querySelector('.voice-status-state')?.textContent.includes('Голос подключён')";
  await click('.room-item');
  await until(inVoice, 'join voice', 30000);
  if (developer) {
    await until("document.querySelector('.connection-summary')?.textContent.match(/UDP|TCP/)", 'ICE stats');
  } else await plain();
  window.setContentSize(920, 600);
  await click('.voice-actions button');
  await until(title('.source-card'), 'share sources');
  if (!developer) await plain();
  assert.ok(await js("document.querySelector('.sources-grid').clientHeight >= document.querySelector('.source-card').offsetHeight"));
  const startDisabled = "document.querySelector('.modal-footer .btn-primary').disabled";
  assert.ok(await js(startDisabled));
  await click('.share-tabs-row .segmented button:last-child');
  await click('.source-card');
  assert.equal(await js(startDisabled), false);
  await click('.share-tabs-row .segmented button:first-child');
  assert.ok(await js(startDisabled), 'hidden screen must not be shared');
  await click('.source-card');
  await click('.share-tabs-row > .btn-ghost');
  await until(title('.source-card'), 'refreshed sources');
  assert.ok(await js(startDisabled), 'refresh requires a new selection');
  await click('.modal-header button');
  window.setContentSize(1000, 650);
  console.log('PASS visible sources and explicit selection');
  if (process.env.VC_TEST_MOD) {
    const host=await require('./server-fixture.cjs').signed(vc,new URL(vc.ownerInvite).searchParams.get('p'));
    const lock = await vc.request('/api/manage', {
      ticket: host.ticket, action: 'access', room: 'gaming', limit: 0, allowed: ['closed'],
    });
    assert.equal(lock.status, 200);
    await click('.room-block + .room-block .room-item');
    await until("document.querySelector('.error-box')?.textContent.includes('Нет доступа')", 'closed room');
    assert.ok(await js(inVoice), 'refused switch must preserve the previous call');
    assert.ok(await js("document.querySelector('.room-item.active')?.textContent.includes('Основная')"));
    await click('.error-box .icon-btn');
    const identity=host.state.users.find(p=>p.identity!==host.identity).identity;
    const moderate = (action, enabled) => vc.request('/api/manage', {
      ticket:host.ticket,identity, action, enabled,
    });
    for (const [action,enabled] of [['mic',true],['screen',true],['screen',false],['mic',false]]) {
      const result = await moderate(action,enabled);
      assert.equal(result.status, 200, result.data.error);
      await delay(350);
    }
    await until(inVoice, 'still connected');
    assert.equal((await moderate('kick')).status,200);
    await until("document.querySelector('.error-box')?.textContent.includes('исключили')", 'kick');
    await delay(3000);
    assert.equal(await js("!!document.querySelector('.voice-status-state')"),false);
    host.ws.close();
    console.log('PASS live moderation and kick');
    return;
  }
  console.log('PASS voice', await js("document.querySelector('.connection-summary').textContent"));
  const checkMediaRoute = async () => {
    if (!direct || !process.env.VC_TEST_UDP || !developer) return;
    const hint = new URL(vc.invite).searchParams.get('lan');
    const peers = await js('window.mediaPeers.splice(0)');
    assert.ok(await js('window.hasPublicRoute'), 'Missing public candidate');
    assert.ok(peers.includes(hint), 'Expected a selected LAN media pair, samples: ' + peers.length +
      ', loopback: ' + peers.some(p => p.startsWith('127.')));
    console.log('PASS selected LAN media pair');
  };
  await checkMediaRoute();
  await capture('04-voice');
  if (process.env.VC_TEST_PERSONALIZATION) {
    const gif='R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    const image=await js(`(()=>{const c=document.createElement('canvas');c.width=256;c.height=256;const x=c.getContext('2d');x.fillStyle='#5865f2';x.fillRect(0,0,256,256);x.fillStyle='white';x.fillRect(64,64,128,128);return c.toDataURL('image/webp',.8).split(',')[1]})()`);
    const banner=await js(`(()=>{const c=document.createElement('canvas');c.width=960;c.height=240;const x=c.getContext('2d');x.fillStyle='#303441';x.fillRect(0,0,960,240);x.fillStyle='#8792b0';x.fillRect(0,150,960,90);return c.toDataURL('image/webp',.8).split(',')[1]})()`);
    const setFile=(selector,base64,name,type)=>js(`(()=>{const input=${title(selector)};const dt=new DataTransfer();dt.items.add(new File([Uint8Array.from(atob(${JSON.stringify(base64)}),c=>c.charCodeAt(0))],${JSON.stringify(name)},{type:${JSON.stringify(type)}}));input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await click('.dock-btns button[aria-label="Настройки"]');
    await until(title('.settings-nav'), 'settings modal');
    await click('.settings-nav button:nth-child(5)');
    await until(title('.profile-settings'),'profile settings');
    await js("document.querySelector('.profile-settings input[data-kind=\"avatar\"]').dispatchEvent(new Event('cancel',{bubbles:true}))");
    assert.ok(await js("!!document.querySelector('.preferences')"), 'file chooser cancel must not close settings dialog');
    await setFile('.profile-settings input[data-kind="avatar"]',image,'avatar.webp','image/webp');
    await until(title('.avatar-crop-dialog'),'avatar crop dialog');
    await fill('.avatar-crop-zoom input[type=range]','1.4');
    await click('[data-crop-confirm]');
    await until("!document.querySelector('.avatar-crop-dialog') && document.querySelector('.profile-editor-avatar img')?.naturalWidth === 256",'avatar crop and compression');
    await setFile('.profile-settings input[data-kind="avatar"]',gif,'avatar.gif','image/gif');
    await until("document.querySelector('.profile-editor-avatar img')?.src.startsWith('data:image/webp')",'avatar compression');
    await setFile('.profile-settings input[data-kind="banner"]',banner,'banner.webp','image/webp');
    await until("document.querySelector('.profile-editor-preview .profile-banner img')?.src.startsWith('data:image/webp')",'banner compression');
    await fill('.profile-settings input[placeholder="Чем занимаетесь?"]','Тестирую Spoke');
    await click('.settings-save-row .btn-primary');
    await until("document.querySelector('.settings-save-row')?.textContent.includes('Профиль сохранён')",'profile saved');
    await capture('21-profile-editor');
    await click('.settings-nav button:nth-child(6)');
    await fill('.theme-tone-range', '0');
    assert.equal(await js("document.documentElement.dataset.theme"),'light');
    assert.equal(await js("document.documentElement.style.getPropertyValue('--canvas')"),'#ffffff');
    await click('.accent-picker .color-swatch:nth-child(2)');
    await click('.appearance-settings .segmented button:last-child');
    assert.equal(await js("document.documentElement.dataset.density"),'compact');
    await capture('18-light-theme');
    await fill('.theme-tone-range', '25');
    assert.equal(await js("document.documentElement.dataset.theme"),'light');
    assert.notEqual(await js("document.documentElement.style.getPropertyValue('--canvas')"),'#ffffff');
    await capture('18a-gray-theme');
    await fill('.theme-tone-range', '49');
    const beforeMiddle = await js("getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim()");
    await fill('.theme-tone-range', '50');
    const afterMiddle = await js("getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim()");
    const channels = color => color.match(/[0-9a-f]{2}/gi).map(value => parseInt(value, 16));
    const left = channels(beforeMiddle), right = channels(afterMiddle);
    assert.ok(Math.max(...left.map((value, index) => Math.abs(value - right[index]))) <= 6, `tone jump: ${beforeMiddle} -> ${afterMiddle}`);
    await capture('18ab-middle-theme');
    await fill('.theme-tone-range', '60');
    assert.equal(await js("document.documentElement.dataset.theme"),'dark');
    await capture('18b-graphite-theme');
    await fill('.theme-tone-range', '100');
    assert.equal(await js("document.documentElement.dataset.theme"),'amoled');
    await setFile('.background-setting input[type=file]',image,'background.webp','image/webp');
    await until(title('.app-shell.has-background'),'local background');
    await fill('.appearance-settings input[type=range][min="0"][max="60"]', '50');
    assert.equal(await js("document.documentElement.style.getPropertyValue('--background-opacity')"),'50%');
    await capture('19-amoled-background');
    await fill('.theme-tone-range', '0');
    await click('.modal-header .icon-btn');
    await capture('19a-light-background');
    const railLayout = selector => js(`[...document.querySelectorAll('${selector}')].map(button => {
      const {x, y, width, height} = button.getBoundingClientRect();
      return [x, y, width, height];
    })`);
    const roomRail = await railLayout('.servers > button');
    assert.ok(roomRail.length >= 3 && roomRail.every(([, , w, h]) => w === 44 && h === 44));
    await click('.server-home');
    await until(title('.hub-shell.has-background .app-custom-background'), 'hub uses the local background');
    assert.deepEqual(await railLayout('.hub-logo, .hub-rail > button'), roomRail, 'rail buttons stay in place');
    assert.ok(await js("document.querySelector('.hub-shell .app-custom-background').style.backgroundImage.includes('data:image/webp')"));
    assert.ok(await js("!!document.querySelector('.hub-shell .hub-background-overlay')"));
    await capture('19b-light-hub-background');
    await click('.hub-settings-btn');
    await until(title('.preferences .settings-nav'), 'hub settings modal');
    await click('.preferences .modal-header .icon-btn');
    await until("!document.querySelector('.preferences')", 'close hub settings modal');
    await click('.hub-call-return');
    await until(title('.app-shell.has-background'), 'return from customized hub');
    await click('.dock-btns button[aria-label="Настройки"]');
    await until(title('.settings-nav'), 'settings modal reopen');
    await click('.settings-nav button:nth-child(6)');
    await click('.background-preview button');
    await fill('.theme-tone-range', '75');
    await click('.appearance-settings .segmented button:first-child');
    await click('.settings-nav button:nth-child(7)');
    const wav=Buffer.alloc(444);
    wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
    wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(8000,28);
    wav.writeUInt16LE(1,32);wav.writeUInt16LE(8,34);wav.write('data',36);wav.writeUInt32LE(400,40);wav.fill(128,44);
    await setFile('.sound-row input[type=file]',wav.toString('base64'),'join.wav','audio/wav');
    await until("document.querySelector('.sound-row')?.textContent.includes('Свой звук')",'custom sound');
    await click('.modal-header .icon-btn');
    await click('.members .member-row');
    await until(title('.person-card .profile-banner img'),'profile banner');
    await capture('22-profile-card');
    await click('.person-card .person-close');
    await click('.user-info-btn');
    await until(title('.self-popover-card'),'self profile popover');
    const popRect = await js("(() => { const r = document.querySelector('.self-popover-card').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, h: window.innerHeight }; })()");
    assert.ok(popRect.bottom > popRect.h - 110 && popRect.left < 40, `popover not anchored bottom-left: ${JSON.stringify(popRect)}`);
    await capture('23-self-popover');
    await click('.self-popover-card .profile-action-row');
    await click('.self-popover-card .profile-status-opt:nth-child(2)');
    await until("document.querySelector('.user-info-btn .presence-dot.away')",'away status from dock');
    await click('.self-popover-card .profile-action-row');
    await click('.self-popover-card .profile-status-opt:nth-child(1)');
    await until("document.querySelector('.user-info-btn .presence-dot.online')",'online status restored');
    await click('.self-popover-card .person-close');
    const other=await require('./server-fixture.cjs').signed(vc,vc.config.password);
    const uploaded=await vc.request('/api/profile',{ticket:other.ticket,avatar:image,animatedAvatar:gif,customStatus:'Ш'.repeat(64)});
    assert.equal(uploaded.status,200,uploaded.data.error);
    assert.equal((await vc.request('/api/token',{password:vc.config.password,encryptedMedia:true,identity:other.identity,ticket:other.ticket,roomId:'main'})).status,200);
    other.ws.send(JSON.stringify({type:'presence',roomId:'main'}));
    const remoteCard=`[...document.querySelectorAll('.participant-card')].find(c=>!c.textContent.includes('(вы)'))`;
    await until(`${remoteCard}?.querySelector('.big-avatar img')`,'remote avatar');
    assert.equal(await js("!document.querySelector('.card-vol-row') && !document.querySelector('.participant-card[draggable=true]')"), true);
    const status = `${remoteCard}.querySelector('.participant-status')`;
    assert.ok(await js(`${status}.clientWidth <= ${status}.parentElement.clientWidth && ${status}.title.length === 64`));
    await js(`${remoteCard}.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:240,clientY:240}))`);
    await until(title('.context-menu input[type=range]'), 'participant context menu volume');
    await fill('.context-menu input[type=range]', '36');
    await click('.context-menu-btn');
    assert.equal(await js("document.querySelector('.context-menu input[type=range]').value"), '0');
    await js("document.body.click()");
    await js(`${remoteCard}.click()`);
    await until(title('.profile-vol-controls button'), 'profile volume controls');
    await click('.profile-vol-controls button');
    assert.equal(await js("document.querySelector('.profile-vol-controls input').value"), '36');
    await click('.person-close');
    const staticSrc=await js(`${remoteCard}.querySelector('.big-avatar img').src`);
    other.ws.send(JSON.stringify({type:'presence',speaking:true}));
    await until(`${remoteCard}?.querySelector('.big-avatar img')?.src!==${JSON.stringify(staticSrc)}`,'GIF while speaking');
    assert.equal(await js(`fetch(${remoteCard}.querySelector('.big-avatar img').src).then(r=>r.blob()).then(b=>b.type)`),'image/gif');
    await capture('20-speaking-gif');
    other.ws.send(JSON.stringify({type:'presence',speaking:false}));
    await until(`${remoteCard}?.querySelector('.big-avatar img')?.src===${JSON.stringify(staticSrc)}`,'static avatar after speech');
    other.ws.close();
    console.log('PASS profile uploads, GIF speech, themes, local background and custom sound');
  }
  await click('.voice-toggle');
  await until(title('.voice-toggle.enabled'), 'voice only mode');
  await delay(750);
  await click('.connection-summary');
  const tab = n => click('.settings-nav button:nth-child(' + n + ')');
  const toggleDev = async () => { await tab(4); await click('#dev-mode'); };
  if (!developer) {
    await until(title('.connection-details'), 'basic network');
    await plain();
    await capture('08-simple');
    await tab(1);
    await plain();
    await tab(2);
    await plain();
    await toggleDev();
    await until("document.querySelector('#dev-mode')?.checked", 'dev enabled');
    await capture('09-dev');
    await tab(1);
    await until(title('.dsp-badge'), 'dev audio');
    await tab(3);
  }
  await until(title('.diag-grid'), 'network tab');
  await capture('05-diagnostics');
  await js("document.querySelector('.settings-stack .segmented button:last-child').click()");
  await until("document.querySelector('.connection-summary')?.textContent.includes('TCP')", 'switch TCP', 27000);
  await toggleDev();
  await tab(3);
  await plain();
  await until(title('.network-settings .segmented button:last-child.active'), 'backup mode visible in simple UI');
  await toggleDev();
  await tab(3);
  await until(title('.network-settings .segmented button:last-child.active'), 'preserved TCP');
  console.log('PASS DEV Mode and retained settings');
  await checkMediaRoute();
  console.log('PASS change transport');
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await until("!document.querySelector('.modal-header')", 'Escape closes settings', 3000);
  await click('.stage-header-left button');
  await until("!document.querySelector('.sidebar') && document.querySelector('.call-dock .dock-btns')", 'controls visible');
  assert.ok(await js(`[...document.querySelectorAll('.call-dock button')].every(button => {
    const rect = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  })`), 'members must not cover call controls');
  await click('.stage-header-left button');
  await vc.stop();
  await until("document.querySelector('.server-sub')?.textContent.includes('Восстанавливаю')", 'server offline');
  await delay(2000);
  await vc.start();
  await until("document.querySelector('.server-sub')?.textContent.includes('В сети')", 'lobby reconnected', 26000);
  await until(inVoice, 'voice reconnected', 75000);
  await until("document.querySelector('.connection-summary')?.textContent.includes('TCP')", 'reconnected via TCP', 12000);
  console.log('PASS return after restart');
  if (spare) {
    await vc.stop();
    const switchedAt = Date.now();
    await until("document.querySelector('.server-title strong')?.textContent === 'Резерв'", 'automatic host change', 90000);
    await until(inVoice, 'join matching room on backup', 35000);
    assert.equal(await js("document.querySelector('.dock-btns button')?.classList.contains('danger')"), true);
    await capture('07-backup');
    console.log('PASS opt-in backup with microphone muted after', Math.round((Date.now() - switchedAt) / 1000), 's');
  }
  await click('.voice-status-bar .icon-btn.danger');
  await until("!document.querySelector('.voice-status-bar')", 'leave voice');
  await delay(4400);
  assert.equal(await js("!!document.querySelector('.voice-status-bar')"), false);
  await click('.server-title'); await click('.server-bar button[title="Выйти с сервера"]');
  await until(title('.server-choice'), 'saved servers');
  await until(title('.hub-server-list'), 'server hub after logout');
  if (direct) {
    assert.equal(await js("!!document.querySelector('#vc-address')"), false);
    assert.ok((await js("document.querySelector('.server-pick small').textContent")).includes('203.0.113.7'));
    await click('.server-pick');
    await until(title('.app-shell'), 'saved Direct invite on LAN');
    console.log('PASS saved Direct invite');
  } else await capture('06-saved');
  const raw = fs.readFileSync(path.join(profile, 'vc-settings.json'), 'utf8');
  assert.equal(raw.includes(vc.config.password), false);
  assert.ok(JSON.parse(raw).protectedSettings);
  console.log('PASS leave stays left, logout and encrypted settings');
}

const timeout = setTimeout(() => { console.error('Client test timed out'); app.exit(1); }, 310000);
run().then(() => finish(0), async error => {
  console.error('FAIL', error.message.slice(0, 280));
  const win = require('electron').BrowserWindow.getAllWindows()[0];
  if (win) {
    const image = await win.webContents.capturePage();
    if (!image.isEmpty()) fs.writeFileSync(path.join(snapshots, 'failure.png'), image.toPNG());
  }
  await finish(1);
});

async function finish(code) {
  clearTimeout(timeout);
  await vc.dispose();
  await spare?.dispose();
  console.log('VC_PROFILE_TEMP=' + profile);
  if (code === 0 && process.env.VC_TEST_QUIT) app.quit();
  else app.exit(code);
}
