# 通知系统 v2 设计（APK / 华为卓易通）

> 版本目标：v1.2.0。本文是「通知 2.0」的总体设计，也是各实现子任务的接口契约。
> 关键词：预生成（pre-generate）、原生投递（native delivery）、通知中心（二级页）、
> 模拟运行时（sim runtime）、通知实验室（notify lab）。

## 1. 问题与根因

### 1.1 现状（v1.1.3）

- 前台 tick（30s）+ Capacitor LocalNotifications 的「静默占位通知」双通道；
- 真正的内容生成发生在 `runSkill`：到点后由 **JS/WebView** 组装上下文、调模型、写 IndexedDB、再推通知；
- 占位通知到点只负责把用户「叫醒」，内容仍要等 WebView 跑完。

### 1.2 为什么「只有开着 App 才能收到」

华为 HarmonyOS NEXT 的「卓易通」是 Android 兼容容器。社区与官方问答的共识：

1. 兼容容器里的 Android 应用退到后台约 3 秒即被冻结/挂起，**没有** HarmonyOS 原生长时任务；
2. 容器内的 `AlarmManager` 只调度容器内任务，不能借用鸿蒙「代理提醒/时钟」；
3. 进程被冻结时 **WebView 的 JS 不会跑**，所以「到点再用 JS 生成 → 推通知」在 App 关闭时必然失败；
4. 通知栏本身能用，前提是**进程活着时把通知 post 给系统**。

结论：**投递必须不依赖 WebView；内容必须在 App 还活着时提前准备好。**
单修闹钟、单加权限都不解决问题。

### 1.3 分层方案（已与用户确认）

| 层 | 机制 | 默认 | 作用 |
| --- | --- | --- | --- |
| L0 预生成 | App 在前台时，把下一次（提前窗口 6/12/24h，默认 24h）各技能的通知内容生成好，落 IndexedDB + 镜像到原生 SharedPreferences | 开 | 内容不再依赖到点时的 JS |
| L1 原生投递 | `EchoNotify` 插件：AlarmManager（exact/allowWhileIdle）→ BroadcastReceiver → NotificationCompat 直接 post 预生成正文 | 开 | 进程冻结时也能弹通知 |
| L2 常驻守护 | 可选前台服务（低优先级常驻通知）：保住进程 + 原生 Handler 每分钟兜底检查 | 可开关 | 容器杀后台严重时的保险 |
| L3 回前台补发 | 打开 App / tick 时对「已到点但未投递」的记录立即 post + 标记 delivered；对「未预生成且已过点」的立即生成 | 开 | 漏掉的提醒打开即补 |
| L4 引导 | 权限、精确闹钟、电池优化白名单、华为「应用启动管理 → 允许后台活动 / 锁定后台」说明 | 开 | 让用户把系统侧开关打开 |

> 通知的「内容」与「投递」彻底解耦：IndexedDB 记录是唯一事实源，原生只拿到
> `{id, skillId, dateKey, title, body, at}` 这份最小投递载荷。

## 2. 数据模型（v2）

### 2.1 NotifyRecord 增量字段

```ts
type NotifyRecord = {
  id: string                 // `${skillId}:${dateKey}`（dateKey = 事件发生日，不是生成日）
  skillId: string
  dateKey: string
  createdAt: number
  status: 'generating' | 'ready' | 'error'
  error?: string
  sentences: string[]
  turns: NotifyTurn[]
  closed: boolean
  lastOpenedAt?: number
  // v2：
  scheduledFor?: number      // 目标触发时刻（epoch ms）
  preGenerated?: boolean     // 是否提前生成（前台预生成）
  deliveredAt?: number       // 已投递时刻（原生回执/补发后回填）
  deliveredVia?: 'native' | 'immediate' | 'catchup' | 'sim'
}
type NotifyTurn = {
  role: 'char' | 'user'
  text: string
  at: number
  // v2：这一轮追问带了联网检索
  search?: { query: string; hits: NotifySearchHit[] }
}
type NotifySearchHit = { title: string; url: string; snippet: string }
```

- `dateKey` 是「事件日」：7/30 晚上预生成 7/31 07:30 的早安，记录 id 是 `morningBriefing:2026-07-31`。
- 记录存在 = 该事件日已生成；`error` 记录允许本会话重试一次（沿用旧逻辑）。
- 保留期按 `dateKey` 与「事件日」比较，而不是 createdAt（预生成不缩短寿命）。

### 2.2 配置文档 v2（localStorage `chatbox:notify-config`）

```ts
type NotifyConfigDoc = {
  skills: Record<SkillId, { enabled: boolean; time: string; useSearch: boolean }>
  custom: CustomSkill[]
  model: { providerId: string; model: string }   // 空串 = 跟随主聊天
  behavior: {
    retentionDays: number      // 14 默认；0 = 永不自动删除
    preGenerateLeadHours: number // 24 默认（6/12/24）；24 保证日常技能每次前台都能覆盖下一次
    guardEnabled: boolean      // 常驻守护；默认 false
  }
}
type CustomSkill = {
  id: string; enabled: boolean; title: string; time: string
  useSearch: boolean          // 生成前检索
  useChatDigest: boolean      // 注入今日聊天摘录（v2 新增）
  useApi?: boolean            // legacy，读入后忽略（恒按 model 生成）
  task: string                // 事件描述 + 要她说的话（占位符 {userName}/{persona}/{today}）
}
```

迁移规则：旧文档缺 `model/behavior` → 补默认；`custom[].useApi === false` → 迁移为
`useApi: true`（统一模型生成），并保证 `useChatDigest === false`；其他字段归一规则不变。

## 3. 运行时抽象

### 3.1 NotifyRuntime（`src/services/notify/runtime.ts`）

所有平台差异收敛到一处。`pipeline/scheduler/records` 只依赖它：

```ts
type NotifyPlan = { id: number; skillId: string; dateKey: string; title: string; body: string; at: number; channelId?: string }
type TapEvent = { id: number; skillId: string; dateKey: string; recordId: string }

interface NotifyRuntime {
  native: boolean                 // 真实原生 OR 模拟原生
  simulated: boolean
  now(): number                   // 可时间旅行
  permission(): Promise<'granted' | 'denied' | 'prompt'>
  requestPermission(): Promise<'granted' | 'denied' | 'prompt'>
  exactAlarm(): Promise<'granted' | 'inexact' | 'denied' | 'unknown'>
  openExactAlarmSettings(): Promise<'granted' | 'inexact' | 'unknown'>
  capabilities(): Promise<NotifyCapabilities>
  schedule(plans: NotifyPlan[]): Promise<void>       // 覆盖同 id
  cancel(ids: number[]): Promise<void>
  pending(): Promise<(NotifyPlan & { deliveredAt?: number })[]>
  post(plan: NotifyPlan): Promise<void>              // 立即投递
  addTapListener(cb: (e: TapEvent) => void): () => void
  consumeLaunchTap(): Promise<TapEvent | null>
  startGuard(): Promise<void>
  stopGuard(): Promise<void>
  requestBatteryExemption(): Promise<void>
  openNotificationSettings(): Promise<void>
  mockReply?(): string | null                        // 仅模拟运行时
  mockSearch?(query: string): NotifySearchHit[] | null
}
export const notifyRuntime: NotifyRuntime
export const isNativePlatform = (): boolean => notifyRuntime.native
```

三种实现：
- **real**：`Capacitor.isNativePlatform()` 为真；优先 `EchoNotify` 插件，插件缺失时降级
  到 `@capacitor/local-notifications`（保持旧版行为）；tap 监听同时兼容两套。
- **sim**：URL `?notifysim=1` 或 sessionStorage `chatbox:notify-sim` = 1 时启用；
  `native=true`；内存/本地存储里维护 pending/posted，1s 定时器模拟系统闹钟；
  支持「卓易通冻结」规则：后台 + 未开守护 → 到点不投递（演示旧 bug），
  回前台由补发逻辑处理。
- **web**：native=false，所有方法 no-op（桌面不展示通知 UI）。

时间统一走 `notifyRuntime.now()` / `notifyNow()`，禁止在通知模块里直接 `new Date()`
（实验室要时间旅行）。

### 3.2 EchoNotify 原生插件（`src/services/notify/echoNotify.ts` ↔ Android）

JS API：

```ts
EchoNotify.schedule({ plans: NativePlan[] })
EchoNotify.cancel({ ids: number[] })
EchoNotify.getPlans() -> { plans: NativePlan[], delivered: Record<string, number> }
EchoNotify.postNow({ plan: NativePlan })
EchoNotify.consumeLaunchAction() -> { action: TapPayload | null }
EchoNotify.getCapabilities() -> { oem, sdkInt, notificationsEnabled, exactAlarm, batteryUnrestricted, guardRunning }
EchoNotify.openExactAlarmSettings()
EchoNotify.openNotificationSettings()
EchoNotify.requestBatteryExemption()
EchoNotify.startGuard()
EchoNotify.stopGuard()
EchoNotify.addListener('notificationAction', (payload) => ...)
```

NativePlan 只保留 `{ id, skillId, dateKey, title, body, at, channelId }`。原生服务
用 SharedPreferences 持久化，重启后由 BootReceiver 重排。

## 4. 预生成与补发（scheduler/planner）

### 4.1 目标时刻计算（`planner.ts`）

- 每日技能：今天 HH:MM 未过 → 今天；已过 → 明天；
- 角色/用户生日：今年生日 HH:MM 未过 → 今年；否则明年（2/29 平年跳过）；
- 自定义技能：同每日技能。

`nextOccurrence(skillId, now, config)` 返回 `{ at: Date; dateKey: string }`。

### 4.2 reconcile（核心入口）

在 App 启动、回前台、每 30s tick、配置变更、通知页打开时调用：

1. `cleanupExpired()`：删除事件日早于 `today - retentionDays` 的记录（0=不删）；
2. **补投**：对 `status='ready' && scheduledFor <= now && !deliveredAt` 的记录：
   - 用 `notifyRuntime.post()` 立即投递；
   - 回填 `deliveredAt/deliveredVia='catchup'`；
3. **补生成**：对已启用技能，若「事件日=今天 且 时刻已过 且 无记录」→ `runSkill`（旧路径）；
4. **预生成**：对每个启用技能，取下一次目标；若 `目标 - now <= leadHours`（默认 24，日常技能必然命中）且该 dateKey 无记录
   → `runSkill(skillId, { forDate })`，记录 `preGenerated=true, scheduledFor=at`；
5. **原生同步**：把所有「未来 7 天内、ready、未投递」记录转成 NativePlan 交给
   `notifyRuntime.schedule()`（覆盖式，保留原生侧已投递标记）；
6. 把原生 `getPlans().delivered` 回填到 IndexedDB，避免重复投递。

### 4.3 runSkill 变更

```ts
runSkill(skillId, options?: {
  forDate?: Date          // 预生成的目标时刻（决定 dateKey/ctx.today）
  force?: boolean         // 测试/重试：忽略「当日已跑」与开关
  via?: 'foreground' | 'pregen' | 'catchup' | 'test'
}): Promise<RunSkillOutcome>
```

- 生成用的 model：`resolveNotifyProvider()`（配置里指定 providerId/model，空则跟随主聊天）；
- 自定义技能：统一模型生成，上下文按 `useSearch/useChatDigest` 注入（与早安/晚安同链路）；
- 生成完成立即 `post` 吗？——前台到点补跑路径：是；预生成路径：否（等原生闹钟）；
  统一由 `deliveryMode` 决定：`forDate` 在未来 → 只落库并同步原生；到点 → 立即投递。
- 成功/失败都要同步监控、审计（保持旧口径）。

### 4.4 追问检索（sendFollowup）

```ts
sendFollowup(recordId, text, options?: { search?: boolean }):
  Promise<{ ok: true; sentences; text; search?: { query, hits } } | { ok: false; error }>
```

- `search=true`：先走统一检索层（`resolveSearchRoute` + 可用路线），拿到 hits 后
  生成 `【检索结果】` 摘要块注入本轮 user 内容；hits 存入新增的 char turn 的
  `search` 字段，供 UI 展示「已检索 N 个网页」；
- 检索失败不拦生成，返回 `searchNote`；
- 模型与 system prompt 与首轮一致；仍零好感/零记忆写入。

## 5. 界面

### 5.1 通知中心（二级页，`NotifyCenterPage`）

- 铃铛不再弹小面板，直接打开全屏二级页；
- 顶部：返回、标题「通知」、未读数、更多菜单（全部已读 / 清理已读 / 保留期入口）；
- 列表：按日期分组（今天/昨天/日期），行 = 技能图标 + 标题 + 时间 + 最后一句预览 +
  未读点 + 状态（生成中/失败）；点行进入会话页；
- 空态引导去设置；
- 过期记录在打开页面时自动清理（调用 `cleanupExpired`），并有轻提示。

### 5.2 会话页（`NotifyPage` 美化）

- 顶栏改为「返回箭头 + 角色头像 + 技能名/角色名」，点返回回通知中心；
- 渐变背景、日期分隔、气泡阴影、发送中 typing dots、错误原因可读；
- 输入区新增**联网搜索开关**（地球图标），每轮可独立开关 → `sendFollowup({search})`；
- 检索后展示「已检索 N 个网页」chip，点击看来源列表；
- 修复连续追问：每次发送成功后重新读记录，保证第二轮、第三轮都能发（不只一轮）。

### 5.3 设置 → 通知

- 状态卡：通知权限 / 精确闹钟 / 电池优化 / 厂商引导（华为卓易通专用说明）；
- **生成模型**：供应商 Select + 模型输入（空=跟随主聊天），展示实际生效模型；
- **后台可靠性**：预生成提前量（6/12/24h）、常驻守护开关 + 电池白名单按钮 + 测试通知；
- **通知记录**：保留天数、立即清理、当前条数；
- 内置技能卡 + 自定义通知（事件名/时间/要她做的事/检索/今日聊天上下文），
  每卡带「立即试跑」；
- 自定义通知文案改写：不再出现「调用 API / 纯提醒」开关。

## 6. 通知实验室（PC 独立页）

- 入口：`npm run dev` 后打开 `http://localhost:8090/notify-lab.html`（生产构建也产出该页，
  真机可用浏览器打开同一份 dist）；
- 左侧控制面板、右侧手机壳 + 真实通知 UI；
- 能力（作弊级）：
  - 环境：普通 Android / 华为卓易通；前台/后台；权限 granted/denied/prompt；
    精确闹钟；电池优化；常驻守护；「卓易通冻结」；
  - 时间旅行：+1h/+1d/跳到 07:30/设定任意时间；「触发 tick」；
  - 场景：立即生成并推送早安/晚安/自定义、只预生成不推送、模拟点通知、模拟冷启动点通知、
    模拟模型失败、模拟检索失败；
  - 模型/检索打桩：假回复文本、假检索结果（无需 Key）；
  - 数据：记录表（删除/清理过期）、原生 pending 队列、已投递通知（点击=点通知）；
  - 日志：每次调度/生成/投递/点击的事件流。

## 7. 兼容与回滚

- 旧 APK（无 EchoNotify 插件）自动降级到 Capacitor LocalNotifications；
- 旧配置文档自动迁移，不丢开关/自定义通知；
- 模拟运行时只在 `?notifysim=1` 或实验室里启用，正常浏览器/真机行为不变；
- 所有新增字段可选，旧记录可直接读取。

## 8. 验收清单

1. 关闭 App（卓易通冻结）→ 到点仍收到预生成的通知（原生闹钟 + 预生成）；
2. 打开 App → 通知中心按日期列出记录；点击进入会话；连续追问 3 轮以上正常；
3. 会话页搜索开关：第一轮追问开启检索，来源 chip 可见；第二轮再开仍生效；
4. 设置里切换通知专用供应商/模型后，下一次生成走新模型（监控台可见）；
5. 自定义通知到点由角色按事件+上下文生成，而不是推送原文；
6. 过期记录按保留期自动删除；
7. 电脑 `notify-lab.html` 可复现上述全部行为，无需真机与 Key。
