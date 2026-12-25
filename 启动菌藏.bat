@echo off
setlocal
cd /d "%~dp0"
set "PORT=8000"

where python >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Python was not found in PATH. Please install Python 3 first.
  pause
  exit /b 1
)

echo ============================================================
echo   Strain Bank is starting ...
echo   Local address : http://127.0.0.1:%PORT%/
echo   Data file     : %~dp0data\strainbox.db
echo.
echo   Keep this window open while using the tool.
echo   Close this window (or press Ctrl+C) to stop the server.
echo ============================================================
echo.

start "" /b powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Milliseconds 1500; Start-Process 'http://127.0.0.1:8000/'"

python app.py
echo.
echo Server stopped.
pause