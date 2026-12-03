@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js is required to start the Wi-Fi demo.
  pause
  exit /b 1
)
node server.mjs --lan --open
pause
