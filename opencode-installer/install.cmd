@echo off
setlocal
where.exe node.exe >nul 2>nul
if errorlevel 1 (
  echo Please install Node.js 18 or newer from https://nodejs.org/ and restart this installer.
  pause
  exit /b 1
)
node.exe "%~dp0relay-setup.cjs" %*
set "rc=%errorlevel%"
if "%~1"=="" pause
exit /b %rc%
