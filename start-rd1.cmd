@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "CREATORDESK_DATA_DIR=%~dp0data"
set "CREATORDESK_LAUNCH_PORT=4310"
node scripts\rd1-launch.cjs start
if errorlevel 1 pause
