@echo off
rem E.C.H.O. dev launcher (ASCII before chcp; body is GBK-encoded)
chcp 936 >nul
rem E.C.H.O. 开发版启动器：起 dev server (:8090)，关掉窗口即停。
rem 已在跑则只打开浏览器；端口检测用两次 findstr，避免 /r 把空格当成“或”。
cd /d %~dp0..
netstat -ano | findstr ":8090" | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 (
  echo E.C.H.O. dev server 已在运行，直接打开浏览器...
  start "" http://localhost:8090
  ping -n 3 127.0.0.1 >nul
  exit /b 0
)
where pnpm >nul 2>&1
if errorlevel 1 (
  echo 找不到 pnpm。请先安装 Node.js 与 pnpm，并在项目目录执行一次 pnpm install。
  pause >nul
  exit /b 1
)
echo Starting E.C.H.O. ... (first compile takes a few seconds)
echo 首次启动较慢，请稍候；若报错，多半是依赖没装：先在项目根跑一次 pnpm install
start "" cmd /c "ping -n 5 127.0.0.1 >nul && start http://localhost:8090"
call pnpm dev
if errorlevel 1 (
  echo.
  echo 启动失败（依赖未安装或端口被占用）。按任意键关闭。
  pause >nul
)
