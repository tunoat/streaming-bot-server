@echo off
setlocal
cd /d "%~dp0"
title Streaming Bot Server
where node.exe >nul 2>&1 || goto node_missing
where npm.cmd >nul 2>&1 || goto node_missing
node.exe -e "process.exit(Number(process.versions.node.split('.')[0])>=26?0:1)" || goto node_missing
node.exe scripts\open-dashboard.mjs --probe
if not errorlevel 1 goto open_existing
if not exist node_modules\.bin\tsc.cmd goto install
call npm.cmd ls --depth=0 >nul 2>&1
if not errorlevel 1 goto build
:install
echo Installing dependencies from package-lock.json...
call npm.cmd ci --include=dev
if errorlevel 1 goto install_failed
:build
echo Building Streaming Bot Server...
call npm.cmd run build
if errorlevel 1 goto build_failed
echo Starting server. The dashboard will open when ready.
start "" /b node.exe scripts\open-dashboard.mjs
node.exe dist\server.js
if errorlevel 1 goto server_failed
echo Bot Server stopped.
goto done
:open_existing
echo Server is already running. Opening the dashboard.
node.exe scripts\open-dashboard.mjs
goto done
:node_missing
echo Install Node.js 26 or later with npm, then reopen this launcher.
goto done
:install_failed
echo Dependency installation failed. Check your network and npm.cmd settings.
goto done
:build_failed
echo Build failed. Review the TypeScript errors above.
goto done
:server_failed
echo Check the port, .env and writable project directories. See docs\TROUBLESHOOTING.md.
:done
pause
endlocal
