# v1.1.1 变更说明（2026-11-22）

> 本轮只负责 **web 端（src/ 与三线共用产物）**；dist 同源供 dev（:8090）/ 本地构建版（:8091）/
> Electron / APK 使用，因此 web 侧修复对三条线同时生效（APK 需重新打包才吃到新 dist）。
> 来自用户实机反馈的 5 件事：
> ① Gal 模式下附件上传正常但不能发送（web/APK 共同问题，最严重）
> ② 首次对话上传角色立绘应该是 Gal 模式独有，但混淆到了普通模式
> ③ web 端新增一个手机模拟版 ④ Electron 版本考虑一下 ⑤ web 端减少解释性文字。
> 分工：2 个子代理（手机模拟 / 文案精简+Electron 评估）+ lead 做最严重的 Gal 附件链路与首话立绘门控、整合、回归。

## 一、Gal 舞台附件「选好了却发不出去」（最严重，web/APK 共同问题）

**现象**：Gal 模式点「附件」选文件后，chip 正常出现（看起来"上传了"），点发送没有反应；
带文字发送时文字能发出去、附件被静默丢掉。

**根因（三层叠加）**：

1. **CSP 拦死 dataURL 转换**：`index.html` 的 CSP 是 `connect-src *`，浏览器**不放行 `data:` 方案**——
   `fetch(dataURL)` 直接被拦（控制台 "Refused to connect to data:..."）。舞台附件与首话立绘都走
   `fetch(dataUrl) → blob → File`，所以转换恒失败：
   - `GalgameStage.attachmentToFile()` 返回 null → 附件转换不出文件；
   - `store.spriteToFile()` 返回 null → DeepSeek 路线首话立绘也一直没真正上传过。
2. **vendor 发送入口要求文字非空**：`galStage.js doSend()` 是 `if (!text) return`——只选附件、
   不填文字时点发送等于没点。
3. **附件分支只等「本次新增」的上传**：冷启动/新剧情会自动往草稿塞首话立绘并开始上传，用户随后
   加自己的附件再发送时，只等自己的 ids，`sendMessage` 被 `prepareDraftMessage`（要求全部附件
   done）拦下 → 静默发不出去。失败分支还会把用户附件撤掉、只发文字（附件看起来"消失了"）。

**修法**：

- 新增 `src/utils/dataUrl.ts`：**dataURL 本地解码**（`atob` → `Uint8Array` → `File`），不经过 fetch；
  只有 http(s) 图才走 fetch。舞台附件与 `spriteToFile`（含生图参考图）统一改用它。
- `galStage.js doSend()`：文字为空但有附件时照常发送（`onSend('', files)`）。
- `GalgameStage.sendText()`：等**本轮全部草稿附件**（含首话自动立绘）上传完再发；失败时只撤
  **真正失败**的任务，纯附件失败保留 chips 可重试、文字+附件失败把文字回填输入框，不再静默丢附件。
- 失败提示改成短句（「附件没传上去，再点一次试试」「附件要配 DeepSeek Key」），与第五节文案精简口径一致。

## 二、首次对话上传角色立绘限定为 Gal 模式

- 行为入口有两处：`initChat()` 冷启动 / `newChat()` 调 `attachPersonaSpriteToDraft()`（DeepSeek
  走 Files API 草稿附件），以及首话请求把立绘内联成 base64 图片块（OpenAI/Anthropic 兼容）。
- 两处都加 `settings.galgameView` 门控：**普通模式（原版 UI）新会话不再自动附/内联人设立绘**；
  Gal 模式行为不变（回归断言已覆盖）。
- 顺带修复：`spriteToFile` 的 dataURL 本地解码让 Gal 模式首话立绘在网页端**真的能传**了（此前静默放弃）。

## 三、web 端手机模拟版（设置 → 通用 → 手机端模拟）

- 新增 `src/components/mobileSim/`（状态 + 全屏浮层 + 手机壳样式），设置通用区加入口。
- 浮层内容：**iframe 加载应用自身**——iframe 的宽高就是真实手机布局视口，媒体查询 / `vh` / 安全区
  都按手机算；设备预设 **390×844（默认 iPhone 14/15）/ 412×915 / 360×800 / 768×1024**；
  整壳 `transform: scale` 按窗口高度适配；重新加载 / 关闭按钮 / Esc / 点遮罩关闭；只在打开时挂载
  iframe（省内存）；z-index 1100（高于设置弹窗 1000、低于 Toast 2000）。
- 入口显示条件：`http(s)` 且非 Capacitor 原生（APK 隐藏）且非 iframe 嵌套（`window.self===window.top`）。
  Electron 加载的是内嵌 localhost（http 线），所以 Electron 里同样可用。
- iframe 与主窗口同源，**共用 localStorage/IndexedDB**；浮层底部用一行短提示「与主窗口共用数据」说明。

## 四、Electron 版本评估（只评估，不改 electron 运行时）

- 新增 `docs/electron-assessment.md`：现状（`pnpm electron` / `pnpm dist:win` / `--echo-smoke` 冒烟 /
  内嵌 http 而非 file:// / 代理三线共用 / 单实例）、与 web/APK 差异、缺口与风险、P0/P1/P2 建议、验证命令。
- 结论：**Electron 版已能跑、能打包，是"可用"而非半成品**；缺口集中在分发侧——无代码签名、
  无自动更新、360 主动防御可能导致首启 exit 3（DEBUG_MEMO #26a）。建议维持"跟随发布的第三条产物线"，
  P0 只补打包后冒烟与信任区 FAQ；签名/自动更新等有真实分发需求再投。
- v1.1.1 起手机模拟在 Electron 内可用（入口按 http 判定）。

## 五、web 端减少解释性文字

- `i18n/zh.ts` 精简 **72 条**文案值、`i18n/en.ts` 同步：zh 值总字符 6677 → **5683（-15%）**、
  en 17691 → **14408（-18%）**；超过 24 汉字的解释性长句 36 条 → **3 条**（剩下 3 条是发给模型的
  system prompt 值，不属于界面文案，不动）。
- 规则：只改值，**不删 key、不改 key 名、不动 `{占位符}`**；zh/en 键集合保持一致（553 键）。
  不可恢复警告（删除/清空对话、配置导入覆盖）、API Key 必填与费用语义保留但压短；
  删除的纯补充解释包括实现细节、性能说明、"如需…可…"、举例与多条路线罗列。
- E2E 断言的界面字符串（如「已思考」「隐藏舞台」「重播」等）改前 grep 过 `_e2e/run.mjs`，未被误伤。

## 六、验证

- `pnpm run type` 通过；`pnpm run build` 通过（Rspack production）。
- 浏览器 E2E：`node D:\DSHf\_e2e\run.mjs` → **124 passed / 0 failed**（原 106 条全保留，
  新增 18 条：v1.1.1 普通模式首话不带立绘 / Gal 首话仍带立绘 / 舞台纯附件发送 / 文字+附件发送 /
  Files API 真上传 / chips 清理 / 手机模拟（入口/默认尺寸/切预设/重载/Esc/关闭按钮）等）。
  E2E 里 Files API 上传用 CDP Fetch 拦截返回假 file_id，不花钱、不需要真 Key。
- 专项 CDP 复现脚本 `_e2e/_probe/gal-attach.mjs`：修复前复现「附件-only 点发送无反应」「文字+附件静默丢附件」
  （CSP 拦截 `fetch(data:)` 实测返回 "blocked:Failed to fetch"）；修复后同脚本：Gal 纯附件发送成功且
  Files API 收到 2 个文件（首话立绘 + 用户附件），普通模式首话只有用户附件、无立绘上传。
- 子代理验收：手机模拟 CDP 探针 12/12（入口/iframe 390×844/切 412×915/重载/Esc/遮罩/关闭），
  文案精简后 typecheck 全绿、zh≡en 键与占位符逐键校验通过。

## 七、改动文件清单

- 新增：`src/utils/dataUrl.ts`、`src/components/mobileSim/{MobileSim.tsx,MobileSim.module.css,mobileSimState.ts}`、
  `docs/electron-assessment.md`、`docs/release-v1.1.1.md`
- 修改：`src/galgame/vendor/galStage.js`、`src/galgame/GalgameStage.tsx`、`src/services/chat/store.ts`、
  `src/app/App.tsx`、`src/components/settings/SettingsDialog.tsx`、`src/i18n/zh.ts`、`src/i18n/en.ts`
- 测试：`_e2e/run.mjs`（不在仓库内，单独维护）

## 八、已知限制 / 待验收

- **APK 需重新打包**：本轮只负责 web 端，未产出新 APK；重新 `pnpm build` + Capacitor 打包后同样的
  dist 生效（附件修复与首话立绘门控都在共享 src 里）。
- **手机模拟的 iframe 是同源第二个实例**：与主窗口共享持久化数据，但两边内存状态不实时同步；
  在模拟器里操作后回主窗口需要刷新才看到最新数据。
- 文案精简以中文界面为主，en 同步压短；若某条说明删掉后仍不清楚，按 release note 反馈再补短句。
- Gal 附件失败提示是 vendor/驱动层硬编码中文短句（不走 i18n），英文界面下会显示中文。
- 真机/真实 Key 验收：Gal 附件（web 真实 DeepSeek Key；APK 重打包后同一用例）、手机模拟在真实
  浏览器窗口的缩放/尺寸、Electron 打包冒烟（`release/win-unpacked/E.C.H.O.exe --echo-smoke`，
  360 环境需先加信任区，见 `docs/electron-assessment.md`）。
