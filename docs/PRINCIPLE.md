# PRINCIPLE —— E.C.H.O. 架构原理

> 面向维护者的原理文档：每一条都是「为什么这样设计」与「改动时必须遵守的约束」。
> 历史坑位与事故复盘见 [DEBUG_MEMO.md](./DEBUG_MEMO.md)，路线规划见 [ROADMAP.md](./ROADMAP.md)。

## 0. 总原则

1. **本地优先**：无任何后端。会话存 IndexedDB，设置存 localStorage，模型请求由浏览器/WebView 直连供应商 API。删后端 = 删功能。
2. **dist 是唯一产物，三线同源**：Web（dev/preview 静态伺服）、APK（`cap sync` 拷进 WebView assets）、Electron（主进程内嵌 http 伺服 dist）吃的是同一份 `dist/`。任何「只在某一线有」的功能差异都应来自运行环境探测（`Capacitor.isNativePlatform()`），而不是构建期分叉。
3. **纯净模式是硬边界**：`galgameView=false`（原版 UI）时，Gal 体系完全不介入——人设 prompt、表情/好感/记忆/生图协议不注入，settle 全家跳过。模型没被教过协议就不该被结算。
4. **写路径唯一**：流式期间改内存（rAF flush），落盘只走 `updateReply → persist` 通道。任何「绕过这条通道直接写库/直接改对象」的尝试都会被 finally 的整体替换冲掉（好感度恒平线事故的根源，见 DEBUG_MEMO #2）。
5. **协议即接口**：模型输出的一切控制信息（表情/好感/记忆/生图）都是方括号标签协议。协议的**注入**（教模型）与**结算**（解析入库）是两套独立机制，注入可以按节奏开关，结算必须每回合都跑（自锁修复的核心，见 DEBUG_MEMO #6）。

## 1. 分层地图

```
src/
├─ app/                  App 装配、viewport（移动端键盘/安全区）、主题
├─ components/
│  ├─ base/              Button/Menu/Modal/Select/Toast/Tooltip/Lightbox + anchored 定位
│  │                     —— Select 有 pill/field 两变体：设置页表单统一用 field（应用内下拉，
│  │                        深色主题不会出原生 select 的白底白字浮层）；键盘 ↑/↓/Home/End
│  │                        + Enter 选中，aria-activedescendant 暴露高亮项
│  ├─ messages/          原版聊天 UI（AssistantMessage/MessageList/分支切换/朗读）
│  ├─ settings/          设置七区（通用/模型/演出/记忆/监控台/数据管理/人设）
│  ├─ chatInput/         输入框/语音（MediaRecorder+PCM→WAV）/附件草稿
│  ├─ search/            来源条/引用悬浮卡
│  ├─ mobileSim/         web-only 手机端模拟浮层（iframe 真手机视口 + 设备预设，v1.1.1）
│  └─ debug/             TestOverlayPanel（舞台测试模式只读面板）
├─ galgame/
│  ├─ vendor/            galEngine.js（文本引擎：协议解析/分段/选项）+ galStage.js（演出渲染）
│  │                     —— 直搬老插件，通过 DSHG() 全局 API 访问；vendor.d.ts 是 shorthand any，
│  │                        tsc 拦不住签名错，改调用前必须人肉核对 vendor 返回形状
│  ├─ GalgameStage.tsx   React 驱动层：把 store 的消息流翻译成 stage 调用（mount/重演/回合推进）
│  ├─ stageVisibility.ts 舞台隐藏态（内存 zustand，不持久化）：测试模式「隐藏舞台」= App 卸载舞台改渲染普通界面
│  └─ overlay.css        舞台外挂浮层（好感曲线/通知卡/测试面板样式）
└─ services/
   ├─ chat/
   │  ├─ store.ts        zustand 核心：sendMessage/streamReply 状态机、settle 三连、缓存与删除
   │  ├─ db.ts           IndexedDB 封装（sessions/summaries/files/genImages/promptOverrides/promptAudits）
   │  ├─ reply.ts        请求组装（toRequestMessages）/ settleReply / 分支可见性
   │  ├─ branches.ts     消息树 + getVisibleMessages（WeakMap memo）
   │  ├─ view.ts         消息 → 原版 UI 视图（协议标签显示层清洗）
   │  └─ drafts.ts       输入草稿（含附件预览 URL 生命周期）
   ├─ api/
   │  ├─ client.ts       request 封装 + ApiError（kind 分类 + 可翻译文案）
   │  ├─ sse.ts          WHATWG SSE 解析（CRLF/半行/尾帧 flush）
   │  ├─ parseEvent.ts   Anthropic 流事件校验
   │  ├─ networkProxy.ts 本地 CORS 转发代理的浏览器侧探测/proxyFetch（三线静态服务器挂 /__echo_proxy）
   │  └─ providers/      deepseek(官方 anthropic 通道) / openai(兼容+ThinkTagSplitter)
   │                     / anthropic(v0.2.4 自定义 Base URL 的 Anthropic Messages，给各大厂商 Coding Plan)
   │                     / demo(假流)
   ├─ gal/
   │  ├─ protocol.ts     全部协议标签的解析/清洗/提示词模板（emotion/affection/memory/picture）
   │  ├─ memory.ts       记忆暗号动作解析与入库
   │  └─ memoryStore.ts  权重记忆：挑选/注入节奏(memInjectEvery)/30 天归档/按人设分域
   ├─ persona/           人设库（IndexedDB + localStorage activeId；normalize 全量展开语义；
   │                     v0.2.5 起名字唯一化闸门 + examples.ts 通用女友示例）
   ├─ api/imageGen.ts    生图渠道（images/responses 双协议 + auto 回退 + b64_json 强制）
   ├─ websearch.ts       搜索路线（deepseek-native/openrouter/deepseek-proxy/baidu/none）+ 预搜注入
   ├─ settings.ts        全部设置项（键位/默认值/clamp 一处收口）
   ├─ promptOverrides.ts 提示词覆盖（localStorage+IndexedDB 双写、水合、旧默认迁移、导入导出）
   ├─ promptAudit.ts     每轮实际发送内容落盘（system+messages 快照，监控台核对标签要求是否真发出）
   ├─ exportSession.ts   会话一键导出 json/md/txt（可见分支、显示清洗、rawText 保留）
   ├─ configBundle.ts    一键导入/导出全部配置（echo-config v1：settings/personas/prompts/memory）
   └─ monitor.ts         监控台埋点（chat/tts/asr/upload/verify/image）
```

## 2. 流式回合链路（store.ts streamReply）

```
sendMessage/regenerate/continue/retry
  → streamReply(sessionId, reply, request)
      AbortController → streaming map（同时只允许一流/会话）
      循环（附件失效重发上限 2 次 + 标签缺失重发上限 2 次）：
        prepareFiles（附件 serverId 补齐）
        toRequestMessages：history + question + prefix(续写) + system(
            基础身份 → 人设 → 称呼块 → 时间块 → 检索指令 → COMPLIANCE
            → memoryProtocol(每回合恒拼) → 记忆清单(按 memInjectEvery 节奏)
            → galImageProtocol(渠道齐备才拼) → 格式自检 → 记忆自检)（v0.2.4）
        【首轮主立绘】非 DeepSeek：把当前人设主立绘内联 base64 图片块塞进本轮提问
                     （DeepSeek 官方走 Files API 草稿附件）；只在首轮/非续写
        预搜路线：resolveSearchRoute → searchViaBaidu/Deepseek（abort 可停）
                 → injectSearchContext（定位最后一条 user 注入，不破坏 Prefill）
                 → 来源块种子进 reply
        【格式提醒】appendGalFormatReminder（贴本轮 user 末尾：格式自检 + 记忆自检；
                     用户消息带 [memo] 时记忆自检追加「必须写 memory:save」强制行）
                     + 标签缺失重发时再在前面补一句「请按照格式回复：」
                     （仅请求副本，不上屏不入库）
        【落盘核对】recordPromptAudit(system, messages, tagsExpected)（void，内部静默）
        streamText → SSE → applyEvent（rAF flush 内存，visible=hidden 时直 flush）
      收尾：
        settleReply('done'|'stopped'|'error')
        【标签缺失自动重发】done 后缺 [emotion] / [affectionX]（开好感度时）/
            [memory:save]（仅当用户消息带 [memo] 强制标记时要求）且非续写
            → 清空本轮正文块（保留检索来源块）→ 重新请求，新回答替换旧回答（最多 2 次）
        settleGalAffection —— [affection+X] 增量累计/[:|C] 绝对值校准，盖戳到 reply.galAffection
        settleGalMemory   —— 记忆暗号入库 + 注入计数（清洗后文本、续写按增量）
      finally：
        updateReply + persist（唯一落盘点，幂等 title/flush 清理）
        reply.status==='done' 才 settleGalImage —— 必须排在 finally 落盘之后
        （finally 的全量替换会冲掉先写入的生图块）
```

**约束**：
- settle 三连都在 `updateReply/persist` 之后或对内存 reply 盖字段（随 finally 落盘），顺序错了就丢数据。
- 生图异步期间会话登记在 `galImageRunning`，`trimSessionCache` 排除驱逐，否则 `patchGalImageBlock` 静默 no-op。
- 停止/报错不触发生图；拒答不触发；两块标签不齐不触发（半截标签按合同保留在正文里让用户看出错）。

## 3. 协议体系（src/services/gal/protocol.ts）

| 标签 | 语义 | 结算 |
| --- | --- | --- |
| `[emotion:键]` | 表情差分切换 | 驱动层每帧剥+切立绘 |
| `[affection+X]` | 好感度增量（新制） | settleGalAffection：当前值+X，下限 -100 不设上限 |
| `[affection:+N\|C]` | 好感度绝对值（旧制兼容，冒号判据） | 按 C 校准 |
| `[memory:save\|名字\|内容]` / `[memory:del\|名字]` / `[memo]` | 记忆暗号（`[memo]` 是用户侧强制记录标记） | settleMemoryActionList(parsed.memory.actions)（同名=更新，del=删除） |
| `[picture_prompt]…[/picture_prompt]` + `[picture_drawing]…` | 生图标记块（两块齐才发） | settleGalImage：拼接场景+绘画提示词+人设立绘描述 |

- **注入与结算分离**：协议块每回合恒拼（防暗号自锁——非注入回合模型看不到协议就不写暗号，库只能靠手动）；记忆**清单**按 `memInjectEvery` 字数节奏注入。
- **强制输出 + 兜底重发**（v0.2.x）：标签写成「程序解析用的控制指令，漏写本轮作废」，COMPLIANCE 带逐字示例；仍漏写时 store.ts 自动重发（前置「请按照格式回复：」，最多 2 次，续写不适用——会丢前缀正文）。v0.2.4 起判据扩展记忆暗号：**仅当用户消息带 `[memo]` 时**要求 `memory:save`，缺失走同一条重发链路；没有 `[memo]` 的回合不因「没记东西」重发（避免每轮倒逼模型写记忆）。
- **记忆近因双通道（v0.2.4）**：记忆协议此前只在 system 中段一次，弱模型整轮想不起要记。现在 system 末尾 + 每轮 user 末尾各贴一次【记忆自检】（用户消息带 [memo] 时追加强制行），与表情/好感度的格式自检同款；底层结算 bug 见 §4。
- **解析容错**（v0.2.x）：全半角 `[]/【】`、中英文冒号、关键词 `emotion/表情`；好感度独占一行的「（好感度+2）」、`[affection +2]`；`[affection:5]` 冒号裸数字 |N|≤15 按增量、>15 仍按旧绝对值。全角协议标签在舞台/TTS 显示层单独剥（vendor 只认半角）。
- **清洗管线**（sanitizeGalText）：先剥生图完整标签对 → 再提取 emotion/affection/memory → 最后过 `stripMemoMarkers`（v0.2.4）。顺序反了会出现「标签体里误写的暗号照常生效」和「计数含生图提示词上百字」。
- **台前剥离口径（v0.2.4）**：`[memo]`（用户侧强制记录标记）与 `[memory:…]` 在台前一律不显示——用户气泡/复制走 `stripMemoMarkers`，原版 UI/导出/历史样例走 `sanitizeGalText`，舞台走 `memoryStore.ts` 包在 `DSHG.sanitizeText` 上的补丁。**请求侧不动**：`hasMemoMarker(question.content)` 读消息原文，标记照旧触发强制行与缺暗号重发；`message.content` 与 `reply.blocks` 永远保留原文（导出 JSON 的 `rawText` 同样保留，只有 `text` 清洗）。
- **多行标签**：pair 正则标签体允许 `[\s\S]*?` 跨行，剥标签必须先全文替换再逐行清理——直接逐行处理跨行块永远匹配不上。
- **显示与入库分离**：入库文本保留原始块结构（结算只解析不重写文本块），显示层（view.ts/舞台）统一走 `sanitizeGalText → hideGalImageTagsForDisplay` 过滤。
- **TTS/朗读**：`stripTagsForSpeech` 按通用括号标签规则剥（不逐个白名单），markdown 链接不误伤。

## 4. 记忆系统（memoryStore.ts）

- **分域**：记忆挂在会话绑定人设的名字上（`sessionPersona(sessionId)?.name`），@通用 归空域；全局切角色不影响旧会话（会话绑定 personaId 全链路：注入/记忆域/好感/开场白/立绘预载/生图/舞台/测试面板）。
- **注入节奏**：首回合必注入；之后 `memSinceInject` 累计（用户原话按消息 id 去重 + 回复清洗文本，续写只计增量）≥ `memInjectEvery` 时重新注入一轮挑选的记忆块并归零计数。
- **归档**：30 天未触达自动归档（归档条目不参与挑选，权重保留）。
- **自锁防线**：`ensureGalMemoryDisplayStrip` 在 DSHG 挂载点包一层，台前剥 `[memory:]`（v0.2.4 起连同 `[memo]`）标签，引擎解析不受影响——import 顺序无关。
- **结算口径（v0.2.4 血泪）**：`settleGalMemory` 先跑 `sanitizeGalText` 拿到 `parsed.memory.actions`，必须把**动作列表**交给 `settleMemoryActionList` 入库；绝不能再拿 `parsed.text`（已剥暗号的正文）去二次解析——那样 `extractMemoryActions` 永远返回空，模型写了的暗号会静默丢失（`5e8c52e1` 引入、v0.2.4 修复，见 DEBUG_MEMO G.1/G.2-24）。
- **近因强化（v0.2.4）**：协议文案 + system 末尾【记忆自检】+ 每轮 user 末尾【记忆自检】（带 `[memo]` 追加强制行）+ 最近 2 轮历史保留压缩暗号样例 + 缺暗号自动重发，四件套一起解决「弱模型整轮想不起记忆功能」。

## 5. 数据层（db.ts）

- 六表：`sessions`（全量会话对象）、`sessionSummaries`（列表页摘要）、`files`（附件 Blob）、`genImages`（生图成品 Blob，键=块 id）、`promptOverrides`（提示词覆盖 IndexedDB 副本，out-of-line key `active`）、`promptAudits`（每轮实际发送快照，id 主键 + at 索引，保留最近 30 条）。
- DB_VERSION 迁移只允许「幂等新建」，不做数据改写（v11→12 加 genImages；v12→13 加 promptOverrides/promptAudits）。
- 删除会话：先 abort 流 → `waitForIdle` → `deletingSessions` 短路 persist 防复活 → deleteSession → 顺手清 genImages（孤儿 Blob 按整图体积累积）。
- 导入替换：commitStaging 单事务整体替换四表（含 genImages clear）。
- 存储失败：`sessionSaveErrors` 上 UI 可见 + 手动重试入口（App.tsx）。

## 5.1 提示词落盘 / 思考链 / 测试模式（v0.2.x）

- **提示词落盘**：`settings → 监控台 → 提示词` 的修改由 `promptOverrides.ts` 双写 localStorage（主、同步）+ IndexedDB（备份）；启动按 `updatedAt` 水合取较新一份，`localDirty` 防异步旧副本冲掉用户新编辑；v1→v2 迁移只删「与旧默认逐字相等」的覆盖键。每轮实际发送的 system+messages 由 `promptAudit.ts` 落 `promptAudits`（清洗/截断/最近 30 条），面板可核对「标签要求是否真的发出去」并导出 JSON。
- **思考链（OpenAI 兼容）**：`providers/types.ts` 的 `autoThinkingParamsFor` 按 host+模型名映射（OpenRouter/DashScope/硅基流动/火山/智谱/Kimi/DeepSeek 兼容口/OpenAI·Azure/xAI/小米 MiMo），识别不出的 host 不发（严格 API 对未知字段 400）；MiMo 官方口只对 v2.6 系发 `thinking:{type}`——该版本默认开思考，关必须显式 `disabled`，v2 老模型名不认该字段（发了 400）故不发；`settings.thinkingParams`（JSON）顶层键可覆盖自动参数。`openai.ts` 发送后若 400，按「去内联图片 → 去思考参数」两级降级重试（最多 3 次 POST），并解析 reasoning_content/reasoning/reasoning_details/delta.thinking/content parts。展示以 `view.ts hasThinkingSteps` 为准，不受请求开关影响（混血/强制思考模型开关关也照样吐 reasoning）。
- **舞台测试模式状态机**（`galgameView × galTestMode × stageVisibility.hidden`）：只有 `true×true×true` 会卸载舞台、按普通分支渲染 `SessionView/Welcome`（galgameView 保持 true，协议注入/结算不受影响）；原版 TestOverlayPanel 提供「显示舞台」；关测试模式/关 Gal 模式自动复位 hidden。数据面板不再给舞台加 0.35 半透明观察态。
- **会话导出**：`exportSession.ts` 纯函数生成 json/md/txt（当前可见分支；assistant 文本走 `sanitizeGalText → hideGalImageTagsForDisplay` 与界面一致，JSON 另存 rawText 保留标签原文；文件名安全化 + YYYYMMDD-HHmm + UTF-8）。未加载会话由 `exportSessionById` 只读 DB 加载，不切会话、不写库。
- **历史标签样例（reply.ts v0.2.2；v0.2.4 扩展记忆）**：`toRequestMessages` 给最近 `HISTORY_FORMAT_TAG_ROUNDS=3` 轮 assistant 正文保留 `[emotion:…]`/`[affection+X]` 样例；v0.2.4 起最近 `HISTORY_MEMORY_TAG_ROUNDS=2` 轮再保留**压缩后**的记忆暗号样例（`compactMemoryTags`：内容截 32 字 + 省略号，避免 200 字长内容回灌撑上下文）。更早轮次与生图/旧绝对值格式一律剥——显示层剥标签导致模型在上下文里看不到自己写过，长对话会逐渐忘格式。「缺标签自动重发」复用同一套历史构造，重发请求里天然带「上一轮真写过」的样例。
- **本轮标签核对**：`GalFormatBadge`（普通界面消息底部，仅 Gal 模式且启用人设）与测试面板「本轮标签」都读 `reply.blocks` 原文，缺项明确写「未写」，用来区分「模型没写」与「写了被显示层隐藏」。
- **HUD 追赶收敛（vendor）**：删除手动「追赶:关/开」开关（与「积压 >4 段自动 2–5 倍」语义重复、积压深时强制 4× 反而更慢、一开永久加速且刷新复位、无倍速反馈），只保留自动追赶（封顶 5×，流结束仍会追平）；整体速度由「演出」里的打字速度滑杆调。vendor 播放器只留一条倍速通道。
- **Gal 皮肤双配色（theme.useGalSkin）**：`.gal` 学园清新皮肤有两套写死的色值——浅色「奶油纸片」与深色「夜间学园」（深靛/蓝紫/淡粉）；`useGalSkin()` 只判是否 Gal 视图，具体配色由 `body[data-ds-dark-theme]` 下的 `.gal` 覆盖段决定。皮肤入口只此一个，别在组件里各自判 `galgameView`。
- **舞台控制件（方案 C，vendor）**：一排 composer 小钮 = 半透明纸片胶囊 + `::before` 彩色呼吸点（预设/附件蓝、语音粉、搜索紫），悬停淡粉描边；发送钮是蓝→紫→粉渐变胶囊（DOM 文案「发送」）；回合操作条暖粉 hover；浅色舞台用 `.is-light` 日间纸片覆盖，`.has-bg` 亮壁纸下先加不透明底再被 `.is-light` 覆盖。
- **舞台思考态与等待提示（GalgameStage + vendor v0.2.x）**：`setHistory` 重演后 `turnRef` 已被预置，同一帧的 `driveTurn` 看到同 id 回合就不会再调 `beginAssistant`，新回合因此永远停在 idle（省略号/思考计时都不出现，慢响应实测发现）；现在重演 effect 对 `pending|streaming` 末回合补一次 `beginAssistant`。10 秒提示由 `setStatus` 的计时器驱动（常开，秒数显示才看开关），错误收尾用 `appendBeat` 旁白而不是 toast——只弹 toast 不会让 thinking 三点收敛。

## 5.2 v0.2.5 功能口径

- **配置备份（configBundle.ts）**：`echo-config` v1 = `{format,version,exportedAt,settings,personas,prompts,memory}`。settings 是 settings.ts `KEYS` 登记键的 localStorage 原文（含 API Key）；personas 是 `chatbox-persona` 交换格式但**顶层补 id**（不补就丢身份，重复导入会堆副本）；prompts/memory 原样。导入顺序 settings → prompts → personas → memory，写完 `location.reload()` 让各 store 重水合；版本不符与文件无效分两种提示。
- **人设名唯一（v0.2.5）**：比较口径 `personaNameKey` = 去掉全部空白 + 小写（用户明确「多打一个空格也算重名」）；`upsertPersona` 是唯一写入闸门，冲突追加全角「（1）（2）」；启动时迁移存量重名。**人设名是记忆域键**：改名不迁移既有记忆。示例人设 `loadExamplePersona()` 按名字幂等（已有只启用、不重复建）。
- **自动朗读（v0.2.5）**：设置 `galAutoRead` + DeepSeek Key 才生效。vendor 每段打完调 `cbs.onAutoRead(页面可见文字, done, fail)`，**done 后**才推进下一段；驱动层 `speakTextLine` 走 `playTts`（与手动朗读共用音频通道，开播前先停手动）；无 Key/合成失败都立即 done，绝不卡演出；`advance/beginAssistant/clear/unmount` 调 `onAutoReadStop`。
- **重播（v0.2.5）**：操作条「重播」→ 驱动层 `setHistory`（重演到目标回复之前）+ `beginAssistant/commit/push/endTurn`（重打打字机）；期间临时 `setOptions({autoRead:true,autoAdvance:true})`（重播必须有语音），播完/下一回合/180s 兜底恢复用户设置。流式中不可用。
- **测试面板拖动（v0.2.5）**：舞台「运行时数据」按住标题条拖动（pointer capture + 3px 阈值 + 拖动后吞 click），位置存 `chatbox:gal-debug-pos`（只影响调试面板）；测试模式开启时暴露 `self.__ECHO_STAGE__` 供 E2E 读 vendor getState。

## 5.3 v1.1.1 功能口径

- **附件 dataURL 转换必须本地解码**：页面 CSP 是 `connect-src *`，浏览器**不放行 `data:` 方案**——`fetch(dataURL)` 直接 Failed to fetch。凡是 dataURL→File/Blob 的转换（舞台附件、人设立绘 `spriteToFile`、生图参考图）一律走 `utils/dataUrl.ts` 的 `dataUrlToFile`（atob + Uint8Array），只有 http(s) 图才 fetch。别再写 `fetch(sprite)` 贪省事——CSP 会把整条链静默打死。
- **Gal 舞台附件发送链（GalgameStage.sendText）**：vendor `doSend` 允许「只有附件、没有文字」；驱动层拿到 `{dataUrl,name}[]` 后本地解码成 File → `addDraftFiles` → 等**全部草稿附件**（含首话自动立绘）上传完 → `sendMessage`。失败策略：只撤真正 error 的任务；纯附件失败保留 chips 可重试；文字+附件失败把文字回填输入框；绝不静默降级成「只发文字、附件消失」。
- **首话主立绘只属于 Gal 模式（v1.1.1）**：两个入口都要 `settings.galgameView` 门控——① `attachPersonaSpriteToDraft`（DeepSeek 官方 Files API 草稿附件，冷启动/新剧情都会调）；② 首话请求把立绘内联 base64 图片块（OpenAI/Anthropic 兼容）。普通模式（原版 UI）新会话不得自动附/内联立绘。
- **手机模拟（web-only，MobileSim.tsx）**：设置 → 通用 → 手机端模拟，全屏浮层 + 手机壳 + iframe 加载应用自身（iframe 宽高 = 真实布局视口，媒体查询/vh/安全区按手机算；容器改 CSS 宽度不会触发媒体查询，那是假模拟）。设备预设 390×844/412×915/360×800/768×1024，整壳 `transform: scale` 适配窗口；Esc/遮罩/关闭按钮；**open 时才挂载 iframe**（性能）。入口三重门控：http(s) + `!Capacitor.isNativePlatform()` + `window.self===window.top`（APK 与 iframe 嵌套不出现；Electron 内嵌 localhost 属 http 线，可用）。iframe 同源 → 与主窗口共用 localStorage/IndexedDB，但内存 store 各自独立，UI 用一行短提示说明。
- **文案密度口径（v1.1.1）**：界面解释性文字尽量短——标签能自解释就不加 description；必须保留的只有「不这么写会误操作/丢数据」的信息（删除与清空不可恢复、配置导入覆盖、API Key 必填与费用、格式/大小限制），且压到一句。i18n 只改值：不删 key、不改 key 名、不动 `{占位符}`，zh/en 键集合必须一致。

## 6. 三线落地

| 线 | 载体 | 关键点 |
| --- | --- | --- |
| Web | dev :8090 / preview :8091（scripts/serve-dist.mjs） | dev 的 public/ 由 dev-server 兜，生产靠 CopyRspackPlugin 拷进 dist；v0.2.4 起 dev / preview 都挂同源转发代理 `/__echo_proxy`（`electron/proxy.cjs` 共用实现，见 §6.1） |
| APK | Capacitor 6，`cap sync` 后 gradle 出包 | 无 CORS 头的服务必须走 `CapacitorHttp`（websearch 百度预搜范式）；`isNativePlatform()` 门控生图；MainActivity 兜底外链新窗口与 data: 导出 |
| Electron | electron/main.cjs 内嵌 http://127.0.0.1 随机端口 | 不用 file://（IndexedDB/CORS 语义不可靠）；单实例锁；`--echo-smoke` 冒烟落盘 echo-smoke.ok；GUI 子系统 console.log 不进管道；v0.2.4 起内嵌服务器同样挂 `/__echo_proxy` |

### 6.1 本地 CORS 转发代理（v0.2.4）

- **为什么**：应用无后端，浏览器直连第三方 LLM 端点受同源策略约束。调研实测六家 Coding Plan 里只有商汤返回 `Access-Control-Allow-Origin`，GLM/Kimi/MiniMax/千问/千帆都不带 → 网页端必须经本机转发。
- **怎么接**：`electron/proxy.cjs` 是唯一实现（`PROXY_PATH='/__echo_proxy'`、`shouldHandleProxy`、`handleProxyRequest`），dev server（`rspack.config.ts` 的 `setupMiddlewares`）、`scripts/serve-dist.mjs`、`electron/main.cjs` 各自挂一次；客户端 `src/services/api/networkProxy.ts` 启动惰性探测 `?ping=1`，命中则 `proxyFetch` 走同源端点，未命中（file://、APK、外部静态托管）退化为直连。
- **边界**：只给「文字模型请求 + 连通性校验」用（openai/anthropic 适配器）；DeepSeek 文件上传、生图、检索保持直连。安全 = Origin 必须本机 + `x-echo-proxy` 自定义头闸门（跨站要带它必须先过 CORS 预检）+ `ECHO_DISABLE_PROXY=1` 关闭。
- **实现坑**：Node fetch 自动解压上游响应 → 回写前去掉 `content-encoding/content-length`；SSE 必须 `flushHeaders()`；请求体上限 32MB、上游超时 10 分钟、客户端断开 abort 上游。

## 7. 性能红线

- 主包 568KB：GalgameStage/SettingsDialog 走 React.lazy chunk；gal chunk 原版纯净模式永不加载。
- 流式热路径：`getVisibleMessages` 按 session 快照 WeakMap memo；`computeCurve` 按消息 id 缓存正则解析；流式每帧只 updateReply 内存 + rAF。
- **后台标签页（v0.2.5）**：`document.hidden` 时流式改为 400ms 攒批 flush（不能每 chunk 同步渲染），回到前台补一帧；舞台在 hidden 期间不驱动回合/重演；vendor 打字机 `dt > 600ms` 直接跳段尾；测试面板轮询 hidden 跳过。
- **舞台模式侧栏（v0.2.5）**：舞台显示时侧栏是 `position:absolute` 覆盖层（开合只动 transform/opacity，不动 main 宽度）→ `.stageFill` 恒为全窗宽，舞台零重排；原版聊天模式仍是 flex 推挤。层级：vendor shadow `:host` z30 < 侧栏覆盖层 z35 < Modal 1000 < Toast 2000。
- 懒渲染：MessageList rootMargin 1200px 进视口升级永不降级，末尾 8 条同步。
- **手机模拟（v1.1.1）**：MobileSim 走 React.lazy chunk，且只有 open 时才挂载 iframe（关闭即卸载，不在后台常驻第二个应用实例）；手机壳缩放只用 transform，不改 iframe 布局视口。层级：Modal 1000 < 手机模拟浮层 1100 < Toast 2000。
- 动画只用 transform/opacity；`prefers-reduced-motion` 不旁路动画（OS 不越权原则，v0.1.10 全拆，勿再引入）。

## 8. i18n

- zh.ts 为键源，en.ts `satisfies Record<keyof typeof zh, string>` 强制键集合一致；tsc 拦缺键。
- 动态键路径（Toast/describe/分组标题）必须走 `TranslationKey` 类型约束。
