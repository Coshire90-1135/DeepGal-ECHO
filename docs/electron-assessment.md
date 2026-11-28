# Electron 版本评估（v1.1.1 · 2026-11-22）

> 结论先行：**Electron 版已经能跑、能打包，是"可用"而非半成品**；缺口集中在分发侧（签名/更新），不在功能侧。建议维持"跟随发布"策略：每次发版重跑 `pnpm dist:win`，P0 只补产物验证与信任区说明。
> v1.1.1 补充：手机端模拟浮层按 http(s) 判定显示，Electron 内嵌 localhost 属 http 线，因此 Electron 里同样能用（APK 原生入口按 `isNativePlatform()` 隐藏）。

## 1. 现状

### 1.1 怎么跑
| 方式 | 命令 | 说明 |
|---|---|---|
| 开发 | `pnpm electron`（= `electron .`） | 主进程直接伺服 **dist/**，需先 `pnpm build`（改 src 后要重建才能看到） |
| 打包 | `pnpm dist:win`（electron-builder 26.18.0） | 产出 `release/E.C.H.O.-Setup-*.exe`（NSIS 可选目录）+ `E.C.H.O.-Portable-*.exe`；release/win-unpacked/ 是解包目录 |
| 冒烟 | `npx electron . --echo-smoke` | `did-finish-load` 后写 `cwd/echo-smoke.ok` 并退出（GUI 子系统 stdout 不进管道，以文件为准，DEBUG_MEMO #25） |

### 1.2 加载方式（electron/main.cjs）
- **不用 file://**：主进程内嵌 http 服务器，监听 `127.0.0.1` 随机端口（`listen(0)`），BrowserWindow 加载 `http://127.0.0.1:<port>/`。理由：file:// 下 IndexedDB/CORS 语义不可靠（文件头注释）。
- `publicPath: 'auto'`（rspack.config.ts）让资源按当前 origin 相对推导，http 伺服下无路径问题；HTML 用 defer 脚本兼容。
- 防目录穿越 + SPA 回退 index.html；contextIsolation 开、nodeIntegration 关、backgroundThrottling 关。

### 1.3 本地 CORS 转发代理（electron/proxy.cjs，三线共用）
- 端点 `/__echo_proxy?url=<encoded>`，挂在内嵌服务器上；客户端 `networkProxy.ts` 启动时 `?ping=1` 惰性探测，可用才走。
- 用途：多数 Coding Plan 端点无 CORS 头（六家里只有商汤返回 ACAO），Electron 内同源转发让自定义 Anthropic 兼容供应商**开箱即用**——这是 Electron 相对纯 web 托管版的实质优势。
- 安全边界：Origin 限本机、目标限 http(s)、body ≤32MB、上游超时 10min、`x-echo-proxy` 闸门（跨站页面需过预检）、`ECHO_DISABLE_PROXY=1` 可关。

### 1.4 数据存储（与 web 同构）
- IndexedDB（idb）+ localStorage 双写，取 `updatedAt` 较新者。Electron 下落在 `%APPDATA%/E.C.H.O./`（Chromium userData 目录）。
- 配置备份 JSON **含明文 API Key**（README 已标注）——本机文件，风险同 web 线。

### 1.5 与 web/APK 的差异
| 维度 | Electron | Web (dev/preview) | APK (Capacitor 6) |
|---|---|---|---|
| 加载 | 内嵌 http 随机端口 | dev:8090 / preview:8091 | WebView https scheme assets |
| CORS 兜底 | `/__echo_proxy` 同源转发 | 同左（两线都挂） | CapacitorHttp，无此端点 |
| 生图 | 可用 | 可用 | `isNativePlatform()` 门控关闭 |
| 定时通知 | 设置区不渲染（`isNativePlatform` 过滤 tab） | 同左 | 原生 LocalNotifications |
| 手机端模拟 | **可用**（v1.1.1 起 web 浮层；Electron 内嵌 localhost 同源，入口正常显示） | 可用（设置→通用→手机端模拟） | 入口不渲染（原生容器） |

## 2. 缺口与风险（按代码/踩坑实录，非猜测）

| # | 风险 | 现状证据 | 影响 |
|---|---|---|---|
| 1 | **无代码签名** | package.json `signAndEditExecutable: false` | SmartScreen 警告"未知发布者"；需手动"仍要运行"。签名证书缺位，短期靠口碑/说明 |
| 2 | **无自动更新** | 未引 electron-updater；无 latest.yml/发布服务器 | 用户升级要手动下新 exe；nsis 有 blockmap 但没接更新通道 |
| 3 | **360 主动防御拦截启动** | DEBUG_MEMO #26a：打包 exe 与源码启动均 exit 3（Chromium 引导前死）；已定位元凶并给出信任区处置 | 用户机器装 360 系可能首次启动即挂，**需 FAQ/文档兜底** |
| 4 | CSP `connect-src *` + `script-src 'unsafe-inline'` | index.html meta CSP | 内嵌 http 同源下是现实妥协；比 file:// 好（有 origin），但非严格锁定。可收紧到 `connect-src 'self' https:` |
| 5 | 代理端口为随机回环端口 | 无固定端口 → **无端口冲突问题**（这份风险可划掉）；但进程内 http 服务无鉴权令牌，靠 Origin+闸门头防护 | 局域网恶意页面探测到端口也无法过 Origin 校验；风险可控 |
| 6 | asar 曾虚胖 | build.files 已加 `!node_modules/**`（DEBUG_MEMO #26b）；主进程零 npm 依赖 | 已修；产物 ~126MB（Portable 1.0.0-prev 实测），Chromium 底座为主 |
| 7 | 手机端模拟 | v1.1.1 起 web/Electron 可用（iframe 同源加载，与主窗口共用 localStorage/IndexedDB）；APK 按 `isNativePlatform()` + `self===top` 隐藏入口 | 无 |
| 8 | 多窗口/单实例 | `requestSingleInstanceLock` 已做，第二实例聚焦已有窗口 | 无缺口 |

## 3. 建议

### P0（不做会"坏"——影响首次可用）
1. **发布产物冒烟纳入流程**：每次 `pnpm dist:win` 后跑 `release/win-unpacked/E.C.H.O.exe --echo-smoke`，核对 echo-smoke.ok（当前 1.0.0-prev 产物从未被真机验证过启动，DEBUG_MEMO #26a）。约 0.5h（脚本化）。
2. **360/杀软首启失败 FAQ**：把 DEBUG_MEMO #26a 处置写成用户文档一段（信任目录/退出主动防御）。约 0.5h。

### P1（体验）
3. **收紧 CSP**：`connect-src 'self' https:`（代理同源 + 直连 https 供应商），去掉 `script-src 'unsafe-inline'`（若 inline 标记可外置）。约 1h，需回归三线。
4. **便携版数据目录说明**：portable 模式 userData 仍在 %APPDATA%（非 exe 旁），在 README/FAQ 写清"换机需手动迁移配置备份"。约 0.5h。

### P2（锦上添花）
5. **代码签名**：需证书（OV ~¥1500/年 起）+ CI 时间；SmartScreen 信任积累还要时间。性价比低，等有正式分发渠道再上。
6. **自动更新**：electron-updater + GitHub Releases（或自建 static）+ latest.yml；约 1~2 天含验证。有稳定用户量后再做。
7. **自动启动远程加载 dev 调试模式**（electron . 接 dev:8090）：仅开发便利，优先级最低。

## 4. 验证命令清单

```sh
pnpm build                        # 产出 dist/（Electron 吃的就是它）
npx electron .                    # 手动启动（随机端口，窗口加载 http://127.0.0.1:<port>/）
npx electron . --echo-smoke       # 冒烟：exit 0 + cwd 生成 echo-smoke.ok（不要依赖 stdout）
pnpm dist:win                     # NSIS+Portable 出 release/
release/win-unpacked/E.C.H.O.exe --echo-smoke   # 打包版冒烟（360 信任区问题见 DEBUG_MEMO #26a）
ECHO_DISABLE_PROXY=1 npx electron .             # 排障：整体关掉 /__echo_proxy 验证代理是否干扰
# 代理端点自检（应用外）：
curl "http://127.0.0.1:<port>/__echo_proxy?ping=1"   # 期望 {"ok":true,"transport":"echo-proxy"}
```

## 5. 结论

- **要不要做 Electron 版？——已经有了，且架构选型正确**（内嵌 http 而非 file://、代理三线共用、单实例、冒烟探针）。功能侧与 web 线同源同构，无补功能需求。
- 定位建议：**"跟随发布的第三条产物线"**，不是独立产品线。每版重打包 + P0 两项即可维持；签名/自动更新（P2）等分发需求真实出现再投入。
