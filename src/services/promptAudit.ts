/**
 * 每轮「实际发送内容」落盘（bug：提示词改了到底有没有真的发出去，用户无法核对）。
 *
 * 背景：用户要求「提示词的改动必须真正落盘」——除了覆盖文本持久化（promptOverrides），
 * 还要能把每轮真正拼出来的 system prompt + messages 存一份，在监控台里查看/导出核对。
 *
 * 设计约束：
 * - 记录失败必须完全静默：审计不能影响聊天请求与流式时序（调用方用 void 调，不 await）。
 * - 只存清洗后的文本：图片/文件块换占位串（Blob 不进库），system 与每条消息各自截断，
 *   只保留最近 MAX_AUDITS 条（写入后删最旧），体积可控。
 * - tagsPresent 在写入时算好：system 里是否真的含表情/好感度协议关键词、最后一条 user
 *   是否真的带格式自检——只存结论，面板不用重复解析。
 */
import { downloadFile } from './download.js'
import {
  clearPromptAudits as clearPromptAuditStore,
  loadPromptAudits,
  savePromptAudit,
  trimPromptAudits,
} from './chat/db.js'

/** 一条实际发送记录（落 IndexedDB，只存文本快照） */
export type PromptAuditEntry = {
  /** 记录 id（创建时间+随机后缀，同一毫秒不撞） */
  id: string
  /** 记录时间（毫秒时间戳） */
  at: number
  /** 供应商名（provider.name || provider.id） */
  provider: string
  /** 模型名 */
  model: string
  /** 本轮真正发出去的 system prompt（截断 MAX_SYSTEM_CHARS） */
  system: string
  /** 本轮真正发出去的消息（块转文本、图片/文件换占位、逐条截断） */
  messages: { role: string; content: string }[]
  /**
   * 调用方声明：这一轮该不该有表情/好感度/记忆协议（人设关闭/好感度关闭/记忆关闭时为 false）。
   * memory 与 memoRequested 为 v0.2.3 新增——老记录里没有这两个字段，读取侧一律按 false 处理。
   * memoRequested = 本轮用户消息里带了 [memo] 强制标记（协议承诺必写 memory:save）。
   */
  tagsExpected: {
    emotion: boolean
    affection: boolean
    memory?: boolean
    memoRequested?: boolean
  }
  /** 实际检查：协议关键词是否真出现在 system 里、末条 user 是否真带自检（含记忆自检） */
  tagsPresent: { emotion: boolean; affection: boolean; memory?: boolean }
  /**
   * v1.1.0：调用来源（可选）。'chat'=主聊天（缺省按此处理，旧记录没有该字段）；
   * 'notify'=定时通知链路（早安快讯/晚安复盘/生日祝福等，system 不含任何演出协议）。
   * 只由写入侧填写；需要区分来源的消费方一律按 `entry.source ?? 'chat'` 读取，展示 UI 不区分。
   */
  source?: 'chat' | 'notify'
}

/** 只保留最近这么多条：每轮一条，30 条足够核对近况，也不至于把 IndexedDB 撑大 */
const MAX_AUDITS = 30
/** system prompt 截断长度：正常 2~4K 字，留足余量 */
const MAX_SYSTEM_CHARS = 20_000
/** 单条消息截断长度：长对话历史很长，核对标签只需要看最近几条 */
const MAX_MESSAGE_CHARS = 4_000
/**
 * 只记录最近这么多条消息：长对话（几百轮）如果每条审计都拷全量历史，单条记录可到 MB 级，
 * 30 条累积会明显吃内存与 IndexedDB。核对标签只需要 system + 最近几轮，所以从尾部截取。
 */
const MAX_AUDIT_MESSAGES = 60

/** 新记录写入/清空后广播，提示词面板收到后自动刷新（面板开着时也能看到新记录） */
export const PROMPT_AUDIT_EVENT = 'chatbox:prompt-audit'

const createAuditId = (): string =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

/** 截断并留痕：用户能看出「这里被截掉了」，不会把截断误当成内容缺失 */
const truncate = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max)}…（已截断 ${text.length - max} 字）` : text

type LooseBlock = { type?: string; text?: string }

/** 内容块 → 文本：图片/文件换占位串（不把 Blob/base64 存进审计库） */
const blockToText = (block: unknown): string => {
  if (typeof block === 'string') {
    return block
  }
  if (!block || typeof block !== 'object') {
    return ''
  }
  const record = block as LooseBlock
  switch (record.type) {
    case 'text':
      return String(record.text ?? '')
    case 'image':
      return '[图片]'
    case 'document':
      return '[文件]'
    case 'thinking':
      return '[思考]'
    default:
      return record.type ? `[${record.type}]` : ''
  }
}

/** content 可能是字符串也可能是内容块数组，统一成文本 */
const contentToText = (content: unknown): string => {
  if (typeof content === 'string') {
    return content
  }
  if (Array.isArray(content)) {
    return content.map(blockToText).filter(Boolean).join('\n')
  }
  return content === null || content === undefined ? '' : String(content)
}

/** 历史消息清洗：块转文本 + 逐条截断（role 保留原始字符串，latest_reminder 之类也照存） */
const cleanMessages = (messages: unknown[]): { role: string; content: string }[] => {
  const out: { role: string; content: string }[] = []
  const recent = messages.length > MAX_AUDIT_MESSAGES ? messages.slice(-MAX_AUDIT_MESSAGES) : messages
  for (const raw of recent) {
    if (!raw || typeof raw !== 'object') {
      continue
    }
    const message = raw as { role?: unknown; content?: unknown }
    out.push({
      role: String(message.role ?? ''),
      content: truncate(contentToText(message.content), MAX_MESSAGE_CHARS),
    })
  }
  return out
}

/** 找最后一条 user 的内容（格式自检贴在这里，截断前先判定） */
const lastUserContent = (messages: unknown[]): string => {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const raw = messages[i]
    if (!raw || typeof raw !== 'object') {
      continue
    }
    const message = raw as { role?: unknown; content?: unknown }
    if (message.role === 'user') {
      return contentToText(message.content)
    }
  }
  return ''
}

/**
 * 检查「该发的真的发了」：表情/好感度协议的关键词是否出现在 system 里，
 * 以及最后一条 user 末尾是否真的带格式自检（system 末尾 + 本轮 user 末尾两道提醒
 * 缺一不可——只查 system 会漏掉 appendGalFormatReminder 没生效的情况）。
 */
const detectTags = (
  system: string,
  rawMessages: unknown[]
): { emotion: boolean; affection: boolean; memory: boolean } => {
  const hasEmotionProtocol =
    /\[[ \t]*emotion[ \t]*[:：]/i.test(system) || system.includes('表情标签')
  const hasAffectionProtocol =
    /\[[ \t]*affection/i.test(system) || system.includes('好感度标签')
  const lastUser = lastUserContent(rawMessages)
  const hasReminder = lastUser.includes('自检')
  /* v0.2.3 记忆要求核对：协议关键词在 system 里（长期记忆协议 / [memory:save] 示例）
     且记忆自检块真的落到了 system 末尾或本轮 user 末尾（【记忆自检】是块首标记）。 */
  const hasMemoryProtocol =
    system.includes('长期记忆协议') || /\[[ \t]*memory[ \t]*[:：]/i.test(system)
  const hasMemoryReminder = system.includes('【记忆自检】') || lastUser.includes('记忆自检')
  return {
    emotion: hasEmotionProtocol && hasReminder,
    affection: hasAffectionProtocol && hasReminder,
    memory: hasMemoryProtocol && hasMemoryReminder,
  }
}

/** 广播刷新事件；非浏览器环境（Node 测纯函数）忽略 */
const notify = (): void => {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(PROMPT_AUDIT_EVENT))
    }
  } catch {
    // 事件广播失败不影响记录本身
  }
}

/**
 * 记录一轮实际发送内容（异步、失败静默，不能影响请求）。
 * 调用方务必用 void 调用，不要 await——落盘慢不该拖慢首 token。
 */
export const recordPromptAudit = async (input: {
  provider: string
  model: string
  system: string
  messages: unknown[]
  tagsExpected: {
    emotion: boolean
    affection: boolean
    memory?: boolean
    memoRequested?: boolean
  }
  /** v1.1.0：可选来源标记；缺省（undefined）= 主聊天，旧记录同口径 */
  source?: 'chat' | 'notify'
}): Promise<void> => {
  try {
    const rawMessages = Array.isArray(input.messages) ? input.messages : []
    const entry: PromptAuditEntry = {
      id: createAuditId(),
      at: Date.now(),
      provider: String(input.provider ?? ''),
      model: String(input.model ?? ''),
      system: truncate(String(input.system ?? ''), MAX_SYSTEM_CHARS),
      messages: cleanMessages(rawMessages),
      tagsExpected: {
        emotion: !!input.tagsExpected?.emotion,
        affection: !!input.tagsExpected?.affection,
        memory: !!input.tagsExpected?.memory,
        memoRequested: !!input.tagsExpected?.memoRequested,
      },
      tagsPresent: detectTags(String(input.system ?? ''), rawMessages),
      // 只在调用方显式声明时落库：主聊天路径的记录保持与旧数据完全同形
      ...(input.source ? { source: input.source } : {}),
    }
    await savePromptAudit(entry)
    await trimPromptAudits(MAX_AUDITS)
    notify()
  } catch {
    // 审计只是旁路：任何失败（IndexedDB 不可用等）都不允许冒泡影响聊天请求
  }
}

/** 列出实际发送记录（新的在前；库不可用返回空数组，面板按空态显示） */
export const listPromptAudits = async (): Promise<PromptAuditEntry[]> => {
  try {
    return await loadPromptAudits()
  } catch {
    return []
  }
}

/** 清空全部实际发送记录 */
export const clearPromptAudits = async (): Promise<void> => {
  try {
    await clearPromptAuditStore()
    notify()
  } catch {
    // 清空失败保持静默：面板下次刷新会看到真实状态
  }
}

/** 导出全部记录为 JSON（文件名带时间戳；内容含记录条数与导出时间，便于核对留档） */
export const exportPromptAudits = async (): Promise<void> => {
  const entries = await listPromptAudits()
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  const payload = {
    app: 'E.C.H.O.',
    kind: 'prompt-audits',
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    count: entries.length,
    entries,
  }
  downloadFile(
    `echo-prompt-audits-${stamp}.json`,
    new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
  )
}
