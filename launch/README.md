# E.C.H.O. 启动方式（三选一）

| 版本 | 入口 | 端口 | 说明 |
| --- | --- | --- | --- |
| **开发版** | `launch/启动ECHO.bat` | :8090 | dev server 热更新，改代码即时生效；日常开发用 |
| **本地构建版** | `launch/启动ECHO-本地构建.bat` | :8091 | `pnpm build` 后跑零依赖静态服务器（`scripts/serve-dist.mjs`）；日常游玩不想挂 dev 进程用这个，改代码后需重跑 |
| **APK** | `apk/` | — | 手机端打包产物与打包链说明见 `apk/README.md` |

## 桌面快捷方式（不用点开脚本）

**一键版**：双击仓库根目录的 `创建桌面快捷方式.bat`，或 `launch/创建桌面快捷方式.bat`——两者都会用 `-ExecutionPolicy Bypass` 调下面的 PS1，不用改系统执行策略。

也可以直接跑 `launch/创建桌面快捷方式.ps1`（`powershell -ExecutionPolicy Bypass -File ...`）；但右键「使用 PowerShell 运行」在默认执行策略为 Restricted 的机器上会被拦，所以推荐用 bat 入口。会在桌面生成：

- **E.C.H.O.** —— 开发版快捷方式（自动检测服务是否已在跑，跑着就直接开浏览器）
- **E.C.H.O. 本地构建版** —— 本地构建版快捷方式

快捷方式指向上表两个 bat，删掉快捷方式不影响本体。

## 注意

- bat 会在前台开一个服务窗口，**关掉窗口 = 停止服务**；浏览器页签本身不依赖窗口存活（已加载的页面会话数据都在本地 IndexedDB）。
- 端口冲突：开发版 8090、构建版 8091，被占用时 bat 直接复用已跑实例开浏览器（端口检测用两次 `findstr` 精确匹配，不能用 `findstr /r ":8090 .*LISTENING"`——空格会被当成“或”，任何 LISTENING 行都命中）。
- **改脚本时注意编码**：bat 必须存成 **GBK + CRLF**（`chcp 936` 之前只能有 ASCII 行）；PS1 必须存成 **UTF-8 带 BOM**。PS1 若是 UTF-8 无 BOM，Windows PowerShell 5.1 会按 ANSI 读，中文路径变乱码，行内中文注释还会吞掉换行、把下一行代码变成注释。
