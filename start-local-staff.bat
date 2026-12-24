@echo off
setlocal
cd /d "%~dp0"
title Local Staff - Streaming Bot
node.exe scripts\start-local-staff.mjs
if errorlevel 1 pause
endlocal
