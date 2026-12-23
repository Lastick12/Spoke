const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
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
