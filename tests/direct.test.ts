import { selectNetworks } from '../server/src/network';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import tls from 'node:tls';
import os from 'node:os';
import { installServerTrust, nearby } from '../client/electron/trust';
import { buildInviteString, parseInviteString } from '../client/src/settings';
import { login, savedLogin, fallbackServers } from '../client/src/network/endpoints';

const lan = '192.168.3.8';
const base = 'https://203.0.113.7:7890';
const pin = 'a'.repeat(64);
const network = { wifi: [{ address: '192.168.3.23', family: 'IPv4', netmask: '255.255.255.0', internal: false }] } as ReturnType<typeof os.networkInterfaces>;

test('one invite preserves LAN, Radmin and Tailscale, manual selection cannot add an unrelated address', t => {
  const adapter = (address: string) => [{ ...network.wifi![0], address, netmask: '255.255.255.255' }];
  const nets = { ...network, Radmin: adapter('26.1.1.9'), Tailscale: adapter('100.90.10.2'), other: adapter('203.0.113.8') };
  t.mock.method(os, 'networkInterfaces', () => nets);
  const addresses = selectNetworks().map(c => c.address);
  assert.deepEqual(addresses, ['192.168.3.23', '26.1.1.9', '100.90.10.2']);
  assert.deepEqual(selectNetworks(['26.1.1.9']).map(c => c.address), ['26.1.1.9']);
  assert.throws(() => selectNetworks(['203.0.113.8']));
  assert.throws(() => selectNetworks([]));
  assert.equal(nearby('26.1.2.3', network), false);
  assert.equal(nearby('26.1.2.3', nets), true);
  assert.equal(nearby('100.72.4.3', nets), true);
  const invite = buildInviteString(base, 'temporary', pin, addresses.join(','));
  assert.equal(parseInviteString(invite)?.lan, addresses.join(','));
  assert.equal(parseInviteString(invite)?.address, base);
});

test('LAN hints must be private, on-link IPv4 hosts', () => {
  assert.ok(nearby(lan, network));
  for (const host of ['192.168.3.0', '192.168.3.255', '192.168.4.8', '127.0.0.1', '203.0.113.7', lan + ':80', 'localhost']) {
    assert.equal(nearby(host, network), false);
  }
});

test('same invite on both networks, wrong local certificate never receives a password', async t => {
  t.mock.method(os, 'networkInterfaces', () => network);
  const invite = buildInviteString(base, 'sample + &', pin, lan);
  const entry = parseInviteString(invite)!;
  assert.equal(entry.lan, lan);
  let localMatch = false;
  const attempts: string[] = [];
  t.mock.method(tls, 'connect', ({ host }: { host: string }) => {
    attempts.push(host);
    const socket = Object.assign(new EventEmitter(), {
      destroy() { socket.emit('close'); },
      getPeerX509Certificate: () => ({
        fingerprint256: host === lan && !localMatch ? 'b'.repeat(64) : pin,
        validFrom: '2020-01-01', validTo: '2100-01-01',
      }),
    });
    queueMicrotask(() => socket.emit('secureConnect'));
    return socket;
  });
  const trust = installServerTrust({ setCertificateVerifyProc() {} } as any, () => undefined);
  Object.assign(globalThis, { window: { vcAPI: { trustEndpoint: trust.prepare } } });
  t.after(() => Reflect.deleteProperty(globalThis, 'window'));
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests.push(url);
    return Response.json({ ok: true, protocolVersion: 2, rooms: [], lan });
  });
  const external = await login(entry);
  assert.deepEqual(attempts, [lan, '203.0.113.7']);
  assert.deepEqual(requests, [base + '/api/auth']);
  localMatch = true;
  const local = await login(savedLogin(external, [])[0]);
  assert.equal(local.session.baseUrl, 'https://' + lan + ':7890');
  assert.equal(buildInviteString(local.session.inviteAddress, local.session.password, local.session.fingerprint, local.session.lan), invite);
  const saved = savedLogin(local, savedLogin(external, []));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].address, base);
  assert.equal(fallbackServers([{ ...saved[0], fallback: true }], local.session.savedAddress).length, 0);
  localMatch = false;
  assert.equal((await login(saved[0])).session.baseUrl, base);
});
