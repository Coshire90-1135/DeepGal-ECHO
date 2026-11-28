@echo off
chcp 936 >nul
rem One-click: create E.C.H.O. desktop shortcuts.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0launch\创建桌面快捷方式.ps1"
if errorlevel 1 (
  echo.
  echo 创建失败，请查看上方错误信息。按任意键关闭。
)
echo.
pause
