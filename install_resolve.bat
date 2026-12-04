@echo off
rem Double-click to install (or update) FPV Sync for DaVinci Resolve.
rem For every Windows user (menu entry in ProgramData): run it as administrator with  install_resolve.bat -AllUsers
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_resolve.ps1" %*
echo.
pause
