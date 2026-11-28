/**
 * v1.2.0：通知运行时——平台差异的唯一收敛点。
 *
 * 三种实现：
 * - real：真实 APK。优先 EchoNotify 原生桥（预生成正文 + 原生闹钟投递），插件缺失
 *   （旧包/未同步）时降级回 @capacitor/local-notifications，行为与 v1.1.x 兼容。
 * - sim：电脑端通知实验室。native=true，pending/posted 由 sim.ts 模拟系统维护，
 *   支持时间旅行、卓易通后台冻结、点通知。
 * - web：桌面浏览器（非模拟）。native=false，全链路 no-op，通知 UI 不出现。
 *
 * 约定：pipeline / scheduler / records 只能通过本模块判断平台与投递，
 * 不要再直接 import Capacitor 插件（真实/模拟才不会被写死）。
 */
import { LocalNotifications } from '@capacitor/local-notifications'
import type { PermissionState } from '@capacitor/core'
import { openNotificationSettings as openSystemNotificationSettings } from '../native/echoSettings.js'
import {
  EchoNotify,
  echoNotifyAvailable,
  isCapacitorNative,
  type EchoCapabilities,
  type EchoNativePlan,
  type EchoTapPayload,
} from './echoNotify.js'
import {
  addSimTapListener,
  consumeSimLaunchTap,
  ensureSimTimer,
  postSimPlan,
  putSimPlan,
  removeSimPlans,
  simEnabled,
  simNow,
  simState,
  updateSim,
  simLog,
  type SimPlan,
} from './sim.js'
import type { NotifySearchHit } from './types.js'

/** 正式通知通道（有声音/振动）；原生与 Capacitor 插件共用同一个 channelId */
export const NOTIFY_CHANNEL_ID = 'echo-notify'
/** 常驻守护用的低优先级通道（原生前台服务创建） */
export const NOTIFY_GUARD_CHANNEL_ID = 'echo-notify-guard'

export type NotifyPermission = 'granted' | 'denied' | 'prompt'
export type ExactAlarmLevel = 'granted' | 'inexact' | 'denied' | 'unknown'
export type NotifyPlan = EchoNativePlan
export type TapEvent = EchoTapPayload
export type PendingPlan = EchoNativePlan & { deliveredAt?: number }

export type NotifyCapabilities = EchoCapabilities & {
  platform: 'web' | 'android' | 'sim'
  /** 原生 EchoNotify 插件是否可用（false 时走 Capacitor 降级） */
  echoNotify: boolean
  permission: NotifyPermission
}

export interface NotifyRuntime {
  /** 真实原生或模拟原生（决定通知 UI 是否出现、链路是否跑） */
  readonly native: boolean
  readonly simulated: boolean
  /** 当前通知时间（模拟模式下可时间旅行） */
  now(): number
  permission(): Promise<NotifyPermission>
  requestPermission(): Promise<NotifyPermission>
  exactAlarm(): Promise<ExactAlarmLevel>
  openExactAlarmSettings(): Promise<ExactAlarmLevel>
  capabilities(): Promise<NotifyCapabilities>
  /** 覆盖式写入待触发计划（同 id 替换） */
  schedule(plans: NotifyPlan[]): Promise<void>
  cancel(ids: number[]): Promise<void>
  pending(): Promise<PendingPlan[]>
  /** 立即投递（前台到点补跑 / 回前台补发 / 测试通知） */
  post(plan: NotifyPlan): Promise<void>
  addTapListener(listener: (event: TapEvent) => void): () => void
  consumeLaunchTap(): Promise<TapEvent | null>
  startGuard(): Promise<void>
  stopGuard(): Promise<void>
  requestBatteryExemption(): Promise<void>
  openNotificationSettings(): Promise<void>
}

/* ------------------------------------------------------------------ 公共小工具 */

const permissionOf = (display: PermissionState | string): NotifyPermission =>
  display === 'granted' ? 'granted' : display === 'denied' ? 'denied' : 'prompt'

const tapOfPlan = (plan: { id: number; skillId: string; dateKey: string }): TapEvent => ({
  id: plan.id,
  skillId: plan.skillId,
  dateKey: plan.dateKey,
  recordId: `${plan.skillId}:${plan.dateKey}`,
})

const planOfSim = (plan: SimPlan): NotifyPlan => ({
  id: plan.id,
  skillId: plan.skillId,
  dateKey: plan.dateKey,
  title: plan.title,
  body: plan.body,
  at: plan.at,
  channelId: plan.channelId,
})

/** Capacitor 通道（降级路径 / 原生插件不可用时） */
let localChannelsReady = false
const ensureLocalChannels = async (): Promise<void> => {
  if (localChannelsReady) {
    return
  }
  try {
    await LocalNotifications.createChannel({
      id: NOTIFY_CHANNEL_ID,
      name: '定时消息',
      description: '角色到点主动发来的消息',
      importance: 4,
      lights: true,
      lightColor: '#4c8dff',
      vibration: true,
      sound: 'echo_notify.wav',
    })
    localChannelsReady = true
  } catch {
    // 通道创建失败不拦流程（老系统/权限缺失）
  }
}

/* ------------------------------------------------------------------ real：真实 APK */

const realTapListeners = new Set<(event: TapEvent) => void>()
let realTapReady: Promise<void> | null = null

const emitRealTap = (event: TapEvent): void => {
  for (const listener of realTapListeners) {
    try {
      listener(event)
    } catch {
      // 单个订阅者异常不影响通知点击
    }
  }
}

/** 首次订阅时挂原生 + Capacitor 两套监听（新包走原生，旧包走 Capacitor） */
const ensureRealTapListeners = (): void => {
  realTapReady ??= (async () => {
    if (echoNotifyAvailable()) {
      try {
        await EchoNotify.addListener('notificationAction', (payload) => emitRealTap(payload))
      } catch {
        // 插件监听失败时还有 Capacitor 兜底
      }
    }
    try {
      await LocalNotifications.addListener('localNotificationActionPerformed', (action) => {
        const extra = action.notification?.extra as
          | { skillId?: string; dateKey?: string }
          | undefined
        if (!extra?.skillId || !extra.dateKey) {
          return
        }
        emitRealTap({
          id: action.notification.id,
          skillId: extra.skillId,
          dateKey: extra.dateKey,
          recordId: `${extra.skillId}:${extra.dateKey}`,
        })
      })
    } catch {
      // 监听失败只影响点通知进页，不影响投递
    }
  })()
}

const realRuntime: NotifyRuntime = {
  native: true,
  simulated: false,
  now: () => Date.now(),
  permission: async () => {
    try {
      return permissionOf((await LocalNotifications.checkPermissions()).display)
    } catch {
      return 'prompt'
    }
  },
  requestPermission: async () => {
    try {
      return permissionOf((await LocalNotifications.requestPermissions()).display)
    } catch {
      return 'prompt'
    }
  },
  exactAlarm: async () => {
    if (echoNotifyAvailable()) {
      try {
        return (await EchoNotify.getCapabilities()).exactAlarm
      } catch {
        // 落到 Capacitor 查询
      }
    }
    try {
      const status = await LocalNotifications.checkExactNotificationSetting()
      return status.exact_alarm === 'granted'
        ? 'granted'
        : status.exact_alarm === 'denied'
          ? 'denied'
          : 'inexact'
    } catch {
      return 'unknown'
    }
  },
  openExactAlarmSettings: async () => {
    if (echoNotifyAvailable()) {
      try {
        const result = await EchoNotify.openExactAlarmSettings()
        return result.exactAlarm
      } catch {
        // 落到 Capacitor 引导
      }
    }
    try {
      const status = await LocalNotifications.changeExactNotificationSetting()
      return status.exact_alarm === 'granted' ? 'granted' : 'denied'
    } catch {
      return 'unknown'
    }
  },
  capabilities: async (): Promise<NotifyCapabilities> => {
    const permission = await realRuntime.permission()
    const base: NotifyCapabilities = {
      platform: 'android',
      oem: '',
      sdkInt: 0,
      notificationsEnabled: permission === 'granted',
      exactAlarm: 'inexact',
      batteryUnrestricted: false,
      guardRunning: false,
      echoNotify: echoNotifyAvailable(),
      permission,
    }
    if (echoNotifyAvailable()) {
      try {
        const caps = await EchoNotify.getCapabilities()
        return { ...base, ...caps, permission }
      } catch {
        // 插件异常时只用 Capacitor 的查询结果
      }
    }
    const level = await realRuntime.exactAlarm()
    base.exactAlarm = level === 'granted' || level === 'denied' ? level : 'inexact'
    return base
  },
  schedule: async (plans) => {
    if (plans.length === 0) {
      return
    }
    if (echoNotifyAvailable()) {
      try {
        await EchoNotify.schedule({ plans })
        return
      } catch {
        // 插件异常 → Capacitor 兜底（旧包行为）
      }
    }
    try {
      await ensureLocalChannels()
      const ids = plans.map((plan) => ({ id: plan.id }))
      await LocalNotifications.cancel({ notifications: ids }).catch(() => undefined)
      await LocalNotifications.schedule({
        notifications: plans.map((plan) => ({
          id: plan.id,
          title: plan.title,
          body: plan.body,
          channelId: plan.channelId ?? NOTIFY_CHANNEL_ID,
          schedule: { at: new Date(plan.at), allowWhileIdle: true, repeats: false },
          autoCancel: true,
          extra: { skillId: plan.skillId, dateKey: plan.dateKey },
        })),
      })
    } catch {
      // 排程失败不致命：回前台补发兜底
    }
  },
  cancel: async (ids) => {
    if (ids.length === 0) {
      return
    }
    if (echoNotifyAvailable()) {
      try {
        await EchoNotify.cancel({ ids })
        return
      } catch {
        // 落到 Capacitor
      }
    }
    try {
      await LocalNotifications.cancel({ notifications: ids.map((id) => ({ id })) })
    } catch {
      // 撤销失败只是多响一次
    }
  },
  pending: async (): Promise<PendingPlan[]> => {
    if (echoNotifyAvailable()) {
      try {
        const snapshot = await EchoNotify.getPlans()
        return snapshot.plans.map((plan) => ({
          ...plan,
          deliveredAt: snapshot.delivered[String(plan.id)],
        }))
      } catch {
        // 落到 Capacitor
      }
    }
    try {
      const result = await LocalNotifications.getPending()
      return result.notifications.map((item) => {
        const extra = item.extra as { skillId?: string; dateKey?: string } | undefined
        const at = item.schedule?.at
        return {
          id: item.id,
          skillId: extra?.skillId ?? '',
          dateKey: extra?.dateKey ?? '',
          title: item.title ?? '',
          body: item.body ?? '',
          at: at ? at.getTime() : 0,
        }
      })
    } catch {
      return []
    }
  },
  post: async (plan) => {
    if (echoNotifyAvailable()) {
      try {
        await EchoNotify.postNow({ plan })
        return
      } catch {
        // 落到 Capacitor 立即投递
      }
    }
    try {
      await ensureLocalChannels()
      await LocalNotifications.schedule({
        notifications: [
          {
            id: plan.id,
            title: plan.title,
            body: plan.body,
            channelId: plan.channelId ?? NOTIFY_CHANNEL_ID,
            autoCancel: true,
            extra: { skillId: plan.skillId, dateKey: plan.dateKey },
          },
        ],
      })
    } catch {
      // 推送失败不影响存档
    }
  },
  addTapListener: (listener) => {
    realTapListeners.add(listener)
    ensureRealTapListeners()
    return () => {
      realTapListeners.delete(listener)
    }
  },
  consumeLaunchTap: async () => {
    if (echoNotifyAvailable()) {
      try {
        const result = await EchoNotify.consumeLaunchAction()
        return result.action ?? null
      } catch {
        return null
      }
    }
    // 旧包没有冷启动载荷接口；点通知由 localNotificationActionPerformed 兜住
    return null
  },
  startGuard: async () => {
    if (echoNotifyAvailable()) {
      try {
        await EchoNotify.startGuard()
      } catch {
        // 插件/系统不支持时静默（设置页会展示状态）
      }
    }
  },
  stopGuard: async () => {
    if (echoNotifyAvailable()) {
      try {
        await EchoNotify.stopGuard()
      } catch {
        // 同上
      }
    }
  },
  requestBatteryExemption: async () => {
    if (echoNotifyAvailable()) {
      try {
        await EchoNotify.requestBatteryExemption()
        return
      } catch {
        // 落到系统电池优化设置?（没有通用 Web API，只能失败）
      }
    }
  },
  openNotificationSettings: async () => {
    try {
      await openSystemNotificationSettings()
    } catch {
      // 设置页跳转失败不拦流程
    }
  },
}

/* ------------------------------------------------------------------ sim：通知实验室 */

const simRuntime: NotifyRuntime = {
  native: true,
  simulated: true,
  now: () => simNow(),
  permission: async () => simState().permission,
  requestPermission: async () => {
    const current = simState()
    if (current.permission === 'denied') {
      simLog('模拟：通知权限已被拒绝，requestPermissions 仍返回 denied', 'warn')
      return 'denied'
    }
    if (current.permission === 'prompt') {
      updateSim({ permission: 'granted' })
      simLog('模拟：用户在系统对话框里允许了通知', 'info')
    }
    return simState().permission
  },
  exactAlarm: async () => {
    const value = simState().exactAlarm
    return value === 'prompt' ? 'inexact' : value
  },
  openExactAlarmSettings: async () => {
    updateSim({ exactAlarm: 'granted' })
    simLog('模拟：精确闹钟已授权', 'info')
    return 'granted'
  },
  capabilities: async (): Promise<NotifyCapabilities> => {
    const state = simState()
    return {
      platform: 'sim',
      oem: state.platform === 'zhuoyi' ? 'HUAWEI' : 'Android',
      sdkInt: 34,
      notificationsEnabled: state.permission === 'granted',
      exactAlarm: state.exactAlarm === 'prompt' ? 'inexact' : state.exactAlarm,
      batteryUnrestricted: state.batteryUnrestricted,
      guardRunning: state.guardRunning,
      echoNotify: true,
      permission: state.permission,
      container: state.platform === 'zhuoyi' ? 'harmony-compat' : undefined,
    }
  },
  schedule: async (plans) => {
    if (plans.length === 0) {
      return
    }
    for (const plan of plans) {
      putSimPlan({ ...plan, channelId: plan.channelId ?? NOTIFY_CHANNEL_ID })
    }
    simLog(`模拟原生排程 ${plans.length} 条：${plans.map((plan) => plan.title).join('、')}`, 'info')
    ensureSimTimer()
  },
  cancel: async (ids) => {
    if (ids.length > 0) {
      removeSimPlans(ids)
      simLog(`模拟原生撤销 ${ids.length} 条排程`, 'warn')
    }
  },
  // 已投递的（posted）也要回给 JS：scheduler 用它回填 deliveredAt，避免回前台重复补投
  pending: async () =>
    [...simState().pending, ...simState().posted].map((plan) => ({
      ...planOfSim(plan),
      ...(plan.postedAt ? { deliveredAt: plan.postedAt } : {}),
    })),
  post: async (plan) => {
    postSimPlan({ ...plan, channelId: plan.channelId ?? NOTIFY_CHANNEL_ID })
  },
  addTapListener: (listener) =>
    addSimTapListener((plan) => {
      listener(tapOfPlan(plan))
    }),
  consumeLaunchTap: async () => {
    const plan = consumeSimLaunchTap()
    return plan ? tapOfPlan(plan) : null
  },
  startGuard: async () => {
    updateSim({ guardRunning: true })
    simLog('模拟：常驻通知守护已启动（前台服务）', 'info')
  },
  stopGuard: async () => {
    updateSim({ guardRunning: false })
    simLog('模拟：常驻通知守护已停止', 'warn')
  },
  requestBatteryExemption: async () => {
    updateSim({ batteryUnrestricted: true })
    simLog('模拟：已加入电池优化白名单', 'info')
  },
  openNotificationSettings: async () => {
    simLog('模拟：跳转系统通知设置页', 'info')
  },
}

/* ------------------------------------------------------------------ web：桌面浏览器 */

const webRuntime: NotifyRuntime = {
  native: false,
  simulated: false,
  now: () => Date.now(),
  permission: async () => 'prompt',
  requestPermission: async () => 'prompt',
  exactAlarm: async () => 'unknown',
  openExactAlarmSettings: async () => 'unknown',
  capabilities: async (): Promise<NotifyCapabilities> => ({
    platform: 'web',
    oem: '',
    sdkInt: 0,
    notificationsEnabled: false,
    exactAlarm: 'inexact',
    batteryUnrestricted: false,
    guardRunning: false,
    echoNotify: false,
    permission: 'prompt',
  }),
  schedule: async () => undefined,
  cancel: async () => undefined,
  pending: async () => [],
  post: async () => undefined,
  addTapListener: () => () => undefined,
  consumeLaunchTap: async () => null,
  startGuard: async () => undefined,
  stopGuard: async () => undefined,
  requestBatteryExemption: async () => undefined,
  openNotificationSettings: async () => undefined,
}

/* ------------------------------------------------------------------ 选择器 */

/** 当前生效的运行时（每次调用动态选择，实验室可在页面加载后再开模拟） */
const pick = (): NotifyRuntime =>
  simEnabled() ? simRuntime : isCapacitorNative() ? realRuntime : webRuntime

export const notifyRuntime: NotifyRuntime = {
  get native() {
    return pick().native
  },
  get simulated() {
    return pick().simulated
  },
  now: () => pick().now(),
  permission: () => pick().permission(),
  requestPermission: () => pick().requestPermission(),
  exactAlarm: () => pick().exactAlarm(),
  openExactAlarmSettings: () => pick().openExactAlarmSettings(),
  capabilities: () => pick().capabilities(),
  schedule: (plans) => pick().schedule(plans),
  cancel: (ids) => pick().cancel(ids),
  pending: () => pick().pending(),
  post: (plan) => pick().post(plan),
  addTapListener: (listener) => pick().addTapListener(listener),
  consumeLaunchTap: () => pick().consumeLaunchTap(),
  startGuard: () => pick().startGuard(),
  stopGuard: () => pick().stopGuard(),
  requestBatteryExemption: () => pick().requestBatteryExemption(),
  openNotificationSettings: () => pick().openNotificationSettings(),
}

/** 平台门控（兼容旧导出名）：桌面/浏览器 false，真实 APK 与实验室模拟 true */
export const isNativePlatform = (): boolean => notifyRuntime.native

/** 只是「真实 Capacitor 原生」判断（模拟不算），原生专属逻辑用 */
export const isRealNative = (): boolean => isCapacitorNative()

/** 确保通知通道存在（真实路径降级用；原生插件自己建通道） */
export const ensureChannels = async (): Promise<void> => {
  if (simEnabled() || !isCapacitorNative()) {
    return
  }
  if (echoNotifyAvailable()) {
    return
  }
  await ensureLocalChannels()
}

/* ------------------------------------------------------------------ 实验室打桩 */

/** 模拟模型回复（仅模拟模式且开启打桩；真实环境返回 null） */
export const mockModelReply = (): string | null => {
  if (!simEnabled()) {
    return null
  }
  const state = simState()
  return state.mockModel ? state.mockReply : null
}

/** 模拟检索命中（仅模拟模式且开启打桩；真实环境返回 null） */
export const mockSearchHits = (): NotifySearchHit[] | null => {
  if (!simEnabled()) {
    return null
  }
  const state = simState()
  return state.mockSearch ? state.mockSearchHits : null
}
