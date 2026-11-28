@echo off
rem E.C.H.O. local-build launcher (ASCII before chcp; body is GBK-encoded)
chcp 936 >nul
rem E.C.H.O. 本地构建版启动器：pnpm build 后起零依赖静态服务 (:8091)。
rem 适合不想跑 dev 进程的场景；改代码后需要重新跑本脚本。
cd /d %~dp0..
netstat -ano | findstr ":8091" | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 (
  echo E.C.H.O. 本地构建版已在运行，直接打开浏览器...
  start "" http://127.0.0.1:8091
  ping -n 3 127.0.0.1 >nul
  exit /b 0
)
where pnpm >nul 2>&1
if errorlevel 1 (
  echo 找不到 pnpm。请先安装 Node.js 与 pnpm，并在项目目录执行一次 pnpm install。
  pause >nul
  exit /b 1
)
echo [1/2] pnpm build ...
call pnpm build
if errorlevel 1 (
  echo 构建失败，请检查上方错误信息；按任意键关闭。
  pause >nul
  exit /b 1
)
echo [2/2] 启动本地构建版 http://127.0.0.1:8091 ...
start "" cmd /c "ping -n 3 127.0.0.1 >nul && start http://127.0.0.1:8091"
node scripts\serve-dist.mjs
echo.
echo 本地构建版已停止。按任意键关闭。
pause >nul
