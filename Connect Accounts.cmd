@echo off
setlocal
title Brain Bot - Connect accounts
cd /d "%TEMP%"
set "PATH=%APPDATA%\npm;%USERPROFILE%\.local\bin;%USERPROFILE%\.codex\bin;%LOCALAPPDATA%\Microsoft\WinGet\Links;%LOCALAPPDATA%\agy\bin;%PATH%"
echo 1. Sign in with ChatGPT
echo 2. Sign in with Google
echo 3. Exit
choice /c 123 /n /m "Choose 1, 2 or 3: "
if errorlevel 3 exit /b
if errorlevel 2 goto google
where codex.exe >nul 2>nul && goto nativecodex
where codex.cmd >nul 2>nul && goto npmcodex
echo OpenAI Codex is required for ChatGPT account sign-in.
choice /m "Install the official OpenAI Codex package using npm"
if errorlevel 2 goto done
where npm.cmd >nul 2>nul || goto nonpm
call npm.cmd install -g @openai/codex
if errorlevel 1 goto failed
where codex.exe >nul 2>nul && goto nativecodex
:npmcodex
call codex.cmd login
goto checked
:nativecodex
codex.exe login
goto checked
:google
call "%~dp0GoogleSignIn.cmd"
exit /b
:checked
if errorlevel 1 goto failed
echo In Brain Bot Settings, click Use signed-in account for this provider.
goto done
:nonpm
echo Install Node.js LTS with npm, then reopen this file.
goto done
:nogoogle
echo Install Antigravity CLI from https://antigravity.google/docs/getting-started?tab=cli
echo Then open this file again and choose 2.
goto done
:failed
echo The command did not finish successfully. See the provider message above.
:done
pause
