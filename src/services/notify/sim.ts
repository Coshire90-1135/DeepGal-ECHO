/**
 * v1.2.0：通知模拟运行时（电脑端「通知实验室」用）。
 *
 * 目的：在不碰真机的条件下，把 APK 通知链路的全部行为（权限、精确闹钟、预生成、
 * 原生定时投递、点通知进会话、卓易通后台冻结、时间旅行）在浏览器里复现出来。
 *
 * 启用方式（两者任一）：
 * - URL 带 ?notifysim=1（主应用 / 实验室页均可）；
 * - 实验室页在启动时调用 enableSim()（写 sessionStorage）。
 * 仅仅打开实验室之外的普通页面不会启用，正常桌面行为不变。
 *
 * 设计成「模拟操作系统」：pending=已排程未触发，posted=通知栏里已出现的通知；
 * 1s 定时器模拟系统闹钟。卓易通规则：App 在后台 + 未开守护 + 打开冻结开关时，
 * 到点不投递（复现旧版「只有开着 App 才收到」），回前台由补发逻辑兜住。
 */
import type { NotifySearchHit } from './types.js'

const SIM_ENABLED_KEY = 'chatbox:notify-sim-enabled'
const SIM_STATE_KEY = 'chatbox:notify-sim-state'

export type SimPermission = 'granted' | 'denied' | 'prompt'
export type SimExactAlarm = 'granted' | 'prompt' | 'denied'
/** 模拟平台：android=普通安卓（后台可跑）；zhuoyi=华为卓易通兼容层（会冻结） */
export type SimPlatform = 'android' | 'zhuoyi'
export type SimAppState = 'foreground' | 'background'

export type SimPlan = {
  id: number
  skillId: string
  dateKey: string
  title: string
  body: string
  /** 目标触发时刻（epoch ms） */
  at: number
  channelId?: string
  /** 已投递时刻 */
  postedAt?: number
  /** 用户点了这条通知的时刻 */
  tappedAt?: number
  /** 因冻结错过一次投递的时刻（回前台补发后清空） */
  missedAt?: number
}

export type SimLogLevel = 'info' | 'warn' | 'error' | 'tap'
export type SimLogEntry = { id: number; at: number; level: SimLogLevel; text: string }

export type SimState = {
  platform: SimPlatform
  appState: SimAppState
  permission: SimPermission
  exactAlarm: SimExactAlarm
  batteryUnrestricted: boolean
  guardRunning: boolean
  /** 卓易通后台冻结开关（关掉用于对照实验） */
  freezeInBackground: boolean
  /** 时间旅行偏移：simNow = Date.now() + timeOffsetMs */
  timeOffsetMs: number
  /** 生成走打桩假回复（无需 API Key） */
  mockModel: boolean
  mockReply: string
  /** 检索走打桩命中（无需 Key） */
  mockSearch: boolean
  mockSearchHits: NotifySearchHit[]
  pending: SimPlan[]
  posted: SimPlan[]
  log: SimLogEntry[]
  /** 冷启动点通知的计划 id（模拟「App 被杀后点通知」；只消费一次） */
  launchTapId?: number
}

const DEFAULT_REPLY =
  '早呀，今天也要好好吃早饭。\n我把窗帘拉开了一点，阳光刚好落在桌上。\n路上慢一点，别又踩着点跑。'

const DEFAULT_HITS: NotifySearchHit[] = [
  {
    title: '今日要闻：城市天气与出行提示',
    url: 'https://example.com/news/weather',
    snippet: '今天多云转晴，早晚温差较大，午后有短时阵雨，出门记得带伞。',
  },
  {
    title: '科技早报：本周值得关注的三个更新',
    url: 'https://example.com/news/tech',
    snippet: '多家厂商在本周发布新版本，重点集中在端侧模型与跨设备协同。',
  },
]

const DEFAULT_STATE: SimState = {
  platform: 'zhuoyi',
  appState: 'foreground',
  permission: 'granted',
  exactAlarm: 'granted',
  batteryUnrestricted: false,
  guardRunning: false,
  freezeInBackground: true,
  timeOffsetMs: 0,
  mockModel: true,
  mockReply: DEFAULT_REPLY,
  mockSearch: true,
  mockSearchHits: DEFAULT_HITS,
  pending: [],
  posted: [],
  log: [],
  launchTapId: undefined,
}

const safeSession = (): Storage | null => {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

const safeLocal = (): Storage | null => {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

let overrideEnabled: boolean | null = null
let state: SimState = DEFAULT_STATE
let loaded = false
const listeners = new Set<() => void>()
const tapListeners = new Set<(plan: SimPlan) => void>()
let logSeq = 0

/** URL 参数 ?notifysim=1 或 sessionStorage 标记 → 模拟模式 */
export const simEnabled = (): boolean => {
  if (overrideEnabled !== null) {
    return overrideEnabled
  }
  const session = safeSession()
  if (session?.getItem(SIM_ENABLED_KEY) === '1') {
    return true
  }
  try {
    return new URLSearchParams(window.location.search).get('notifysim') === '1'
  } catch {
    return false
  }
}

/** 实验室显式启用模拟（写 sessionStorage，刷新后仍生效；关闭标签页即失效） */
export const enableSim = (): void => {
  overrideEnabled = true
  safeSession()?.setItem(SIM_ENABLED_KEY, '1')
  ensureSimTimer()
  emit()
}

/** 实验室显式关闭模拟 */
export const disableSim = (): void => {
  overrideEnabled = false
  safeSession()?.removeItem(SIM_ENABLED_KEY)
  stopSimTimer()
  emit()
}

const normalizePlan = (raw: unknown): SimPlan | null => {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const item = raw as Record<string, unknown>
  const id = Number(item.id)
  if (!Number.isFinite(id)) {
    return null
  }
  return {
    id,
    skillId: String(item.skillId ?? ''),
    dateKey: String(item.dateKey ?? ''),
    title: String(item.title ?? ''),
    body: String(item.body ?? ''),
    at: Number(item.at) || 0,
    channelId: typeof item.channelId === 'string' ? item.channelId : undefined,
    postedAt: Number(item.postedAt) || undefined,
    tappedAt: Number(item.tappedAt) || undefined,
    missedAt: Number(item.missedAt) || undefined,
  }
}

const normalizeState = (raw: unknown): SimState => {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const pending = Array.isArray(source.pending)
    ? source.pending.map(normalizePlan).filter((item): item is SimPlan => !!item)
    : []
  const posted = Array.isArray(source.posted)
    ? source.posted.map(normalizePlan).filter((item): item is SimPlan => !!item)
    : []
  const log = Array.isArray(source.log)
    ? (source.log as SimLogEntry[])
        .filter((item) => item && typeof item.text === 'string')
        .slice(-200)
    : []
  return {
    platform: source.platform === 'android' ? 'android' : 'zhuoyi',
    appState: source.appState === 'background' ? 'background' : 'foreground',
    permission:
      source.permission === 'denied' || source.permission === 'prompt'
        ? source.permission
        : 'granted',
    exactAlarm:
      source.exactAlarm === 'denied' || source.exactAlarm === 'prompt'
        ? source.exactAlarm
        : 'granted',
    batteryUnrestricted: source.batteryUnrestricted === true,
    guardRunning: source.guardRunning === true,
    freezeInBackground: source.freezeInBackground !== false,
    timeOffsetMs: Number(source.timeOffsetMs) || 0,
    mockModel: source.mockModel !== false,
    mockReply: typeof source.mockReply === 'string' ? source.mockReply : DEFAULT_REPLY,
    mockSearch: source.mockSearch !== false,
    mockSearchHits: Array.isArray(source.mockSearchHits)
      ? (source.mockSearchHits as NotifySearchHit[]).slice(0, 20)
      : DEFAULT_HITS,
    pending,
    posted,
    log,
    launchTapId: Number(source.launchTapId) || undefined,
  }
}

const ensureLoaded = (): SimState => {
  if (loaded) {
    return state
  }
  loaded = true
  try {
    const raw = safeLocal()?.getItem(SIM_STATE_KEY)
    state = raw ? normalizeState(JSON.parse(raw) as unknown) : { ...DEFAULT_STATE }
  } catch {
    state = { ...DEFAULT_STATE }
  }
  if (simEnabled()) {
    ensureSimTimer()
  }
  return state
}

const persist = (): void => {
  try {
    safeLocal()?.setItem(SIM_STATE_KEY, JSON.stringify(state))
  } catch {
    // 存储不可用时只保留在内存（实验室里足够）
  }
}

const emit = (): void => {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // 单个订阅者异常不影响其他订阅者
    }
  }
}

/** 当前模拟状态（只读快照；修改一律走 updateSim / 专用函数） */
export const simState = (): SimState => ensureLoaded()

/** 状态变化订阅（React 外部 store 用） */
export const subscribeSim = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 打日志（实验室日志面板）；同时写入模拟状态 */
export const simLog = (text: string, level: SimLogLevel = 'info'): void => {
  ensureLoaded()
  logSeq += 1
  state = {
    ...state,
    log: [...state.log, { id: logSeq, at: simNow(), level, text }].slice(-200),
  }
  persist()
  emit()
}

/** 局部更新模拟状态（自动持久化与通知订阅者） */
export const updateSim = (patch: Partial<SimState>): void => {
  ensureLoaded()
  state = { ...state, ...patch }
  persist()
  emit()
}

/** 恢复出厂模拟状态（保留启用标记） */
export const resetSim = (): void => {
  loaded = true
  state = { ...DEFAULT_STATE, log: [] }
  persist()
  emit()
}

/** 模拟时间（含时间旅行偏移） */
export const simNow = (): number => Date.now() + ensureLoaded().timeOffsetMs

/** 模拟时间对应的本地日期 YYYY-MM-DD */
export const simDateKey = (): string => {
  const now = new Date(simNow())
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`
}

/** 设置模拟时钟到指定时刻（Date 或 epoch ms） */
export const setSimTime = (target: Date | number): void => {
  const epoch = target instanceof Date ? target.getTime() : target
  updateSim({ timeOffsetMs: epoch - Date.now() })
  simLog(`时间旅行 → ${new Date(epoch).toLocaleString('zh-CN')}`, 'warn')
  deliverDueSimPlans()
}

/** 模拟时钟前进（毫秒），并让系统闹钟按时间顺序补投 */
export const advanceSim = (deltaMs: number): void => {
  updateSim({ timeOffsetMs: ensureLoaded().timeOffsetMs + deltaMs })
  deliverDueSimPlans()
}

/** 跳到下一个指定 HH:MM（今天没到就今天，过了就明天） */
export const jumpToTime = (hhmm: string): number => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm)
  const now = new Date(simNow())
  const hour = match ? Number(match[1]) : 8
  const minute = match ? Number(match[2]) : 0
  let target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0)
  if (target.getTime() <= now.getTime()) {
    target = new Date(target.getTime() + 24 * 3600_000)
  }
  setSimTime(target)
  return target.getTime()
}

/** 是否投递得出去：前台永远可投；后台时卓易通且未开守护且开启冻结 → 投不出去 */
export const simCanDeliver = (): boolean => {
  const current = ensureLoaded()
  if (current.appState === 'foreground') {
    return true
  }
  if (current.permission !== 'granted') {
    return false
  }
  if (current.platform === 'zhuoyi' && current.freezeInBackground && !current.guardRunning) {
    return false
  }
  return true
}

/** 写入/覆盖一条待触发计划（模拟原生 schedule；同 id 覆盖） */
export const putSimPlan = (plan: SimPlan): void => {
  ensureLoaded()
  const pending = state.pending.filter((item) => item.id !== plan.id)
  state = { ...state, pending: [...pending, plan] }
  persist()
  emit()
}

/** 撤销待触发计划 */
export const removeSimPlans = (ids: number[]): void => {
  ensureLoaded()
  const set = new Set(ids)
  state = { ...state, pending: state.pending.filter((item) => !set.has(item.id)) }
  persist()
  emit()
}

/** 立即投递（前台补发 / 实验室「立即推送」）：写入通知栏 posted */
export const postSimPlan = (plan: SimPlan): void => {
  ensureLoaded()
  if (state.permission !== 'granted') {
    simLog(`通知权限未授予，投递失败：${plan.title}`, 'warn')
    return
  }
  const postedPlan: SimPlan = {
    ...plan,
    postedAt: simNow(),
    missedAt: undefined,
  }
  state = {
    ...state,
    pending: state.pending.filter((item) => item.id !== plan.id),
    posted: [postedPlan, ...state.posted.filter((item) => item.id !== plan.id)].slice(0, 50),
  }
  persist()
  simLog(`通知已投递：${plan.title} · ${plan.body.slice(0, 24)}`, 'info')
  emit()
}

/**
 * 系统闹钟到点：把已到时的 pending 投递出去。
 * 卓易通冻结时投不出去的，打上 missedAt 并留在 pending 里，等回前台补发。
 */
export const deliverDueSimPlans = (): void => {
  ensureLoaded()
  const now = simNow()
  const due = state.pending.filter((plan) => plan.at <= now)
  if (due.length === 0) {
    return
  }
  const canDeliver = simCanDeliver()
  let changed = false
  const keep: SimPlan[] = []
  const posted: SimPlan[] = []
  for (const plan of state.pending) {
    if (plan.at > now) {
      keep.push(plan)
      continue
    }
    if (canDeliver) {
      posted.push({ ...plan, postedAt: plan.at, missedAt: undefined })
      changed = true
    } else {
      // 已经标记过就不再刷日志，避免每秒一条
      if (!plan.missedAt) {
        changed = true
      }
      keep.push(plan.missedAt ? plan : { ...plan, missedAt: now })
    }
  }
  if (!changed) {
    return
  }
  state = {
    ...state,
    pending: keep,
    posted: [...posted.reverse(), ...state.posted].slice(0, 50),
  }
  persist()
  if (posted.length > 0) {
    for (const plan of posted) {
      simLog(`系统闹钟触发：${plan.title}`, 'info')
    }
  } else {
    simLog('卓易通后台冻结：到点的通知投不出去，等回前台补发', 'warn')
  }
  emit()
}

let simTimer: number | null = null
const SIM_TICK_MS = 1000

const tick = (): void => {
  deliverDueSimPlans()
}

/** 启动模拟系统闹钟（模拟模式启用时） */
export const ensureSimTimer = (): void => {
  if (typeof window === 'undefined' || simTimer !== null) {
    return
  }
  simTimer = window.setInterval(tick, SIM_TICK_MS)
}

/** 停止模拟系统闹钟（关闭模拟模式时） */
export const stopSimTimer = (): void => {
  if (simTimer !== null) {
    window.clearInterval(simTimer)
    simTimer = null
  }
}

/** 点通知：标记已点、通知订阅者（App 内进会话页 / 实验室里打开会话） */
export const tapSimPlan = (id: number): void => {
  ensureLoaded()
  const plan = state.posted.find((item) => item.id === id)
  if (!plan) {
    return
  }
  state = {
    ...state,
    posted: state.posted.map((item) => (item.id === id ? { ...item, tappedAt: simNow() } : item)),
  }
  persist()
  simLog(`点了通知：${plan.title}`, 'tap')
  const listenersSnapshot = [...tapListeners]
  for (const listener of listenersSnapshot) {
    try {
      listener(plan)
    } catch {
      // 单个订阅者异常不影响点击链路
    }
  }
  emit()
}

/** 订阅「点通知」（模拟原生 notificationAction 事件） */
export const addSimTapListener = (listener: (plan: SimPlan) => void): (() => void) => {
  tapListeners.add(listener)
  return () => {
    tapListeners.delete(listener)
  }
}

/** 模拟「App 被杀后点通知冷启动」：记在持久化状态里，刷新页面后仍能消费 */
export const setSimLaunchTap = (plan: SimPlan): void => {
  updateSim({ launchTapId: plan.id })
  simLog('模拟冷启动点通知：' + plan.title, 'tap')
}

/** 取走冷启动点通知（只返回一次） */
export const consumeSimLaunchTap = (): SimPlan | null => {
  const current = ensureLoaded()
  if (!current.launchTapId) {
    return null
  }
  const plan = current.posted.find((item) => item.id === current.launchTapId)
  updateSim({ launchTapId: undefined })
  return plan ?? null
}

/** 清空通知栏（实验室「清空已投递」） */
export const clearSimPosted = (): void => {
  updateSim({ posted: [] })
}

/** 清空待触发计划（实验室「撤掉全部排程」） */
export const clearSimPending = (): void => {
  updateSim({ pending: [] })
}

/** 模拟「回前台」：投递被冻结错过的计划，并把 App 状态切回前台 */
export const simReturnForeground = (): void => {
  updateSim({ appState: 'foreground' })
  deliverDueSimPlans()
  simLog('App 回到前台', 'info')
}

/** 模拟「退到后台」：卓易通会冻结，普通安卓不会 */
export const simGoBackground = (): void => {
  const current = ensureLoaded()
  updateSim({ appState: 'background' })
  if (current.platform === 'zhuoyi' && current.freezeInBackground && !current.guardRunning) {
    simLog('App 退到后台：卓易通将在约 3 秒后冻结进程（JS 不再运行）', 'warn')
  } else {
    simLog('App 退到后台（进程仍可运行）', 'info')
  }
}

export const SIM_DEFAULTS = { DEFAULT_REPLY, DEFAULT_HITS }
