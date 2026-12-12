@echo off
chcp 65001 >nul
setlocal
rem 把 B 站音轨修成播放器/音箱认得的格式（默认不重编码，秒转）
rem 用法：双击运行 = 处理当前文件夹；把文件夹或文件拖到本 bat 上 = 处理拖进来的
rem 想统一转 MP3：powershell -ExecutionPolicy Bypass -File tools\fix-for-device.ps1 -Path "D:\音频" -Mp3

set "PS1=%~dp0fix-for-device.ps1"
where powershell >nul 2>nul
if errorlevel 1 (
  echo 找不到 powershell，无法运行。
  pause
  exit /b 1
)

if "%~1"=="" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%PS1%"
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%PS1%" %*
)

echo.
pause
