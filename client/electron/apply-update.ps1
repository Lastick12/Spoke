param(
  [string]$ConfigPath,
  [int]$ParentPid = 0,
  [string]$ZipPath = '',
  [string]$AppDir = '',
  [string]$ExePath = '',
  [string]$ExpectedSha = ''
)
$ErrorActionPreference = 'Stop'
$log = Join-Path $env:TEMP 'vc-update.log'

function Write-VCUpdateLog([string]$Message) {
  Add-Content -LiteralPath $log -Value ("{0:u} {1}" -f (Get-Date), $Message) -ErrorAction SilentlyContinue
}

function Get-RunningClientPids([string]$TargetExe, [string]$ProcName) {
  $pids = @()
  try {
    $escaped = $ProcName.Replace("'", "''")
    $procs = Get-CimInstance -ClassName Win32_Process -Filter "Name='$escaped'" -ErrorAction SilentlyContinue
    foreach ($p in $procs) {
      if ($p.ExecutablePath) {
        try {
          if ([IO.Path]::GetFullPath($p.ExecutablePath) -ieq $TargetExe) {
            $pids += [int]$p.ProcessId
          }
        } catch {}
      }
    }
  } catch {}
  return $pids
}

function Stop-RemainingClientProcesses([string]$TargetExe, [string]$ProcName) {
  for ($i = 0; $i -lt 5; $i++) {
    $alive = Get-RunningClientPids $TargetExe $ProcName
    if ($alive.Count -eq 0) { return }
    Start-Sleep -Milliseconds 400
  }
  $alive = Get-RunningClientPids $TargetExe $ProcName
  foreach ($procId in $alive) {
    Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
  }
  for ($i = 0; $i -lt 8; $i++) {
    $still = Get-RunningClientPids $TargetExe $ProcName
    if ($still.Count -eq 0) { return }
    Start-Sleep -Milliseconds 400
  }
  $left = Get-RunningClientPids $TargetExe $ProcName
  if ($left.Count -gt 0) { throw "VC processes still running: $($left -join ', ')" }
}

function Move-DirectoryWithRetry([string]$Source, [string]$Dest) {
  for ($attempt = 1; $attempt -le 8; $attempt++) {
    try {
      [IO.Directory]::Move($Source, $Dest)
      return
    } catch {
      if ($attempt -eq 8) { throw }
      Start-Sleep -Milliseconds 400
    }
  }
}

function Remove-OldUpdateDirs([string]$ResourcesDir, [string]$KeepPrevious) {
  Get-ChildItem -LiteralPath $ResourcesDir -Directory -ErrorAction SilentlyContinue |
    Where-Object {
      ($_.Name -like 'vc-previous-*' -and $_.FullName -ine $KeepPrevious) -or
      ($_.Name -like 'vc-next-*')
    } |
    ForEach-Object {
      Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
    }
}

$exeFull = ''
$root = ''
$next = ''
$previous = ''
$oldMoved = $false
$installed = $false

try {
  if ($ConfigPath) {
    $cfg = [IO.File]::ReadAllText($ConfigPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $ParentPid = [int]$cfg.ParentPid
    $ZipPath = [string]$cfg.ZipPath
    $AppDir = [string]$cfg.AppDir
    $ExePath = [string]$cfg.ExePath
    $ExpectedSha = [string]$cfg.ExpectedSha
  }

  $exeFull = [IO.Path]::GetFullPath($ExePath)
  $exeName = [IO.Path]::GetFileName($exeFull)
  $root = [IO.Path]::GetFullPath((Split-Path -Parent $exeFull))
  $resources = [IO.Path]::Combine($root, 'resources')
  $operation = [guid]::NewGuid().ToString('N')
  $next = Join-Path $resources "vc-next-$operation"
  $previous = Join-Path $resources "vc-previous-$operation"

  if ([IO.Path]::GetFullPath($AppDir) -ine [IO.Path]::Combine($resources, 'app')) { throw 'Unexpected app path' }

  if ($ParentPid -gt 0) {
    Wait-Process -Id $ParentPid -Timeout 15 -ErrorAction SilentlyContinue
    if (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue) {
      Stop-Process -Id $ParentPid -Force -ErrorAction SilentlyContinue
      Wait-Process -Id $ParentPid -Timeout 5 -ErrorAction SilentlyContinue
    }
  }
  Stop-RemainingClientProcesses $exeFull $exeName
  # PowerShell may inherit a module path without Microsoft.PowerShell.Utility or Archive.
  $sha = [Security.Cryptography.SHA256]::Create()
  $zipStream = [IO.File]::OpenRead($ZipPath)
  try {
    $actualSha = [BitConverter]::ToString($sha.ComputeHash($zipStream)).Replace('-', '')
    if ($actualSha -ine $ExpectedSha) { throw 'Invalid patch hash' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Directory]::CreateDirectory($next) | Out-Null
    Copy-Item -LiteralPath (Join-Path $AppDir 'node_modules') -Destination $next -Recurse
    $archive = [IO.Compression.ZipFile]::OpenRead($ZipPath)
    try {
      foreach ($entry in $archive.Entries) {
        $dest = [IO.Path]::GetFullPath([IO.Path]::Combine($next, $entry.FullName))
        if (!$dest.StartsWith($next + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected patch entry' }
        if (!$entry.Name) { continue }
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest)) | Out-Null
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $true)
      }
    } finally { $archive.Dispose() }
  } finally {
    $zipStream.Dispose()
    $sha.Dispose()
  }
  foreach ($relative in 'dist\index.html','dist\build-info.json','dist-electron\main.cjs','dist-electron\preload.cjs','package.json') {
    if (!(Test-Path -LiteralPath (Join-Path $next $relative) -PathType Leaf)) { throw "Missing $relative" }
  }
  Move-DirectoryWithRetry $AppDir $previous
  $oldMoved = $true
  Move-DirectoryWithRetry $next $AppDir
  $installed = $true
  Remove-OldUpdateDirs $resources $previous
  Write-VCUpdateLog "Installed. Previous files kept in $previous"
} catch {
  Write-VCUpdateLog ('Update failed. ' + $_.Exception.Message)
  if ($oldMoved -and !$installed -and $AppDir -and !(Test-Path -LiteralPath $AppDir) -and $previous -and (Test-Path -LiteralPath $previous)) {
    Move-DirectoryWithRetry $previous $AppDir
  }
  if (!$installed -and $next -and (Test-Path -LiteralPath $next)) {
    Remove-Item -LiteralPath $next -Recurse -Force -ErrorAction SilentlyContinue
  }
} finally {
  if ($exeFull -and $AppDir -and (Test-Path -LiteralPath $AppDir) -and (Test-Path -LiteralPath $exeFull) -and ($ParentPid -le 0 -or !(Get-Process -Id $ParentPid -ErrorAction SilentlyContinue))) {
    Start-Process -FilePath $exeFull -WorkingDirectory $root -ErrorAction SilentlyContinue
  }
  if ($ZipPath) { Remove-Item -LiteralPath $ZipPath -Force -ErrorAction SilentlyContinue }
  if ($ConfigPath) { Remove-Item -LiteralPath $ConfigPath -Force -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
}
