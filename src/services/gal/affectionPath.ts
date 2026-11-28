/**
 * v1.2.1：好感度的「路径唯一真值」计算。
 *
 * 背景：session.gal.affection 是一个全局标量，不跟分支走。regenerate 会把新回复
 * 挂成同一问题的兄弟版本，旧实现用全局标量做结算底数 → 被丢弃分支的增量留在
 * 全局里，新分支再加一次；切回旧分支时曲线按旧分支消息重算，但 HUD/下一轮 prompt
 * 仍用新分支的全局值，两边从那一刻起对不上。
 *
 * 本模块把「某条分支路径上的好感度」变成纯函数：
 * - 沿 root → endId 的父链（或当前可见路径）累计每条 assistant 消息；
 * - 优先解析消息正文里的好感度标签（旧数据/被污染的历史戳都能自愈），
 *   没有标签才回退到 galAffection 戳；
 * - continuation（续写）的消息用 galAffectionLocked 标记：它的正文含上一段的标签，
 *   逐标签重算会少算上一段增量，因此以结算时写下的绝对值为准。
 *
 * 结算、切分支、加载旧会话、system prompt 的当前值、舞台 HUD/曲线全部走这里，
 * 保证「显示 = 结算 = prompt」。
 */
import { getVisibleMessages } from '../chat/branches.js'
import type { AssistantMessage, Message, Session } from '../chat/types.js'
import type { Persona } from '../persona/types.js'
import { AFFECTION_MIN, applyAffectionDelta, extractAffection } from './protocol.js'

/** 消息正文（只取 text 块；思考/工具/生图块不参与好感度解析） */
export const assistantTextOf = (message: AssistantMessage): string =>
  message.blocks
    .filter((block) => block.type === 'text')
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('')

/** 人设初始好感度；未启用/非法值按 0 */
export const affectionInitialOf = (persona: Persona | undefined): number =>
  persona && typeof persona.affectionInitial === 'number' && Number.isFinite(persona.affectionInitial)
    ? Math.round(persona.affectionInitial)
    : 0

/**
 * 一条 assistant 消息结算后的绝对值；返回 null 表示本回合不动好感度（沿用 carry）。
 *
 * 取值顺序：
 * 1. locked（续写）→ 结算戳，正文里的旧段标签不可信；
 * 2. done 且正文有好感度标签 → 标签值（绝对值格式取 C，增量格式按 carry+delta）；
 * 3. 有结算戳 → 戳（没有标签的旧消息/生图-only 回复只能靠它）；
 * 4. 否则不动。
 */
export const affectionAfterAssistant = (
  message: AssistantMessage,
  carry: number
): number | null => {
  const stamp =
    typeof message.galAffection === 'number' && Number.isFinite(message.galAffection)
      ? Math.round(message.galAffection)
      : undefined
  if (message.galAffectionLocked === true && stamp !== undefined) {
    return stamp
  }
  if (message.status === 'done') {
    const text = assistantTextOf(message)
    if (text.trim()) {
      const parsed = extractAffection(text)
      if (parsed.current !== null && Number.isFinite(parsed.current)) {
        return Math.max(AFFECTION_MIN, Math.round(parsed.current))
      }
      if (parsed.found) {
        return applyAffectionDelta(carry, parsed.delta)
      }
    }
  }
  return stamp ?? null
}

/** 沿 root → endId 的父链取消息；endId=undefined 用当前可见路径，null 返回空路径 */
const pathTo = (session: Session, endId: string | null | undefined): Message[] => {
  if (endId === null) {
    return []
  }
  if (session.rootMessageId === undefined) {
    // 未 normalize 的旧数据：线性列表，按 id 截断
    if (endId === undefined) {
      return session.messages
    }
    const index = session.messages.findIndex((message) => message.id === endId)
    return index < 0 ? [] : session.messages.slice(0, index + 1)
  }
  if (endId === undefined) {
    return getVisibleMessages(session)
  }
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const chain: Message[] = []
  const seen = new Set<string>()
  let id: string | null = endId
  while (id) {
    if (seen.has(id)) {
      break // 防御坏数据成环
    }
    seen.add(id)
    const message = byId.get(id)
    if (!message) {
      break
    }
    chain.push(message)
    id = message.parentId ?? null
  }
  return chain.reverse()
}

/**
 * 某条路径末尾的好感度。
 * - endId 省略：当前可见路径（显示/结算/prompt 默认）；
 * - endId=null：根之前（初始值）；
 * - endId=消息 id：到该消息（含）为止。
 */
export const affectionAtPath = (
  session: Session,
  persona: Persona | undefined,
  endId?: string | null
): number => {
  let current = affectionInitialOf(persona)
  for (const message of pathTo(session, endId)) {
    if (message.role !== 'assistant') {
      continue
    }
    const next = affectionAfterAssistant(message, current)
    if (next !== null) {
      current = next
    }
  }
  return current
}

/** 当前可见路径上的好感度（HUD/prompt/结算底数的统一口径） */
export const affectionOfSession = (session: Session, persona: Persona | undefined): number =>
  affectionAtPath(session, persona)

/**
 * 某条消息「结算前」的好感度：从根走到它的父节点。
 * regenerate 的兄弟版本共用同一个父节点，因此各自都从同一底数起算，不会串档。
 */
export const affectionBeforeMessage = (
  session: Session,
  messageId: string,
  persona: Persona | undefined
): number => {
  const message = session.messages.find((item) => item.id === messageId)
  return affectionAtPath(session, persona, message?.parentId ?? null)
}
