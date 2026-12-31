@echo off
title US PRINTINGS ERP - Build Windows Setup Installer EXE
echo ==========================================================
echo   US PRINTINGS ERP - Windows x64 Setup Installer Builder
echo ==========================================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 22+ is not installed or not in PATH.
  echo Please install Node.js 22 LTS from https://nodejs.org/ and try again.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-portable-win.ps1" -Target installer
if errorlevel 1 (
  echo.
  echo [ERROR] Installer build failed. Review the error above.
  pause
  exit /b 1
)
echo.
pause
