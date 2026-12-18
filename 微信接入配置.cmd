@echo off
setlocal
chcp 65001 >nul
where node.exe >nul 2>&1
if errorlevel 1 (
  echo 请先安装 Node.js 22 再运行向导。
  pause
  exit /b 1
)
node.exe "%~dp0tools\cloud-setup.js"
set "result=%errorlevel%"
echo.
pause
exit /b %result%
