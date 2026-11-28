# v1.2.0 变更说明（2026-11-28）——通知 2.0

> 本轮目标：APK 端通知从「只有开着 App 才收得到」变成「App 关了/被卓易通冻结也能到点收到」，
> 同时补上通知中心二级页、通知专用模型、会话内联网搜索与通知实验室。
> 浏览器端与 APK 共用同一份 `dist`；APK 需重新打包才吃到新代码。

## 一、六个问题的对应修复

| # | 用户反馈 | 本轮修复 |
| --- | --- | --- |
| 1 | 通知只有打开 App 才能发送（华为卓易通） | **预生成 + 原生投递**：App 在前台时提前生成下一次通知正文，写入原生 SharedPreferences 并排 AlarmManager；到点由 BroadcastReceiver 直接 post，不依赖 WebView/JS。另加可选「常驻通知守护」前台服务 + 回前台补发 |
| 2 | 想用电脑验证 APK 的操作 | 新增独立页面 **通知实验室** `/notify-lab.html`：模拟原生运行时、时间旅行、卓易通冻结、点通知、假模型/假检索，无需真机与 Key |
| 3 | 通知进入会话后只能搜一轮，建议加搜索键 | 通知会话输入区新增**联网搜索开关**；每一轮追问都可独立开启检索，命中后显示「已检索 N 个网页」chip，点开看来源；连续追问不再受首轮状态限制 |
| 4 | 无法更换通知时的模型 | 设置 → 通知新增**生成模型**卡：单独选供应商 + 模型名，留空跟随主聊天 |
| 5 | 自定义通知应是「自己安排事件 + 把上下文发给模型」 | 自定义通知统一为模型生成（与早安/晚安同一管线）；新增「今日聊天摘录」上下文开关；移除「调用 API / 纯提醒」开关，旧配置自动迁移 |
| 6 | 美化通知 UI，通知栏做成二级界面，过期自动删除 | 铃铛改为打开**通知中心二级页**（按日期分组、未读、删除、全部已读、清理已读）；打开时按保留期自动清理过期记录；通知会话页重做头部/头像/气泡/检索 chip/typing 动效 |

## 二、为什么卓易通必须这么改（根因）

- 卓易通是 HarmonyOS NEXT 上的 Android 兼容容器；App 退到后台约 **3 秒**即被冻结，
  容器里的 `AlarmManager` 只能调度容器内任务，**不能**借用鸿蒙代理提醒；
- 进程冻结后 **WebView 的 JS 不跑**，原方案「到点由 JS 生成内容再推通知」在 App 关闭时必然失败；
- 通知本身是能弹的，前提是**有活着的进程把通知 post 给系统**。

所以拆成两层：

1. **内容提前生成**：App 在前台时把下一次通知（默认提前 24h 窗口内）生成好，落 IndexedDB
   记录并镜像一份最小载荷到原生；
2. **原生到点投递**：`EchoNotify` 插件用 AlarmManager（精确优先，不可用降级 allowWhileIdle）
   到点唤醒接收器，直接 post 预生成正文；点通知打开会话（冷启动载荷也能恢复）。

可选第三层：设置 → 通知 →「常驻通知守护」启动前台服务，通知栏常驻一条低优先级通知，
原生每 30 秒兜底检查；适合卓易通杀后台特别狠的机型。

### 华为/卓易通系统侧建议（用户手动一次）

1. 系统设置 → 应用和服务 → 应用启动管理 → 找到「卓易通」→ 关闭自动管理，
   手动打开「允许后台活动」；
2. 最近任务里把卓易通**锁定**（下拉/长按卡片锁定）；
3. 设置 → 电池 → 关闭省电模式；把卓易通/本应用加入「不受限制」；
4. App 内：设置 → 通知 → 允许通知、开启精确闹钟、加入电池优化白名单；
5. 如仍不稳，打开「常驻通知守护」。

> 说明：任何第三方 App 都无法绕过 HarmonyOS 对兼容容器的冻结策略；本方案把「投递」
> 从 JS 挪到原生并提前生成内容，是在系统限制内能做到的最稳路径。极端情况下（容器把进程
> 和闹钟一起冻结）通知会延迟到下次打开 App 时由「回前台补发」立即弹出。

## 三、通知 2.0 的新行为

- **预生成**：默认提前 24 小时窗口。App 每次前台化/30s tick 都会检查下一次目标：
  没记录就生成并排原生闹钟；设置里的「提前生成」可选 6/12/24 小时。
- **补投**：打开 App / 回前台时，已到点但未投递的 ready 记录立即 post，并回填 deliveredAt；
  原生回执（已投递）同步回 IndexedDB，避免重复弹。
- **记录保留**：默认 14 天，可选 3/7/14/30/永久；按事件日清理，预生成不会缩短寿命。
- **通知中心**：按今天/昨天/日期分组；未读数字角标；单条删除、全部已读、清理已读、
  保留期入口；空态引导去设置。
- **会话页**：返回箭头回中心、角色头像、日期、检索来源 chip、typing 动效、错误原因可读；
  搜索开关每轮独立，连续追问 3 轮以上正常。
- **模型**：设置 → 通知 → 生成模型（供应商 + 模型名）。监控台能看到通知调用记录。
- **自定义通知**：事件名/时刻/要她做的事 + 检索 + 今日聊天摘录；与早安/晚安同一套
  system prompt 与输出约束；到点由角色组织语言发消息。
- **试跑**：每张技能卡/自定义卡带「试跑」，立即生成并推送一条（用于真机验证）。
- **测试通知**：立即测试 + 10 秒后闹钟测试（可锁屏验证原生投递）。

## 四、通知实验室（PC）

```sh
pnpm run build   # 或 pnpm dev
pnpm preview     # http://127.0.0.1:8091/notify-lab.html
# dev：http://localhost:8090/notify-lab.html
```

能力：普通 Android / 华为卓易通切换、前台/后台、权限/精确闹钟/电池/守护、冻结开关、
时间旅行（+1h/+6h/+1d/跳到 07:30/22:30）、立即生成/预生成/点通知/冷启动点通知、
假模型回复、假检索结果、通知栏与待触发队列、记录删除/清理、事件日志。

详见 [docs/notify-lab.md](./notify-lab.md)。

## 五、文件地图（本轮）

- 服务层：`src/services/notify/`（runtime / echoNotify / sim / clock / planner / model /
  search / pipeline / scheduler / records / config / notifyUi）
- 原生：`android/app/src/main/java/com/dshf/chatbox/EchoNotify*.java`、MainActivity、
  AndroidManifest、`res/drawable/ic_stat_echo.xml`
- 界面：`src/components/notify/NotifyCenterPage.*`、`NotifyPage.*`、
  `src/components/settings/NotifySection.*`、`src/components/sider/NotifyHistoryPanel.*`
- 实验室：`src/lab/notifyLab/**`、`src/notify-lab.html`（构建产物 `dist/notify-lab.html`）
- 设计：`docs/notify-v2-design.md`

## 六、构建与验证

```sh
pnpm run type
pnpm run build
npx cap sync android
cd android
JAVA_HOME=<jdk17> ANDROID_HOME=<sdk> ./gradlew assembleRelease
```

本机出包产物：`apk/E.C.H.O._v1.2.0_release.apk`（versionCode 10，沿用原签名）。

验收顺序见 `真机测试指南.md` 第 7 节。
