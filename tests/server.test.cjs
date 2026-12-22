const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { X509Certificate } = require('node:crypto');
const WebSocket = require('../server/node_modules/ws');
const { fixture } = require('./server-fixture.cjs');

test('secure server, lobby, isolated audio probe, restart', { timeout: 45000 }, async t => {
  const vc = fixture(28110);
  t.after(() => vc.dispose());
  await vc.start();
  const pin = vc.pin;
  assert.equal(new X509Certificate(vc.ca).fingerprint256.replaceAll(':', '').toLowerCase(), pin);
  const health = await vc.request('/api/health');
  assert.equal(health.data.mediaReady, true);
  assert.equal(health.data.protocolVersion, 3);
  assert.equal((await vc.request('/api/auth', { password: 'wrong', encryptedMedia: true })).status, 401);
  const auth = { password: vc.config.password, encryptedMedia: true };
  const owner = new URL(vc.ownerInvite).searchParams.get('p');
  const admin = new URL(vc.adminInvite).searchParams.get('p');
  for (const [password, role] of [[owner, 'owner'], [admin, 'admin'], [auth.password, 'guest']]) {
    const { data } = await vc.request('/api/auth', { password, encryptedMedia: true });
    assert.equal(data.role, role);
    assert.ok(data.guestPassword === auth.password && !data.mediaKey && !data.owner && !data.admin);
  }
  assert.equal((await vc.request('/api/auth', { password: auth.password })).status, 403);
  assert.equal((await vc.request('/api/rooms', { ...auth, name: 'no' })).status, 403);
  const fs = require('node:fs');
  const config = fs.readFileSync(vc.temp + '/server-config.json', 'utf8');
  assert.ok(JSON.parse(config).protectedSecrets && !config.includes(auth.password) && !config.includes(owner));
  assert.ok(!fs.existsSync(vc.temp + '/livekit.runtime.yaml'));
  assert.ok(!fs.readFileSync(vc.temp + '/vc-tls/identity.private.json','utf8').includes('PRIVATE KEY'));
  assert.equal((await vc.request('/api/auth', auth)).data.rooms.length, 4);
  const ws = new WebSocket(vc.url.replace('https:', 'wss:') + '/ws', { ca: vc.ca });
  await once(ws, 'open');
  const first = once(ws, 'message');
  ws.send(JSON.stringify({ type: 'hello', ...auth, name: 'Проба', identity: 'test' }));
  assert.equal(JSON.parse((await first)[0]).onlineCount, 1);
  const second = once(ws, 'message');
  ws.send(JSON.stringify({ type: 'ping', clientTime: 123 }));
  assert.equal(JSON.parse((await second)[0]).clientTime, 123);
  const probe = (await vc.request('/api/voice-check', auth)).data;
  assert.ok(probe.source && probe.sink && probe.source !== probe.sink);
  assert.equal((await vc.request('/api/token', { password: auth.password, roomId: 'main' })).status, 403);
  const token = (await vc.request('/api/token', { ...auth, identity: 'test', roomId: 'main' })).data;
  assert.ok(token.ok && token.token);
  assert.equal(token.turn, null);
  assert.equal((await vc.request('/api/rooms', { password: admin, name: 'Проба' })).status, 200);
  assert.equal((await vc.request('/api/rooms', { password: owner, name: 'Команда' })).status, 200);
  ws.close();
  await vc.stop();
  await vc.start();
  assert.equal(vc.pin, pin);
  assert.equal((await vc.request('/api/auth', auth)).status, 200);
});

for (const shared of [true, false]) {
  test('HTTPS and TURN over TLS on ' + (shared ? 'one port' : 'different ports'), { timeout: 35000 }, async t => {
    const { generate } = require('../server/node_modules/selfsigned');
    const net = require('node:tls');
    const fs = require('node:fs');
    const path = require('node:path');
    const domain = 'turn.vc.test';
    const port = shared ? 28130 : 28145;
    const vc = fixture(shared ? port : 28140, {
      turn: { domain, port, certFile: 'test.crt', keyFile: 'test.key', internalPort: 28139 },
    });
    t.after(() => vc.dispose());
    const { cert, private: key } = await generate([{ name: 'commonName', value: domain }], {
      algorithm: 'sha256', keyType: 'ec',
      extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: domain }] }],
    });
    fs.writeFileSync(path.join(vc.temp, 'test.crt'), cert);
    fs.writeFileSync(path.join(vc.temp, 'test.key'), key);
    await vc.start();
    const health = await vc.request('/api/health');
    assert.equal(health.data.turn, 'turns:' + domain + ':' + port + '?transport=tcp');
    const ws = new WebSocket(vc.url.replace('https:', 'wss:') + '/ws', { ca: vc.ca });
    await once(ws, 'open');
    const welcome = once(ws, 'message');
    ws.send(JSON.stringify({ type: 'hello', password: vc.config.password, name: 'Проба', identity: 'test' }));
    assert.equal(JSON.parse((await welcome)[0]).onlineCount, 1);
    ws.close();
    const client = net.connect({ host: '127.0.0.1', port, ca: cert, servername: domain });
    client.setTimeout(4000, () => client.destroy(new Error('TURN listener timeout')));
    await once(client, 'secureConnect');
    assert.equal(client.authorized, true);
    // Standard STUN Binding request on the local TURN listener, no external service.
    const request = Buffer.concat([Buffer.from('000100002112a442', 'hex'), require('node:crypto').randomBytes(12)]);
    const response = once(client, 'data');
    client.write(request);
    const [data] = await response;
    client.destroy();
    assert.equal(data.readUInt16BE(), 0x0101);
    assert.deepEqual(data.subarray(8, 20), request.subarray(8, 20));
  });
}
