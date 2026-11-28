@echo off
chcp 936 >nul
rem One-click: create the E.C.H.O. desktop-version shortcut (points outside D:\DSHf).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0launch\创建桌面快捷方式-桌面版.ps1"
if errorlevel 1 (
  echo.
  echo 创建失败，请查看上方错误信息。按任意键关闭。
)
echo.
pause
