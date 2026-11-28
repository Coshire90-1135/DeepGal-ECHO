/**
 * 一键导入/导出「全部配置」（设置 → 数据管理，v0.2.5）：
 * 把本机散落各处的用户配置打包成一个 JSON 文件带走，或在另一台设备上整体恢复。
 *
 * Bundle 格式（echo-config v1，稳定格式，改动需兼容旧文件）：
 * { format, version, exportedAt, settings, personas, prompts, memory }
 * - settings：settings.ts 的 exportSettingsSnapshot()（localStorage 原文键值表，含 API Key）；
 * - personas：人设库全量 personaToExport()（chatbox-persona v1 交换格式，条目顶层带原 id）；
 * - prompts：提示词覆盖层文档（promptOverrides.ts 的导出 JSON 原样解析进来）；
 * - memory：长期记忆库（内存 store 当前值；底层 IndexedDB 权威 + localStorage 镜像，导入走 importMemoryState 归一）。
 * 对话记录（IndexedDB chat-demo）不打包——那属于历史导入/导出的职责。
 *
 * 导入顺序即数据依赖顺序：先 settings（纯 localStorage 键值），再 prompts，
 * 然后逐个 upsertPersona（保留原 id；重名自动改名由 service 层负责），
 * 最后 memory（非空才覆盖）。settings 落盘后不立即写 store，统一整页 reload 重水合。
 */
import { exportSettingsSnapshot, importSettingsSnapshot } from './settings.js'
import { personaFromExport, personaToExport, type PersonaExport } from './persona/types.js'
import { upsertPersona, usePersonaStore } from './persona/service.js'
import { exportPromptOverridesJson, importPromptOverridesJson } from './promptOverrides.js'
import { importMemoryState, useMemory } from './gal/memoryStore.js'
import { downloadFile } from './download.js'

/** Bundle 格式标识与当前版本；导入只认 format === 'echo-config' 且 version === 1 */
const BUNDLE_FORMAT = 'echo-config'
const BUNDLE_VERSION = 1

/**
 * bundle 里的人设条目：chatbox-persona v1 交换格式 + 顶层 id。
 * PersonaExport 本身不带 id，但「全部配置」的导入要保留原 id（会话引用/激活态不断链），
 * 所以导出时在条目顶层多塞一个 id 字段；旧版 bundle 没有 id 时导入自动新建。
 */
export type ConfigBundlePersonaEntry = PersonaExport & { id?: string }

/** 导出/导入的完整 bundle；personas 在导入前是未解析的交换格式 */
export type ConfigBundle = {
  format: 'echo-config'
  version: 1
  exportedAt: string
  /** localStorage 设置键值表（settings.ts KEYS 登记过的键，含 API Key） */
  settings: Record<string, string>
  /** 全部人设（chatbox-persona v1 交换格式，条目顶层带原 id） */
  personas: ConfigBundlePersonaEntry[]
  /** 提示词覆盖层文档；null = 没有任何覆盖 */
  prompts: unknown | null
  /** 长期记忆库（MemoryState 原样）；null = 空库 */
  memory: unknown | null
}

/** format 对但 version 不是 1：界面按「版本不受支持」提示，与「文件无效」区分开 */
export class ConfigVersionError extends Error {
  constructor(readonly version: unknown) {
    super(`unsupported config bundle version: ${String(version)}`)
  }
}

/**
 * 解析并校验 bundle：format 不对 / 结构损坏返回 null（→ 界面提示文件无效），
 * format 对但 version 不是 1 抛 ConfigVersionError（→ 提示版本不受支持）。
 * settings/prompts/memory 字段缺省按空处理，宽容老文件；personas 只认数组。
 */
export const readBundle = (value: unknown): ConfigBundle | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const record = value as Record<string, unknown>
  if (record.format !== BUNDLE_FORMAT) {
    return null
  }
  if (record.version !== BUNDLE_VERSION) {
    throw new ConfigVersionError(record.version)
  }
  const settings: Record<string, string> = {}
  if (record.settings && typeof record.settings === 'object' && !Array.isArray(record.settings)) {
    for (const [key, raw] of Object.entries(record.settings as Record<string, unknown>)) {
      if (typeof raw === 'string') {
        settings[key] = raw
      }
    }
  }
  const personas = Array.isArray(record.personas)
    ? (record.personas as unknown[]).filter(
        (item): item is ConfigBundlePersonaEntry => !!item && typeof item === 'object'
      )
    : []
  return {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    exportedAt: typeof record.exportedAt === 'string' ? record.exportedAt : '',
    settings,
    personas,
    prompts: record.prompts ?? null,
    memory: record.memory ?? null,
  }
}

/** 校验任意输入是否为合法 bundle（弹确认框前的廉价检查） */
export const isValidBundle = (value: unknown): value is ConfigBundle => readBundle(value) !== null

/**
 * 收集当前全部配置为一个 bundle（内存里拼，不落盘不弹窗）。
 * 任何一项收集失败都按空值处理：导出永远成功，能带多少带多少。
 */
export const buildConfigBundle = (): ConfigBundle => {
  let settings: Record<string, string> = {}
  try {
    settings = exportSettingsSnapshot()
  } catch {
    // 收集失败按空表处理
  }
  let personas: ConfigBundlePersonaEntry[] = []
  try {
    // service.ts 在模块加载时只建 zustand store、不碰 IndexedDB，这里同步读内存态
    personas = usePersonaStore.getState().personas.flatMap((persona) => {
      try {
        return [{ ...personaToExport(persona), id: persona.id }]
      } catch {
        return []
      }
    })
  } catch {
    // 人设库读不到按空处理
  }
  let prompts: unknown | null = null
  try {
    prompts = JSON.parse(exportPromptOverridesJson()) as unknown
  } catch {
    // 覆盖层损坏按 null 处理
  }
  let memory: unknown | null = null
  try {
    // v1.2.1：从内存 store 读（IndexedDB/localStorage 已水合），不再直接扒 localStorage 单副本
    const state = useMemory.getState().memory
    memory = state.items.length > 0 ? state : null
  } catch {
    // store 不可用按空库处理
  }
  return {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    exportedAt: new Date().toISOString(),
    settings,
    personas,
    prompts,
    memory,
  }
}

/** 导出时间戳 → 文件名安全串（Windows 不允许 : / 等字符，只留数字与连字符） */
const fileStamp = (): string => {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
  )
}

/** 序列化并触发浏览器下载（echo-config_YYYYMMDD-HHmm.json）；调用方负责 toast */
export const downloadConfigBundle = (bundle: ConfigBundle): void => {
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
  downloadFile(`echo-config_${fileStamp()}.json`, blob)
}

/** 解析 JSON 文本 → bundle；JSON 损坏返回 null，版本不对抛 ConfigVersionError */
export const parseConfigBundle = (text: string): ConfigBundle | null => {
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return null
  }
  return readBundle(parsed)
}

/** 导入的单步结果（供调用方核对条数；导入链路本身不中断在非致命步骤上） */
export type ConfigImportReport = {
  settingsKeys: number
  personasImported: number
  promptsApplied: boolean
  memoryApplied: boolean
}

/**
 * 按依赖顺序写回一个 bundle：
 * 1) importSettingsSnapshot —— 只写登记过的键（含 API Key），store 不动，reload 后重水合；
 * 2) prompts 非空 → importPromptOverridesJson（整体替换覆盖层；文件里没有合法键时返回
 *    false——导出时本来就没有覆盖属于正常情况，不算失败）；
 * 3) personas 逐个 personaFromExport → upsertPersona（保留原 id；单个人设损坏只跳过它，
 *    不中断整个导入）；
 * 4) memory 非空 → importMemoryState（库内自带归一，非法输入回空库也不抛）。
 * 致命错误（不该发生，防御性兜底）向上抛给组件层统一提示。
 */
export const applyConfigBundle = async (bundle: ConfigBundle): Promise<ConfigImportReport> => {
  const settingsKeys = importSettingsSnapshot(bundle.settings)

  let promptsApplied = false
  if (bundle.prompts !== null && bundle.prompts !== undefined) {
    promptsApplied = importPromptOverridesJson(JSON.stringify(bundle.prompts))
  }

  let personasImported = 0
  for (const exported of bundle.personas) {
    const persona = personaFromExport(exported)
    if (!persona) {
      continue
    }
    // 保留原 id（PersonaExport 不带 id，取条目顶层的；旧 bundle 没有 → 新建）
    const rawId = (exported as { id?: unknown }).id
    const id = typeof rawId === 'string' && rawId ? rawId : ''
    // createdAt 显式置空：同 id 已存在时沿用原 createdAt，全新时由 service 层落 now
    await upsertPersona({ ...persona, id, createdAt: undefined })
    personasImported += 1
  }

  let memoryApplied = false
  if (bundle.memory !== null && bundle.memory !== undefined) {
    memoryApplied = importMemoryState(bundle.memory)
  }

  return { settingsKeys, personasImported, promptsApplied, memoryApplied }
}
