@echo off
cd /d "%~dp0"
node src/start-mobile.mjs
if errorlevel 1 pause
