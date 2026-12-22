// Update package signing helper. The verification public key is bundled into Electron main.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const publicPath = path.resolve(__dirname, '../client/electron/update-key.json');
const defaultSecretPath = path.join(process.env.LOCALAPPDATA || os.homedir(), 'VC', 'update-key.dpapi');
const secretPath = path.resolve(process.env.VC_SIGNING_KEY || defaultSecretPath);

function windowsProtect(bytes, action) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$data = [Convert]::FromBase64String([Console]::In.ReadToEnd())',
    `$out = [Security.Cryptography.ProtectedData]::${action}($data,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    '[Console]::Out.Write([Convert]::ToBase64String($out))',
  ].join('; ');
  const exe = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const output = execFileSync(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: bytes.toString('base64'), encoding: 'utf8', windowsHide: true,
  });
  return Buffer.from(output.trim(), 'base64');
}

function key() {
  const secret = windowsProtect(fs.readFileSync(secretPath), 'Unprotect');
  try {
    const privateKey = crypto.createPrivateKey({ key: secret, format: 'der', type: 'pkcs8' });
    const derived = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' });
    if (JSON.parse(fs.readFileSync(publicPath, 'utf8')).publicKey !== derived) throw Error('Wrong VC signing key');
    return privateKey;
  } finally { secret.fill(0); }
}

const [command, manifestPath] = process.argv.slice(2);
if (command === 'init') {
  if (fs.existsSync(publicPath) || fs.existsSync(secretPath)) throw Error('Signing key already exists. Never rotate it during a build.');
  const pair = crypto.generateKeyPairSync('ed25519');
  const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' });
  const der = pair.privateKey.export({ type: 'pkcs8', format: 'der' });
  fs.mkdirSync(path.dirname(secretPath), { recursive: true });
  fs.writeFileSync(secretPath, windowsProtect(der, 'Protect'), { flag: 'wx', mode: 0o600 });
  der.fill(0);
  fs.writeFileSync(publicPath, JSON.stringify({ publicKey }, null, 2) + '\n', { flag: 'wx' });
  key();
  console.log('Created and verified DPAPI-protected signing key outside the project.');
} else if (command === 'check') {
  key();
  console.log('VC signing key OK.');
} else if (command === 'sign') {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
  const zip = fs.readFileSync(path.join(path.dirname(manifestPath), 'client-patch.zip'));
  manifest.sizeBytes = zip.length;
  manifest.sha256 = crypto.createHash('sha256').update(zip).digest('hex');
  const { version, buildId, builtAt, sha256, sizeBytes, notes } = manifest;
  const body = JSON.stringify(['VC-Windows-x64-v1', version, buildId, builtAt, sha256, sizeBytes, notes || '']);
  manifest.signature = crypto.sign(null, Buffer.from(body), key()).toString('base64');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log('Signed client patch ' + buildId);
} else {
  throw Error('Use init, check or sign <manifest.json>');
}
