/**
 * v1.1.0：定时通知配置（zustand + localStorage 单文档）。
 * v1.2.0：新增「通知专用模型」「保留期/预生成提前量/常驻守护」两组配置；
 * 自定义通知统一为模型生成（旧 useApi=false 自动迁移）。
 *
 * - 存储键 `chatbox:notify-config`，一份 JSON 文档：
 *   { skills, custom, model, behavior }。
 * - 读写容错照 settings.ts 的口径：JSON 解析失败 / 字段缺失 / 类型不对一律回默认值，
 *   绝不让坏数据把通知调度弄挂。
 * - 桌面端读写照常（不设门控）：设置 UI 桌面不显示由界面层负责，这里只保证数据层可用。
 */
import { create } from 'zustand'
import {
  CUSTOM_SKILL_MAX,
  CUSTOM_SKILL_PREFIX,
  NOTIFY_SKILL_IDS,
  type CustomSkill,
  type SkillId,
} from './types.js'

/** 单个技能的配置：开关、触发时刻（本地 HH:MM）、是否先跑 DeepSeek 检索再生成 */
export type SkillConfig = {
  enabled: boolean
  /** 本地 HH:MM（24 小时制） */
  time: string
  /** 到点后是否先联网检索（只有 DeepSeek 官方 Key 可用时才真检索） */
  useSearch: boolean
}

/**
 * v1.2.0：通知生成模型。providerId 空串=跟随主聊天；model 空串=用供应商自己的模型名。
 * 供应商列表与 Key 复用「设置 → 模型」里的配置，通知不单独存 Key。
 */
export type NotifyModelConfig = {
  providerId: string
  model: string
}

/**
 * v1.2.0：通知行为。
 * - retentionDays：记录保留天数，0=永不自动删除；
 * - preGenerateLeadHours：提前多少小时预生成下一次通知（卓易通关闭 App 后仍能到点投递的关键）；
 * - guardEnabled：是否启用常驻通知守护（前台服务，耗电但更稳）。
 */
export type NotifyBehaviorConfig = {
  retentionDays: number
  preGenerateLeadHours: number
  guardEnabled: boolean
}

export type NotifyConfigDoc = {
  skills: Record<SkillId, SkillConfig>
  /** 自定义技能（v1.1.2）：数组保序（设置页按添加顺序展示） */
  custom: CustomSkill[]
  /** v1.2.0：通知专用模型 */
  model: NotifyModelConfig
  /** v1.2.0：保留期 / 预生成 / 守护 */
  behavior: NotifyBehaviorConfig
}

/** localStorage 单文档键（照 chatbox:* 命名惯例） */
export const NOTIFY_CONFIG_KEY = 'chatbox:notify-config'

/** 保留期可选值（设置页下拉；0=永久） */
export const RETENTION_DAY_OPTIONS = [3, 7, 14, 30, 0] as const
/** 预生成提前量可选值（小时） */
export const PREGEN_LEAD_OPTIONS = [6, 12, 24] as const

/** 出厂默认：全部关闭；时刻与检索开关按技能各自的合理值预置 */
const DEFAULT_CONFIG: NotifyConfigDoc = {
  skills: {
    morningBriefing: { enabled: false, time: '07:30', useSearch: true },
    goodnight: { enabled: false, time: '23:00', useSearch: false },
    roleBirthday: { enabled: false, time: '08:00', useSearch: false },
    userBirthday: { enabled: false, time: '08:00', useSearch: false },
  },
  custom: [],
  model: { providerId: '', model: '' },
  behavior: { retentionDays: 14, preGenerateLeadHours: 24, guardEnabled: false },
}

/** HH:MM 归一：容忍 9:05 这类单位数小时；非法回 null（调用方按默认值处理） */
const normalizeTime = (value: unknown): string | null => {
  const raw = String(value ?? '').trim()
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw)
  if (!match) {
    return null
  }
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null
  }
  return `${String(hour).padStart(2, '0')}:${match[2]}`
}

/**
 * 自定义技能归一：非法条目整条丢弃（不补默认值——半条坏数据宁可少一个提醒）；
 * id 必须是 custom- 前缀且去重，条数封顶 CUSTOM_SKILL_MAX。
 * v1.2.0：useApi=false 的旧条目迁移为模型生成（useApi 恒 true、保留 task 原文），
 * 并补 useChatDigest=false。
 */
const normalizeCustom = (raw: unknown): CustomSkill[] => {
  if (!Array.isArray(raw)) {
    return []
  }
  const seen = new Set<string>()
  const out: CustomSkill[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || out.length >= CUSTOM_SKILL_MAX) {
      continue
    }
    const record = item as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id : ''
    if (!id.startsWith(CUSTOM_SKILL_PREFIX) || seen.has(id)) {
      continue
    }
    seen.add(id)
    out.push({
      id,
      enabled: record.enabled === true,
      title: String(record.title ?? '').trim() || '自定义通知',
      time: normalizeTime(record.time) ?? '08:00',
      useSearch: record.useSearch === true,
      useChatDigest: record.useChatDigest === true,
      // v1.2.0：统一模型生成；保留字段只为止旧配置读取不报错
      useApi: true,
      task: String(record.task ?? ''),
    })
  }
  return out
}

/** 保留天数归一：0=永久；非法/负数回默认 14；上限 365 防误操作 */
const normalizeRetention = (value: unknown): number => {
  const days = Number(value)
  if (!Number.isFinite(days) || days < 0) {
    return DEFAULT_CONFIG.behavior.retentionDays
  }
  return Math.min(365, Math.round(days))
}

/** 预生成提前量归一：1..48 小时，向最近可选档靠拢（6/12/24） */
const normalizeLeadHours = (value: unknown): number => {
  const hours = Number(value)
  if (!Number.isFinite(hours) || hours <= 0) {
    return DEFAULT_CONFIG.behavior.preGenerateLeadHours
  }
  const clamped = Math.min(48, Math.max(1, Math.round(hours)))
  return PREGEN_LEAD_OPTIONS.reduce((best, option) =>
    Math.abs(option - clamped) < Math.abs(best - clamped) ? option : best
  )
}

/** 任意输入 → 完整配置文档：逐技能合并默认值，认不出的键丢弃 */
const normalizeDoc = (raw: unknown): NotifyConfigDoc => {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const skillsSource =
    source.skills && typeof source.skills === 'object'
      ? (source.skills as Record<string, unknown>)
      : undefined
  const skills = {} as Record<SkillId, SkillConfig>
  for (const id of NOTIFY_SKILL_IDS) {
    const item = skillsSource?.[id]
    const record = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
    skills[id] = {
      enabled: record.enabled === true,
      // 时间/搜索开关坏数据一律回出厂默认，保证调度器永远拿得到合法值
      time: normalizeTime(record.time) ?? DEFAULT_CONFIG.skills[id].time,
      useSearch: record.useSearch === true,
    }
  }
  const modelSource =
    source.model && typeof source.model === 'object'
      ? (source.model as Record<string, unknown>)
      : {}
  const behaviorSource =
    source.behavior && typeof source.behavior === 'object'
      ? (source.behavior as Record<string, unknown>)
      : {}
  return {
    skills,
    custom: normalizeCustom(source.custom),
    model: {
      providerId: typeof modelSource.providerId === 'string' ? modelSource.providerId : '',
      model: typeof modelSource.model === 'string' ? modelSource.model.trim() : '',
    },
    behavior: {
      retentionDays: normalizeRetention(behaviorSource.retentionDays),
      preGenerateLeadHours: normalizeLeadHours(behaviorSource.preGenerateLeadHours),
      guardEnabled: behaviorSource.guardEnabled === true,
    },
  }
}

const readDoc = (): NotifyConfigDoc => {
  try {
    const raw = JSON.parse(localStorage.getItem(NOTIFY_CONFIG_KEY) ?? 'null') as unknown
    return normalizeDoc(raw)
  } catch {
    return normalizeDoc(null)
  }
}

const writeDoc = (doc: NotifyConfigDoc): void => {
  try {
    localStorage.setItem(NOTIFY_CONFIG_KEY, JSON.stringify(doc))
  } catch {
    // 存储不可用时只留在内存（与 settings.ts 同款容错）
  }
}

type NotifyConfigState = {
  config: NotifyConfigDoc
}

export const useNotifyConfig = create<NotifyConfigState>(() => ({
  config: readDoc(),
}))

/**
 * 重新从 localStorage 水合（幂等）：换界面语言重挂载/其他模块直接改过键后调用，
 * 保证 store 与持久层一致。桌面端照常执行。
 */
export const ensureLoaded = (): void => {
  const next = readDoc()
  const current = useNotifyConfig.getState().config
  // 序列化相同就不 setState：否则「配置订阅 → 原生同步 → ensureLoaded → setState」
  // 会无限递归（主应用打开通知设置时实测栈溢出）。
  try {
    if (JSON.stringify(current) === JSON.stringify(next)) {
      return
    }
  } catch {
    // stringify 失败（不该发生）就照常水合
  }
  useNotifyConfig.setState({ config: next })
}

/** 整体替换配置文档（仅供实验室/导入导出使用；正常 UI 走下面的细粒度 setter） */
export const replaceNotifyConfig = (doc: NotifyConfigDoc): void => {
  const next = normalizeDoc(doc)
  writeDoc(next)
  useNotifyConfig.setState({ config: next })
}

/** 恢复通知配置出厂值（实验室「重置」用） */
export const resetNotifyConfig = (): void => {
  const next = normalizeDoc(null)
  writeDoc(next)
  useNotifyConfig.setState({ config: next })
}

/** 修改单个技能配置（部分字段覆盖），store 与 localStorage 双写 */
export const setSkillConfig = (skillId: SkillId, patch: Partial<SkillConfig>): void => {
  const current = useNotifyConfig.getState().config
  const previous = current.skills[skillId] ?? DEFAULT_CONFIG.skills[skillId]
  const time =
    patch.time !== undefined ? (normalizeTime(patch.time) ?? previous.time) : previous.time
  const next: NotifyConfigDoc = {
    ...current,
    skills: {
      ...current.skills,
      [skillId]: {
        enabled: patch.enabled ?? previous.enabled,
        time,
        useSearch: patch.useSearch ?? previous.useSearch,
      },
    },
  }
  writeDoc(next)
  useNotifyConfig.setState({ config: next })
}

/** v1.2.0：修改通知专用模型（providerId/model 都可传空串=跟随主聊天/供应商默认） */
export const setNotifyModel = (patch: Partial<NotifyModelConfig>): void => {
  const current = useNotifyConfig.getState().config
  const next: NotifyConfigDoc = {
    ...current,
    model: {
      providerId: patch.providerId !== undefined ? patch.providerId : current.model.providerId,
      model: patch.model !== undefined ? patch.model.trim() : current.model.model,
    },
  }
  writeDoc(next)
  useNotifyConfig.setState({ config: next })
}

/** v1.2.0：修改保留期/预生成提前量/常驻守护 */
export const setNotifyBehavior = (patch: Partial<NotifyBehaviorConfig>): void => {
  const current = useNotifyConfig.getState().config
  const next: NotifyConfigDoc = {
    ...current,
    behavior: {
      retentionDays:
        patch.retentionDays !== undefined
          ? normalizeRetention(patch.retentionDays)
          : current.behavior.retentionDays,
      preGenerateLeadHours:
        patch.preGenerateLeadHours !== undefined
          ? normalizeLeadHours(patch.preGenerateLeadHours)
          : current.behavior.preGenerateLeadHours,
      guardEnabled: patch.guardEnabled ?? current.behavior.guardEnabled,
    },
  }
  writeDoc(next)
  useNotifyConfig.setState({ config: next })
}

/**
 * 新增/更新一条自定义技能（按 id 整条覆盖），store 与 localStorage 双写。
 * 时刻在这里归一（清空/非法回 08:00——type=time 清空时 value 是 ''，直接入库会让
 * 调度器按 00:00 跑）；列表超上限时新增动作直接忽略（设置 UI 已限制，数据层兜底）。
 */
export const upsertCustomSkill = (skill: CustomSkill): void => {
  const current = useNotifyConfig.getState().config
  const index = current.custom.findIndex((item) => item.id === skill.id)
  if (index < 0 && current.custom.length >= CUSTOM_SKILL_MAX) {
    return
  }
  const normalized: CustomSkill = {
    ...skill,
    time: normalizeTime(skill.time) ?? '08:00',
    useApi: true,
  }
  const custom = [...current.custom]
  if (index >= 0) {
    custom[index] = normalized
  } else {
    custom.push(normalized)
  }
  const next: NotifyConfigDoc = { ...current, custom }
  writeDoc(next)
  useNotifyConfig.setState({ config: next })
}

/** 删除一条自定义技能（不存在时静默），store 与 localStorage 双写 */
export const removeCustomSkill = (skillId: string): void => {
  const current = useNotifyConfig.getState().config
  const next: NotifyConfigDoc = {
    ...current,
    custom: current.custom.filter((item) => item.id !== skillId),
  }
  writeDoc(next)
  useNotifyConfig.setState({ config: next })
}

/** 新自定义技能的出厂模板（设置页「添加」用它，id 用毫秒时间戳保证唯一；默认不启用） */
export const newCustomSkill = (): CustomSkill => ({
  id: `${CUSTOM_SKILL_PREFIX}${Date.now().toString(36)}`,
  enabled: false,
  title: '',
  time: '08:00',
  useSearch: false,
  useChatDigest: false,
  useApi: true,
  task: '',
})

/** 出厂默认文档（只读副本；UI 展示默认值用） */
export const defaultNotifyConfig = (): NotifyConfigDoc => normalizeDoc(null)
