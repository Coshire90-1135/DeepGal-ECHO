# v0.2.5 变更说明（2026-11-21 第二轮）

> 本次仍然只动 **web 端（src/ 与三线共用的静态服务器）**；dist 同源供 dev（:8090）/
> 本地构建版（:8091）/ Electron / APK 使用。本轮来自用户实机反馈的 8 件事：
> ① 切到别处回来容易卡死 ② 一键导入/导出全部配置 ③ 人设名不能重名
> ④ 测试模式悬浮球可换位置 ⑤ 开侧栏不推挤舞台（省性能） ⑥ 通用女友示例人设
> ⑦ 自动朗读（DeepSeek TTS，念完才切下一句） ⑧ 重播最新一条回复的打字机+语音。

## 一、性能/稳定性：后台标签页不再拖垮主线程

**现象**：发送对话后切到别的软件/页面，再回来容易卡顿甚至看起来「无响应」。

**根因**（三个叠加）：
1. `store.ts` 流式循环在 `document.visibilityState === 'hidden'` 时**每个 SSE chunk 同步
   flush**（`flush()` → `updateReply` → zustand setState → React 渲染 → 舞台 DOM 更新）。
   一次回复几十上百个 chunk，后台等于把整条回复逐块渲染一遍，回前台时主线程被淹没。
2. 舞台驱动 effect 在后台照样每帧切段/推队列；vendor 打字机 rAF 被暂停后，回前台第一帧
   `dt` 可能有几秒，`typeTick` 会按时间片把整段几百字一次性写几百次 DOM。
3. 收藏度曲线每帧 O(全部历史) 重算、差分解析缓存无上限、测试面板 500ms 轮询在后台照跑。

**修法**：
- `services/chat/store.ts`：后台标签页改成 **400ms 攒批 flush**（`hiddenTimer`），
  `visibilitychange` 回到 visible 立刻补一帧；`finally` 清理定时器与监听。
- `galgame/GalgameStage.tsx`：`document.hidden` 期间不跑「会话重演 / 回合推进」effect，
  回前台用 `visibilityTick` 补跑一帧；测试面板轮询后台跳过；`affectionParseCache` 上限 600；
  `computeCurve` 增加 O(1) 签名缓存（会话 id + 消息数 + 好感值 + 末条状态/结算戳）。
- `galgame/vendor/galStage.js` 的 `typeTick`：`dt > 600ms`（后台回来/严重掉帧）直接跳到
  本段结尾，不补动画——视觉上「回来时正好打完」。

## 二、一键导入/导出全部配置（设置 → 数据管理）

- 新增 `services/configBundle.ts` + `components/settings/ConfigBackupCell.tsx`。
- 格式 `echo-config` **v1**：`{ format, version, exportedAt, settings, personas, prompts, memory }`
  - `settings`：settings.ts `KEYS` 登记过的 localStorage 键值（含 DeepSeek/生图/供应商 Key）；
  - `personas`：全部人设的 `chatbox-persona` 交换格式（顶层补 `id`，导入时保留原 id，
    避免会话绑定/记忆域断链）；
  - `prompts`：提示词覆盖层导出文档；
  - `memory`：`chatbox:memory` 原文（导入走 `importMemoryState` 归一）。
- 导出：`echo-config_YYYYMMDD-HHmm.json`（文件名 Windows 安全），单项收集失败降级为空，永不失败。
- 导入：JSON 损坏/无 format → 「不是有效配置文件」；format 对但版本不是 1 → 「版本不受支持」；
  通过后二次确认，按「设置 → 提示词 → 人设 → 记忆」写回，**600ms 后整页 reload** 让各 store
  重新水合；导入期间按钮/取消禁用，防半途打断。
- **风险提示**：文件含明文 API Key，UI 说明与文档都写明妥善保管；对话记录不打包。
- 旧 bundle 缺字段/缺 persona id 的兼容：缺省按空处理，缺 id 的人设新建一份。

## 三、人设名唯一化 + 通用女友示例人设

- `types.ts`：`personaNameKey`（去全部空白 + 小写）与 `uniquePersonaName`（冲突追加全角
  「（1）（2）」…，先截断原名再加序号，总长仍 24 字）。`normalizePersona` 允许固定 31 键的
  `emotionNotes` 在**没有差分图**时也保留（示例人设只带说明不带图）。
- `service.ts`：`upsertPersona` 成为唯一写入闸门（新建全量比较、编辑排除自己、导入也走它）；
  `initPersonas` 启动时按 createdAt 升序迁移存量重名并落盘；`importPersonaFile` 改为
  「带 id 且存在 → 按 id 更新；否则新副本 + 自动改名」，不再同名覆盖。
- `loadExamplePersona()`：按示例名幂等——已有就只启用，没有就创建并启用。
- `examples.ts`：通用女友示例（name「通用女友（示例）」，提示词 800~1500 字，无具体角色名，
  用「你」称呼；15 条常用差分说明 + 5 条预设 + 好感初始 10；不带图片，差分图用户自补）。
- PersonaSection：工具栏「加载示例人设」+ 说明小字；PersonaEditor 保存后若被自动改名会把
  编辑框同步为新名字并 toast 提示。

## 四、舞台模式侧栏改为覆盖层（开合零重排）

- 舞台显示时（`galgameView && !(galTestMode && stageHidden)`）`App` 在 frame 上挂
  `data-stage-overlay`，侧栏槽改成 `position:absolute` 覆盖层，开合只用
  `transform: translateX(-100%)` + `opacity`，**不再改 main 宽度**；舞台 `.stageFill`
  恒为全窗宽，开合不触发画布/立绘重排。
- 覆盖层背景走主题令牌（标准皮肤 `color-mix`、Gal 学园/夜间学园各一套半透明渐变），
  z-index 35（舞台 shadow :host 是 30，Modal 1000/Toast 2000 之上不动）。
- 原版聊天模式保持原 flex 推挤布局；移动端抽屉不受影响。

## 五、自动朗读（演出设置区）

- 新增设置 `galAutoRead`（localStorage `chatbox:gal-autoread`，默认关），演出卡勾选 +
  说明「需要 DeepSeek Key；没有 Key 时开关不生效」。
- `services/speech/readAloud.ts` 重构：抽出 `playTts()` 流式排程，保留手动朗读
  （`toggleReadAloud`/状态 store），新增 `speakTextLine(text, {onEnd,onError})` 供逐句朗读，
  返回取消句柄；手动/自动共用一条音频通道（开播前停掉手动朗读，避免叠音）。
- vendor：`opts.autoRead`（可热更）+ `scheduleAfter` 在每段打完调用
  `cbs.onAutoRead(页面显示文字, done, fail)`，**done 后才排下一段**；`advance/beginAssistant/
  clear/unmount` 统一 `cbs.onAutoReadStop` 掐断；`getState()` 暴露 `autoRead`。
  因为 `els.line.textContent` 就是用户看到的文字，朗读天然「显示什么念什么」、不带协议标签。
- 驱动层：没有 DeepSeek Key 时把 autoRead 按关处理（vendor 不会停下来等 TTS）；每句失败也
  回调 done，绝不让演出卡死。

## 六、重播最后一条回复

- vendor 回合操作条新增「重播」（仅最后一回合），`cbs.onReplay`。
- 驱动层 `replayLastRef`：`setHistory` 重演到目标回复之前 → `beginAssistant` →
  `DSHG().commit(清洗后正文)` 切段 → `push` 逐段打字 → `endTurn` 收尾；期间临时
  `setOptions({ autoRead:true, autoAdvance:true })` 保证重播一定有语音，播完（或下一回合
  开始/180s 兜底）`restoreStagePlayback()` 恢复用户设置。流式中的回复点击无效果。

## 七、测试模式面板可拖动

- 舞台测试面板（「运行时数据」）按住标题条可拖到任意位置：pointer capture + 3px 阈值
  （点击不误触）、拖动结束吞掉 click（不误收起）、边界 clamp、位置存
  `chatbox:gal-debug-pos`（只影响调试面板，不进配置同步）；标题条 `cursor:move` +
  `touch-action:none`。原版 UI 的 TestOverlayPanel 后台暂停轮询。
- 测试模式开启时暴露 `self.__ECHO_STAGE__`（vendor 运行时句柄）供 E2E/排查读 getState，
  关测试模式即删除。

## 八、验证

- `pnpm run type` / `pnpm run build` 通过。
- 浏览器 E2E：`node D:\DSHf\_e2e\run.mjs` → **106 passed / 0 failed**。
  原 76 条回归全保留；本轮新增 30 条：
  - 自动朗读：演出卡开关写入设置、vendor autoRead 生效、逐句 TTS 调用（CDP Fetch 拦截
    DeepSeek TTS 返回 0.25s 静音 PCM + AudioContext 桩）、朗读文本不含协议标签、
    念完自动推进队列排空；
  - 重播：按钮存在、点击后重新进入打字/队列、触发语音重念；
  - 配置备份：面板入口、导出文件/结构、经假供应商服务器中转后导入、确认、自动重载、
    被改过的配置恢复成导出时的值；
  - 侧栏覆盖层：`siderSlot` 为 absolute、`data-stage-overlay` 存在、开合前后
    `.stageFill` 宽度 1410→1410（零重排）；
  - 人设：种两份「重名测试 / 重名测试␠」后启动迁移为「重名测试 / 重名测试（1）」、
    示例人设按钮、创建并启用、重复点击幂等；
  - 测试面板：合成 pointer 事件拖动后位置变化 + 持久化。
- 专项回归：`lead-check.mjs` 27/27、`proxy-quickcheck.mjs` 13/13。
- 截图：`_e2e/shots/sider-overlay-{dark,light}-{open,closed}.png`。

## 九、改动文件清单

- 性能/后台：`src/services/chat/store.ts`、`src/galgame/GalgameStage.tsx`、
  `src/galgame/vendor/galStage.js`、`src/components/debug/TestOverlayPanel.tsx`
- 配置备份：`src/services/configBundle.ts`（新）、`src/components/settings/ConfigBackupCell.tsx`（新）、
  `ConfigBackupCell.module.css`（新）、`src/services/settings.ts`（快照导入导出）、
  `src/components/settings/SettingsDialog.tsx`（数据管理接线）
- 人设：`src/services/persona/types.ts`、`service.ts`、`examples.ts`（新）、
  `src/components/settings/PersonaSection.tsx`、`PersonaSection.module.css`、`PersonaEditor.tsx`
- 侧栏：`src/app/App.tsx`、`src/app/App.module.css`、`src/components/sider/Sider.module.css`
- 自动朗读/重播：`src/services/settings.ts`、`src/services/speech/readAloud.ts`、
  `src/components/settings/SettingsDialog.tsx`（演出卡）、`src/galgame/GalgameStage.tsx`、
  `src/galgame/vendor/galStage.js`
- 测试面板拖动：`src/galgame/GalgameStage.tsx`、`src/galgame/overlay.css`
- 文案：`src/i18n/zh.ts`、`src/i18n/en.ts`

## 十、已知限制

1. 自动朗读依赖 DeepSeek TTS 端点与 API Key；没有 Key 时开关不生效（手动朗读仍可用）。
   逐句朗读每句一次请求，网络慢时句间会有停顿（念完才推进是有意设计）。
2. 配置备份含明文 API Key，别把 JSON 文件发到公开渠道；导入是**覆盖**语义，建议先导出备份。
3. 人设改名后记忆库仍挂在旧人设名域下（不自动迁移），有需要可在「记忆」区手动整理。
4. 侧栏覆盖层下角色画面会被侧栏遮住一部分（这是「不推挤舞台」的代价）；想要旧布局可切回
   原版聊天模式。
5. 重播会清掉再重打最后一条回复（浏览记录里不留重复），180 秒兜底恢复演出设置。
