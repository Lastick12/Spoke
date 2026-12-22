// Isolated test data. Never use the portable server's configuration or credentials.
const { fork } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const root = path.resolve(__dirname, '..');

function fixture(port, overrides = {}, direct = false) {
  const serverRoot = path.resolve(process.env.VC_TEST_SERVER || path.join(root, 'server'));
  // LiveKit resolves ../bin from the data directory. Keep the executable path
  // stable so Windows Firewall can reuse the same permission across runs.
  const temp = fs.mkdtempSync(path.join(serverRoot, '.vc-stage-test-'));
  const config = {
    serverName: 'Команда', password: randomBytes(16).toString('hex'),
    apiPort: port, livekitPort: port + 1, tcpPort: port + 2, udpPort: port + 3, ...overrides,
  };
  fs.writeFileSync(path.join(temp, 'server-config.json'), JSON.stringify(config));
  let child;
  let fingerprint;
  let directInvite;
  let ownerInvite;
  const url = 'https://127.0.0.1:' + port;
  return {
    temp, config, url,
    get pin() { return fingerprint; },
    get invite() { return directInvite; },
    get ownerInvite() { return ownerInvite; },

    get pid() { return child?.pid; },
    get ca() { return JSON.parse(fs.readFileSync(path.join(temp, 'vc-tls/identity.private.json'), 'utf8')).cert; },
    async start(expectOwner=true) {
      const file = path.join(serverRoot, process.env.VC_TEST_SERVER ? 'server.cjs' : 'dist/server.cjs');
      const bundledNode = path.join(root, '.tools/node/node.exe');
      const nodeExe = fs.existsSync(bundledNode) ? bundledNode : (process.env.VC_NODE_EXE || 'node');
      const mode = direct ? [...(process.env.VC_TEST_MULTI ? ['--auto'] : []), '--public', '--ip', '203.0.113.7'] : ['--ip', '127.0.0.1'];
      child = fork(file, [...mode, '--no-upnp', '--offline', '--owner'], {
        cwd: temp, silent: true, windowsHide: true,
        execPath: nodeExe, execArgv: [],
        env: { ...process.env, VC_BASE_DIR: temp, NO_PROXY: 'localhost,127.0.0.1' },
      });
      let errors = '';
      child.stderr.on('data', data => { errors += data.toString(); });
      let output = '';
      child.stdout.on('data', data => { output += data.toString(); });
      const ready = await new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(new Error('Server did not start. ' + errors)), 18000);
        child.once('message', msg => { clearTimeout(deadline); resolve(msg); });
        child.once('exit', code => { clearTimeout(deadline); reject(new Error('Server exit ' + code + ': ' + errors)); });
      });
      if (ready.event !== 'ready') throw new Error('Invalid readiness response');
      fingerprint = ready.fingerprint;
      for (let i = 0; i < 50 && !output.includes(expectOwner?'Только для владельца:':'vcs://'); i++) await new Promise(r => setTimeout(r, 50));
      const invites = output.match(/vcs:\/\/[^\s]+/g) || [];
      [directInvite, ownerInvite] = invites;
      if ((expectOwner && !ownerInvite) || !directInvite || !new URL(directInvite).hash) throw new Error('Missing secure invitation');
      if (direct && !new URL(directInvite).searchParams.get('lan')) throw new Error('Direct test needs a LAN adapter');
      output = '';
    },
    request(pathname, body, headers = {}) {
      return new Promise((resolve, reject) => {
        const req = https.request(url + pathname, {
          method: body ? 'POST' : 'GET', ca: this.ca, allowPartialTrustChain: true, agent: false, timeout: 5000,
          headers: { 'Content-Type': 'application/json', ...headers },
        }, res => {
          const chunks = [];
          res.on('data', chunk => { chunks.push(chunk); });
          res.on('end', () => {
            const data = Buffer.concat(chunks);
            resolve({ status: res.statusCode, headers:res.headers,
              data:String(res.headers['content-type']).includes('application/json')?JSON.parse(data.toString()):data });
          });
        });
        req.on('error', reject);
        req.on('timeout', () => req.destroy(new Error('Request timed out')));
        req.end(body ? JSON.stringify(body) : undefined);
      });
    },
    async stop() {
      if (!child || child.exitCode !== null || child.signalCode) return;
      const done = once(child, 'exit');
      child.send('shutdown');
      await done;
    },
    async dispose() {
      await this.stop();
      if (path.dirname(temp) !== serverRoot || !/^\.vc-stage-test-[a-zA-Z0-9]{6}$/.test(path.basename(temp))) throw new Error('Invalid temp root');
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

const WebSocket = require('../server/node_modules/ws');
async function signed(vc,password,key=require('node:crypto').generateKeyPairSync('ed25519')) {
  const crypto=require('node:crypto');
  const pub=key.publicKey.export({format:'der',type:'spki'});
  const identity=crypto.createHash('sha256').update(pub).digest('hex');
  const ws=new WebSocket(vc.url.replace('https:', 'wss:')+'/ws',{ca:vc.ca,allowPartialTrustChain:true});
  const challenge=JSON.parse((await once(ws,'message'))[0]);
  const proof=crypto.sign(null,Buffer.from('Spoke/1.7/'+challenge.nonce+':'+vc.pin),key.privateKey);
  const state=new Promise(resolve=>ws.on('message',raw=>{const msg=JSON.parse(raw);if(msg.type==='state')resolve(msg)}));
  ws.send(JSON.stringify({type:'hello',identity,password,name:'Тест',pub:pub.toString('base64'),proof:proof.toString('base64')}));
  const {ticket}=JSON.parse((await once(ws,'message'))[0]);
  return {ws,identity,ticket,key,state:await state};
}
module.exports = { fixture, root, signed };
