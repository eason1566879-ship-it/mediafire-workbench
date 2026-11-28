@echo off
chcp 65001 >nul
cd /d "%~dp0"
node scripts\rd1-launch.cjs start --preview
if errorlevel 1 pause
