# DeepGal-E.C.H.O.

> 把「和 AI 角色聊天」做成 Galgame 演出的本地客户端。软件里她的名字是 **E.C.H.O.**，开源仓库名叫 DeepGal-E.C.H.O.——页面显示以 E.C.H.O. 为准，本项目就是它的户口本。

一切都在本地发生：没有后端、没有账号、没有遥测，聊天记录/人设/记忆全部躺在浏览器的 IndexedDB 里；模型调用自带你的 API Key（DeepSeek 官方、OpenRouter、各类 OpenAI 兼容渠道、本地 Ollama 均可）。

本项目 fork 自 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo)（MIT）——一个静态聊天示例——然后在上面修了个主题乐园：立绘舞台、好感度、权重记忆、定时通知、生图、语音、搜索……上游的原 MIT 授权在 [LICENSE](./LICENSE) 里延续。

## 功能一览

**🎭 舞台演出**
- 立绘舞台：主立绘 + 差分表情库（`[emotion:键]` 标签自动换装），内置示例人设自带 31 张差分
- 立绘直接操作：按住拖动、滚轮缩放、长按复位；背景场景库一键切换
- 分支切换：同一条剧情线 ‹k/n› 翻页，重演不改历史
- 剧场演出系统：打字机逐字、追赶倍速、思考计时，全部在设置里可调

**👤 人设与感情**
- 人设库：自建/导入导出（含差分图、外貌描述、差分说明），会话绑定人设
- 好感度：模型用 `[affection+X]` 增量结算，♥ 打开本会话曲线，重演/切分支自动跟随
- 权重记忆：模型用 `[memory:save]` 暗号记事，权重打分 + 两阶段装填，记忆管理界面 + 新记忆通知

**🎨 生图（测试版）**
- 双轨方言：模型自主调用 `generate_image` 工具，或输出 `[picture_prompt]/[picture_drawing]` 标签（供应商不支持工具调用时的兜底）
- 用户主动：输入 `[draw_pic]` 点名作画；参考图开关（默认关）可把本条消息附件 + 人设立绘喂给图生图，上限 4 张
- 独立生图渠道配置：`/v1/images/generations`、`/v1/images/edits`、`/v1/responses` 三协议自动回退；APK 端走 CapacitorHttp 原生通道绕开 WebView CORS

**⏰ 通知系统（APK 为主）**
- 定时技能：早安快讯 / 睡前晚安 / 角色与用户生日祝福；也可自定义（纯提醒或调模型生成）
- 后台先跑完再逐句推送，通知中心可回看、可追问；原生精确闹钟兜底 + 进程被杀补跑

**🔍 搜索与语音**
- 统一网页搜索层：DeepSeek 原生 / OpenRouter / 百度千帆自动路由，提示词带「今天几号」时效锚点，治好了 AI 的旧闻强迫症
- TTS 段落朗读 + ASR 语音输入（走 DeepSeek 语音多模态）

**🛠 透明度**
- 监控台：对话/搜索/生图/语音/上传每一次调用全记录（含实际端点与耗时）
- 提示词面板：每轮真正发给模型的 system prompt 逐块摊开，可改、可恢复默认、可预览

## 三端

| 端 | 说明 |
| --- | --- |
| **Web** | `pnpm build` 产出 `dist/`，任意静态服务器可跑 |
| **Electron 桌面版** | `pnpm run dist:win` 出便携版 / 安装器（Windows） |
| **Android APK** | Capacitor 6，产物与打包链见 [apk/README.md](./apk/README.md) |

三端共用同一份 `dist/` 构建与同一份业务代码，差异只在网络通道（APK 对上传/生图/TTS 走原生 HTTP 桥）。

## 快速开始

需要 Node.js 22.12+ 与 pnpm：

```sh
pnpm install
pnpm run type    # tsc 全量类型检查
pnpm dev         # 开发服务器 http://localhost:8090
pnpm build       # 产出 dist/
pnpm preview     # 跑 dist/（:8091）
pnpm electron    # Electron 直接跑 dist/（先 pnpm build）
```

Windows 双击 `launch/创建桌面快捷方式.bat` 可一键生成开发版/本地构建版桌面快捷方式。APK 打包四步见 [apk/README.md](./apk/README.md)。

## 文档地图

| 文档 | 内容 |
| --- | --- |
| [docs/PRINCIPLE.md](./docs/PRINCIPLE.md) | 架构原理：分层、流式链路、协议体系、记忆系统、三线同源 |
| [docs/DEBUG_MEMO.md](./docs/DEBUG_MEMO.md) | 踩坑备忘录：历史坑位 + 审计修复清单 + 防御性写法 |
| [docs/ROADMAP.md](./docs/ROADMAP.md) | 开发路线 |
| [docs/真机测试指南.md](./docs/真机测试指南.md) | 手机端与 APK 验收清单 |
| [docs/release-v1.2.3.md](./docs/release-v1.2.3.md) | 最新版本变更（生图工具调用 / Mosi 兼容 / 参考图开关） |
| [docs/notify-v2-design.md](./docs/notify-v2-design.md) | 通知 2.0 设计 |
| [launch/README.md](./launch/README.md) | 启动器说明 |

## 致谢

- 感谢深度求索公司（DeepSeek）开源的本项目基础 [chat-demo](https://github.com/deepseek-ai/chat-demo)——本项目是其 fork 的深度魔改版
- 感谢 [illegal-xd/WebTool-DeepSeek](https://github.com/illegal-xd/WebTool-DeepSeek) 项目提供的灵感支持

## 协议

[MIT](./LICENSE)。上游 chat-demo 的 MIT 授权一并延续；`src/galgame/vendor/` 舞台引擎来自作者本人的老插件，同仓库同协议。

## 免责

请自备 API Key 并遵守所用渠道的服务条款；模型与生图渠道生成的一切内容由对应服务负责，本客户端只负责把演出搬上舞台。
