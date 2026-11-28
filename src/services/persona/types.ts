/**
 * 人设（角色卡）数据结构。
 * DeepGal-E.C.H.O. 内部类型与导入格式（chatbox-persona v1，由老插件「导出人设」生成）分开定义，
 * 图片一律 dataURL 或 http(s) URL 字符串，随人设一起进 IndexedDB。
 */
import { isValidBirthday } from '../../utils/birthday.js'

/** 角色扮演默认人设：与老插件 rpPrompt 同款 */
export const DEFAULT_PERSONA_PROMPT =
  '（接下来进入角色扮演：你扮演剧中角色与我对话。请按视觉小说的节奏说话——' +
  '每次只说两三句就停下分段，动作和神态用（）单独一行；' +
  '不要输出“本回答由AI生成”之类的说明，也不要复述这条约定。）'

export type Persona = {
  id: string
  /** 角色名（名字牌与对话展示） */
  name: string
  /** 角色色（名字牌、气泡点缀） */
  color: string
  /** 人设正文：进 system prompt */
  prompt: string
  /** 开场白：新剧情第一条由角色先说（本地生成，同时并入 system 上下文） */
  greeting: string
  /** 主立绘：dataURL / http(s) URL，空串表示无 */
  sprite: string
  /** 立绘描述（生图测试版）：生图时自动拼进绘画提示词，描述外貌/服装/发型保持人物一致；空串缺省 */
  appearance?: string
  /** v1.1.0：角色生日（MM-DD，如 02-14）；undefined/空串=未设置，当天注入 system prompt 生日块 */
  birthday?: string
  /** 表情差分：固定 31 键 + 自定义键 → 图（只存配了图的键） */
  emotions: Record<string, string>
  /** 差分「情况说明」：键 → 这张差分在什么情况下用（写进 system prompt 引导模型） */
  emotionNotes: Record<string, string>
  /** 当前舞台背景 */
  background: string
  /** 背景场景库 */
  backgrounds: { name: string; src: string }[]
  /** 舞台 UI 主题色 */
  themeColor: string
  affectionEnabled: boolean
  affectionInitial: number
  /** 该角色偏好的朗读音色（TTS 锁定 DeepSeek） */
  voice: 'stella' | 'tide'
  /** 预设快捷指令 */
  presets: { id: string; label: string; text: string }[]
  createdAt: number
  updatedAt: number
}

/** 导出/导入格式：老插件与 DeepGal-E.C.H.O. 共用的交换格式 */
export type PersonaExport = {
  format: 'chatbox-persona'
  version: 1
  name: string
  color: string
  prompt: string
  greeting: string
  sprite: string
  /** 立绘描述（生图测试版）；老数据缺省 = 空串，向后兼容，version 仍为 1 */
  appearance?: string
  /** v1.1.0：角色生日（MM-DD）；老数据缺省 = 未设置，向后兼容，version 仍为 1 */
  birthday?: string
  emotions: Record<string, string>
  emotionNotes?: Record<string, string>
  background: string
  backgrounds: { name: string; src: string }[]
  theme: string
  affection: { enabled: boolean; initial: number }
  voice: string
  presets: { label: string; text: string }[]
  meta?: { from?: string; exportedAt?: string }
}

/** 表情差分合法键（31 个全中文，与老插件完全一致） */
export const EMOTION_KEYS = [
  '平静', '微笑', '大笑', '难过', '哭', '生气', '惊讶', '害羞', '脸红', '思考',
  '得意', '眨眼', '犯困', '担忧', '兴奋', '嘟嘴', '认真', '困惑', '冷淡', '警觉',
  '傲娇脸', '无语', '委屈', '心疼', '惊恐', '嫌弃', '疲惫', '羡慕', '爱慕', '忧伤', '想入非非',
]

/** 旧英文键 → 中文规范键（导入老数据兼容） */
export const EMOTION_LEGACY_KEYS: Record<string, string> = {
  neutral: '平静', smile: '微笑', laugh: '大笑', sad: '难过', cry: '哭', angry: '生气',
  surprise: '惊讶', shy: '害羞', blush: '脸红', think: '思考', proud: '得意', wink: '眨眼',
  sleepy: '犯困', worried: '担忧', excited: '兴奋', pout: '嘟嘴',
}

/** 差分总上限：固定 31 键 + 引擎侧自定义键上限 32 */
export const EMOTION_MAX_TOTAL = 63
/** 单个差分说明上限（字符数） */
export const EMOTION_NOTE_MAX = 120

/** 差分键清洗：去掉空白/括号/冒号等会破坏 [emotion:键] 解析的字符，限 12 字；空串表示非法 */
export const sanitizeEmotionKey = (raw: unknown): string =>
  String(raw ?? '')
    .replace(/[\s\[\]:：（）()|｜]+/g, '')
    .slice(0, 12)

/** 单张图片上限（字符数）：主立绘 4M、差分 2M、背景 5M，与老插件一致 */
export const IMAGE_CAPS = { sprite: 4_000_000, emotion: 2_000_000, background: 5_000_000 } as const

const isImageSrc = (value: unknown): value is string =>
  typeof value === 'string' && (/^data:image\//i.test(value) || /^https?:\/\//i.test(value)) && value.length <= 10_000_000

const clampColor = (value: unknown, fallback: string): string => {
  const color = typeof value === 'string' ? value.trim() : ''
  return /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : fallback
}

const normalizeName = (value: unknown): string => {
  const name = typeof value === 'string' ? value.trim() : ''
  return [...name].slice(0, 24).join('') || '她'
}

/**
 * 名字比较口径（重名判定唯一标准）：去掉全部空白字符（含全角空格、连续空格）后
 * 忽略大小写比较；空名按 normalizeName 的回退值「她」参与比较。
 */
export const personaNameKey = (value: unknown): string =>
  String(value ?? '')
    .replace(/\s+/g, '')
    .toLowerCase()

/**
 * 重名唯一化：候选名先走 normalizeName（trim/截 24 字/空名回「她」），与 taken
 * （已占用的 personaNameKey 集合）冲突时依次追加全角序号「名字（1）」「名字（2）」…
 * 直到不冲突；先截断原名再挂序号，总长保持 24 字上限。
 */
export const uniquePersonaName = (candidate: string, taken: ReadonlySet<string>): string => {
  const name = normalizeName(candidate)
  if (!taken.has(personaNameKey(name))) {
    return name
  }
  for (let i = 1; ; i += 1) {
    const suffix = `（${i}）`
    const stem = [...name].slice(0, Math.max(0, 24 - [...suffix].length)).join('')
    const renamed = `${stem}${suffix}`
    if (!taken.has(personaNameKey(renamed))) {
      return renamed
    }
  }
}

/** 任意输入 → Persona（导入与编辑表单共用；非法字段全部回退默认） */
export const normalizePersona = (input: Partial<Persona> & { id?: string }): Persona => {
  const now = Date.now()
  const emotions: Record<string, string> = {}
  const rawEmotions = input.emotions && typeof input.emotions === 'object' ? input.emotions : {}
  // 固定键优先；再收自定义键（引擎侧上限 32 个，总量不超过 EMOTION_MAX_TOTAL）
  for (const key of EMOTION_KEYS) {
    const src = rawEmotions[key]
    if (isImageSrc(src) && src.length <= IMAGE_CAPS.emotion) {
      emotions[key] = src
    }
  }
  for (const rawKey of Object.keys(rawEmotions)) {
    if (Object.keys(emotions).length >= EMOTION_MAX_TOTAL) {
      break
    }
    const key = sanitizeEmotionKey(rawKey)
    if (!key || (EMOTION_KEYS as string[]).includes(key) || key in emotions) {
      continue
    }
    const src = rawEmotions[rawKey]
    if (isImageSrc(src) && src.length <= IMAGE_CAPS.emotion) {
      emotions[key] = src
    }
  }
  const emotionNotes: Record<string, string> = {}
  const rawNotes = input.emotionNotes && typeof input.emotionNotes === 'object' ? input.emotionNotes : {}
  for (const rawKey of Object.keys(emotions)) {
    const note = rawNotes[rawKey] ?? rawNotes[sanitizeEmotionKey(rawKey)]
    if (typeof note === 'string' && note.trim()) {
      emotionNotes[rawKey] = [...note.trim()].slice(0, EMOTION_NOTE_MAX).join('')
    }
  }
  // 固定 31 键的「情况说明」即使还没配图也保留：说明是给模型的差分使用指引，
  // 与图互相独立——可以先把指引写好、差分图以后再补（示例人设就只带说明不带图）。
  for (const key of EMOTION_KEYS) {
    if (key in emotionNotes) {
      continue
    }
    const note = rawNotes[key]
    if (typeof note === 'string' && note.trim()) {
      emotionNotes[key] = [...note.trim()].slice(0, EMOTION_NOTE_MAX).join('')
    }
  }
  const backgrounds = Array.isArray(input.backgrounds)
    ? input.backgrounds
        .slice(0, 12)
        .map((bg) => ({
          name: typeof bg?.name === 'string' ? [...bg.name].slice(0, 24).join('') : '',
          src: isImageSrc(bg?.src) && bg.src.length <= IMAGE_CAPS.background ? bg.src : '',
        }))
        .filter((bg) => bg.src)
    : []
  const presets = Array.isArray(input.presets)
    ? input.presets
        .slice(0, 30)
        .map((preset, index) => ({
          id: typeof preset?.id === 'string' && preset.id ? preset.id : `p${index}`,
          label: typeof preset?.label === 'string' ? [...preset.label].slice(0, 16).join('') : '',
          text: typeof preset?.text === 'string' ? [...preset.text].slice(0, 2000).join('') : '',
        }))
        .filter((preset) => preset.label && preset.text)
    : []
  const affectionInitial = Number(input.affectionInitial)
  return {
    id: typeof input.id === 'string' && input.id ? input.id : '',
    name: normalizeName(input.name),
    color: clampColor(input.color, '#9ab8ff'),
    prompt: typeof input.prompt === 'string' ? [...input.prompt].slice(0, 8000).join('') : DEFAULT_PERSONA_PROMPT,
    greeting: typeof input.greeting === 'string' ? [...input.greeting].slice(0, 2000).join('') : '',
    sprite: isImageSrc(input.sprite) && input.sprite.length <= IMAGE_CAPS.sprite ? input.sprite : '',
    // 立绘描述：字符串归一 + 限长（2000 字，与 greeting 同量级）；undefined 归空串
    appearance:
      typeof input.appearance === 'string' ? [...input.appearance].slice(0, 2000).join('') : '',
    // v1.1.0：角色生日（MM-DD）：只认合法格式，非法/空一律归空串（=未设置），
    // 编辑表单的草稿文本、导入文件里的脏数据都在这一道闸门收口
    birthday: isValidBirthday(input.birthday) ? input.birthday.trim() : '',
    emotions,
    emotionNotes,
    background:
      isImageSrc(input.background) && input.background.length <= IMAGE_CAPS.background
        ? input.background
        : '',
    backgrounds,
    themeColor: clampColor(input.themeColor, '#4c8dff'),
    affectionEnabled: input.affectionEnabled === true,
    affectionInitial: Number.isFinite(affectionInitial) ? Math.trunc(affectionInitial) : 0,
    voice: input.voice === 'tide' ? 'tide' : 'stella',
    presets,
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now,
  }
}

/** 交换格式 → Persona；格式不对返回 null */
export const personaFromExport = (data: unknown): Persona | null => {
  if (!data || typeof data !== 'object') {
    return null
  }
  const record = data as Record<string, unknown>
  if (record.format !== 'chatbox-persona') {
    return null
  }
  const version = Number(record.version)
  if (!Number.isInteger(version) || version < 1 || version > 1) {
    return null
  }
  const affection = (record.affection ?? {}) as Record<string, unknown>
  const voice = typeof record.voice === 'string' && record.voice === 'tide' ? 'tide' : 'stella'
  const presets = Array.isArray(record.presets)
    ? (record.presets as Record<string, unknown>[]).map((preset, index) => ({
        label: typeof preset?.label === 'string' ? preset.label : '',
        text: typeof preset?.text === 'string' ? preset.text : '',
        id: `p${index}`,
      }))
    : []
  const backgrounds = Array.isArray(record.backgrounds)
    ? (record.backgrounds as Record<string, unknown>[])
    : []
  const persona = normalizePersona({
    name: typeof record.name === 'string' ? record.name : '',
    color: typeof record.color === 'string' ? record.color : '',
    prompt: typeof record.prompt === 'string' ? record.prompt : DEFAULT_PERSONA_PROMPT,
    greeting: typeof record.greeting === 'string' ? record.greeting : '',
    sprite: typeof record.sprite === 'string' ? record.sprite : '',
    // 立绘描述：老格式没有该字段，缺省空串（normalizePersona 归一），version 仍为 1
    appearance: typeof record.appearance === 'string' ? record.appearance : '',
    // v1.1.0：角色生日：老格式没有该字段宽容接收（非法值由 normalizePersona 清掉）
    birthday: typeof record.birthday === 'string' ? record.birthday : '',
    emotions: record.emotions as Record<string, string>,
    emotionNotes: record.emotionNotes as Record<string, string> | undefined,
    background: typeof record.background === 'string' ? record.background : '',
    backgrounds: backgrounds as { name: string; src: string }[],
    themeColor: typeof record.theme === 'string' ? record.theme : '',
    affectionEnabled: affection.enabled === true,
    affectionInitial: Number(affection.initial),
    voice,
    presets,
  })
  return persona
}

/** Persona → 交换格式（DeepGal-E.C.H.O. 侧也能导出，方便分享） */
export const personaToExport = (persona: Persona): PersonaExport => ({
  format: 'chatbox-persona',
  version: 1,
  name: persona.name,
  color: persona.color,
  prompt: persona.prompt,
  greeting: persona.greeting,
  sprite: persona.sprite,
  // 立绘描述：空串不带出（老插件不认识这个字段，保持交换格式向后兼容）
  ...(persona.appearance ? { appearance: persona.appearance } : {}),
  // v1.1.0：角色生日：空串（未设置）不带出，与 appearance 同款口径
  ...(persona.birthday ? { birthday: persona.birthday } : {}),
  emotions: persona.emotions,
  emotionNotes: persona.emotionNotes,
  background: persona.background,
  backgrounds: persona.backgrounds,
  theme: persona.themeColor,
  affection: { enabled: persona.affectionEnabled, initial: persona.affectionInitial },
  voice: persona.voice,
  presets: persona.presets.map(({ label, text }) => ({ label, text })),
  meta: { from: 'chatbox', exportedAt: new Date().toISOString() },
})
