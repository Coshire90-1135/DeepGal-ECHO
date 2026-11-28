import type {
  AssistantBlockParam,
  FileBlockParam,
  MessageParam,
  MessageStreamEvent,
  OutputBlockStart,
  TextBlockParam,
} from '../api/types.js'
import { compactMemoryTags, stripMemoryTags } from '../gal/memory.js'
import { sanitizeGalText, stripCompleteGalImageTags } from '../gal/protocol.js'
import type {
  AssistantMessage,
  FileAttachment,
  Message,
  ReplyBlock,
  ReplyStatus,
  UserMessage,
} from './types.js'

/**
 * 文件按 Files API 的 file_id（附件的 serverId）引用：图片用 image 块，其余用 document 块。
 * 发送前 streamReply 会先补齐 serverId；仍为 null 的是本地没有原件的附件，不进入请求。
 */
const toFileBlocks = (files: FileAttachment[]): FileBlockParam[] =>
  files.flatMap(({ serverId, isImage }) =>
    serverId
      ? [
          {
            type: isImage ? 'image' : 'document',
            source: { type: 'file', file_id: serverId },
          },
        ]
      : []
  )

const toReplyBlock = (block: OutputBlockStart, now: number): ReplyBlock | null => {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text, citations: block.citations ?? [] }
    case 'thinking':
      return {
        type: 'thinking',
        thinking: block.thinking,
        signature: block.signature,
        startedAt: now,
      }
    case 'redacted_thinking':
      return { type: 'redacted_thinking', data: block.data }
    case 'server_tool_use':
    case 'web_search_tool_result':
    case 'web_fetch_tool_result':
      return block
    default:
      return null
  }
}

const updateBlock = (
  reply: AssistantMessage,
  index: number,
  update: (block: ReplyBlock) => ReplyBlock
): AssistantMessage => {
  const block = reply.blocks[index]
  if (!block) {
    return reply
  }
  const blocks = [...reply.blocks]
  blocks[index] = update(block)
  return { ...reply, blocks }
}

/**
 * 把一个流式事件合并进回复：只追加可识别的内容块，用本次请求的临时索引映射处理增量。
 * 跳过的块不占位；续写直接追加到已有内容之后，message_delta 更新结束原因与累计用量。
 */
export const applyEvent = (
  reply: AssistantMessage,
  event: MessageStreamEvent,
  now: number,
  blockIndexes: Map<number, number>
): AssistantMessage => {
  const next: AssistantMessage =
    reply.status === 'streaming' ? reply : { ...reply, status: 'streaming' }
  switch (event.type) {
    case 'message_start':
      return { ...next, usage: event.message.usage ?? next.usage }
    case 'content_block_start': {
      blockIndexes.delete(event.index)
      const block = toReplyBlock(event.content_block, now)
      if (!block) {
        /* v1.2.2：客户端工具块不落盘（store 的累加器单独消费，回合结束前已扁平化）。
           这里不能再把 prefix 关掉——工具循环结束后最终回答仍应可续写，
           且历史里永远不会有 tool_use 块，canContinueReply 无需特殊判断。 */
        return next
      }
      blockIndexes.set(event.index, next.blocks.length)
      return { ...next, blocks: [...next.blocks, block] }
    }
    case 'content_block_delta': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      const { delta } = event
      return updateBlock(next, index, (block) => {
        if (block.type === 'text' && delta.type === 'text_delta') {
          return { ...block, text: block.text + delta.text }
        }
        if (block.type === 'thinking' && delta.type === 'thinking_delta') {
          return { ...block, thinking: block.thinking + delta.thinking }
        }
        if (block.type === 'thinking' && delta.type === 'signature_delta') {
          return { ...block, signature: (block.signature ?? '') + delta.signature }
        }
        if (block.type === 'text' && delta.type === 'citations_delta') {
          return { ...block, citations: [...(block.citations ?? []), delta.citation] }
        }
        return block
      })
    }
    case 'content_block_stop': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      blockIndexes.delete(event.index)
      return updateBlock(next, index, (block) =>
        block.type === 'thinking' && block.startedAt !== undefined && block.endedAt === undefined
          ? { ...block, endedAt: now }
          : block
      )
    }
    case 'message_delta':
      return {
        ...next,
        stopReason: event.delta.stop_reason,
        stopDetails: event.delta.stop_details,
        usage: event.usage ?? next.usage,
      }
    default:
      return next
  }
}

/**
 * 回复结束：未结束的思考块以当前时间收尾。
 * 安全拒绝（stop_reason: refusal）时已下发的思考与正文不能撤回，按协议要求由客户端丢弃，只保留工具块。
 */
export const settleReply = (
  reply: AssistantMessage,
  status: Extract<ReplyStatus, 'done' | 'stopped' | 'error'>,
  now: number,
  error?: AssistantMessage['error']
): AssistantMessage => ({
  ...reply,
  status,
  error,
  blocks: reply.blocks.flatMap((block): ReplyBlock[] => {
    if (reply.stopReason === 'refusal' && (block.type === 'thinking' || block.type === 'text')) {
      return []
    }
    return block.type === 'thinking' && block.startedAt !== undefined && block.endedAt === undefined
      ? [{ ...block, endedAt: now }]
      : [block]
  }),
})

/** 回复里所有文本块拼起来，用于复制与判断是否有回答 */
export const getReplyText = (reply: AssistantMessage) =>
  reply.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')

/**
 * 只有正常达到输出上限或被停止的回复可续写，报错回复不能续写。
 * 末条限制由调用方判断，拒绝和客户端工具调用不能续写。
 * 本轮含服务端工具调用或结果（含 READ_LINK 和孤立结果块）的回复不能续写。
 * 服务端模板提示不能作为续写前缀。
 */
export const canContinueReply = (reply: AssistantMessage): boolean => {
  if (
    !reply.prefix ||
    reply.stopReason === 'refusal' ||
    reply.stopReason === 'tool_use' ||
    reply.blocks.some(
      (block) =>
        block.type === 'server_tool_use' ||
        block.type === 'web_search_tool_result' ||
        block.type === 'web_fetch_tool_result' ||
        (block.type === 'text' && block.isTemplate)
    )
  ) {
    return false
  }
  return (
    reply.status === 'stopped' ||
    (reply.status === 'done' && reply.stopReason === 'max_tokens')
  )
}

/**
 * 已结束或停止且有回答文本的回复才放进上下文；被安全拒绝的轮次不回传。
 * 服务端模板提示不进入上下文。
 */
const isUsableReply = (message: Message): message is AssistantMessage =>
  message.role === 'assistant' &&
  (message.status === 'done' || message.status === 'stopped') &&
  message.stopReason !== 'refusal' &&
  !message.blocks.some((block) => block.type === 'text' && block.isTemplate) &&
  getReplyText(message) !== ''

/** 有文件时用内容块数组：先文件后文本，文件按 Files API 的 file_id 引用 */
const toUserParam = ({ content, files }: UserMessage): MessageParam => {
  const blocks = toFileBlocks(files)
  return blocks.length === 0
    ? { role: 'user', content }
    : {
        role: 'user',
        content: [...blocks, ...(content ? [{ type: 'text' as const, text: content }] : [])],
      }
}

/**
 * 历史正文里保留协议标签样例的轮数（v0.2.2）：
 * 此前 assistant 历史正文一律过 sanitizeGalText，模型在上下文里看不到自己上轮
 * 写的 [emotion:…]/[affection+…]，只剩 system 末尾自检 + 本轮 user 末尾提醒，
 * 长对话里会逐渐忘格式（store.ts 的「标签缺失自动重发」只是治标）。
 * 取 3：最近三轮足够给模型「我刚这么写过」的近因样例；再多只是重复同样的两行，
 * 白白膨胀上下文（每轮标签约 20~40 字）。
 */
const HISTORY_FORMAT_TAG_ROUNDS = 3

/**
 * 历史正文里保留记忆暗号样例的轮数（v0.2.3，非 DeepSeek 模型不写记忆暗号的修复）：
 * 此前任何轮次都 stripMemoryTags——模型在上下文里从没见过自己写 [memory:save|…]，
 * 只有 system 中段一段协议文字，弱模型自然整轮想不起记忆功能。现在最近 2 轮保留
 * 压缩样例（内容截到 MEMORY_HISTORY_CONTENT_MAX 字，见 memory.ts 的
 * compactMemoryTags）：结构完整、体积可控（每轮几十字），比再长一篇规则管用。
 * 只留 2 轮：更早轮次对生成点没有近因作用，留着只膨胀上下文。
 */
const HISTORY_MEMORY_TAG_ROUNDS = 2

/**
 * 历史正文清洗：保留协议标签样例的轮次走这里，其余轮次仍走完整 sanitizeGalText。
 * 生图标记块照剥——标签体常上百字，回灌只撑上下文（协议里已说明「模型看过自己的
 * 生图标签样例容易整段复读」）；表情标签原样保留，好感度只保留新增量格式
 * [affection+2]。旧绝对值格式（[affection:+3|12]、[affection:5]）一并剥掉：
 * 新协议是增量制，把旧格式样例塞回历史等于教模型写错格式。
 * 记忆暗号：最近 HISTORY_MEMORY_TAG_ROUNDS 轮保留截断后的 save/del 样例
 * （keepMemoryTags=true），更早轮次剥光（内容长，回灌只撑上下文）。
 */
const LEGACY_ABSOLUTE_AFFECTION_RE =
  /[\[【][ \t]*(?:affection|好感度)[ \t]*[:：][^\]】\n]*[\]】]/gi
const cleanHistoryText = (
  text: string,
  keepFormatTags: boolean,
  keepMemoryTags: boolean
): string => {
  if (!keepFormatTags) {
    return sanitizeGalText(text).text
  }
  const stripped = stripCompleteGalImageTags(text).replace(LEGACY_ABSOLUTE_AFFECTION_RE, '')
  return keepMemoryTags ? compactMemoryTags(stripped) : stripMemoryTags(stripped)
}

/**
 * assistant 的内容块按历史与续写场景转换：
 * - 历史思考及其签名不回传；开启思考时续写只保留本轮非空白思考及其签名；
 * - 文本块去掉 citations（服务端忽略）。相邻文本直接拼接，被思考或工具隔开的文本用空行连接；
 *   省略历史思考后仍保留其前后正文的空行；
 * - 文本块的协议标签按轮次决定去留：最近 HISTORY_FORMAT_TAG_ROUNDS 轮保留表情/好感度
 *   样例（keepFormatTags），更早的轮次与显示层同口径全剥；
 * - 工具调用和结果只保留 kind 为 read_link 的块，其他历史工具块不回传；
 * - 阅读链接结果原样回传，保留 signature：服务端解密后将页面拼回该轮提问末尾；
 */
const toAssistantParam = (
  { blocks }: AssistantMessage,
  prefix = false,
  thinking = false,
  keepFormatTags = false,
  keepMemoryTags = false
): Extract<MessageParam, { role: 'assistant' }> => {
  const content: AssistantBlockParam[] = []
  // 成功阅读的网页靠签名恢复正文；缺少有效签名时，调用与结果都不回传。
  const unsignedReadLinks = new Set(
    blocks.flatMap((block) =>
      block.type === 'web_fetch_tool_result' &&
      block.kind === 'read_link' &&
      block.content.type === 'web_fetch_result' &&
      !block.signature?.trim()
        ? [block.tool_use_id]
        : []
    )
  )
  /** 正在拼接的文本块；遇到任何非文本块（含不回传的思考块）就结束 */
  let text: TextBlockParam | null = null
  for (const block of blocks) {
    // 空思考不改变续写位置，也不应把两段正文隔开，导致后端额外插入空行。
    if (prefix && block.type === 'thinking' && !block.thinking.trim()) {
      continue
    }
    if (block.type === 'text') {
      // 最近几轮保留表情/好感度标签样例、最近两轮再保留压缩后的记忆暗号样例
      // （否则模型在上下文里看不到自己写过，长对话里逐渐忘格式/忘记忆）；
      // 生图标签与旧好感度格式任何轮次都剥
      const clean = cleanHistoryText(block.text, keepFormatTags, keepMemoryTags)
      if (text) {
        text.text += clean
      } else {
        const previous = content.at(-1)
        text = {
          type: 'text',
          text: `${previous?.type === 'text' ? '\n\n' : ''}${clean}`,
        }
        content.push(text)
      }
      continue
    }
    text = null
    if (prefix && thinking && block.type === 'thinking') {
      // 续写保留本轮思考，历史轮次的思考省略。
      const { type, thinking, signature } = block
      content.push({ type, thinking, signature: signature ?? '' })
    } else if (
      block.type === 'server_tool_use' &&
      block.kind === 'read_link' &&
      !unsignedReadLinks.has(block.id)
    ) {
      const { type, id, name, input, kind } = block
      content.push({ type, id, name, input, kind })
    } else if (
      block.type === 'web_fetch_tool_result' &&
      block.kind === 'read_link' &&
      !unsignedReadLinks.has(block.tool_use_id)
    ) {
      content.push(block)
    }
  }
  return {
    role: 'assistant',
    content: content.filter((block) => block.type !== 'text' || block.text !== ''),
  }
}

/** 历史中会进入请求上下文的轮次：提问后紧跟可用回答的才保留 */
export const getContextRounds = (history: Message[]): [UserMessage, AssistantMessage][] => {
  const rounds: [UserMessage, AssistantMessage][] = []
  for (let i = 0; i + 1 < history.length; i++) {
    const [user, reply] = [history[i], history[i + 1]]
    if (user.role === 'user' && isUsableReply(reply)) {
      rounds.push([user, reply])
      i++
    }
  }
  return rounds
}

/**
 * 把会话转成请求的 messages：只保留「提问 + 有回答的回复」成对的轮次，最后接上本轮提问。
 * 失败或没有回答的轮次不进上下文。续写时末尾再带上本轮 assistant。
 * 历史 assistant 正文最近 HISTORY_FORMAT_TAG_ROUNDS 轮保留表情/好感度标签样例——
 * 标签缺失自动重发（store.ts）复用的也是这套历史构造，重发请求里带着「上一轮真写过」
 * 的样例，比只靠 user 末尾提醒更容易把模型拉回格式。
 */
export const toRequestMessages = (
  history: Message[],
  question: UserMessage,
  prefix?: AssistantMessage,
  thinking = prefix?.thinking ?? false,
  latestReminder?: string
): MessageParam[] => {
  const messages: MessageParam[] = []
  let previousReminder: string | undefined
  const appendReminder = (reminder: string | undefined) => {
    // 仅在当前分支首次出现或内容变化时插入快照；缺少快照的消息保持原有内容。
    if (reminder && reminder !== previousReminder) {
      messages.push({ role: 'latest_reminder', content: reminder })
      previousReminder = reminder
    }
  }
  const rounds = getContextRounds(history)
  rounds.forEach(([user, reply], index) => {
    // 历史提问没有文字、附件也都没有 serverId 时，提问为空，连同回答一起省略。
    if (!user.content && toFileBlocks(user.files).length === 0) {
      return
    }
    appendReminder(reply.latestReminder)
    // 只给最近几轮留标签样例：更早的轮次太远、对生成点没有近因作用，留着只膨胀上下文
    const keepFormatTags = index >= rounds.length - HISTORY_FORMAT_TAG_ROUNDS
    const keepMemoryTags = index >= rounds.length - HISTORY_MEMORY_TAG_ROUNDS
    messages.push(
      toUserParam(user),
      toAssistantParam(reply, false, false, keepFormatTags, keepMemoryTags)
    )
  })
  appendReminder(latestReminder)
  messages.push(toUserParam(question))
  if (prefix?.prefix) {
    // 续写前缀就是本轮最新正文：保留标签样例（含记忆暗号），让模型接着自己的格式写
    const assistant = toAssistantParam(prefix, true, thinking, true, true)
    // 没有非空白正文或有效思考时直接重发原问题，避免服务端拒绝空 Prefill。
    if (
      assistant.content.some(
        (block) =>
          (block.type === 'text' && block.text.trim()) ||
          (block.type === 'thinking' && block.thinking.trim())
      )
    ) {
      messages.push(assistant)
    }
  }
  return messages
}

/** 思考用时（秒），至少 1 秒 */
export const getThinkingSeconds = (startedAt: number, endedAt: number) =>
  Math.max(1, Math.round((endedAt - startedAt) / 1000))
