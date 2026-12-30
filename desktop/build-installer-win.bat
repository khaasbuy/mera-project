@echo off
title US PRINTINGS ERP - Build Windows Setup Installer EXE
echo ==========================================================
echo   US PRINTINGS ERP - Windows x64 Setup Installer Builder
echo ==========================================================
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-portable-win.ps1" -Target installer
if errorlevel 1 (
  echo.
  echo [ERROR] Installer build failed. Review the error above.
  pause
  exit /b 1
)
echo.
pause
