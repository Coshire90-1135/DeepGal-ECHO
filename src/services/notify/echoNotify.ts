/**
 * v1.2.0：EchoNotify 原生通知桥（Android 侧见 android/app/src/main/java/com/dshf/chatbox/EchoNotifyPlugin.java）。
 *
 * 为什么需要它：华为卓易通兼容层里的 App 退到后台约 3 秒即被冻结，WebView 的 JS
 * 不再运行；Capacitor LocalNotifications 的占位通知到点已无法再「唤起 JS 生成内容」。
 * 因此投递必须交给原生：JS 只负责在前台提前生成好正文，原生按闹钟到点直接 post。
 *
 * 插件缺失（旧 APK / 浏览器 / 未 cap sync）时，调用方 runtime.ts 会降级回
 * @capacitor/local-notifications，保证不炸。
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import type { PluginListenerHandle } from '@capacitor/core'

/** 交给原生的最小投递载荷（原生只认这几个字段，正文已生成好） */
export type EchoNativePlan = {
  id: number
  skillId: string
  /** 事件日 YYYY-MM-DD */
  dateKey: string
  title: string
  body: string
  /** 目标触发时刻（epoch ms） */
  at: number
  channelId?: string
}

/** 点通知回传给 JS 的载荷 */
export type EchoTapPayload = {
  id: number
  skillId: string
  dateKey: string
  recordId: string
}

export type EchoCapabilities = {
  /** Build.MANUFACTURER / BRAND，UI 用来给华为/小米等厂商引导 */
  oem: string
  sdkInt: number
  /** 系统通知总开关（NotificationManagerCompat.areNotificationsEnabled） */
  notificationsEnabled: boolean
  /** granted=可精确；denied=不可；inexact=降级（系统会走 setAndAllowWhileIdle） */
  exactAlarm: 'granted' | 'denied' | 'inexact'
  /** 是否已忽略电池优化 */
  batteryUnrestricted: boolean
  /** 常驻守护服务是否在跑 */
  guardRunning: boolean
  /** 容器/厂商附加标记（如 "huawei" / "harmony-compat"），仅展示用 */
  container?: string
}

export type EchoPlanSnapshot = {
  plans: EchoNativePlan[]
  /** id(字符串) → 已投递时刻（原生侧回执，JS 回填 deliveredAt 用） */
  delivered: Record<string, number>
}

export interface EchoNotifyPlugin {
  /** 覆盖式写入待触发计划（同 id 覆盖，不在 plans 里的旧计划保留，需先 cancel） */
  schedule(options: { plans: EchoNativePlan[] }): Promise<{ scheduled: number }>
  cancel(options: { ids: number[] }): Promise<void>
  getPlans(): Promise<EchoPlanSnapshot>
  /** 立即投递（回前台补发 / 设置页测试通知） */
  postNow(options: { plan: EchoNativePlan }): Promise<void>
  /** 冷启动时取走点击载荷（只返回一次） */
  consumeLaunchAction(): Promise<{ action: EchoTapPayload | null }>
  getCapabilities(): Promise<EchoCapabilities>
  openExactAlarmSettings(): Promise<{ exactAlarm: EchoCapabilities['exactAlarm'] }>
  openNotificationSettings(): Promise<void>
  requestBatteryExemption(): Promise<{ batteryUnrestricted: boolean }>
  startGuard(): Promise<{ running: boolean }>
  stopGuard(): Promise<{ running: boolean }>
  addListener(
    eventName: 'notificationAction',
    listenerFunc: (payload: EchoTapPayload) => void
  ): Promise<PluginListenerHandle>
}

/** 插件注册（Capacitor 在原生侧按 @CapacitorPlugin(name) 匹配；浏览器里是空壳） */
export const EchoNotify = registerPlugin<EchoNotifyPlugin>('EchoNotify')

/** 原生插件是否真的可用（旧 APK 没有这个类时返回 false） */
export const echoNotifyAvailable = (): boolean => {
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('EchoNotify')
  } catch {
    return false
  }
}

/** 平台是否原生（仅 Capacitor，不含模拟运行时） */
export const isCapacitorNative = (): boolean => {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}
