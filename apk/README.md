# APK 发布文件夹

**当前版本放顶层，历史版本进 `历史版本/`，源码备份进 `备份/`**。`*.apk` 不进 git（体积原因），构建方法见 `docs/真机测试指南.md` 第 6 节。

## 当前版本（顶层，装这两个）

| 文件 | 说明 |
| --- | --- |
| `E.C.H.O._v1.2.3_debug.apk` | 调试签名，开发自测用（versionCode 13，9,914,938 字节，SHA256 `05B3340869D1D20B39C63F4B74700E4D402DDE7CF5C83497B7E15D16546AC2F3`） |
| `E.C.H.O._v1.2.3_release.apk` | **正式版，日常用这个**：正式签名（`android/signing/chatbox-release.keystore`，凭据在 `android/keystore.properties`），apksigner 验过 CN=ChatBox，与前版同证书可覆盖升级；8,386,169 字节，SHA256 `D721E6725DE002C74BD0C6F3CC07FA99647A3AFD927D10546D4FEB62B1624CDA` |

v1.2.3（versionCode 13）内容：**修复真实 Mosi/MOSS 渠道的生图链路**——`moss-image-sft-1.0` 只接受 `response_format:'url'`，客户端直接发 url 并用 `no-referrer` 拉图（绕开 OSS Referer ACL 403），不再回退不存在的 responses；Mosi 不支持参考图，客户端直接丢弃并标注「参考图未生效」。**参考图改为输入区/舞台 PIC 模式的每轮开关（默认关）**，打开后标记变 `[draw_pic_ref]`，才把本条附件/persona 差分送给生图模型。**工具模式 system prompt 重写**：明确教模型何时调用 `generate_image`、prompt 由模型自己写，工具模式不再混入标签教学/固定 appearance 后缀；监控台新增可编辑的 `galImageToolPrompt`。详见 `docs/release-v1.2.3.md`。v1.2.2 累计内容：生图工具调用三方言、APK 原生生图、好感度分支结算与长期记忆持久化；v1.2.0：通知 2.0；v1.1.3：键盘解耦/侧滑/附件原生通道。

## 桌面版（Electron）

**本机双击入口在 `D:\E.C.H.O 桌面版\`（不在本文件夹！）**。本文件夹里的两件只是归档/分发，**别在 D:\DSHf 下直接双击**（见下）。

`D:\E.C.H.O 桌面版\` 内容：

| 文件 | 说明 |
| --- | --- |
| `E.C.H.O.（文件夹版）/E.C.H.O.exe` | **本机推荐**：全部文件平铺、无自解压，双击 `E.C.H.O.exe` 即用（数据存本机 IndexedDB） |
| `E.C.H.O.-Portable-1.1.3.exe` | 便携单文件（115MB），换机器用；本机实测也能跑（自解压到 %TEMP% 后启动） |

- **2026-11-22 排障结论（根因）**：本机有策略拦「**从 D:\DSHf 目录里运行、且会拉起子进程/自解压**」的程序——Electron 浏览器模式启动即退（exit 3，连 main.cjs 首行探针都没跑）、NSIS 自解压报「Error writing temporary file」；**同一 exe 挪到 D:\DSHf 之外一切正常，连杀软信任区都不用配**。与 360 信任区/Defender 排除项均无关（Defender 已被 360 接管、服务未运行；360 可读日志无拦截痕迹；未签名 elevate.exe 在 D:\DSHf 下照跑不误；cwd 无关、路径里的全角字符无关）。执行体在 D:\DSHf 内 node/crashpad-handler 等单进程模式也正常——只拦浏览器模式这种会拉子进程的。谁在拦未能最终定位（360 某项目录防护/沙箱配置或 DSH 平台自身的防护层均可疑）。
- 桌面快捷方式：双击仓库根目录 `创建桌面快捷方式-桌面版.bat` 生成「E.C.H.O. 桌面版」快捷方式（指向文件夹版主程序；本机桌面被 360 重定向到 `D:\360MoveData\...`，脚本用 `GetFolderPath('Desktop')` 自动适配，换机重跑即可）。
- v1.1.3 桌面版加固：`electron/main.cjs` 对 win32 一律 `app.disableHardwareAcceleration()`——本机 GPU 进程反复 "GPU state invalid"（成功启动也报），软渲染保稳定，聊天 UI 性能足够。
- 出包方法（在 ChatBox-apk 树）：`pnpm run build` → `TMP='C:\Users\coshi\AppData\Local\Temp' TEMP='C:\Users\coshi\AppData\Local\Temp' npx electron-builder --win --dir`（产物 `release/win-unpacked`，整文件夹拷去 `D:\E.C.H.O 桌面版\` 即文件夹版）；要单文件再 `npx electron-builder --win portable --prepackaged release/win-unpacked`。**坑**：Git Bash 的 TEMP=/tmp 会原样传给 Windows 子进程（NSIS 临时文件报错假根因），跑 builder 必须显式 TMP/TEMP；EPERM 锁 dll=杀软拷贝锁，清 `release/win-unpacked*` 重跑；构建网络抖（GitHub 拉包超时）重跑即可。**注意：`release/` 在 D:\DSHf 内，打包产物本机跑不起来，必须拷出去再测。**
- 诊断探针：`E.C.H.O.exe --echo-smoke` 在 cwd 写 `echo-boot-trace.log`（main.cjs 首行即写，不出现=进程没活到加载应用代码）+ `echo-smoke.ok`（启动链路全通）。

## 目录结构

```
apk/
├── README.md            ← 本文件
├── E.C.H.O._v1.2.3_*    ← 当前版本双包（debug 自测 / release 正式）
├── 历史版本/E.C.H.O._v1.2.2_* ← 上一版（可回滚）
├── 桌面版/               ← Electron 桌面版归档（本机实际入口在 D:\E.C.H.O 桌面版\）
├── 历史版本/             ← 旧版 APK 存档（v1.1.3 / v1.1.2 / v1.1.0 / v1.0.0.Prev / v0.1.5）
└── 备份/                 ← 源码/工作区备份（20261119 整体、20261122 v1.1.0 源码与工作区快照）
```

## 重新出包（在仓库根目录）

```
pnpm run build         # 1. 构建网页产物 dist/（本仓库用 pnpm，npm 会崩 Arborist）
npx cap sync android   # 2. 同步进原生工程
JAVA_HOME="D:/code/Zai/proj-neko/apk-assets/tools/jdk-17.0.20.1+1" \
  ANDROID_HOME="D:/code/Zai/proj-neko/apk-assets/tools/android-sdk" \
  ./gradlew assembleDebug assembleRelease   # 3. 打包（系统 JAVA_HOME/ANDROID_HOME 是坏路径，必须内联覆盖）
# 注意：v1.2.0 起 Android 侧新增 EchoNotify 原生插件（闹钟/守护/接收器），
# 只改 web 资源也必须重新 gradle 打包，不能只替换 assets。
cp app/build/outputs/apk/*/app-*.apk ../apk/            # 4. 拷回本文件夹并按版本重命名（E.C.H.O._v*）
```
