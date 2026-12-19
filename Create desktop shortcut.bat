@echo off
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\create_shortcut.ps1" -Desktop
if errorlevel 1 (
  echo.
  echo Could not create the shortcut.
)
pause
