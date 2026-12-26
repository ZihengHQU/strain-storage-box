@echo off
setlocal
cd /d "%~dp0"
set "PORT=8000"

set "PYTHON_CMD=py -3"
py -3 -c "import app" >nul 2>nul
if errorlevel 1 (
  set "PYTHON_CMD=python"
  python -c "import app" >nul 2>nul
  if errorlevel 1 (
    echo [ERROR] Could not load app.py with Python 3. You can also use the EXE in dist.
    pause
    exit /b 1
  )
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

%PYTHON_CMD% app.py
echo.
echo Server stopped.
pause
