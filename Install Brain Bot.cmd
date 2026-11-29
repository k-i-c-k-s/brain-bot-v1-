@echo off
setlocal
cd /d "%~dp0"
title Install Brain Bot
set "NODE_EXE="
for %%N in (node.exe) do set "NODE_EXE=%%~$PATH:N"
if not defined NODE_EXE goto :node
set "NODE_MAJOR="
for /f "tokens=1 delims=v." %%V in ('"%NODE_EXE%" -v 2^>nul') do set "NODE_MAJOR=%%V"
if not defined NODE_MAJOR goto :node
if %NODE_MAJOR% LSS 22 goto :node
"%NODE_EXE%" install.mjs
set "brainBotSetupResult=%errorlevel%"
pause
exit /b %brainBotSetupResult%
:node
echo Install Node.js LTS, then reopen Install Brain Bot.
start "" "https://nodejs.org/en/download"
pause
exit /b 1
