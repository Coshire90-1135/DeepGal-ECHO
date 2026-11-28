# v1.2.2（2026-11-28）生图工具调用 · 三方言 · 多参考图 · APK 原生生图

> 本版同时包含此前工作区里已完成、尚未单独发版的数据修复：
> 好感度分支结算（`affectionPath`）与长期记忆 IndexedDB 持久化（v14 memory store）。
> 设计审阅与实现细节见 [image-tool-design-review.md](./image-tool-design-review.md)。

## 一、生图：模型可以用工具调用「说画什么」

- **工具方言**：聊天模型调用 `generate_image`，客户端执行生图并把文字结果回传，
  模型再补收尾台词。支持 OpenAI 兼容（`tool_calls`）、Anthropic 兼容
  （`tool_use` / `tool_result` / `input_json_delta`）与 DeepSeek 官方 anthropic 路线。
- **标签方言保留**：不支持 tools 的供应商/中转站继续用
  `[picture_prompt]/[picture_drawing]`，旧配置不需要改。
- **自动选方言**：设置 → 模型 →「生图方式」auto（推荐）/ 仅工具 / 仅标签；
  供应商编辑里可关「支持工具调用」。
- **用户主动画图**：Gal 舞台与欢迎页（Gal 语境）输入区 🎨 插入 `[draw_pic]`；
  经典纯聊天（galgameView=false）没有生图协议，不显示死按钮；
  发送前从正文剥掉，只在本回合强制生图；重新生成沿用该标记。
- **模型自主**：设置 →「允许模型自主生图」；关掉后只有 `[draw_pic]`/按钮回合才注入。
- **两道降级**：
  1. 400 且像 tools/tool_choice 被拒 → 先摘 `tool_choice`，再整轮换标签并补注入标签教学；
  2. 模型一次工具都没调（中转站静默剥 tools）且用户强制画图 → 同样换标签重发一次。
- **历史扁平化**：工具轮消息只活在当前请求；落盘永远只有一条 assistant（正文 + `galImage`），
  不会出现残缺 `tool_calls`/`tool` 对导致下一轮 400。
- **上限**：工具方言单回合最多 2 张、最多 2 轮工具；超出回错误 `tool_result` 并摘掉工具，
  强制模型用文字收尾。标签方言沿用旧行为（按完整标签对逐张生成，不额外封顶）。
  工具轮之后跳过「标签缺失自动重发」，避免二次生图/清掉图片块。

## 二、参考图装配

- 用户**本条消息**的图片附件全自动进参考图；上一轮图片不污染本轮。
- persona 差分：模型选 `emotion_key` 就用对应图；未知键回退主立绘；
  不选键且没有用户附件时回退主立绘（人物一致性优先）。
- 多图合并，上限 4 张（用户附件优先），单张 12MB；读不到/过大静默跳过。
- `generateImage` 公开多参考图签名；标签模式仍用主立绘，行为不变。

## 三、生图渠道兼容性

- **OpenAI 官方**：`/v1/images/edits` multipart；多图用 `image[]`，单图 `image`。
- **SiliconFlow（硅基流动）**：图生图走 `/v1/images/generations` JSON，
  多图字段 `image/image2/image3`（最多 3 张），响应 `images[]` 的 URL/base64 都能收；
  尺寸字段用 `image_size`。
- **其他 OpenAI 兼容网关**：multipart 重复 `image`。
- **APK**：不再禁用生图。`images` 协议走 CapacitorHttp 原生通道（绕过 WebView CORS），
  支持 JSON 文生图、multipart 图生图、URL 结果拉二进制；`responses` 协议因无法原生 SSE
  收图，在 APK 上会给出明确错误（auto 只走 images）。

## 四、数据修复（工作区已完成）

- **好感度分支结算**：`session.gal.affection` 改为可见路径缓存；结算/显示/prompt 以
  `affectionPath` 沿父链计算为准。重新生成不再叠加被丢弃分支的增量，切分支曲线与数值一致；
  续写用 `galAffectionLocked` 保留绝对值戳。
- **长期记忆持久化**：IndexedDB（`chat-demo` v14 `memory` store）为权威，
  localStorage 仅镜像（按 `savedAt` 取新）；写入失败有 toast；`version:1` 校验与
  `nextId` 修复；注入计数不再随页面关闭丢失。
- 详见代码 `src/services/gal/affectionPath.ts`、`memoryStore.ts`、`chat/db.ts`。

## 五、验收

独立 reviewer + tester 在冻结基线上复核，**363/363 PASS，0 FAIL**：

- 全量 Web 回归：124/124，页面无未捕获异常。
- 生图六方言专项（假供应商，真实浏览器）：100/100
  - OpenAI 工具轮 + 用户附件 + persona 差分：17/17
  - Anthropic `tool_use/input_json_delta/tool_result`：18/18
  - DeepSeek 官方 anthropic 端点（CDP 拦截）：18/18
  - SiliconFlow JSON + `images[]` URL：17/17
  - 工具 400 → 标签降级：15/15
  - 工具静默失效 → 标签降级：15/15
- 审查修复专项：60/60
  - 强制画图只首轮 `tool_choice`、单回合 ≤2 张：11/11
  - Anthropic thinking / 空签名 / `redacted_thinking` 原样回传：14/14
  - 回合预算（1+2 调用只发 2 张）：11/11
  - 持续坏参数硬轮数：9/9
  - 400 降级不重复出图：9/9
  - silent 不永久标记：6/6
- 续写/编辑：19/19（续写不带 tools、纯空格编辑拒绝）
- 设置 UI + 三种生图方式落盘 + 经典/舞台 🎨：23/23
- 破坏性用例 badjson / imgfail / notool：37/37
- 断言含：第一轮带 tools、工具模式无标签教学、第二轮工具配对、最终库无 tool 角色、
  `galImage.status=done`、好感度按最终标签结算、`[draw_pic]` 不显示。

> 审查发现并修复的关键问题：强制画图 `tool_choice` 跨轮导致双图、Anthropic thinking
> 未回传导致第二轮 400、工具轮数无硬上限可被坏参数无限循环、400 词表过窄、
> 降级清块吞图/续写前文。详见 [image-tool-design-review.md](./image-tool-design-review.md) 第五节。

## 六、已知边界

- 真机 APK 尚未跑（当前无 adb 设备）：CapacitorHttp 生图路径需在卓易通上冒烟一次。
- 真实 OpenAI/DeepSeek/Anthropic/SiliconFlow Key 未逐一实打；协议级假供应商已覆盖请求形状。
- OpenAI 官方多图 `image[]`、SiliconFlow 各模型 `image_size` 支持度可能因模型而异。
- 模型自主模式下中转站静默剥工具不会二次强退标签（避免每轮多烧请求）；用户强制画图才退。
- `responses` 生图协议在 APK 不可用；桌面/网页不受影响。

## 七、打包

```sh
pnpm type
pnpm build
npx cap copy android
cd android && ./gradlew assembleRelease
```

产物：`android/app/build/outputs/apk/release/app-release.apk`
（签名用 `android/signing/chatbox-release.keystore`，凭据在 `android/keystore.properties`）。

已生成：

- `apk/E.C.H.O._v1.2.2_release.apk`——8,383,162 字节，SHA256 `6AC729444676CB2AB7F29D08DD1CF263E17C96C85FAE7559E15B9FB639D7516B`，apksigner 验签 CN=ChatBox。
- `apk/E.C.H.O._v1.2.2_debug.apk`——9,559,438 字节，调试签名，SHA256 `368E0DE5ACFDB22B569045867673C3FFBDFFAEBCCD4E676E468813D3B84F8CC6`。
- 版本：versionCode 12 / versionName 1.2.2；与前版同证书，可覆盖升级。
