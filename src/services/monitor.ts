/**
 * 监控台（v0.1.8）：记录每一次对外的 API 调用——模型请求、语音 TTS/ASR、
 * 文件上传、连通性测试——含供应商、模型/音色、端点、成败、耗时与 token 用量。
 * 环形上限 200 条，localStorage 持久（重启不丢），可一键清空或导出 JSON。
 * 记录只写内存与本地，不上传任何远端。
 */
import { create } from 'zustand'
import { createId } from '../utils/id.js'
import { downloadFile } from './download.js'

export type MonitorKind = 'chat' | 'tts' | 'asr' | 'upload' | 'verify' | 'image'

export type MonitorEntry = {
  id: string
  /** 时间戳（ms） */
  at: number
  kind: MonitorKind
  /** 供应商显示名（DeepSeek 官方 / OpenRouter / 演示模式 / 百度千帆…） */
  provider: string
  /** 模型名；语音调用为音色/ASR */
  model?: string
  /** 端点（host + path 或纯 path） */
  endpoint?: string
  ok: boolean
  /** 耗时 ms；流式对话=整段消费完 */
  ms: number
  tokensIn?: number
  tokensOut?: number
  /** 附加说明：开关标志、朗读字数、错误消息等 */
  detail?: string
}

const MAX_ENTRIES = 200
const KEYS = {
  entries: 'chatbox:monitor',
  enabled: 'chatbox:monitor-enabled',
} as const

const readEnabled = (): boolean => {
  try {
    return localStorage.getItem(KEYS.enabled) !== 'false'
  } catch {
    return true
  }
}

const readEntries = (): MonitorEntry[] => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEYS.entries) ?? '[]') as unknown
    if (!Array.isArray(raw)) {
      return []
    }
    return raw.filter(
      (item): item is MonitorEntry =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as MonitorEntry).id === 'string' &&
        typeof (item as MonitorEntry).at === 'number' &&
        typeof (item as MonitorEntry).kind === 'string' &&
        typeof (item as MonitorEntry).ok === 'boolean'
    )
  } catch {
    return []
  }
}

const persist = (entries: MonitorEntry[]) => {
  try {
    localStorage.setItem(KEYS.entries, JSON.stringify(entries))
  } catch {
    // 存储不可用时只留在内存
  }
}

type MonitorState = {
  entries: MonitorEntry[]
  enabled: boolean
}

export const useMonitor = create<MonitorState>(() => ({
  entries: readEntries(),
  enabled: readEnabled(),
}))

/** 记录一次调用；监控开关关闭时直接丢弃 */
export const recordMonitor = (entry: Omit<MonitorEntry, 'id' | 'at'>) => {
  const { enabled, entries } = useMonitor.getState()
  if (!enabled) {
    return
  }
  const next = [{ ...entry, id: createId(), at: Date.now() }, ...entries].slice(0, MAX_ENTRIES)
  persist(next)
  useMonitor.setState({ entries: next })
}

export const setMonitorEnabled = (enabled: boolean) => {
  try {
    localStorage.setItem(KEYS.enabled, String(enabled))
  } catch {
    // 忽略
  }
  useMonitor.setState({ enabled })
}

export const clearMonitor = () => {
  persist([])
  useMonitor.setState({ entries: [] })
}

/** 导出全部记录为 JSON 文件（走与导出人设/会话相同的下载通道） */
export const exportMonitorLog = () => {
  const { entries } = useMonitor.getState()
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')
  const blob = new Blob(
    [JSON.stringify({ exportedAt: new Date().toISOString(), count: entries.length, entries }, null, 2)],
    { type: 'application/json' }
  )
  void downloadFile(`chatbox_monitor_${stamp}.json`, blob)
}
