@echo off
setlocal
cd /d "%~dp0"
title Brain Bot - local AI workspace
set "NODE_EXE="
for %%N in (node.exe) do set "NODE_EXE=%%~$PATH:N"
if not defined NODE_EXE goto :node
set "NODE_MAJOR="
for /f "tokens=1 delims=v." %%V in ('"%NODE_EXE%" -v 2^>nul') do set "NODE_MAJOR=%%V"
if not defined NODE_MAJOR goto :node
if %NODE_MAJOR% LSS 22 goto :node
start "" "%SystemRoot%\System32\conhost.exe" --headless "%NODE_EXE%" "%~dp0server.mjs" --browser-window
exit /b
:node
echo Brain Bot needs Node.js 22 or newer. Install the LTS version from nodejs.org.
echo After installation, close this window and reopen this launcher.
start "" "https://nodejs.org/en/download"
pause
