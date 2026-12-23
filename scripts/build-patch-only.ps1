param(
  [string]$Notes = "",
  [string]$UpdatesDir
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$bundledNodeDir = Join-Path $root '.tools\node'
if (Test-Path -LiteralPath (Join-Path $bundledNodeDir 'node.exe') -PathType Leaf) {
  $env:PATH = "$bundledNodeDir;$env:PATH"
  $node = Join-Path $bundledNodeDir 'node.exe'
  $npm = Join-Path $bundledNodeDir 'npm.cmd'
} else {
  $node = (Get-Command node.exe -ErrorAction Stop).Source
  $npm = (Get-Command npm.cmd -ErrorAction Stop).Source
}

$version = (Get-Content -Raw -Encoding UTF8 "$root\client\package.json" | ConvertFrom-Json).version
if (!$Notes) { $Notes = "Spoke $version" }
$when = [DateTime]::UtcNow
$buildId = $when.ToString('yyyyMMdd-HHmmss')
$info = [ordered]@{ version = $version; buildId = $buildId; builtAt = $when.ToString('o') }
$utf8 = [Text.UTF8Encoding]::new($false)
if (!$UpdatesDir) {
  $releasesRoot = if ($env:VC_RELEASES_DIR) { $env:VC_RELEASES_DIR } else { Join-Path $root 'dist-release' }
  $UpdatesDir = Join-Path $releasesRoot "$version\patches\$buildId"
}
$UpdatesDir = [IO.Path]::GetFullPath($UpdatesDir)
if (Test-Path -LiteralPath $UpdatesDir) { throw "Choose a new directory. Already exists: $UpdatesDir" }
& $node "$PSScriptRoot\sign-update.cjs" check
if ($LASTEXITCODE -ne 0) { throw 'Signing key unavailable' }

[IO.File]::WriteAllText("$root\client\public\build-info.json", ($info | ConvertTo-Json), $utf8)
Push-Location "$root\client"
try {
  & $npm run typecheck
  if ($LASTEXITCODE -ne 0) { throw 'Client typecheck failed' }
  & $npm run build
  if ($LASTEXITCODE -ne 0) { throw 'Client build failed' }
} finally { Pop-Location }

$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$stage = Join-Path $tempRoot ("vc-patch-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage, $UpdatesDir | Out-Null
try {
  Copy-Item -LiteralPath "$root\client\dist", "$root\client\dist-electron", "$root\client\package.json" -Destination $stage -Recurse
  # The updater recreates resources/app and only carries over node_modules.
  New-Item -ItemType Directory -Path "$stage\assets" | Out-Null
  Copy-Item -LiteralPath "$root\client\assets\icons" -Destination "$stage\assets" -Recurse
  $modules = Join-Path $stage 'node_modules'
  New-Item -ItemType Directory -Path "$modules\loopback-capture\prebuilds" | Out-Null
  $capture = "$root\client\node_modules\loopback-capture"
  Copy-Item -LiteralPath "$capture\package.json","$capture\dist" -Destination "$modules\loopback-capture" -Recurse
  Copy-Item -LiteralPath "$capture\prebuilds\win32-x64" -Destination "$modules\loopback-capture\prebuilds" -Recurse
  Copy-Item -LiteralPath "$root\client\node_modules\bindings","$root\client\node_modules\file-uri-to-path" -Destination $modules -Recurse
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::CreateFromDirectory($stage, "$UpdatesDir\client-patch.zip")
  $info.notes = $Notes
  $manifest = Join-Path $UpdatesDir 'manifest.json'
  [IO.File]::WriteAllText($manifest, ($info | ConvertTo-Json), $utf8)
  & $node "$PSScriptRoot\sign-update.cjs" sign $manifest
  if ($LASTEXITCODE -ne 0) { throw 'Patch signing failed' }
  Write-Host "Signed update files: $UpdatesDir"
} finally {
  if (Test-Path -LiteralPath $stage) {
    $stagePath = (Resolve-Path -LiteralPath $stage).Path
    if ((Split-Path -Leaf $stagePath) -match '^vc-patch-[0-9a-f]{32}$') {
      Remove-Item -LiteralPath $stagePath -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}
