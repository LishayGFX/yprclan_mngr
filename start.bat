@echo off
setlocal
cd /d "%~dp0" || exit /b 1
title YPRClan Manager - Watchdog
where node.exe >nul 2>&1
if errorlevel 1 goto runtime
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>24||a===24&&b>=14?0:1)"
if errorlevel 1 goto runtime
if not exist ".env" if exist ".env.example" copy /y ".env.example" ".env" >nul
if not exist "node_modules\discord.js\package.json" goto install
if not exist "node_modules\luxon\package.json" goto install
goto run
:install
echo [ YPRCLAN / SETUP ] Installing locked production packages...
call npm.cmd ci --omit=dev --no-audit --no-fund
if errorlevel 1 goto failed
:run
node.exe launcher.js
if errorlevel 1 goto failed
exit /b 0
:runtime
echo [ YPRCLAN / ERROR ] Install Node.js 24.14 or newer with npm.
:failed
echo [ YPRCLAN / STOP ] Check the message above and logs before retrying.
if /i not "%~1"=="--unattended" pause
exit /b 1
