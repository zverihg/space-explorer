@echo off
cd /d "%~dp0"
python app.py %*
echo.
echo Space Explorer stopped.
pause
