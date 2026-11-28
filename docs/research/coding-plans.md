# 各厂商 Coding Plan 端点调研（R2）

> 调研子代理 r-codingplans · 2026-11-21 · 供 E.C.H.O.（ChatBox）客户端兼容「Coding Plan」端点参考
>
> 结论均以官方文档为准并附 URL；仅有第三方佐证的条目已标注「非官方/待验证」。
> 端点连通性为本机（2026-11-21，无鉴权）实测结果。

## 一、总览对比表

| 厂商 | 套餐 | Anthropic 兼容 baseUrl | OpenAI 兼容 baseUrl | 鉴权（实测/官方） | 主要模型 ID | 官方文档 |
|---|---|---|---|---|---|---|
| 智谱 GLM | GLM Coding Plan（Lite/Pro/Max） | `https://open.bigmodel.cn/api/anthropic` | Chat: `https://open.bigmodel.cn/api/coding/paas/v4`；Responses: `https://open.bigmodel.cn/api/v1` | `Authorization: Bearer`（CC 用 ANTHROPIC_AUTH_TOKEN）；编程套餐 Key 与标准 API Key **不通用** | `glm-5.3`、`glm-5.3-flash`（1M 上下文加 `[1m]` 后缀） | https://docs.bigmodel.cn/cn/coding-plan/quick-start.md |
| 阿里 Qwen | 百炼 Coding Plan / Token Plan | Coding: `https://coding.dashscope.aliyuncs.com/apps/anthropic`（国内）/ `https://coding-intl.dashscope.aliyuncs.com/apps/anthropic`（国际）；Token Plan: `https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic` | Coding: `…/v1`（国内 `https://coding.dashscope.aliyuncs.com/v1`、国际 `https://coding-intl.dashscope.aliyuncs.com/v1`）；按量: `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/apps/anthropic` | `Authorization: Bearer`；Key 格式 `sk-sp-xxx`（套餐专用），baseUrl 必须含 `coding` | `auto`、`qwen4-max-preview`、`qwen3.8-flash`、`qwen3.6-flash`、`qwen3.7-max` | https://help.aliyun.com/zh/model-studio/claude-code |
| 月之暗面 Kimi | Kimi Code（会员）/ Kimi 开放平台（按量） | 会员: `https://api.kimi.com/coding/`（国内）/ `https://api.kimi.ai/coding/`（海外）；开放平台: `https://api.moonshot.cn/anthropic`（国内）/ `https://api.moonshot.ai/anthropic`（海外） | 会员: `https://api.kimi.com/coding/v1`；开放平台: `https://api.moonshot.cn/v1`（含 /responses） | `Authorization: Bearer`（官方 curl 示例）；`x-api-key` 亦被 SDK 路径接受 | `kimi-k3`、`kimi-k3[1m]`、`kimi-k3.1-pro`、会员侧 `kimi-for-coding(-highspeed)`、`k3`、`k3-256k` | https://platform.kimi.com/docs/guide/claude-code-kimi |
| MiniMax | M Plan / Token Plan | 国内 `https://api.minimax.cn/anthropic`；国际 `https://api.minimax.io/anthropic` | 国内 `https://api.minimax.cn/v1`；国际 `https://api.minimax.io/v1` | 实测报错提示优先 `X-Api-Key`；官方 CC 配置用 ANTHROPIC_AUTH_TOKEN，SDK 示例用 ANTHROPIC_API_KEY | `MiniMax-M3.1-Flash`（1M 上下文、强制思考）、`MiniMax-M3` | https://platform.minimax.cn/docs/m-plan/claude-code |
| 百度千帆 | Token Plan 个人版（Coding Plan 已停售） | `https://qianfan.baidubce.com/anthropic`（完整路径 /anthropic/v1/messages）；Token Plan 个人版: `https://qianfan.baidubce.com/anthropic/tokenplan/personal` | 千帆 v2 OpenAI 兼容（见千帆文档） | `x-api-key` + `anthropic-version: 2023-06-01`（官方 curl 明确要求） | 全量 Chat 模型（如 `deepseek-v3.2`）；Token Plan 建议 maas-token-latest 之类路由名（以控制台为准） | https://cloud.baidu.com/doc/qianfan/s/6mh3e6gjp |
| 商汤 SenseNova | Token Plan（公测免费→已分 Pro/Max/Ultra 档） | `https://token.sensenova.cn`（完整路径 /v1/messages） | `https://token.sensenova.cn/v1`（/chat/completions、/responses） | `x-api-key` 与 `Authorization: Bearer` 均可（实测报错 "Authorization Not Found"） | `sensenova-6.8-flash-lite`、`sensenova-6.7-flash-lite`，另聚合 DeepSeek/GLM/Kimi 等 | https://token.sensenova.cn（平台入口，官方文档见 sensecore 帮助中心） |

**CORS 实测（浏览器直连可行性）**：仅商汤返回 `Access-Control-Allow-Origin: *`，可直接从浏览器调用；其余各家（GLM/Kimi/MiniMax/阿里/千帆）均不返回 CORS 头 → Web 端聊天应用必须走本地/服务端代理，桌面端（Node/Electron 主进程）不受影响。

---

## 二、分厂商详情

### 1. 智谱 GLM Coding Plan

- **套餐**：Lite / Pro / Max，积分制（5 小时 + 每周双额度，Lite 2000/10000、Pro 12000/60000、Max 28000/140000）；非高峰时段（工作日 14:00–18:00 UTC+8 之外）半价扣积分。
  官方：https://docs.bigmodel.cn/cn/coding-plan/overview.md
- **端点**（官方 quick-start 表格）：
  - Anthropic Message 协议：`https://open.bigmodel.cn/api/anthropic`
  - OpenAI Chat Completion 协议：`https://open.bigmodel.cn/api/coding/paas/v4`
  - OpenAI Response 协议（Codex）：`https://open.bigmodel.cn/api/v1`
  来源：https://docs.bigmodel.cn/cn/coding-plan/quick-start.md 、https://docs.bigmodel.cn/cn/coding-plan/tool/others.md
- **模型**：当前全量套餐支持 `glm-5.3` 与 `glm-5.3-flash`；历史模型名（glm-4.7/5/5.1/5.2、glm-4.5 系）自动切换。1M 上下文需在模型名后加 `[1m]` 后缀并配 `CLAUDE_CODE_AUTO_COMPACT_WINDOW=1000000`。
  来源：https://docs.bigmodel.cn/cn/coding-plan/latest-model.md
- **鉴权**：Claude Code 配置用 `ANTHROPIC_AUTH_TOKEN`（即 `Authorization: Bearer`）。实测未带 Authorization 时返回 `{"code":1001,"msg":"Header中未收到Authorization参数…"}`。**编程套餐 API Key 与标准 API Key 分开管理、互不通用**（官方警告）。
  来源：https://docs.bigmodel.cn/cn/coding-plan/tool/claude.md 、https://docs.bigmodel.cn/cn/coding-plan/notice/api-key-management.md
- **Claude Code 环境变量官方示例**：
  ```json
  { "env": {
      "ANTHROPIC_AUTH_TOKEN": "YOUR_API_KEY",
      "ANTHROPIC_BASE_URL": "https://open.bigmodel.cn/api/anthropic",
      "ANTHROPIC_DEFAULT_HAIKU_MODEL": "glm-5.3-flash[1m]",
      "ANTHROPIC_DEFAULT_SONNET_MODEL": "glm-5.3[1m]",
      "ANTHROPIC_DEFAULT_OPUS_MODEL": "glm-5.3[1m]",
      "CLAUDE_CODE_AUTO_COMPACT_WINDOW": "1000000",
      "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": 1,
      "API_TIMEOUT_MS": "3000000"
  } }
  ```
- **thinking/effort**：默认 max 档；支持 `thinking.type` 开关与 `reasoning_effort` 自动转换（minimal/low→low，medium/high→high，xhigh/max→max），关闭思考只会降为 low。
- **多模态**：GLM-5.3 为纯文本模型，GLM-5.3-Flash 支持图片（官方 Cline 示例据此要求勾/取消 Support Images）。
- **限制与坑**：
  - **仅限官方指定工具**（Claude Code、Codex、OpenCode、Cline、Cherry Studio 等白名单）使用套餐额度，非白名单工具调用不消耗套餐额度，违规可能触发风控限流/封禁（https://docs.bigmodel.cn/cn/coding-plan/usage-notes.md）。
  - 并发：Max > Pro > Lite，动态调整。
  - 实测怪癖：对 `/api/anthropic/v1/models` 发 POST 时返回 HTTP 200 + 错误 JSON（客户端不要只看 HTTP 状态码，要解析 body）。
  - 国际版 Z.ai（`https://api.z.ai/api/anthropic`）为另一套账号/端点（非官方/待验证，见社区配置 https://github.com/wanshuiyin/auto-claude-code-research-in-sleep ）。

### 2. 阿里 Qwen（阿里云百炼 Model Studio）

- **产品形态**：Coding Plan（个人订阅，Key 格式 `sk-sp-xxx`）、Token Plan（个人版/团队版）、按量计费（通用 `sk-xxx` + 工作空间域名）。三者的 Key 与 baseUrl **互不通用**，混用报 401/403。
  官方：https://www.alibabacloud.com/help/zh/model-studio/coding-plan.md 、https://www.alibabacloud.com/help/zh/model-studio/base-url
- **端点**：
  - Coding Plan 国内：Anthropic `https://coding.dashscope.aliyuncs.com/apps/anthropic`；OpenAI `https://coding.dashscope.aliyuncs.com/v1`
  - Coding Plan 国际：Anthropic `https://coding-intl.dashscope.aliyuncs.com/apps/anthropic`；OpenAI `https://coding-intl.dashscope.aliyuncs.com/v1`
  - Token Plan 国内：`https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic`；国际：`https://token-plan.ap-southeast-1.maas.aliyuncs.com/apps/anthropic`
  - 按量计费：`https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/apps/anthropic`（各地域不同）
  旧代理地址 `https://dashscope.aliyuncs.com/api/v2/apps/claude-code-proxy` 曾用于 Qwen Code（非当前推荐，见 https://github.com/QwenLM/qwen-code/discussions/916 ）。
  来源：https://help.aliyun.com/zh/model-studio/claude-code.md 、https://www.alibabacloud.com/help/zh/model-studio/coding-plan.md
- **模型**：官方 CC 示例用 `ANTHROPIC_MODEL=auto`（智能路由），档位映射 `qwen3.6-flash`(Haiku)/`qwen3.8-flash`(Sonnet)/`qwen4-max-preview` 或 `qwen4-max`(Opus)，另见 `qwen3.7-max`。Coding Plan 支持的完整模型列表以套餐页为准。
- **鉴权**：`Authorization: Bearer`（ANTHROPIC_AUTH_TOKEN）。FAQ 明确：Coding Plan 的 baseUrl 必须含 `coding` 关键字，否则 403 invalid api-key；通用 `sk-` Key 不能用于套餐端点。实测无鉴权返回 dashscope 风格错误 `{"error":{"code":"invalid_api_key",...}}`。
  来源：https://www.alibabacloud.com/help/en/model-studio/coding-plan-faq.md
- **Claude Code 环境变量官方示例（Token Plan 国内）**：
  ```bash
  export ANTHROPIC_AUTH_TOKEN="YOUR_API_KEY"
  export ANTHROPIC_BASE_URL="https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic"
  export ANTHROPIC_MODEL="auto"
  export ANTHROPIC_DEFAULT_HAIKU_MODEL="qwen3.6-flash"
  export ANTHROPIC_DEFAULT_SONNET_MODEL="qwen3.8-flash"
  export ANTHROPIC_DEFAULT_OPUS_MODEL="qwen4-max-preview"
  export CLAUDE_CODE_SUBAGENT_MODEL="auto"
  export CLAUDE_CODE_MAX_CONTEXT_TOKENS="983616"
  # 长输出被截断可设 CLAUDE_CODE_MAX_OUTPUT_TOKENS=64000（qwen4-max 用 131072）
  ```
- **限制与坑**：
  - Coding Plan **仅限编程工具交互式使用**，禁止用于自动化脚本/应用后端（官方 FAQ/套餐页明文）；Token Plan 同样"仅限 Claude Code、Codex 等 AI 工具交互式使用，不能用于后端服务"（https://www.alibabacloud.com/help/zh/model-studio/base-url）。
  - qwen4-max-preview 长输出截断 → 需 CLAUDE_CODE_MAX_OUTPUT_TOKENS；地域 Key 不能跨地域。
  - 官方提示 Anthropic 端点原生支持显式缓存（Claude Code 自带的 cache_control 标记直接生效）：https://www.alibabacloud.com/help/zh/model-studio/explicit-cache-guide
  - 实测 CORS：无。

### 3. 月之暗面 Kimi（Kimi For Coding / Kimi Code 会员）

- **两条产品线，端点完全不同**（官方 FAQ 强调 Key 与 baseUrl 必须匹配）：
  - **Kimi Code 会员**（kimi.com 会员订阅）：
    - Anthropic 兼容：国内 `https://api.kimi.com/coding/`，海外 `https://api.kimi.ai/coding/`（完整路径为 base + `/v1/messages`）
    - OpenAI 兼容：国内 `https://api.kimi.com/coding/v1`，海外 `https://api.kimi.ai/coding/v1`
    - 模型：`k3`、`k3-256k`、`kimi-for-coding`（K2.8 Preview）、`kimi-for-coding-highspeed`
    - 来源：https://www.kimi.com/help/kimi-code/membership-guide 、https://www.kimi.com/code/docs/kimi-code/faq.html
  - **Kimi 开放平台**（platform.moonshot.cn / platform.kimi.com，按量付费）：
    - Anthropic 兼容：国内 `https://api.moonshot.cn/anthropic`，海外 `https://api.moonshot.ai/anthropic`
    - OpenAI 兼容：`https://api.moonshot.cn/v1`（同时支持 /chat/completions 与 /responses）
    - 模型：`kimi-k3`、`kimi-k3.1-pro`、`kimi-k2.7-code`、`kimi-k2.7-code-highspeed`、`kimi-k2.6` 等；1M 上下文用 `kimi-k3[1m]` 后缀
    - 来源：https://platform.kimi.com/docs/api/overview 、https://platform.kimi.com/docs/guide/claude-code-kimi
- **鉴权**：官方 curl 验证用 `Authorization: Bearer $MOONSHOT_API_KEY`；Anthropic SDK 示例直接 `base_url=https://api.moonshot.cn/anthropic`。实测无鉴权返回 `{"error":{"type":"incorrect_api_key_error"}}`。
- **Claude Code 环境变量官方示例**：
  ```json
  { "env": {
      "ANTHROPIC_BASE_URL": "https://api.moonshot.cn/anthropic",
      "ANTHROPIC_AUTH_TOKEN": "YOUR_MOONSHOT_API_KEY",
      "ANTHROPIC_MODEL": "kimi-k3[1m]",
      "ANTHROPIC_DEFAULT_OPUS_MODEL": "kimi-k3[1m]",
      "ANTHROPIC_DEFAULT_SONNET_MODEL": "kimi-k3[1m]",
      "ANTHROPIC_DEFAULT_HAIKU_MODEL": "kimi-k3[1m]",
      "ANTHROPIC_DEFAULT_FABLE_MODEL": "kimi-k3[1m]",
      "CLAUDE_CODE_SUBAGENT_MODEL": "kimi-k3[1m]",
      "CLAUDE_CODE_AUTO_COMPACT_WINDOW": "1000000",
      "CLAUDE_CODE_EFFORT_LEVEL": "max"
  } }
  ```
- **Messages API 能力**（官方）：streaming、tool use、图片输入、thinking、structured output 均支持（https://platform.kimi.ai/docs/api/messages ）。
- **缓存怪癖**：上下文缓存用**顶层** `cache_control` 字段控制，`messages` 数组内部的 cache_control 标记会被忽略（与 Anthropic 官方语义不同，客户端做缓存穿透时需注意）。
- **限制与坑**：
  - `ANTHROPIC_API_KEY` 与 `ANTHROPIC_AUTH_TOKEN` 同时存在会冲突（官方 FAQ 提示删除其一）。
  - Anthropic 兼容面没有 /models 健康检查端点（非官方佐证：https://github.com/NousResearch/hermes-agent/commit/b2ba351 ）。
  - 会员 Key 与开放平台 Key 不互通，Kimi Code 端点与 moonshot 端点混用即 401。
  - 实测 CORS：无。

### 4. MiniMax（M Plan / Token Plan）

- **端点**（国内外域名不同，Key 与平台绑定）：
  - Anthropic 兼容：国内 `https://api.minimax.cn/anthropic`，国际 `https://api.minimax.io/anthropic`
  - OpenAI 兼容：国内 `https://api.minimax.cn/v1`，国际 `https://api.minimax.io/v1`
  来源：https://platform.minimax.cn/docs/m-plan/claude-code.md 、https://platform.minimaxi.com/docs/m-plan/other-tools 、https://platform.minimaxi.com/docs/token-plan/other-tools
- **模型**：`MiniMax-M3.1-Flash`（1M 上下文、原生多模态、思考不可关闭，effort 档位 low/medium/high/xhigh/max）、`MiniMax-M3`；1M 需 `[1m]` 后缀。
- **鉴权**：实测无鉴权报错明确提示 `Please carry the API secret key in the 'X-Api-Key' field`；官方 Claude Code 配置却用 `ANTHROPIC_AUTH_TOKEN`（Bearer），SDK 快速开始用 `ANTHROPIC_API_KEY`（x-api-key）→ **两种头都被接受**，但客户端实现建议优先 x-api-key 并允许切换。
- **Claude Code 环境变量官方示例**：
  ```json
  { "env": {
      "ANTHROPIC_BASE_URL": "https://api.minimax.cn/anthropic",
      "ANTHROPIC_AUTH_TOKEN": "<MINIMAX_API_KEY>",
      "CLAUDE_CODE_AUTO_COMPACT_WINDOW": "524288",
      "CLAUDE_CODE_EFFORT_LEVEL": "max",
      "ANTHROPIC_MODEL": "MiniMax-M3.1-Flash[1m]",
      "ANTHROPIC_DEFAULT_SONNET_MODEL": "MiniMax-M3.1-Flash[1m]",
      "ANTHROPIC_DEFAULT_OPUS_MODEL": "MiniMax-M3.1-Flash[1m]",
      "ANTHROPIC_DEFAULT_HAIKU_MODEL": "MiniMax-M3.1-Flash[1m]"
  } }
  ```
- **限制与坑**：
  - 订阅 Key 与按量计费 API Key **不通用**（官方 quickstart 明确）。
  - 强制思考：`MAX_THINKING_TOKENS=0` 等关闭手段无效；部分 CC 版本会把 xhigh 降级为 high。
  - OpenAI 兼容口：多轮 Function Call 必须把完整 `response_message`（含 tool_calls）回传；思考内容在 `reasoning_content`（https://platform.minimaxi.com/docs/api-reference/text-openai-api ）。
  - 配置前需 unset `ANTHROPIC_AUTH_TOKEN`/`ANTHROPIC_BASE_URL`（环境变量优先级高于配置文件，官方警告）。
  - 实测 CORS：无。

### 5. 百度千帆（Qianfan）

- **产品现状**：**Coding Plan 已于 2026-07-13 停售**（存量可用至期满），由 **Token Plan 个人版**接替。来源：https://cloud.baidu.com/doc/qianfan/s/Fmrexuejc
- **端点**：
  - Anthropic 兼容（全量 Chat 模型）：`https://qianfan.baidubce.com/anthropic`（完整路径 `/anthropic/v1/messages`）
  - Token Plan 个人版专用：`https://qianfan.baidubce.com/anthropic/tokenplan/personal`
  来源：https://cloud.baidu.com/doc/qianfan/s/6mh3e6gjp 、https://cloud.baidu.com/doc/qianfan/s/zmracpp70
- **鉴权（官方 curl 明确）**：`x-api-key` + `anthropic-version: 2023-06-01` 两个头。实测无鉴权返回 `Missing API key. Please set valid ANTHROPIC_API_KEY.`。
- **Claude Code 配置（Token Plan，官方）**：`ANTHROPIC_AUTH_TOKEN` = 千帆 Token Plan 专用 Key、`ANTHROPIC_BASE_URL` = 上面的 tokenplan/personal 地址，另建议 `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` 与 `API_TIMEOUT_MS`。
- **限制与坑**：
  - 套餐额度仅限编程工具（Claude Code、Qwen Code 等），禁止用于自动化脚本/应用后端（https://cloud.baidu.com/doc/qianfan/s/imlg0beiu ）。
  - 官方另提供 CC-Switch 桌面配置工具说明（https://cloud.baidu.com/doc/qianfan/s/Tmrad8foj ）。
  - 实测 CORS：无。

### 6. 商汤 SenseNova（日日新）

- **产品**：SenseNova Token Plan（商汤大装置/日日新聚合订阅：一个 Key 用 14 款模型，含 SenseNova 6.8/6.7、DeepSeek、GLM-5.2、Kimi-K3、MiniMax 等；公测期免费，现已有 Pro ¥199/Max ¥699/Ultra ¥1899 档）。入口 https://token.sensenova.cn （营销页参考：https://senseaudio.cn/tokenplan ，商汤系官方页面）。
- **端点**：
  - Anthropic 兼容：base `https://token.sensenova.cn`，完整路径 `/v1/messages`
  - OpenAI 兼容：`https://token.sensenova.cn/v1`（/chat/completions、/responses）
  来源（官方入口 + 社区整理，路径已被多方实测）：https://token.sensenova.cn ；非官方佐证：https://socket.dev/npm/package/opencode-sensenova-auth （2026-10-27 实测三协议通过）、http://mp.weixin.qq.com/s?__biz=MzY4NTQwNDQ2MQ==&mid=2247483875 （注明非官方）
- **鉴权**：`x-api-key` 与 `Authorization: Bearer` **均被接受**（实测未带任何凭证返回 `Authorization Not Found`；社区实测 LiteLLM x-api-key 与 Bearer 皆可，非官方）。
- **模型**：`sensenova-6.8-flash-lite`、`sensenova-6.7-flash-lite`（多模态）、聚合第三方模型（GLM-5.2、Kimi K3、DeepSeek V4 等，具体以平台模型列表为准）。
- **限制与坑（非官方实测，多源一致）**：
  - **网关 schema 极严**：OpenAI 兼容口拒收参数表之外的字段（如 `response_format`），报错信息无信息量（"Errors in message queue response"）。来源：https://github.com/7as0nch/mimo2codex/blob/main/doc/sensenova.zh.md （非官方）
  - `/v1/messages/count_tokens` 不存在（404）；Anthropic 面无 /models。来源：https://github.com/jacek4yang/sensenova-proxy （非官方）
  - 响应带 `thinking_blocks` / `reasoning_content`。
  - **实测 CORS：`Access-Control-Allow-Origin: *`** —— 全场唯一允许浏览器直连的厂商。

---

## 三、客户端接入建议（E.C.H.O. 兼容性清单）

1. **Provider 类型要拆两种**：`anthropic-compatible`（/v1/messages 语义）与 `openai-compatible`（/chat/completions，可选 /responses）。Anthropic SDK 语义是 **baseUrl + `/v1/messages` 自动拼接**，所以 baseUrl 末尾带不带 `/v1` 各家不同：GLM/Kimi/MiniMax/千帆给"根"（SDK 拼 /v1/messages），Kimi 会员给 ``/coding/``，商汤给根路径。UI 上应允许用户直接粘贴官方文档里的 baseUrl 原文，不要自作主张补 `/v1`。
2. **鉴权头可切换**：至少支持 `Authorization: Bearer <key>` 与 `x-api-key: <key>` 两档（默认 Bearer，MiniMax/千帆/商汤场景可切 x-api-key）；同时**总是发送** `anthropic-version: 2023-06-01`（千帆官方要求，其余家容忍）。
3. **Key 隔离提示**：GLM 编程套餐 Key ≠ 标准 Key、阿里 `sk-sp-` ≠ 通用 `sk-`、MiniMax 订阅 Key ≠ API Key、Kimi 会员 ≠ 开放平台。配置界面要按"套餐类型"分组预设，避免用户混填。
4. **模型名自由输入 + 后缀约定**：`[1m]`（GLM/Kimi/MiniMax 的 1M 上下文）、`auto`（阿里智能路由）。Anthropic 兼容面普遍没有可靠的 /v1/models，**必须允许手动填模型名**，不要依赖模型列表接口。
5. **Claude Code 风格档位映射**：实现 ANTHROPIC_DEFAULT_OPUS/SONNET/HAIKU（Kimi 还有 FABLE、阿里/智谱还有 SUBAGENT）的"主模型 + 小模型"配置，或简化为一个主模型并自动把 haiku 类调用指到同一模型。
6. **必备请求字段**：Anthropic messages 协议 `max_tokens` 必填、`system` 是顶层字段（不是 message）、`stream` 走 SSE；thinking 用 `thinking.type`/`budget_tokens` 或 effort 映射（GLM/MiniMax 支持 effort 档位，MiniMax 强制思考不可关）。
7. **错误解析要兼容多格式**：Anthropic 风格 `{"type":"error","error":{...}}`、dashscope 风格 `{"error":{"code":"invalid_api_key"}}`、智谱旧风格 `{"code":1001,"msg":...}`（且可能出现 HTTP 200 + 错误 body）。按 HTTP 状态 + body 双重判错。
8. **CORS 是硬约束**：除商汤（`*`）外全部不允许浏览器直连。Web 构建必须提供本地代理（如已有反代 `http://127.0.0.1:17899` 这类 Anthropic 兼容出口可直接当 baseUrl）；桌面端（Node 侧）可直连。
9. **合规提醒**：六家套餐均明文限定"仅限编程工具/交互式使用"，聊天客户端挂套餐 Key 属于灰色地带（额度可能不生效甚至触发风控）。建议 UI 上标注"请确认你的套餐允许该用途"，并默认引导用户使用按量计费 Key。
10. **代理场景建议**：E.C.H.O. 若接本机反代（OpenAI 兼容 `http://127.0.0.1:17900/v1` / Anthropic 兼容 `http://127.0.0.1:17899`），只需在 provider 预设里加"自定义 Anthropic/OpenAI 兼容端点 + Key"即可覆盖全部六家。

## 四、参考链接汇总

- 智谱：https://docs.bigmodel.cn/cn/coding-plan/quick-start.md ｜ https://docs.bigmodel.cn/cn/coding-plan/overview.md ｜ https://docs.bigmodel.cn/cn/coding-plan/latest-model.md ｜ https://docs.bigmodel.cn/cn/coding-plan/tool/claude.md ｜ https://docs.bigmodel.cn/cn/coding-plan/tool/others.md ｜ https://docs.bigmodel.cn/cn/coding-plan/usage-notes.md
- 阿里：https://help.aliyun.com/zh/model-studio/claude-code ｜ https://www.alibabacloud.com/help/zh/model-studio/coding-plan.md ｜ https://www.alibabacloud.com/help/zh/model-studio/base-url ｜ https://www.alibabacloud.com/help/en/model-studio/coding-plan-faq.md ｜ https://www.alibabacloud.com/help/zh/model-studio/explicit-cache-guide
- Kimi：https://platform.kimi.com/docs/guide/claude-code-kimi ｜ https://platform.kimi.com/docs/api/overview ｜ https://platform.kimi.ai/docs/api/messages ｜ https://www.kimi.com/help/kimi-code/membership-guide ｜ https://www.kimi.com/code/docs/kimi-code/faq.html
- MiniMax：https://platform.minimax.cn/docs/m-plan/claude-code ｜ https://platform.minimaxi.com/docs/m-plan/quickstart ｜ https://platform.minimaxi.com/docs/m-plan/other-tools ｜ https://platform.minimaxi.com/docs/token-plan/other-tools ｜ https://platform.minimaxi.com/docs/api-reference/text-openai-api
- 百度：https://cloud.baidu.com/doc/qianfan/s/6mh3e6gjp（Anthropic 兼容）｜ https://cloud.baidu.com/doc/qianfan/s/zmracpp70（Claude Code/Token Plan）｜ https://cloud.baidu.com/doc/qianfan/s/imlg0beiu（Coding Plan）｜ https://cloud.baidu.com/doc/qianfan/s/Fmrexuejc（停售公告）
- 商汤：https://token.sensenova.cn（入口）｜ https://senseaudio.cn/tokenplan（套餐页）｜ 非官方实测：https://socket.dev/npm/package/opencode-sensenova-auth ｜ https://github.com/7as0nch/mimo2codex/blob/main/doc/sensenova.zh.md ｜ https://github.com/jacek4yang/sensenova-proxy
