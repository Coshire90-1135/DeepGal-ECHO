/**
 * 会话一键导出（v0.2.2，bug 8）：把一条会话的「当前选中分支」导出成
 * JSON / Markdown / 纯文本，由会话列表 ⋯ 菜单触发，downloadFile 落盘。
 *
 * 口径与原版 UI 显示保持一致：
 * - 可见路径走 getVisibleMessages（当前选中的版本分支，与聊天界面/舞台同一份）；
 * - assistant 正文先 sanitizeGalText（剥表情/好感度/记忆/memo 标签）再
 *   hideGalImageTagsForDisplay（剥生图标记块）；用户消息只剥台前的 [memo]
 *   强制标记（其余原样，与聊天界面气泡一致）；
 * - JSON 额外保留 rawText（text blocks 原文，含协议标签）供核对，清洗不丢原始数据。
 *
 * 这个文件里的 buildSessionExport 是纯函数（不碰 Blob/DOM），方便用脚本造
 * Session 对象打印三种格式核对；exportSession 只负责包成带 charset 的 Blob。
 */
import { translate, type TranslationKey, type TranslationParams } from '../i18n/index.js'
import { formatDate } from '../utils/format.js'
import { getVisibleMessages } from './chat/branches.js'
import type { AssistantMessage, Session, ThinkingPart } from './chat/types.js'
import { hideGalImageTagsForDisplay, sanitizeGalText } from './gal/protocol.js'
import { stripMemoMarkers } from './gal/memory.js'
import { useSettings } from './settings.js'

export type SessionExportFormat = 'json' | 'md' | 'txt'

/** 可下载产物：name 已做文件名安全化并带 YYYYMMDD-HHmm 时间戳 */
export type SessionExportPayload = { name: string; blob: Blob }

/** 纯函数产物：正文 + MIME（不含 Blob，便于脚本核对/测试） */
export type SessionExportContent = { name: string; text: string; mime: string }

const EXTENSION: Record<SessionExportFormat, string> = { json: 'json', md: 'md', txt: 'txt' }

/** 带 charset：三线（浏览器/Electron/APK）落盘都被当 UTF-8 读，中文不乱码 */
const MIME_TYPE: Record<SessionExportFormat, string> = {
  json: 'application/json;charset=utf-8',
  md: 'text/markdown;charset=utf-8',
  txt: 'text/plain;charset=utf-8',
}

const pad2 = (value: number): string => String(value).padStart(2, '0')

/** 本地时区的 YYYY-MM-DD HH:mm（导出只是给人看，不换算 UTC） */
export const formatMessageTime = (value: number): string => {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  return `${formatDate(date) ?? ''} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/** 文件名时间戳：YYYYMMDD-HHmm */
const formatFileStamp = (date: Date): string =>
  `${pad2(date.getFullYear())}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}`

/**
 * 文件名安全化：去掉路径分隔符、冒号、星号、问号、双引号、尖括号、竖线与控制字符
 * （Windows/Android 都要能落盘），空标题回 untitled。
 */
export const safeExportFileName = (
  title: string,
  stamp: string,
  format: SessionExportFormat
): string => {
  // 控制字符逐个过滤（正则里写 \u0000-\u001f 会被 lint 的 no-control-regex 拦）
  const cleaned = [...String(title ?? '')]
    .map((char) => {
      const code = char.codePointAt(0) ?? 0
      return code < 0x20 || code === 0x7f ? ' ' : char
    })
    .join('')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
  return `${cleaned || 'untitled'}-${stamp}.${EXTENSION[format]}`
}

const roleLabel = (role: 'user' | 'assistant', personaName?: string): string =>
  role === 'user' ? translate('sessionExportUser') : personaName?.trim() || 'AI'

/** 文件列表按当前界面语言串起来（中文顿号 / 英文逗号） */
const joinFileNames = (names: string[]): string =>
  names.join(useSettings.getState().locale === 'zh-CN' ? '、' : ', ')

/** 助手正文原文（不含服务端模板提示与生图/思考块；协议标签保留） */
const assistantRawText = (message: AssistantMessage): string =>
  message.blocks
    .filter((block) => block.type === 'text' && !block.isTemplate)
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('')

/** 思考块 → 用时（优先落盘秒数，其次内容块起止时间；历史导入数据可能都没有） */
const thinkingSeconds = (block: ThinkingPart): number | null => {
  if (block.elapsedSeconds !== undefined) {
    return block.elapsedSeconds
  }
  if (block.startedAt !== undefined && block.endedAt !== undefined) {
    return Math.max(1, Math.round((block.endedAt - block.startedAt) / 1000))
  }
  return null
}

/** 各思考块用时之和；一个都没用时返回 null（标题退化成「深度思考」） */
const totalThinkingSeconds = (seconds: (number | null)[]): number | null => {
  const known = seconds.filter((value): value is number => value !== null)
  if (known.length === 0) {
    return null
  }
  return Math.max(1, known.reduce((sum, value) => sum + value, 0))
}

type ExportThinking = { text: string; seconds: number | null }

/**
 * JSON 消息结构。注意：请求开关字段沿用 AssistantMessage 的 thinking（boolean），
 * 思考内容单独放 thinkingBlocks —— 同一个对象里不能出现两个 thinking 键。
 */
type ExportMessage = {
  role: 'user' | 'assistant'
  createdAt: number
  timeText: string
  model: string | null
  thinking: boolean | null
  rawText: string
  text: string
  thinkingBlocks: ExportThinking[]
}

/** 提取过程中额外带上附件文件名（只给 Markdown 用；JSON 按约定不写附件字段） */
type ExtractedMessage = ExportMessage & { files: string[] }

type ExportDocument = {
  format: 'deepgal-echo-export'
  version: 1
  exportedAt: string
  session: {
    id: string
    title: string
    createdAt: number
    updatedAt: number
    personaName: string | null
  }
  messages: ExportMessage[]
}

/** 可见分支 → 导出消息（三种格式共用同一份提取结果，避免口径漂移） */
const extractMessages = (session: Session): ExtractedMessage[] =>
  getVisibleMessages(session).map((message): ExtractedMessage => {
    const timeText = formatMessageTime(message.createdAt)
    if (message.role === 'user') {
      return {
        role: 'user',
        createdAt: message.createdAt,
        timeText,
        model: null,
        thinking: null,
        rawText: message.content,
        text: stripMemoMarkers(message.content),
        thinkingBlocks: [],
        files: message.files.map((file) => file.name),
      }
    }
    const thinkingBlocks = message.blocks
      .filter((block): block is ThinkingPart => block.type === 'thinking')
      .map((block) => ({ text: block.thinking, seconds: thinkingSeconds(block) }))
    const rawText = assistantRawText(message)
    return {
      role: 'assistant',
      createdAt: message.createdAt,
      timeText,
      model: message.model ?? null,
      thinking: message.thinking ?? null,
      rawText,
      text: hideGalImageTagsForDisplay(sanitizeGalText(rawText).text, false),
      thinkingBlocks,
      files: [],
    }
  })

const buildJson = (
  session: Session,
  messages: ExtractedMessage[],
  personaName: string | undefined,
  now: Date
): string => {
  const document: ExportDocument = {
    format: 'deepgal-echo-export',
    version: 1,
    exportedAt: now.toISOString(),
    session: {
      id: session.id,
      title: stripMemoMarkers(session.title),
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      personaName: personaName?.trim() || null,
    },
    messages: messages.map((message) => ({
      role: message.role,
      createdAt: message.createdAt,
      timeText: message.timeText,
      model: message.model,
      thinking: message.thinking,
      rawText: message.rawText,
      text: message.text,
      thinkingBlocks: message.thinkingBlocks,
    })),
  }
  return `${JSON.stringify(document, null, 2)}\n`
}

/** Markdown：一级标题 + 导出信息；每轮二级标题（用户/角色名）+ 正文；思考 details 折叠 */
const buildMarkdown = (
  session: Session,
  messages: ExtractedMessage[],
  personaName: string | undefined,
  now: Date
): string => {
  const t = (key: TranslationKey, params?: TranslationParams) => translate(key, params)
  const lines: string[] = []
  lines.push(`# ${stripMemoMarkers(session.title).trim() || t('untitledChat')}`)
  lines.push('')
  lines.push(`- ${t('sessionExportAt', { time: formatMessageTime(now.getTime()) })}`)
  if (personaName?.trim()) {
    lines.push(`- ${t('sessionExportPersona', { name: personaName.trim() })}`)
  }
  lines.push('')
  for (const message of messages) {
    lines.push(`## ${roleLabel(message.role, personaName)}`)
    lines.push('')
    if (message.files.length > 0) {
      lines.push(`- ${t('sessionExportFiles', { names: joinFileNames(message.files) })}`)
      lines.push('')
    }
    if (message.thinkingBlocks.length > 0) {
      const seconds = totalThinkingSeconds(message.thinkingBlocks.map((item) => item.seconds))
      lines.push('<details>')
      lines.push(
        `<summary>${
          seconds === null ? t('thinkingSwitch') : t('messageThinkDuration', { count: seconds })
        }</summary>`
      )
      lines.push('')
      lines.push(message.thinkingBlocks.map((item) => item.text).join('\n'))
      lines.push('')
      lines.push('</details>')
      lines.push('')
    }
    if (message.text.trim()) {
      lines.push(message.text)
      lines.push('')
    }
  }
  return lines.join('\n')
}

/** 纯文本：每行 [YYYY-MM-DD HH:mm] 角色：正文；思考只做单行标注（不塞进正文） */
const buildText = (messages: ExtractedMessage[], personaName: string | undefined): string => {
  const t = (key: TranslationKey, params?: TranslationParams) => translate(key, params)
  const lines: string[] = []
  for (const message of messages) {
    const body = message.text.replace(/\r?\n+/g, ' ').trim()
    const seconds = totalThinkingSeconds(message.thinkingBlocks.map((item) => item.seconds))
    const thinkTag =
      message.thinkingBlocks.length > 0 && seconds !== null
        ? `[${t('messageThinkDuration', { count: seconds })}] `
        : ''
    lines.push(
      t('sessionExportLine', {
        time: message.timeText,
        label: roleLabel(message.role, personaName),
        text: `${thinkTag}${body}`,
      })
    )
  }
  return `${lines.join('\n')}\n`
}

/**
 * 生成导出文件名与正文（纯函数）。format：json / md / txt；
 * personaName：会话绑定人设名（没有就按 AI 显示）。
 */
export const buildSessionExport = (
  session: Session,
  format: SessionExportFormat,
  personaName?: string
): SessionExportContent => {
  const now = new Date()
  const messages = extractMessages(session)
  const text =
    format === 'json'
      ? buildJson(session, messages, personaName, now)
      : format === 'md'
        ? buildMarkdown(session, messages, personaName, now)
        : buildText(messages, personaName)
  return {
    name: safeExportFileName(stripMemoMarkers(session.title), formatFileStamp(now), format),
    text,
    mime: MIME_TYPE[format],
  }
}

/** 导出为可下载文件（Blob type 带 charset=utf-8） */
export const exportSession = (
  session: Session,
  format: SessionExportFormat,
  personaName?: string
): SessionExportPayload => {
  const content = buildSessionExport(session, format, personaName)
  return { name: content.name, blob: new Blob([content.text], { type: content.mime }) }
}

/**
 * UI 入口：按会话 id 取数据再导出。已加载的会话用内存缓存（流式中的最新内容），
 * 未加载的（冷启动后没点开过的会话）从 IndexedDB 只读加载——不切换当前会话、
 * 不写库、不绕过 store 的持久化通道（动态 import 让纯函数测试路径不加载 store/db）。
 * 会话不存在（刚被删/读库失败）时返回 null，由调用方提示失败。
 */
export const exportSessionById = async (
  sessionId: string,
  format: SessionExportFormat,
  personaName?: string
): Promise<SessionExportPayload | null> => {
  const [{ useChatStore }, db] = await Promise.all([
    import('./chat/store.js'),
    import('./chat/db.js'),
  ])
  const cache = useChatStore.getState().sessionCache
  const session = Object.hasOwn(cache, sessionId) ? cache[sessionId] : await db.loadSession(sessionId)
  return session ? exportSession(session, format, personaName) : null
}
