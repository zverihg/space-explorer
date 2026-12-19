@echo off
setlocal
cd /d "%~dp0"
echo Building dist\SpaceExplorer.exe ...
python -m PyInstaller --noconfirm --clean SpaceExplorer.spec
if errorlevel 1 (
  echo Build failed.
  exit /b 1
)
if exist "%~dp0build" rmdir /s /q "%~dp0build"
echo Done: dist\SpaceExplorer.exe
endlocal
