#Requires -RunAsAdministrator
$ErrorActionPreference = 'Stop'
$configPath = Join-Path $PSScriptRoot 'server-config.json'
$config = if (Test-Path -LiteralPath $configPath) { Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json }
$api = if ($config.apiPort) { [int]$config.apiPort } else { 7890 }
$tcp = if ($config.tcpPort) { [int]$config.tcpPort } else { 7881 }
$udp = if ($config.udpPort) { [int]$config.udpPort } else { 7882 }
$turn = if ($config.turn.port) { [int]$config.turn.port } else { 443 }
$embedded = Test-Path -LiteralPath (Join-Path $PSScriptRoot 'livekit-server.exe')
$nodePath = if ($embedded) { '..\..\Spoke.exe' } else { 'runtime\node.exe' }
$mediaPath = if ($embedded) { 'livekit-server.exe' } else { 'bin\livekit-server.exe' }
$group = if ($embedded) { 'Spoke-Host' } else { 'Spoke-Server' }
$node = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot $nodePath)).Path
$livekit = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot $mediaPath)).Path
function Add-SpokeInboundRule([string]$ServiceName, [string]$ProgramPath, [string]$Transport, [int]$Port) {
  if ($Port -lt 1 -or $Port -gt 65535) { throw 'Invalid port in server-config.json' }
  $name = "$group-$ServiceName"
  Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -Name $name -DisplayName "$group $ServiceName $Port/$Transport" -Group $group -Direction Inbound -Action Allow -Profile Any -Program $ProgramPath -Protocol $Transport -LocalPort $Port | Out-Null
  Write-Host "Allowed $ServiceName $Port/$Transport for $ProgramPath"
}
Add-SpokeInboundRule 'HTTPS' $node 'TCP' $api
Add-SpokeInboundRule 'ICE-TCP' $livekit 'TCP' $tcp
Add-SpokeInboundRule 'ICE-UDP' $livekit 'UDP' $udp
if ($config.turn -and $turn -ne $api) { Add-SpokeInboundRule 'TURN-TLS' $livekit 'TCP' $turn }
else { Get-NetFirewallRule -Name "$group-TURN-TLS" -ErrorAction SilentlyContinue | Remove-NetFirewallRule }
Write-Host 'Done. The LiveKit control port is local only.'
