/**
 * 提示词覆盖层（v0.1.13 引入；v0.2.x 落盘加固）。
 *
 * 用户诉求：「提示词改完必须真正落盘」——既刷新/重开不丢，也要能核对每轮实际发出去的内容
 * （每轮实际发送记录见 services/promptAudit.ts）。
 *
 * 设计约束：
 * - 本模块**不 import 协议层/检索层**（protocol.ts、websearch.ts、memory.ts 反过来
 *   import 它），避免循环依赖；内置默认文本由调用点作为 fallback 传入。
 * - 覆盖为空/纯空白时一律回落到内置默认，所以「恢复默认」只需删键。
 * - 模板占位符统一写 {{name}}；i18n 的 {name} 模板先用 toPromptTemplate 归一化。
 * - 落盘（v2）：localStorage（主通道、同步） + IndexedDB（db.ts 的 promptOverrides 表，
 *   双写备份）。启动时两边都读、按 updatedAt 取较新的一份；IndexedDB 不可用或读取失败
 *   一律静默降级回 localStorage，行为与旧版一致。
 * - v1→v2 幂等迁移：旧版面板把「原样保存的旧默认文本」也存成了覆盖，新默认因此永远不
 *   生效。迁移只删与 LEGACY_DEFAULT_PROMPTS **完全相等**的覆盖键，真改过的（哪怕只改
 *   一个标点）一律保留。
 */
import { create } from 'zustand'
import { loadPromptOverridesDoc, savePromptOverridesDoc } from './chat/db.js'

/** 所有可覆盖的提示词键；PromptKey 由它推导，新增键只改这一处（导入校验也用它做白名单） */
export const PROMPT_KEYS = [
  'defaultIdentity',
  'personaFallback',
  'greetingBlock',
  'userNameBlock',
  /** v1.1.0：角色生日块（默认文本在 protocol.ts 的 BIRTHDAY_ROLE_TEMPLATE） */
  'birthdayRole',
  /** v1.1.2：「你的形象」块（默认文本在 protocol.ts 的 SPRITE_SELF_NOTE_TEMPLATE） */
  'spriteNote',
  'emotionRules',
  'emotionTail',
  'affection',
  'compliance',
  'formatReminder',
  'formatReminderNoAffection',
  'memoryProtocol',
  'memoryReminder',
  'galImageProtocol',
  /** v1.2.3：工具方言的系统提示（工具调用的时机/prompt 由模型自己写） */
  'galImageToolPrompt',
  'currentTime',
  'search',
  'searchNoDate',
  'searchProxy',
  'searchProxyNoDate',
] as const

export type PromptKey = (typeof PROMPT_KEYS)[number]

export type PromptOverrides = Partial<Record<PromptKey, string>>

/**
 * 落盘文档（localStorage 与 IndexedDB 存同一形状）：
 * - version：覆盖层结构版本，迁移依据（v2 = 双写 + 旧默认清理）；
 * - updatedAt：写入时间，启动水合时两边取较新的那份；
 * - overrides：键值表本身。
 */
export type PromptOverridesDoc = {
  version: number
  updatedAt: number
  overrides: PromptOverrides
}

/**
 * 当前覆盖层结构版本：2 = localStorage + IndexedDB 双写 + 旧默认清理迁移；
 * 3 = v0.2.3 记忆协议正文改写（新增 v3 旧默认迁移表，让原样保存过 v2 默认的用户吃上新文本）
 */
const OVERRIDES_VERSION = 3

/** 旧版 localStorage 键名（v1 时直接存裸覆盖表；v2 起存 PromptOverridesDoc） */
const STORAGE_KEY = 'chatbox:prompt-overrides'

/**
 * 旧版内置默认文本（迁移对照表）：与这些**完全相等**的覆盖 = 用户没真改过、只是存过旧默认。
 * 文本从 git HEAD 的 protocol.ts / memory.ts 原样抄来，别「顺手优化」——多一个空格就匹配不上。
 */
const LEGACY_DEFAULT_PROMPTS: Readonly<Partial<Record<PromptKey, string>>> = {
  emotionRules: "每次回复都必须输出表情标签 [emotion:键]，这是硬性格式要求：至少一个，放在第一句台词之前，表示说这句话时的表情；心情中途变化就再切一次。标签必须独占一行、一行最多一个，同一条回复可出现多次；即使情绪整段没变，开头的那个也不能省略。",
  emotionTail: "只用上面列出的键（含本角色自定义差分）；不解释、不复述，不写进引号内的对白里。",
  affection: "【好感度协议】当前好感度：{{current}}（下限 {{floor}}，本对话初始值 {{initial}}）。\n硬性输出：回复最后一行必须且只能有一个好感度标签 [affection+X]（如 [affection+2]），中文写法 [好感度+X] 也认；无论回复多短、有没有情绪变化都不能省略，漏写判格式失败。\nX 为 {{deltaMin}}~{{deltaMax}} 的整数（可正可负，没变化写 0）；只报增量，不写当前值、竖线或冒号，当前值由系统自己累计。\n打分要有分寸：普通互动 ±1~4，关系明显推进或受挫才 ±5~10；只有触碰底线或重大伤害可用 -10 以下，只有足以改变关系的时刻才用 +10 以上。\n|X|≥5 时，在好感度标签前用 [memory:save|名字|内容] 记下这个时刻。\n标签不要解释、不要复述。\n当前好感度区间为「{{band}}」：{{tone}}。\n安全边界：低好感只表现为疏离冷淡，绝不辱骂伤害对方；高好感只是更亲近，不改变角色设定与安全规则。",
  compliance: "【输出格式硬性约定】每一条都是演出渲染的硬性要求，违反即破坏演出：\n1. 每条回复至少一个 [emotion:键]，放在第一句台词之前；情绪中途变化可再切一次。标签必须独占一行、一行最多一个。\n2. 最后一行必须且只能是一个好感度标签 [affection+X]：加号不能少、只写数字；漏写或写了两个都算格式失败。\n3. 标签不是台词：不解释、不复述，绝不写进引号内的对白。记忆暗号（见长期记忆协议）也独占一行，放在好感度标签之前——最后一行永远是好感度标签。\n4. 动作和神态用（）写在独立的一行；对白不加引号、不加说话人前缀。每次回复只推进两三句就停下，剩下的留给下一段。\n5. 除标签与（）动作行外，不输出任何旁白说明、表情名解释、OOC 备注、「本回答由AI生成」类声明。\n6. 发送前自检：有表情标签吗？最后一行是好感度标签吗？缺任何一项都要补上再发送。",
  formatReminder: "【演出格式自检】提交前确认：本条回复至少包含一个表情标签，且最后一行必须是一个好感度标签；漏写任何一个都会被系统判为格式失败。本提醒只供你自检，不要在回复里复述。",
  formatReminderNoAffection: "【演出格式自检】提交前确认：本条回复至少包含一个表情标签；漏写会被系统判为格式失败。本提醒只供你自检，不要在回复里复述。",
  memoryProtocol: "【长期记忆协议】发生值得跨对话记住的事时，在回复末尾输出一条记忆暗号：必须独占一行、一行写完，不混进台词或（）动作里。\n新增/更新：[memory:save|名字|内容]，例如 [memory:save|不吃香菜|你说过不吃香菜]；删除：[memory:del|名字]。\n强制记录：用户消息里有 [memo]（全角 ［memo］ 也算）时，本条回复必须在末尾输出一条 memory:save，把用户想留下的东西记下来，不用再判断值不值得记。\n涉及具体人物在内容末尾 @人物名（可多个），如 [memory:save|约定|约好周末去看海@林夕]；属于用户本人、换故事也成立的（忌讳、称呼偏好）加 @通用 跨故事跟随。\n值得记的时机：关系里程碑（告白、决裂、重大转折）、用户补充的设定、用户明确说出的偏好、用户直接说「记住」的时候。一次性的台词、临时心情、当前场景细节不存。\n不要重复保存：同名再存=更新内容，不再成立的用删除暗号清掉。名字和内容写实际的话，不写「名字」「内容」占位词；暗号不解释、不复述。",
}

/**
 * v3 旧默认迁移表（v0.2.3）：v0.2.x 压缩版「长期记忆协议」默认文本。
 * 这一版改了协议正文（控制指令定性、每轮自检句），原样保存过上一版默认文本的
 * 用户同样要吃到新文本——与 LEGACY_DEFAULT_PROMPTS 一样只删「完全相等」的项，
 * 真正编辑过的一个字都不动。新增默认文本（如 memoryReminder）没有旧版，不用登记。
 */
const LEGACY_DEFAULT_PROMPTS_V3: Readonly<Partial<Record<PromptKey, string>>> = {
  memoryProtocol:
    '【长期记忆协议】遇到值得跨对话记住的事，在回复末尾独占一行输出记忆暗号（不混进台词/动作）。\n' +
    '新增/更新：[memory:save|名字|内容]，如 [memory:save|不吃香菜|你说过不吃香菜]；' +
    '删除：[memory:del|名字]。\n' +
    '强制：用户消息含 [memo]（全角也算）时，本条回复必须输出一条 memory:save，' +
    '不用判断值不值得记。\n' +
    '值得记：关系里程碑、用户补充的设定与偏好、用户说「记住」时；' +
    '一次性台词、临时心情、场景细节不存。\n' +
    '涉及具体人物在内容末尾 @人物名（可多个）；用户本人、换故事仍成立的加 @通用。\n' +
    '同名再存=更新，不再成立用删除；名字和内容写实际内容，不写「名字」「内容」占位词；' +
    '暗号不解释、不复述。',
}

const isPromptKey = (key: string): key is PromptKey =>
  (PROMPT_KEYS as readonly string[]).includes(key)

/** 校验任意值 → 只保留合法键 + 非空字符串（旧数据、导入文件都先过这里） */
const sanitizeOverrides = (value: unknown): PromptOverrides => {
  const out: PromptOverrides = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return out
  }
  for (const [key, text] of Object.entries(value as Record<string, unknown>)) {
    if (isPromptKey(key) && typeof text === 'string' && text.trim()) {
      out[key] = text
    }
  }
  return out
}

/** 解析 JSON 文本 → 文档；兼容 v1 裸覆盖表（没有 version/updatedAt） */
const parseDoc = (raw: string | null): PromptOverridesDoc | null => {
  if (!raw) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const record = parsed as { version?: unknown; updatedAt?: unknown; overrides?: unknown }
    if (record.overrides && typeof record.overrides === 'object') {
      return {
        version: Number.isFinite(Number(record.version)) ? Number(record.version) : 1,
        updatedAt: Number.isFinite(Number(record.updatedAt)) ? Number(record.updatedAt) : 0,
        overrides: sanitizeOverrides(record.overrides),
      }
    }
    // v1：localStorage 里直接就是覆盖键值表
    return { version: 1, updatedAt: 0, overrides: sanitizeOverrides(parsed) }
  } catch {
    return null
  }
}

/** 读 localStorage 文档；不可用/损坏返回 null（调用方按「没有本地覆盖」处理） */
const readLocalDoc = (): PromptOverridesDoc | null => {
  try {
    if (typeof localStorage === 'undefined') {
      return null
    }
    return parseDoc(localStorage.getItem(STORAGE_KEY))
  } catch {
    return null
  }
}

/** 写 localStorage 文档：同步生效通道，失败（隐私模式/配额）静默 */
const writeLocalDoc = (doc: PromptOverridesDoc): void => {
  try {
    if (typeof localStorage === 'undefined') {
      return
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(doc))
  } catch {
    // 写不进去时内存与 IndexedDB 仍是生效的
  }
}

/**
 * v1 → v2 幂等迁移：删掉「与旧版默认文本完全相等」的覆盖键。
 * updatedAt 不动（迁移不是用户行为，不该让这份文档在水合时盖掉另一份更新的真改动）。
 */
const migrateDoc = (doc: PromptOverridesDoc): { doc: PromptOverridesDoc; migrated: boolean } => {
  if (doc.version >= OVERRIDES_VERSION) {
    return { doc, migrated: false }
  }
  const overrides: PromptOverrides = { ...doc.overrides }
  // 逐版迁移表都跑一遍：v1 时代与 v0.2.x 时代「原样保存过的旧默认」都要清掉
  for (const table of [LEGACY_DEFAULT_PROMPTS, LEGACY_DEFAULT_PROMPTS_V3]) {
    for (const [key, legacyText] of Object.entries(table)) {
      if (overrides[key as PromptKey] === legacyText) {
        delete overrides[key as PromptKey]
      }
    }
  }
  return { doc: { version: OVERRIDES_VERSION, updatedAt: doc.updatedAt, overrides }, migrated: true }
}

/** 模块加载时同步取初始覆盖（localStorage 先迁移；IndexedDB 的较新副本随后异步补上来） */
const readInitialDoc = (): PromptOverridesDoc | null => {
  const local = readLocalDoc()
  return local ? migrateDoc(local).doc : null
}

const initialDoc = readInitialDoc()

/** 当前是否有「水合完成前用户已改过」的写入：避免异步读到的旧副本把新编辑冲掉 */
let localDirty = false

/**
 * 双写：localStorage 同步写、IndexedDB 异步写（失败静默）。
 * updatedAt 只在这里推进——两份文档的时间线可比，水合才能判断谁新。
 */
const persistDoc = (overrides: PromptOverrides): void => {
  const doc: PromptOverridesDoc = { version: OVERRIDES_VERSION, updatedAt: Date.now(), overrides }
  writeLocalDoc(doc)
  void savePromptOverridesDoc(doc)
  localDirty = true
}

/** 去掉一个键（不用 delete，避免 V8 字典模式退化；覆盖表很小，重建开销可忽略） */
const withoutKey = (overrides: PromptOverrides, key: PromptKey): PromptOverrides =>
  Object.fromEntries(Object.entries(overrides).filter(([name]) => name !== key)) as PromptOverrides

type PromptOverrideState = {
  overrides: PromptOverrides
  /** 传空串等同恢复默认（删掉该键） */
  setOverride: (key: PromptKey, text: string) => void
  resetOverride: (key: PromptKey) => void
  resetAll: () => void
}

export const usePromptOverrides = create<PromptOverrideState>((set) => ({
  overrides: initialDoc?.overrides ?? {},
  setOverride: (key, text) =>
    set((state) => {
      const next = text.trim()
        ? { ...state.overrides, [key]: text }
        : withoutKey(state.overrides, key)
      persistDoc(next)
      return { overrides: next }
    }),
  resetOverride: (key) =>
    set((state) => {
      const next = withoutKey(state.overrides, key)
      persistDoc(next)
      return { overrides: next }
    }),
  resetAll: () => {
    persistDoc({})
    return { overrides: {} }
  },
}))

/**
 * 启动水合：localStorage 与 IndexedDB 都读，取 updatedAt 较新的一份。
 * - IndexedDB 可用且严格更新 → 用 IndexedDB 的，并回写 localStorage（下次冷启动同步即最新）；
 * - 否则保持 localStorage 原有行为（包括两边都没有的情况）；
 * - 迁移过的文档回写两边，保证迁移只生效一次。
 * 幂等：随时可再调（失败静默，绝不抛给启动链路）。
 */
const hydrateOverrides = async (): Promise<void> => {
  try {
    const remoteRaw = await loadPromptOverridesDoc()
    if (localDirty) {
      return // 异步读取期间用户已经改过：内存态优先，下次写会同时覆盖两边
    }
    const localNow = readLocalDoc()
    const local = localNow ? migrateDoc(localNow) : null
    const remote = remoteRaw ? migrateDoc(remoteRaw) : null
    if (remote && (!local || remote.doc.updatedAt > local.doc.updatedAt)) {
      writeLocalDoc(remote.doc)
      usePromptOverrides.setState({ overrides: remote.doc.overrides })
      return
    }
    if (local) {
      if (local.migrated) {
        writeLocalDoc(local.doc)
      }
      if (local.migrated || !remote || remote.migrated) {
        void savePromptOverridesDoc(local.doc)
      }
    }
  } catch {
    // IndexedDB 失败：localStorage 那份已在内存生效，保持旧行为
  }
}

// 模块加载即水合：面板与协议层都订阅同一个 zustand store，读到较新副本会自动重渲染
void hydrateOverrides()

/** 读生效文本：覆盖为空/纯空白时回落到内置默认 */
export const resolvePrompt = (key: PromptKey, fallback: string): string => {
  const value = usePromptOverrides.getState().overrides[key]
  return value && value.trim() ? value : fallback
}

/** 模板填值：{{name}} → vars.name；缺失的占位符留空串，避免把 {{…}} 发给模型 */
export const fillPrompt = (
  template: string,
  vars: Record<string, string | number | null | undefined>
): string =>
  template.replace(/\{\{\s*([\w-]+)\s*\}\}/g, (_match, key: string) => {
    const value = vars[key]
    return value === undefined || value === null ? '' : String(value)
  })

/**
 * 把 i18n 的 {name} 模板统一成 {{name}}：监控台里所有提示词的占位符语法
 * 保持一致，用户自定义文本也只需记一种写法。
 */
export const toPromptTemplate = (text: string): string =>
  // 前后环视而不是消费前一个字符：否则 {timeZone}{place} 这种相邻占位符
  // 只有第一个被替换，第二个会以字面 {place} 发给模型（实测踩到）
  text.replace(/(?<!\{)\{(\w+)\}(?!\})/g, '{{$1}}')

/** 导出当前生效覆盖为 JSON 文本（面板「导出提示词」按钮用；含版本与时间便于留档） */
export const exportPromptOverridesJson = (): string => {
  const doc: PromptOverridesDoc = {
    version: OVERRIDES_VERSION,
    updatedAt: Date.now(),
    overrides: usePromptOverrides.getState().overrides,
  }
  return JSON.stringify(
    { app: 'E.C.H.O.', kind: 'prompt-overrides', exportedAt: new Date().toISOString(), ...doc },
    null,
    2
  )
}

/**
 * 导入覆盖并整体替换（面板「导入提示词」按钮用）。
 * 接受三种输入：本应用导出的文档 / { overrides: {...} } / 裸键值表；
 * 只保留合法键与非空字符串。解析失败或一个合法键都没有 → 返回 false 且**不改动**现有覆盖
 * （避免把坏文件当「清空」用）。
 */
export const importPromptOverridesJson = (text: string): boolean => {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return false
    }
    const record = parsed as Record<string, unknown>
    const candidate =
      record.overrides && typeof record.overrides === 'object' ? record.overrides : record
    const overrides = sanitizeOverrides(candidate)
    if (Object.keys(overrides).length === 0) {
      return false
    }
    persistDoc(overrides)
    usePromptOverrides.setState({ overrides })
    return true
  } catch {
    return false
  }
}
