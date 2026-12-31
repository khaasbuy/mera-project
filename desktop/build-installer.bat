@echo off
call "%~dp0build-installer-win.bat" %*
exit /b %ERRORLEVEL%
