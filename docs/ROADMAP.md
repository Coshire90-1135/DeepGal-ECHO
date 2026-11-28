# ROADMAP —— 开发路线

> 2026-11-21 盘点。当前状态：v1.0.0.Prev + v1.0.1 六件已上线；全仓审计（33 项修复）+ 三线产物重建完成；
> 同日 v0.2.4 完成「记忆暗号结算 bug 修复 + 记忆近因强化 + 豆包/MiniMax/MOSS/StepFun 新供应商 + 各大厂商 Coding Plan（Anthropic 兼容）+ 本地 CORS 转发代理」；
> 同日追加修复：设置页原生下拉换应用内组件（深色主题「白底白字选平台页面」）、`[memo]` 强制标记全模式台前隐藏。
> 同日第二轮 v0.2.5 完成：后台标签页性能（攒批/舞台不驱动/打字机跳帧）、一键导入导出全部配置、人设重名自动改名 + 通用女友示例人设、
> 舞台模式侧栏覆盖层（零重排）、自动朗读（逐句 TTS 念完才推进）、重播最新回复、测试面板拖动。
> 11-22 v1.1.1（web 线）：Gal 舞台附件可发送（CSP dataURL + vendor 纯附件 + 全量等待）、首话立绘限定 Gal 模式、
> web 端手机模拟浮层、解释性文案精简、Electron 版本评估（docs/electron-assessment.md）。
> 原则：新功能开闸前，先把「待验收」清单清空——能跑、可验收、有回归保障，再往前走。

## 0. 现状盘点

**能跑**：Web（dev/preview）、Electron（Portable/Setup/冒烟）、APK（debug/release，versionCode 4）三线产物齐且冒烟全绿。

**质量基建**：tsc 全量 + oxlint；浏览器自动化 E2E **124 条**（Splash→对话回合→设置七区→导出→Anthropic 通道→应用内下拉/主题对比度→`[memo]` 台前隐藏→自动朗读/重播/配置备份/侧栏覆盖层/人设唯一名→v1.1.1 立绘门控/舞台附件发送/手机模拟，全部真浏览器 CDP 跑；TTS、附件上传与配置导入走 CDP/假服务拦截，不依赖真 Key）；electron --echo-smoke 落盘验证；apksigner 验签。缺：单测（老插件 189 个单测没搬）、CI。

## 1. 近期（1.0 收尾）

| 事项 | 说明 | 前置 |
| --- | --- | --- |
| 生图融合验收 | WIP 已修完 7 处 bug（多行标签/驱逐/转圈/b64_json/超时/多对/native 门控），待配真实 OpenAI 兼容生图端点验收全链路：两块齐才发、图生图参考、协议回退、APK 拦截提示 | 真 Key |
| APK 真机测试 | `真机测试指南.md` 清单过一遍；重点回归外链兜底（onCreateWindow）、语音、CORS 类接口 | 真机 |
| 搜索与记忆暗号真 Key 验证 | 百度千帆（APK 走 CapacitorHttp 路线）+ DeepSeek 原生搜索 + [memory:] 全链路 | 真 Key |
| 审计遗留确认 | P2 中「原版 UI 显示协议标签」已按净化口径修——如属纯净模式有意口径再回退；APK 上生图 UI 仍可开（后端拒绝），考虑设置卡在 native 下隐藏 | 拍板 |
| 版本定档 | 修完收尾项后 bump versionName（1.0.1）+ versionCode，三线同 tag 出正式包 | — |
| Coding Plan / 新供应商真 Key 验收 | v0.2.4 已内置预设与 Anthropic 兼容通道；待用真 Key 逐家验收：智谱 GLM、Kimi、MiniMax、Qwen、千帆、商汤、StepFun Step Plan、豆包 Coding Plan，以及豆包/MiniMax/StepFun/MOSS 四家按量 Key（重点看 CORS 代理是否按预期命中、套餐 Key 是否受风控） | 真 Key + 套餐 |
| 记忆暗号真机回归 | v0.2.4 修了「结算二次解析导致暗号静默丢失」并加自检双通道/缺 [memo] 重发；真 Key 下确认各供应商都会写、写了必入库（网页版可在监控台看审计快照） | 真 Key |
| 自动朗读真机验收 | v0.2.5 自动朗读链路已用假 TTS 验证时序；真 Key 下确认 DeepSeek TTS 音色/延迟、逐句断句体验、后台切换不卡死 | 真 Key |
| 配置备份跨端 | 导出的 echo-config 在另一台机器/APK 导入后设置/人设/提示词/记忆是否完整（注意文件含明文 Key） | 真机 |
| Gal 附件发送真机验收（v1.1.1，最高优先） | web 端用真实 DeepSeek Key 发一次纯附件/文字+附件；APK 重新打包 dist 后跑同一用例（修复在共享 src，不重打包不生效） | 真 Key + APK 重打包 |
| 手机模拟验收（v1.1.1） | web 与 Electron 里打开设置→通用→手机端模拟：390/412/360/768 预设、缩放适配、Esc/遮罩关闭；iframe 内操作后回主窗口刷新能看到数据 | web/Electron |
| 文案精简人工过一眼（v1.1.1） | 72 条 i18n 精简后，设置各区/数据管理/人设/记忆/监控台是否有「删过头看不懂」的提示；en 界面同步检查 | 人工 |
| Electron 打包冒烟（评估 P0） | 按 docs/electron-assessment.md：pnpm dist:win → release/win-unpacked/E.C.H.O.exe --echo-smoke 落盘 echo-smoke.ok；360 环境先加信任区（DEBUG_MEMO #26a） | 打包环境 |

## 2. 中期（1.1+）

- **平行世界记忆架构（worldId）**：记忆域从「人设名」升维到「人设 × 世界线」，同一角色不同剧情线记忆隔离；迁移路径：session.personaId 已就位，加 session.worldId + memoryStore 分域键改造即可。
- **历史翻页**：MessageList 全量渲染上限突破——按页取 messages（分支树切片）+ 虚拟滚动。
- **流式取消后的续传语义**：interrupted → 「继续生成」按钮对 error 态放开（现在只认 stopped/max_tokens）。
- **测试环境极致化**：老插件 189 单测移植（protocol/memory 正则是重点）；Playwright e2e 固化冒烟脚本；假流 demo 扩展成协议回归夹具（thinking/choices/picture/affection 全形态）。
- **Electron 打磨**：窗口状态记忆、托盘、自动更新（electron-updater）、代码签名（现 signAndEditExecutable=false）。

## 3. 远期（2.0 构想）

- **协议 v2**：方括号标签 → 结构化事件流（模型输出 JSONL 事件行），渲染层订阅；标签协议保留为兼容层。
- **供应商层再抽象**：把「思考参数/鉴权头/端点拼接」收敛成每家一份 provider profile（现在分散在 types.ts 的 host 判断与 anthropic.ts 的降级链里）；Coding Plan 的「档位模型映射」（Opus/Sonnet/Haiku → 各家模型名）也可做成设置项。
- **代理能力扩展**：本地转发代理目前只服务文字模型请求；若后续生图/检索遇到 CORS 端点，可复用同一 handler（注意 multipart 与体积上限）。
- **跨端同步**：本地导出/导入已有；可选 WebDAV/局域网同步，冲突走 last-writer-wins + 会话级快照。
- **多会话并行流**：streaming map 已按 sessionId 隔离，放开「每会话一流」限制（UI 上多标签并行推演）。
- **插件化**：协议解析/结算钩子化，第三方可注册标签（现在全部硬编码在 protocol.ts/store.ts）。

## 4. 工程惯例（长期有效）

- 每版完工必 commit（v0.1.12/13 忘提交的教训）。
- bug 修复必须同步 [DEBUG_MEMO.md](./DEBUG_MEMO.md)；架构口径变化同步 [PRINCIPLE.md](./PRINCIPLE.md)。
- 动 vendor 前核 return 形状；动 settle/落盘顺序前读 PRINCIPLE §2；动 i18n 双语成对；Windows 脚本坑位见 DEBUG_MEMO B-18~25。
- 大改动走「审计代理分区 → 所有权互斥修复 → tsc/build/冒烟回归」的流水线（本轮验证有效，模板见 DEBUG_MEMO §C）。
