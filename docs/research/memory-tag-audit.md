# task-3 审计报告：非 DeepSeek 模型不输出 [memory:save]/[memo] 的根因

- 审计子代理：audit-memory · 日期：2026-11-21 · 仓库：D:\DSHf\ChatBox（E.C.H.O. web 端）
- 方法：只读精读 8 个目标文件 + 相关外围文件（providers/service.ts、providers/types.ts、settings.ts、latestReminder.ts、i18n/zh.ts），全部结论附「文件:行号 + 原文摘录」。未改动任何 src/ 文件。
- 审计限制：本子代理工具集中没有 team_task_get / team_task_update，无法执行 task-3 的 claim/complete，请 lead 代为更新任务板。

---

## 一、逐文件证据

### 1. src/services/chat/store.ts（2206 行）

**记忆协议每回合注入（开关开启时）**
- L1839-1841：
  ```ts
  if (settings.memoryEnabled) {
    memoryProtocol = resolvePrompt('memoryProtocol', memoryProtocolPrompt())
  }
  ```
  注释 L1836-1838 明说「自锁修复…协议块【每回合】都在——开关开启即拼」。
- L1984-1993：`const systemPrompt = buildSystemPrompt(galPersona, affection, memoryBlock, memoryProtocol, {...})` — memoryProtocol 传入 buildSystemPrompt。

**协议没注入的全部条件（回答问题①）**
| 条件 | 行号 | 效果 |
|---|---|---|
| `settings.galgameView === false`（原版 UI 纯净模式） | L1800 `const galPersona = settings.galgameView ? persona : undefined` | galPersona=undefined → memoryProtocol 永不注入（L1835 门控） |
| 会话无人设（persona=undefined） | L1794 + L1835 `if (galPersona)` | 同上 |
| `settings.memoryEnabled === false` | L1839 | memoryProtocol=undefined，buildSystemPrompt L477 直接跳过该块 |
| `session.personaId` 钉死的角色被删除 | L682-689 sessionPersona 返回 undefined | 同上 |

**记忆清单块（【长期记忆】列表）按节奏注入**
- L1852-1864：`memoryInjection` 缓存，`galMemoryInjection(sessionId, question, galPersona.name, !history.some(user))`；首条必注入，之后按 `memInjectEvery` 字数阈值（settings.ts L328 默认 3000，0=关）。

**标签缺失自动重发只认表情/好感度，不认记忆暗号（回答问题③）**
- L91 `const FORMAT_RETRY_LIMIT = 2`，L93 `FORMAT_RETRY_PREFIX = '请按照格式回复：'`。
- L1389-1402 `replyMissingFormatTags`：
  ```ts
  const parsed = sanitizeGalText(text)
  if (parsed.emotions.length === 0) return true
  return !!persona.affectionEnabled && !parsed.affection.found && parsed.affection.current === null
  ```
  **parsed.memory.actions 完全没有参与判定** — 模型一条记忆暗号都没写时返回 false，不会重发。
- L2053-2061 重发触发条件 `replyMissingFormatTags(galPersona, reply)`；L2093 `settleGalMemory(sessionId, reply, request.baseLen)` 结算入库。

**审计落盘 tagsExpected 不含记忆（回答问题④）**
- L1997-2003：
  ```ts
  void recordPromptAudit({ ... system: systemPrompt, messages, tagsExpected: { emotion: !!galPersona, affection: !!galPersona?.affectionEnabled } })
  ```
  没有第三个字段 memory；且记忆暗号本身没有类似 emotion 的 present 检测。

**格式自检不含记忆**
- L1944-1945：`messages = appendGalFormatReminder(messages, buildFormatReminder(!!galPersona.affectionEnabled))` — 提醒文本见 protocol.ts L401-406，只问表情/好感度，不问记忆暗号。

### 2. src/services/gal/protocol.ts（775 行）

**buildSystemPrompt 块顺序与条件（L446-504）**
- L454-459：无人设时只发 `DEFAULT_SYSTEM_PROMPT`（'该助手为DeepSeek，由深度求索公司创造。' L372）——**无人设=没有记忆协议**。
- 有人设时块顺序：人设正文 → 开场白 → 称呼 → 表情协议(L471) → 好感度协议(L472-474，仅 affectionEnabled) → COMPLIANCE(L475) → **memoryProtocol(L477-479，仅当调用方传入)** → memoryBlock(L481-483) → 生图协议(L486-488) → 当前时间(L492-494) → 检索(L495-497) → FORMAT_REMINDER 压轴(L500-502)。
- L477-479：
  ```ts
  if (memoryProtocol && memoryProtocol.trim()) { blocks.push(memoryProtocol) }
  ```

**FORMAT_REMINDER / FORMAT_REMINDER_NO_AFFECTION（L401-406）**：文本只有「有表情标签吗？最后一行是好感度标签吗？」——**完全不提记忆暗号/[memo]**。这个提醒贴在 system 末尾（末位近因）+ 每轮 user 末尾（store.ts L1945），是离生成点最近的指令，却只强化另外两种标签。

**COMPLIANCE_PROMPT（L380-386）**：第 3 条 L384 只有一句「记忆暗号也独占一行、在好感度标签之前」，没有 [memo] 强制条款的重复。

**sanitizeGalText（L517-537）**：剥表情→好感度→记忆（L528-530 extractMemoryActions），产出台前净文本 + memory.actions，供 store 结算。

### 3. src/services/gal/memory.ts（847 行）

**MEMORY_PROTOCOL_PROMPT（L831-842）原文**（约 317 字符）：
> 【长期记忆协议】遇到值得跨对话记住的事，在回复末尾独占一行输出记忆暗号（不混进台词/动作）。新增/更新：[memory:save|名字|内容]，如 [memory:save|不吃香菜|你说过不吃香菜]；删除：[memory:del|名字]。强制：用户消息含 [memo]（全角也算）时，本条回复必须输出一条 memory:save，不用判断值不值得记。值得记：关系里程碑、用户补充的设定与偏好、用户说「记住」时；一次性台词、临时心情、场景细节不存。涉及具体人物在内容末尾 @人物名（可多个）；用户本人、换故事仍成立的加 @通用。同名再存=更新，不再成立用删除；名字和内容写实际内容，不写「名字」「内容」占位词；暗号不解释、不复述。

关键点：协议文本本身**没有**「这是给程序解析的控制指令」「漏写作废」「无论多短都必须写」这类在表情/好感度协议里被实测验证有效的强硬措辞（对比 protocol.ts L22-27 EMOTION_PROMPT_RULES 的「漏写本轮演出作废，无法切换立绘」、L314-322 AFFECTION_PROMPT_TEMPLATE 的「这是给程序结算的数值指令…漏写本轮好感度无法记录、演出作废」）。

**extractMemoryActions（L246-301）**：[memory:save|名字|内容] 解析；别名表 L70-73 支持 add/记/记住/保存、delete/删除/忘记/忘；**但 [memo] 不是暗号**，只是用户消息里的触发词（协议 L835 约定模型看到 [memo] 要写 memory:save）。

**stripMemoryTags（L304-306）**：只剥不留动作，历史清洗用。

### 4. src/services/gal/memoryStore.ts（438 行）

- L128-146 `settleMemoryActions`：回复完成后结算暗号入库，**不受 memoryEnabled 控制**（L122-123 注释）。
- L205-226 `GalMemoryInjection` 类型注释：**「协议引导不在这里——它必须【每回合】都在 system prompt 里…此前协议跟着「首条/增量阈值」走，非注入回合模型根本看不到协议 →「模型不知道 memo 是什么」」**——这是项目内部已确认过一次的自锁 bug，修法就是把协议挪到 store.ts 每回合注入（现已落地，见 store.ts L1839-1841）。
- L227-273 `galMemoryInjection`：L234 `if (!settings.memoryEnabled) return null`；L238 `const due = isFirstTurn || (every > 0 && (memSinceInject.get(sessionId) ?? 0) >= every)` — 清单块非每回合，协议块与其解耦。
- L405-437 台前剥离拦截：确保 [memory:] 暗号不进台词显示，不影响协议链路。

### 5. src/services/chat/reply.ts（387 行）

**历史上下文里模型能否看到自己上轮的记忆暗号？（回答问题②：不能）**
- L225 `const HISTORY_FORMAT_TAG_ROUNDS = 3`。
- L234-239 `cleanHistoryText`：
  ```ts
  const cleanHistoryText = (text: string, keepFormatTags: boolean): string =>
    keepFormatTags
      ? stripMemoryTags(stripCompleteGalImageTags(text)).replace(LEGACY_ABSOLUTE_AFFECTION_RE, '')
      : sanitizeGalText(text).text
  ```
  **无论 keepFormatTags 真假，记忆暗号一律 stripMemoryTags 剥掉**（L238）。注释 L229-230 明说「记忆暗号照剥——…回灌只撑上下文」。对比：表情/好感度标签最近 3 轮保留样例（L362 `keepFormatTags = index >= rounds.length - HISTORY_FORMAT_TAG_ROUNDS`）。
- 结论：模型在历史里**永远看不到自己写过 [memory:save] 的样例**（任何轮次），只能靠 system 里的协议文本。表情/好感度有「近因样例」加持而记忆没有——这是记忆遵循率显著低于另外两种标签的结构性原因之一。

### 6. src/services/promptAudit.ts（233 行）

- L37 `tagsExpected: { emotion: boolean; affection: boolean }`、L39 `tagsPresent` 同构 — **审计面板没有 memory 字段**（回答问题④：面板只能证明「表情/好感度要求已发出 + 格式自检在 user 末尾」，不能证明记忆协议是否发出。不过 system 原文快照存了 L181 `system: truncate(...)`，MAX_SYSTEM_CHARS=20000（L45），人工翻快照可以看到协议是否在内）。
- L137-150 detectTags 只检测 emotion/affection 关键词。
- L103 `messages.slice(-MAX_AUDIT_MESSAGES)`（60 条）+ L111 单条截断 4000 字 — 面板里的历史消息是截断快照。

### 7. src/services/promptOverrides.ts（320 行）

**用户旧覆盖会不会把新协议顶掉？（会，且是高概率现场因素）**
- L76 LEGACY_DEFAULT_PROMPTS.memoryProtocol 是**旧版协议全文**（约 560 字符，含「必须独占一行、一行写完」「把用户想留下的东西记下来」等旧措辞）。
- L149-160 `migrateDoc`：**只删除与旧默认「完全相等」的覆盖**；L16-17 注释「真改过的（哪怕只改一个标点）一律保留」。
- 推论：用户只要在监控台保存过记忆协议（哪怕保存的就是当时的默认文本但中间改过一个字/一个空格/一次换行），localStorage `chatbox:prompt-overrides` 里就留有旧版 memoryProtocol 覆盖，`resolvePrompt('memoryProtocol', memoryProtocolPrompt())`（store.ts L1840 / protocol.ts L844 经 resolvePrompt L256-259）**永远返回用户那份旧文本**，新版协议（含压缩后的强制条款）完全不生效。v1→v2 迁移（L149-160）只救「逐字节等于旧默认」的键。
- 同理适用于 compliance / formatReminder / emotionRules / affection 等所有键——若用户为「让模型写标签」手工改过自检文本，同样可能顶掉新版。

### 8. src/services/api/providers/openai.ts（576 行）

**system 是否真的发给 OpenAI 兼容端点？（是；未发现丢 system/乱序/截断 bug）**
- L54-127 `toOpenAIMessages`：L123-125 `out.unshift({ role: 'system', content: system })` — system 永远是数组第一条；没有对 system 做任何截断。
- L67-72：`latest_reminder` 是 DeepSeek 私有角色，OpenAI 路线**跳过该消息**（不转发，仅 L117-121 无时间块时折成 system 末尾【环境】兜底）——这不是丢 system，是预期行为；且 protocol.ts L430-432 注释已说明 system 里有【当前时间】兜底（i18n/zh.ts L185-187 模板确实以「【当前时间】」开头，openai.ts L117 的 `system.includes('【当前时间】')` 探测成立）。
- L73-75：role 不是 user/assistant/system 的消息 continue — `latest_reminder` 之外没有别的角色被丢。
- L112-114：**纯文本且 trim 后为空的消息被丢弃**——用户只发 [memo] 三个字符时会怎样？`toUserParam`（reply.ts L207-215）无附件时 content 是字符串 "[memo]"，trim 后非空，**不会丢**。但注意：若用户消息只有 [memo] 且命中「首话立绘」逻辑把消息升级成 content parts（store.ts L647-674 appendSpriteImage → block+text），openai.ts L102-106 `collected.some(image_url)` → parts 路径保留文本块，也不丢。**未发现实际丢消息路径。**
- L379-447：400 兜底降级（去思考参数/去图片重试）消息体始终完整重建自 toOpenAIMessages，不会丢 system。
- L407-417 请求体：`{ model, stream: true, messages, ...params }` — 无 max_tokens/截断逻辑。
- 唯一与「消息被改」沾边的点：L84-101 相邻文本块合并、L105 无图时 parts 拍平成字符串——都是无损拼接。
- providers/types.ts L258-263 `resolveThinkingParams`：按 baseUrl 自动注入各家思考开关（dashscope → `enable_thinking`、volces/bigmodel/moonshot → `thinking:{type}`、K3/grok → `reasoning_effort`）。这些参数只影响思考，不改变 system 传递；但**推理型模型思考时会忽略输出格式约定**，与「弱模型不写暗号」的体感相关（非 bug，是行为差异）。

### 9. 外围佐证

- providers/service.ts L36-37：openai 供应商走 `streamOpenai(provider, body, signal)`，body.system 原样传入 openai.ts L379。
- settings.ts L317 `galgameView: read(KEYS.galgameView) !== 'false'`（默认开）、L326 `memoryEnabled … !== 'false'`（默认开）、L328 `memInjectEvery` 默认 3000。
- persona/types.ts L70-74：EMOTION_KEYS 31 个中文键 — 表情协议+键表+COMPLIANCE+好感度+时间+检索块合计，正常 system 已 2500~4000+ 字（人设正文另算），记忆协议 317 字在其中占比很小。

---

## 二、六个必答问题

**① 每回合 system 里到底有没有记忆协议？在哪些条件下没有？**
有——只要同时满足：galgameView 开（settings.ts L317 默认开）、会话解析到人设（store.ts L1794/1800）、memoryEnabled 开（L326 默认开），store.ts L1839-1841 每回合都会把 memoryProtocol 传给 buildSystemPrompt，protocol.ts L477-479 无条件拼入。**没有协议的条件**：①galgameView=false（原版 UI 纯净模式）；②会话无人设或钉死人设被删；③memoryEnabled=false；④用户在监控台保存过 memoryProtocol 的历史覆盖（promptOverrides.ts L76/L149-160，旧文本顶掉新协议——非代码 bug，是数据迁移盲区）。「提示词没有落实」在代码主链路上**不成立**：协议确实每回合都在 system 里。

**② 历史上下文里模型能否看到自己上轮写过 memory 暗号？**
不能。reply.ts L236-239 cleanHistoryText 两种分支都先 stripMemoryTags（L238），任何轮次的 [memory:*] 暗号都不回灌；最近 3 轮只保留表情/好感度样例（L225/L362）。模型整场对话都看不到「我上轮写过暗号」的近因样例，学习信号只有 system 里那 317 字协议文本。

**③ 缺记忆暗号会不会触发自动重发？**
不会。store.ts L1389-1402 replyMissingFormatTags 只检查 parsed.emotions 与 parsed.affection，memory.actions 不参与；L2053-2061 的重发链路因此对记忆缺失完全不生效。FORMAT_RETRY_PREFIX（'请按照格式回复：'）与 FORMAT_REMINDER（protocol.ts L401-406）也只点名表情/好感度。即：表情/好感度有「自检提醒 + 自动重发」双层兜底，记忆暗号一层都没有。

**④ 审计面板能否证明「记忆要求已发出」？**
不能直接证明。promptAudit.ts L37-39 tagsExpected/tagsPresent 只有 emotion/affection 两个字段，store.ts L2002 上报时也没有 memory。但 system 原文快照被完整存档（L181，截断上限 20000 字 L45），人工查看审计记录里的 system 文本可核对协议是否在场——所以是「面板结论栏证明不了，原始快照可以查」。

**⑤ OpenAI 适配器是否存在丢 system / 改消息顺序 / 截断的具体 bug？**
未发现。system 恒为第一条（openai.ts L123-125 unshift），无截断；latest_reminder 被跳过（L67-72）是预期设计且 system 已有【当前时间】兜底（zh.ts L185-187 以「【当前时间】」开头，L117 探测成立）；空文本消息被丢（L112-114）只影响空串占位，真实用户消息（含纯 [memo]）不受影响；400 兜底重试（L432-448）重建完整消息体。适配器不是根因。

**⑥ 提示词位置与长度上有什么让弱模型忽略记忆协议的近因问题？**
三个具体近因：
1. **位置倒数第二块之后没有它的回声**：system 里记忆协议（L477-479）位于 COMPLIANCE 之后、但 system 最末块与每轮 user 末尾的 FORMAT_REMINDER（protocol.ts L401-406 / store.ts L1945）只复述表情+好感度。离生成点最近的指令没有记忆暗号，弱模型的注意力全被末尾自检吸走。
2. **上下文零样例**：问题②——历史里剥光，模型看不到任何「暗号长这样且我写过」的实例，协议是唯一信息源，317 字混在数千字的 system 中段。
3. **协议措辞弱**：MEMORY_PROTOCOL_PROMPT（memory.ts L831-842）没有表情/好感度协议里被项目自己验证有效的「程序指令/漏写作废/多短都必须写」三件套（对比 protocol.ts L22-27、L314-322），也没有「[memo] 出现时首行优先写暗号」这种排布指令；「回复末尾独占一行」与「最后一行必须是好感度标签」（COMPLIANCE L382）存在位置竞争——弱模型按最后一条指令把末行让给 [affection+X] 后，暗号自然被挤掉。
另外：推理型供应商参数（providers/types.ts L211-255，如 dashscope enable_thinking=true、GLM-5.3 强制思考）会让部分第三方模型进入思考态，格式遵循进一步下降——行为差异，非 bug。

---

## 三、根因排序（可能性高 → 低）

1. **【高】记忆暗号没有任何近因强化**：FORMAT_REMINDER 不点名（protocol.ts L401-406）、缺暗号不重发（store.ts L1389-1402）、历史样例剥光（reply.ts L236-239）。表情/好感度靠这三件套才勉强守住（项目注释自认「自动重发只是治标」，reply.ts L221），记忆一件都没有——弱模型不写是预期结果，DeepSeek 官方模型指令遵循更强所以「相对正常」。
2. **【高，需现场核实】用户旧覆盖顶掉新协议**：promptOverrides.ts L76 + L149-160——只要用户曾在监控台保存过 memoryProtocol（哪怕只差一个字符），store.ts L1840 每回合注入的都是旧文本；新协议的强制条款从未发出。**验证方法：审计记录（promptAudit 落盘）里看 system 是否含「强制：用户消息含 [memo]」字样。**
3. **【中】协议措辞与位置竞争**：memory.ts L831-842 缺强硬措辞；「回复末尾」与好感度「最后一行」冲突（COMPLIANCE L382/L384），弱模型让位。
4. **【中低】推理态参数**：providers/types.ts L211-255 自动注入的思考参数使部分模型忽略输出格式；与「豆包/Kimi/GLM/Qwen 不写」的供应商差异吻合。
5. **【低，但有明确触发条件】协议确实没注入**：galgameView=false / 无人设 / memoryEnabled=false（store.ts L1800/L1835/L1839）。若用户在原版 UI（非 galgame 舞台）测试第三方模型，暗号协议整个不存在——这与「其他模型一直不输出」的现象完全吻合，需确认用户的测试环境是否开了 galgame 舞台与人设。
6. **【排除】OpenAI 适配器丢 system/截断**：未发现（openai.ts L54-127/L379-447）。

## 四、建议修法清单（按改动量从小到大、收益从高到低）

1. **零改动验证（先做）**：打开监控台提示词审计记录，导出 JSON，检查最近一条第三方供应商请求的 system 是否含「【长期记忆协议】」与「强制：用户消息含 [memo]」。含 → 根因 1/3/4；不含 → 根因 2 或 5。
2. **把记忆点进 FORMAT_REMINDER**（protocol.ts L401-412 一行文案改动，收益最高）：末尾自检追加一句「用户消息带 [memo] 或该记的事吗？末尾写一条 [memory:save|…]（有的话）」。同享末位近因 + 每轮 user 末尾双通道（store.ts L1945 已复用）。
3. **replyMissingFormatTags 加入记忆分支**（store.ts L1389-1402）：当本轮用户消息含 [memo]（复用记忆协议同款正则 /\[[ \t]*memo[ \t]*\]/i）而 parsed.memory.actions.length===0 时返回 true，走既有 FORMAT_RETRY 重发链路（L2053-2091 零新增机制）。
4. **历史样例保留**（reply.ts L236-239）：keepFormatTags 分支不再无条件 stripMemoryTags，最近 HISTORY_FORMAT_TAG_ROUNDS 轮保留暗号样例（暗号短，上下文代价可忽略；更早轮次照剥）。注意与 L229-230 注释里「防复读」的取舍：暗号行短，复读风险远小于生图块。
5. **协议措辞对齐表情/好感度三件套**（memory.ts L831-842 文案）：加「这是给程序解析的控制指令，不是台词」「用户消息含 [memo] 时：本条回复末尾必须出现一条 memory:save，漏写本轮记忆作废」「位置：好感度标签的前一行」。同步更新 promptOverrides.ts L76 LEGACY 对照表需要新迁移（见第 6 条）。
6. **覆盖层迁移加固**（promptOverrides.ts）：对 memoryProtocol 键再做一次「语义指纹」迁移（如检测旧文本特有短语「必须独占一行、一行写完」即视为旧默认删除），或提供监控台「一键恢复全部默认」；至少在文档里写明手工清除方法（localStorage `chatbox:prompt-overrides` 删 memoryProtocol 键）。
7. **审计面板补 memory 字段**（promptAudit.ts L37-39 + store.ts L2002）：tagsExpected/tagsPresent 增加 memory: expected=memoryEnabled&&galPersona；present=system.includes('【长期记忆协议】')&&（本轮 user 含 [memo] ? lastUser 含 memory:save : true）。面板即可直接回答「记忆要求发了吗、模型写了吗」。

## 五、官方文档佐证

- OpenAI 兼容 chat/completions 的 system 角色语义（首条 system 指令遵循不保证、仅是「最高优先级提示」）：https://platform.openai.com/docs/api-reference/chat/create （注：站点反爬 403，内容为公认 API 契约，【非官方/待验证】直读）
- DeepSeek 官方 chat/completions（OpenAI 兼容）参数与消息角色：https://api-docs.deepseek.com/zh-cn/api/create-chat-completion （已验证 200）
- DeepSeek 官方思考模式说明（推理模型输出行为差异）：https://api-docs.deepseek.com/zh-cn/guides/thinking_mode （已验证 200）
- Anthropic 长上下文中部衰减（lost in the middle，system 中段指令遵循弱的依据）：https://docs.anthropic.com/en/docs/build-with-claude/context-windows （注：跳转区域页，【非官方/待验证】直读）
- 其余如「多指令系统提示中末尾指令的近因效应」属业界经验结论：【非官方/待验证】。

## 六、审计限制

- 本子代理无 team_task_get/team_task_update 工具，task-3 的 claim/complete 需 lead 代行。
- 只读审计：未修改任何 src/ 文件；本报告是唯一写入产物（D:\DSHf\ChatBox\docs\research\memory-tag-audit.md）。
