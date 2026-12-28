param(
  [string]$Notes = "",
  [string]$Destination
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$bundledNodeDir = Join-Path $root '.tools\node'
if (Test-Path -LiteralPath (Join-Path $bundledNodeDir 'node.exe') -PathType Leaf) {
  $env:PATH = "$bundledNodeDir;$env:PATH"
  $nodeExe = Join-Path $bundledNodeDir 'node.exe'
  $npmCmd = Join-Path $bundledNodeDir 'npm.cmd'
} else {
  $nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
  $npmCmd = (Get-Command npm.cmd -ErrorAction Stop).Source
}

$version = (Get-Content -Raw -Encoding UTF8 "$root\client\package.json" | ConvertFrom-Json).version
$serverVersion = (Get-Content -Raw -Encoding UTF8 "$root\server\package.json" | ConvertFrom-Json).version
if ($serverVersion -ne $version) { throw 'Server and client versions differ' }
if (!$Notes) { $Notes = "Spoke $version" }
if (!$Destination) {
  $releasesRoot = if ($env:VC_RELEASES_DIR) { $env:VC_RELEASES_DIR } else { Join-Path $root 'dist-release' }
  $Destination = Join-Path $releasesRoot $version
}
$Destination = [IO.Path]::GetFullPath($Destination)
if (Test-Path -LiteralPath $Destination) { throw "Release directory already exists. Choose a new -Destination: $Destination" }
$destParent = Split-Path -Parent $Destination
[IO.Directory]::CreateDirectory($destParent) | Out-Null

$stage = Join-Path $destParent (".vc-stage-" + [guid]::NewGuid().ToString('N'))
$deliver = Join-Path $stage 'out'
$serverOut = Join-Path $deliver 'Spoke-Server'
$clientOut = Join-Path $deliver 'Spoke-Client'
try {
  New-Item -ItemType Directory -Path "$serverOut\runtime", "$serverOut\bin" | Out-Null
  Push-Location "$root\server"
  try {
    & $npmCmd run typecheck
    if ($LASTEXITCODE -ne 0) { throw 'Server typecheck failed' }
    & $npmCmd run build
    if ($LASTEXITCODE -ne 0) { throw 'Server build failed' }
  } finally { Pop-Location }

  Copy-Item -LiteralPath $nodeExe -Destination "$serverOut\runtime\node.exe"
  Copy-Item -LiteralPath "$root\server\bin\livekit-server.exe" -Destination "$serverOut\bin"
  Copy-Item -LiteralPath "$root\server\dist\server.cjs" -Destination $serverOut
  foreach ($file in 'Open-Firewall.bat','Open-Firewall.ps1','Start-Spoke-Server.bat','Start-Spoke-Server-Direct.bat','Start-Spoke-Server-Tailscale.bat','Start-Spoke-Server-LAN.bat') {
    Copy-Item -LiteralPath "$root\server\scripts\$file" -Destination $serverOut
  }
  Copy-Item -LiteralPath "$root\README.md" -Destination "$serverOut\README.txt"
  Copy-Item -LiteralPath "$root\LICENSE" -Destination "$serverOut\LICENSE.txt"
  Copy-Item -LiteralPath "$root\docs" -Destination "$serverOut\docs" -Recurse
  & "$PSScriptRoot\build-patch-only.ps1" -Notes $Notes -UpdatesDir "$serverOut\updates"

  Push-Location "$root\client"
  try {
    & ".\node_modules\.bin\electron-builder.cmd" --win dir --x64 "--config.electronDist=$root\client\node_modules\electron\dist" "--config.directories.output=$stage\pack"
    if ($LASTEXITCODE -ne 0) { throw 'Electron packaging failed' }
  } finally { Pop-Location }
  $packed = (Resolve-Path -LiteralPath "$stage\pack\win-unpacked").Path
  if ($packed -ne "$stage\pack\win-unpacked" -or $clientOut -ne "$stage\out\Spoke-Client") { throw 'Invalid package path' }
  [IO.Directory]::Move($packed, $clientOut)
  foreach ($file in 'Spoke.exe','resources\app\dist\index.html','resources\app\dist-electron\main.cjs','resources\app\dist-electron\preload.cjs','resources\app\dist-electron\server.cjs','resources\host\livekit-server.exe','resources\host\Open-Firewall.bat','resources\host\Open-Firewall.ps1') {
    if (!(Test-Path -LiteralPath "$clientOut\$file" -PathType Leaf)) { throw "Missing $file" }
  }
  $check = Get-ChildItem -LiteralPath $deliver -Recurse -File -Force |
    Where-Object { $_.Name -in 'vc-settings.json','server-config.json','livekit.runtime.yaml' -or
      $_.Name -match '\.(spoke|dpapi|pfx|key|pem|log|private\.json)$' }
  if ($check) { throw 'Unexpected local data in release' }
  Copy-Item -LiteralPath "$root\README.md" -Destination "$deliver\README.txt"
  Copy-Item -LiteralPath "$root\LICENSE" -Destination "$deliver\LICENSE.txt"
  Copy-Item -LiteralPath "$root\docs" -Destination "$deliver\docs" -Recurse
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $hashList = foreach ($part in 'Spoke-Client','Spoke-Server') {
    $archive = Join-Path $deliver "$part-$version-win-x64.zip"
    [IO.Compression.ZipFile]::CreateFromDirectory("$deliver\$part", $archive, [IO.Compression.CompressionLevel]::Optimal, $true)
    $digest = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
    "$digest  $([IO.Path]::GetFileName($archive))"
  }
  [IO.File]::WriteAllLines("$deliver\SHA256SUMS.txt", [string[]]$hashList, [Text.Encoding]::ASCII)
  if ((Resolve-Path -LiteralPath $deliver).Path -ne "$stage\out" -or (Test-Path -LiteralPath $Destination)) { throw 'Invalid release target' }
  [IO.Directory]::Move($deliver, $Destination)
  Write-Host "Release prepared at $Destination"
} finally {
  if (Test-Path -LiteralPath $stage) {
    $stagePath = (Resolve-Path -LiteralPath $stage).Path
    if ((Split-Path -Leaf $stagePath) -match '^\.vc-stage-[0-9a-f]{32}$') {
      Remove-Item -LiteralPath $stagePath -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}
