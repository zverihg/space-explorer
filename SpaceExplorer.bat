@echo off
setlocal
cd /d "%~dp0"

if exist "%~dp0dist\SpaceExplorer.exe" (
  start "" "%~dp0dist\SpaceExplorer.exe" %*
  exit /b 0
)

if exist "%~dp0.venv\Scripts\pythonw.exe" (
  start "" "%~dp0.venv\Scripts\pythonw.exe" "%~dp0app.py" %*
  exit /b 0
)

where pythonw >nul 2>nul
if %errorlevel%==0 (
  start "" pythonw "%~dp0app.py" %*
) else (
  start "" python "%~dp0app.py" %*
)
endlocal
