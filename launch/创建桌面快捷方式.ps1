# E.C.H.O. 一键创建桌面快捷方式（双击 launch\创建桌面快捷方式.bat 运行）。
# 生成两个桌面快捷方式：开发版（:8090）与本地构建版（:8091）。
# 本文件必须保存为 UTF-8 带 BOM：Windows PowerShell 5.1 对无 BOM 文件按 ANSI 读取，
# 中文路径会变乱码，行内中文注释甚至会把换行吞掉、把下一行代码变成注释。
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$desktop = [Environment]::GetFolderPath('Desktop')
if (-not $desktop) {
  $desktop = Join-Path $env:USERPROFILE 'Desktop'
}
if (-not (Test-Path -LiteralPath $desktop)) {
  throw "找不到桌面目录：$desktop"
}
$shell = New-Object -ComObject WScript.Shell

function New-Shortcut([string]$name, [string]$target, [string]$workdir, [string]$desc) {
  if (-not (Test-Path -LiteralPath $target)) {
    throw "找不到启动脚本：$target"
  }
  $lnk = $shell.CreateShortcut((Join-Path $desktop "$name.lnk"))
  $lnk.TargetPath = $target
  $lnk.WorkingDirectory = $workdir
  $lnk.Description = $desc
  $lnk.Save()
  Write-Host "已创建桌面快捷方式: $name.lnk -> $target"
}

New-Shortcut 'E.C.H.O.' `
  (Join-Path $repo 'launch\启动ECHO.bat') `
  (Join-Path $repo 'launch') `
  'E.C.H.O. 开发版（dev server :8090）'

New-Shortcut 'E.C.H.O. 本地构建版' `
  (Join-Path $repo 'launch\启动ECHO-本地构建.bat') `
  (Join-Path $repo 'launch') `
  'E.C.H.O. 本地构建版（build+静态服务 :8091）'

Write-Host '完成。双击桌面图标即可打开。'
