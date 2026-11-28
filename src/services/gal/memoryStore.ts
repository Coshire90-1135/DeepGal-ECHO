/**
 * 长期记忆系统（Phase B 存储与注入编排）——老插件 content.js 记忆接线的
 * 全量移植（D:\DSHf\Galgame\content.js 行 798~965 与 2370~2760，preview.5 语义）：
 * - 存储键 chatbox:memory，形状 {version:1, nextId, items}（老插件
 *   dshgal.memory.v1 同形；DeepGal-E.C.H.O. 无 chrome.storage，走 localStorage，
 *   持久模式与 monitor.ts 同款）；
 * - 结算：回复完成后对原文跑 extractMemoryActions，动作非空就
 *   applyMemoryActions 入库，不受 memoryEnabled 开关控制（开关只控注入）；
 * - 注入：协议块【始终】注入（老插件 0.8.0-preview.3 自锁修复：库空也要让
 *   模型学会暗号，否则库存永远空）；有未归档条目时先归档过期「事件」，
 *   再按 memoryScore+关键词分 selectMemories 挑预算内的一小批附在协议后；
 * - 增量注入（1.0.0-preview.5）：双方消息累计聊满 memInjectEvery 字（0=关），
 *   下一条消息自动重新注入一轮最新挑选的记忆块，防止聊久了记忆在上下文里
 *   淡掉；注入实际发生后 touchMemories 写回访问权重并重新起算；
 * - 台前剥离：老插件在 DSHG.sanitizeText 之前先跑 stripMemorySafe——这里用
 *   访问器属性拦截 vendor 引擎的 DSHG 挂载，把记忆剥离合进 sanitizeText，
 *   不改 vendor 文件也能保证 [memory:] 暗号绝不进台词。
 */
import { create } from 'zustand'
import { useSettings } from '../settings.js'
import { downloadFile } from '../download.js'
import * as chatDb from '../chat/db.js'
import {
  applyMemoryActions,
  archiveStaleMemories,
  extractMemoryActions,
  MEMORY_MAX,
  MEMORY_NAME_MAX,
  MEMORY_CONTENT_MAX,
  memoryMigrateState,
  memoryNormalizeState,
  memoryPrompt,
  normalizeMemoryType,
  MEMORY_TYPE_FALLBACK,
  selectMemories,
  stripMemoMarkers,
  stripMemoryTags,
  touchMemories,
  type MemoryAction,
  type MemoryItem,
  type MemoryState,
} from './memory.js'

const MEMORY_KEY = 'chatbox:memory'
const MEMORY_SAVED_AT_KEY = 'chatbox:memory:savedAt'
const COUNTERS_KEY = 'chatbox:memory-counters'
const COUNTERS_SAVED_AT_KEY = 'chatbox:memory-counters:savedAt'

/* ------------------------------------------------------------------ 持久层 */

type StorageError = { message: string; at: number }
type MemoryStoreState = {
  memory: MemoryState
  /** v1.2.1：写入/读取失败不再静默；App 订阅后弹 toast */
  storageError: StorageError | null
}

type CounterEntry = { since: number; counted: string[] }
type CounterDoc = { savedAt: number; sessions: Record<string, CounterEntry> }

const readSavedAt = (key: string): number => {
  try {
    const value = Number(localStorage.getItem(key))
    return Number.isFinite(value) && value > 0 ? value : 0
  } catch {
    return 0
  }
}

/** 同步读 localStorage 镜像（启动首帧可用）；返回解析/版本迁移警告 */
const readLocalMemoryState = (): {
  state: MemoryState
  savedAt: number
  warning?: string
} => {
  try {
    const rawText = localStorage.getItem(MEMORY_KEY)
    const raw = rawText ? (JSON.parse(rawText) as unknown) : null
    const migrated = memoryMigrateState(raw)
    return { state: migrated.state, savedAt: readSavedAt(MEMORY_SAVED_AT_KEY), warning: migrated.warning }
  } catch (error) {
    return {
      state: memoryMigrateState(null).state,
      savedAt: 0,
      warning: `长期记忆读取失败：${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

const writeLocalMemoryState = (state: MemoryState, savedAt: number): boolean => {
  try {
    localStorage.setItem(MEMORY_KEY, JSON.stringify(state))
    localStorage.setItem(MEMORY_SAVED_AT_KEY, String(savedAt))
    return true
  } catch {
    return false
  }
}

const initialLocalMemory = readLocalMemoryState()

export const useMemory = create<MemoryStoreState>(() => ({
  memory: initialLocalMemory.state,
  storageError: initialLocalMemory.warning
    ? { message: initialLocalMemory.warning, at: Date.now() }
    : null,
}))

/** 记录存储错误（同一条错误 10s 内只提示一次，避免逐 chunk/逐条记忆刷屏） */
const setStorageError = (message: string) => {
  const previous = useMemory.getState().storageError
  const now = Date.now()
  if (previous && now - previous.at < 10_000) {
    return
  }
  useMemory.setState({ storageError: { message, at: now } })
}

/** 清掉已提示的存储错误（App toast 后可调用） */
export const clearMemoryStorageError = (): void => {
  useMemory.setState({ storageError: null })
}

/**
 * IndexedDB 写队列：记忆是 UI 同步改、落库异步；串行化保证最后一次写不被旧写覆盖。
 * 失败不再吞掉——写 storageError，App 订阅后弹提示。
 */
let writeChain: Promise<void> = Promise.resolve()
const enqueueDbWrite = (task: () => Promise<void>) => {
  writeChain = writeChain.then(task).catch((error: unknown) => {
    setStorageError(`长期记忆写入 IndexedDB 失败：${error instanceof Error ? error.message : String(error)}`)
  })
}

/** 双写：localStorage 镜像是同步/兜底，IndexedDB 是权威副本 */
const persistMemory = (state: MemoryState) => {
  const savedAt = Date.now()
  if (!writeLocalMemoryState(state, savedAt)) {
    setStorageError('长期记忆写入 localStorage 失败（浏览器存储可能已满）')
  }
  enqueueDbWrite(() => chatDb.saveMemoryDoc('state', { savedAt, value: state }))
}

/** 通用写回：归一（超上限时按原序截断）→ zustand + 双存储 */
const commitMemory = (next: MemoryState) => {
  const normalized = memoryNormalizeState(next)
  persistMemory(normalized)
  useMemory.setState({ memory: normalized })
}

/**
 * 启动水合：IndexedDB 和 localStorage 都读，按 savedAt 取较新的一份。
 * - 旧版本只有 localStorage：自动迁移进 IndexedDB；
 * - 之前 IndexedDB 写成功而 localStorage 失败：IDB 更新，回填镜像；
 * - IDB 不可用：继续用 localStorage，并提示存储错误（不再静默）。
 */
const hydrateMemoryState = async (): Promise<void> => {
  const local = readLocalMemoryState()
  let doc: chatDb.MemoryDoc | undefined
  try {
    doc = await chatDb.loadMemoryDoc('state')
  } catch (error) {
    setStorageError(
      `长期记忆 IndexedDB 读取失败：${error instanceof Error ? error.message : String(error)}`
    )
    return
  }
  if (doc && Number.isFinite(doc.savedAt) && doc.savedAt >= local.savedAt) {
    const migrated = memoryMigrateState(doc.value)
    useMemory.setState({ memory: migrated.state })
    writeLocalMemoryState(migrated.state, doc.savedAt)
    if (migrated.warning) {
      setStorageError(migrated.warning)
    }
    return
  }
  // IDB 没有 / 比镜像旧：把镜像（或刚读到的旧数据）推上去
  const savedAt = Math.max(local.savedAt, Date.now())
  writeLocalMemoryState(local.state, savedAt)
  enqueueDbWrite(() => chatDb.saveMemoryDoc('state', { savedAt, value: local.state }))
  if (local.warning) {
    setStorageError(local.warning)
  }
}

/* ------------------------------------------------------------------ 新记忆通知（舞台浮层数据源，v0.2.0） */

/**
 * 「模型暗号新增记忆」的通知事件：items 为本次结算真正新建的条目快照
 * （名字/内容/类型都在上面，权重由消费方按 memoryScore 现算），char 为
 * 结算时的记忆域（当前人设名）。批量导入/手动管理操作不产生此事件；
 * 一次结算的多条 save 合并为一个事件（items 数组），舞台侧排队逐条展示。
 */
export type MemoryNoticeEntry = {
  items: MemoryItem[]
  char: string
  at: number
}

type MemoryNoticeListener = (entry: MemoryNoticeEntry) => void

const memoryNoticeListeners = new Set<MemoryNoticeListener>()

const emitMemoryNotice = (entry: MemoryNoticeEntry): void => {
  memoryNoticeListeners.forEach((listener) => {
    try {
      listener(entry)
    } catch {
      // 监听器异常不影响结算链路
    }
  })
}

/** 舞台订阅口（zustand store 之外的事件数组，避免通知状态混进库状态）：
 *  返回退订函数。GalgameStage 挂载时订阅、卸载时退订。 */
export const onMemoryNotice = (listener: MemoryNoticeListener): (() => void) => {
  memoryNoticeListeners.add(listener)
  return () => {
    memoryNoticeListeners.delete(listener)
  }
}

/** 最近一次记忆注入清单的字数（0=尚未注入过）；舞台「测试模式」数据面板用 */
let lastInjectionChars = 0
export const getLastMemoryInjectionChars = (): number => lastInjectionChars

/* ------------------------------------------------------------------ 结算（不受开关控制） */

/**
 * 回合结束结算（老插件 settleMemoryActions）：对回复原文跑 extractMemoryActions，
 * 动作非空就 applyMemoryActions 入库。开关关闭也照常结算：协议块没注入时模型
 * 一般不会发暗号，但发了解析掉总没坏处。
 * v0.2.0：入库后对比前后条目 id，把「本次新增」的条目广播给舞台通知订阅口
 * （onMemoryNotice）——只报新增，更新/删除不触发；管理界面与导入不走这里，
 * 也不会触发。本回合多条 save 合并为一条通知事件，由舞台排队展示不刷屏。
 */
export const settleMemoryActions = (rawText: string, char: string): boolean => {
  const ex = extractMemoryActions(String(rawText ?? ''))
  return settleMemoryActionList(ex.actions, char)
}

/**
 * 直接用「已解析出的动作列表」入库（v0.2.4 修复：调用方通常已经把原文过了一遍
 * sanitizeGalText，此时手里的 `parsed.text` 是**剥掉暗号后**的正文——再拿它去
 * extractMemoryActions 永远解析不到动作，记忆暗号全部静默丢失。
 * 5e8c52e1 全仓审计把 settleGalMemory 改为传 parsed.text 后，save/del 从没真正入库过
 * （模型写了暗号、界面剥掉看不见、库也没存 → 用户以为「模型不输出 memo 标签」）。
 * 这里让已解析结果直接入库，避免二次解析口径不一致。）
 */
export const settleMemoryActionList = (actions: MemoryAction[], char: string): boolean => {
  if (!actions.length) {
    return false
  }
  // 结算时补角色名（老插件 Phase B 预留的 act.char 字段）
  const acts: MemoryAction[] = actions.map((act) => ({ ...act, char: String(char ?? '').trim() }))
  const before = useMemory.getState().memory
  const after = applyMemoryActions(before, acts, Date.now())
  commitMemory(after)
  // 新增判定：id 不在结算前的库里即为本次暗号新建（applyMemoryActions 的
  // 更新路径保留原 id，del 删 id，都不会误报为新增）
  const beforeIds = new Set(before.items.map((item) => item.id))
  const added = after.items.filter((item) => !beforeIds.has(item.id))
  if (added.length) {
    emitMemoryNotice({ items: added, char: String(char ?? '').trim(), at: Date.now() })
  }
  return true
}

/* ------------------------------------------------------------------ 权重闭环（touch） */

/**
 * 注入实际发生后调用（老插件 consumeMemoryTouch）：把 usedIds 写回访问权重
 * （accessCount++ / lastAccessedAt=now，「事件」类的新鲜度归档由此起算）。
 */
export const touchMemoryIds = (ids: number[]): void => {
  if (!ids.length) {
    return
  }
  commitMemory(touchMemories(useMemory.getState().memory, ids, Date.now()))
}

/* ------------------------------------------------------------------ 注入编排 */

/* ---------------- 每会话注入计数（v1.2.1：持久化到 IndexedDB + localStorage） ---------------- */

const COUNTED_TURNS_MAX = 400
const SESSION_COUNTERS_MAX = 500

const sanitizeCounterEntry = (raw: unknown): CounterEntry | null => {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const record = raw as Record<string, unknown>
  const since = Number(record.since)
  const counted = Array.isArray(record.counted)
    ? record.counted
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
        .slice(-COUNTED_TURNS_MAX)
    : []
  if (!Number.isFinite(since) || since < 0) {
    return null
  }
  return { since: Math.floor(since), counted }
}

const readLocalCounters = (): { doc: CounterDoc; warning?: string } => {
  try {
    const raw = localStorage.getItem(COUNTERS_KEY)
    if (!raw) {
      return { doc: { savedAt: 0, sessions: {} } }
    }
    const parsed = JSON.parse(raw) as unknown
    const record = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
    const sessionsRaw =
      record.sessions && typeof record.sessions === 'object'
        ? (record.sessions as Record<string, unknown>)
        : {}
    const sessions: Record<string, CounterEntry> = {}
    for (const [sessionId, value] of Object.entries(sessionsRaw)) {
      if (!sessionId) {
        continue
      }
      const entry = sanitizeCounterEntry(value)
      if (entry) {
        sessions[sessionId] = entry
      }
    }
    return {
      doc: { savedAt: Number(record.savedAt) || 0, sessions },
    }
  } catch (error) {
    return {
      doc: { savedAt: 0, sessions: {} },
      warning: `记忆注入计数读取失败：${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

const writeLocalCounters = (doc: CounterDoc): boolean => {
  try {
    localStorage.setItem(COUNTERS_KEY, JSON.stringify(doc))
    localStorage.setItem(COUNTERS_SAVED_AT_KEY, String(doc.savedAt))
    return true
  } catch {
    return false
  }
}

const initialLocalCounters = readLocalCounters()

/**
 * 每会话的增量注入计数（老插件 state.memSinceInject：距上次记忆注入累计的
 * 对话字数，双方消息合计）。DeepGal-E.C.H.O. 多会话并存，按 sessionId 分桶；会话删除
 * 后残留条目只是几个数字，无需清理。v1.2.1：随记忆库一起持久化，关窗不再丢。
 */
const memSinceInject = new Map<string, number>()

/** 已累计过字数的用户消息（按消息 id 去重：重新生成/续写/重试各自起新流，
 *  不去重会把同一句用户原话重复计入 memInjectEvery 阈值） */
const countedTurns = new Map<string, Set<string>>()

/** 用一份计数文档整体替换运行时 Map（启动水合 / IDB 较新时） */
const applyCounterDoc = (doc: CounterDoc): void => {
  memSinceInject.clear()
  countedTurns.clear()
  for (const [sessionId, entry] of Object.entries(doc.sessions)) {
    memSinceInject.set(sessionId, entry.since)
    if (entry.counted.length > 0) {
      countedTurns.set(sessionId, new Set(entry.counted))
    }
  }
}

applyCounterDoc(initialLocalCounters.doc)

/** 把当前 Map 序列化成文档（空条目丢弃；超过会话上限按插入顺序淘汰最旧） */
const buildCounterDoc = (): CounterDoc => {
  const sessions: Record<string, CounterEntry> = {}
  let count = 0
  for (const [sessionId, since] of memSinceInject) {
    const counted = [...(countedTurns.get(sessionId) ?? [])]
    if (since <= 0 && counted.length === 0) {
      continue
    }
    if (count >= SESSION_COUNTERS_MAX) {
      break
    }
    sessions[sessionId] = { since, counted }
    count += 1
  }
  return { savedAt: Date.now(), sessions }
}

/** 立即双写计数（调用方通常是节流器，不直接在逐字路径里写） */
const persistCountersNow = (): void => {
  const doc = buildCounterDoc()
  if (!writeLocalCounters(doc)) {
    setStorageError('记忆注入计数写入 localStorage 失败')
  }
  enqueueDbWrite(() => chatDb.saveMemoryDoc('counters', { savedAt: doc.savedAt, value: doc }))
}

let counterTimer = 0
/** 250ms 合并写：一次回复里 turn/reply 两次计数只落一次盘 */
const scheduleCountersPersist = (): void => {
  if (counterTimer !== 0) {
    return
  }
  counterTimer = window.setTimeout(() => {
    counterTimer = 0
    persistCountersNow()
  }, 250)
}

/** 启动水合计数：IDB 较新就用 IDB（旧版本 localStorage 只有本地，自动迁移） */
const hydrateCounters = async (): Promise<void> => {
  let doc: chatDb.MemoryDoc | undefined
  try {
    doc = await chatDb.loadMemoryDoc('counters')
  } catch (error) {
    setStorageError(
      `记忆注入计数 IndexedDB 读取失败：${error instanceof Error ? error.message : String(error)}`
    )
    return
  }
  const local = initialLocalCounters.doc
  if (doc && Number.isFinite(doc.savedAt) && doc.savedAt >= local.savedAt) {
    const raw = doc.value as Partial<CounterDoc> | null
    if (raw && raw.sessions && typeof raw.sessions === 'object') {
      const sessions: Record<string, CounterEntry> = {}
      for (const [sessionId, value] of Object.entries(raw.sessions)) {
        const entry = sanitizeCounterEntry(value)
        if (entry) {
          sessions[sessionId] = entry
        }
      }
      const next: CounterDoc = { savedAt: doc.savedAt, sessions }
      applyCounterDoc(next)
      writeLocalCounters(next)
    }
    return
  }
  // IDB 没有/更旧：把本地镜像推上去
  persistCountersNow()
}

/** 用户消息发出时累计（老插件 handleStart：只数用户原话，注入的协议块不算）。
 *  同一条用户消息（重新生成/重试/续写共享）只计一次 */
export const addMemoryTurnChars = (sessionId: string, questionId: string, chars: number): void => {
  let seen = countedTurns.get(sessionId)
  if (!seen) {
    seen = new Set()
    countedTurns.set(sessionId, seen)
  }
  if (seen.has(questionId)) {
    return
  }
  seen.add(questionId)
  // 单会话去重集合封顶：超了淘汰最早的消息 id（只影响计数去重，不影响其它逻辑）
  if (seen.size > COUNTED_TURNS_MAX) {
    const oldest = seen.values().next().value
    if (oldest !== undefined) {
      seen.delete(oldest)
    }
  }
  const n = Number.isFinite(chars) && chars > 0 ? Math.floor(chars) : 0
  memSinceInject.set(sessionId, (memSinceInject.get(sessionId) ?? 0) + n)
  scheduleCountersPersist()
}

/** 回复完成时累计（老插件 handleEnd：按清洗后原文计；续写由调用方传增量文本） */
export const addMemoryReplyChars = (sessionId: string, rawText: string): void => {
  memSinceInject.set(sessionId, (memSinceInject.get(sessionId) ?? 0) + String(rawText ?? '').length)
  scheduleCountersPersist()
}

/** 新会话起算（老插件新对话页归零口径） */
export const resetMemoryCounter = (sessionId: string): void => {
  memSinceInject.set(sessionId, 0)
  countedTurns.delete(sessionId)
  scheduleCountersPersist()
}

/** 是否还有未归档条目（注入判定用；归档条目不参与 selectMemories） */
const hasActiveMemories = (items: MemoryItem[]): boolean =>
  items.some((item) => item && !item.archived)

export type GalMemoryInjection = {
  /** 记忆清单块（【长期记忆】…；库空/无可注入为空串——协议引导已由
   *  memoryProtocolPrompt 始终注入，不再随节奏走，见 protocol.ts） */
  list: string
  /** 实际注入清单的条目 id（写回访问权重用） */
  usedIds: number[]
}

/**
 * 注入清单（老插件 memoryBlockFor + memReinjectPrefix 合流，v0.1.11 修自锁）：
 * - 协议引导不在这里——它必须【每回合】都在 system prompt 里（自锁修复的
 *   本意：记忆库为空时也要让模型学会 [memory:save] 暗号，否则模型永远不写、
 *   库永远空）。此前协议跟着「首条/增量阈值」走，非注入回合模型根本看不到
 *   协议 → 「模型不知道 memo 是什么」。现在协议块由 store 层无条件拼入
 *   （开关开启即拼），这里只负责按节奏产出记忆清单；
 * - 有未归档记忆时：先跑 archiveStaleMemories（有 changed 就落盘）——「事件」
 *   超期自动归档；再 selectMemories 按 memoryScore+关键词分挑预算内的一小批；
 * - 返回 null = 本回合不出清单（开关关闭，或未到增量阈值；协议不受此影响）。
 *
 * 节奏（老插件 1.0.0-preview.5）：会话首条必注入；之后双方消息累计聊满
 * settings.memInjectEvery 字（0=关）才重新注入一轮「最新挑选的记忆清单」。
 */
export const galMemoryInjection = (
  sessionId: string,
  userText: string,
  scope: string,
  isFirstTurn: boolean
): GalMemoryInjection | null => {
  const settings = useSettings.getState()
  if (!settings.memoryEnabled) {
    return null // 开关只控注入；已存的记忆保留
  }
  const every = Math.max(0, Math.floor(settings.memInjectEvery))
  const due = isFirstTurn || (every > 0 && (memSinceInject.get(sessionId) ?? 0) >= every)
  if (!due) {
    return null
  }
  let list = ''
  let usedIds: number[] = []
  const now = Date.now()
  const current = useMemory.getState().memory
  if (hasActiveMemories(current.items)) {
    // 「事件」超期自动归档（老插件注入前先归档、有变更即落盘）
    const arc = archiveStaleMemories(current, now)
    const items = arc.changed ? arc.state.items : current.items
    if (arc.changed) {
      commitMemory(arc.state)
    }
    const sel = selectMemories(items, {
      userText: String(userText ?? ''),
      budget: settings.memoryBudget,
      now,
      // 分域（1.0.0-preview.4）：只装「当前角色域 + 通用」；角色名留空=不分域
      scope: String(scope ?? ''),
    })
    list = memoryPrompt(sel.selected)
    if (list) {
      usedIds = sel.usedIds
      // 记录注入字数（测试模式数据面板展示「最近一次注入字数」）
      lastInjectionChars = list.length
    }
  }
  // 注入实际发生：重新起算 + 写回访问权重（老插件 memSinceInject=0 / consumeMemoryTouch）
  memSinceInject.set(sessionId, 0)
  scheduleCountersPersist()
  if (usedIds.length) {
    touchMemoryIds(usedIds)
  }
  return { list, usedIds }
}

/* ------------------------------------------------------------------ 管理界面操作 */

/** 手动新增一条（老插件 popup 新增口径：src='manual'，全套时间戳初始化） */
export const addManualMemory = (input: { type: string; name: string; content: string }): void => {
  const name = input.name.trim().slice(0, MEMORY_NAME_MAX)
  const content = input.content.trim().slice(0, MEMORY_CONTENT_MAX)
  if (!name || !content) {
    return
  }
  const current = useMemory.getState().memory
  const now = Date.now()
  commitMemory(
    applyMemoryActions(current, [{ action: 'save', name, content, type: normalizeMemoryType(input.type) || MEMORY_TYPE_FALLBACK }], now)
  )
  // 手动新增统一标 src='manual' / userEdited=true（applyMemoryActions 固定写
  // src='model'，这里按名字把刚落的那条改标来源——与老插件 popup 行为一致）
  const st = useMemory.getState().memory
  const target = st.items.find(
    (item) => item.name === name && item.content === content && item.src === 'model'
  )
  if (target) {
    commitMemory({
      ...st,
      items: st.items.map((item) =>
        item === target ? { ...item, src: 'manual', userEdited: true } : item
      ),
    })
  }
}

/** 编辑条目（名字/内容/类型）：updatedAt 刷新、userEdited 置真（1.0.0-preview.5 来源标记） */
export const updateManualMemory = (
  id: number,
  patch: { name?: string; content?: string; type?: string }
): void => {
  const st = useMemory.getState().memory
  const now = Date.now()
  commitMemory({
    ...st,
    items: st.items.map((item) => {
      if (item.id !== id) {
        return item
      }
      const next = { ...item, updatedAt: now, userEdited: true }
      if (patch.name !== undefined) {
        next.name = patch.name.trim().slice(0, MEMORY_NAME_MAX) || item.name
      }
      if (patch.content !== undefined) {
        next.content = patch.content.trim().slice(0, MEMORY_CONTENT_MAX)
      }
      if (patch.type !== undefined) {
        next.type = normalizeMemoryType(patch.type) || item.type
      }
      return next
    }),
  })
}

/** 删除一条（与暗号 del 同口径：直接移除，不归档） */
export const deleteMemoryItem = (id: number): void => {
  const st = useMemory.getState().memory
  commitMemory({ ...st, items: st.items.filter((item) => item.id !== id) })
}

/** 置顶/取消置顶（置顶 +1000 分且永不归档淘汰） */
export const setMemoryPinned = (id: number, pinned: boolean): void => {
  const st = useMemory.getState().memory
  commitMemory({
    ...st,
    items: st.items.map((item) => (item.id === id ? { ...item, pinned } : item)),
  })
}

/** 归档/恢复（归档 -10000 分=不参与注入；恢复复位 archived） */
export const setMemoryArchived = (id: number, archived: boolean): void => {
  const st = useMemory.getState().memory
  commitMemory({
    ...st,
    items: st.items.map((item) =>
      item.id === id ? { ...item, archived, updatedAt: Date.now() } : item
    ),
  })
}

/** 全部清空（危险操作，调用方负责确认） */
export const clearMemoryAll = (): void => {
  commitMemory(memoryNormalizeState(null))
}

/** 导入整包 JSON（非法输入回空库，绝不抛错；老插件 normalize 口径） */
export const importMemoryState = (raw: unknown): boolean => {
  try {
    const parsed = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw
    // 导入也走版本迁移钩子（旧文件无 version / 老版本字段都要能读）
    const migrated = memoryMigrateState(parsed)
    if (migrated.warning) {
      setStorageError(migrated.warning)
    }
    commitMemory(migrated.state)
    return true
  } catch {
    return false
  }
}

/** 导出全部记忆为 JSON 文件（走与监控台导出相同的下载通道） */
export const exportMemoryJson = (): void => {
  const { memory } = useMemory.getState()
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')
  const blob = new Blob(
    [
      JSON.stringify(
        { format: 'chatbox-memory', exportedAt: new Date().toISOString(), ...memory },
        null,
        2
      ),
    ],
    { type: 'application/json' }
  )
  void downloadFile(`chatbox_memory_${stamp}.json`, blob)
}

/** 记忆上限（管理界面展示用） */
export const MEMORY_ITEMS_MAX = MEMORY_MAX

/* ------------------------------------------------------------------ 台前剥离挂钩 */

/**
 * 台前剥离（老插件 stripMemorySafe → sanitizeText 的组合语义）：vendor 引擎
 * 不许改动，而其 sanitizeText 不认记忆暗号——这里用访问器属性拦截
 * `root.DSHG = api` 的挂载点，在 sanitizeText 入口先剥一层记忆标签，行为与
 * 老插件「先 stripMemorySafe 再 sanitizeText」完全一致。拦截失败（极端环境
 * 冻结了 globalThis）退化为原行为：暗号最多短暂出现在台前，不影响协议链路。
 */
const ensureGalMemoryDisplayStrip = (): void => {
  const host = self as unknown as { DSHG?: Record<string, unknown> }
  const wrap = (api: Record<string, unknown>): Record<string, unknown> => {
    if (!api || typeof api.sanitizeText !== 'function') {
      return api
    }
    const inner = api.sanitizeText as (text: unknown, opts?: unknown) => string
    const patched = { ...api }
    // v0.2.4：[memo] 与记忆暗号一起在台前剥掉（用户要求所有模式都看不到 memo）
    patched.sanitizeText = (text: unknown, opts?: unknown) =>
      inner(
        stripMemoMarkers(stripMemoryTags(typeof text === 'string' ? text : String(text ?? ''))),
        opts
      )
    return patched
  }
  try {
    let current = host.DSHG
    Object.defineProperty(host, 'DSHG', {
      configurable: true,
      get: () => current,
      set: (value) => {
        current =
          value && typeof value === 'object' && typeof (value as Record<string, unknown>).sanitizeText === 'function'
            ? wrap(value as Record<string, unknown>)
            : value
      },
    })
    // 引擎已挂载（import 顺序晚于 GalgameStage）也补包一层
    if (current && typeof current === 'object' && typeof current.sanitizeText === 'function') {
      current = wrap(current)
    }
  } catch {
    // 拦截失败就退化为原始行为
  }
}
ensureGalMemoryDisplayStrip()

/* 启动水合：同步读 localStorage 先渲染，再用 IndexedDB 权威副本校准；
   计数同理。两者都是幂等、静默失败的兜底在内部处理（失败会进 storageError）。 */
void hydrateMemoryState()
void hydrateCounters()
