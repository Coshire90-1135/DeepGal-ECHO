/**
 * v1.1.0：通知调度器——「前台 tick + 原生闹钟」双通道。
 * v1.2.0（通知 2.0）：核心改成「预生成 + 原生投递 + 回前台补发」。
 *
 * 为什么：华为卓易通的 Android 兼容层里，App 退到后台约 3 秒即被冻结，
 * WebView 的 JS 不再运行；「到点再用 JS 生成内容」在关闭 App 后必然失败。
 * 现在调度器在 App 还活着时就把下一次内容生成好并交给原生（EchoNotify），
 * 到点由原生闹钟直接 post 预生成正文；WebView 冻结也不影响投递。
 *
 * reconcile（启动 / 回前台 / 30s tick / 配置变更 / 通知中心打开时调用）：
 * 1. 过期清理（按保留期删通知记录）；
 * 2. 原生回执回填（delivered → deliveredAt）；
 * 3. 补投：已到点未投递的 ready 记录 → 立即 post；
 * 4. 补生成：今天已过点但没有记录（或 error 可重试）→ runSkill(catchup)；
 * 5. 预生成：下一次触发进入提前窗口且无记录 → runSkill(pregen)，正文交给原生排程；
 * 6. 原生同步：把未来 7 天内 ready 未投递记录写成原生计划，撤掉不再需要的旧计划。
 *
 * 权限引导仍不在这里自动做：首启弹窗 NotifyOnboarding 与设置区显式触发。
 */
import { LocalNotifications } from '@capacitor/local-notifications'
import { ensureLoaded, useNotifyConfig } from './config.js'
import { notifyNowDate } from './clock.js'
import {
  listRecords,
  getRecord,
  markDelivered,
  markOpened,
  patchRecord,
  deleteRecord,
  cleanupExpired,
  recordIdFor,
} from './records.js'
import { NOTIFY_CHANNEL_ID, isNativePlatform, isRealNative, notifyRuntime } from './runtime.js'
import { echoNotifyAvailable } from './echoNotify.js'
import { notifyIdFor, runSkill, truncateBody } from './pipeline.js'
import {
  birthdayHitToday,
  minutesOf,
  plannedTargets,
  shouldPreGenerate,
  todayOccurrence,
} from './planner.js'
import { openRecord } from './notifyUi.js'
import { CUSTOM_SKILL_PREFIX, NOTIFY_SKILL_IDS, isBuiltinSkillId } from './types.js'
import type { NotifyConfigDoc } from './config.js'
import { skillTitleOf } from './skills.js'

/** 精确闹钟可用性：granted=精确；inexact=降级（系统拒绝/未授权）；unknown=查询失败 */
export type ExactAlarmState = 'granted' | 'inexact' | 'unknown'

export type InitNotifySchedulerResult = {
  /** false=非原生平台，调度器未启动（桌面 no-op） */
  native: boolean
  /** 精确闹钟可用性（设置 UI 可据此展示「闹钟可能不准时」提示） */
  exactAlarm: ExactAlarmState
}

/** 一次 reconcile 的统计（实验室/日志用） */
export type ReconcileResult = {
  /** 补生成条数（已过点、当场生成并投递） */
  generated: number
  /** 预生成条数（未来事件，交给原生排程） */
  preGenerated: number
  /** 补投递条数 */
  delivered: number
  /** 过期清理条数 */
  cleaned: number
}

const TICK_MS = 30_000
/** 事件日时间窗：原生只管理未来 7 天内的计划，避免系统限制 */
const NATIVE_HORIZON_MS = 7 * 24 * 3600_000

let initialized = false
let lastResult: InitNotifySchedulerResult = { native: false, exactAlarm: 'unknown' }
let ticking = false
let tapRegistered = false
let listenersBound = false

/** 是否是我们排的计划（内置技能 / custom-* / 设置页测试 id） */
const isOurSkillId = (skillId: string): boolean =>
  isBuiltinSkillId(skillId) || skillId.startsWith(CUSTOM_SKILL_PREFIX) || skillId === 'custom-test'

/* ------------------------------------------------------------------ 原生计划同步 */

/**
 * 记录的实际触发时刻：按「当前配置」重新计算，而不是读记录里的旧值。
 * 用户改了时刻/开关/删了自定义技能后，旧计划必须跟着变（或不再排）。
 * 技能被禁用/已删除 → null（调用方跳过并撤销原生计划）。
 */
export const effectiveScheduledFor = (
  record: { skillId: string; dateKey: string; scheduledFor?: number },
  config: NotifyConfigDoc
): number | null => {
  let time: string | undefined
  if (isBuiltinSkillId(record.skillId)) {
    const skill = config.skills[record.skillId]
    if (!skill?.enabled) {
      return null
    }
    time = skill.time
  } else {
    const custom = config.custom.find((item) => item.id === record.skillId)
    if (!custom?.enabled) {
      return null
    }
    time = custom.time
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(record.dateKey)
  if (!match || !time) {
    return record.scheduledFor ?? null
  }
  const minutes = minutesOf(time)
  return new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Math.floor(minutes / 60),
    minutes % 60,
    0,
    0
  ).getTime()
}

/** 记录 → 原生最小投递载荷（正文已生成好，原生只负责到点 post） */
const planOfRecord = (record: {
  skillId: string
  dateKey: string
  sentences: string[]
  turns: { role: string; text: string }[]
  scheduledFor?: number
}): {
  id: number
  skillId: string
  dateKey: string
  title: string
  body: string
  at: number
  channelId: string
} | null => {
  if (!record.scheduledFor) {
    return null
  }
  const charText = record.turns.find((turn) => turn.role === 'char')?.text ?? ''
  const body = truncateBody(record.sentences[0] ?? charText)
  if (!body) {
    return null
  }
  return {
    id: notifyIdFor(record.skillId, record.dateKey),
    skillId: record.skillId,
    dateKey: record.dateKey,
    title: skillTitleOf(record.skillId),
    body,
    at: record.scheduledFor,
    channelId: NOTIFY_CHANNEL_ID,
  }
}

/**
 * 把所有「未来 7 天内、ready、未投递」的记录同步给原生排程，并撤掉不再需要的旧计划。
 * 到点未投递的（pregenerated 但闹钟错过）由补投逻辑立即 post，不再排到过去。
 */
export const syncNativePlans = async (now = notifyNowDate()): Promise<void> => {
  if (!isNativePlatform()) {
    return
  }
  try {
    // 注意：不要在这里 ensureLoaded——它会 setState，进而触发配置订阅再次调用本函数
    const config = useNotifyConfig.getState().config
    const records = await listRecords()
    const plans = []
    for (const record of records) {
      if (record.status !== 'ready' || record.deliveredAt) {
        continue
      }
      // 触发时刻按当前配置重算：改时间/开关后旧计划不跟着改会错点
      const at = effectiveScheduledFor(record, config)
      if (at === null) {
        continue
      }
      if (at !== record.scheduledFor) {
        await patchRecord(record.id, { scheduledFor: at })
      }
      if (at <= now.getTime() || at > now.getTime() + NATIVE_HORIZON_MS) {
        continue
      }
      const plan = planOfRecord({ ...record, scheduledFor: at })
      if (plan) {
        plans.push(plan)
      }
    }
    if (plans.length > 0) {
      await notifyRuntime.schedule(plans)
    }
    // 取消「以前排过、现在不一致」的本应用计划（不动已投递的，避免回执丢失）
    const desired = new Set(plans.map((plan) => plan.id))
    const pending = await notifyRuntime.pending()
    const stale = pending.filter(
      (plan) =>
        isOurSkillId(plan.skillId) &&
        // 设置页「10 秒后闹钟测试」没有记录，不能被当成陈旧计划撤掉
        plan.skillId !== 'custom-test' &&
        !desired.has(plan.id) &&
        !plan.deliveredAt
    )
    if (stale.length > 0) {
      await notifyRuntime.cancel(stale.map((plan) => plan.id))
    }
  } catch {
    // 原生排程失败不致命：回前台补投 + 下次 tick 重试
  }
}

/** 原生已投递回执 → 回填 IndexedDB（避免回前台补投重复弹一次） */
const syncDeliveryReceipts = async (): Promise<number> => {
  let synced = 0
  try {
    const pending = await notifyRuntime.pending()
    for (const plan of pending) {
      if (!plan.deliveredAt || !plan.skillId || !plan.dateKey) {
        continue
      }
      const id = recordIdFor(plan.skillId, plan.dateKey)
      const record = await getRecord(id)
      if (!record) {
        continue
      }
      if (record.deliveredAt && record.deliveredAt <= plan.deliveredAt) {
        continue
      }
      await markDelivered(id, { at: plan.deliveredAt, via: 'native' })
      synced += 1
    }
  } catch {
    // 回执读取失败：下次 tick 再试
  }
  return synced
}

/* ------------------------------------------------------------------ 今日目标 */

type TodayTarget = { skillId: string; at: Date; dateKey: string }

/** 今天所有启用技能的目标时刻（含已过点的；生日技能只在生日当天出现） */
const todayTargets = (
  config: ReturnType<typeof useNotifyConfig.getState>['config'],
  now: Date
): TodayTarget[] => {
  const out: TodayTarget[] = []
  for (const skillId of NOTIFY_SKILL_IDS) {
    const skill = config.skills[skillId]
    if (!skill?.enabled) {
      continue
    }
    if (
      (skillId === 'roleBirthday' || skillId === 'userBirthday') &&
      !birthdayHitToday(skillId, now)
    ) {
      continue
    }
    const occurrence = todayOccurrence(skill.time, now)
    out.push({ skillId, at: occurrence.at, dateKey: occurrence.dateKey })
  }
  for (const custom of config.custom) {
    if (!custom.enabled) {
      continue
    }
    const occurrence = todayOccurrence(custom.time, now)
    out.push({ skillId: custom.id, at: occurrence.at, dateKey: occurrence.dateKey })
  }
  return out
}

/* ------------------------------------------------------------------ reconcile */

/**
 * 通知总对账：清理 → 回执 → 补投 → 补生成 → 预生成 → 原生同步。
 * 幂等；失败逐段兜错，任何一段挂掉都不拦其他段。
 */
export const reconcileNotify = async (): Promise<ReconcileResult> => {
  const result: ReconcileResult = { generated: 0, preGenerated: 0, delivered: 0, cleaned: 0 }
  if (!isNativePlatform()) {
    return result
  }
  ensureLoaded()
  const config = useNotifyConfig.getState().config
  const now = notifyNowDate()

  /* 1. 过期清理 */
  try {
    result.cleaned = await cleanupExpired(config.behavior.retentionDays, now)
  } catch {
    // 存储不可用就算了
  }

  /* 2. 原生回执 */
  await syncDeliveryReceipts()

  /* 3. 补投：已到点、ready、未投递 */
  try {
    const records = await listRecords()
    for (const record of records) {
      if (record.status !== 'ready' || record.deliveredAt) {
        continue
      }
      // 触发时刻按当前配置重算：用户把时刻改早后，回前台要能立刻补投
      const at = effectiveScheduledFor(record, config)
      if (at === null || at > now.getTime()) {
        continue
      }
      if (at !== record.scheduledFor) {
        await patchRecord(record.id, { scheduledFor: at })
      }
      const plan = planOfRecord({ ...record, scheduledFor: at })
      if (!plan) {
        continue
      }
      await notifyRuntime.post(plan)
      await markDelivered(record.id, { at: notifyNowDate().getTime(), via: 'catchup' })
      result.delivered += 1
    }
  } catch {
    // 补投失败：下次 tick 再试
  }

  /* 4. 补生成：今天已过点但没有记录（error 允许重试一次） */
  for (const target of todayTargets(config, now)) {
    if (target.at.getTime() > now.getTime()) {
      continue
    }
    try {
      const existing = await getRecord(recordIdFor(target.skillId, target.dateKey))
      if (existing && existing.status !== 'error') {
        continue
      }
      const outcome = await runSkill(target.skillId, { forDate: target.at, via: 'catchup' })
      if (outcome.ok) {
        result.generated += 1
      }
    } catch {
      // 单个技能失败不影响其他技能
    }
  }

  /* 5. 预生成：下一次触发进入提前窗口且该事件日无记录 */
  try {
    const targets = plannedTargets(config, now)
    for (const target of targets) {
      if (!shouldPreGenerate(target, now, config.behavior.preGenerateLeadHours)) {
        continue
      }
      const existing = await getRecord(recordIdFor(target.skillId, target.dateKey))
      if (existing && existing.status !== 'error') {
        // 预生成得很早、现在又已经靠近目标时刻：重新生成一次换取更新鲜的内容
        // （例如昨晚生成的早安快讯，今早 06:00 打开 App 时重跑，新闻更接近当天）
        const refreshWindow = 6 * 3600_000
        const stale =
          existing.status === 'ready' &&
          existing.preGenerated === true &&
          !existing.deliveredAt &&
          !!existing.scheduledFor &&
          existing.scheduledFor - now.getTime() <= refreshWindow &&
          now.getTime() - existing.createdAt > 12 * 3600_000
        if (!stale) {
          continue
        }
        await deleteRecord(existing.id)
      }
      const outcome = await runSkill(target.skillId, { forDate: target.at, via: 'pregen' })
      if (outcome.ok) {
        result.preGenerated += 1
      }
    }
  } catch {
    // 预生成失败：下次 tick 再试
  }

  /* 6. 原生同步 */
  await syncNativePlans(notifyNowDate())

  return result
}

/* ------------------------------------------------------------------ 前台 tick */

/** tick 一拍：防重入，后台（hidden）不做网络/生成，交给原生闹钟 */
const tickOnce = async (): Promise<void> => {
  if (ticking) {
    return
  }
  ticking = true
  try {
    if (document.visibilityState !== 'hidden') {
      await consumePendingTap()
      await reconcileNotify()
    }
  } catch {
    // reconcile 内部已逐段兜错
  } finally {
    ticking = false
  }
}

/* ------------------------------------------------------------------ 通知点击 */

/**
 * 取走原生「点通知」冷启动载荷（只返回一次）。
 * 冷启动 init 取一次；回前台/每拍 tick 也取一次——WebView 被冻结时直发的 JS 事件
 * 可能丢，Store 里的载荷是兜底，保证点开 App 后一定能进对应会话。
 */
const consumePendingTap = async (): Promise<void> => {
  try {
    const launch = await notifyRuntime.consumeLaunchTap()
    if (launch) {
      openRecord(launch.recordId)
    }
  } catch {
    // 载荷读取失败只影响这一次直达
  }
}

const registerTap = (): void => {
  if (tapRegistered) {
    return
  }
  tapRegistered = true
  notifyRuntime.addTapListener((event) => {
    // 点通知即视为已查看：先刷新 lastOpenedAt，通知中心/铃铛的未读口径立即收敛
    void markOpened(event.recordId)
    openRecord(event.recordId)
  })
}

/* ------------------------------------------------------------------ 守护服务同步 */

const applyGuardPreference = async (): Promise<void> => {
  const want = useNotifyConfig.getState().config.behavior.guardEnabled
  try {
    if (want) {
      await notifyRuntime.startGuard()
    } else {
      await notifyRuntime.stopGuard()
    }
  } catch {
    // 系统限制/插件缺失时静默；设置页会展示实际状态
  }
}

/** ------------------------------------------------------------------ 旧版本迁移 */

/**
 * 取消 v1.1.x 的 Capacitor 占位通知（升级后它们仍会到点响，且正文只有「到点啦」）。
 * 只在真实原生环境执行；新链路（EchoNotify）的计划不在 LocalNotifications 里，不会误伤。
 */
const cancelLegacyLocalNotifications = async (): Promise<void> => {
  // 只有新原生桥可用时才清旧计划；否则会把「当前版本自己的 Capacitor 降级计划」误删
  if (!isRealNative() || !echoNotifyAvailable()) {
    return
  }
  try {
    const pending = await LocalNotifications.getPending()
    const ours = pending.notifications.filter((item) => {
      const extra = item.extra as { skillId?: string; placeholder?: boolean } | undefined
      return (
        extra?.placeholder === true ||
        (typeof extra?.skillId === 'string' && isOurSkillId(extra.skillId))
      )
    })
    if (ours.length > 0) {
      await LocalNotifications.cancel({ notifications: ours.map((item) => ({ id: item.id })) })
    }
  } catch {
    // 旧插件不可用/没有待触发：忽略
  }
}

/** 配置变化（改时间/开关/自定义技能）后立即重排原生计划，不用等 30s tick */
let configSubscribed = false
const subscribeConfig = (): void => {
  if (configSubscribed) {
    return
  }
  configSubscribed = true
  useNotifyConfig.subscribe((state, previous) => {
    if (state.config !== previous.config) {
      void syncNativePlans(notifyNowDate())
    }
  })
}

/* ------------------------------------------------------------------ 初始化 */

const onVisibilityChange = (): void => {
  if (document.visibilityState === 'visible') {
    void consumePendingTap()
    void tickOnce()
  }
}

const onFocus = (): void => {
  void consumePendingTap()
  void tickOnce()
}

const bindListeners = (): void => {
  if (listenersBound) {
    return
  }
  listenersBound = true
  window.setInterval(() => {
    void tickOnce()
  }, TICK_MS)
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('focus', onFocus)
}

/**
 * 启动通知调度器（App 入口调用；幂等，重复调用返回上次结果）。
 * 非原生平台直接返回 native:false（桌面整条链路 no-op）。
 */
export const initNotifyScheduler = async (): Promise<InitNotifySchedulerResult> => {
  const native = isNativePlatform()
  if (!native) {
    lastResult = { native: false, exactAlarm: 'unknown' }
    return lastResult
  }
  if (initialized) {
    return lastResult
  }
  initialized = true

  /* 精确闹钟可用性：只读一次给设置 UI 做状态展示，不自动跳系统设置 */
  let exactAlarm: ExactAlarmState = 'unknown'
  try {
    const level = await notifyRuntime.exactAlarm()
    exactAlarm = level === 'granted' ? 'granted' : level === 'unknown' ? 'unknown' : 'inexact'
  } catch {
    exactAlarm = 'unknown'
  }

  ensureLoaded()
  subscribeConfig()
  registerTap()
  // 升级迁移：撤掉旧版留在系统里的占位通知
  await cancelLegacyLocalNotifications()
  // 冷启动点通知：通知栏点开是「新 Activity 启动」路线，载荷只能取一次
  await consumePendingTap()
  // 守护服务状态跟随设置（用户开/关后设置页也会立刻同步）
  await applyGuardPreference()
  // 首轮对账：补发/补生成/预生成/原生同步
  await reconcileNotify()
  bindListeners()

  lastResult = { native: true, exactAlarm }
  return lastResult
}

/* ------------------------------------------------------------------ 兼容导出 */

/** 前台补跑检查（旧 API）：返回本次是否生成/预生成过 */
export const checkAndRun = async (): Promise<boolean> => {
  const result = await reconcileNotify()
  return result.generated + result.preGenerated > 0
}

/** 整体重排原生计划（配置变更后调用；幂等） */
export const rescheduleAll = async (): Promise<void> => {
  await syncNativePlans(notifyNowDate())
}

/* ------------------------------------------------------------------ 权限状态与引导 */

/**
 * 通知权限状态（checkPermissions 包装，供首启弹窗与设置区共用）：
 * granted=已授权；denied=已拒绝；prompt=未询问。
 */
export const getNotifyPermissionState = async (): Promise<'granted' | 'denied' | 'prompt'> => {
  try {
    return await notifyRuntime.permission()
  } catch {
    return 'prompt'
  }
}

/** 精确闹钟当前态（查询失败按不可用处理） */
export const checkExactAlarmState = async (): Promise<'granted' | 'prompt' | 'denied'> => {
  try {
    const level = await notifyRuntime.exactAlarm()
    return level === 'granted' ? 'granted' : level === 'denied' ? 'denied' : 'prompt'
  } catch {
    return 'denied'
  }
}

/** 引导开启精确闹钟（Android 12+）；异常归一为 unknown */
export const openExactAlarmSettings = async (): Promise<ExactAlarmState> => {
  try {
    const level = await notifyRuntime.openExactAlarmSettings()
    return level === 'granted' ? 'granted' : 'inexact'
  } catch {
    return 'unknown'
  }
}

/** 旧导出：部分界面可能直接用它读本地通知插件的权限（保留避免引用崩） */
export const checkLocalNotificationPermission = async (): Promise<
  'granted' | 'denied' | 'prompt'
> => {
  try {
    const display = (await LocalNotifications.checkPermissions()).display
    return display === 'granted' ? 'granted' : display === 'denied' ? 'denied' : 'prompt'
  } catch {
    return 'prompt'
  }
}
