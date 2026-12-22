@echo off
chcp 65001 >nul
title Spoke Server (Voice & Screen Share)
cd /d "%~dp0"

if not exist "runtime\node.exe" (
  echo [ERROR] runtime\node.exe not found!
  pause
  exit /b 1
)

if not exist "bin\livekit-server.exe" (
  echo [ERROR] bin\livekit-server.exe not found!
  pause
  exit /b 1
)

"runtime\node.exe" "server.cjs" %*
echo.
echo Server stopped.
pause
