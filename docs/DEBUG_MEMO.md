# DEBUG_MEMO —— 踩坑备忘录

> 事故复盘与防御性写法。每条按「现象 → 根因 → 修法 → 防御」记录。
> 架构约束见 [PRINCIPLE.md](./PRINCIPLE.md)。改动高频文件前先扫一遍本目录，别把修过的坑再踩一遍。
> 最新一轮改动（2026-11-21，用户九项需求 + E2E 验收法）见 [D 节](#d-2026-11-21-九项需求修复v02x本轮)；
> 同一晚的追加修复（标签显示/历史样例、追赶精简、MiMo 思考开关）见文末 [E 节](#e-2026-11-21-追加修复标签隐藏历史样例--追赶精简--mimo-思考开关)。

## A. 2026-11-20 全面审计修复清单（本轮 33 项）

审计方式：4 个并行只读审计代理分区扫描（核心流式 / Gal 舞台 / WIP 生图 / 外围平台线），全部以工作区为准；2 个修复代理 + 主代理按文件所有权分工落地；tsc + build + 浏览器自动化冒烟全绿。

### P1（功能坏/丢数据）

1. **选项按钮整条死掉** —— `GalgameStage.tsx` 驱动层按 `Array.isArray(choices)` 判定，但 vendor `parseChoices` 返回 `{text, choices}` 对象，恒 false → `endTurn({choices:null})`，onChoice/自动发送全成死代码。修：取 `parsed?.choices ?? []`。教训：vendor.d.ts 全 any，**每个 vendor 返回值必须人肉核对形状**。
2. **续写回合好感度永不结算** —— `continueReply` 的 reply 继承上回合 `galAffection` 戳，settleGalAffection 的幂等守卫见戳就 return，续写文本里的 `[affection+X]` 静默丢弃。修：续写构造 reply 时显式 `galAffection: undefined`。教训：**幂等守卫要看"同一次结算"，不能看"带戳"**。
3. **多行生图标签泄漏进台词/入库** —— `stripCompleteGalImageTags` 的 pair 正则标签体允许跨行（`[\s\S]*?`），实现却先 `split('\n')` 逐行处理 → 跨行块永远匹配不上；触发生图的提取（全文 exec）正常，剥离失效 → 「图生成了、标签原文留在正文里」且随库持久化、回灌上下文。修：先全文 pair 替换（换行数占位保行结构）再逐行清理。教训：**触发分支与剥离分支必须同口径**。
4. **生产三线「手机端模拟」入口全废** —— `public/mobile-frame.html` 从未进生产构建（CopyRspackPlugin 只拷 LICENSE），dev 能开（dev-server 兜 public/）掩盖问题；Electron 里 `window.open('mobile-frame.html')` 还被 SPA 回退顶成又一个完整应用窗口。修：CopyRspackPlugin 加 `public/` 整目录。教训：**dev-only 资源必须在生产构建里验收一次**。
5. **WIP 生图在飞时被缓存驱逐静默丢图** —— 流收尾后 `runGalImage` 在飞，会话不在 streaming map，连续切 6 个会话触发 `trimSessionCache` 驱逐 → `patchGalImageBlock` 静默 no-op：图已入库、块永久「生成中」。修：模块级 `galImageRunning` Set，trim 排除。教训：**异步收尾期不算"流中"，缓存驱逐条件要单独覆盖**。
6. **刷新/关页后生图块永久转圈** —— galImage 占位块无超时无恢复路径，`settleInterrupted` 只收敛消息 status 不碰块。修：settleInterrupted 同时把 `generating` 块收敛为 error（「生成中断」）；imageGen 加 180s 兜底超时。
7. **URL 形态生图被 CORS 一票否决** —— 服务端返回 http(s) URL 时再发 GET 拉图，多数 CDN 不发 ACAO → 明明拿到合法 URL 却判整次失败。修：文生图强制 `response_format:'b64_json'`（不支持的服务端回 400，恰在协议回退判据内）。
8. **续写+预搜破坏 Prefill 语义** —— `injectSearchContext` 按 `messages.at(-1)` 是否 user 判定；续写时末条是 assistant prefix → 检索上下文追加成 `[..., user, assistant, user]`，续写变重答。修：`findLastIndex` 定位最后一条 user 注入。
9. **APK 外链全静默失效** —— Android WebView 默认丢弃 `window.open`/`target=_blank`（BridgeWebChromeClient 未实现 onCreateWindow）。修：MainActivity 继承 BridgeWebChromeClient 覆写 onCreateWindow，临时 WebView 接住 transport 拿 URL，http(s) 转 ACTION_VIEW。
10. **流中断零提示** —— `ApiError('interrupted','')` 空 message → describeReply 返回 null → 用户只看到半截正文无任何失败标记。修：interrupted 带可翻译兜底文案（`replyInterrupted`）。
11. **搜索路线 'none' 静默降级** —— 引擎没配 Key 时 route='none' → searchExecution=undefined → DeepSeek 下 service.ts 误声明官方 web_search（用户选了百度被静默换掉）。修：'none' 显式映射 'external' + 失败上下文 + 来源条失败标记。

### P2（边界/竞态/泄漏/体验）

12. **stopped 回合曲线锯齿** —— computeCurve 对无戳消息按正文标签回退，stopped 回合未结算 → 涨了又回落。修：回退解析只认 done 消息。
13. **续写记忆计数按全文重复累计** —— settleGalMemory 对续写 reply 计全文长度（原文算两遍），memInjectEvery 提前灌满。修：continueReply 记 baseLen，结算按清洗后文本增量累计。
14. **regenerate/continue/retry 重复累计用户字数** —— 各起新 streamReply，memoryTurnCounted 局部守卫失效。修：addMemoryTurnChars 按消息 id 去重。
15. **删除会话/导入替换不清理 genImages** —— 孤儿 Blob 按整图体积累积。修：removeSessionData 遍历 done 块删 genImage；commitStaging 事务清 genImages。
16. **APK 百度预搜停止键最长无响应 30s** —— CapacitorHttp 不接 AbortSignal。修：Promise.race abort 竞速 + 监听器清理。
17. **SSE 尾帧丢失** —— 服务端 `data: {...}` 后直接关连接（无结尾空行），最后一帧按规范被丢弃。修：end() 对 hasData 补一次 dispatch。
18. **半截词尾巴正则过宽** —— `[pi` 起头的任意方括号词（如 `[pick it up]`）把流式正文整段隐藏。修：半截词限定为 picture_prompt/picture_drawing 的真前缀；闭判改带空格容错正则。
19. **同回复多对生图标记只取第一对** —— 其余对被 strip 静默蒸发。修：extractGalImageRequests 按序 zip 全部对，每对各生一张。
20. **sanitizeGalText 剥离顺序** —— picture 标签体内误写的 affection/memory 暗号先结算后剥离。修：先剥生图标签再提取（记忆计数也随之不含生图提示词）。
21. **中途关生图渠道的静默吞标签** —— settle 门控提前 return 不剥标签，显示层照剥 → DB 与显示不一致。修：所有不触发分支统一 stripCompletePairs 入库。
22. **重演/换会话表情残留** —— vendor `lastSeenEmotion()` 闲置，上一会话最后表情带到新会话。修：setHistory 后 `setEmotion(lastSeenEmotion()||'')`。
23. **两类通知卡同坐标硬叠** —— 记忆通知与生图通知各自排队互不知晓，同 top/z-index。修：生图通知移到顶部右侧。
24. **缩略图放大 revoke 竞态 + APK 打不开** —— blob 新窗口 vs 自动消失定时器 revoke。修：新增应用内 Lightbox（base/Lightbox.tsx），通知卡点缩略图同时置展开态暂停消失。
25. **removePersona 死代码残留脏键** —— set 之后判断恒真，`writeActive('')` 不可达。修：wasActive 前置记录。
26. **PersonaEditor 并发选图互相覆盖** —— 回调以渲染期旧 draft 为基。修：三处改函数式更新；预设 id 改 createId()（原 `p${length}` 删后必撞）。
27. **原版 UI 打开 Gal 会话显示协议标签字面量** —— 显示层只滤生图标签。修：view.ts text 块显示前过 sanitizeGalText。
28. **TestOverlayPanel 去重死循环** —— 新→旧数组 reverse 后旧→新遍历首步 break，新事件漏报 + 清空监控台后第一条永不显示。修：差集直算 + seen 统一刷新。
29. **监控台生图调用显示成「测试」** —— kindLabel 缺 'image' 分支。修：补 case（i18n 键本来就有）。
30. **「你的称呼」无法清空** —— 受控输入删光瞬间被 setUserName 回填默认名。修：本地 draft + onBlur/Enter 提交。
31. **reduced-motion 残留 2 处** —— VoiceButton/ReadingBars 的 @media reduce 块漏拆（违背 OS 不越权原则）。修：全删。
32. **Modal 无焦点陷阱** —— aria-modal 声明与行为矛盾。修：打开记录焦点/容器 focus/Tab 环绕/关闭归还。
33. **加固与健壮性** —— TestOverlayPanel 拖动条 touch-action:none；serve-dist.mjs 端口占用可读报错；index.html 最小 CSP（script/style inline、img 远程+data/blob、connect 任意主机、frame self）；`void upsertPersona` 吞 rejection → catch 提示。

### 恢复（WIP 引入的回归）

34. **手机模拟器整包回滚** —— 生图 WIP 把 v1.0.1 已上线的 mobile-frame.html + PhoneSimSetting + 双语 i18n 键全删了。已全部恢复并与 P1-4 的构建修复配套验证。

## B. 历史坑位（修一次记一次，按子系统归档）

### 数据落盘

1. **好感度曲线恒平（v0.1.11 事故）** —— settle 把 `galAffection` 写进 updateSession 的 messages map，但 finally 的 `updateReply(sessionId, reply)` 用内存 reply 对象整体替换该消息（对象上没有这个字段）→ 落库前被抹掉。修：盖戳直接盖在内存 reply 上（引用共享随 finally 落盘）。**教训：流式回合内一切要落库的旁路数据都必须长在 streamReply 的 reply 对象上，或排在 finally 落盘之后走 updateReply/persist 通道。**
2. **删除后写回复活** —— 删会话时流还在收尾，persist 把会话写回。修：`deletingSessions` 先登记再 abort，persist 对删除中会话短路 + `waitForIdle`。
3. **genImages 孤儿** —— 见 A-15。

### 人设与协议

4. **upsertPersona 替换式语义（v0.1.11 大坑）** —— normalize 展开输入缺省归默认值，只传 `{id, background}` 把立绘/差分/backgrounds 全清掉。修：所有调用点全量展开只覆盖目标字段。**教训：任何"更新部分字段"的 upsert 都要先确认 normalize 的缺省语义。**
5. **记忆暗号自锁（v0.1.11 接正）** —— 协议块跟着注入节奏走，非注入回合模型看不到协议说明 → 暗号永远不写。修：协议与清单分离，协议每回合恒拼。
6. **`^\s+\n` 吞空行** —— `\s` 含换行，行尾空白正则必须用 `[ \t]+\n` 口径。stripTagsForSpeech 与 vendor sanitizeText 都保持该口径。
7. **提示词模板相邻占位符** —— 占位符匹配用环视 `(?<!\{)\{(\w+)\}(?!\})`，普通 `\{(\w+)\}` 会在 `{{a}}` 处误配。

### vendor（galEngine/galStage）

8. **vendor.d.ts 全 any** —— tsc 拦不住签名错。已修案例：parseChoices 返回对象不是数组（A-1）、setTestMode 作用域断开（v0.1.11 曾 ReferenceError 崩舞台）。**教训：改 vendor 调用前 grep vendor js 的 return 形状。**
9. **lastSeenEmotion 闲置** —— 导入/重演路径要手动恢复表情（A-22）。
10. **memoryStore 对 DSHG 挂载点的拦截** —— `ensureGalMemoryDisplayStrip` 依赖 import 时序恰好成立（懒加载时 memoryStore 先于 galEngine 求值）；改动加载顺序时必须回归「台前剥标签、引擎解析不受影响」。

### UI/交互

11. **hover 触发的锚点不能 display:none（v0.1.11）** —— SessionItem ⋯ 菜单 portal 到 body 后，指针移向菜单、锚点失 hover 矩形塌成 (0,0)，ResizeObserver 把菜单钉到视口左上角。修：常驻占位（display:flex + opacity 0）hover 淡入。
12. **window 捕获层 stopPropagation 吃 portal 监听** —— 捕获阶段的 stopPropagation 会让 portal 浮层的全局监听收不到事件；全仓只允许 Select 的 captureEscape 一处（有意为之）。
13. **static 元素 vs 定位立绘** —— 来源条等 static 元素画在 z0 定位立绘之下，需 relative + z-index 提升。
14. **transcript 空洞穿透** —— 立绘直拖要求 transcript 中间层 pointer-events 穿透，改层级前先回归拖动。
15. **prefers-reduced-motion 不旁路动画** —— OS 偏好不越权（v0.1.10 全拆，A-31 捡漏 2 处）。
16. **portal 里的 IAB 多标签截图错位 / rAF 测不出合成器卡顿** —— 测试手段的坑：IAB 同地址多标签时截图可能对不上 controlled tab；rAF 正常不代表合成层流畅，动画验收以目测为准。
17. **舞台实例无全局句柄** —— vendor 舞台只能 DOM 采样/挂类验证，写自动化断言前先想清楚观察面。

### 构建/环境（Windows 特别注意）

18. **中文 bat 必须 GBK + CRLF，且 chcp 前全 ASCII** —— UTF-8 中文行在 GBK 控制台会吞回车把下一行粘成命令。
19. **PowerShell 5.1 对 UTF-8 无 BOM 按 ANSI 读** —— PS1 必须 UTF-8 BOM，中文注释独立成行。
20. **iconv 批量转码失败时管道后续仍退出 0** —— 必须「临时文件 + 成功才 mv」，否则截断文件。
21. **系统 JAVA_HOME/ANDROID_HOME 是坏路径** —— APK 打包必须命令行内联覆盖（值见 apk/README.md）；apksigner 同理。
22. **pnpm 非 npm** —— npm 会崩 Arborist。
23. **子代理遗留的 npx serve 实例攥着 dist 句柄 → EBUSY** —— build 前杀掉遗留静态服务器进程。
24. **findstr /r "a b" 的空格是"或"分隔** —— 两次 findstr 或 /c:"a b"。
25. **Electron GUI 子系统 console.log 不进父进程管道** —— 冒烟结果落盘（echo-smoke.ok），不要依赖 stdout。
26a. **本机 Electron app-mode 启动失败（2026-11-20 诊断，元凶=360 主动防御）** —— 现象：打包 exe 与源码 `npx electron .` 均 exit 3、无窗口、无 userData 目录、无日志无 dump；`ELECTRON_RUN_AS_NODE=1` 完全正常（binary 健康）；**最小 5 行 Electron 应用同样 exit 3、whenReady 永不触发**；`--echo-smoke` 启动探针（main.cjs 第一行落盘）不亮 → **app 层任何 JS 从未被执行**，死在 Chromium 引导之前。实锤：`ZhuDongFangYu.exe`（360 主动防御服务）+ `360tray.exe` 在跑、Windows Defender 已关；`--no-sandbox` 时 node 本体段错误佐证系统层注入/拦截。asar 完整性已验证（package.json/main.cjs/dist 齐全——注意 `grep '^\\dist'` 之类反斜杠模式不可靠，用 `grep -F '\dist' | grep -v node_modules`）。**处置：360 → 信任与拦截 → 把 `D:\DSHf\ChatBox\release` 加入信任区（或退出主动防御）后双击 exe 重试**；探针可区分「main.cjs 未加载」与「加载后失败」。昨日（11-19）CrashDumps 有 3 个 electron.exe dump——打包版从未成功运行过，不是本轮回归。另：electron-builder 自身的 app-builder 子进程也可能被 360 拖死（--dir 两次挂死 15 分钟零输出，改用 `asar extract/pack` 手术式换 main.cjs 验证通过）。
26b. **electron-builder + pnpm 把全套 node_modules 灌进 asar** —— build.files 只声明 dist/electron 也会默认附带 node_modules 生产依赖收集，pnpm 符号链接布局下收集器把 1 万+条目（含 oxlint/mermaid 等 dev 依赖）打进 asar，产物虚胖且打包慢。修：`build.files` 加 `!node_modules/**`（main.cjs 只用 node 内置模块 + electron，零运行时依赖）。
26. **IAB 与桌面浏览器 IndexedDB 完全隔离** —— APK 自测数据不会出现在 Edge，反之亦然。
27. **百度千帆无 CORS 头** —— 网页端必挂，APK 走 CapacitorHttp；**禁止全局 fetch 劫持**（会踩坏 SSE 流与 multipart）。
28. **deepseek_web_search 只认官方端点** —— 原生搜索路线只在 provider.kind==='deepseek' 时声明。
29. **三子代理并行撞 concurrency limit** —— 失败的那个等完工后补派，不要一上来就减并发。
30. **sed 全局改名会波及真实路径/历史产物名** —— 批量改名前圈定文件集。

## C. 验证清单（改完必跑）

```sh
npx tsc -p tsconfig.json        # 类型全量
pnpm build                      # 生产构建（顺带验证 CopyRspackPlugin）
node scripts/serve-dist.mjs     # :8091 起预览
# 浏览器冒烟：Splash→ENTER→设置七区渲染→演示模式整回合（旁白/台词/动作/好感）→手机模拟页可开
npx electron . --echo-smoke     # 冒烟：exit 0 + cwd 生成 echo-smoke.ok
# APK：npx cap sync android → gradle（内联 JAVA_HOME/ANDROID_HOME）→ apksigner verify --print-certs
```

审计代理分工模板（下次照抄）：核心流式（chat store/db/api/providers）｜Gal 舞台（galgame+gal/persona/prompt）｜进行中 WIP 专项（diff hunks 逐块）｜外围平台线（settings/i18n 对照/app+chatInput/electron/rspack/capacitor）。每代理报 `[P0/P1/P2] 文件:行号 — 问题 — 证据 — 修法` + 「已验证无问题」清单；文件所有权互斥再并行。

## D. 2026-11-21 九项需求修复（v0.2.x，本轮）

> 用户报 9 项问题，3 个子代理按文件所有权并行 + 主代理负责 store.ts/集成/真浏览器验收。
> 本节记录「为什么这么修」与新增坑位；改动面见 git log（本轮一次性提交）。

### 需求 → 实现速查

| # | 需求 | 实现 |
| --- | --- | --- |
| 1/7 | 提示词必须真正落盘、精简强化标签输出 | ① 提示词覆盖 localStorage+IndexedDB 双写、启动按 updatedAt 水合、v1→v2 迁移清「原样保存的旧默认」；② 每轮真正发出的 system+messages 落 `promptAudits` 表（清洗/截断/最近 30 条），监控台「提示词」顶部可看/导出核对标签要求是否真发出；③ 表情/好感度/COMPLIANCE/自检/记忆协议整体重写：程序指令化、漏写作废、逐字示例、长度 -21%/-29% |
| 2 | 新剧情自动把主立绘当图片附件发给模型、不限制模型 | DeepSeek 官方仍走 Files API file_id（草稿附件）；其他 OpenAI 兼容供应商在**首轮请求**里内联 base64 图片块（`api/types.ts` ImageBlockParam → openai.ts 转 image_url）；设置默认开 |
| 3 | 非 DeepSeek 思考链不显示「已思考（用时 X 秒）」/ 开关无效 | ReplyArea 标题改「以流里实际有思考块为准」（不再被 message.thinking=false 挡掉）；思考参数按 host 映射（OpenRouter/DashScope/硅基/火山/智谱/Kimi/DeepSeek 兼容口/OpenAI/xAI）+ 设置里自定义 JSON 覆盖 + 400 双级降级；解析补 reasoning_details/delta.thinking/content parts |
| 4 | 好感度从初始值算；缺 emotion/affection 标签自动重发 | 好感度基数本就是人设 affectionInitial（E2E 实测 10 + [affection+2] = 12）；新增**标签缺失自动重发**：本轮 done 后检测缺标签 → 把同样问题前加「请按照格式回复：」重发（最多 2 次），新回答替换旧回答；解析容错（全角/括号行/冒号裸数字） |
| 5 | 舞台测试模式「隐藏舞台」应变普通界面且不再半透明 | 删 0.35 观察态；隐藏 = stageVisibility(内存态) → App 卸载 GalgameStage、按原版分支渲染 SessionView/Welcome（galgameView 不变，人设/好感度协议照常）；原版 TestOverlayPanel 加「显示舞台」+ 状态提示 |
| 6 | 设置里深度思考长说明删掉 | settingsThinkingHint 精简成两句（供应商口径说明移到代码注释与「思考参数」高级项） |
| 8 | 一键导出对话 json/md/txt | 会话 ⋯ 菜单三格式；`exportSession.ts` 纯函数（可见分支、显示清洗、JSON 保留 rawText/思考、MD details 折叠、TXT 单行、文件名安全化+时间戳、UTF-8 charset） |
| 9 | 其他隐藏 bug | 舞台重演后选项按钮消失（setHistory 清 choices 但只有 live endTurn 重建 → 重演末尾补 endTurn({choices})）；PromptSection 预览记忆协议不走 resolvePrompt；全角协议标签在舞台/TTS 泄漏；`[affection:5]` 冒号裸数字被当绝对值导致跳变 |

### 本轮新增坑位（别踩）

1. **标签缺失重发绝不能用于续写** —— 续写请求末尾是 assistant 前缀，重置 reply.blocks 会把续写前正文一起丢掉，且「请按照格式回复：」会贴到历史提问上。判据：`!prepared.prefix`。
2. **主立绘 dataURL 别用 fetch 解** —— 页面 CSP `connect-src *` 不含 `data:`，`fetch(dataURL)` 可能被拦；直接正则拆 `data:<mime>;base64,<data>`（http(s) 图才走 fetch）。
3. **思考链标题不能看请求开关** —— 混血/强制思考模型在开关关时照样吐 reasoning；标题必须按「流里有无 thinking 块」判定，否则只剩思考正文没有「已思考（用时 X 秒）」头。
4. **OpenAI 兼容的思考参数是雷区** —— 严格 API 对未知字段直接 400。只对能可靠识别的 host 发；发送后 400 且文案像未知参数/多模态拒绝时逐级降级（去图 → 去思考参数，最多 3 次 POST）；自建 vLLM/Ollama 用设置里的自定义 JSON。
5. **vendor 舞台是 open Shadow DOM** —— 自动化/探针必须递归穿透 shadowRoot 才能拿到输入框（`.dshgal-input`）；`document.body.innerText` 也看不到台词。
6. **「隐藏舞台」不是 display:none** —— 旧实现只藏舞台宿主，App 仍渲染 GalgameStage、底下没有界面 → 整块白。正确做法：隐藏 = 卸载舞台 + App 按普通分支渲染（session ? SessionView : Welcome）。
7. **vendor setHistory 清空选项且不重建** —— 换会话/重演后末回合选项按钮消失；重演末尾补一次 `endTurn({choices})`（speak 传空，操作条 setHistory 已挂过）。
8. **提示词覆盖的旧默认迁移必须逐字比对** —— 旧版面板会把用户没改过的默认文本存成覆盖，新默认永远不生效；只删与旧全文完全相等的键，真改过的（哪怕一个标点）保留。
9. **监控台提示词预览必须走 resolvePrompt** —— 直接调 `memoryProtocolPrompt()` 会绕过用户覆盖，预览与真实请求不一致（已修）。
10. **好感度冒号裸数字启发式** —— `[affection:5]` 旧语义是「当前值 C」，但模型更常把增量写成冒号格式。|N|≤15 按增量、>15 仍按旧绝对值；阈值取 AFFECTION_DELTA_MAX。

### 本轮验证方式（可复现）

- `cd ChatBox; pnpm run type` → 0 错误；`pnpm build` → Rspack compiled successfully。
- 真浏览器 E2E：`node D:\DSHf\_e2e\run.mjs`（harness 在仓库外，不属于构建产物）——
  headless Edge + CDP 驱动 http://127.0.0.1:8090，内置假 OpenAI 兼容 SSE 供应商（首轮故意不写标签、重发轮写标签），
  覆盖：主立绘进请求（image_url base64）、system 含标签要求、缺标签自动重发两请求且前缀正确、好感度初始+增量、
  思考链落库与普通模式「已思考（用时 X 秒）」展示、测试模式隐藏舞台→普通界面→显示舞台、三格式导出落盘、
  提示词覆盖双写与生效、页面无未捕获异常。**38 项断言全绿。**
- 注意：E2E 会起 `:8199` 假供应商与 `:9223` CDP（临时 profile），跑前别占这两个端口。


## E. 2026-11-21 追加修复（标签隐藏/历史样例 · 追赶精简 · MiMo 思考开关）

> 用户追问三件事：① 好感度/表情看起来没问题，是不是「隐藏了表情标签展示」导致的错觉？② 「追赶」是什么、酌情删减；③ MiMo 模型思维链怎么开关。2 个子代理（emo-audit / chase-trim）+ 主代理（MiMo、文档、E2E）并行。

### E.1 结论（给未来的自己）

1. **显示层藏标签 ≠ 功能没生效**：`view.ts` 的 `sanitizeGalText` 只影响正文渲染；入库 `rawText`、好感度/记忆结算（`store.ts` 读 `reply.blocks`）、导出 JSON 都保留原文。舞台 ♥ / 好感曲线 / 立绘差分本来就有反馈，普通界面此前没有「本轮到底写没写」的证据 → 补了消息底部徽章 + 测试面板「本轮标签」。
2. **真正的元凶是「发给模型的历史把标签样例剥光了」**：修复前 `toAssistantParam` 对每条历史 assistant 正文做 `sanitizeGalText`，模型在上下文里看不到自己上轮怎么写，只剩 system 自检 + 本轮 user 提醒，长对话必然漂移。修：`HISTORY_FORMAT_TAG_ROUNDS=3`，最近 3 轮保留 `[emotion:…]`/`[affection+X]`，更早轮次与生图/记忆/旧绝对值格式照剥；续写前缀也保留。代价：每轮上下文 +20~40 字；副作用：模型可能沿用上轮表情/语气，已在 COMPLIANCE 第 1 条补「每轮按当下情绪重新判断，别照抄上一轮」。「缺标签自动重发」复用同一套历史构造，天然带「上一轮真写过」的样例。
3. **「隐藏舞台」不是 galgameView=false**：测试模式隐藏只是卸载舞台（App.tsx），协议注入/结算照旧；`galgameView=false` 才是纯净模式（三处结算 + 协议注入全跳过，硬边界，别改）。
4. **追赶 = 积压加速**：流式到达快于打字机时 queue 积压，追赶就是快进。手动开关（恒 4× + 停顿压 30%）与自动（>4 段 2→5×）重复且互相覆盖（积压 ≥9 段时手动反而更慢）、刷新复位、无倍速反馈 → 删手动，只留自动。
5. **MiMo 思考默认是开的**（mimo-v2.6-flash / pro / pro-ultraspeed），必须显式 `thinking:{type:"disabled"}` 才关得掉；`thinking` 不是标准 OpenAI 参数但写在 body 顶层即可；思考模式平台强制 temperature=1.0 / top_p=0.95；`reasoning_content` 在 delta 里流式返回（现有解析器兼容）。只对 `xiaomimimo.com` + v2.6 系发参数，老模型名（mimo-v2-flash）不认该字段会 400。

### E.2 新增坑位（别踩）

11. **改历史清洗前先分清三个口径**：显示口径（剥标签）≠ 上下文口径（最近 N 轮保留样例）≠ 结算口径（永远读原文）。三者混用就会出现「UI 没有标签 → 以为模型没写 → 去改提示词」的误诊。
12. **留存标签样例必须白名单**：只留 `[emotion:…]` 与增量 `[affection+X]`；生图（上百字）、记忆长内容、旧绝对值好感格式回灌只会撑上下文/教错格式。续写前缀例外——它就是本轮正文，保留。
13. **播放器只留一条倍速通道**：自动追赶（按 queue 深度）已覆盖需求；再叠手动开关会互相覆盖且刷新复位，用户只会问「追赶是什么」。
14. **默认开思考的模型必须显式关**：MiMo v2.6 / GLM-5.3 这类「默认 enabled」的模型，不发参数等于永远开；发参前要确认模型代际（老代不认该字段会 400），并保留 400 降级链。
15. **徽章/诊断 UI 别进生产正文**：`GalFormatBadge` 只在 Gal 模式 + 启用人设 + 消息 done/stopped 时出现（纯净模式 / 流式中不出现），避免把「诊断证据」变成新的视觉噪音或假警报。

### E.3 验证

- `pnpm run type` 0 错误；`pnpm build` → Rspack compiled successfully。
- 真浏览器 E2E：`node D:\DSHf\_e2e\run.mjs` → **40 passed / 0 failed**（本轮新增两条：隐藏舞台后消息底部「表情 微笑 · 好感 +2」徽章且正文不泄漏标签；第二轮请求的 assistant 历史保留 `[emotion:…]` / `[affection+…]` 样例）。
- 参数映射核对：编译 `providers/types.ts` 后跑脚本验证 MiMo 开/关、v2 老模型不发、OpenRouter 走 `reasoning`、自建 host 不发、自定义 JSON 覆盖。

## F. 2026-11-21 追加（深色侧栏 · 舞台思考态 · 土豆服务器/可爱报错）

> 用户三件事：① 舞台控制件（预设/附件/语音、朗读/复制/重演、搜索/发送）太丑，要「几个方案，问我」；② 深色模式开了侧栏没变暗；③ 舞台等模型时对话框显示省略号，超过 10s 要显示「{角色}正在殴打土豆服务器中…」，报错统一可爱化。

### F.1 结论（给未来的自己）

1. **深色侧栏不暗是「皮肤写死浅色」**：`Sider.module.css` 的 `.gal` 段注释原文就是「固定浅色、颜色全部写死在本作用域内，无视深色主题切换」——学园清新皮肤把奶油白/淡蓝硬编码进了侧栏、月历、菜单、删除弹窗。修：新增 `theme.useGalSkin()` 统一 gate 四个入口；先按「深色回落 `--dsw-*` 令牌」落地，用户随后明确要求保留手账味 → 改成双配色（浅色奶油纸片 + 深色「夜间学园」，见 F.4）。
2. **舞台 thinking 态此前根本没生效（本轮才发现）**：`GalgameStage` 的「会话重演」effect 先给 `turnRef` 预置了末回合，同一帧里 `driveTurn` 看到同 id 就不调 `beginAssistant` → 新回合一直停在 idle：省略号不出现、思考计时不启动、10 秒提示也无从触发（慢响应实测抓到 state=idle）。修在重演 effect 尾部：末回合 `pending|streaming` 时补一次 `beginAssistant`。
3. **10 秒土豆服务器**：`setStatus` 的思考计时器改成常开（秒数文字仍受「思考计时」开关控制），10s 起在 `els.slow` 写「{角色名}正在殴打土豆服务器中…」；`setThinkSeconds(false)` 不再停表，只清秒数。
4. **可爱化范围**：舞台 toast（发送失败/附件/语音/朗读/场景）逐句换口吻；舞台里的模型调用失败用 `classifyStatus` 映射成一句可爱旁白（`appendBeat` 推进对话框）。技术原文只进监控台；普通聊天界面保留可操作的技术文案（API Key/充值/重试按钮），不硬涂可爱。
5. **UI 美化先给方案**：三个方向（A 玻璃胶囊 / B 细描边极简 / C 学园手账夜间版）已出对比截图，等用户选定再落 vendor CSS（`dshgal-*` 那套 ghost 小钮/回合操作条/发送钮）。

### F.2 新增坑位（别踩）

16. **主题皮肤入口只能有一个**：`useGalSkin()` 是唯一判定；组件里各自判 `galgameView` 迟早漏一处，深色界面就会白一块。改皮肤时搜 `styles.gal` / `variant={…'gal'}` 全量核对。
17. **舞台两个 effect 的初始化顺序**：重演 effect 在 driveTurn 之前，预置 `turnRef` 会吞掉 `beginAssistant`。任何「重演后仍在流式」的路径（切会话/切分支/刷新回舞台）都要补 thinking 态，否则三点、思考计时、超时提示全哑。
18. **计时器别跟显示开关绑死**：秒数可以关，但超时提示必须一直跑——`setThinkSeconds` 只清文字、不停表。
19. **错误提示别只 toast**：thinking 三点要靠队列收尾（`appendBeat` / `endTurn({status})`），toast 不改变对话状态；只弹 toast 会让三点永远转。
20. **设置里的技术输入要写清格式**：本轮前一个问题就是「思考参数」只报「不是合法 JSON」——用户写 JS 对象字面量（键没引号）当然被拒。文案要点明「键名和字符串都要英文双引号」并给示例，否则用户以为校验器坏了。

### F.3 验证

- `pnpm run type` 0 错误；`pnpm build` → Rspack compiled successfully。
- 真浏览器 E2E：`node D:\DSHf\_e2e\run.mjs` → **40 passed / 0 failed**（思考态修复后重跑一遍确认无回归）。
- 慢响应实测（`D:\DSHf\_e2e\slowcheck.mjs`，假供应商延迟 12s）：2s 时 `state=thinking`；10.8s 时 `slowText=「测试角色正在殴打土豆服务器中…」`、display=block、dots=inline-flex；回复后清空。第二次请求返回 500 → 对话框旁白「服务器打了个喷嚏，稍后再试一次吧」、`state=waiting`（三点收敛，不再卡住）。
- 深色/浅色截图：侧栏深色 bg `rgb(27,27,28)`；浅色仍挂 `gal-` 皮肤类。截图在 `D:\DSHf\_e2e\shots\{dark-gal,light-gal,slow-hint,ui-options}.png`。
### F.4 追加（同日第二轮）：舞台方案 C + 夜间学园配色

用户选了「学园手账 Cozy」并要深色配色，于是：

1. **舞台控制件改成方案 C**：一排 composer 小钮 = 半透明纸片胶囊 + `::before` 彩色呼吸点（预设/附件蓝、语音粉、搜索紫），悬停淡粉描边；发送钮由「品牌蓝圆钮 + ➤」改成蓝→紫→粉渐变「发送」胶囊；回合操作条/分支切换器换暖粉 hover。浅色舞台有 `.is-light` 日间纸片覆盖；`.has-bg`（亮壁纸）先给不透明底再被 `.is-light` 覆盖。
2. **夜间学园配色**：`useGalSkin()` 不再限浅色——深色下各 module.css 用 `:global(body[data-ds-dark-theme]) .gal` 覆盖：侧栏深靛渐变 + 蓝紫描边 + 淡粉点缀（`#7f9cff` / `#ff9db8` / `#b59dff`），月历/菜单/弹窗同套；浅色规则一条未动。

#### 追加坑位

21. **CSS Modules + `:global(body[data-ds-dark-theme]) .gal` 嵌套可用**（rspack 编译通过），但 `::before` 造呼吸点后别忘了给按钮 `gap`，否则圆点和文字粘在一起。
22. **`.has-bg` 与 `.is-light` 的层叠顺序**：C 的浅色覆盖必须写在 `.has-bg` 之后（同特异性靠顺序赢），否则亮壁纸下会落回深色玻璃底。
23. **皮肤 gate 从「浅色才启用」改成「Gal 就启用」时，要同时补深色覆盖**，否则立刻回到白底老问题——gate 与配色是一对，不能只改一处。

#### 追加验证

- `pnpm run type` 0 错误；`pnpm build` 编译通过；E2E 回归继续 40/0。
- 截图：`dark-gal.png`（夜间学园侧栏 + C 控件）、`light-gal.png`（日间纸片 + 奶油侧栏）、`slow-hint.png`（C 样式 + 预设/附件/语音/搜索/发送全钮 + 土豆服务器提示）。

## G. 2026-11-21 追加（记忆暗号真 bug · 近因强化 · 新供应商/Coding Plan · 本地转发代理）

> 用户三件事：①「调用其他模型时模型一直不输出 memo 等标签，怀疑提示词没落实」；②新增豆包 / MiniMax / Moss API / StepFun 供应商；③尽量兼容各大厂商 Coding Plan（GLM/Qwen/Kimi/MiniMax/百度/商汤）。分工：2 个调研子代理 + 1 个记忆审计子代理 + 文档子代理 + E2E 子代理，主代理负责记忆链路与供应商/代理落地。

### G.1 结论（给未来的自己）

1. **「提示词没落实」不成立，真正的元凶是结算 bug**：`5e8c52e1`（全仓审计 33 项，2026-11-20）把 `settleGalMemory` 从传原文 `text` 改成传 `parsed.text`——而 `parsed.text` 是 `sanitizeGalText` **剥掉暗号后**的干净正文，`settleMemoryActions` 内部再 `extractMemoryActions` 永远拿到空动作列表 → `applyMemoryActions` 从未执行，**模型写了的 `[memory:save]`/`[memory:del]` 自那版起全部静默丢失**。显示层又统一剥标签，用户既看不到标签也等不到「已记忆」通知 → 现象就是「模型不输出 memo」。表情/好感度不受影响（结算直接读 `parsed.emotions/affection`，不需要二次解析）。修法：`memoryStore.ts` 新增 `settleMemoryActionList(actions, char)`，`store.ts` 传 `parsed.memory.actions`；旧 `settleMemoryActions(rawText, char)` 保留。
2. **记忆协议缺「近因通道」**：修复前只有 system 中段一段协议，表情/好感度却有「system 末尾 + 每轮 user 末尾」两条提醒。修：`protocol.ts` 新增 `MEMORY_REMINDER/buildMemoryReminder`，system 末尾与每轮最后一条 user 末尾各贴一次（用户消息带 `[memo]` 时追加强制行）；协议文案重写为「控制指令不是台词 + 每轮发送前自检」。
3. **历史里看不到自己写过的记忆样例**：表情/好感度最近 3 轮保留样例，记忆此前任何轮次都被剥光。修：`reply.ts` 最近 `HISTORY_MEMORY_TAG_ROUNDS=2` 轮保留**压缩后**暗号（`compactMemoryTags` 内容截 32 字 + 省略号），更早轮次照剥；续写前缀保留。
4. **`[memo]` 强制轮纳入自动重发**：`inspectMissingFormatTags` 把缺标签判据扩展为 emotion/affection/memory 三类；带 `[memo]` 却没 `memory:save` 时复用「请按照格式回复：」重发链路（上限仍 2 次）。**不变式：没有 `[memo]` 的普通回合不因「没记东西」重发**，否则每轮都倒逼模型写记忆。
5. **Coding Plan 的硬约束是 CORS，不是协议**：实测六家里只有商汤返回 `Access-Control-Allow-Origin`，其余浏览器直连必被拦。本应用无后端，所以在三条本地线的静态服务器上挂同源转发端点 `/__echo_proxy`（`electron/proxy.cjs`），客户端 `networkProxy.ts` 惰性探测、命中即走、未命中退化直连。
6. **自定义 Anthropic 兼容供应商（`kind:'anthropic'`）**：各家 Claude Code 套餐的端点口径差异集中在鉴权头/版本头/必填字段/思考字段/错误体。适配器统一处理：双发 `x-api-key`+`Bearer`、恒发 `anthropic-version: 2023-06-01`、补 `max_tokens`、`latest_reminder` 折进 system、400 按「去思考→去自定义参数+降 max_tokens」三级降级、错误体兼容 Anthropic/DashScope/智谱 `{code,msg}`、`/models` 404 视为端点不提供。

### G.2 新增坑位（别踩）

24. **结算函数拿到的是「清洗后文本」时，绝不能再拿去二次解析动作**：`sanitizeGalText` 一类「解析+剥离」复合函数，其 `text` 输出已经不含标签。要么把解析出的 actions 直接传下去（本轮修法），要么传原始文本；两种混用就是「静默丢功能 + UI 看不出异常」的最坏组合。审这类代码时先看变量名后缀（`parsed.text` vs `text`）。
25. **「显示层剥标签」不能当「模型没写」的证据**：三个口径必须分清——显示（剥）、上下文（最近 N 轮保留样例）、结算（读原始块）。判断模型到底写没写只看 `reply.blocks` 原文 / 审计快照 / 导出 JSON。
26. **改内置提示词默认文本必须三件套**：同步 `promptOverrides.ts` 的 LEGACY 迁移表 + 升 `OVERRIDES_VERSION` + 把旧文本登记进去。否则用户旧版「原样保存过的旧默认」会永远顶掉新文案（迁移只删逐字相等的键）。
27. **Anthropic 兼容口（Coding Plan）五个必踩**：`max_tokens` 必填；`latest_reminder` 不是标准角色（会 400）；各家 thinking 字段不统一（GLM `thinking.type`、MiniMax `output_config.effort`/强制思考、StepFun `output_config.effort`）；不少网关没有 `/models`（校验要宽容 404）；智谱等会出现 **HTTP 200 + 错误 JSON body**（不能只看状态码）。另外套餐 Key 与端点/套餐严格配对，混用即 401/403。
28. **转发代理的三个实现细节**：Node fetch 会自动解压上游响应，回写前必须去掉 `content-encoding/content-length`；SSE 必须 `res.flushHeaders()` 否则首包被攒住；自定义头闸门（`x-echo-proxy`）能防「任意网页借本机代理打内网」——跨站要带它必须先过预检，而预检会被 Origin 校验挡下。
29. **代理只给文字模型请求用**：DeepSeek 文件上传（multipart）、生图、检索保持直连——这些链路 CORS 早已验证可用，把大 body 塞进转发只会引入新风险。

### G.3 验证

- `pnpm run type` 0 错误；`pnpm run build` → Rspack compiled successfully。
- 浏览器 E2E：`node D:\DSHf\_e2e\run.mjs` → **60 passed / 0 failed**（原 40 条回归 + 本轮新增 20 条：system 含长期记忆协议/【记忆自检】、本轮 user 末尾含记忆自检、记忆结算真入库、历史保留压缩记忆暗号、Anthropic 通道 URL/鉴权头/版本头/max_tokens/system/无 latest_reminder/流式渲染、设置页接口类型与「新供应商/Coding Plan 预设」下拉 UI）。
- 本轮专项（真浏览器，独立脚本）：`node D:\DSHf\_e2e\lead-check.mjs` → **27 passed / 0 failed**（system 含【长期记忆协议】+【记忆自检】；本轮 user 末尾含【记忆自检】且带 [memo] 时含强制行；带 [memo] 缺暗号 → 3 个请求（原+2 重发），第 2 次带「请按照格式回复：」、第 3 次带强制行；记忆 `localStorage chatbox:memory` 入库；无 [memo] 普通回合只 1 请求；下一轮 assistant 历史保留压缩暗号样例；自定义 Anthropic 供应商：URL/三个头/max_tokens/system/无 latest_reminder/流式渲染/记忆入库全通）。
- 代理自测：`node D:\DSHf\_e2e\proxy-quickcheck.mjs` → 13/13（ping、GET/POST、SSE 首包 5ms、上游错误透传、file:// 拒绝、缺 url 400、Origin 403、缺 `x-echo-proxy` 403、`ECHO_DISABLE_PROXY`）；`node D:\DSHf\_e2e\preview-proxy-check.mjs` → 预览服务器代理与静态资源全通；dev server `/__echo_proxy?ping=1` 返回 `{"ok":true,"transport":"echo-proxy"}`（转发到火山方舟拿到真实 401，说明链路通）。
- 调研报告：`docs/research/providers-new.md` / `coding-plans.md` / `memory-tag-audit.md`；本轮完整说明 `docs/release-v0.2.4.md`。

## H. 2026-11-21 追加（设置页下拉白底白字 · [memo] 台前隐藏）

> 用户两件事：①「这个纯白的选平台的页面能不能修了」（截图：深色主题下「预设」下拉只有高亮行可读，其余选项白底白字）；②「在所有模式下，我不要看到 memo 标签」。

### H.1 结论（给未来的自己）

1. **原生 `<select>` 的弹出层不吃应用主题**：弹出层由浏览器/系统绘制，而设置页 CSS 里 `.field select { color: var(--dsw-alias-label-primary) }` 深色主题下是接近白色（#f9fafb），弹出层背景却是系统浅色 → 白底白字。改 `color-scheme`/给 `option` 设色都只能「赌」具体平台/版本的渲染实现，**唯一稳的修法是换成应用内下拉**。
2. **设置页下拉统一到 `components/base/Select.tsx`**：新增 `variant="field"`（34px 直角描边、与 `.field input` 同款）、`block`（满宽）、`size="s"`（30px，记忆页工具条）、`menuAlign`；菜单仍然 portal 到 body（z-index 1050 > Modal 1000 > Menu 900），颜色全部走 `--dsw-specific-menu` / `--dsw-alias-label-primary`，深/浅主题都对。共替换 7 处：供应商（搜索方式/接口类型/预设）、生图（尺寸/协议）、记忆（类型筛选/表单类型）。同时补回原生控件自带的键盘能力：Enter/Space/↑/↓ 打开，↑/↓/Home/End 移动，Enter 选中，Esc/Tab 关闭，`aria-activedescendant` 暴露高亮项（替换原生控件不能把可达性一起换掉）。
3. **`[memo]` 属于「请求侧信号 + 台前噪音」**：它只是用户侧的强制记录标记，对用户没有阅读价值。剥离必须只发生在显示层：`stripMemoMarkers()` 接到用户气泡/复制、`sanitizeGalText`（原版 UI/导出/历史样例）、舞台 `DSHG.sanitizeText` 补丁、客户端兜底会话标题；**识别强制轮仍读消息原文**（`store.ts` 的 `hasMemoMarker(question.content)`），否则剥掉标记会连「本轮必须写 `[memory:save]`」的约束一起丢掉。

### H.2 新增坑位（别踩）

30. **「白底白字」类问题先问「弹层是谁画的」**：原生 select/date/file 控件的弹层、系统级 toast、移动端键盘候选项，都不受页面 CSS 令牌控制；深色主题下给原生控件设浅色文字，等于给自己埋白底白字。表单控件统一用应用内组件（`Select`/`Menu`/`Modal`），别在原生控件上刷 token。
31. **剥离协议标记时先分清「请求侧/显示侧」**：同一段文本在 请求（原文）、上下文（最近 N 轮样例）、显示（剥干净）、导出（`text` 清洗 + `rawText` 原样）四个口径里要求不同。`stripMemoMarkers` 只进显示/导出 `text`，绝不改 `message.content` 原文，否则 `[memo]` 强制轮识别、重发链路、审计快照全部失真。
32. **剥「用户自写标记」要处理整行与回显两种残留**：整行只有 `[memo]` → 整行删掉（否则留空洞）；行首标记 → 收掉行首空白；模型复述强制行（「本条消息含强制标记…」）→ 整行不发（只可能是提示词回显）。只做 `replace('[memo]','')` 会留下「（本条消息含强制标记 ：…）」这种残句。
33. **改 E2E 断言前先确认控件形态变了**：旧断言按 `select.options` 读原生下拉；换成应用内组件后要按 `button[aria-haspopup=listbox]` → `[role=listbox]`/`[role=option]` 读，并且**点开后要等一帧再读**（React 状态更新是异步的，同一个 evaluate 里点完立刻读会拿到空列表——本轮第一次跑就踩了这个，菜单 `ok:false no-listbox`）。
34. **舞台是 Shadow DOM + vendor 直接 textContent 渲染，清洗链路和原版 UI 不同**：用户台词（`setHistory` 的历史气泡、`addUser` 的实时气泡）与操作条「复制/朗读」文本（`speak`）都不经过原版 UI 的 `sanitizeGalText`。原版气泡干净 ≠ 舞台气泡/复制也干净——v0.2.4 只读审计实测：切会话重演后舞台历史气泡会露出用户台词里的 `[memo]`，末回合「复制」会把 `[emotion:]/[affection+]/[memory:]/[memo]` 原文写进剪贴板。规则：**vendor 只负责渲染，清洗留在 `GalgameStage` 驱动层**（用户文本 `stripMemoMarkers`；speak 用 `DSHG().sanitizeText(...)`）。
35. **`useAnchoredPosition` 的 maxHeight 分支曾经忽略 `align`**：带 `maxHeight`（Select 恒带 320）时定位只算 `top/right`，`align` 参数与 Select 的 `menuAlign='start'` 形同虚设——满宽表单下拉的菜单永远贴右展开（视觉上像缩进了一截）。v0.2.4 改为该分支也走 `alignLeft(...)`，满宽下拉菜单左对齐触发器。

### H.3 验证

- `pnpm run type` 0 错误；`pnpm run build` → Rspack compiled successfully；`pnpm run lint` 无新增问题（存量 vendor/历史 ESLint 噪音不计）。
- 浏览器 E2E：`node D:\DSHf\_e2e\run.mjs` → **76 passed / 0 failed**（原 60 条回归全保留；设置页 3 条读原生 select 的断言改写为应用内菜单，另新增 19 条：下拉/主题 11 条——应用内菜单存在、无原生 select、菜单文字对比度 11.57:1、菜单左对齐触发器、选中预设回填 Base URL、Coding Plan 预设组、键盘 ↓+Enter 选中；memo/舞台 8 条——用户气泡隐藏 `[memo]`、界面不泄漏暗号、请求仍带 `[memo]`、舞台历史气泡干净、舞台清洗入口剥 `[memo]`/记忆暗号）。
- 深/浅主题观感截图（headless Edge，CDP）：`_e2e/shots/select-dark-preset.png`、`select-light-preset.png`（菜单左对齐触发器，文字/底色对比度 11.57:1 / 18.9:1）。
- 专项回归：`node D:\DSHf\_e2e\lead-check.mjs` → 27/27；`proxy-quickcheck.mjs` → 13/13。
- 只读审计子代理（`audit-worker`，GLM-5.3-Flash）：A 原生下拉残留 **0**；B/C/D 确认 8 条，其中 6 条当轮修掉（舞台用户气泡 `[memo]`（高）、舞台操作条复制泄漏标签（中）、服务端标题/导出文件名（低）、新增无键盘导航（因审计读的是打补丁前的版本，实际已实现）、`menuAlign` 失效（低）、`.field select` 死样式（低）），剩 2 条为确认无风险项/无害字符串（`Modal.tsx` 焦点陷阱里的 `select` 选择器、vendor 的 `tag==='select'` 判定）。

## I. 2026-11-21 第二轮（v0.2.5：后台性能 · 配置备份 · 人设唯一名/示例 · 自动朗读 · 重播 · 侧栏覆盖层 · 面板拖动）

> 用户一口气提了 8 件事：①切到别的软件/页面回来容易崩溃无响应（性能）②数据管理里一键导入/导出全部配置
> ③人设名不能重名（多打一个空格也不行，自动加（1））④测试模式悬浮球能改位置 ⑤开侧栏时舞台位置/尺寸不变（省性能）
> ⑥把现有人设改成通用女友提示词、去掉具体人名、作为示例人设一键加载 ⑦自动朗读（DeepSeek TTS，念完才切下一句）
> ⑧最新一条已有回复重播打字机动画+语音。分工：3 个子代理（配置备份 / 人设 / 侧栏覆盖层）+ lead 做性能/朗读/重播/测试面板/整合。

### I.1 结论（给未来的自己）

1. **后台卡死的元凶是「hidden 时逐 chunk 同步 flush」**：`store.ts` 流循环原本在 `visibilityState==='hidden'` 时直接调 `flush()`（代替 rAF），一次回复几十上百 chunk × (zustand set → React 渲染 → 舞台 DOM) 全在后台同步堆完；回前台主线程被淹没。修：hidden 期间 400ms 攒批、可见立刻补帧；舞台 hidden 不驱动；vendor 打字机 `dt>600ms` 跳段尾。
2. **配置备份的 bundle 必须给 personas 顶层补 id**：`PersonaExport` 交换格式本身没有 id，不补则「保留原 id」落空——重复导入会堆出重复人设（实测暴露后修）。
3. **人设名是记忆域键**：唯一化改名不能顺手迁移记忆（条目挂在旧人设名域），只能文档/注释写清楚；比较必须去掉**全部空白**（用户原话「哪怕多打一个空格也不行」），空名按「她」参与比较。
4. **自动朗读的 done 必须必达**：vendor `scheduleAfter` 等 `cbs.onAutoRead(text, done, fail)`，任何一条路径（无 Key / TTS 失败 / 用户推进取消）不回调 done，整段演出就永远停在 waiting。驱动层把「无 Key」按关处理 + 失败也 done + 取消句柄。
5. **重播 = setHistory 到目标之前 + 重新 commit/push 目标回复**：不是新数据结构，复用 vendor 打字机；临时强开 autoRead/autoAdvance 才能保证「重播必有语音」，必须恢复（下一回合/播完/180s 兜底）。
6. **舞台侧栏覆盖层只动 transform/opacity** 才能让舞台零重排；收起浮标要压过 vendor shadow 的 `:host`（z30）→ 覆盖层 z35。

### I.2 新增坑位（别踩）

36. **后台标签页不能逐 chunk 同步 flush**：rAF 在后台暂停是浏览器行为，不能拿「hidden 就用同步 setState」来替代——那等于把整条流式回复在后台渲染一遍。正确做法是攒批（如 400ms）+ 可见时补帧，并在 finally 清理定时器/监听。
37. **rAF 驱动的打字机从后台回来 dt 会是几秒**：按时间片补帧会在一帧内写几百次 DOM。必须设阈值（>600ms）直接跳到段尾；「回来时已经打完」比「补一段卡顿动画」好。
38. **vendor 的回调是白名单登记**：`create(options)` 里 `cbs = { onX: typeof o.onX === 'function' ? ... }` 逐个登记。新加回调只在调用点写 `cbs.onReplay?.()` 不够，必须同时登记进 cbs——本轮第一次跑 E2E 就是「重播按钮不出现 / TTS 0 次」，因为 cbs 表里没这两个键。
39. **React 状态更新异步**：E2E 里点开菜单/拖动后要在下一个 tick 再量 DOM；合成 `PointerEvent` 的 `setPointerCapture(pointerId)` 会抛 InvalidPointerId（没有真实指针），必须 try/catch。
40. **自动朗读测试不需要真 Key**：CDP `Fetch.enable` 拦截 `*api.deepseek.com/v1/tools/tts*` 返回静音 PCM + `Page.addScriptToEvaluateOnNewDocument` 注入「按 buffer.duration 触发 onended」的 AudioContext 桩，就能在 headless 里按真实时序验证「念完才推进」。
41. **配置备份文件带明文 API Key**：导出/分享前必须提醒；导入是覆盖语义且有二次确认，reload 前中断可能留下部分写入（设置项粒度小，风险有限但要在文档写清）。
42. **人设重名迁移要按 createdAt 升序**：否则哪份保留原名不确定，用户看到的改名结果随机；迁移必须落盘（`db.savePersona`）且不动 activeId。

### I.3 验证（v0.2.5）

- `pnpm run type` / `pnpm run build` 通过。
- 浏览器 E2E：`node D:\DSHf\_e2e\run.mjs` → **106 passed / 0 failed**（原 76 条全保留，本轮 30 条：自动朗读 7 条、重播 3 条、配置备份 8 条、侧栏覆盖层 3 条、人设 5 条、测试面板 2 条 + 前置等；TTS 与配置导入都用假服务/CDP 拦截，不依赖真 Key）。
- 专项：`lead-check.mjs` 27/27、`proxy-quickcheck.mjs` 13/13。
- 截图：`_e2e/shots/sider-overlay-{dark,light}-{open,closed}.png`。
- 子代理审计/验证：侧栏覆盖层（14/14 CDP 断言 + 4 张截图 + 原版模式回归）、配置备份（服务层 39/39 + 组件静态渲染 7/7）、人设（类型检查与实现自检，CDP 由 lead 在 E2E 补齐）

## J. 2026-11-22（v1.1.1：Gal 附件发送 · 首话立绘门控 · web 手机模拟 · 文案精简 · Electron 评估）

> 用户实机反馈 5 件事：①Gal 模式附件上传正常但发不出去（web/APK 共同，最严重）②首话立绘应 Gal 独有却混进普通模式
> ③web 新增手机模拟版 ④Electron 版本考虑一下 ⑤web 减少解释性文字。分工：2 个子代理（手机模拟 / 文案精简+Electron 评估）
> + lead 做附件链路与首话立绘门控、整合、回归。

### J.1 结论（给未来的自己）

1. **附件「选好了却发不出去」的根因是 CSP 拦 `fetch(dataURL)`**：`connect-src *` 不放行 `data:` 方案，浏览器直接 Failed to fetch；舞台附件与 `spriteToFile` 都栽在这（转换恒返回 null，驱动层再静默降级成"只发文字"）。dataURL 必须本地解码（新 `utils/dataUrl.ts`），http(s) 才 fetch。
2. **vendor `doSend` 要求文字非空**：只选附件不填文字点发送无效（web/APK 共病）。附件-only 发送必须允许 `onSend('', files)`。
3. **附件发送要等「全部草稿附件」**：首话立绘在冷启动就自动塞进草稿并上传中，只等本次新增 ids 会被 `prepareDraftMessage` 拦下 → sendMessage false → 静默发不出；失败时还会把用户附件误删。
4. **首话立绘有两个行为入口**（DeepSeek Files API 草稿附件 / 其他供应商内联 base64 图片块），门控必须两处都加 `settings.galgameView`；只改一处会在另一条供应商路线继续串味。
5. **手机模拟必须是 iframe 真视口**：容器里套 CSS 改宽度不会触发媒体查询，手机布局根本不会生效；iframe 同源加载应用自身才是真模拟（代价：第二个实例、共享持久化但不实时同步）。
6. **文案精简只改值**：i18n 键集合/占位符是编译期与 E2E 的双重依赖，压字必须逐键校验 zh≡en 并 grep E2E 断言字符串。

### J.2 新增坑位（别踩）

43. **CSP `connect-src *` 不放行 data:**：`fetch('data:...')` 在 Chromium 直接 Failed to fetch（控制台只有一行 CSP 拒绝）；dataURL→File 一律用 atob 本地解码。修复前 `spriteToFile__/舞台附件全部静默失败（catch 里 return null），用户只看到"附件没了"。
44. **静默降级比报错更难查**：`sendText` 原失败路径「撤掉附件 + toast + 只发文字」，用户看到的是附件消失而不是发送失败。失败要么 abort 并回填输入框，要么保留 chips 让用户重试；别把用户的东西丢掉。
45. **只等新增上传 ids 不够**：草稿里可能有别的在飞附件（首话立绘），`prepareDraftMessage` 要求 *全部* done；附件分支要 `getDraft().attachments` 全量等待，失败只撤 `tasks[id].status==='error'` 的。
46. **E2E 期间禁止并发改源码**：rspack dev server 开着 Live Reloading，任何文件保存都会整页刷新，正在跑的用例会集体假失败（本轮第一次 E2E 5 连败全是并发写盘导致；等写盘静默后重跑全绿）。
47. **设置区 UI 重排会打挂老 E2E**：v1.1.0 起「自动朗读」收进演出区「高级设置」折叠，而 `AdvancedGroup` 收起时 children 是 `null`（DOM 根本不存在）——断言要先把折叠点开，不能找 hidden label。
48. **手机模拟入口三重门控**：http(s) + `!Capacitor.isNativePlatform()` + `window.self === window.top`；缺一条就会在 APK / iframe 嵌套里出现递归入口（Electron 是内嵌 localhost，属 http 线，故意允许）。
49. **iframe 内是同一应用的第二个实例**：共享 localStorage/IndexedDB，但内存 store 各自独立（一边操作另一边不刷新看不到）；UI 上必须用一行短提示说明"与主窗口共用数据"。

### J.3 验证（v1.1.1）

- `pnpm run type` / `pnpm run build` 通过。
- 浏览器 E2E：`node D:\DSHf\_e2e\run.mjs` → **124 passed / 0 failed**（原 106 条全保留 + 18 条本轮；附件上传用 CDP Fetch 拦截返回假 file_id，不花钱、不需要真 Key）。
- 专项：`_e2e/_probe/gal-attach.mjs` 复现脚本（修复前：Gal 纯附件点发送无反应 / 文字+附件静默丢附件，CSP 拦 fetch(data:) 实测 "blocked:Failed to fetch"；修复后：Gal 纯附件与文字+附件均带文件入库、Files API 收到上传，普通模式首话无立绘上传）；手机模拟 CDP 探针 12/12。
。
