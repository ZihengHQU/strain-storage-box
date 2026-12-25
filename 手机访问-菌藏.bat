@echo off
setlocal
cd /d "%~dp0"

if exist "%~dp0菌藏.exe" (
  echo 正在以手机访问模式启动 菌藏.exe ...
  start "" "%~dp0菌藏.exe" --lan
  exit /b 0
)
if exist "%~dp0dist\菌藏.exe" (
  echo 正在以手机访问模式启动 dist\菌藏.exe ...
  start "" "%~dp0dist\菌藏.exe" --lan
  exit /b 0
)
if exist "%~dp0strainbox-1.1.0-windows-x64.exe" (
  echo 正在以手机访问模式启动 strainbox-1.1.0-windows-x64.exe ...
  start "" "%~dp0strainbox-1.1.0-windows-x64.exe" --lan
  exit /b 0
)

where python >nul 2>nul
if errorlevel 1 (
  echo [错误] 没有找到 菌藏.exe，也没有检测到 Python 3。
  echo 请把本文件和 菌藏.exe 放在同一个文件夹后再双击。
  pause
  exit /b 1
)

echo 正在以手机访问模式启动 (Python) ...
echo 请保持本窗口开启；窗口里会显示手机访问地址。
python app.py --lan
echo.
pause