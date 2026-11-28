import { create } from 'zustand'
import * as db from './db.js'
import {
  normalizePersona,
  personaFromExport,
  personaToExport,
  personaNameKey,
  uniquePersonaName,
  type Persona,
  type PersonaExport,
} from './types.js'
import { EXAMPLE_PERSONA, EXAMPLE_PERSONA_NAME } from './examples.js'

const ACTIVE_KEY = 'chatbox:active-persona'

const readActive = (): string => {
  try {
    return localStorage.getItem(ACTIVE_KEY) ?? ''
  } catch {
    return ''
  }
}

const writeActive = (id: string) => {
  try {
    if (id) {
      localStorage.setItem(ACTIVE_KEY, id)
    } else {
      localStorage.removeItem(ACTIVE_KEY)
    }
  } catch {
    // 存储不可用时只在内存生效
  }
}

const createId = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `p${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

type PersonaState = {
  ready: boolean
  personas: Persona[]
  /** 当前启用人设；空串 = 不启用（走 DeepSeek 默认身份） */
  activeId: string
}

export const usePersonaStore = create<PersonaState>(() => ({
  ready: false,
  personas: [],
  activeId: readActive(),
}))

const { getState: get, setState: set } = usePersonaStore

/** 启用人设；找不到的 id 视为停用 */
export const setActivePersona = (id: string) => {
  writeActive(id)
  set({ activeId: id })
}

/**
 * 名字唯一化闸门的比较集合：除自己之外的全部人设占用名（personaNameKey 口径，
 * 忽略空白与大小写）。「名字唯一」是本服务对调用方的契约，personas 数组里
 * 绝不允许出现两个同键名字。
 */
const takenNameKeys = (selfId?: string): Set<string> =>
  new Set(
    get()
      .personas.filter((p) => p.id !== selfId)
      .map((p) => personaNameKey(p.name))
  )

export const initPersonas = async (): Promise<void> => {
  try {
    const personas = (await db.loadPersonas()).sort((a, b) => b.updatedAt - a.updatedAt)
    // 存量重名迁移（v0.2.6）：人设名唯一化上线前的库可能有重名。按 createdAt
    // 升序保序检测（同 personaNameKey 口径），后来者依次改名（1）（2）…并落盘。
    // 注意：人设名是记忆域键，改名不迁移已有记忆（条目留在原键下）。
    const renamed: Persona[] = []
    const taken = new Set<string>()
    for (const persona of [...personas].sort((a, b) => a.createdAt - b.createdAt)) {
      const key = personaNameKey(persona.name)
      if (!taken.has(key)) {
        taken.add(key)
        continue
      }
      const name = uniquePersonaName(persona.name, taken)
      taken.add(personaNameKey(name))
      renamed.push({ ...persona, name, updatedAt: Date.now() })
    }
    let merged = personas
    if (renamed.length) {
      await Promise.all(renamed.map((persona) => db.savePersona(persona)))
      const fixedById = new Map(renamed.map((p) => [p.id, p]))
      merged = personas.map((p) => fixedById.get(p.id) ?? p)
    }
    const state = get()
    const activeId = state.personas.some((p) => p.id === state.activeId)
      ? state.activeId
      : merged.some((p) => p.id === state.activeId)
        ? state.activeId
        : ''
    set({ ready: true, personas: merged, activeId })
  } catch {
    set({ ready: true })
  }
}

export const currentPersona = (): Persona | undefined => {
  const { personas, activeId } = get()
  return activeId ? personas.find((p) => p.id === activeId) : undefined
}

/**
 * 新建/编辑/导入统一写入闸门。重名（忽略空白与大小写）自动改名
 * 「名字（1）」「名字（2）」…：新建=无 id 全量参与比较，编辑=带 id 排除自己，
 * importPersonaFile 也走这里。调用方以返回的 Persona.name 为准。
 */
export const upsertPersona = async (input: Partial<Persona> & { id?: string }): Promise<Persona> => {
  const existing = input.id ? get().personas.find((p) => p.id === input.id) : undefined
  const persona = normalizePersona({
    ...input,
    id: input.id || existing?.id || createId(),
    createdAt: input.createdAt ?? existing?.createdAt,
    updatedAt: Date.now(),
    name: uniquePersonaName(input.name ?? '', takenNameKeys(input.id || existing?.id)),
  })
  await db.savePersona(persona)
  set((state) => ({
    personas: [persona, ...state.personas.filter((p) => p.id !== persona.id)].sort(
      (a, b) => b.updatedAt - a.updatedAt
    ),
  }))
  return persona
}

/**
 * 一键加载示例人设（v0.2.6）：幂等——库中已有同名示例时直接启用并返回它，
 * 不重复创建；否则创建、启用。返回最终 Persona（名字可能被唯一化闸门改过）。
 * v1.1.2：示例差分图（主立绘+31 张 WebP dataURL，约 4MB）走动态 import——
 * rspack 拆独立 chunk，点「加载示例人设」才拉取，主包零增量。
 */
export const loadExamplePersona = async (): Promise<Persona> => {
  const existing = get().personas.find((p) => p.name === EXAMPLE_PERSONA_NAME)
  if (existing) {
    setActivePersona(existing.id)
    return existing
  }
  const { EXAMPLE_SPRITE_IMAGE, EXAMPLE_EMOTION_IMAGES } = await import('./examplesImages.js')
  const persona = await upsertPersona({
    ...EXAMPLE_PERSONA,
    sprite: EXAMPLE_SPRITE_IMAGE,
    emotions: EXAMPLE_EMOTION_IMAGES,
  })
  setActivePersona(persona.id)
  return persona
}

export const removePersona = async (id: string): Promise<void> => {
  await db.deletePersona(id)
  // set 之前先记录是否为启用人设：set 后 activeId 已被清空，之后判断恒为真/假都会失真
  const wasActive = get().activeId === id
  set((state) => ({
    personas: state.personas.filter((p) => p.id !== id),
    activeId: state.activeId === id ? '' : state.activeId,
  }))
  if (wasActive) {
    writeActive('')
  }
}

/**
 * 导入人设 JSON（老插件导出的 chatbox-persona v1）；成功返回导入的人设。
 * - 文件带 id 且库里有这个 id → 按 id 更新（名字排除自己后唯一化）；
 * - 其余一律按新副本导入，撞名时自动改名「名字（1）」，不再按名字覆盖。
 */
export const importPersonaFile = async (data: unknown): Promise<Persona> => {
  const persona = personaFromExport(data)
  if (!persona) {
    throw new Error('invalid-persona')
  }
  const sameId = persona.id && get().personas.some((p) => p.id === persona.id)
  // 过一遍 personaFromExport(personaToExport(...)) 归一交换格式来源的字段，
  // 再交给 upsertPersona 的唯一化闸门定名
  const exported = personaFromExport(personaToExport(persona))
  if (!exported) {
    throw new Error('invalid-persona')
  }
  return upsertPersona({ ...exported, id: sameId ? persona.id : undefined })
}

export const exportPersonaFile = (persona: Persona): PersonaExport => personaToExport(persona)
