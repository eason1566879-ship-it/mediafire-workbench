@echo off
chcp 65001 >nul
cd /d "%~dp0"
node scripts\rd1-launch.cjs stop
node scripts\rd1-launch.cjs stop --preview
if errorlevel 1 pause
