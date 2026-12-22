@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Spoke - Windows Firewall
powershell -NoProfile -Command "if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 1 }"
if %errorlevel% neq 0 (
  set "VC_FIREWALL_SCRIPT=%~f0"
  powershell -NoProfile -Command "Start-Process -FilePath $env:VC_FIREWALL_SCRIPT -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Open-Firewall.ps1"
if errorlevel 1 echo Failed. Review the error above.
pause
