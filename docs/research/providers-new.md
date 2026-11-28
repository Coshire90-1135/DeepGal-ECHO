# 调研报告：豆包 / MiniMax / Moss API / StepFun 官方 API 细节

> 子代理 r-providers · 调研日期 2026-11-21 · 供 ChatBox (E.C.H.O.) 接入新 Provider 参考
> 结论均标注来源；「官方」= 官方文档/域名一手核实；「非官方/待验证」= 第三方或推断，落地前需复测。

---

## 0. 总览速查

| Provider | OpenAI 兼容 baseUrl | 默认模型 ID | 思考开关（Chat Completions body） | 图片输入 | 浏览器直连（CORS） |
| --- | --- | --- | --- | --- | --- |
| 豆包（火山方舟 Ark） | `https://ark.cn-beijing.volces.com/api/v3` | `doubao-seed-2-1-pro-260915` | `thinking: {"type":"enabled"\|"disabled"}` | ✅ image_url（URL/Base64/Files） | ✅（实测回显 Origin） |
| MiniMax（国内） | `https://api.minimaxi.com/v1` | `MiniMax-M3.1-Flash` | `thinking: {"type":"adaptive"}` + `reasoning_effort` | ✅ image_url / video_url | ✅（实测回显 Origin） |
| MiniMax（国际） | `https://api.minimax.io/v1` | `MiniMax-M3.1-Flash` | 同上 | ✅ | ✅（实测回显 Origin） |
| MOSS API（国内聚合平台） | `https://api.mosi.cn/v1` | `nex-n2.6` | 无官方思考开关参数（待验证） | ✅（文本/图片/视频） | ❌（预检 403，无 CORS 头） |
| StepFun 阶跃星辰 | `https://api.stepfun.com/v1` | `step-5-preview` | 无 thinking 开关；`reasoning_effort: low\|medium\|high` | ✅ image_url / video_url / input_audio | ✅（实测 ACAO=*） |

> CORS 为本机 Node fetch 实测（2026-11-21，OPTIONS 预检，Origin=https://example-chatbox-app.local）：
> - ark.cn-beijing.volces.com：200，`ACAO=<origin>`，`ACAH: authorization,content-type` → 可直连
> - api.minimaxi.com / api.minimax.cn / api.minimax.io：200，`ACAO=<origin>`，`ACAH` 含 Authorization → 可直连
> - api.stepfun.com：204，`ACAO: *`，`ACAH` 含 Authorization → 可直连（星号通配）
> - api.mosi.cn：**403，无任何 CORS 头** → 浏览器不能直连，需本地/后端代理
> - api.stepfun.ai：OPTIONS 404（国际站预检未配置，POST 是否带 CORS 头待验证）
> - ark.ap-southeast.volces.com：200 同国内 Ark（该 host 官方性待验证）

---

## 1. 豆包 Doubao（字节跳动 · 火山方舟 Volcengine Ark）

### 官方链接
- 产品/控制台：https://ark.volcengine.com/（模型广场、API Key、开通模型）
- 文档索引（llms.txt，每页加 .md 得 Markdown）：https://ark.volcengine.com/llms.txt
- 兼容 OpenAI SDK：https://ark.volcengine.com/region:cn-beijing/docs/compatible-with-openai-sdk.md
- 深度思考：https://ark.volcengine.com/region:cn-beijing/docs/deep-thinking.md
- 在线推理/接入点：https://ark.volcengine.com/region:cn-beijing/docs/online-inference-standard.md
- 其他工具（OpenAI/Anthropic 兼容 Base URL 表）：https://ark.volcengine.com/region:cn-beijing/docs/ai-tools-other-tools.md
- Coding Plan 接入：https://ark.volcengine.com/region:cn-beijing/docs/coding-plan-personal-ai-other-tools.md

### OpenAI 兼容接入（官方确认）
- **baseUrl**：`https://ark.cn-beijing.volces.com/api/v3`（国内·北京）
- **鉴权**：`Authorization: Bearer $ARK_API_KEY`（API Key 从控制台创建，支持按 Model ID/接入点设权限）
- **模型调用（重要口径）**：
  - **预置推理接入点**：直接传 **Model ID**（如 `doubao-seed-2-1-pro-260915`，方舟所有基础模型都可用此方式，无需创建接入点）。
  - **自定义推理接入点**：只能传 **Endpoint ID（ep-xxx）**，需先创建接入点；Lora 精调模型必须走此路。
  - 结论：ChatBox 预设用 **Model ID**；用户自建接入点的 Endpoint ID 也可作为 model 字段传入。
- **thinking / 深度思考**：请求体加 `"thinking": {"type": "enabled" | "disabled"}`（enabled=强制开、disabled=强制关；省略=模型默认）。思维链在 `choices[].message.reasoning_content`（流式在 `delta.reasoning_content`）返回；多轮请保留历史 reasoning_content（官方建议）。Responses API 口径为 `reasoning_effort`（部分模型如 doubao-seed-2-0-mini 支持四档思考）。
- **图片输入**：Chat API 走 OpenAI 风格 content 数组（`type:"image_url"`）；官方支持 Files API、Base64、图片 URL 三种传入方式（详见 image-understanding.md）。
- **流式**：`stream: true`，标准 OpenAI SSE（Chat/Responses/Messages API 均支持）。
- **Anthropic 兼容口**：`https://ark.cn-beijing.volces.com/api/compatible`（Messages API 协议，Claude Code 等工具接入用）。
- **CORS**：实测允许浏览器直连（回显任意 Origin）。

### Coding Plan / Agent Plan（附加，R2 深查）
- Coding Plan（订阅制，编码场景）：OpenAI 兼容 `https://ark.cn-beijing.volces.com/api/coding/v3`；Anthropic 兼容 `https://ark.cn-beijing.volces.com/api/coding`。模型名：`doubao-seed-evolving`、`doubao-seed-2.1-pro`、`glm-5.3`（`glm-latest`）、`glm-5.3-flash`、`deepseek-v4.1-flash`、`kimi-k3.1-pro` 等，或 `ark-code-latest`（控制台 Auto 路由）。**注意：Coding Plan 计费必须走 /api/coding 域，走 /api/v3 会按量另计费**（官方红字警告）。
- Agent Plan（个人/企业，AFP 积分）：兼容 OpenAI + Anthropic 协议（文档 agent-plan-personal-plan-overview.md）。

---

## 2. MiniMax

### 官方链接
- 官网：https://www.minimax.io/（国际）/ https://www.minimax.cn/（国内）
- 开放平台：https://platform.minimax.io（国际）/ https://platform.minimax.cn（国内）
- 文档索引（llms.txt）：https://platform.minimaxi.com/docs/llms.txt
- Chat Completions（OpenAI 兼容）：https://platform.minimax.io/docs/api-reference/text-chat-openai.md（国内同路径）
- Anthropic 兼容：https://platform.minimax.cn/docs/api-reference/text-anthropic-api.md
- 模型列表：https://platform.minimaxi.com/docs/faq/models.md

### OpenAI 兼容接入（官方确认）
- **baseUrl**：国内 `https://api.minimaxi.com/v1`（新版文档亦出现 `https://api.minimax.cn`，两域名均实测在线、CORS 一致）；国际 `https://api.minimax.io/v1`
- **鉴权**：`Authorization: Bearer $MINIMAX_API_KEY`
- **当前模型（2026-11 官方模型列表）**：
  - `MiniMax-M3.1-Flash`：原生多模态、1M 上下文、思考深度可调（当前旗舰）
  - `MiniMax-M3`：原生多模态、1M 上下文
  - ⚠️ 任务里提到的 **MiniMax-M2 / M2.1 已全部下线**（官方模型列表：M2/M2.1/M2.5/M2.5-highspeed/M2.7/M2.7-highspeed 均「已下线」，M2.5/M2.7 于 2026-11-18 正式下线；M Plan/Token Plan 请求自动路由至 M3.1 Flash）。预设不要再用 M2.x。
- **thinking 参数**：`"thinking": {"type": "adaptive"}`（M3.1-Flash 默认开启思考，无需配置）；思考内容在 `reasoning_content` 字段返回；`reasoning_effort`：`low/medium/high/xhigh/max`（仅 M3.1-Flash，默认 `max`）。
- **图片输入**：`image_url`（JPEG/PNG/GIF/WEBP）；M3.1-Flash/M3 还支持 `video_url`。
- **流式**：`stream: true`，OpenAI SSE。
- **Anthropic 兼容口（存在，官方确认）**：
  - 国内 `https://api.minimaxi.com/anthropic`（ANTHROPIC_BASE_URL；新域名 `https://api.minimax.cn/anthropic`）
  - 国际 `https://api.minimax.io/anthropic`
  - 支持模型：`MiniMax-M3.1-Flash`、`MiniMax-M3`
  - **M3.1-Flash 强制思考**：传 `thinking: {"type":"disabled"}` 返回 400（错误码 2013）；M3 省略=关、adaptive=开
  - 思考深度：`output_config.effort`（low/medium/high/xhigh/max，默认 max；`none` 返回 400）
  - 多轮必须完整回传 `response.content`（含 thinking 块）以保持思维链
- **CORS**：三个 host 实测均允许浏览器直连。

### Coding Plan / M Plan（附加，R2 深查）
- M Plan（订阅）：Anthropic 通道 `https://api.minimaxi.com/anthropic`（国内）/ `https://api.minimax.io/anthropic`（国际）；Token Plan（国内订阅）走 OpenAI Chat Completions。官方文档有 M Plan 专区与 M Plan MCP（搜索/图片理解工具）。

---

## 3. Moss API

### 身份甄别（任务要求先弄清「Moss API」指谁）
**结论：本任务所指「Moss API」是国内 AI 聚合推理平台 MOSS API（mosi.cn / moss.cn）**，即第三方模型聚合/推理服务平台，不是复旦的大模型。证据链：
- 其文档站 platform.mosi.cn 全站 301 重定向到 **platform.moss.cn**（2026-11 正在进行的品牌/域名迁移，页面标题即「MOSS API」，站点内 CSS 变量仍保留 mosi- 前缀）；官方 sitemap（https://platform.moss.cn/sitemap.xml，166 URL）列出完整文档树与模型页。
- API 域名 `api.mosi.cn` 实测在线：无效 Key 请求 /v1/models 返回 `{"error":{"code":"102111001","type":"permission_error","message":"iam api key auth failed","legacy_code":4030}}`。`api.moss.cn` 目前 404（迁移后 API 域名可能切换，待验证）。
- 其自有/首发模型家族以 moss-* / nex-* 命名（见下）。

**排除的候选**（均与「Moss API」不等同）：
- 复旦 MOSS 大模型（邱锡鹏团队，moss.fastnlp.top）：2023-02 学术内测项目，早已无公开 API（官方回应见潮新闻 2023-02-20 报道）→ 非官方/排除。
- Moss Inference（docs.moss.dev，`https://inference.moss.dev/v1`，Bearer `<project_id>:<project_key>` 冒号拼接鉴权，模型 `moss/fastlane-1`，OpenAI Responses+Chat 兼容）：海外「实时语义检索 + 推理」产品的 private beta，与国内聚合平台同名不同家 → 保留为候选备查（若用户真指这家，配置见 https://docs.moss.dev/docs/inference/openai-compatibility.md）。非官方/待验证其与国内平台关系。

### 官方链接
- 平台/文档（原 platform.mosi.cn，现重定向）：https://platform.moss.cn/（docs/reference、docs/models、docs/getting-started/quickstart）
- API 概览：https://platform.mosi.cn/docs/reference/（重定向至 platform.moss.cn）——官方写明 Base URL `https://api.mosi.cn`、鉴权 `Authorization: Bearer $MOSS_API_KEY`
- 佐证（非官方，2026-11-10/11 第三方报道）：https://www.aipromonow.com/promos/nex-n26-free-moss-api 、https://www.lininn.cn/page/nex-n2-6-free-agent-loop-2026-11

### OpenAI 兼容接入（官方+实测）
- **baseUrl**：`https://api.mosi.cn/v1`（`api.moss.cn` 尚未启用，404；域名迁移完成后可能变更 → 落地时做成可配置项）
- **鉴权**：`Authorization: Bearer $MOSS_API_KEY`（官方 API 概览）
- **协议**：OpenAI Chat Completions（POST /v1/chat/completions）+ OpenAI Responses（POST /v1/responses）+ Anthropic Messages（第三方报道用 x-api-key + anthropic-version 头；官方 Anthropic 路径待验证）。
- **模型 ID**：
  - `nex-n2.6`（别名）/ `nex-n2.6-2026-11-05`（固定版）：321B 开源 agentic 模型，基于 GLM-5.3-Flash 后训练，262K 上下文，文本+图片+视频输入（Chat/Responses 支持 video_url），默认输出 8192 token、最高 131072，请求体上限 10MiB；**2026-11 限时免费 0 积分**（官方活动，结束日未公布）。
  - 自有家族（官方 sitemap 模型页）：`moss-vl-1.0`（视觉理解）、`moss-vl-realtime-1.0`、`moss-live-1.0`、`moss-image-base-1.0`/`moss-image-sft-1.0`、TTS：`moss-tts-1.5-flash`/`moss-tts-1.0-pro`/`moss-ttsd-1.0`/`moss-voice-generator-1.0`、ASR：`moss-transcribe-diarize-pro`（`moss-transcribe-1.0` 2026-11-30 下线）。
- **thinking 参数**：无官方思考开关证据（Nex-N2.6 为推理型 agentic 模型，响应含思考内容；是否支持 thinking 开关/字段口径 → **待验证**）。建议预设**不要发送 thinking 字段**。
- **流式**：支持（官方 endpoint 表与第三方报道均含流式）。
- **CORS**：实测预检 403、无 ACAO → **浏览器不能直连**，ChatBox web 端必须经本地代理/服务端转发。
- **Coding Plan**：未发现订阅制 coding plan 端点（积分制按量付费 + 活动免费）。

---

## 4. StepFun 阶跃星辰

### 官方链接
- 官网：https://www.stepfun.com/；开放平台：https://platform.stepfun.com（国内）/ https://platform.stepfun.ai（国际）
- 文档索引（llms.txt）：https://platform.stepfun.com/docs/llms.txt
- Chat Completions API：https://platform.stepfun.com/docs/zh/api-reference/chat/chat-completion-create.md
- Messages API（Anthropic 兼容）：https://platform.stepfun.com/docs/zh/api-reference/chat/messages-create.md
- 推理模型指南：https://platform.stepfun.com/docs/zh/guides/developer/reasoning.md
- Claude Code 接入：https://platform.stepfun.com/docs/zh/guides/developer/integrations/claude-code.md

### OpenAI 兼容接入（官方确认）
- **baseUrl**：`https://api.stepfun.com/v1`（国内，官方 curl/SDK 示例）；国际 `https://api.stepfun.ai/v1`（platform.stepfun.ai 文档出现；该 API host 预检 404，浏览器直连性待验证）
- **鉴权**：`Authorization: Bearer $STEPFUN_API_KEY`（控制台「密钥管理」创建）
- **当前模型（2026-11 官方模型列表/文档）**：
  - `step-5-preview`：旗舰推理模型，1M tokens 上下文，原生文本+图片+视频输入（当前默认推荐）
  - `step-3.7-flash`：高速多模态推理，图片/视频理解，三档推理强度
  - `step-3.5-flash`：开源 MoE（196B 总参/11B 激活）
  - `step-3.5-flash-2603`：变体，仅兼容 low/high 两档
  - `step-router-v1`：智能路由，**仅 Step Plan 通道**可用
  - ⚠️ 任务里提到的 **step-2 / step-3 未出现在当前模型列表**（llms.txt 与模型页均无），应有专门下线迁移页（guides/models/deprecations.md，未逐条核实）→ 视为已下线/不可预设，**待验证**。
- **thinking 参数（口径与豆包/MiniMax 不同）**：**没有 thinking 开关字段**；推理模型默认思考，用 `reasoning_effort: "low" | "medium" | "high"` 控制深度（Step 服务端会把 xhigh/max 映射为 high）。思维链字段：默认 `reasoning`，同时返回 DeepSeek 兼容 `reasoning_content`（内容一致）；`reasoning_format: "general" | "deepseek-style"` 可切换口径。**不要向 StepFun 发送 thinking: {...}**。
- **图片输入**：`image_url`（URL 或 base64，jpg/jpeg/png/webp/静态 gif，`detail: low|high`）；`video_url`（mp4 <128M）；`input_audio`（base64 mp3/wav）。
- **流式**：`stream: true`，OpenAI SSE，delta.reasoning / delta.reasoning_content。
- **Anthropic 兼容口（存在，官方确认）**：Messages API POST `https://api.stepfun.com/v1/messages`（SDK/Claude Code 配 `ANTHROPIC_BASE_URL=https://api.stepfun.com`，自动追加 /v1/messages）；思考深度用 `output_config.effort: low|medium|high`；图片块支持 URL/base64。
- **CORS**：api.stepfun.com 实测 `ACAO: *` → 浏览器可直连。

### Coding Plan / Step Plan（附加，R2 深查）
- Step Plan（订阅制）：OpenAI 通道 `https://api.stepfun.com/step_plan/v1`；Anthropic 通道 `https://api.stepfun.com/step_plan`。模型同开放平台（step-5-preview / step-3.7-flash / step-3.5-flash-2603 / step-3.5-flash / step-router-v1），计费折算为 Step Plan Credit；step-router-v1 通道下不支持图像/文档输入、output_config.effort 被忽略。

---

## 5. 可直接抄进 OPENAI_PRESETS 的配置表

| name | baseUrl | model | 备注 |
| --- | --- | --- | --- |
| Doubao (Volcengine Ark) | `https://ark.cn-beijing.volces.com/api/v3` | `doubao-seed-2-1-pro-260915` | 预置接入点直用 Model ID；轻量可用 `doubao-seed-2-0-mini` |
| MiniMax (CN) | `https://api.minimaxi.com/v1` | `MiniMax-M3.1-Flash` | 国内站；M2.x 已下线勿用 |
| MiniMax (Intl) | `https://api.minimax.io/v1` | `MiniMax-M3.1-Flash` | 国际站 |
| MOSS API | `https://api.mosi.cn/v1` | `nex-n2.6` | ❗无 CORS，web 端需代理；域名迁移中，预留可改 |
| StepFun | `https://api.stepfun.com/v1` | `step-5-preview` | `step-3.7-flash` 为高速多模态备选 |

（Anthropic 兼容口速记：方舟 `https://ark.cn-beijing.volces.com/api/compatible`；MiniMax `https://api.minimaxi.com/anthropic`；StepFun `https://api.stepfun.com`；MOSS API 待验证。）

---

## 6. 思考参数按 baseUrl host 映射建议

OpenAI Chat Completions 协议（请求体字段）：

| host 片段 | 请求体参数 | 说明 |
| --- | --- | --- |
| `ark.cn-beijing.volces.com`（含 /api/v3 与 /api/coding/v3） | `"thinking": {"type":"enabled"\|"disabled"}` | enabled/disabled 二值；省略=模型默认。Responses API 用 reasoning_effort |
| `api.minimaxi.com` / `api.minimax.cn` / `api.minimax.io`（/v1） | `"thinking": {"type":"adaptive"}`（可省略）+ `"reasoning_effort":"low"\|"medium"\|"high"\|"xhigh"\|"max"` | M3.1-Flash 默认开思考、默认 max；无 disabled（关思考不可用） |
| `api.stepfun.com`（/v1、/step_plan/v1） | `"reasoning_effort":"low"\|"medium"\|"high"`；可加 `"reasoning_format":"deepseek-style"` | **不要发 thinking 字段**；xhigh/max 会被映射为 high |
| `api.mosi.cn`（/v1） | 无（待验证） | 无官方思考开关证据，建议不发 thinking 字段 |
| `ark.ap-southeast.volces.com` | 同 ark.cn-beijing（推断） | host 官方性待验证 |

Anthropic Messages 协议：

| host 片段 | 参数 | 说明 |
| --- | --- | --- |
| `ark.cn-beijing.volces.com/api/compatible`（及 /api/coding） | Anthropic 标准 thinking 对象（待验证细节） | Messages API 详情见方舟文档 messages-api 页，未逐条核实 |
| `api.minimaxi.com/anthropic`（及 io/cn 域） | `thinking: {"type":"adaptive"}`（M3.1-Flash 禁止 disabled→400）+ `output_config.effort` | thinking 块必须完整回传 |
| `api.stepfun.com`（及 /step_plan） | `output_config.effort: "low"\|"medium"\|"high"` | 无 thinking 开关 |
| `api.mosi.cn` | 待验证 | 第三方称支持 Anthropic Messages（x-api-key） |

---

## 7. 未决事项 / 待验证清单
1. MOSS API：Anthropic 兼容具体路径与鉴权头；域名迁移后 API host 是否切换为 api.moss.cn；Nex-N2.6 是否有思考开关。
2. StepFun：step-2/step-3 的下线公告细节（guides/models/deprecations.md）；api.stepfun.ai 的 CORS。
3. 方舟：Anthropic 兼容口（/api/compatible）下 thinking 的具体字段口径（Messages API 参考页未展开）。
4. 方舟国际站（BytePlus ModelArk）baseUrl 官方出处。
5. MiniMax `api.minimax.cn` 与 `api.minimaxi.com` 的长期关系（新域名 vs 旧域名）。

## 8. 主要引用（官方）
- Ark：compatible-with-openai-sdk / deep-thinking / online-inference-standard / ai-tools-other-tools / coding-plan-personal-ai-other-tools / image-understanding（ark.volcengine.com，页尾加 .md）
- MiniMax：text-chat-openai / text-anthropic-api / faq-models（platform.minimax.io、platform.minimax.cn、platform.minimaxi.com/docs/llms.txt）
- MOSS API：platform.moss.cn（原 platform.mosi.cn）/sitemap.xml、/docs/reference/、/docs/models；aipromonow/lininn 报道（非官方）
- StepFun：chat-completion-create / messages-create / reasoning / integrations/claude-code（platform.stepfun.com/docs）
- CORS 数据：本机实测（Node fetch OPTIONS，2026-11-21）
