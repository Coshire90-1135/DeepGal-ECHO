# v1.2.3（2026-11-28）生图工具调用修复 · Mosi 兼容 · 参考图改为每轮显式选择

> 本版针对 v1.2.2 在真实 Mosi（MOSS）渠道上暴露的问题做修复：
> 生图报 `response_format must be url`、拉图被 CDN Referer ACL 403、
> 参考图被无条件塞给不支持图片输入的模型、工具模式 system prompt 没有教模型
> 怎么调用 `generate_image`。Web 与 APK 共用同一份实现。

## 一、修了什么

### 1. Mosi / MOSS 生图协议

实测（2026-11-28，`api.mosi.cn`）：

- `POST /v1/images/generations` 是唯一生图端点；`moss-image-sft-1.0` **只接受**
  `response_format: "url"` 或省略，传 `b64_json` 直接 400。
- **不支持参考图/图生图**：`/images/edits` 404，generations 带 `image` 字段 400。
- 返回的 `img.mosi.cn` URL 网页可直接 CORS 拉取，但 OSS 开了 **Referer ACL**，
  浏览器带 `Referer: http://127.0.0.1:8091/` 会 403 `denied by Referer ACL`。
- `/responses` 与 image 模型无关；auto 回退过去只会得到 `stream must be false` 等误导错误。

修复：

- `imageGen.ts` 增加 `isMosiBase()`：Mosi 渠道直接发 `response_format:'url'`，
  不再先打一次必 400 的 b64_json；不再回退 `/responses`。
- URL 拉图改 `referrerPolicy:'no-referrer'`（`cache:'no-store'`），绕开 Referer ACL。
- `imageModelSupportsReferences()`：Mosi 渠道在客户端直接丢弃参考图，不打
  `/images/edits`；成功图下方标注「本次参考图未生效，已按纯文生图生成」。
- 非 Mosi 渠道保留 `b64_json → url → 不传` 的 400 文案重试，兼容更多网关。

### 2. 参考图改为每轮显式开关（默认关）

- 输入区 / Gal 舞台 PIC 模式新增「参考图」开关，默认关；
  打开后画图标记从 `[draw_pic]` 变为 `[draw_pic_ref]`。
- 默认不带任何参考图：用户本条消息的图片附件、persona 差分/主立绘都不再
  自动塞给生图模型。部分生图模型不支持图片输入时，关着就是纯文生图，不会先失败一次。
- 打开后仍走旧的装配规则：用户附件 + persona 差分/主立绘，上限 4 张。
- `UserMessage.imageRefRequested` 随消息保存；重新生成、编辑、重试上传沿用。
- 标签方言（兜底）同样遵守这个开关；关闭时显式传空数组，不再触发主立绘保底。
- 设置页增加提示，并识别 Mosi Base URL 显示「不支持参考图」专用说明。

### 3. 工具调用 prompt 重写（模型自己写生图 prompt）

旧版工具模式 system prompt 只有一句「调用 generate_image」，没有告诉模型
何时调用、`prompt` 参数要写什么；模型容易只回文字或仍吐标签。

新版 `GAL_IMAGE_TOOL_PROMPT` 明确：

- 用户要求画图时必须调用工具；自主模式遇到值得纪念场景才调用；一次一张。
- `prompt` 必须由模型根据当前剧情自己写：场景、动作神态、构图、光线、风格；
  不要复述用户原话、不要写台词、不要输出任何画面标记块。
- 需要人物一致性时传 `emotion_key`；参考图由客户端开关决定。
- 调用成功后不要在正文描述图片/重复调用；失败简短说明，不连续重试。
- 用户强制画图时追加 `GAL_IMAGE_FORCED_TOOL_NOTE`；工具模式不再注入任何
  `[picture_prompt]` 标签教学（两套方言互斥）。
- 工具模式不再由客户端追加 persona appearance 后缀——最终图像 prompt 就是
  模型自己写的（工具描述里仍提供 appearance 供它参考）；标签兜底路径仍拼接外貌。

### 4. 其他

- `GalImagePart.note`：图片下方可展示「参考图未生效」等说明。
- 设置页 protocol 提示、Mosi 专用提示、参考图提示补齐中英文案。
- **工具模式提示词可编辑**：监控台提示词面板新增 `galImageToolPrompt`（标签方言仍是
  `galImageProtocol`）。旧版工具模式写死常量，用户改标签协议对工具模式完全无效；
  现在两条方言分开覆盖，改哪条生效哪条。
- 版本号 v1.2.3 / versionCode 13。

## 二、验收

### 真实 Mosi 端到端（23/23 PASS）

配置：文字模型 `nex-n2.6`（OpenAI 兼容工具调用）+ 生图 `moss-image-sft-1.0`，
真实 `https://api.mosi.cn/v1`，Chromium 真浏览器 + CDP 记录请求，直接走真实 API。

覆盖：

- 默认画图：请求带 `tools:[generate_image]`，system prompt 有工具调用教学、
  无 `[picture_prompt]`；模型返回 tool_calls 并自己写出「雨夜电车站」的中文长 prompt；
  客户端只发一次 `response_format:'url'`，拿到 URL 后 `no-referrer` 拉图成功；
  工具轮两轮 chat 收尾、最终消息无 tool 角色。
- 打开参考图：`[draw_pic_ref]` 不进入模型正文；Mosi 渠道不请求 `/images/edits`；
  丢弃参考图后纯文生图成功；图片下方出现「本次参考图未生效」。
- 全程无未捕获页面异常。

### 全量 Web 回归（124/124 PASS）

真浏览器 + 假 OpenAI/Anthropic 供应商，覆盖首话立绘、标签重发、记忆结算、提示词覆盖、
分支/导出、舞台/普通界面、TTS、配置备份等；页面无未捕获异常。

### 生图本地回归（182/182 PASS）

| 套件 | 结果 |
|---|---|
| OpenAI 工具轮 + 用户附件 + persona 差分（显式开参考图） | 18/18 |
| 强制 tool_choice 只首轮 / 单回合 1 张 | 11/11 |
| 回合预算（1+2 调用只发 2 张） | 11/11 |
| 持续坏参数硬轮数 | 12/12 |
| 续写 / 编辑 | 19/19 |
| 设置 UI + 三种生图方式 + 经典/舞台 🎨 | 23/23 |
| 工具 400 → 标签降级 | 16/16 |
| 工具静默失效 → 标签降级 | 16/16 |
| Anthropic `tool_use/input_json_delta/tool_result` | 19/19 |
| DeepSeek 官方 anthropic 端点（CDP 拦截） | 19/19 |
| SiliconFlow JSON + `images[]` | 18/18 |

`pnpm type` EXIT 0，`pnpm build` 成功。合计 23（真实 Mosi）+ 182（生图本地）+ 124（全量 Web）= **329/329 PASS**。

### 产物

- `apk/E.C.H.O._v1.2.3_release.apk`：8,386,169 字节，SHA256
  `D721E6725DE002C74BD0C6F3CC07FA99647A3AFD927D10546D4FEB62B1624CDA`，
  apksigner 验签 CN=ChatBox，与前版同证书可覆盖升级。
- `apk/E.C.H.O._v1.2.3_debug.apk`：9,914,938 字节，SHA256
  `05B3340869D1D20B39C63F4B74700E4D402DDE7CF5C83497B7E15D16546AC2F3`。
- 版本：versionCode 13 / versionName 1.2.3；APK 内 `main.9e886388.js` 与
  `dist/static/js/main.9e886388.js` 哈希一致（2FA52D5B…），确保打的是最终修复代码。

## 三、仍未验证 / 边界

1. **Mosi 不支持图生图**：这是上游限制；用户打开参考图时只能纯文生图，UI 已说明。
   若换成支持 edits 的渠道，参考图会按原逻辑发送。
2. **真实多供应商**：DeepSeek/Anthropic/OpenAI 官方真实 Key 的 tool_choice 差异仍需各打一发；
   本轮真实 API 只验了 Mosi。
3. **APK 真机**：原生 JSON/multipart 通道本轮无设备，只做构建与类型检查；需真机冒烟。
4. **URL 有效期**：Mosi 返回 URL 约 24h；客户端拿到后立即下载转存到 IndexedDB，不依赖长期 URL。
5. **旧消息重新生成**：v1.2.2 历史消息没有 `imageRefRequested` 字段，按默认关处理；
   旧标签对话重新生成时不会自动带参考图，需要用户重新打开开关。
