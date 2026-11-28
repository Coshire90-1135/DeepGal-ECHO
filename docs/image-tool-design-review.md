# E.C.H.O. 生图工具调用方案 · 可行性审阅与实现记录

> 审阅对象：桌面 `ECHO生图工具调用设计方案.md`（2026-11-28）
> 审阅方式：逐条对照 `D:\DSHf\ChatBox` 源码 + 真实浏览器假供应商 E2E（OpenAI / Anthropic / DeepSeek 官方三路）
> 结论：**方向可行，原方案的核心判断（工具执行侧已具备、历史必须扁平化、标签是安全网）成立；但“下游零改”“UI 零改”“DeepSeek 加一项即可”“tool_choice 可强制”四处与代码/协议现状不符，已按实际实现修正。**

---

## 一、结论先行

| 判断 | 原报告 | 实际 |
|---|---|---|
| 生图执行侧是否已完备 | 完备，一行不用改 | **基本完备但不完全**：`generateImage` 只收单参考图、只认 OpenAI `data[]` 响应、SiliconFlow 走错端点；已补齐多参考图、`images[]`、SiliconFlow JSON 分支 |
| 缺的是聊天侧工具管道 | 是 | **是**，且比报告估计多：类型、解析、适配器、执行循环、降级、持久化都要动 |
| 工具块可“下游零改” | 是 | **否**：`ReplyBlock` 不含 tool_use、`applyEvent` 主动丢弃并关续写、`parseEvent` 丢 `input_json_delta`、OpenAI/Anthropic 适配器不会序列化工具轮 |
| 历史扁平化是最重要一条 | 是 | **完全正确**，已作为硬约束实现并用 E2E 断言 |
| 标签协议是安全网 | 是 | **原方案有逻辑漏洞**：工具模式“绝对不注入标签教学”，模型没被教过标签，兜底不会发生。已改成运行时显式回退并补注入标签教学 |
| `tool_choice` 可强制 | 是 | **不普适**：DeepSeek 思考模式/部分模型明确 400；已做“去 tool_choice → 去 tools 换标签”两级降级 |
| UI 一行不用改 | 是 | **否**：Gal 舞台的 composer 是 vendor 自带一套，ChatInput 的按钮不会出现在舞台；已给两套输入区都加按钮 |
| APK 只能禁用 | 是 | **可避免**：CapacitorHttp 原生通道可绕 WebView CORS；已实现 APK `images` 协议（`responses` 仍不支持） |
| SiliconFlow 可直接用 | 暗示兼容 | **否**：多图要 `/images/generations` + `image/image2/image3` JSON，响应是 `images[]` 而非 `data[]`；已单独分支 |

---

## 二、逐条核对（原报告 §二 / §三 / §九）

### 1. “生图执行侧已经全完备” — 不准确

原报告列的 `imageGen.ts` 能力（两协议、回退、b64、180s、监控）属实，但：

- 公开入口 `generateImage` 只接受 `referenceImage` 单图；内部 `GenerateParams.referenceImages` 虽已是数组，但没有暴露。
- `toOpenAIMessages` 只处理文本/图片，不认 `tool_use` / `tool_result`；不补就发不出工具轮。
- `toAnthropicMessages` 会把 assistant 压成纯文本、丢弃工具块；不补 Anthropic 路线直接断。
- `parseEvent.readDelta` 没有 `input_json_delta`；Anthropic/DeepSeek 的工具参数永远拼不出来。
- `applyEvent` 对 `tool_use` 返回 null 并把 `prefix` 置 false；即使解析出来也不会进回复，且会误伤续写。
- `CreateMessageRequest.tools` 只允许两个 DeepSeek 服务端工具，没有客户端工具位置。

这些都在 v1.2.2 补齐，见 `src/services/api/types.ts`、`parseEvent.ts`、`reply.ts`、`providers/openai.ts`、`providers/anthropic.ts`、`providers/service.ts`。

### 2. 流式拼接的四个坑 — 判断正确，已按最保守方式实现

- `delta.tool_calls` 按 `index` 分组；
- `function.arguments` 字符串累加；
- 后续分片 `id/name` 为空不覆盖；
- `finish_reason === "tool_calls"` 映射 `stop_reason: "tool_use"`。

实现上 OpenAI 适配器在流末把完整参数原子产出为 `tool_use` 块（input 已是对象），避免把半截 JSON 写进 UI/库；Anthropic/DeepSeek 原生流则消费 `content_block_start + input_json_delta`，由 store 的 `pendingTools` 累加器拼完整。两条路径共用同一个执行循环。

### 3. “历史重放是最大的坑” — 正确，且比报告更严格

报告说“落盘时扁平化”。实际还多两个约束：

- 工具轮消息只存在于 `streamReply` 的局部变量 `toolMessages`，从不写 session；
- 最终落盘一条 assistant 消息 = 正文 + `galImage` 块；下一轮 `toRequestMessages` 从库里重建，天然不含 tool_calls/tool。

E2E 断言：最终会话消息角色只有 `user/assistant`，且第二轮请求中的 `tool_calls + role:tool` 只出现在本轮临时消息里。重新加载/切分支/编辑/删除都不会留下残缺工具对。

### 4. “DeepSeek 官方路线只需加一项 tools” — 不准确，但改动不大

需要同时：

- `CreateMessageRequest.tools` 允许客户端工具（无 `type` 字段）；
- `tool_choice` 类型与映射（`auto/none/any/tool`）；
- 思考模式下不能发 `required`/指定工具（会 400），由 store + service 双重降级；
- `parseEvent` 支持 `input_json_delta`；
- 工具结果必须以 `tool_result` 块放在 user 内容最前（Anthropic 协议要求）。

E2E 已用 CDP 拦截 `api.deepseek.com/anthropic/v1/messages` 验证请求形状与两轮闭环（18/18）。

### 5. “tool_choice 强制必须调用” — 不能当硬保证

DeepSeek 文档/社区 issue 明确：思考模式不支持 `required` 和指定具体工具；部分代理也不认。实现为：

1. 用户 `[draw_pic]` 且非思考 → 发指定工具；
2. 400 且报错像 `tool_choice` → 只摘 `tool_choice` 重试；
3. 仍 400 / 报错像整个 `tools` 不被支持 → 换标签方言，补注入标签教学后重发；
4. 用户强制画图但模型一次工具都没调（中转站静默剥工具）→ 同样降级标签重发一次。

### 6. “标签协议是安全网” — 原方案自相矛盾，已修正

“工具模式绝对不注入标签教学”与“标签协议兜底”不能同时成立：模型没被教过 `[picture_prompt]`，被剥工具后不会突然会写。现在的安全网是**显式状态机**：

```
工具成功 → 执行 → 回 tool_result → 收尾
工具 400 / 静默失效 → imageDialect = 'tag' → 重建 system（含标签教学 + 强制画图指令）→ 重发
```

E2E 两种失败模式都覆盖：`MODE=reject`（400）15/15、`MODE=silent`（返回 200 但无 tool_calls）15/15。

### 7. “UI 一行不用改” — 不成立

渲染层（`GalImageView` / `galImage` 块 / Lightbox）确实不用改；但**触发入口**必须改：

- ChatInput 画图按钮（欢迎页/Gal 语境；经典纯聊天 gate 隐藏）；
- Gal 舞台 composer 的“画图”按钮（vendor `galStage.js`，Shadow DOM，普通 ChatInput 不在场）；
- 设置区：生图方式（auto/tool/tag）、模型自主开关、供应商“支持工具调用”开关。

已全部实现，并验证舞台按钮会插入 `[draw_pic]`。

### 8. “APK 只能禁用” — 可避免，已实现 images 协议

APK 的 WebView fetch 受 CORS 限制，但 `CapacitorHttp` 由 Java 执行，附件上传早已用同一套 multipart 桥接。v1.2.2：

- `imageNative.ts`：JSON POST / multipart POST / GET 二进制；
- `generateImage` 在原生平台走 images 协议；
- `responses` 依赖 SSE 流式收图，原生通道不支持，显式报错（设置页有提示）。

未在真机验证（当前 `adb devices` 为空），但 TypeScript/构建通过，路径与已有 Files 上传同构。**这是本方案相对原报告最大的增量，需要在真机上补一次冒烟。**

### 9. 参考图装配 — 原方案规则清楚，但有两个产品问题

原方案：附件全自动 + 模型选 `emotion_key`，不选键就不碰 persona。实现时做了两个收敛：

- **不选键且没有用户附件时，回退主立绘**：否则大多数模型会漏 `emotion_key`，角色一致性直接崩；有用户附件时不掺 persona，避免把用户照片与角色立绘混淆。
- **上限 4 张**（用户附件优先，persona 其次），单张 12MB；超过静默跳过，防止 multipart 拖垮整轮。

### 10. SiliconFlow / 多图后端 — 原报告只提示，实际必须分叉

- SiliconFlow 图生图：`/v1/images/generations` JSON，多图字段 `image/image2/image3`（最多 3 张），响应 `images[]`（item 多为 `url`）；
- OpenAI 官方多图：`/v1/images/edits` multipart，多图用重复 `image[]` 部件（单图 `image`）；
- 其余兼容网关：重复 `image` multipart。

已实现上述三分支；E2E 用假 SiliconFlow 验证 JSON 字段与 `images[]` + URL 拉图（17/17）。

---

## 三、实现后的完整数据流

```
用户 [draw_pic] / 🎨 / 模型自主
  → store 选方言（auto：供应商支持 tools 就用工具，否则标签）
  → 工具模式：system 只放画风+能力提示；tools=[generate_image]；用户强制时 tool_choice
  → 模型流：正文 + tool_calls（OpenAI）或 tool_use + input_json_delta（Anthropic/DeepSeek）
  → store 累加参数 → 执行：
       参考图 = 本条消息图片附件 + persona.emotions[emotion_key]（或主立绘）
       generateImage → Blob → genImages → galImage 块 generating→done
  → 回 role:tool / tool_result（只回文字，不回图片）
  → 再请求（工具方言最多 2 张；超限回 error tool_result 并摘工具）
  → 收尾正文追加到同一条 assistant
  → 落盘：一条普通消息（正文 + galImage），绝不含 tool_calls/tool
  → 好感度/记忆照旧结算（工具轮跳过格式重发，避免二次生图/清掉图片块）
```

---

## 四、测试矩阵（2026-11-28）

| 场景 | 结果 |
|---|---|
| OpenAI 兼容 + 工具轮 + 用户附件 + persona 差分 | 17/17 |
| Anthropic 兼容（`tool_use` + `input_json_delta` + `tool_result`） | 18/18 |
| DeepSeek 官方 anthropic 端点（CDP 拦截） | 18/18 |
| SiliconFlow `images` JSON + `images[]` URL 响应 | 17/17 |
| 工具 400 → 标签降级 | 15/15 |
| 工具静默失效 → 标签降级 | 15/15 |
| 既有全量 Web 回归 | 124/124（页面无未捕获异常） |

关键断言：

- 第一轮请求 `tools[].function.name === 'generate_image'`（OpenAI）/ `name === 'generate_image'`（Anthropic/DeepSeek）；
- 工具模式 system **不含** `picture_prompt`；
- 生图请求 multipart 参考图数 = 用户 1 + persona 1 = 2；
- 第二轮请求含配对 `tool_calls/role:tool` 或 `tool_use/tool_result`；
- 最终库消息只有 user/assistant，`galImage.status === 'done'`，好感度按最终标签结算；
- 用户消息 `drawRequested === true`，正文无 `[draw_pic]`。

---

## 五、独立审查后的修复（第二轮）

独立 reviewer 在 E2E 全绿后仍找出 4 个 P1/若干 P2，均已修复并复测；最终冻结基线
2026-11-28T20:44:48+08:00，tester 复跑 **363/363 PASS，0 FAIL**。

| 发现 | 修复 |
|---|---|
| P1-1 用户强制画图时 `tool_choice` 跨轮保留 → 一次点击两张/双倍计费 | `forceImageTool` 只在首轮下发；首轮执行后置 false。新增 force 回归 11/11（首轮有 tool_choice、第二轮无、只 1 张） |
| P1-2 Anthropic 扩展思考下工具轮漏 thinking → 第二轮 400 | 本 pass 的 signed thinking（含空正文、`redacted_thinking`）按 thinking→text→tool_use 顺序回传；`toAnthropicMessages` 保序。thinking 回归 14/14 |
| P1-3 已打 APK 与源码不一致 | 重新 `pnpm build` + `cap copy` + `assembleRelease/Debug`；APK 内 JS 与 dist 哈希一致 |
| P1-4 工具 400 识别词太窄，降级不触发/每轮 400 | 扩词（not permitted / extra inputs / additional properties 等）；400 拒绝后本进程记住该 provider 直接走标签（silent 不永久标记） |
| P1-5 换回合预算后，持续坏参数可无限“请求→错误 tool_result→再请求” | 新增 `MAX_IMAGE_TOOL_ROUNDS=2` 硬轮数；tester 持续坏参数实测总 chat=3、工具轮=2、图片=0，有界 |
| P2 单回合上限按成功张数而非发起数 | `imageAttempts` 跨工具轮累计，预算 2；第 3 个调用回 limit tool_result |
| P2 降级清块吞掉已生成图/续写前文 | 只清本轮 `lastPassStart` 之后块；保留 galImage/前文；已有图时不再跑标签结算 |
| P2 续写也注入生图工具 | `!request.prefix` 门控；续写不带 tools/tool_choice/生图 system 段 |
| P2 OpenAI flush 尾部事件未产出 | 在 close/finish 前补 `events.splice` 产出 |
| P2 APK 原生生图不可取消 | `raceAbort` 包三处 CapacitorHttp，停止后 JS 立即收尾 |
| P2 经典聊天 🎨 死按钮 / 舞台渠道未配齐也显示 | 两处都 gate `galgameView + imageGenEnabled + baseUrl + model` |
| P2 SiliconFlow 文生图仍发 OpenAI 字段 | 无参考图也走 SF JSON（无 response_format、image_size），且 SF 不回退 responses |
| P2 编辑纯空格消息被放过 | 无标记时按 trim 判空 |
| P2 DeepSeek `tool_choice:'none'` 形状错 | 改 `{type:'none'}`（当前 store 不发 none，属潜伏修正） |
| P2 reference/ 60MB 未忽略 | `.gitignore` 加 `reference/` |

仍保留的非阻塞项：

- `toolRejectedProviders` 是进程内标记；用户改好网关后需刷新页面才恢复工具方言（避免每轮 400 的代价）。
- 续写 prefill 只带 thinking、不带 `redacted_thinking`（极窄场景，需真实 Anthropic 实测）。
- P2-11 监控/提示词审计只记工具轮最后一次请求；不影响功能，排障信息略少。
- SiliconFlow 文生图返回 URL 时网页端拉图可能受 CDN CORS 影响；APK 原生通道无此问题，真实 Key 需冒烟。

---

## 六、仍未验证 / 已知边界

1. **真机 APK**：当前无 adb 设备；原生 multipart/JSON 只做了类型与构建检查，需在卓易通真机冒烟一次（生图接口是否允许明文 HTTP、CapacitorHttp 读超时、multipart 字段名）。
2. **真实供应商**：三路聊天端点均为协议级假供应商；真实 DeepSeek/Anthropic/OpenAI 的 `tool_choice` 差异仍需各打一发。
3. **OpenAI 官方多图 `image[]`**：按官方多图约定实现，未用真实 Key 验证；若网关只认重复 `image`，需再加开关。
4. **SiliconFlow**：不同模型对 `image_size`/多图字段支持不一；Qwen-Image-Edit 不支持尺寸，已按文档不传 `size`，但真实响应仍需一发。
5. **中转站静默剥工具**：只在“用户强制画图”时自动降级；模型自主模式被静默剥工具不会强行二次请求（避免每轮多烧一次）。
6. **格式重发**：工具轮之后跳过，避免清掉 galImage 块/二次生图；若模型收尾漏 `[emotion]/[affection]`，本轮不补标签（图片优先）。
7. **成本**：工具方言单回合最多 2 张、最多 2 轮工具；标签方言沿用旧行为（按标签对逐张）。没有按供应商单独限流。
8. **APK `responses` 协议**：不支持，设置页已注明；`auto` 在 APK 上只走 images。

---

## 七、上线建议

- 保留“测试版”标签；默认生图方式 `auto`，默认允许模型自主（与旧版标签行为一致）。
- 给用户一句明确提示：**工具模式在支持 tools 的供应商上更省 token、更可控；不支持时自动退标签，不会把整轮打死。**
- 真机冒烟顺序：APK 设置里选 images 协议 → 用 SiliconFlow 单图/双图 → 看 `galImage` 是否 done；再试工具模式 + DeepSeek 官方/中转站。
- 若真实 OpenAI 多图失败，优先加“multipart 字段风格”设置，而不是回退单图。

---

## 八、v1.2.3 真实渠道复盘（2026-11-28）

v1.2.2 交付后拿真实 Mosi（MOSS）渠道冒烟，暴露了假供应商测不出的三件事：

1. **`response_format` 不是所有网关都收 b64_json**：`moss-image-sft-1.0` 只收
   `url`，传 b64 回 400；此前 auto 会误判成协议不支持、回退不存在的 responses，
   最终错误串成 `response_format must be url（回退 responses 亦失败：stream must be false）`。
   修复：Mosi 直接走 url；通用渠道保留 b64→url→不传的 400 重试；Mosi 不再回退 responses。
2. **URL 形态的图也可能被 CDN 拦**：`img.mosi.cn` 没 CORS 问题（ACAO *），但 OSS
   开了 Referer ACL，浏览器带来源页 403 `denied by Referer ACL`。修复：图片 GET
   用 `referrerPolicy:'no-referrer'`——这是 v1.2.2「强制 b64 绕 CORS」之外漏掉的另一种拦截。
3. **参考图不是所有生图模型都收**：`moss-image-sft-1.0` 只有文生图，`/images/edits` 404，
   generations 带 image 字段也 400。v1.2.2「用户附件全自动进参考图」在这类模型上
   每轮先失败一次再降级，用户观感是「画图坏了」。修复：参考图改为每轮显式开关默认关；
   Mosi 能力判定直接丢弃参考图并标注；支持 edits 的渠道保持原多图行为。

同时把工具模式的 system prompt 重写为真正的「工具调用教学」：何时调用、prompt 由模型
自己写、工具模式绝不混标签、成功后不复述/不重复调用；并停止在工具模式给最终 prompt
追加固定 appearance 后缀。真实 Mosi E2E 23/23、本地回归 182/182，详见
[release-v1.2.3.md](./release-v1.2.3.md)。
