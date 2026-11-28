import { create } from 'zustand'
import { translate } from '../../i18n/index.js'
import { createId } from '../../utils/id.js'
import { dataUrlToFile } from '../../utils/dataUrl.js'
import { ApiError } from '../api/client.js'
import {
  generateImage,
  imageModelSupportsReferences,
  type ReferenceImageInput,
} from '../api/imageGen.js'
import type {
  ChatModel,
  ClientToolChoice,
  ImageBlockParam,
  MessageParam,
  ToolResultBlockParam,
} from '../api/types.js'
import { extractFileIds, getFileErrorCode, isRetryableApiError } from '../api/errors.js'
import { cancelUpload, describeUploadError, uploadAttachment, useUploads } from '../attachments.js'
import { streamText } from '../api/providers/service.js'
import { anthropicMessagesUrl } from '../api/providers/anthropic.js'
import {
  looksLikeToolChoiceRejection,
  looksLikeToolRejection,
  supportsToolCalls,
  type SearchExecution,
} from '../api/providers/types.js'
import { recordMonitor } from '../monitor.js'
import { recordPromptAudit } from '../promptAudit.js'
import { resolveTextProvider, useSettings } from '../settings.js'
import {
  buildSearchContext,
  buildSearchFailureContext,
  buildSearchPrompt,
  buildSourceBlocks,
  describeSearchError,
  injectSearchContext,
  resolveSearchRoute,
  searchViaBaidu,
  searchViaDeepseek,
  type SearchHit,
} from '../websearch.js'
import { currentPersona, initPersonas, usePersonaStore } from '../persona/service.js'
import type { Persona } from '../persona/types.js'
import {
  applyAffectionDelta,
  birthdayPromptFor,
  buildFormatReminder,
  buildMemoryReminder,
  buildSystemPrompt,
  extractGalImageRequests,
  galImageProtocolPrompt,
  hasBothGalImagePairs,
  spriteSelfNote,
  stripCompleteGalImageTags,
  sanitizeGalText,
} from '../gal/protocol.js'
import { hasMemoMarker, memoryProtocolPrompt, stripMemoMarkers } from '../gal/memory.js'
import {
  buildImageToolDefinition,
  extractDrawPicMarker,
  GAL_IMAGE_FORCED_TAG_NOTE,
  GAL_IMAGE_FORCED_TOOL_NOTE,
  GAL_IMAGE_TOOL_NOTE,
  GAL_IMAGE_TOOL_PROMPT,
  imageToolErrorText,
  imageToolLimitText,
  imageToolSuccessText,
} from '../gal/imageTool.js'
import {
  affectionBeforeMessage,
  affectionOfSession,
  assistantTextOf,
} from '../gal/affectionPath.js'
import { resolvePrompt } from '../promptOverrides.js'
import {
  addMemoryReplyChars,
  addMemoryTurnChars,
  galMemoryInjection,
  settleMemoryActionList,
} from '../gal/memoryStore.js'
import { appendBranch, getVisibleMessages, normalizeSession, selectVersion } from './branches.js'
import * as db from './db.js'
import {
  addDraftFiles,
  clearAllDrafts,
  clearDraft,
  clearSentDraft,
  getDraft,
  prepareDraftMessage,
  removeDraftAttachment,
  waitForDraftUploads,
} from './drafts.js'
import { createCurrentTimeBlock, createLatestReminder } from './latestReminder.js'
import { isBirthdayToday } from '../../utils/birthday.js'
import {
  applyEvent,
  canContinueReply,
  getContextRounds,
  settleReply,
  toRequestMessages,
} from './reply.js'
import {
  toSessionSummary,
  type AssistantMessage,
  type FileAttachment,
  type GalImagePart,
  type Message,
  type Session,
  type SessionSummary,
  type UserMessage,
} from './types.js'

/** deepseek-flash 同时支持深度思考与图片输入；其他供应商用各自配置里的模型名 */
const MODEL: ChatModel = 'deepseek-flash'
/** 保留最近打开的详情；当前会话、生成中及尚未成功保存的会话不淘汰。 */
const SESSION_CACHE_LIMIT = 5
/** 服务端判定 file_id 失效后，重新补传并重发的最多次数（不含首次请求） */
const FILE_RETRY_LIMIT = 2
/** 退避基数，第 n 次重试等待 2^n 倍；连续失败达到上限就放弃，把原始报错展示出来 */
const FILE_RETRY_BASE_DELAY = 1000
/**
 * 标签缺失自动重发的上限（v0.2.1，用户拍板）：模型常常整段忘写 [emotion:键] /
 * [affection+X]，格式自检贴到用户消息末尾也救不回来——检测到缺标签就把本轮提问
 * 重发（前面加 FORMAT_RETRY_PREFIX），新回答直接替换掉这条缺格式的回答。
 * 限次是为了防模型持续不配合时无限烧请求；2 次≈“先硬提醒、再补一刀”。
 */
const FORMAT_RETRY_LIMIT = 2
/** 重发时贴在用户原话前面的指令（用户指定原话，不要改字） */
const FORMAT_RETRY_PREFIX = '请按照格式回复：'
/** 内联图片字节上限：人设主立绘 dataURL 允许 4M 字符（解码约 3MB），给 http(s) 图留冗余 */
const INLINE_IMAGE_MAX_BYTES = 6 * 1024 * 1024

/**
 * v0.1.13：把演出格式自检追加到本轮最后一条 user 消息末尾。
 * 只作用于请求副本，不入库、不显示。历史正文最近几轮已由 toRequestMessages
 * 保留表情/好感度标签样例（reply.ts 的 HISTORY_FORMAT_TAG_ROUNDS），更早的轮次
 * 仍按显示口径剥掉——但离生成点最近的提醒依然必要：样例只说明「上一轮怎么写」，
 * 这一轮要不要写、写在哪个位置，由这条提醒拍板。
 */
const appendGalFormatReminder = (messages: MessageParam[], reminder: string): MessageParam[] => {
  if (!reminder.trim()) {
    return messages
  }
  // 从末尾找最后一条 user：续写（prefix 预填）时末尾是 assistant，提醒仍贴在本轮提问上
  let index = -1
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') {
      index = i
      break
    }
  }
  if (index < 0) {
    return messages
  }
  const target = messages[index]
  if (target.role !== 'user') {
    return messages
  }
  const patched: MessageParam =
    typeof target.content === 'string'
      ? { role: 'user', content: `${target.content}\n\n${reminder}` }
      : {
          role: 'user',
          content: [...target.content, { type: 'text' as const, text: reminder }],
        }
  return [...messages.slice(0, index), patched, ...messages.slice(index + 1)]
}

/**
 * 标签缺失重发：把「请按照格式回复：」贴在本轮最后一条 user 消息前面。
 * 与 appendGalFormatReminder 同款只改请求副本；内容块形态（附件/图片）保持原样。
 */
const prefixLastUserMessage = (messages: MessageParam[], prefix: string): MessageParam[] => {
  let index = -1
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') {
      index = i
      break
    }
  }
  if (index < 0) {
    return messages
  }
  const target = messages[index]
  if (target.role !== 'user') {
    return messages
  }
  const patched: MessageParam =
    typeof target.content === 'string'
      ? { role: 'user', content: `${prefix}\n${target.content}` }
      : { role: 'user', content: [{ type: 'text' as const, text: prefix }, ...target.content] }
  return [...messages.slice(0, index), patched, ...messages.slice(index + 1)]
}

/** 允许自动补标题的请求；手动重命名后取消本轮标题写入，包含主动清空标题的情况。 */
const titleRequests = new Set<AbortController>()

type ChatState = {
  ready: boolean
  initError: boolean
  /** 历史导入或全部删除期间锁定交互，提交成功前仍展示原有记录。 */
  importingHistory: boolean
  /** 仅列表元数据，按 updatedAt 降序；流式消息更新不会改变此数组。 */
  sessions: SessionSummary[]
  sessionCache: Record<string, Session>
  sessionLoadErrors: Record<string, boolean>
  sessionSaveErrors: Record<string, boolean>
  /** null 表示新对话（欢迎页） */
  activeId: string | null
  /** 正在生成回复的会话 */
  streaming: Record<string, AbortController>
}

export const useChatStore = create<ChatState>(() => ({
  ready: false,
  initError: false,
  importingHistory: false,
  sessions: [],
  sessionCache: {},
  sessionLoadErrors: {},
  sessionSaveErrors: {},
  activeId: null,
  streaming: {},
}))

const { getState: get, setState: set } = useChatStore

const sortSessions = (sessions: SessionSummary[]) =>
  [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

const getSession = (id: string) => {
  const cache = get().sessionCache
  return Object.hasOwn(cache, id) ? cache[id] : undefined
}

const getStreamController = (id: string) => {
  const streams = get().streaming
  return Object.hasOwn(streams, id) ? streams[id] : undefined
}

const sameSummary = (a: SessionSummary, b: SessionSummary) =>
  a.title === b.title &&
  a.createdAt === b.createdAt &&
  a.updatedAt === b.updatedAt &&
  a.pinnedAt === b.pinnedAt

const sessionAccess = new Map<string, number>()
const unsavedSessions = new Set<string>()
/** 保存失败时保留原件，重试成功后才释放。 */
const pendingFiles = new Map<string, db.StoredFile[]>()
const deletingSessions = new Set<string>()
const deletionTasks = new Set<Promise<boolean>>()
const streamFlushes = new Map<string, () => void>()
/** 生图在飞的会话：流已收尾（不在 streaming map 里），trimSessionCache 若此时把
 *  会话驱逐，patchGalImageBlock 会静默 no-op——图已入库但块永久停在「生成中」 */
const galImageRunning = new Set<string>()
let accessSequence = 0
let historyEpoch = 0
let initTask: Promise<void> | undefined
const sessionLoads = new Map<string, { promise: Promise<void> }>()

const touchSession = (id: string) => sessionAccess.set(id, ++accessSequence)

const trimSessionCache = () => {
  const state = get()
  const ids = Object.keys(state.sessionCache)
  if (ids.length <= SESSION_CACHE_LIMIT) {
    return
  }
  const removable = ids
    .filter(
      (id) =>
        id !== state.activeId &&
        !Object.hasOwn(state.streaming, id) &&
        !unsavedSessions.has(id) &&
        !deletingSessions.has(id) &&
        !galImageRunning.has(id)
    )
    .sort((a, b) => (sessionAccess.get(a) ?? 0) - (sessionAccess.get(b) ?? 0))
  const evicted = new Set(removable.slice(0, ids.length - SESSION_CACHE_LIMIT))
  for (const id of evicted) {
    sessionAccess.delete(id)
  }
  if (evicted.size > 0) {
    set({
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([id]) => !evicted.has(id))
      ),
    })
  }
}

const updateSession = (id: string, update: (session: Session) => Session) =>
  set((state) => {
    const previous = Object.hasOwn(state.sessionCache, id) ? state.sessionCache[id] : undefined
    if (!previous) {
      return state
    }
    const session = update(previous)
    if (session === previous) {
      return state
    }
    return {
      sessionCache: { ...state.sessionCache, [id]: session },
      sessions: sameSummary(previous, session)
        ? state.sessions
        : sortSessions(
            state.sessions.map((summary) =>
              summary.id === id ? toSessionSummary(session) : summary
            )
          ),
    }
  })

const updateReply = (sessionId: string, reply: AssistantMessage) =>
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.id === reply.id
        ? { ...reply, parentId: message.parentId, selectedChildId: message.selectedChildId }
        : message
    ),
  }))

const persist = (sessionId: string) => {
  const session = getSession(sessionId)
  if (session) {
    unsavedSessions.add(sessionId)
    if (deletingSessions.has(sessionId)) {
      return
    }
    const epoch = historyEpoch
    const files = pendingFiles.get(sessionId)
    void db
      .saveSession(session, files)
      .then(() => {
        if (epoch !== historyEpoch || !getSession(sessionId)) {
          return
        }
        if (pendingFiles.get(sessionId) === files) {
          pendingFiles.delete(sessionId)
        }
        if (getSession(sessionId) === session) {
          unsavedSessions.delete(sessionId)
          set((state) => ({
            sessionSaveErrors: Object.fromEntries(
              Object.entries(state.sessionSaveErrors).filter(([id]) => id !== sessionId)
            ),
          }))
          trimSessionCache()
        }
      })
      .catch((error: unknown) => {
        db.reportStorageError('save session')(error)
        if (epoch === historyEpoch && getSession(sessionId)) {
          set((state) => ({
            sessionSaveErrors: { ...state.sessionSaveErrors, [sessionId]: true },
          }))
        }
      })
  }
}

export const retrySaveSessions = () => {
  if (!get().importingHistory) {
    unsavedSessions.forEach(persist)
  }
}

/** 离开前先合并尚未绘制的增量；隐藏期间浏览器可能暂停动画帧。 */
export const bindChatPersistence = () => {
  const save = () => {
    if (get().importingHistory) {
      return
    }
    for (const [id, flush] of streamFlushes) {
      flush()
      persist(id)
    }
    for (const id of unsavedSessions) {
      if (!streamFlushes.has(id)) {
        persist(id)
      }
    }
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      save()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', save)
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('pagehide', save)
  }
}

/** 按当前开关创建回复：深度思考对应 thinking，智能搜索控制 deepseek_web_search。 */
const createReply = (): AssistantMessage => {
  const { thinking, search } = useSettings.getState()
  return {
    id: createId(),
    role: 'assistant',
    createdAt: Date.now(),
    model: MODEL,
    thinking,
    search,
    prefix: true,
    status: 'pending',
    blocks: [],
  }
}

/**
 * 仍在生成中的回复（页面关闭或导出时未结束）按「已停止」处理；生图占位块
 * （status==='generating'）一并收敛为 error——生图请求随页面进程消亡，重载后
 * 没有任何恢复路径，永久转圈没有任何出路（块 error 态至少有失败文案）。
 */
const settleInterrupted = (session: Session): Session => {
  const hasStreaming = session.messages.some(
    (m) => m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
  )
  const hasGeneratingImage = session.messages.some(
    (m) =>
      m.role === 'assistant' &&
      m.blocks.some((b) => b.type === 'galImage' && b.status === 'generating')
  )
  if (!hasStreaming && !hasGeneratingImage) {
    return session
  }
  return {
    ...session,
    messages: session.messages.map((m) => {
      if (m.role !== 'assistant') {
        return m
      }
      if (m.status === 'pending' || m.status === 'streaming') {
        return settleReply(m, 'stopped', session.updatedAt)
      }
      if (m.blocks.some((b) => b.type === 'galImage' && b.status === 'generating')) {
        return {
          ...m,
          blocks: m.blocks.map((b) =>
            b.type === 'galImage' && b.status === 'generating'
              ? { ...b, status: 'error' as const, error: '生成中断（页面已关闭或刷新）' }
              : b
          ),
        }
      }
      return m
    }),
  }
}

export const initChat = (): Promise<void> => {
  if (get().ready) {
    return Promise.resolve()
  }
  if (initTask) {
    return initTask
  }
  const epoch = historyEpoch
  set({ initError: false })
  initTask = (async () => {
    try {
      const summaries = await db.loadSessionSummaries()
      if (epoch === historyEpoch) {
        set({ ready: true, sessions: sortSessions(summaries) })
        // 冷启动落在欢迎页时也算「首次对话」：提前把立绘附件传好，用户直接输入即可
        if (get().activeId === null) {
          void attachPersonaSpriteToDraft(null)
        }
      }
    } catch (error) {
      if (epoch === historyEpoch) {
        set({ initError: true })
        db.reportStorageError('read local sessions')(error)
      }
    } finally {
      if (epoch === historyEpoch) {
        initTask = undefined
      }
    }
  })()
  return initTask
}

/**
 * 把 session.gal.affection 刷新为「当前可见路径」的真值（v1.2.1）。
 * gal.affection 只是缓存：显示/结算/prompt 都改走 affectionPath 的路径计算，
 * 这里同步缓存是为了旧数据、导出/导入与其他读 session.gal 的地方不落伍。
 */
const affectionCacheFor = (session: Session, persona: Persona | undefined): Session => {
  if (!persona?.affectionEnabled) {
    return session
  }
  const value = affectionOfSession(session, persona)
  if (session.gal?.affection === value) {
    return session
  }
  return { ...session, gal: { ...(session.gal ?? {}), affection: value } }
}

/** 同一会话合并并发读取；切换只改变 activeId，旧请求不会把界面切回去。 */
const ensureSessionLoaded = (id: string): Promise<void> => {
  if (getSession(id)) {
    return Promise.resolve()
  }
  const pending = sessionLoads.get(id)
  if (pending) {
    return pending.promise
  }
  const epoch = historyEpoch
  set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: false } }))
  const load = { promise: Promise.resolve() }
  sessionLoads.set(id, load)
  load.promise = (async () => {
    try {
      const stored = await db.loadSession(id)
      if (epoch !== historyEpoch || sessionLoads.get(id) !== load) {
        return
      }
      const summary = get().sessions.find((session) => session.id === id)
      if (!summary) {
        return
      }
      if (!stored) {
        throw new Error(`Session ${id} is missing from local storage`)
      }
      const settled = settleInterrupted(normalizeSession(stored))
      // 读取期间可能已在列表重命名，保留最新元数据，不能让旧读取覆盖它。
      const session = sameSummary(settled, summary) ? settled : { ...settled, ...summary }
      // v1.2.1：旧数据里 gal.affection 可能被 regenerate 串档/propagate 污染；
      // 加载时按当前可见路径重算一次（有差异就顺手落盘）
      const personaState = usePersonaStore.getState()
      const personaId = session.personaId ?? personaState.activeId
      const persona = personaId
        ? personaState.personas.find((item) => item.id === personaId)
        : undefined
      const reconciled = affectionCacheFor(session, persona)
      touchSession(id)
      set((state) => ({ sessionCache: { ...state.sessionCache, [id]: reconciled } }))
      if (reconciled !== stored) {
        persist(id)
      }
      trimSessionCache()
    } catch (error) {
      if (epoch === historyEpoch && sessionLoads.get(id) === load) {
        set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: true } }))
        db.reportStorageError('read session')(error)
      }
    } finally {
      if (sessionLoads.get(id) === load) {
        sessionLoads.delete(id)
      }
    }
  })()
  return load.promise
}

/** 等所有回复的收尾（落盘）完成 */
const waitForIdle = (sessionId?: string) =>
  new Promise<void>((resolve) => {
    const isIdle = (state: ChatState) =>
      sessionId === undefined
        ? Object.keys(state.streaming).length === 0
        : !Object.hasOwn(state.streaming, sessionId)
    if (isIdle(get())) {
      resolve()
      return
    }
    const unsubscribe = useChatStore.subscribe((state) => {
      if (isIdle(state)) {
        unsubscribe()
        resolve()
      }
    })
  })

/**
 * 替换历史对话：先写入暂存，成功后原子替换旧记录；写入为空即删除全部会话与附件。
 * 期间停止生成并禁止修改会话；失败时清除暂存，保留原有记录。
 */
export const replaceHistory = async (write: () => Promise<void>): Promise<number> => {
  if (get().importingHistory) {
    throw new Error('History replacement is already in progress')
  }
  set({ importingHistory: true })
  try {
    for (const controller of Object.values(get().streaming)) {
      controller.abort()
    }
    // 已开始的单条删除先同步到内存，避免本次替换失败后列表残留已被删除的记录。
    await Promise.all(deletionTasks)
    historyEpoch += 1
    initTask = undefined
    sessionLoads.clear()
    await waitForIdle()
    await db.clearStaging()
    let summaries: SessionSummary[]
    try {
      await write()
      summaries = await db.commitStaging()
    } catch (error) {
      await db.clearStaging().catch(db.reportStorageError('clear unfinished history replacement'))
      throw error
    }
    sessionAccess.clear()
    unsavedSessions.clear()
    pendingFiles.clear()
    clearAllDrafts()
    set({
      ready: true,
      initError: false,
      sessions: sortSessions(summaries),
      sessionCache: {},
      sessionLoadErrors: {},
      sessionSaveErrors: {},
      activeId: null,
    })
    return summaries.length
  } finally {
    set({ importingHistory: false })
    retrySaveSessions()
    const { activeId, ready } = get()
    // 替换失败时恢复被取消的详情读取，原有记录继续可用。
    if (activeId !== null) {
      void ensureSessionLoaded(activeId)
    } else if (!ready) {
      void initChat()
    }
  }
}

/** 自动附带的人设立绘附件名前缀；同名说明已经附过，不重复上传 */
const SPRITE_FILE_PREFIX = 'character-sprite'

/** 人设主立绘（dataURL / http(s)）→ File；跨域读取失败时静默放弃 */
const spriteToFile = async (sprite: string): Promise<File | null> => {
  /* v1.1.1：dataURL 本地解码，不能 fetch——CSP connect-src 不放行 data:，fetch(dataURL)
     必被浏览器拦下（此前网页端首话立绘静默放弃，Gal 模式该传的图一直没传出去） */
  const inline = dataUrlToFile(sprite, SPRITE_FILE_PREFIX)
  if (inline) {
    const mime = inline.type || 'image/png'
    const ext = mime.split('/')[1]?.replace('jpeg', 'jpg').replace('svg+xml', 'svg') || 'png'
    return new File([inline], `${SPRITE_FILE_PREFIX}.${ext}`, { type: mime })
  }
  try {
    const response = await fetch(sprite)
    if (!response.ok) {
      return null
    }
    const blob = await response.blob()
    const mime = blob.type || 'image/png'
    const ext = mime.split('/')[1]?.replace('jpeg', 'jpg').replace('svg+xml', 'svg') || 'png'
    return new File([blob], `${SPRITE_FILE_PREFIX}.${ext}`, { type: mime })
  } catch {
    return null
  }
}

/** 生图参考图总上限：用户附件优先，persona 差分其次；超出截断，避免 multipart 过大 */
const IMAGE_REFERENCE_LIMIT = 4
/** 单张参考图字节上限（与首话内联图片同量级；超过的附件跳过而不是拖垮整轮） */
const IMAGE_REFERENCE_MAX_BYTES = 12 * 1024 * 1024

/** dataURL/http(s) → 生图参考图；读不到/非图片/过大返回 null（静默跳过） */
const imageSourceToReference = async (source: string): Promise<ReferenceImageInput | null> => {
  const file = await spriteToFile(source)
  if (!file || !file.type.startsWith('image/') || file.size <= 0 || file.size > IMAGE_REFERENCE_MAX_BYTES) {
    return null
  }
  return { blob: file, mimeType: file.type || 'image/png' }
}

/** 用户当条消息里的图片附件 → 参考图（本地原件优先，刷新后走 IndexedDB） */
const questionImageReferences = async (
  sessionId: string,
  question: UserMessage
): Promise<ReferenceImageInput[]> => {
  const refs: ReferenceImageInput[] = []
  const pending = pendingFiles.get(sessionId) ?? []
  for (const file of question.files.filter((item) => item.isImage)) {
    if (refs.length >= IMAGE_REFERENCE_LIMIT) {
      break
    }
    const blob =
      pending.find((item) => item.id === file.id)?.blob ??
      (await db.loadFile(file.id).catch(() => undefined))
    if (!blob || blob.size <= 0 || blob.size > IMAGE_REFERENCE_MAX_BYTES) {
      continue
    }
    refs.push({
      blob,
      mimeType: file.mimeType || blob.type || 'image/png',
    })
  }
  return refs
}

/**
 * 工具生图的参考图装配（v1.2.2）：
 * - 用户当条消息的附件全自动进参考图（模型不可否决）；
 * - persona 差分：模型给了合法 emotion_key 就用对应图；给了未知键回退主立绘；
 * - 没给键且用户带了附件 → 不掺 persona 图（避免把用户照片和角色立绘混淆）；
 * - 没给键且没有附件 → 主立绘保底（人物一致性比「严格不选就不给」更重要）。
 * 两路合并，截到 IMAGE_REFERENCE_LIMIT。
 */
const toolImageReferences = async (
  sessionId: string,
  question: UserMessage,
  persona: Persona,
  emotionKey: string | undefined,
  useReferences: boolean
): Promise<ReferenceImageInput[]> => {
  // v1.2.3：参考图是用户每轮显式选择，默认关闭。关掉时连 persona 主立绘
  // 也不送——部分生图模型（如 Mosi 文生图）不支持图片输入，自动附图只会
  // 让整次生图先失败再降级，用户看到的是「画图坏了」。
  if (!useReferences) {
    return []
  }
  const refs = await questionImageReferences(sessionId, question)
  const key = emotionKey?.trim()
  const source =
    key && Object.hasOwn(persona.emotions, key)
      ? persona.emotions[key]
      : key
        ? persona.sprite
        : refs.length === 0
          ? persona.sprite
          : ''
  if (source && refs.length < IMAGE_REFERENCE_LIMIT) {
    const reference = await imageSourceToReference(source).catch(() => null)
    if (reference) {
      refs.push(reference)
    }
  }
  return refs.slice(0, IMAGE_REFERENCE_LIMIT)
}

/** 标签方言的参考图：用户附件 + 主立绘（与工具方言同样的「附件全自动」规则） */
const tagImageReferences = async (
  sessionId: string,
  question: UserMessage,
  persona: Persona,
  useReferences: boolean
): Promise<ReferenceImageInput[]> => {
  if (!useReferences) {
    return []
  }
  const refs = await questionImageReferences(sessionId, question)
  if (persona.sprite.trim() && refs.length < IMAGE_REFERENCE_LIMIT) {
    const reference = await imageSourceToReference(persona.sprite).catch(() => null)
    if (reference) {
      refs.push(reference)
    }
  }
  return refs.slice(0, IMAGE_REFERENCE_LIMIT)
}

/** dataURL → { mediaType, base64 }；不是 base64 形式返回 null（交给 fetch 兜底） */
const parseBase64DataUrl = (url: string): { mediaType: string; data: string } | null => {
  const match = /^data:([^;,]+);base64,([\s\S]+)$/.exec(url)
  if (!match) {
    return null
  }
  return { mediaType: match[1], data: match[2] }
}

/**
 * 人设主立绘 → 内联 base64 图片块（OpenAI 兼容供应商用）。
 * DeepSeek 官方走 Files API（file_id 引用，见 attachPersonaSpriteToDraft）；
 * 其他供应商没有 Files API，只能把图字节内联进消息。dataURL 直接拆 base64；
 * http(s) 图走 fetch，跨域/读不到图时静默放弃（纯文本继续发）。
 */
const spriteImageBlock = async (sprite: string): Promise<ImageBlockParam | null> => {
  // 人设主立绘多数是 dataURL：直接拆 base64 就够，避免受 CSP connect-src 对 data: 的限制
  const inline = parseBase64DataUrl(sprite)
  if (inline) {
    return { type: 'image', source: { type: 'base64', media_type: inline.mediaType, data: inline.data } }
  }
  try {
    const response = await fetch(sprite)
    if (!response.ok) {
      return null
    }
    const blob = await response.blob()
    if (blob.size <= 0 || blob.size > INLINE_IMAGE_MAX_BYTES || !blob.type.startsWith('image/')) {
      return null
    }
    const bytes = new Uint8Array(await blob.arrayBuffer())
    // btoa 只吃 latin1：分块拼字符串，避免 String.fromCharCode(...几 MB) 爆栈
    let binary = ''
    const CHUNK = 0x8000
    for (let offset = 0; offset < bytes.length; offset += CHUNK) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK))
    }
    return {
      type: 'image',
      source: { type: 'base64', media_type: blob.type, data: btoa(binary) },
    }
  } catch {
    return null
  }
}

/**
 * 新剧情首条请求把当前人设主立绘作为内联图片塞进本轮提问。
 * 图片在前、文字在后（视觉模型对图片前置的兼容性最好）；提问原本是纯字符串时
 * 升级成内容块数组。只在请求副本上生效，不写会话、不占附件库。
 */
const appendSpriteImage = async (
  messages: MessageParam[],
  sprite: string
): Promise<MessageParam[]> => {
  const block = await spriteImageBlock(sprite)
  if (!block) {
    return messages
  }
  let index = -1
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') {
      index = i
      break
    }
  }
  if (index < 0) {
    return messages
  }
  const target = messages[index]
  if (target.role !== 'user') {
    return messages
  }
  const patched: MessageParam =
    typeof target.content === 'string'
      ? { role: 'user', content: [block, { type: 'text' as const, text: target.content }] }
      : { role: 'user', content: [block, ...target.content] }
  return [...messages.slice(0, index), patched, ...messages.slice(index + 1)]
}

/**
 * 会话绑定人设解析（v1.0.1）：session.personaId 钉死的角色优先；
 * 没钉的（旧会话）回退全局启用人设——与旧行为等价。
 * 钉死的角色被删除时返回 undefined，不回退全局：别的角色不许串进这条线。
 * 人设库未加载时返回 undefined，调用方需要完整结果就先 await initPersonas()。
 */
export const sessionPersona = (
  sessionId: string | null,
  personaState = usePersonaStore.getState()
): Persona | undefined => {
  const pid =
    (sessionId !== null ? getSession(sessionId)?.personaId : undefined) ?? personaState.activeId
  return pid ? personaState.personas.find((p) => p.id === pid) : undefined
}

/**
 * 「首次对话上传角色立绘」：新剧情开始时把当前人设的主立绘作为图片附件放进新会话草稿，
 * 走和手动附件完全相同的 Files API 上传链路；发送时随首条消息一起进请求。
 * 人设还没加载时先等 initPersonas（设置弹窗挂载时也会跑，幂等）。
 */
const attachPersonaSpriteToDraft = async (sessionId: string | null = null) => {
  const settings = useSettings.getState()
  /* v1.1.1：首话立绘是 Gal 模式的演出行为——原版 UI（galgameView=false）也自动附立绘
     是「串味」，用户明确要求只做 Gal 独有（内联图片块同理，见首话请求分支） */
  if (!settings.galgameView || !settings.uploadSpriteOnFirst || !settings.apiKey) {
    return
  }
  /* 上传分流（v1.1.2 收窄）：Files API 文件路由只归 kind='deepseek'（官方 anthropic 协议
     通道）——chat.completions 没有文件引用语法，OpenAI 协议供应商（含 baseUrl 指向
     deepseek.com 的 DeepSeek OpenAI 兼容预设）上传了 file 块也进不了请求；其余供应商
     一律不上传，走首话请求分支的 base64 内联。isDeepseekLikeProvider 只剩 anthropic.ts
     的 keepFileBlocks 门控在用。 */
  if (resolveTextProvider(settings).kind !== 'deepseek') {
    return
  }
  let persona = sessionPersona(sessionId)
  if (!persona && !usePersonaStore.getState().ready) {
    await initPersonas()
    persona = sessionPersona(sessionId)
  }
  const sprite = persona?.sprite?.trim()
  if (!persona || !sprite) {
    return
  }
  // 草稿里已经有立绘（例如切换会话又回来）就不重复加
  if (getDraft(sessionId).attachments.some((item) => item.file.name.startsWith(SPRITE_FILE_PREFIX))) {
    return
  }
  const file = await spriteToFile(sprite)
  if (!file) {
    return
  }
  const before = new Set(getDraft(sessionId).attachments.map((item) => item.id))
  if (addDraftFiles(sessionId, [file], settings.apiKey)) {
    return
  }
  const ids = getDraft(sessionId)
    .attachments.filter((item) => !before.has(item.id))
    .map((item) => item.id)
  // 传失败（没 Key / 网络 / 配额）就把自动附件撤掉，别让一张失败卡片卡住整个发送按钮
  if (!(await waitForDraftUploads(ids))) {
    ids.forEach((id) => removeDraftAttachment(sessionId, id))
  }
}

export const newChat = () => {
  if (!get().importingHistory) {
    set({ activeId: null })
    trimSessionCache()
    void attachPersonaSpriteToDraft(null)
  }
}

export const selectSession = (id: string) => {
  if (!get().importingHistory && get().sessions.some((session) => session.id === id)) {
    touchSession(id)
    set({ activeId: id })
    void ensureSessionLoaded(id)
    trimSessionCache()
  }
}

export const renameSession = (id: string, title: string) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  const controller = getStreamController(id)
  if (controller) {
    titleRequests.delete(controller)
  }
  if (getSession(id)) {
    updateSession(id, (session) => ({ ...session, title }))
    persist(id)
  } else {
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id ? { ...session, title } : session
      ),
    }))
    void db.renameSession(id, title).catch(db.reportStorageError('rename session'))
  }
}

/**
 * 置顶 / 取消置顶：置顶写当前时间戳（组内按它降序），取消则整个删掉字段。
 * 未打开的会话走 db 直改；取消置顶时显式剥掉字段——IndexedDB 的结构化克隆会把
 * undefined 属性克隆成 null，留着 undefined 键会让旧档出现 pinnedAt: null。
 */
export const toggleSessionPin = (id: string) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  const summary = get().sessions.find((session) => session.id === id)
  if (summary?.pinnedAt === undefined) {
    const pinnedAt = Date.now()
    if (getSession(id)) {
      updateSession(id, (session) => ({ ...session, pinnedAt }))
      persist(id)
    } else {
      set((state) => ({
        sessions: sortSessions(
          state.sessions.map((session) => (session.id === id ? { ...session, pinnedAt } : session))
        ),
      }))
      void db.pinSession(id, pinnedAt).catch(db.reportStorageError('pin session'))
    }
  } else {
    const unpin = <T extends SessionSummary>(session: T): T => {
      const rest = { ...session }
      delete rest.pinnedAt
      return rest
    }
    if (getSession(id)) {
      updateSession(id, unpin)
      persist(id)
    } else {
      set((state) => ({
        sessions: sortSessions(state.sessions.map((session) => (session.id === id ? unpin(session) : session))),
      }))
      void db.pinSession(id, null).catch(db.reportStorageError('pin session'))
    }
  }
}

/**
 * 批量删除：逐条复用 removeSession（沿用其删除-收尾竞态防护），不绕开。
 * 活跃会话在被删集合里时，全部删完后回落到剩余最近的会话（列表本就按 updatedAt
 * 降序），一个不剩就走 newChat 回欢迎页。任一条删除失败返回 false 供界面提示。
 */
export const removeSessionsBulk = async (ids: readonly string[]): Promise<boolean> => {
  if (get().importingHistory || ids.length === 0) {
    return false
  }
  const results = await Promise.all(ids.map((id) => removeSession(id)))
  const state = get()
  if (state.activeId !== null && !state.sessions.some((session) => session.id === state.activeId)) {
    const fallback = state.sessions[0]
    if (fallback) {
      selectSession(fallback.id)
    } else {
      newChat()
    }
  }
  return results.every(Boolean)
}

/**
 * 删除会话；本地原件仅在没有其他会话引用时清理。远端文件不删：导入、编辑、重新生成都会复用同一个附件，
 * 同一服务端文件可能被多个会话引用，不维护引用计数。
 */
export const removeSession = (id: string): Promise<boolean> => {  const task = removeSessionData(id).finally(() => deletionTasks.delete(task))
  deletionTasks.add(task)
  return task
}

const removeSessionData = async (id: string): Promise<boolean> => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return false
  }
  const epoch = historyEpoch
  deletingSessions.add(id)
  try {
    getStreamController(id)?.abort()
    // 等本会话的流收尾，避免删除之后又被收尾保存写回来。
    await waitForIdle(id)
    if (epoch !== historyEpoch) {
      return false
    }
    await db.deleteSession(id)
    if (epoch !== historyEpoch) {
      return true
    }
    // 清理本会话的生图成品 Blob：genImages 单独成表、按块 id 键控（块 id 全局唯一，
    // 不存在跨会话共享），会话没了就是按整图体积累积的孤儿
    const doomed = getSession(id)
    if (doomed) {
      for (const message of doomed.messages) {
        if (message.role !== 'assistant') {
          continue
        }
        for (const block of message.blocks) {
          if (block.type === 'galImage' && block.status === 'done') {
            void db.deleteGenImage(block.id).catch(() => {
              /* 清理失败不拦删除主流程：孤儿图无引用，下次导入替换也会整体清空 */
            })
          }
        }
      }
    }
    sessionLoads.delete(id)
    sessionAccess.delete(id)
    unsavedSessions.delete(id)
    pendingFiles.delete(id)
    clearDraft(id)
    set((state) => ({
      sessions: state.sessions.filter((session) => session.id !== id),
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([key]) => key !== id)
      ),
      sessionLoadErrors: Object.fromEntries(
        Object.entries(state.sessionLoadErrors).filter(([key]) => key !== id)
      ),
      sessionSaveErrors: Object.fromEntries(
        Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
      ),
      activeId: state.activeId === id ? null : state.activeId,
    }))
    return true
  } catch (error) {
    db.reportStorageError('delete session')(error)
    return false
  } finally {
    deletingSessions.delete(id)
    // 删除失败时保留会话，并保存停止生成后的最新状态。
    if (getSession(id)) {
      if (get().importingHistory) {
        unsavedSessions.add(id)
      } else {
        persist(id)
      }
    }
  }
}

export const stopReply = (sessionId: string) => getStreamController(sessionId)?.abort()

/**
 * 提交指定会话的最新草稿；null 表示新建会话。
 * 同步接收成功才清空草稿，附件原件由会话接管；保存失败仍通过保存入口重试。
 */
export const sendMessage = (targetSessionId: string | null) => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  const prepared = prepareDraftMessage(getDraft(targetSessionId), useUploads.getState().tasks)
  if (!prepared) {
    return false
  }
  // v1.2.2：用户主动画图标记 [draw_pic] 从正文剥掉（不显示、不进历史），
  // 只在本次请求里作为「强制生图」信号；按钮和手写走同一条路径。
  const draw = extractDrawPicMarker(prepared.text)
  const files = prepared.files
  let text = draw.text
  if (draw.requested && !text.trim() && files.length === 0) {
    text = translate('drawPicOnlyPrompt')
  }
  const now = Date.now()
  let sessionId = targetSessionId
  if (
    sessionId !== null &&
    (deletingSessions.has(sessionId) || getStreamController(sessionId) || !getSession(sessionId))
  ) {
    return false
  }
  if (sessionId === null) {
    // 会话绑定人设（v1.0.1）：把当前启用人设钉在会话上，之后全局切换不影响本线。
    // sendMessage 是同步函数，不等库——人设库在应用启动时已预载（App.tsx initPersonas）
    const pinned = currentPersona()
    const session: Session = {
      id: createId(),
      title: '',
      createdAt: now,
      updatedAt: now,
      messages: [],
      rootMessageId: null,
      ...(pinned ? { personaId: pinned.id } : {}),
    }
    // 非 DeepSeek 供应商没有服务端起标题，客户端用首问兜底
    // （v0.2.4：标题是台前文本，先剥 [memo] 强制标记，别把备忘记号带进会话名）
    if (resolveTextProvider(useSettings.getState()).kind !== 'deepseek') {
      session.title = [...stripMemoMarkers(text)].slice(0, 24).join('')
    }
    sessionId = session.id
    touchSession(session.id)
    set((state) => ({
      sessions: [toSessionSummary(session), ...state.sessions],
      sessionCache: { ...state.sessionCache, [session.id]: session },
      activeId: session.id,
    }))
  }
  const current = getSession(sessionId)
  if (!current) {
    return false
  }
  const history = getVisibleMessages(current)
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: files.map(({ id, serverId, name, size, isImage, mimeType }) => ({
      id,
      serverId,
      name,
      size,
      isImage,
      mimeType,
    })),
    createdAt: now,
    ...(draw.requested
      ? { drawRequested: true, ...(draw.withReference ? { imageRefRequested: true } : {}) }
      : {}),
  }
  // 新剧情开场白：全新会话且人设配了开场白时，角色先说第一句（本地生成，不请求模型）
  // 取会话绑定的人设（刚钉过 id，同一次查询）而非全局启用位
  const persona = sessionPersona(sessionId)
  const greetingText = history.length === 0 ? (persona?.greeting ?? '').trim() : ''
  const greeting: AssistantMessage | null = greetingText
    ? {
        id: createId(),
        role: 'assistant',
        createdAt: now,
        model: null,
        prefix: true,
        status: 'done',
        blocks: [{ type: 'text', text: greetingText }],
      }
    : null
  const reply = createReply()
  updateSession(sessionId, (session) =>
    affectionCacheFor(
      {
        ...appendBranch(
          session,
          history.at(-1)?.id ?? null,
          greeting ? [greeting, question, reply] : [question, reply]
        ),
        updatedAt: now,
      },
      persona
    )
  )
  if (files.length > 0) {
    pendingFiles.set(sessionId, [
      ...(pendingFiles.get(sessionId) ?? []),
      ...files.map(({ id, blob }) => ({ id, blob })),
    ])
  }
  persist(sessionId)
  clearSentDraft(targetSessionId)
  void streamReply(sessionId, reply, {
    history: greeting ? [...history, greeting] : history,
    question,
    drawRequested: draw.requested,
    imageRefRequested: draw.withReference,
  })
  return true
}

/** 重新生成当前路径上的回答：在原问题下新增版本，不覆盖旧回答和后续对话。 */
export const regenerateReply = (sessionId: string, messageId?: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index =
    messageId === undefined ? path.length - 1 : path.findIndex((m) => m.id === messageId)
  const question = path[index - 1]
  if (question?.role !== 'user' || path[index]?.role !== 'assistant') {
    return
  }
  const history = path.slice(0, index - 1)
  const reply = createReply()
  // v1.2.1：新分支从「该问题的父路径」起算；先把缓存切到这条新路径的底数，
  // 旧兄弟分支的增量不会被带进来，HUD 在生成期间也不会停在旧分支的终值。
  const persona = sessionPersona(sessionId)
  updateSession(sessionId, (s) =>
    affectionCacheFor({ ...appendBranch(s, question.id, [reply]), updatedAt: Date.now() }, persona)
  )
  persist(sessionId)
  void streamReply(sessionId, reply, {
    history,
    question,
    drawRequested: question.drawRequested === true,
    imageRefRequested: question.imageRefRequested === true,
  })
}

/** 编辑提问后新增同父版本，保留原文件；旧问题的所有回答与后续对话仍可切回。 */
export const editMessage = (sessionId: string, messageId: string, content: string): boolean => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return false
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return false
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const previous = path[index]
  const draw = extractDrawPicMarker(content)
  const trimmed = draw.text.trim()
  if (previous?.role !== 'user' || (!trimmed && previous.files.length === 0 && !draw.requested)) {
    return false
  }
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: draw.requested
      ? trimmed || translate('drawPicOnlyPrompt')
      : trimmed,
    files: previous.files,
    createdAt: Date.now(),
    ...(draw.requested
      ? { drawRequested: true, ...(draw.withReference ? { imageRefRequested: true } : {}) }
      : {}),
  }
  const reply = createReply()
  const persona = sessionPersona(sessionId)
  updateSession(sessionId, (s) =>
    affectionCacheFor(
      { ...appendBranch(s, path[index - 1]?.id ?? null, [question, reply]), updatedAt: Date.now() },
      persona
    )
  )
  persist(sessionId)
  void streamReply(sessionId, reply, {
    history: path.slice(0, index),
    question,
    drawRequested: draw.requested,
    imageRefRequested: draw.withReference,
  })
  return true
}

export const selectMessageVersion = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  if (getStreamController(sessionId)) {
    return
  }
  // 切版本必须同步把 gal.affection 缓存换成新路径的终值；否则 HUD/下一轮 prompt
  // 还是旧分支的值，只有曲线跟着路径变（用户报告的「曲线和数值对不上」）。
  const persona = sessionPersona(sessionId)
  updateSession(sessionId, (session) =>
    affectionCacheFor(selectVersion(session, messageId), persona)
  )
  persist(sessionId)
}

/** 继续最后一条未完成的回答：保留原消息与开关，仅将新流的内容追加到原块之后。 */
export const continueReply = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const question = path.at(-2)
  const previous = path.at(-1)
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.id !== messageId ||
    !canContinueReply(previous)
  ) {
    return
  }
  const { thinking, search } = useSettings.getState()
  // 续写基线：续写前已有正文的长度。settleGalMemory 按本次新增部分累计注入计数
  //（按全文累计会把原文再算一遍，memInjectEvery 阈值被提前灌满）
  const baseLen = sanitizeGalText(
    previous.blocks
      .filter((block) => block.type === 'text')
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('')
  ).text.length
  const reply: AssistantMessage = {
    ...previous,
    // 未记录请求配置的回复，续写时使用默认模型和当前开关。
    model: previous.model ?? MODEL,
    thinking: previous.thinking ?? thinking,
    search: previous.search ?? search,
    status: 'pending',
    stopReason: undefined,
    stopDetails: undefined,
    error: undefined,
    // v1.2.1：保留上一段的好感度结算戳。续写只追加新段，新的增量要以旧戳为底数，
    // 并在结算时只解析「新增文本」里的标签；清掉戳会让旧段标签被二次累计。
  }
  updateReply(sessionId, reply)
  updateSession(sessionId, (s) => ({ ...s, updatedAt: Date.now() }))
  persist(sessionId)
  void streamReply(sessionId, reply, {
    history: path.slice(0, -2),
    question,
    prefix: previous,
    baseLen,
    // 续写不注入工具，但收尾的标签结算仍可能生图；参考图开关按同一提问延续
    imageRefRequested: question.imageRefRequested === true,
  })
}

/** 附件补传失败后重试：保留原回答位置，重新补传并请求 */
export const retryUpload = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const question = path[index - 1]
  const previous = path[index]
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.error?.kind !== 'upload'
  ) {
    return
  }
  const reply: AssistantMessage = { ...previous, status: 'pending', error: undefined }
  updateReply(sessionId, reply)
  persist(sessionId)
  void streamReply(sessionId, reply, {
    history: path.slice(0, index - 1),
    question,
    drawRequested: question.drawRequested === true,
    imageRefRequested: question.imageRefRequested === true,
  })
}

type Request = {
  history: Message[]
  question: UserMessage
  /** v1.2.2：本回合用户主动要求画图（[draw_pic]/按钮），强制工具或标签生图 */
  drawRequested?: boolean
  /** v1.2.3：本回合用户明确要参考图（PIC 模式开关/[draw_pic_ref]）；默认关闭 */
  imageRefRequested?: boolean
  prefix?: AssistantMessage
  /** 续写场景：续写前已有正文的清洗长度（记忆注入计数只按新增部分累计） */
  baseLen?: number
}

/** 把补传得到的 serverId 写回会话里所有引用同一附件的消息（编辑、重新生成会共用附件） */
const saveServerIds = (sessionId: string, serverIds: Map<string, string>) => {
  if (serverIds.size === 0) {
    return
  }
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.role === 'user' && message.files.some((file) => serverIds.has(file.id))
        ? {
            ...message,
            files: message.files.map((file) =>
              serverIds.has(file.id) ? { ...file, serverId: serverIds.get(file.id) ?? null } : file
            ),
          }
        : message
    ),
  }))
  persist(sessionId)
}

/**
 * 附件的服务端 id：已有直接用；正在上传的等待同一任务；否则读取本地原件补传。
 * 本地也没有原件（导入的文档附件只有元数据）时返回 null，该附件只展示、不进入请求。
 */
const ensureServerId = async (apiKey: string, file: FileAttachment): Promise<string | null> => {
  if (file.serverId) {
    return file.serverId
  }
  const task = useUploads.getState().tasks[file.id]
  if (task?.status === 'done') {
    return task.serverId
  }
  const blob = await db.loadFile(file.id)
  if (!blob) {
    return null
  }
  return uploadAttachment(apiKey, file.id, blob, file.name, file.isImage)
}

/** 用会话里的最新消息替换请求快照：重传前会重置附件的 serverId，快照必须跟着更新 */
const refreshRequest = (sessionId: string, request: Request): Request => {
  const session = getSession(sessionId)
  if (!session) {
    return request
  }
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const pick = <T extends Message>(message: T): T =>
    (byId.get(message.id) as T | undefined) ?? message
  return {
    history: request.history.map(pick),
    question: pick(request.question),
    prefix: request.prefix,
  }
}

/**
 * 发送前补齐附件的 serverId。
 * - 本轮提问的附件并行补齐，任一失败则整体失败，已成功的照常写回，重试时复用成功结果；
 * - 历史轮次（仅进入上下文的）中没有 serverId 的附件，多为导入的图片：从最新的消息往前逐张补传，
 *   失败静默跳过，该附件不进入本次请求，下次发送时再试。
 */
const prepareFiles = async (sessionId: string, request: Request, signal: AbortSignal) => {
  const epoch = historyEpoch
  // 服务端判定 file_id 失效时会清掉会话里的 serverId，先用最新消息替换请求快照，
  // 否则快照里仍是旧 id，补传会直接复用它。
  request = refreshRequest(sessionId, request)
  const apiKey = useSettings.getState().apiKey ?? ''
  const serverIds = new Map<string, string>()
  // 停止生成立即生效；上传本身不取消（输入框与其他消息可能共用同一任务），完成后照常写回 serverId
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
  const uploads = Promise.allSettled(
    request.question.files.map(async (file) => {
      const serverId = await ensureServerId(apiKey, file)
      if (serverId) {
        serverIds.set(file.id, serverId)
      }
    })
  )
  void uploads.then(() => {
    if (epoch === historyEpoch) {
      saveServerIds(sessionId, serverIds)
    }
  })
  const results = await Promise.race([uploads, aborted])
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    throw failed.reason
  }

  const pending = new Map<string, FileAttachment>()
  for (const [user] of getContextRounds(request.history).toReversed()) {
    for (const file of user.files) {
      if (!file.serverId && !serverIds.has(file.id) && !pending.has(file.id)) {
        pending.set(file.id, file)
      }
    }
  }
  for (const file of pending.values()) {
    signal.throwIfAborted()
    try {
      const serverId = await Promise.race([ensureServerId(apiKey, file), aborted])
      if (serverId) {
        serverIds.set(file.id, serverId)
        saveServerIds(sessionId, new Map([[file.id, serverId]]))
      }
    } catch {
      signal.throwIfAborted()
    }
  }

  // 用补齐后的会话重新取历史与提问，保证请求里都是 serverId
  const session = getSession(sessionId)
  const resolve = <T extends Message>(message: T): T =>
    (session?.messages.find((m) => m.id === message.id) as T | undefined) ?? message
  return {
    history: request.history.map(resolve),
    question: resolve(request.question),
    prefix: request.prefix,
  }
}

/** 本次请求实际会用到的服务端 file_id */
const collectServerFileIds = (request: Request): Set<string> => {
  const ids = new Set<string>()
  const add = (files: FileAttachment[]) => {
    for (const file of files) {
      if (file.serverId) {
        ids.add(file.serverId)
      }
    }
  }
  add(request.question.files)
  for (const [user] of getContextRounds(request.history)) {
    add(user.files)
  }
  return ids
}

/**
 * 服务端判定 file_id 失效时，清掉对应附件的 serverId 并丢弃旧的上传任务，
 * 下一次补齐会重新读取本地原件上传。报错里点名了 file_id 就只重置这些，
 * 没点名（如 invalid file_id）则重置本次请求用到的全部附件。
 */
const reuploadInvalidatedFiles = (sessionId: string, request: Request, error: unknown): boolean => {
  if (!(error instanceof ApiError) || !getFileErrorCode(error)) {
    return false
  }
  const mentioned = extractFileIds(error.message)
  // 重试时原始快照里还是上一轮已被清掉的 serverId，先换成会话里的最新消息
  const targets =
    mentioned.length > 0
      ? new Set(mentioned)
      : collectServerFileIds(refreshRequest(sessionId, request))
  const session = getSession(sessionId)
  if (targets.size === 0 || !session) {
    return false
  }
  const localIds: string[] = []
  const messages = session.messages.map((message) => {
    if (message.role !== 'user') {
      return message
    }
    let changed = false
    const files = message.files.map((file) => {
      if (!file.serverId || !targets.has(file.serverId)) {
        return file
      }
      localIds.push(file.id)
      changed = true
      return { ...file, serverId: null }
    })
    return changed ? { ...message, files } : message
  })
  if (localIds.length === 0) {
    return false
  }
  updateSession(sessionId, (current) => ({ ...current, messages }))
  // 上传任务里可能还留着同一个失效的 serverId，清掉后 ensureServerId 才会重新上传
  localIds.forEach(cancelUpload)
  persist(sessionId)
  return true
}

/** 重传前的退避等待；停止生成时立即返回，由调用方按已停止收尾 */
const waitForRetry = (attempt: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    function onAbort() {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      FILE_RETRY_BASE_DELAY * 2 ** attempt
    )
    signal.addEventListener('abort', onAbort, { once: true })
  })

/**
 * 本轮回答缺哪些必出协议标签（标签缺失自动重发的判据；v0.2.3 扩展记忆暗号）：
 * - 有正文才算；空回答交给错误/停止路径处理，不重发
 * - 表情标签：解析结果为空就算缺（人设演出语境下每轮都必须有）
 * - 好感度标签：仅人设开启好感度时要求
 * - 记忆暗号：仅用户消息带 [memo] 强制标记时要求（协议承诺「含 [memo] 必写
 *   memory:save」），且至少一条 save（del 不算完成强制记录）
 * 用 sanitizeGalText 统一口径（先剥生图块、再提取表情/好感度/记忆），与结算逻辑一致；
 * 解析侧已做变体容错（全角括号/冒号/裸数字增量），这里只看最终是否解析到标签。
 */
type MissingTagKind = 'emotion' | 'affection' | 'memory'
const inspectMissingFormatTags = (
  persona: Persona,
  reply: AssistantMessage,
  options: { memoryRequired?: boolean } = {}
): MissingTagKind[] => {
  const missing: MissingTagKind[] = []
  const text = reply.blocks
    .filter((block) => block.type === 'text')
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('')
  if (!text.trim()) {
    return missing
  }
  const parsed = sanitizeGalText(text)
  if (parsed.emotions.length === 0) {
    missing.push('emotion')
  }
  if (persona.affectionEnabled && !parsed.affection.found && parsed.affection.current === null) {
    missing.push('affection')
  }
  if (
    options.memoryRequired &&
    !parsed.memory.actions.some((action) => action.action === 'save')
  ) {
    missing.push('memory')
  }
  return missing
}

/**
 * 回合结束后的好感度结算（视图无关，无论当前在哪个界面都执行）：
 * 新增量格式（[affection+X]，current=null）按「该消息父路径的当前值+增量」累计，
 * 下限 -100、不设上限（超过 100 后爱心升级）；旧绝对值格式仍按 C 校准。
 *
 * v1.2.1 分支修复：
 * - 底数不再读 session.gal.affection（全局标量会被兄弟分支污染），而是
 *   affectionBeforeMessage(session, reply.id) 沿父链重算；
 * - regenerate 的两个版本共用同一父路径 → 各算各的，互不叠加；
 * - 结算后把 gal.affection 刷成「当前可见路径」的终值，切分支/显示/prompt 一致；
 * - 续写（options.prefix）保留旧戳作底数、只解析新追加文本里的标签，
 *   并用 galAffectionLocked 标记（曲线按绝对值读，避免旧段标签被重算）。
 * 原版 UI 纯净模式（galgameView=false）跳过——模型没被教过协议，不该被结算。
 */
const settleGalAffection = (
  sessionId: string,
  reply: AssistantMessage,
  options: { prefix?: AssistantMessage } = {}
) => {
  if (!useSettings.getState().galgameView) {
    return // 原版 UI 纯净模式：完全不介入 Gal 体系
  }
  const session = getSession(sessionId)
  if (!session) {
    return
  }
  // 会话绑定人设：按本线钉死的角色结算，全局切换不影响旧线
  const persona = sessionPersona(sessionId)
  if (!persona?.affectionEnabled) {
    return
  }
  const continuation = options.prefix !== undefined
  // v0.1.11 幂等守卫：普通回合已结算过就不再累计；续写是同一消息的追加段，允许再结算
  if (reply.galAffection !== undefined && !continuation) {
    return
  }
  const fullText = assistantTextOf(reply)
  const prefixText = options.prefix ? assistantTextOf(options.prefix) : ''
  // 只有正文确实以续写前缀开头时才只解析新增段；前缀对不上（异常流/旧数据）
  // 退回全文解析 + 父路径底数，宁可少算也不在旧标签上二次累计。
  const continuationText =
    continuation && prefixText.length > 0 && fullText.startsWith(prefixText)
      ? fullText.slice(prefixText.length)
      : fullText
  const effectiveContinuation = continuation && prefixText.length > 0 && fullText.startsWith(prefixText)
  if (!continuationText.trim() && !effectiveContinuation) {
    return
  }
  const { affection } = sanitizeGalText(continuationText)
  const pathBase = affectionBeforeMessage(session, reply.id, persona)
  const previous = effectiveContinuation
    ? typeof reply.galAffection === 'number' && Number.isFinite(reply.galAffection)
      ? Math.round(reply.galAffection)
      : pathBase
    : pathBase

  const applySettledAffection = () => {
    updateSession(sessionId, (current) => {
      const messages = current.messages.map((message) =>
        message.id === reply.id
          ? {
              ...message,
              galAffection: reply.galAffection,
              ...(reply.galAffectionLocked ? { galAffectionLocked: true } : {}),
            }
          : message
      )
      const stamped = { ...current, messages }
      return {
        ...stamped,
        gal: { ...(stamped.gal ?? {}), affection: affectionOfSession(stamped, persona) },
      }
    })
  }

  // 续写没写新标签：沿用旧戳，锁死绝对值；不能因为「没新标签」把曲线该有的点丢掉
  if (!affection.found && affection.current === null) {
    if (!effectiveContinuation) {
      return
    }
    reply.galAffection = previous
    reply.galAffectionLocked = true
    applySettledAffection()
    return
  }
  const next =
    affection.current !== null && Number.isFinite(affection.current)
      ? Math.max(-100, Math.round(affection.current))
      : applyAffectionDelta(previous, affection.delta)
  // 好感度曲线数据地基：结算值盖戳到内存 reply 对象上——streamReply 的 finally 会用
  // 这个对象整体替换 store 里的消息再落盘（updateReply），戳必须盖在它身上才进库；
  // 写进 updateSession 的 messages map 会被 finally 的无字段旧对象覆盖（历史坑）。
  reply.galAffection = next
  if (effectiveContinuation) {
    reply.galAffectionLocked = true
  }
  applySettledAffection()
}

/**
 * 回合结束后的记忆结算（老插件 settleMemoryActions 全量移植，视图无关）：
 * 对回复原文跑记忆暗号解析，动作非空就入库（同名=更新，del=删除）。
 * 不受 memoryEnabled 开关控制（老插件口径：开关只控注入，结算照常）；
 * 增量注入计数按回复原文追加（含暗号标签，量级可忽略）；
 * 原版 UI 纯净模式（galgameView=false）跳过——协议没注入，暗号不该被结算。
 */
const settleGalMemory = (sessionId: string, reply: AssistantMessage, baseLen?: number) => {
  if (!useSettings.getState().galgameView) {
    return // 原版 UI 纯净模式：不累计注入计数、不结算暗号
  }
  const text = reply.blocks
    .filter((block) => block.type === 'text')
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('')
  if (!text.trim()) {
    return
  }
  // 计数用清洗后文本：生图提示词（上百字）不该算进注入节奏；暗号结算也基于
  // 清洗文本（sanitizeGalText 现在先剥生图标签再提取，标签体内误写的暗号不生效）
  const parsed = sanitizeGalText(text)
  // 续写按新增部分累计（baseLen=续写前清洗长度），非续写按全文
  addMemoryReplyChars(sessionId, baseLen ? parsed.text.slice(baseLen) : parsed.text)
  if (parsed.memory.actions.length) {
    // 记忆域跟会话绑定的人设名走（同角色跨会话共享，别的角色串不进来）。
    // v0.2.4 修复：必须传「已解析出的动作」，不能再拿 parsed.text 去二次解析——
    // 那是剥掉暗号后的正文，extractMemoryActions 永远返回空，save/del 静默丢失。
    settleMemoryActionList(parsed.memory.actions, sessionPersona(sessionId)?.name ?? '')
  }
}

/* ---------------- Gal 生图（测试版）：回合收尾结算 ---------------- */

/**
 * 舞台浮层订阅口（memoryStore 的 onMemoryNotice 同款模式：zustand 之外的事件
 * 集合，通知状态不混进库状态）：生图成功完成时广播，GalgameStage 挂载时订阅。
 */
export type GalImageNotice = { id: string; sessionId: string; at: number }
type GalImageNoticeListener = (notice: GalImageNotice) => void

const galImageNoticeListeners = new Set<GalImageNoticeListener>()

const emitGalImageNotice = (notice: GalImageNotice): void => {
  galImageNoticeListeners.forEach((listener) => {
    try {
      listener(notice)
    } catch {
      // 监听器异常不影响结算链路
    }
  })
}

/** 订阅生图完成通知；返回退订函数 */
export const onGalImageDone = (listener: GalImageNoticeListener): (() => void) => {
  galImageNoticeListeners.add(listener)
  return () => {
    galImageNoticeListeners.delete(listener)
  }
}

/** 单个 galImage 块的进度回写：从 store 里按消息 id 取最新版本再改块（生图异步
 *  期间会话可能又动过，不能拿旧快照整体覆盖），更新走 updateReply/persist 通道 */
const patchGalImageBlock = (
  sessionId: string,
  replyId: string,
  blockId: string,
  patch: Partial<GalImagePart>
) => {
  const session = getSession(sessionId)
  if (!session) {
    return
  }
  const message = session.messages.find((item) => item.id === replyId)
  if (message?.role !== 'assistant') {
    return
  }
  updateReply(sessionId, {
    ...message,
    blocks: message.blocks.map((block) =>
      block.type === 'galImage' && block.id === blockId ? { ...block, ...patch } : block
    ),
  })
  persist(sessionId)
}

/**
 * 回合结束后的生图结算（测试版，视图无关）：模型输出了成对的
 * [picture_prompt]/[picture_drawing] 标记块才触发——两块缺一整段不触发，
 * 标签原样保留在文本里（让用户看出模型写错了）。触发时：
 * 1. 两个标记块从文本块里剥掉入库（没触发不剥）；
 * 2. 追加一个 galImage 占位块（status:'generating'）；
 * 3. 拼接生图 prompt：场景描述在前、绘画提示词在后（「, 」连接，场景语义
 *    在前、画面细节在后，逗号是生图模型提示词的常规分隔符），再追加人设
 *    「立绘描述」（客户端自动拼，协议里没教模型写外貌）；
 * 4. 人设配了主立绘就先走图生图（人物一致性），失败自动降级纯文生图；
 *    没立绘直接纯文生图。
 * 拒答（stopReason==='refusal'）与用户停止不触发。
 * 多对完整标签按出现顺序各生一张（imageBlocks 数组，每对一块一请求）。
 * APK 自 v1.2.2 起可用：imageGen 的 images 协议走 CapacitorHttp 原生通道。
 * 渠道没配齐/被中途关掉/无人生图时，完整标签对仍剥掉入库（与显示层口径一致，
 * 防「图没生成、正文看不出异常」与刷新后标签原文泄漏）；半截标签保留。
 * 调用时机：streamReply 的 finally 里 updateReply/persist 之后——finally 的
 * 全量替换会把先写进 store 的生图块冲掉，必须排在它后面；此后内存 reply
 * 不再被 flush，生图的进度/成败一律走 updateReply/persist 通道才进库
 * （好感度盖戳的血泪教训同理：直接改内存对象不会落盘）。
 * 本回合的 AbortController 已随流结束，不再传 signal（流结束后的用户「停止」
 * 不该掐掉收尾的生图）；imageGen 层带 180s 兜底超时防服务端悬挂永久转圈，
 * 页面关闭导致的悬挂由重载时的 settleInterrupted 收敛为 error 块。
 */
const settleGalImage = (
  sessionId: string,
  reply: AssistantMessage,
  question?: UserMessage,
  useReferences = false
): void => {
  const settings = useSettings.getState()
  // 原版 UI 纯净模式不触发：协议没注入，模型不该被生图结算
  if (!settings.galgameView) {
    return
  }
  // 拒答回复不触发；用户停止的半截回复也不触发（标记块未必写完整）
  if (reply.stopReason === 'refusal' || reply.status !== 'done') {
    return
  }
  const text = reply.blocks
    .filter((block) => block.type === 'text')
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('')
  if (!text.trim()) {
    return
  }
  /* 完整标签对的入库剥离：显示层（hideGalImageTagsForDisplay）对完整对是照剥的，
     入库不剥会「图没生成、正文里也看不出异常」且刷新后标签原文随库泄漏——
     渠道没配齐/被中途关掉/不可用的场景同样剥（半截标签按合同保留让用户看出错） */
  const stripCompletePairs = () => {
    if (!hasBothGalImagePairs(text)) {
      return
    }
    const cleaned = reply.blocks.map((block) =>
      block.type === 'text' ? { ...block, text: stripCompleteGalImageTags(block.text) } : block
    )
    updateReply(sessionId, { ...reply, blocks: cleaned })
    persist(sessionId)
  }
  /* v1.2.2：APK 已通过 CapacitorHttp 原生通道支持 images 协议，不再一刀切禁用；
     responses 协议在 APK 上会在 generateImage 入口给出明确错误，由消息块展示。 */
  // 渠道没配齐就不结算：没注入协议时模型一般不写标签，完整对仍剥（见上）
  if (!settings.imageGenEnabled || !settings.imageGenBaseUrl.trim() || !settings.imageGenModel.trim()) {
    stripCompletePairs()
    return
  }
  const persona = sessionPersona(sessionId)
  if (!persona) {
    stripCompletePairs()
    return
  }
  // 多对按出现顺序各生一张（同回复纪念多个场景）；只取第一对会把后续对静默蒸发
  const imageRequests = extractGalImageRequests(text)
  if (imageRequests.length === 0) {
    return // 两块不齐：整段不触发，标签原样保留，模型写错让用户看得见
  }
  const blocks = reply.blocks.map((block) =>
    block.type === 'text' ? { ...block, text: stripCompleteGalImageTags(block.text) } : block
  )
  const imageBlocks: GalImagePart[] = imageRequests.map((request) => {
    const appearance = (persona.appearance ?? '').trim()
    const basePrompt = [request.prompt, request.drawing].filter(Boolean).join(', ')
    // v1.2.3：标签路径也做 appearance 去重（模型自己写了外貌时不再追加第二份）
    const composedPrompt =
      appearance && !basePrompt.includes(appearance) ? `${basePrompt}, ${appearance}` : basePrompt
    return {
      type: 'galImage',
      id: createId(),
      status: 'generating',
      prompt: composedPrompt,
    }
  })
  updateReply(sessionId, { ...reply, blocks: [...blocks, ...imageBlocks] })
  persist(sessionId)
  for (const imageBlock of imageBlocks) {
    void runGalImage(
      sessionId,
      reply.id,
      imageBlock.id,
      imageBlock.prompt ?? '',
      persona,
      settings,
      question,
      useReferences
    )
  }
}

/** 实际发生图请求：主立绘可用先走图生图（人物一致性），失败降级纯文生图。
 *  在飞期间登记 galImageRunning：流已收尾、会话不在 streaming map 里，
 *  trimSessionCache 此时驱逐会话会让 patchGalImageBlock 静默 no-op（图已入库
 *  但块永久停在「生成中」），必须在飞期间排除驱逐 */
const runGalImage = async (
  sessionId: string,
  replyId: string,
  blockId: string,
  prompt: string,
  persona: Persona,
  settings: ReturnType<typeof useSettings.getState>,
  question?: UserMessage,
  useReferences = false
) => {
  galImageRunning.add(sessionId)
  try {
    // 标签方言同样遵守用户每轮的参考图开关；关闭时传空数组（不是 undefined，
    // 否则 runGalImageInner 会走「未显式给参考图→主立绘保底」的旧分支）
    const references = question
      ? await tagImageReferences(sessionId, question, persona, useReferences).catch(() => [])
      : []
    await runGalImageInner(sessionId, replyId, blockId, prompt, persona, settings, references)
  } finally {
    galImageRunning.delete(sessionId)
  }
}

const runGalImageInner = async (
  sessionId: string,
  replyId: string,
  blockId: string,
  prompt: string,
  persona: Persona,
  settings: ReturnType<typeof useSettings.getState>,
  /** v1.2.2：工具模式传入已装配好的参考图（附件 + 差分）；不传时沿用主立绘（标签模式） */
  references?: ReferenceImageInput[],
  /** 工具轮跟随本轮 AbortController：用户点停止时不再继续画 */
  signal?: AbortSignal
): Promise<Partial<GalImagePart>> => {
  const base = {
    baseUrl: settings.imageGenBaseUrl,
    apiKey: settings.imageGenApiKey,
    model: settings.imageGenModel,
    prompt,
    size: settings.imageGenSize,
  }
  try {
    // 未显式给参考图时：主立绘 → 参考图（dataURL/http 跨域读取失败就当没有，纯文生图）
    let resolved: ReferenceImageInput[] = references ?? []
    if (references === undefined && persona.sprite.trim()) {
      const file = await spriteToFile(persona.sprite)
      if (file && file.type.startsWith('image/')) {
        resolved = [{ blob: file, mimeType: file.type || 'image/png' }]
      }
    }
    /* 渠道能力：Mosi 官方生图模型完全不收参考图。用户开了参考图也不打
       /images/edits（必 404），直接纯文生图，并在块上标注「参考图未生效」。 */
    let referenceSkipped = false
    if (resolved.length > 0 && !imageModelSupportsReferences(base.baseUrl)) {
      resolved = []
      referenceSkipped = true
    }
    let result
    if (resolved.length > 0) {
      try {
        // 图生图固定走 images 协议（/v1/images/edits multipart）；协议回退由
        // generateImage 内部按 auto 规则处理——这里显式 images 不内部换向，
        // 整体失败的降级路径统一走下面的纯文生图
        result = await generateImage({
          ...base,
          protocol: 'images',
          referenceImages: resolved,
          signal,
        })
      } catch (error) {
        // 用户主动停止：不再降级重试，直接把停止原因交给上层
        if (signal?.aborted) {
          throw error
        }
        // 降级纯文生图：按用户配置的协议路线重试一次，不带参考图
        referenceSkipped = true
        result = await generateImage({ ...base, protocol: settings.imageGenProtocol, signal })
      }
    } else {
      result = await generateImage({ ...base, protocol: settings.imageGenProtocol, signal })
    }
    await db.saveGenImage(blockId, result.blob)
    const patch: Partial<GalImagePart> = {
      status: 'done',
      revisedPrompt: result.revisedPrompt,
      fileSize: result.blob.size,
      ...(referenceSkipped ? { note: translate('galImageReferenceSkipped') } : {}),
    }
    patchGalImageBlock(sessionId, replyId, blockId, patch)
    // 舞台浮层「已生成插画」小卡：只报成功，失败在消息块里看
    emitGalImageNotice({ id: blockId, sessionId, at: Date.now() })
    return patch
  } catch (error) {
    const patch: Partial<GalImagePart> = {
      status: 'error',
      error: error instanceof Error ? error.message : String(error),
    }
    patchGalImageBlock(sessionId, replyId, blockId, patch)
    return patch
  }
}

/** 单回合最多真正执行几张工具生图：防模型连环调用烧钱；超出的调用回文字错误 */
const MAX_IMAGE_TOOL_CALLS = 2
/** 工具轮硬上限：即使参数一直非法/不消耗生图预算，也不能无限「请求→错误结果→再请求」 */
const MAX_IMAGE_TOOL_ROUNDS = 2
/** 本次运行内已被网关拒绝过 tools 的供应商：后续回合直接走标签，避免每轮 400 再降级 */
const toolRejectedProviders = new Set<string>()

type ToolCallResult = { toolUseId: string; text: string; isError: boolean }
type ToolThinking =
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'redacted_thinking'; data: string }

/**
 * 执行本轮流式响应里的 generate_image 调用（v1.2.2）：
 * - 每个调用先挂 galImage 占位块（模型/用户立刻看到「生成中」），再 await 生图；
 * - 参考图由客户端装配（用户附件 + persona 差分），模型只决定 prompt/emotion_key；
 * - 结果只回文字确认，不把图片字节回传模型；
 * - 用户停止时不再开始新的调用，但已发起的调用带 signal 取消，仍为每个 tool_use
 *   补一条 tool_result（协议要求配对，否则下一轮请求会 400）。
 * 不写 tool_use/tool 消息到会话，调用方只把结果拼进本轮临时消息。
 */
const executeImageToolCalls = async (
  sessionId: string,
  reply: AssistantMessage,
  calls: { id: string; name: string; input: unknown }[],
  persona: Persona,
  question: UserMessage,
  settings: ReturnType<typeof useSettings.getState>,
  attemptBudget: number,
  signal: AbortSignal
): Promise<{
  reply: AssistantMessage
  results: ToolCallResult[]
  images: number
  attempts: number
}> => {
  let next = reply
  let images = 0
  /** 实际发起的生图请求数（含失败）；限流按它，不能按成功张数——否则连续失败
      时模型一次响应里的 N 个调用会全部发起，双倍/多倍计费 */
  let attempts = 0
  const results: ToolCallResult[] = []
  for (let index = 0; index < calls.length; index += 1) {
    const call = calls[index]
    const remaining = attemptBudget - attempts
    if (signal.aborted) {
      results.push({ toolUseId: call.id, text: imageToolErrorText('用户已停止生成'), isError: true })
      continue
    }
    if (call.name !== 'generate_image') {
      results.push({ toolUseId: call.id, text: imageToolErrorText(`未知工具 ${call.name}`), isError: true })
      continue
    }
    if (remaining <= 0) {
      results.push({ toolUseId: call.id, text: imageToolLimitText(), isError: true })
      continue
    }
    const input = call.input && typeof call.input === 'object' ? (call.input as Record<string, unknown>) : {}
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
    if (!prompt) {
      results.push({ toolUseId: call.id, text: imageToolErrorText('模型没有给出画面描述'), isError: true })
      continue
    }
    const emotionKey = typeof input.emotion_key === 'string' ? input.emotion_key : undefined
    /* v1.2.3：工具模式让模型自己生成完整 prompt（工具描述里已给角色外貌参考），
       客户端不再追加 appearance。否则用户看到的「最终生图提示词」总带着一段
       固定后缀，像是 prompt 根本没变。标签方言仍由客户端拼外貌（兜底路径）。 */
    const composed = prompt
    const blockId = createId()
    const block: GalImagePart = {
      type: 'galImage',
      id: blockId,
      status: 'generating',
      prompt: composed,
    }
    next = { ...next, blocks: [...next.blocks, block] }
    updateReply(sessionId, next)
    persist(sessionId)
    const references = await toolImageReferences(
      sessionId,
      question,
      persona,
      emotionKey,
      question.imageRefRequested === true
    ).catch(() => [])
    attempts += 1
    const patch = await runGalImageInner(
      sessionId,
      reply.id,
      blockId,
      composed,
      persona,
      settings,
      references,
      signal
    )
    next = {
      ...next,
      blocks: next.blocks.map((item) =>
        item.type === 'galImage' && item.id === blockId ? { ...item, ...patch } : item
      ),
    }
    updateReply(sessionId, next)
    persist(sessionId)
    if (patch.status === 'done') {
      images += 1
      results.push({ toolUseId: call.id, text: imageToolSuccessText(1), isError: false })
    } else {
      results.push({
        toolUseId: call.id,
        text: imageToolErrorText(patch.error || '未知原因'),
        isError: true,
      })
    }
  }
  return { reply: next, results, images, attempts }
}

/** 把工具调用 + 结果拼成下一轮请求的临时消息（Anthropic 形状；适配器各自翻译） */
const buildToolRoundMessages = (
  passText: string,
  calls: { id: string; name: string; input: unknown }[],
  results: ToolCallResult[],
  passThinking: ToolThinking[] = []
): MessageParam[] => {
  const assistantBlocks: NonNullable<Extract<MessageParam, { role: 'assistant' }>['content']> = [
    ...passThinking.map((block) =>
      block.type === 'thinking'
        ? { type: 'thinking' as const, thinking: block.thinking, signature: block.signature }
        : { type: 'redacted_thinking' as const, data: block.data }
    ),
    ...(passText.trim() ? [{ type: 'text' as const, text: passText }] : []),
    ...calls.map((call) => ({
      type: 'tool_use' as const,
      id: call.id,
      name: call.name,
      input: call.input && typeof call.input === 'object' ? (call.input as Record<string, unknown>) : {},
    })),
  ]
  const resultBlocks: ToolResultBlockParam[] = results.map((result) => ({
    type: 'tool_result',
    tool_use_id: result.toolUseId,
    content: result.text,
    ...(result.isError ? { is_error: true } : {}),
  }))
  return [
    { role: 'assistant', content: assistantBlocks },
    { role: 'user', content: resultBlocks },
  ]
}

/**
 * 请求并消费流：先补齐附件的 serverId，再发请求；流式增量按动画帧刷新内存，完成、失败或停止后落盘。
 * 补传失败时回复记为 upload 错误，可重试。
 * 服务端判定 file_id 失效时重新补传后重发，退避重试且次数有上限，超过则按原始报错收尾。
 *
 * v1.2.2：工具生图在单次请求内部循环——模型出 tool_calls → 执行 → 追加
 * tool_result → 再请求（最多 MAX_IMAGE_TOOL_CALLS 张），最终落盘只保留一条
 * 扁平化的 assistant 消息（正文 + galImage 块），历史里永远没有 tool 消息。
 */
const streamReply = async (sessionId: string, initial: AssistantMessage, request: Request) => {
  const controller = new AbortController()
  if (!getSession(sessionId)?.title) {
    titleRequests.add(controller)
  }
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
  let reply = initial
  let frame = 0
  /** 后台标签页的攒批定时器：切到别的软件/页面时不能每个 chunk 都同步 flush */
  let hiddenTimer = 0
  const flush = () => {
    cancelAnimationFrame(frame)
    frame = 0
    if (hiddenTimer) {
      window.clearTimeout(hiddenTimer)
      hiddenTimer = 0
    }
    updateReply(sessionId, reply)
  }
  /* v0.2.5 性能修复（用户实测「切到别的软件后回来容易卡死/无响应」）：
     后台标签页 rAF 暂停，原实现改成每个 SSE chunk 同步 flush —— 一次回复几十上百个
     chunk，每个都 setState → React 渲染 → 舞台 DOM 更新，切走期间等于把整条回复攒着
     渲染一遍，回来时主线程被淹没。现在后台每 400ms 才刷一次；重新可见立刻补一帧。 */
  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      flush()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  streamFlushes.set(sessionId, flush)
  /** 预搜结果缓存：附件失效重发时按 query 复用，不二次搜索 */
  let searchMemo: {
    query: string
    execution: SearchExecution | undefined
    context: string | null
  } | null = null
  /** 合成来源块只种子一次；reply 跨重发尝试持有同一份 blocks */
  let sourceBlocksSeeded = false
  /** 监控台当前请求的公共信息与起点；附件失效重发时按次覆盖 */
  let monitorBase: {
    kind: 'chat'
    provider: string
    model: string
    endpoint: string
    detail?: string
  } | null = null
  let monitorStartedAt = 0
  /** 增量注入计数只按消息计一次：附件失效重发/重试不重复累计用户原话字数 */
  let memoryTurnCounted = false
  /** 记忆清单注入只算一次：附件失效 / 标签缺失重发都不重复走挑选与访问权重累计 */
  let memoryInjection: { block?: string } | null = null
  /** 标签缺失自动重发已用次数（v0.2.1） */
  let formatRetries = 0
  /** 本轮是否真的附上了主立绘（内联图片；监控台 detail 里可见，方便核对 bug2） */
  let inlineSpriteAttached = false
  /* v1.2.2 生图方言/工具循环状态（跨附件重试、标签兜底共享） */
  let imageDialect: 'tool' | 'tag' | 'none' = 'none'
  let imageDialectChosen = false
  let toolRounds = 0
  let toolCallsEver = 0
  /** 已执行的工具轮数（与生图张数无关的硬上限，防坏参数无限循环） */
  let toolRoundCount = 0
  /** 本回合真正发起的生图请求数（跨工具轮累计，上限 MAX_IMAGE_TOOL_CALLS） */
  let imageAttempts = 0
  let imageBlocksCreated = false
  let activeProviderId = ''
  let toolFallbackUsed = false
  let toolChoiceDropped = false
  let toolMessages: MessageParam[] = []
  /** 最近一轮 stream 开始前的块数：降级时只清本轮正文，保留此前图片/续写前文 */
  let lastPassStart = 0

  try {
    for (let attempt = 0; ; attempt += 1) {
      /** 附件补齐前出错属于上传失败，请求还没有发出 */
      let preparing = true
      let receivedContent = false
      try {
        const prepared = await prepareFiles(sessionId, request, controller.signal)
        preparing = false
        /* v0.2.3：用户这轮是否带了强制记录标记 [memo]（全角 ［memo］ 也算）——
           记忆自检块的强制行、缺记忆暗号的自动重发、审计里的「memo 强制」都看它 */
        const questionHasMemo = hasMemoMarker(prepared.question.content)
        const settings = useSettings.getState()
        // 本轮请求的真实时刻：latest_reminder、system 时间块、检索上下文共用同一份，
        // 避免同一次请求里出现两个互相矛盾的「今天」；设置里关掉「上传当前日期」后整条禁用。
        // v1.0.1：搜索回合强制带日期——模型不知道「今天」就只能按训练截止日判新旧，
        // 联网搜出来的全是旧闻（用户实测「只能搜到三个月前」）；日期开关只约束普通回合，
        // 本轮声明了搜索（initial.search）就与开关取或，一律上传
        const requestNow = new Date()
        const withDate = settings.sendCurrentDate || !!initial.search
        // 附件就绪后获取本轮信息；续写沿用原回答快照，重新生成的快照独立保存。
        const latestReminder = !withDate
          ? undefined
          : prepared.prefix
            ? prepared.prefix.latestReminder
            : createLatestReminder(settings, requestNow)
        reply = { ...reply, latestReminder }
        updateReply(sessionId, reply)
        persist(sessionId)
        let messages = toRequestMessages(
          prepared.history,
          prepared.question,
          prepared.prefix,
          initial.thinking ?? false,
          latestReminder
        )
        if (!withDate) {
          // 历史里存过 latest_reminder 的会话也要剥离，不能只在新建时关掉
          messages = messages.filter((message) => message.role !== 'latest_reminder')
        }
        const provider = resolveTextProvider(settings)
        activeProviderId = provider.id
        // 会话绑定人设（v1.0.1）：注入、记忆域、结算全按本线钉死的角色走
        if (!usePersonaStore.getState().ready) {
          await initPersonas()
        }
        const persona = sessionPersona(sessionId)
        /* 原版 UI 纯净模式（galgameView=false）：原版聊天界面完全不介入 Gal 体系——
           人设 prompt、表情/好感度/记忆协议、格式自检全部不注入，模型没被教过协议
           就不该被结算（settleGalAffection/settleGalMemory 同样跳过，见函数内门控）。
           注意口径：galgameView 开但无人设的现有行为不变（仍是本变量为 undefined），
           这里只是把「原版界面」也并入同一扇门。 */
        const galPersona = settings.galgameView ? persona : undefined
        // v1.2.1：当前值按可见路径现算（分支切换/旧数据都自愈），不再读全局缓存
        const activeSession = getSession(sessionId)
        const affection =
          activeSession && persona
            ? affectionOfSession(activeSession, persona)
            : (persona?.affectionInitial ?? 0)
        /* 新剧情首条消息附当前人设主立绘（v0.2.1，用户拍板：所有供应商都要发，不限制模型）：
           - DeepSeek 官方（kind='deepseek'）：attachPersonaSpriteToDraft 把立绘当草稿附件
             走 Files API（file_id 引用，仅此路由保留，见该函数 v1.1.2 注释）；
           - 其他供应商（openai/anthropic）：没有可用的文件引用语法，这里把图内联成 base64
             图片块塞进本轮提问（openai 适配器对后续轮次的 file 块也会在请求期转回 base64）。
           只在开局首轮（历史里还没有 user 消息、也不是续写）发一次，不占会话附件库。
           开关是设置里「首次对话上传角色立绘」（uploadSpriteOnFirst，默认开）。 */
        if (
          settings.galgameView &&
          persona?.sprite.trim() &&
          settings.uploadSpriteOnFirst &&
          // v0.2.3：Anthropic 兼容供应商同样把立绘内联成 base64 图片块（多数 clone 支持
          // image block；不支持的会被 400 拒绝，见各适配器的降级说明）。
          // v1.1.2：Files 路由只归 kind='deepseek'（见 attachPersonaSpriteToDraft），
          // 这里门控只剩 openai/anthropic——走到这的一律内联 base64，避免同一张立绘
          // 双份进请求（openai 适配器对历史里的 file 块会在请求期转回 base64）
          (provider.kind === 'openai' || provider.kind === 'anthropic') &&
          !prepared.prefix &&
          !prepared.history.some((message) => message.role === 'user')
        ) {
          const withSprite = await appendSpriteImage(messages, persona.sprite)
          if (withSprite !== messages) {
            messages = withSprite
            inlineSpriteAttached = true
          }
        }
        /* 权重记忆（老插件 preview.5 全量移植）：
           - 用户原话字数只按消息计一次（重试/重发不重复累计）；
           - 注入节奏：会话首条必注入；之后累计聊满 memInjectEvery 字（0=关）
             重新注入一轮最新挑选的记忆块（galMemoryInjection 内部归零计数并
             写回访问权重）；注入块挂在 system prompt 末尾（见 buildSystemPrompt）；
           - 人设关闭时记忆不注入也不累计（老插件记忆挂在人设/角色域上）；
             原版 UI 纯净模式下同样不注入不累计（galPersona 为 undefined） */
        if (!memoryTurnCounted && galPersona) {
          memoryTurnCounted = true
          // 按消息 id 去重：重新生成/续写/重试各自起新流，同一句用户原话只计一次
          addMemoryTurnChars(sessionId, prepared.question.id, prepared.question.content.length)
        }
        let memoryBlock: string | undefined
        let memoryProtocol: string | undefined
        let imageProtocol: string | undefined
        let imageToolDefinition: ReturnType<typeof buildImageToolDefinition> | undefined
        let useImageTools = false
        let forceImageTool = false
        if (galPersona) {
          // 自锁修复（老插件 0.8 语义，v0.1.11 接正）：协议块【每回合】都在——
          // 开关开启即拼，让模型始终看得懂 [memory:save]/[memo] 暗号；此前协议
          // 跟着节奏走，非注入回合模型不知道 memo 是什么、暗号永远不写
          if (settings.memoryEnabled) {
            memoryProtocol = resolvePrompt('memoryProtocol', memoryProtocolPrompt())
          }
          /* v1.2.2 生图触发：
             - 渠道齐备 + （用户 [draw_pic]/按钮 或 设置允许模型自主）才注入；
             - 方言 auto=供应商支持 tools 就用工具，否则标签；tool=只用工具（不支持时降级标签）；
             - 工具模式绝不注入标签格式教学（两套指令同时给，模型会绕过工具直接吐标签）；
             - 用户强制画图时工具加 tool_choice；标签模式追加「必须出完整标记块」硬指令。 */
          const imageReady =
            settings.imageGenEnabled &&
            settings.imageGenBaseUrl.trim() !== '' &&
            settings.imageGenModel.trim() !== ''
          /* 续写（prefix）不注入生图工具/标签：续写消息本身已包含前文与图片，
             再让模型中途起意会让临时 assistant(tool_use) 紧跟在 prefill assistant 后，
             部分严格网关会以 roles 不交替 400。 */
          const wantImage =
            imageReady &&
            !request.prefix &&
            (request.drawRequested === true || settings.imageAutoGenerate)
          if (wantImage && !imageDialectChosen) {
            imageDialectChosen = true
            imageDialect =
              settings.imageToolMode === 'tag' ||
              !supportsToolCalls(provider) ||
              toolRejectedProviders.has(provider.id)
                ? 'tag'
                : 'tool'
          }
          if (wantImage && imageDialect === 'tool') {
            useImageTools = true
            imageToolDefinition = buildImageToolDefinition(galPersona)
            imageProtocol = `${resolvePrompt('galImageToolPrompt', GAL_IMAGE_TOOL_PROMPT)}\n${GAL_IMAGE_TOOL_NOTE}`
            if (request.drawRequested === true) {
              imageProtocol = `${imageProtocol}\n${GAL_IMAGE_FORCED_TOOL_NOTE}`
            }
            forceImageTool = request.drawRequested === true && !toolChoiceDropped
          } else if (wantImage && imageDialect === 'tag') {
            imageProtocol = galImageProtocolPrompt()
            if (request.drawRequested === true) {
              imageProtocol = `${imageProtocol}\n${GAL_IMAGE_FORCED_TAG_NOTE}`
            }
          }
          if (memoryInjection === null) {
            // 只在本次回合的第一次请求里挑选记忆：附件失效 / 标签缺失重发不重复累计访问权重
            const injection = galMemoryInjection(
              sessionId,
              prepared.question.content,
              galPersona.name,
              !prepared.history.some((m) => m.role === 'user')
            )
            memoryInjection = { block: injection?.list }
          }
          if (memoryInjection.block) {
            memoryBlock = memoryInjection.block
          }
        }
        /* 网页搜索：原生路线只声明执行方式；预搜路线先取命中注入提问，来源块种子进回复供两端展示 */
        let searchExecution: SearchExecution | undefined
        if (initial.search) {
          const query = prepared.question.content.trim()
          if (searchMemo && searchMemo.query === query) {
            // 附件失效重发：复用首次检索结果，不再二次搜索
            if (searchMemo.context) {
              messages = injectSearchContext(messages, searchMemo.context)
            }
            searchExecution = searchMemo.execution
          } else {
            const route = resolveSearchRoute(settings.searchEngine, provider, {
              deepseekKey: settings.apiKey ?? '',
              baiduKey: settings.baiduKey,
            })
            searchExecution =
              route === 'deepseek-native'
                ? 'deepseek-native'
                : route === 'openrouter'
                  ? 'openrouter'
                  : route === 'deepseek-proxy' || route === 'baidu' || route === 'none'
                    ? 'external'
                    : undefined
            let context: string | null = null
            if (route === 'none' && query) {
              // 路线不可用（引擎没配对应 Key 等）显式声明「本轮没检索」，而不是
              // 静默降级成普通回复——用户开着搜索却拿不到来源、也无失败说明；
              // 'external' 让 service.ts 不再误声明官方 web_search 工具
              const routeFailure = '搜索路线不可用（当前搜索引擎未配置对应 Key）'
              context = buildSearchFailureContext(routeFailure, requestNow, withDate)
              messages = injectSearchContext(messages, context)
              // 来源条种失败标记块，与检索失败路径同一观感
              if (!sourceBlocksSeeded) {
                reply = { ...reply, blocks: [...buildSourceBlocks(query, [], routeFailure), ...reply.blocks] }
                sourceBlocksSeeded = true
                updateReply(sessionId, reply)
              }
            } else if ((route === 'deepseek-proxy' || route === 'baidu') && query) {
              let hits: SearchHit[] = []
              let failure: string | undefined
              try {
                const outcome =
                  route === 'baidu'
                    ? await searchViaBaidu(settings.baiduKey, query, controller.signal)
                    : await searchViaDeepseek(
                        settings.apiKey ?? '',
                        query,
                        controller.signal,
                        requestNow,
                        withDate
                      )
                hits = outcome.hits
              } catch (error) {
                if (controller.signal.aborted) {
                  throw error
                }
                // 检索失败不拦回复：来源条给出失败标记，上下文里声明本轮没搜到
                failure = describeSearchError(error, route)
              }
              if (hits.length > 0) {
                context = buildSearchContext(hits, requestNow, withDate)
                messages = injectSearchContext(messages, context)
              } else if (failure) {
                context = buildSearchFailureContext(failure, requestNow, withDate)
                messages = injectSearchContext(messages, context)
              }
              if (context && !sourceBlocksSeeded) {
                reply = { ...reply, blocks: [...buildSourceBlocks(query, hits, failure), ...reply.blocks] }
                sourceBlocksSeeded = true
                updateReply(sessionId, reply)
              }
            }
            searchMemo = { query, execution: searchExecution, context }
          }
        }
        /* v0.1.13：标签漏写兜底——格式自检贴在本轮用户消息末尾（仅请求副本）。
           只有启用人设（演出语境）时追加；好感度协议关掉时只要求表情标签；
           原版 UI 纯净模式不追加（galPersona 为 undefined，模型没被教过协议） */
        if (galPersona) {
          messages = appendGalFormatReminder(messages, buildFormatReminder(!!galPersona.affectionEnabled))
          /* v0.2.3 记忆自检（与格式自检同款双通道的「每轮 user 末尾」这一道）：
             记忆协议只在 system 中段，弱模型整轮想不起要记（用户实测非 DeepSeek
             模型从不写 [memory:save]/[memory:del]）。带 [memo] 时再追加强制行；
             memoryProtocol 未注入（记忆开关关/原版 UI）时不追加，不教没开的协议。 */
          if (memoryProtocol) {
            messages = appendGalFormatReminder(messages, buildMemoryReminder(questionHasMemo))
          }
          /* 标签缺失自动重发：把「请按照格式回复：」贴在本轮用户原话前面，
             只改请求副本（不写库、不上屏），重发请求的 history 与前缀都不变 */
          if (formatRetries > 0) {
            messages = prefixLastUserMessage(messages, FORMAT_RETRY_PREFIX)
          }
        }
        /* 监控台（v0.1.8）：模型请求埋点——供应商/模型/端点/开关标志/耗时/用量。
           附件失效重发会重跑本循环，每次真实的线上请求各记一条 */
        monitorBase = {
          kind: 'chat',
          provider: provider.name || provider.id,
          model:
            provider.kind === 'openai' || provider.kind === 'anthropic'
              ? provider.model || (initial.model ?? MODEL)
              : provider.kind === 'deepseek'
                ? (initial.model ?? MODEL)
                : 'demo',
          endpoint:
            provider.kind === 'deepseek'
              ? 'api.deepseek.com/anthropic/v1/messages'
              : provider.kind === 'openai'
                ? `${provider.baseUrl.replace(/^https?:\/\//, '').replace(/\/$/, '')}/chat/completions`
                : provider.kind === 'anthropic'
                  ? anthropicMessagesUrl(provider.baseUrl).replace(/^https?:\/\//, '')
                  : '本地演示流',
          detail:
            [
              initial.thinking ? '深度思考' : null,
              initial.search ? `搜索·${searchExecution ?? '原生'}` : null,
              // 首话主立绘（bug2）：内联图片或 DeepSeek Files API 草稿附件，二者都算
              inlineSpriteAttached ||
              prepared.question.files.some((file) => file.name.startsWith(SPRITE_FILE_PREFIX))
                ? '首话立绘'
                : null,
              titleRequests.has(controller) ? '顺带起标题' : null,
            ]
              .filter(Boolean)
              .join(' · ') || undefined,
        }
        monitorStartedAt = Date.now()
        /* v1.1.2：「你的形象」块的注入判据——本轮上下文里真的带着立绘才算数：
           - inlineSpriteAttached：首话内联 base64 立绘（openai/anthropic 路线）；
           - 本次提问或进入上下文的历史里带 character-sprite 附件（DeepSeek Files 路线，
             立绘是真实附件、每轮都在请求里）。
           立绘不在场的轮次不注入（说了模型也看不到图，白占上下文还可能误导）。 */
        const spriteInContext =
          inlineSpriteAttached ||
          prepared.question.files.some((file) => file.name.startsWith(SPRITE_FILE_PREFIX)) ||
          prepared.history.some(
            (message) =>
              message.role === 'user' &&
              message.files.some((file) => file.name.startsWith(SPRITE_FILE_PREFIX))
          )
        const systemPrompt = buildSystemPrompt(galPersona, affection, memoryBlock, memoryProtocol, {
          userName: settings.userName,
          // v1.1.0：角色生日当天注入生日块——与 currentTime 同源时钟（requestNow），
          // 同一次请求里不会出现两个互相矛盾的「今天」；未设置或非当天不注入
          birthday:
            galPersona?.birthday && isBirthdayToday(galPersona.birthday, requestNow)
              ? birthdayPromptFor(galPersona.name, settings.userName)
              : undefined,
          // v1.1.2：形象块——立绘在场且启用 Gal 人设时注入，插在生日块之后、表情协议之前
          spriteNote: galPersona && spriteInContext ? spriteSelfNote() : undefined,
          // 全供应商统一的「今天」：OpenAI 兼容路线拿不到 latest_reminder，
          // 只靠它模型会把训练截止日当成今天（搜什么都是几个月前的旧闻）；
          // 设置里关掉「上传当前日期」后不注入，检索块也换成无日期版本
          currentTime: withDate ? createCurrentTimeBlock(settings, requestNow) : undefined,
          search: searchExecution ? buildSearchPrompt(requestNow, withDate) : undefined,
          // 生图协议块（测试版）：生图渠道启用时注入，人设协议区追加
          imageProtocol,
        })
        /* 提示词落盘（v0.2.1）：把这一轮真正发出去的 system prompt 与消息存一份到本机，
           供监控台核对标签要求是否真发出（用户反馈「模型死活不写标签」，先能复查再谈修）。
           内部全静默、不 await，绝不影响请求时序；附件失效/标签缺失重发各记一条真实请求。 */
        void recordPromptAudit({
          provider: provider.name || provider.id,
          model: monitorBase.model,
          system: systemPrompt,
          messages,
          tagsExpected: {
            emotion: !!galPersona,
            affection: !!galPersona?.affectionEnabled,
            // v0.2.3：记忆协议是否真注入 + 本轮用户是否带了 [memo] 强制标记，
            // 面板据此显示「记忆要求已发出 / 缺少记忆要求」，回答「提示词没落实？」的疑问
            memory: !!memoryProtocol,
            memoRequested: questionHasMemo,
          },
        })
        /* 工具轮的消息只在本次请求内存在：base messages（含本轮提问/附件/搜索）
           + 已经发生的 assistant(tool_calls)+user(tool_result) 对。落盘时只保留
           正文与 galImage 块，历史重放永远不含 tool_calls——这是整条链路最重要
           的约束（编辑/切分支/删除造成工具对残缺会让服务端直接 400）。 */
        let requestMessages = [...messages, ...toolMessages]
        let allowTools = useImageTools
        for (let round = 0; ; round += 1) {
          const passStart = reply.blocks.length
          lastPassStart = passStart
          const events = streamText(
            provider,
            settings.apiKey ?? '',
            {
              model: initial.model ?? MODEL,
              system: systemPrompt,
              messages: requestMessages,
              thinking: initial.thinking ?? false,
              search: initial.search ?? false,
              searchExecution,
              wantTitle: titleRequests.has(controller),
              ...(allowTools && imageToolDefinition ? { tools: [imageToolDefinition] } : {}),
              ...(allowTools && forceImageTool
                ? { toolChoice: { name: 'generate_image' } as ClientToolChoice }
                : {}),
            },
            controller.signal,
            {
              currentAffection: affection,
              // demo 供应商的标签协议门控：原版 UI 纯净模式下关掉（纯聊天分支，
              // 与 v0.1.1「停用人设=纯聊天」的口径合并到同一扇门）
              personaActive: !!galPersona,
              affectionEnabled: !!galPersona?.affectionEnabled,
            }
          )
          const blockIndexes = new Map<number, number>()
          /** 本轮流式工具调用：index 分组，id/name 首片、arguments 分片累加 */
          const pendingTools = new Map<
            number,
            { id: string; name: string; args: string; input: Record<string, unknown> }
          >()
          for await (const event of events) {
            receivedContent ||= event.type === 'content_block_start'
            if (
              event.type === 'message_delta' &&
              (event.delta.stop_reason === 'end_turn' || event.delta.stop_reason === 'max_tokens') &&
              event.delta.title?.trim() &&
              titleRequests.has(controller) &&
              !controller.signal.aborted &&
              !get().importingHistory
            ) {
              const title = event.delta.title.trim()
              updateSession(sessionId, (session) => (session.title ? session : { ...session, title }))
              titleRequests.delete(controller)
            }
            if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
              const block = event.content_block
              pendingTools.set(event.index, {
                id: block.id,
                name: block.name,
                args: '',
                input: block.input && typeof block.input === 'object' ? (block.input as Record<string, unknown>) : {},
              })
            } else if (
              event.type === 'content_block_delta' &&
              event.delta.type === 'input_json_delta'
            ) {
              const pending = pendingTools.get(event.index)
              if (pending) {
                pending.args += event.delta.partial_json
              }
            }
            reply = applyEvent(reply, event, Date.now(), blockIndexes)
            if (document.visibilityState === 'hidden') {
              if (!hiddenTimer) {
                hiddenTimer = window.setTimeout(flush, 400)
              }
            } else {
              frame ||= requestAnimationFrame(flush)
            }
          }
          const calls = [...pendingTools.entries()]
            .sort(([a], [b]) => a - b)
            .map(([, call]) => {
              let input = call.input
              if (call.args.trim()) {
                try {
                  const parsed: unknown = JSON.parse(call.args)
                  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    input = parsed as Record<string, unknown>
                  }
                } catch {
                  // 参数不是合法 JSON：保留 start 里的空对象，执行层回错误 tool_result
                }
              }
              return { id: call.id, name: call.name, input }
            })
            .filter((call) => call.id && call.name)
          const passBlocks = reply.blocks.slice(passStart)
          const passText = passBlocks
            .flatMap((block) => (block.type === 'text' ? [block.text] : []))
            .join('')
          /* Anthropic 扩展思考要求把「本轮 assistant 的 thinking 块 + signature」
             原样放在 tool_result 之前的 assistant 消息里；漏了会 400。只带本轮
             （passStart 之后），历史 thinking 仍不回传。 */
          const passThinking = passBlocks.flatMap((block): ToolThinking[] => {
            if (
              block.type === 'thinking' &&
              typeof block.signature === 'string' &&
              block.signature
            ) {
              // 空正文但带 signature 的 thinking 也要原样回传；过滤等同修改消息
              return [{ type: 'thinking' as const, thinking: block.thinking, signature: block.signature }]
            }
            if (block.type === 'redacted_thinking' && block.data) {
              return [{ type: 'redacted_thinking' as const, data: block.data }]
            }
            return []
          })
          reply = settleReply(reply, 'done', Date.now())
          if (!allowTools || calls.length === 0) {
            break
          }
          toolCallsEver += calls.length
          if (imageAttempts >= MAX_IMAGE_TOOL_CALLS || toolRoundCount >= MAX_IMAGE_TOOL_ROUNDS) {
            // 已到本回合上限：不执行，回一条「不要再画」的 tool_result 后摘掉工具，
            // 让模型必须用文字收尾（最多多一次请求）。
            const limited: ToolCallResult[] = calls.map((call) => ({
              toolUseId: call.id,
              text: imageToolLimitText(),
              isError: true,
            }))
            toolMessages.push(...buildToolRoundMessages(passText, calls, limited, passThinking))
            allowTools = false
            requestMessages = [...messages, ...toolMessages]
            reply = { ...reply, status: 'streaming', stopReason: undefined, stopDetails: undefined }
            updateReply(sessionId, reply)
            persist(sessionId)
            continue
          }
          if (!galPersona) {
            // 理论上 useImageTools 只在有人设时为 true；防御性收口，避免空 persona 生图
            break
          }
          const executed = await executeImageToolCalls(
            sessionId,
            reply,
            calls,
            galPersona,
            prepared.question,
            settings,
            MAX_IMAGE_TOOL_CALLS - imageAttempts,
            controller.signal
          )
          toolRounds += calls.length
          toolRoundCount += 1
          imageAttempts += executed.attempts
          imageBlocksCreated ||= executed.images > 0
          // 用户强制画图只强制「首轮」：tool_choice 若在第二轮继续存在，供应商会
          // 无视 tool_result 的「不要再画」再调一次，点一次生成两张/双倍计费。
          forceImageTool = false
          toolMessages.push(
            ...buildToolRoundMessages(passText, calls, executed.results, passThinking)
          )
          requestMessages = [...messages, ...toolMessages]
          allowTools =
            imageAttempts < MAX_IMAGE_TOOL_CALLS &&
            toolRoundCount < MAX_IMAGE_TOOL_ROUNDS
          reply = {
            ...executed.reply,
            status: 'streaming',
            stopReason: undefined,
            stopDetails: undefined,
          }
          updateReply(sessionId, reply)
          persist(sessionId)
        }
        /* 用户在 [draw_pic] 回合明确要求画图，但模型一次工具都没调（中转站悄悄
           剥掉 tools / 模型不会用）：降级到标签方言重发一次，并补注入标签教学。
           这是「标签协议是安全网」真正生效的地方——否则模型根本没被教过标签。 */
        if (
          request.drawRequested === true &&
          imageDialect === 'tool' &&
          toolCallsEver === 0 &&
          !imageBlocksCreated &&
          !toolFallbackUsed &&
          !controller.signal.aborted &&
          reply.status === 'done'
        ) {
          imageDialect = 'tag'
          toolFallbackUsed = true
          // 静默无调用不一定是不支持 tools（可能是模型选择不画/思考模式不发
          // tool_choice）；只在本轮降级，不把这个供应商永久标记。
          toolMessages = []
          reply = {
            ...reply,
            // 只清本轮产生的正文/思考；此前的 galImage 与续写前文必须保留
            blocks: reply.blocks.slice(0, lastPassStart),
            status: 'streaming',
            usage: undefined,
            stopReason: undefined,
            stopDetails: undefined,
            galAffection: undefined,
          }
          updateReply(sessionId, reply)
          persist(sessionId)
          continue
        }
        /* 标签缺失自动重发（v0.2.1，用户拍板：直接替换这条回答，不保留旧版本）：
           人设演出协议下模型经常整段忘写 [emotion:键] / [affection+X]，把格式自检
           贴到用户消息末尾也救不回来。检测到缺标签就把本轮提问重发（前面加
           「请按照格式回复：」），新回答替换掉这条，最多 FORMAT_RETRY_LIMIT 次。
           v0.2.3：判据扩展记忆暗号——用户消息带 [memo] 时协议承诺必写 memory:save，
           模型没写同样算缺格式；重发请求里记忆自检 + [memo] 强制行会随本轮 user
           末尾再贴一次（上面 buildMemoryReminder 分支），这正是逼弱模型补暗号的近因。
           只在人设演出语境（galPersona）生效；停止/拒答/空回答不重发。 */
        const missingTags: MissingTagKind[] =
          galPersona &&
          !prepared.prefix &&
          toolRounds === 0 &&
          !controller.signal.aborted &&
          reply.stopReason !== 'refusal'
            ? inspectMissingFormatTags(galPersona, reply, {
                memoryRequired: !!memoryProtocol && questionHasMemo,
              })
            : []
        if (formatRetries < FORMAT_RETRY_LIMIT && missingTags.length > 0) {
          if (monitorBase) {
            recordMonitor({
              ...monitorBase,
              ok: true,
              ms: Date.now() - monitorStartedAt,
              detail: [monitorBase.detail, `标签缺失(${missingTags.join('/')})→按格式重发`]
                .filter(Boolean)
                .join(' · '),
            })
          }
          formatRetries += 1
          /* 清空本次回答的正文/思考块（保留检索来源块——sourceBlocksSeeded 只种一次，
             重发后不会再种，丢了来源条就没了），status 回 streaming 让界面继续转；
             结算戳一起清空，最终回答才会重新结算好感度/记忆 */
          reply = {
            ...reply,
            blocks: reply.blocks.filter(
              (block) =>
                block.type === 'server_tool_use' ||
                block.type === 'web_search_tool_result' ||
                block.type === 'web_fetch_tool_result'
            ),
            status: 'streaming',
            usage: undefined,
            stopReason: undefined,
            stopDetails: undefined,
            galAffection: undefined,
          }
          updateReply(sessionId, reply)
          continue
        }
        settleGalAffection(sessionId, reply, { prefix: request.prefix })
        settleGalMemory(sessionId, reply, request.baseLen)
        recordMonitor({
          ...monitorBase,
          ok: true,
          ms: Date.now() - monitorStartedAt,
          tokensIn: reply.usage?.input_tokens,
          tokensOut: reply.usage?.output_tokens,
        })
        break
      } catch (error) {
        const base = monitorBase
        const elapsed = Date.now() - monitorStartedAt
        if (controller.signal.aborted) {
          if (base) {
            recordMonitor({
              ...base,
              ok: true,
              ms: elapsed,
              detail: [base.detail, '已停止'].filter(Boolean).join(' · '),
            })
          }
          reply = settleReply(reply, 'stopped', Date.now())
          break
        }
        if (preparing) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'upload',
            message: '',
            localMessage: describeUploadError(error),
            retryable: isRetryableApiError(error),
          })
          break
        }
        /* 工具被 400 拒绝（中转站不认 tools / 思考模式不认指定 tool_choice）：
           先只摘 tool_choice 重试一次；仍失败就整轮回退标签方言并补注入标签教学。
           绝不能在这里静默去掉 tools——那样模型既没有工具，也没被教过标签。 */
        if (
          error instanceof ApiError &&
          error.status === 400 &&
          imageDialect === 'tool' &&
          !toolFallbackUsed &&
          looksLikeToolRejection(error.message)
        ) {
          const retry = {
            ...reply,
            // 只清本轮产生的正文/思考；此前的 galImage 与续写前文必须保留
            blocks: reply.blocks.slice(0, lastPassStart),
            status: 'streaming' as const,
            usage: undefined,
            stopReason: undefined,
            stopDetails: undefined,
            galAffection: undefined,
          }
          if (
            request.drawRequested === true &&
            !toolChoiceDropped &&
            looksLikeToolChoiceRejection(error.message)
          ) {
            toolChoiceDropped = true
            reply = retry
            updateReply(sessionId, reply)
            persist(sessionId)
            continue
          }
          imageDialect = 'tag'
          toolFallbackUsed = true
          if (activeProviderId) {
            toolRejectedProviders.add(activeProviderId)
          }
          toolMessages = []
          reply = retry
          updateReply(sessionId, reply)
          persist(sessionId)
          continue
        }
        // 附件失效：重新补传后重发。收到过内容块（含丢弃的客户端工具）后不自动重发。
        if (
          attempt < FILE_RETRY_LIMIT &&
          !receivedContent &&
          reuploadInvalidatedFiles(sessionId, request, error)
        ) {
          await waitForRetry(attempt, controller.signal)
          if (controller.signal.aborted) {
            reply = settleReply(reply, 'stopped', Date.now())
            break
          }
          continue
        }
        if (error instanceof ApiError && error.kind === 'interrupted' && reply.stopReason) {
          // 已收到 message_delta 的结束原因，只是缺了结尾的 message_stop
          reply = settleReply(reply, 'done', Date.now())
          settleGalAffection(sessionId, reply, { prefix: request.prefix })
          settleGalMemory(sessionId, reply)
          if (base) {
            recordMonitor({
              ...base,
              ok: true,
              ms: elapsed,
              tokensIn: reply.usage?.input_tokens,
              tokensOut: reply.usage?.output_tokens,
              detail: [base.detail, '结尾缺失按完成计'].filter(Boolean).join(' · '),
            })
          }
        } else if (error instanceof ApiError) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: error.kind,
            message: error.message,
            status: error.status,
            localMessage: error.localMessage,
          })
          if (base) {
            recordMonitor({
              ...base,
              ok: false,
              ms: elapsed,
              detail: [base.detail, error.message].filter(Boolean).join(' · '),
            })
          }
        } else {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'protocol',
            message: error instanceof Error ? error.message : String(error),
          })
          if (base) {
            recordMonitor({
              ...base,
              ok: false,
              ms: elapsed,
              detail: [base.detail, error instanceof Error ? error.message : String(error)]
                .filter(Boolean)
                .join(' · '),
            })
          }
        }
        break
      }
    }
  } finally {
    titleRequests.delete(controller)
    streamFlushes.delete(sessionId)
    cancelAnimationFrame(frame)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    if (hiddenTimer) {
      window.clearTimeout(hiddenTimer)
      hiddenTimer = 0
    }
    updateReply(sessionId, reply)
    set((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== sessionId)
      ),
    }))
    persist(sessionId)
    // 生图结算（测试版）：必须在上面 updateReply/persist 之后——finally 的全量
    // 替换会把先写进 store 的 galImage 块冲掉；流正常收尾才结算（停止/报错不触发）。
    // v1.2.2：工具方言已在本轮内执行过生图，不能再跑标签结算（会重复生成）；
    // 但工具模式下模型一次没调、却自己写了标签的，仍让标签结算接住。
    if (
      reply.status === 'done' &&
      !imageBlocksCreated &&
      (imageDialect !== 'tool' || toolCallsEver === 0)
    ) {
      settleGalImage(sessionId, reply, request.question, request.imageRefRequested === true)
    }
  }
}
