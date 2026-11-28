# E.C.H.O. 桌面版一键创建桌面快捷方式（双击仓库根目录 创建桌面快捷方式-桌面版.bat 运行）。
# 指向 D:\E.C.H.O 桌面版\E.C.H.O.（文件夹版）\E.C.H.O.exe——桌面版的双击入口在 D:\DSHf 之外
# （为什么必须在 D:\DSHf 之外，见 apk/README.md 桌面版章节：本机路径策略拦 D:\DSHf 内
# 的 Electron 浏览器模式与 NSIS 自解压）。
# 本文件必须保存为 UTF-8 带 BOM：Windows PowerShell 5.1 对无 BOM 文件按 ANSI 读取，
# 中文路径会变乱码，行内中文注释甚至会把换行吞掉、把下一行代码变成注释。
$ErrorActionPreference = 'Stop'
$desktop = [Environment]::GetFolderPath('Desktop')
if (-not $desktop) {
  $desktop = Join-Path $env:USERPROFILE 'Desktop'
}
if (-not (Test-Path -LiteralPath $desktop)) {
  throw "找不到桌面目录：$desktop"
}
$target = 'D:\E.C.H.O 桌面版\E.C.H.O.（文件夹版）\E.C.H.O.exe'
if (-not (Test-Path -LiteralPath $target)) {
  throw "找不到桌面版主程序：$target（先按 apk/README.md 桌面版章节部署 D:\E.C.H.O 桌面版\）"
}
$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut((Join-Path $desktop 'E.C.H.O. 桌面版.lnk'))
$lnk.TargetPath = $target
$lnk.WorkingDirectory = Split-Path -Parent $target
$lnk.IconLocation = "$target,0"
$lnk.Description = 'E.C.H.O. 桌面版（Galgame 风格本地聊天客户端，数据存本机 IndexedDB）'
$lnk.Save()
Write-Host "已创建桌面快捷方式: E.C.H.O. 桌面版.lnk -> $target"
Write-Host '完成。双击桌面图标即可打开。'
