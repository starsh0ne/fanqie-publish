@echo off
REM Local fanqie publish panel launcher. ASCII only; Chinese text stays in panel.html / i18n.zh.json.
REM The server opens the default browser by itself (port auto-increments if 31415 is busy).
cd /d "%~dp0"
node server.mjs
pause
