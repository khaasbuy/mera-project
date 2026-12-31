@echo off
title US PRINTINGS ERP - Build Portable Windows EXE
echo ==========================================================
echo   US PRINTINGS ERP - Portable Windows x64 Builder
echo ==========================================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 22+ is not installed or not in PATH.
  echo Please install Node.js 22 LTS from https://nodejs.org/ and try again.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-portable-win.ps1" -Target portable
if errorlevel 1 (
  echo.
  echo [ERROR] Portable build failed. Review the error above.
  pause
  exit /b 1
)
echo.
pause
