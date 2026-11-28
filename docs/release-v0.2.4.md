# v0.2.4 变更说明（2026-11-21）

> 本次只动 **web 端（src/ 与三线共用的静态服务器）**：`pnpm build` 的 dist/ 同时供
> dev / 本地构建版（:8091）/ Electron / APK 使用，因此改动在四条运行线上同源生效；
> 与运行环境有关的差异（CORS 转发、APK 不支持代理）在正文里单独标注。

## 一、为什么模型「不输出 memo 等标签」——用户问题的最终结论

用户怀疑「提示词没有落实」。核查结论：**提示词确实每回合都在发**，但记忆暗号这条链路
有三处独立缺口，其中一处是真 bug：

### 1. 真 bug：记忆暗号结算拿「已剥标签的文本」二次解析 → 写了的暗号全部静默丢失

- 引入提交：`5e8c52e1`（全仓审计 33 项，2026-11-20）。
- 现场：`src/services/chat/store.ts` 的 `settleGalMemory` 先 `sanitizeGalText(text)`
  得到 `parsed`，其中 `parsed.text` 是**已经剥掉 `[memory:save]` 的干净正文**；
  随后却调用 `settleMemoryActions(parsed.text, …)`，而该函数内部会再跑一遍
  `extractMemoryActions` —— 干净正文里当然解析不到暗号 → 动作列表恒空 →
  `applyMemoryActions` 从未执行。
- 影响：自 2026-11-20 起，**任何模型写出的 `[memory:save]`/`[memory:del]` 都不会入库**；
  显示层又会剥掉标签，用户在舞台上既看不到标签、也等不到「已记忆一个场景」通知，
  自然会得出「模型一直不输出 memo 标签」的结论。表情/好感度结算不受影响
  （它们直接读 `parsed.affection / parsed.emotions`，不需要二次解析）。
- 修法：`src/services/gal/memoryStore.ts` 新增 `settleMemoryActionList(actions, char)`
  直接入库「已解析出的动作」；`store.ts` 改调它，并在注释里写明「不得拿清洗后文本二次解析」。
  保留旧 `settleMemoryActions(rawText, char)` 作为入口兼容。

### 2. 结构性缺口：记忆协议没有「近因强化」

- 修复前：`[memory:save]` 协议只在 system prompt 中段出现一次；表情/好感度则同时有
  「system 末尾自检」+「每轮 user 消息末尾提醒」两条通道。弱模型把 system 当背景板，
  整轮想不起要记。
- 修复：`src/services/gal/protocol.ts` 新增 `MEMORY_REMINDER` / `MEMORY_MEMO_FORCED_LINE`
  / `buildMemoryReminder()`：
  - system prompt 最后一块追加【记忆自检】（仅在记忆协议存在时）；
  - 每轮最后一条 user 消息末尾再贴一次（`store.ts` 的 `appendGalFormatReminder` 复用）；
  - 用户消息含 `[memo]`（全角 ［memo］ 也算）时，追加强制行
    「（本条消息含强制标记 [memo]：本轮必须输出一条 [memory:save|名字|内容]。）」。
- 文案：`src/services/gal/memory.ts` 重写 `MEMORY_PROTOCOL_PROMPT`
  ——明说「给程序解析的控制指令，不是台词」、给位置（独占一行、好感度标签之前）、
  加「每轮发送前自检一次：这一轮有没有值得跨对话记住的事」。

### 3. 结构性缺口：上下文里从来看不到自己写过的记忆样例

- 修复前：历史 assistant 正文最近 3 轮保留 `[emotion:…]`/`[affection+X]` 样例，
  但**记忆暗号任何轮次都被剥光**——模型无从模仿。
- 修复：`src/services/chat/reply.ts` 最近 `HISTORY_MEMORY_TAG_ROUNDS=2` 轮保留
  **压缩后的**记忆暗号样例（`memory.ts` 的 `compactMemoryTags`，内容截 32 字 + 省略号，
  不会把 200 字长内容灌回上下文）；续写前缀同样保留。

### 4. 缺标签不再只靠「模型自觉」：`[memo]` 强制轮加入自动重发

- `src/services/chat/store.ts` 的缺标签判据由「表情/好感度」扩展为
  `inspectMissingFormatTags` 三类（emotion / affection / memory）：
  用户消息带 `[memo]` 且回复里没有 save 动作 → 与表情/好感度缺标签同一套重发链路
  （前置「请按照格式回复：」，最多 2 次，替换本轮回答），重发请求里强制行会再贴一次。
- 不变式：**没有 `[memo]` 的普通回合不会因「没记东西」被重发**（避免每轮逼模型写记忆）。
- 监控台埋点 detail 会写清缺的类别：`标签缺失(emotion/memory)→按格式重发`。

### 5. 「提示词到底发没发」现在可以自证

- `src/services/promptAudit.ts` / `src/components/settings/PromptSection.tsx`：
  实际发送记录的 `tagsExpected/tagsPresent` 增加 `memory` 与 `memoRequested`；
  面板展开后能看到「记忆 ✓/✗」和「memo 强制」徽标。
- 提示词覆盖层新增可编辑键 `memoryReminder`（监控台 → 提示词 →「记忆自检」），
  旧默认迁移表升到 v3（`promptOverrides.ts` 的 `LEGACY_DEFAULT_PROMPTS_V3`），
  用户若原样保存过上一版记忆协议默认文本，会一次性清掉、吃上新文案。

## 二、新增供应商与各大厂商 Coding Plan 兼容

### 1. 新增 OpenAI 兼容供应商预设（设置 → 模型 → 新增供应商 → 预设）

| 供应商 | Base URL | 默认模型 | 备注 |
| --- | --- | --- | --- |
| 豆包（火山方舟 Ark） | `https://ark.cn-beijing.volces.com/api/v3` | `doubao-seed-2-1-pro-260915` | 模型 ID 或自建接入点 `ep-xxx`；思考 `thinking.type`；CORS 允许浏览器直连 |
| MiniMax（国内/国际） | `https://api.minimaxi.com/v1` / `https://api.minimax.io/v1` | `MiniMax-M3.1-Flash` | 强制思考不可关（传 disabled 会 400）；思考深度 `reasoning_effort`；CORS 允许直连 |
| StepFun 阶跃星辰 | `https://api.stepfun.com/v1` | `step-5-preview` | 没有 thinking 开关，只有 `reasoning_effort`；CORS 允许直连 |
| MOSS API（国内聚合） | `https://api.mosi.cn/v1` | `nex-n2.6` | **无 CORS，网页端需经本地转发代理**；域名迁移中（api.moss.cn 待启用） |
| Moss Inference（海外，同名不同家备查） | `https://inference.moss.dev/v1` | `moss/fastlane-1` | API Key 填「项目ID:密钥」 |
| MiniMax（国际） | `https://api.minimax.io/v1` | `MiniMax-M3.1-Flash` | 与国内同口径 |

思考参数自动映射：`providers/types.ts` 的 `autoThinkingParamsFor` 新增
MiniMax / StepFun / MOSS 口径（识别不出的 host 依旧不发字段，可用设置里的
「思考参数（高级）」JSON 覆盖；OpenAI 适配器保留 400 去参数重试兜底）。

### 2. 自定义 Anthropic 兼容供应商（Coding Plan 通道）

新增供应商类型 `kind: 'anthropic'`（`src/services/api/providers/anthropic.ts`）：
把各家 Claude Code 订阅套餐的 Anthropic Messages 兼容端点当普通文字供应商使用。

- Base URL 口径：直接粘贴官方 `ANTHROPIC_BASE_URL` 原文，程序补协议后缀
  （已以 `/v1` 结尾只补 `/messages`，已是 `…/messages` 原样用）。
- 鉴权：同时发 `x-api-key` 与 `Authorization: Bearer`（各家 clone 只认其一），
  并恒发 `anthropic-version: 2023-06-01`（千帆官方要求，其余容忍）。
- 请求体：补 `max_tokens`（Anthropic 必填），`system` 顶层，`latest_reminder`
  折进 system 的【环境】说明；`thinking` 与「思考参数（高级）」JSON 按可选字段发，
  400 时按「去思考 → 去自定义参数 + 降 max_tokens」三级降级重试。
- 附件：`file_id`（DeepSeek Files API 专属）丢弃；首话主立绘走内联 base64 图片块。
- Key 校验：`GET {base}/v1/models`（退 `/models`），404/405 视为「该端点不提供
  models 列表」按连通处理——多数 Claude Code 兼容口没有 /models。
- 错误体解析兼容三类：Anthropic `{type,error}`、DashScope/千帆 `{error:{code,message}}`、
  智谱旧风格 `{code,msg}`（含 HTTP 200 带错误体的情况）。

内置 Coding Plan 预设（`CODING_PLAN_PRESETS`，均为 Anthropic 兼容口）：

| 预设 | Base URL | 默认模型 |
| --- | --- | --- |
| 智谱 GLM Coding Plan | `https://open.bigmodel.cn/api/anthropic` | `glm-5.3` |
| Kimi For Coding（开放平台） | `https://api.moonshot.cn/anthropic` | `kimi-k3[1m]` |
| MiniMax M Plan / Token Plan | `https://api.minimaxi.com/anthropic` | `MiniMax-M3.1-Flash[1m]` |
| Qwen Coding Plan（阿里云百炼） | `https://coding.dashscope.aliyuncs.com/apps/anthropic` | `auto` |
| 百度千帆 Token Plan（Coding Plan 已停售） | `https://qianfan.baidubce.com/anthropic/tokenplan/personal` | `deepseek-v3.2` |
| 商汤 SenseNova Token Plan | `https://token.sensenova.cn` | `sensenova-6.8-flash-lite` |
| StepFun Step Plan | `https://api.stepfun.com/step_plan` | `step-5-preview` |
| 豆包 Coding Plan（火山方舟） | `https://ark.cn-beijing.volces.com/api/coding` | `ark-code-latest` |

## 三、CORS 现实与本地转发代理（本次为「网页端」补的关键基础设施）

调研实测（2026-11-21）：六家 Coding Plan 里**只有商汤**返回
`Access-Control-Allow-Origin: *`；智谱 / Kimi / MiniMax / 阿里 / 千帆全都不带 CORS 头，
而本应用没有后端，浏览器直连必被拦。因此新增**同源本地转发代理**：

- `electron/proxy.cjs`（新增，三线共用实现）：`/__echo_proxy?url=<encoded>`，
  GET/POST 转发、SSE 逐块回传、上游超时 10 分钟、body 上限 32MB、目标只允许 http(s)。
- 服务器接入：`rspack.config.ts`（dev server `setupMiddlewares`）、
  `scripts/serve-dist.mjs`（本地构建版）、`electron/main.cjs`（内嵌静态服务）。
- 客户端：`src/services/api/networkProxy.ts` —— 启动惰性探测
  （`GET /__echo_proxy?ping=1` 返回 `{ok:true,transport:'echo-proxy'}`），
  命中则 `proxyFetch` 走同源代理，未命中（file://、APK、外部静态托管）退化为直连。
- 安全：Origin 必须本机；`x-echo-proxy: 1` 自定义头闸门（跨站要带它必须先过预检，
  预检被 Origin 校验挡下）；`ECHO_DISABLE_PROXY=1` 可整体关闭。
- 只给「文字模型请求 + 连通性校验」走代理；DeepSeek 文件上传、生图、检索维持直连。
- 实测：SSE 首包 5~7ms；转发的请求能在真实上游拿到 401/错误体（说明链路通）。

## 四、验证证据（本机实测，2026-11-21）

| 验证 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `pnpm run type` | 通过（exit 0） |
| 生产构建 | `pnpm run build` | 通过（dist/ 重建） |
| 浏览器 E2E（含新增用例） | `node D:\DSHf\_e2e\run.mjs` | **60 passed / 0 failed**（原 40 条回归 + 20 条本轮新增：记忆协议/自检双通道、记忆结算入库、历史压缩样例、Anthropic 通道 URL/鉴权头/版本头/max_tokens/system/无 latest_reminder/流式渲染、设置页「接口类型 + 新供应商/Coding Plan 预设」UI） |
| 本轮专项验收（真浏览器） | `node D:\DSHf\_e2e\lead-check.mjs` | **27 passed / 0 failed**：记忆自检双通道、[memo] 3 请求重发、记忆入库、普通回合不逼记、下一轮历史压缩样例、Anthropic 通道（URL/头/max_tokens/system/无 latest_reminder/流式渲染/记忆入库） |
| 代理自测 | `node D:\DSHf\_e2e\proxy-quickcheck.mjs` | **13/13**：ping、GET/POST 转发、SSE 首包 5ms、上游错误透传、file:// 拒绝、缺 url 400、Origin 403、缺自定义头 403、ECHO_DISABLE_PROXY |
| 预览服务器代理 | `node D:\DSHf\_e2e\preview-proxy-check.mjs` | ping/转发/SSE/静态资源全通 |
| dev server 代理 | curl `http://127.0.0.1:8090/__echo_proxy?ping=1` | 返回 `{"ok":true,"transport":"echo-proxy"}`；转发到火山方舟得到真实 401 错误体 |

## 五、调研报告（docs/research/）

- `docs/research/providers-new.md` —— 豆包 / MiniMax / MOSS API / StepFun 官方 API 细节、CORS 实测、思考参数口径。
- `docs/research/coding-plans.md` —— GLM / Qwen / Kimi / MiniMax / 百度 / 商汤 Coding Plan 端点、
  鉴权头、模型 ID、Claude Code 环境变量、限制与坑。
- `docs/research/memory-tag-audit.md` —— 「非 DeepSeek 模型不写记忆暗号」的独立代码审计
  （文件:行号证据 + 根因排序 + 修法清单），结论与本次修复一致。

## 六、改动文件清单

- 记忆链路：`src/services/gal/memory.ts`、`src/services/gal/protocol.ts`、
  `src/services/gal/memoryStore.ts`、`src/services/chat/store.ts`、
  `src/services/chat/reply.ts`、`src/services/promptAudit.ts`、
  `src/services/promptCatalog.ts`、`src/services/promptOverrides.ts`、
  `src/components/settings/PromptSection.tsx`
- 供应商：`src/services/api/providers/types.ts`、`src/services/api/providers/anthropic.ts`（新增）、
  `src/services/api/providers/service.ts`、`src/services/api/providers/openai.ts`、
  `src/services/api/client.ts`、`src/services/settings.ts`、
  `src/components/settings/ProviderSection.tsx`
- 代理：`electron/proxy.cjs`（新增）、`src/services/api/networkProxy.ts`（新增）、
  `rspack.config.ts`、`scripts/serve-dist.mjs`、`electron/main.cjs`
- 文案：`src/i18n/zh.ts`、`src/i18n/en.ts`

## 七、使用提示与已知限制

1. **必须满足三个开关**才有记忆协议：舞台模式（`galgameView` 开）+ 启用某个人设 + 记忆开关开。
   原版聊天界面（纯净模式）按设计不注入任何 Gal 协议。
2. `[memo]` 是用户侧的强制记录标记：在消息里写 `[memo]`，模型必须回一条
   `[memory:save|名字|内容]`；漏写会自动重发最多 2 次。
3. Coding Plan 端点大概率**禁止非编程工具使用**（各家官方条款），用聊天客户端挂套餐 Key
   可能不消耗额度甚至触发风控；优先用按量计费 Key。
4. APK 没有本地转发代理：除商汤/豆包/MiniMax/StepFun 等允许 CORS 的端点外，
   Coding Plan 在 APK 上大概率直连失败；网页版（dev / 本地构建）与桌面版已内置代理。
5. 套餐 Key 与端点/套餐严格配对（GLM 编程 Key ≠ 标准 Key、阿里 `sk-sp-` ≠ 通用 `sk-`、
   Kimi 会员 ≠ 开放平台、MiniMax 订阅 ≠ 按量），混用会 401/403。
6. 部分厂商 `/models` 校验不可用（404），已在连通性测试里按「端点不提供」放行；
   真正能否对话以发一条消息为准。


## 八、同日补丁（2026-11-21 第二轮，用户实机反馈）

### 1. 设置页下拉「白底白字」——原生 `<select>` 换成应用内 Select

- **现象**：深色主题下点开「预设」（新建/编辑供应商）时，弹出面板是白底 + 接近白色的
  选项文字，只有鼠标所在的高亮行可读（用户截图：MOSS API（国内聚合平台）只认出
  OpenRouter 一行）。设置页 CSS 的 `.field select { color: var(--dsw-alias-label-primary) }`
  在深色主题下是 #f9fafb，而原生下拉的**弹出层由浏览器/系统绘制**，不跟页面令牌走。
- **修法**：`components/base/Select.tsx` 增加 `variant="field"`（直角描边、34px，与
  `.field input` 同款）+ `block`（满宽）+ `size="s"`（30px，记忆页工具条）+
  `menuAlign`；菜单仍 portal 到 body（z-index 1050，盖住 Modal 1000），背景/文字全部
  走 `--dsw-specific-menu`/`--dsw-alias-label-primary`。设置页 7 处原生 `<select>`
  全部替换：供应商（搜索方式 / 接口类型 / 预设）、生图（尺寸 / 协议）、记忆（类型筛选 /
  新增类型）。同步补回原生控件的键盘能力（Enter/Space/↑/↓ 打开，↑/↓/Home/End 移动，
  Enter 选中，Esc/Tab 关闭，`aria-activedescendant` 暴露高亮项），替换控件不丢可达性。
  **不赌平台渲染**：给 `color-scheme`/给 `<option>` 设色只在部分浏览器
  版本有效，应用内菜单才是确定解。
- **实测**：深色主题菜单底色 rgb(53,54,56) / 文字 rgb(249,250,251)，对比度 **11.57:1**；
  浅色主题 18.9:1。截图 `_e2e/shots/select-dark-preset.png`、`select-light-preset.png`。

### 2. `[memo]` 强制标记全模式台前隐藏（用户要求）

- **现象**：用户在提问里写 `[memo]` 触发「必须写记忆」时，这个标记会原样显示在用户
  气泡里；模型复述强制行时也会出现在正文。记忆暗号（`[memory:…]`）本来就在显示层剥。
- **修法**：`memory.ts` 新增 `stripMemoMarkers()`——开标 `[memo]`、闭标 `[/memo]`、
  全角 `［memo］`、大小写不敏感；整行只有标记时整行删掉（不留空行）、行首标记收掉
  行首空白、强制行回显（「本条消息含强制标记…」）整行不发。接到：用户气泡与复制按钮
  （`UserMessage.tsx`）、`sanitizeGalText`（原版 UI / 导出 / 历史样例）、舞台的
  `DSHG.sanitizeText` 补丁（`memoryStore.ts`）、客户端兜底会话标题（`store.ts`）。
- **边界（重要）**：**请求侧一律不动**——`hasMemoMarker(question.content)` 读消息原文，
  `[memo]` 照旧进请求并触发强制行/缺暗号重发；`message.content`、`reply.blocks`、
  导出 JSON 的 `rawText` 都保留原文，只有台前的 `text` 清洗。

### 3. 只读审计子代理的追加修复（同轮，审计发现）

独立只读审计（子代理，GLM-5.3-Flash）确认 8 条，其中 6 条当轮修掉（另 2 条确认无害）：
A（原生下拉残留）0 条；B/C/D 里真正影响用户的三条如下，另两条是低危细节。

- **舞台用户台词/历史气泡**（高）：vendor 的 `setHistory`/`addUser` 用 textContent 原样渲染，
  用户提问里的 `[memo]` 在「切会话/重演」后会出现在舞台历史气泡里（原版气泡已被剥）。
  修：`GalgameStage.tsx` 喂文本前 `stripMemoMarkers`，整条只有标记时不产生空气泡。
- **舞台操作条「复制」泄漏标签**（中）：`speak` 此前只滤生图块，复制会把
  `[emotion:]/[affection+]/[memory:]/[memo]` 原文写进剪贴板。改为
  `DSHG().sanitizeText(display)`（朗读链路另有 `stripTagsForSpeech` 兜底）。
- **服务端会话标题 / 导出文件名**（低）：DeepSeek 服务端起标题若照抄问句里的 `[memo]`，
  侧栏、移动端标题、导出文件名/JSON/Markdown 标题都会带上标记。修：显示层
  （`SessionItem`/`SessionView`）与导出口径统一 `stripMemoMarkers`。
- **`menuAlign='start'` 失效 + `.field select` 死样式**（低）：`useAnchoredPosition` 的
  maxHeight 分支只算 `right`，满宽下拉菜单永远贴右展开；改为该分支也走 `alignLeft`。
  `ProviderSection.module.css` 里只为原生 select 服务的 `.field select` 删掉。
- 审计报告里「新组件没有键盘导航」读的是打补丁前的版本，实际当轮已实现（见 §1）。

### 4. 验证

- `pnpm run type` / `pnpm run build` 通过；lint 无新增问题。
- 浏览器 E2E：**76 passed / 0 failed**（原 60 条回归全保留；设置页 3 条读原生 select 的
  断言改写为应用内菜单，另新增 19 条：下拉/主题 11 条——应用内菜单存在、无原生 select、
  菜单文字对比度 11.57:1、菜单左对齐触发器、选中预设回填 Base URL、Coding Plan 预设组、
  键盘 ↓+Enter 选中；memo/舞台 8 条——用户气泡隐藏 `[memo]`、界面不泄漏暗号、请求仍带
  `[memo]`、舞台历史气泡干净、舞台清洗入口剥 `[memo]`/记忆暗号）。
- 专项回归：`lead-check.mjs` 27/27、`proxy-quickcheck.mjs` 13/13。
