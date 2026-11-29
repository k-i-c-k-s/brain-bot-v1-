@echo off
setlocal DisableDelayedExpansion
title Brain Bot - Google sign-in
if defined BB_SIGNIN_MARKER echo started>"%BB_SIGNIN_MARKER%"
set "PATH=%LOCALAPPDATA%\agy\bin;%USERPROFILE%\.local\bin;%LOCALAPPDATA%\Microsoft\WinGet\Links;%PATH%"
if not exist "%LOCALAPPDATA%\Brain Bot\SignIn" mkdir "%LOCALAPPDATA%\Brain Bot\SignIn"
cd /d "%LOCALAPPDATA%\Brain Bot\SignIn" || goto done
if not defined BB_SIGNIN_EXE for /f "delims=" %%F in ('where agy.exe 2^>nul') do if not defined BB_SIGNIN_EXE set "BB_SIGNIN_EXE=%%F"
if not defined BB_SIGNIN_EXE goto missing
if not exist "%BB_SIGNIN_EXE%" goto missing
echo Complete the terminal setup and choose Google OAuth for your personal account.
echo If Antigravity opens straight to its prompt, you may already be signed in.
echo Return to Brain Bot and click Use signed-in account.
"%BB_SIGNIN_EXE%"
if errorlevel 1 echo Antigravity exited with an error. See its message above.
goto done
:missing
echo Antigravity CLI was not found. Follow Google's Windows CLI installation guide:
echo https://antigravity.google/docs/getting-started?tab=cli
echo After installing, double-click this file again.
:done
pause
