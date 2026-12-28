const assert = require('node:assert/strict');
const test = require('node:test');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const esbuild = require(path.join(__dirname, '..', 'client', 'node_modules', 'esbuild'));

const out = path.join(os.tmpdir(), `spoke-patch-sec-${process.pid}.cjs`);
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'client', 'electron', 'patchSecurity.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: out,
});
const {
  GITHUB_MANIFEST_URL,
  GITHUB_PACKAGE_URL,
  isAllowedGithubUrl,
  fetchGithubAsset,
  signedUpdate,
  verifyManifestSignature,
} = require(out);
test.after(() => fs.rmSync(out, { force: true }));

test('GitHub update URL whitelist allows only official HTTPS GitHub hosts', () => {
  assert.ok(isAllowedGithubUrl(GITHUB_MANIFEST_URL));
  assert.ok(isAllowedGithubUrl(GITHUB_PACKAGE_URL));
  assert.ok(isAllowedGithubUrl('https://objects.githubusercontent.com/github-production-release-asset-1/file.zip'));
  assert.ok(isAllowedGithubUrl('https://release-assets.githubusercontent.com/file.zip'));
  assert.equal(isAllowedGithubUrl('http://github.com/Lastick12/Spoke/releases/latest/download/manifest.json'), null);
  assert.equal(isAllowedGithubUrl('https://127.0.0.1/manifest.json'), null);
  assert.equal(isAllowedGithubUrl('https://evil.github.com.attacker.test/manifest.json'), null);
  assert.equal(isAllowedGithubUrl('https://user:pass@github.com/Lastick12/Spoke'), null);
  assert.equal(isAllowedGithubUrl('https://github.com:8443/Lastick12/Spoke'), null);
});

test('fetchGithubAsset follows allowed redirect and blocks untrusted redirect', async () => {
  let hops = 0;
  const okFetcher = async (url) => {
    hops++;
    if (hops === 1) {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://objects.githubusercontent.com/asset/manifest.json' },
      });
    }
    assert.equal(url, 'https://objects.githubusercontent.com/asset/manifest.json');
    return new Response('{"ok":true}', { status: 200 });
  };
  const res = await fetchGithubAsset(okFetcher, GITHUB_MANIFEST_URL, 5000, 'Spoke/1.8.5');
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '{"ok":true}');

  const evilFetcher = async () =>
    new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/evil.zip' } });
  await assert.rejects(
    () => fetchGithubAsset(evilFetcher, GITHUB_PACKAGE_URL, 5000, 'Spoke/1.8.5'),
    /недоверенный адрес/,
  );

  const loopFetcher = async () =>
    new Response(null, { status: 302, headers: { location: GITHUB_MANIFEST_URL } });
  await assert.rejects(
    () => fetchGithubAsset(loopFetcher, GITHUB_MANIFEST_URL, 5000, 'Spoke/1.8.5'),
    /перенаправлений/,
  );
});

test('verifyManifestSignature and signedUpdate reject invalid or tampered manifests', () => {
  const fake = {
    version: '1.8.5',
    buildId: '20261224-120000',
    builtAt: '2026-12-24T12:00:00.000Z',
    sha256: 'a'.repeat(64),
    sizeBytes: 1024,
    notes: 'Test',
    signature: Buffer.alloc(64).toString('base64'),
  };
  assert.equal(verifyManifestSignature(fake), false);
  assert.equal(signedUpdate(fake, { version: '1.8.4', buildId: '20261223-180000' }), false);
  assert.equal(signedUpdate({ ...fake, sizeBytes: 0 }, { version: '1.8.4', buildId: '20261223-180000' }), false);
  assert.equal(signedUpdate({ ...fake, version: '1.8.3' }, { version: '1.8.4', buildId: '20261223-180000' }), false);
});

test('apply-update.ps1 survives Electron app.quit, installs patch with Cyrillic path and restarts target', async () => {
  const electronExe = path.join(__dirname, '..', 'client', 'node_modules', 'electron', 'dist', 'electron.exe');
  if (process.platform !== 'win32' || !fs.existsSync(electronExe)) return;

  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'Spoke Тест Обновления '));
  const patchSrc = path.join(sandbox, 'patch-src');
  const installDir = path.join(sandbox, 'Папка Клиента');
  const appDir = path.join(installDir, 'resources', 'app');
  const stubExe = path.join(installDir, 'Spoke-Test-Stub.cmd');
  const restartedFlag = path.join(installDir, 'restarted.txt');
  const stamp = crypto.randomUUID();
  const zipPath = path.join(os.tmpdir(), `vc-patch-${stamp}.zip`);
  const psPath = path.join(os.tmpdir(), `vc-apply-${stamp}.ps1`);
  const cfgPath = path.join(os.tmpdir(), `vc-apply-${stamp}.json`);
  const harnessPath = path.join(sandbox, 'launch-harness.cjs');

  try {
    fs.mkdirSync(path.join(appDir, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'dist', 'build-info.json'), JSON.stringify({ version: '1.8.5', buildId: '20261223-180000' }));
    fs.writeFileSync(path.join(appDir, 'node_modules', 'keep.txt'), 'kept');
    fs.writeFileSync(stubExe, '@echo off\r\necho RESTARTED > restarted.txt\r\n', 'ascii');

    fs.writeFileSync(path.join(appDir, 'node_modules','replace.txt'), 'old');
    fs.mkdirSync(path.join(patchSrc, 'node_modules'), { recursive:true });
    fs.writeFileSync(path.join(patchSrc, 'node_modules','replace.txt'), 'new');
    fs.mkdirSync(path.join(patchSrc, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(patchSrc, 'dist-electron'), { recursive: true });
    fs.writeFileSync(path.join(patchSrc, 'dist', 'index.html'), '<html>1.8.6</html>');
    fs.writeFileSync(path.join(patchSrc, 'dist', 'build-info.json'), JSON.stringify({ version: '1.8.6', buildId: '20261223-190000' }));
    fs.writeFileSync(path.join(patchSrc, 'dist-electron', 'main.cjs'), '// main');
    fs.writeFileSync(path.join(patchSrc, 'dist-electron', 'preload.cjs'), '// preload');
    fs.writeFileSync(path.join(patchSrc, 'package.json'), JSON.stringify({ name: 'spoke-client', version: '1.8.6' }));

    const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    execFileSync(psExe, [
      '-NoProfile',
      '-Command',
      `Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:SRC, $env:ZIP)`,
    ], { env: { ...process.env, SRC: patchSrc, ZIP: zipPath }, windowsHide: true });

    const expectedSha = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
    fs.copyFileSync(path.join(__dirname, '..', 'client', 'electron', 'apply-update.ps1'), psPath);

    fs.writeFileSync(
      harnessPath,
      `
const { app } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
app.whenReady().then(async () => {
  fs.writeFileSync(${JSON.stringify(cfgPath)}, JSON.stringify({
    ParentPid: process.pid,
    ZipPath: ${JSON.stringify(zipPath)},
    AppDir: ${JSON.stringify(appDir)},
    ExePath: ${JSON.stringify(stubExe)},
    ExpectedSha: ${JSON.stringify(expectedSha)},
  }), 'utf8');
  const launcher = "Start-Process -FilePath $env:SPOKE_PS_EXE -WindowStyle Hidden -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File',$env:SPOKE_PS_FILE,'-ConfigPath',$env:SPOKE_CFG_FILE)";
  await new Promise((resolve, reject) => {
    execFile(${JSON.stringify(psExe)}, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', launcher], {
      windowsHide: true,
      timeout: 15000,
      env: { ...process.env, SPOKE_PS_EXE: ${JSON.stringify(psExe)}, SPOKE_PS_FILE: ${JSON.stringify(psPath)}, SPOKE_CFG_FILE: ${JSON.stringify(cfgPath)} },
    }, (err) => (err ? reject(err) : resolve()));
  });
  setTimeout(() => app.quit(), 150);
});
`,
    );

    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    execFileSync(electronExe, [harnessPath], { env, windowsHide: true, timeout: 20000 });

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (fs.existsSync(restartedFlag) && !fs.existsSync(zipPath) && !fs.existsSync(cfgPath)) break;
      await delay(200);
    }

    assert.equal(fs.existsSync(restartedFlag), true, 'Target app was not restarted after patch');
    const updatedInfo = JSON.parse(fs.readFileSync(path.join(appDir, 'dist', 'build-info.json'), 'utf8'));
    assert.equal(updatedInfo.version, '1.8.6');
    assert.equal(fs.readFileSync(path.join(appDir, 'node_modules', 'keep.txt'), 'utf8'), 'kept');
    assert.equal(fs.readFileSync(path.join(appDir, 'node_modules', 'replace.txt'), 'utf8'), 'new');
    assert.equal(fs.existsSync(zipPath), false, 'Temp zip not cleaned');
    assert.equal(fs.existsSync(cfgPath), false, 'Temp config not cleaned');
    assert.equal(fs.existsSync(psPath), false, 'Temp script not cleaned');
  } finally {
    fs.rmSync(zipPath, { force: true });
    fs.rmSync(psPath, { force: true });
    fs.rmSync(cfgPath, { force: true });
    fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
