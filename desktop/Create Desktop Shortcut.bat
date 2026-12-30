@echo off
title Create US PRINTING PRESS ERP Desktop Shortcut
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0resources\scripts\create-desktop-shortcut.ps1"
if errorlevel 1 (
  echo.
  echo [ERROR] Could not create Desktop shortcut.
  pause
  exit /b 1
)
echo.
pause
