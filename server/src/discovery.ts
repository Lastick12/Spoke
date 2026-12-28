import dgram from 'node:dgram';
import { randomBytes } from 'node:crypto';
import { isIPv4 } from 'node:net';
import os from 'node:os';
import { hostNetworks } from './network.js';

const group = '239.255.84.3', port = 47789;
type Link = { address: string; netmask: string };
type Result = { name: string; fingerprint: string; address: string; port: number };

function lanLinks() {
  const local = new Set(hostNetworks().filter(n => n.kind === 'lan').map(n => n.address));
  return Object.values(os.networkInterfaces()).flatMap(entries => entries || [])
    .filter(n => local.has(n.address) && isIPv4(n.netmask) && n.netmask !== '0.0.0.0');
}
function nearby(link: Link, address: string) {
  if (!isIPv4(address)) return false;
  const ip = address.split('.').map(Number), own = link.address.split('.').map(Number);
  return link.netmask.split('.').every((mask,i) => ((ip[i] ^ own[i]) & Number(mask)) === 0);
}
function close(socket: dgram.Socket) {
  try { socket.close(); } catch { /* bind failed or already closed */ }
}
const validPin = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0,48);

// Only respond to a local query. No invitations, account identifiers or connection keys.
export async function announceLan(addresses: string[], info: () => Omit<Result,'address'>, links: Link[] = lanLinks()) {
  const allowed = links.filter(link => addresses.includes(link.address));
  if (!allowed.length || !validPin(info().fingerprint)) return;
  const socket = dgram.createSocket({type:'udp4', reuseAddr:true});
  const ready = await new Promise<boolean>(resolve => {
    socket.on('error', () => { close(socket); resolve(false); });
    socket.bind(port, '0.0.0.0', () => {
      let count = 0;
      for (const link of allowed) {
        try { socket.addMembership(group, link.address); count++; } catch { /* unavailable adapter */ }
      }
      resolve(count > 0);
    });
  });
  if (!ready) {close(socket); return;}
  let since = 0;
  const seen = new Set<string>();
  socket.on('message', (data, peer) => {
    if (data.length !== 40 || !allowed.some(link=>nearby(link,peer.address))) return;
    const match = /^SPOKE\/1 ([a-f0-9]{32})$/.exec(data.toString('utf8'));
    if (!match) return;
    const now = Date.now();
    if (now - since > 1000) { seen.clear(); since = now; }
    if (seen.size >= 24 || seen.has(peer.address)) return;
    seen.add(peer.address);
    const {name, fingerprint, port} = info();
    socket.send(JSON.stringify({nonce:match[1],name:clean(name),fingerprint,port}),peer.port,peer.address,()=>{});
  });
  return () => close(socket);
}

export async function findLan(links: Link[] = lanLinks()) {
  if (!links.length) throw new Error('Подключитесь к локальной сети и повторите поиск.');
  const found = new Map<string, Result>();
  await Promise.all(links.slice(0,6).map(link => new Promise<void>(resolve => {
    const socket = dgram.createSocket('udp4');
    const nonce = randomBytes(16).toString('hex');
    const done = () => { clearTimeout(timer); close(socket); resolve(); };
    const timer = setTimeout(done,1500);
    socket.on('error',done);
    socket.on('message',(data,peer)=>{
      if (found.size >= 64 || data.length > 512 || peer.port !== port || !nearby(link,peer.address)) return;
      try {
        const v = JSON.parse(data.toString());
        if (v.nonce !== nonce || typeof v.name !== 'string' || !clean(v.name) || !validPin(v.fingerprint) ||
            !Number.isInteger(v.port) || v.port < 1 || v.port > 65535) return;
        found.set(v.fingerprint,{name:clean(v.name),fingerprint:v.fingerprint,address:peer.address,port:v.port});
      } catch { /* ignore unrelated datagrams */ }
    });
    socket.bind(0,link.address,()=>{
      try {
        socket.setMulticastInterface(link.address);
        socket.setMulticastTTL(1);
        socket.send('SPOKE/1 '+nonce,port,group,err=>{ if (err) done(); });
      } catch { done(); }
    });
  })));
  return [...found.values()];
}
