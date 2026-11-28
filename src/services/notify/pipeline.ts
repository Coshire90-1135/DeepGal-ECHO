/**
 * v1.1.0：通知任务执行管线——「到点生成 → 存档 → 推通知」。
 * v1.2.0（通知 2.0）：投递与生成解耦。App 在前台时提前生成后续通知（pregen），
 * 正文镜像给原生由闹钟到点直接 post（华为卓易通冻结 WebView 也能收到）；
 * 到点补跑 / 回前台补发 / 设置页试跑走同一条 runSkill。
 *
 * 流程：门控（原生/开关/当日未跑）→ 组 ctx（人设/称呼/检索/聊天摘录）→
 * 先落 generating 记录 → 通知专用 system prompt + streamText 收满文本 →
 * 逐句拆分 → 更新 ready 记录（含首条 char turn）→ 写审计（source:'notify'）→
 * 按目标时刻决定「原生排程」还是「立即投递」。
 *
 * 零沾染约束（硬性）：
 * - 好感度：全程不读不写（demoOptions personaActive/affectionEnabled 恒 false）；
 * - 长期记忆：只用 gal/memory.ts 的纯函数（selectMemories/memoryPrompt）挑清单注入，
 *   绝不调用 touchMemoryIds / archiveStaleMemories 落盘路径——记忆库零写入；
 * - 桌面/浏览器：notifyRuntime.native=false 时 runSkill / sendFollowup 首行直接返回。
 */
import { streamText } from '../api/providers/service.js'
import { anthropicMessagesUrl } from '../api/providers/anthropic.js'
import type { ProviderConfig } from '../api/providers/types.js'
import { recordMonitor } from '../monitor.js'
import { recordPromptAudit } from '../promptAudit.js'
import { useSettings } from '../settings.js'
import { currentPersona, initPersonas, usePersonaStore } from '../persona/service.js'
import type { Persona } from '../persona/types.js'
import { useChatStore } from '../chat/store.js'
import { loadSession } from '../chat/db.js'
import { getVisibleMessages } from '../chat/branches.js'
import type { Message } from '../chat/types.js'
import { memoryPrompt, selectMemories } from '../gal/memory.js'
import { useMemory } from '../gal/memoryStore.js'
import { sanitizeGalText } from '../gal/protocol.js'
import { ensureLoaded, useNotifyConfig } from './config.js'
import { NOTIFY_SKILLS, customSkillTitleOf, customTaskPromptFor, skillTitleOf } from './skills.js'
import { buildNotifySystemPrompt } from './prompt.js'
import {
  appendTurn,
  deleteRecord,
  getRecord,
  localDateKey,
  markDelivered,
  recordIdFor,
  upsertRecord,
} from './records.js'
import { notifyNow, notifyNowDate, dateKeyOf } from './clock.js'
import { birthdayHitToday, contextFlagsFor } from './planner.js'
import { notifyModelName, resolveNotifyProvider } from './model.js'
import { searchForNotify } from './search.js'
import { NOTIFY_CHANNEL_ID, isNativePlatform, mockModelReply, notifyRuntime } from './runtime.js'
export { isNativePlatform }

import {
  isBuiltinSkillId,
  type CustomSkill,
  type NotifyRecord,
  type NotifySearchMeta,
  type NotifyTurn,
  type RunSkillOptions,
  type SkillContext,
} from './types.js'

/* ------------------------------------------------------------------ 兼容常量 */

/** v1.1.x 的静默占位通道；v1.2.0 起不再使用（原生直接投递预生成正文），保留导出避免旧引用崩 */
export const NOTIFY_PLACEHOLDER_CHANNEL_ID = 'echo-notify-placeholder'

/* ------------------------------------------------------------------ 确定性通知 id */

/** FNV-1a 32 位字符串哈希（通知 id 用：skillId+dateKey 当日内稳定） */
const hashInt = (text: string): number => {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/**
 * 通知 id：skillId+dateKey 的确定性 int（Android 32-bit int 范围内、恒正、恒非 0）。
 * 预生成排程、到点投递、原生回执共用同一 id——重复 sync 不会产生重复通知。
 */
export const notifyIdFor = (skillId: string, dateKey: string): number => {
  const id = hashInt(`${skillId}:${dateKey}`) & 0x7fffffff
  return id === 0 ? 1 : id
}

/* ------------------------------------------------------------------ 拆句与截断 */

/** 单行超过这个字数（近似）按句末标点再切 */
const SENTENCE_LINE_MAX = 40
/** 逐句拆分上限：再多模型多半在凑数，通知页也刷不完 */
const SENTENCES_MAX = 12
/** 通知 body 截断长度（约 40 字） */
const BODY_MAX = 40

/**
 * 逐句拆分：先按换行，再对超长行按 。！？!?… 切（标点留在句尾）；
 * 过滤空行，上限 12 条。通知页逐句展示、通知 body 取首句，都从这里来。
 */
export const splitSentences = (text: string): string[] => {
  const out: string[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) {
      continue
    }
    if (line.length <= SENTENCE_LINE_MAX) {
      out.push(line)
      continue
    }
    // 超长行：句末标点后切分（零宽断言保留标点），切完的段仍过滤空白
    for (const part of line.split(/(?<=[。！？!?…])/)) {
      const piece = part.trim()
      if (piece) {
        out.push(piece)
      }
    }
  }
  return out.slice(0, SENTENCES_MAX)
}

/** 通知 body 截断（按码点，避免把代理对劈成乱码）；scheduler 同步原生 plan 也用它 */
export const truncateBody = (text: string, max = BODY_MAX): string =>
  [...text].length > max ? `${[...text].slice(0, max).join('')}…` : text

/* ------------------------------------------------------------------ 上下文组装 */

/**
 * 长期记忆清单（主聊天同款挑选口径，只读）：
 * - 开关（settings.memoryEnabled）与主聊天一致；无活跃条目不注入；
 * - selectMemories/memoryPrompt 是 gal/memory.ts 的纯函数；刻意不跑
 *   archiveStaleMemories+commitMemory 与 touchMemoryIds——那是记忆库写入路径，
 *   通知链路「只读不写」。
 */
const buildMemoryBlock = (persona: Persona): string | undefined => {
  const settings = useSettings.getState()
  if (!settings.memoryEnabled) {
    return undefined
  }
  const items = useMemory.getState().memory.items
  if (!items.some((item) => item && !item.archived)) {
    return undefined
  }
  // 分域口径同主聊天（scope=当前人设名 → 只装本域 + 通用）；访问权重不回写
  const selected = selectMemories(items, {
    budget: settings.memoryBudget,
    now: Date.now(),
    scope: persona.name,
  })
  const block = memoryPrompt(selected.selected)
  return block || undefined
}

/* ---------------- 今日聊天摘录（goodnight / 自定义技能用；只读 chat 库/缓存） ---------------- */

const CHAT_DIGEST_MAX_MESSAGES = 10
const CHAT_DIGEST_LINE_MAX = 80
const CHAT_DIGEST_TOTAL_MAX = 1200

/** 消息 → 纯文本：user 取原文，assistant 取 text 块拼接（跳过 thinking/来源块） */
const messageTextOf = (message: Message): string => {
  if (message.role === 'user') {
    return message.content
  }
  const parts: string[] = []
  for (const block of message.blocks) {
    if (block.type === 'text') {
      parts.push(block.text)
    }
  }
  return parts.join('\n')
}

/**
 * 活动会话的今日消息摘要：优先读内存缓存（useChatStore.sessionCache），
 * 缓存没有再走 chat/db.loadSession 只读加载。行级清洗走 sanitizeGalText
 * （剥表情/好感度/记忆暗号），行截 80 字、总量截 ~1200 字。
 * v1.2.0：日期取通知时钟（实验室时间旅行一致）。
 */
const buildChatDigest = async (): Promise<string | undefined> => {
  const chat = useChatStore.getState()
  const activeId = chat.activeId
  if (!activeId) {
    return undefined
  }
  const cached = Object.hasOwn(chat.sessionCache, activeId)
    ? chat.sessionCache[activeId]
    : undefined
  const session = cached ?? (await loadSession(activeId).catch(() => undefined))
  if (!session) {
    return undefined
  }
  const startOfDay = notifyNowDate()
  startOfDay.setHours(0, 0, 0, 0)
  const todays = getVisibleMessages(session).filter(
    (message) =>
      message.createdAt >= startOfDay.getTime() &&
      (message.role === 'user' || message.status === 'done')
  )
  const recent = todays.slice(-CHAT_DIGEST_MAX_MESSAGES)
  if (!recent.length) {
    return undefined
  }
  const lines: string[] = []
  let total = 0
  for (const message of recent) {
    const raw = messageTextOf(message)
    if (!raw.trim()) {
      continue
    }
    const text = sanitizeGalText(raw).text.replace(/\s+/g, ' ').trim()
    if (!text) {
      continue
    }
    const clipped =
      text.length > CHAT_DIGEST_LINE_MAX
        ? `${[...text].slice(0, CHAT_DIGEST_LINE_MAX).join('')}…`
        : text
    lines.push(`${message.role === 'user' ? '用户' : '她'}：${clipped}`)
    total += clipped.length
    if (total >= CHAT_DIGEST_TOTAL_MAX) {
      break
    }
  }
  return lines.length ? lines.join('\n') : undefined
}

/* ------------------------------------------------------------------ 模型调用 */

/** 监控台 endpoint 文案（照 store.ts 的口径） */
const monitorEndpoint = (provider: ProviderConfig): string => {
  switch (provider.kind) {
    case 'deepseek':
      return 'api.deepseek.com/anthropic/v1/messages'
    case 'openai':
      return `${provider.baseUrl.replace(/^https?:\/\//, '').replace(/\/$/, '')}/chat/completions`
    case 'anthropic':
      return anthropicMessagesUrl(provider.baseUrl).replace(/^https?:\/\//, '')
    default:
      return '本地演示流'
  }
}

type NotifyRequestBody = {
  model: string
  system: string
  messages: unknown[]
  thinking: false
  search: false
  wantTitle: boolean
}

/** 收满整段文本（不流式回放）；通知页不需要逐 token 渲染 */
const collectStreamText = async (
  provider: ProviderConfig,
  deepseekApiKey: string,
  body: NotifyRequestBody
): Promise<string> => {
  let text = ''
  const events = streamText(
    provider,
    deepseekApiKey,
    body,
    new AbortController().signal,
    // 通知页零沾染：demo 供应商也不进演出分支（表情/好感度标签不会出现）
    { personaActive: false, affectionEnabled: false }
  )
  for await (const event of events) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      text += event.delta.text
    }
  }
  return text
}

/* ------------------------------------------------------------------ 审计与监控 */

/** 写一条实际发送审计（source:'notify'）；失败静默，不影响存档 */
const auditNotifyCall = (input: {
  provider: ProviderConfig
  model: string
  system: string
  messages: unknown[]
}): void => {
  void recordPromptAudit({
    provider: input.provider.name || input.provider.id,
    model: input.model,
    system: input.system,
    messages: input.messages,
    // 通知链路没有任何演出协议：三类标签「该有」均为 false
    tagsExpected: { emotion: false, affection: false, memory: false },
    source: 'notify',
  })
}

const monitorCall = (input: {
  provider: ProviderConfig
  model: string
  ok: boolean
  ms: number
  detail: string
}): void => {
  recordMonitor({
    kind: 'chat',
    provider: input.provider.name || input.provider.id,
    model: input.provider.kind === 'demo' ? 'demo' : input.model,
    endpoint: monitorEndpoint(input.provider),
    ok: input.ok,
    ms: input.ms,
    detail: input.detail,
  })
}

/* ------------------------------------------------------------------ 投递 */

/**
 * 把 ready 记录投递出去：
 * - 目标时刻已到（前台补跑 / 回前台补发 / 试跑）→ notifyRuntime.post 立即弹；
 * - 目标时刻在未来（预生成）→ notifyRuntime.schedule 交给原生闹钟。
 * 立即投递成功后回填 deliveredAt，避免下次 reconcile 重复补发。
 */
const deliverRecord = async (
  record: NotifyRecord,
  input: { title: string; via: NonNullable<NotifyRecord['deliveredVia']> }
): Promise<void> => {
  const at = record.scheduledFor ?? notifyNow()
  const body = truncateBody(
    record.sentences[0] ?? record.turns.find((turn) => turn.role === 'char')?.text ?? ''
  )
  if (!body) {
    return
  }
  const plan = {
    id: notifyIdFor(record.skillId, record.dateKey),
    skillId: record.skillId,
    dateKey: record.dateKey,
    title: input.title,
    body,
    at,
    channelId: NOTIFY_CHANNEL_ID,
  }
  if (at <= notifyNow()) {
    await notifyRuntime.post(plan)
    await markDelivered(record.id, { at: notifyNow(), via: input.via })
    return
  }
  await notifyRuntime.schedule([plan])
}

/* ------------------------------------------------------------------ 失败落档 */

/** 同一会话内已失败过的记录 id：30s tick 会反复撞上「时刻已过」，error 记录只重试一次 */
const retriedFailures = new Set<string>()

/** 失败落档：status='error' + 原因（静默，不推通知，监控台/记录里可查） */
const markError = async (record: NotifyRecord | undefined, message: string): Promise<void> => {
  if (!record) {
    return
  }
  try {
    await upsertRecord({ ...record, status: 'error', error: message })
  } catch {
    // 存储不可用时只能放弃落档
  }
}

/* ------------------------------------------------------------------ runSkill */

export type RunSkillOutcome =
  | { ok: true; recordId: string; sentences: string[] }
  | { ok: false; reason: string; recordId?: string }

/** 自定义任务词内插（检索问句复用同一份内插结果） */
const interpolate = (text: string, ctx: SkillContext): string =>
  text
    .replaceAll('{today}', ctx.today)
    .replaceAll('{persona}', ctx.personaName)
    .replaceAll('{userName}', ctx.userName)

/**
 * 跑一个通知技能的全流程（调度器 / 设置页试跑 / 预生成共用）。
 * 门控：原生平台 → 技能开关（force 跳过）→ 生日匹配 → 该事件日未跑过
 *      （error 记录本会话内允许重试一次）。
 * 生成完成按目标时刻决定立即投递还是原生排程。
 */
export const runSkill = async (
  skillId: string,
  options: RunSkillOptions = {}
): Promise<RunSkillOutcome> => {
  // 门控 1：平台。桌面/浏览器整条链路 no-op（配置读写不受影响）。
  if (!isNativePlatform()) {
    return { ok: false, reason: 'non-native' }
  }
  // 配置先水合一次（幂等）：其他模块直接改过 localStorage 键时也能拿到最新值
  ensureLoaded()
  const config = useNotifyConfig.getState().config
  const customSkill: CustomSkill | undefined = isBuiltinSkillId(skillId)
    ? undefined
    : config.custom.find((item) => item.id === skillId)
  if (!isBuiltinSkillId(skillId) && !customSkill) {
    return { ok: false, reason: 'unknown-skill' }
  }
  const skillConfig = isBuiltinSkillId(skillId) ? config.skills[skillId] : undefined
  // 门控 2：技能开关（force 时跳过，设置页试跑/实验室能对关闭的技能立即跑一条）
  if (!options.force && !(customSkill ? customSkill.enabled : (skillConfig?.enabled ?? false))) {
    return { ok: false, reason: 'disabled' }
  }
  const now = notifyNowDate()
  const target = options.forDate ? new Date(options.forDate) : now
  const dateKey = dateKeyOf(target)
  const recordId = recordIdFor(skillId, dateKey)
  // 门控 3：生日技能只在目标日期命中生日时跑（预生成同理）
  if (
    (skillId === 'roleBirthday' || skillId === 'userBirthday') &&
    !birthdayHitToday(skillId, target)
  ) {
    return { ok: false, reason: 'not-birthday', recordId }
  }
  // 门控 4：该事件日未跑过——记录的存在（generating/ready）就是标记；
  // error 记录允许本会话内重试一次（瞬时失败不至于让当天永远没通知）
  const existing = await getRecord(recordId)
  // 生成中卡死（进程被杀/网络挂起）：超过 10 分钟视为僵尸记录，允许重新生成
  const staleGenerating =
    existing?.status === 'generating' && notifyNow() - existing.createdAt > 10 * 60_000
  if (
    !options.force &&
    existing &&
    !staleGenerating &&
    (existing.status !== 'error' || retriedFailures.has(recordId))
  ) {
    return { ok: false, reason: 'already-run', recordId }
  }
  if ((options.force || staleGenerating) && existing) {
    await deleteRecord(recordId)
  }
  // 门控 5：自定义技能内容为空——落 error 档占住「当日已跑」位
  if (customSkill && !customSkill.task.trim()) {
    const failRecord: NotifyRecord = existing ?? {
      id: recordId,
      skillId,
      dateKey,
      createdAt: notifyNow(),
      status: 'generating',
      sentences: [],
      turns: [],
      closed: false,
      scheduledFor: target.getTime(),
    }
    await markError(failRecord, '自定义通知内容为空，任务跳过')
    if (existing) {
      retriedFailures.add(recordId)
    }
    return { ok: false, reason: 'empty-task', recordId }
  }
  // 人设：通知以当前启用人设的口吻生成；未加载先初始化（幂等），仍没有就落档跳过
  if (!usePersonaStore.getState().ready) {
    await initPersonas()
  }
  const persona = currentPersona()
  if (!persona) {
    const failRecord: NotifyRecord = existing ?? {
      id: recordId,
      skillId,
      dateKey,
      createdAt: notifyNow(),
      status: 'generating',
      sentences: [],
      turns: [],
      closed: false,
      scheduledFor: target.getTime(),
    }
    await markError(failRecord, '未启用人设，通知任务跳过')
    if (existing) {
      retriedFailures.add(recordId)
    }
    return { ok: false, reason: 'no-persona', recordId }
  }

  // 通知栏/监控台标题：内置用定义表常量，自定义用事件名（空名有兜底）
  const title = customSkill ? customSkillTitleOf(customSkill) : skillTitleOf(skillId)
  const flags = contextFlagsFor(skillId, config)

  /* 组 ctx：人设/称呼/日期 + 检索摘要（可选）+ 今日聊天摘录（可选） */
  const settings = useSettings.getState()
  const ctx: SkillContext = {
    personaName: persona.name,
    userName: settings.userName,
    today: dateKey,
  }
  let searchNote: string | undefined
  if (flags.useSearch) {
    const query = customSkill
      ? interpolate(customSkill.task, ctx).trim().slice(0, 60) ||
        `${dateKey} 今天有什么值得关注的新闻`
      : `${dateKey} 今天有什么值得关注的新闻`
    const outcome = await searchForNotify(query, target)
    if (outcome.digest) {
      ctx.searchDigest = outcome.digest
    }
    searchNote = outcome.note
  }
  if (flags.useChatDigest) {
    ctx.chatDigest = await buildChatDigest()
  }

  /* 先落 generating 档（占住「当日已跑」），再发请求 */
  const record: NotifyRecord = {
    id: recordId,
    skillId,
    dateKey,
    createdAt: notifyNow(),
    status: 'generating',
    sentences: [],
    turns: [],
    closed: false,
    scheduledFor: target.getTime(),
    preGenerated: target.getTime() > notifyNow() + 60_000,
  }
  try {
    await upsertRecord(record)
  } catch {
    // 存档失败也继续跑：推通知仍有价值，只是丢回看
  }

  /* 通知专用 system prompt + 任务词（检索/摘录块拼在任务词之后） */
  const provider = resolveNotifyProvider()
  const model = notifyModelName(provider)
  const system = buildNotifySystemPrompt(persona, ctx, {
    skillId,
    memoryBlock: buildMemoryBlock(persona),
  })
  const taskPrompt = customSkill
    ? customTaskPromptFor(customSkill, ctx)
    : isBuiltinSkillId(skillId)
      ? NOTIFY_SKILLS[skillId].buildTaskPrompt(ctx)
      : ''
  const userContent = [
    taskPrompt,
    ctx.searchDigest,
    ctx.chatDigest ? `【今日聊天摘录】\n${ctx.chatDigest}` : undefined,
  ]
    .filter((part): part is string => !!part)
    .join('\n\n')
  const messages = [{ role: 'user', content: userContent }]
  const startedAt = Date.now()
  const mock = mockModelReply()

  let raw: string
  try {
    raw =
      mock !== null
        ? mock
        : await collectStreamText(provider, settings.apiKey ?? '', {
            model,
            system,
            messages,
            thinking: false,
            search: false,
            wantTitle: false,
          })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await markError(record, message)
    if (!options.force) {
      retriedFailures.add(recordId)
    }
    monitorCall({
      provider,
      model,
      ok: false,
      ms: Date.now() - startedAt,
      detail: `定时通知·${title}${searchNote ? ` · ${searchNote}` : ''}`,
    })
    return { ok: false, reason: message, recordId }
  }

  /* 清洗（剥漏网的协议标签）→ 逐句拆分 → ready 档 + 首条 char turn */
  const cleaned = sanitizeGalText(raw).text.trim()
  if (!cleaned) {
    await markError(record, '模型返回为空')
    if (!options.force) {
      retriedFailures.add(recordId)
    }
    monitorCall({
      provider,
      model,
      ok: false,
      ms: Date.now() - startedAt,
      detail: `定时通知·${title} · 返回为空`,
    })
    return { ok: false, reason: 'empty-reply', recordId }
  }
  const sentences = splitSentences(cleaned)
  const ready: NotifyRecord = {
    ...record,
    status: 'ready',
    sentences,
    turns: [{ role: 'char', text: cleaned, at: notifyNow() }],
  }
  try {
    await upsertRecord(ready)
  } catch {
    // 存档失败只丢回看，通知照推
  }

  /* 审计（监控台实际发送记录）+ 监控台调用埋点 */
  auditNotifyCall({ provider, model, system, messages })
  monitorCall({
    provider,
    model,
    ok: true,
    ms: Date.now() - startedAt,
    detail: `定时通知·${title}${record.preGenerated ? ' · 预生成' : ''}${searchNote ? ` · ${searchNote}` : ''}`,
  })

  /* 按目标时刻投递：到点立即推 / 未来交给原生闹钟 */
  await deliverRecord(ready, { title, via: options.via === 'pregen' ? 'native' : 'immediate' })

  return { ok: true, recordId, sentences }
}

/* ------------------------------------------------------------------ sendFollowup */

export type FollowupOutcome =
  | {
      ok: true
      sentences: string[]
      text: string
      /** v1.2.0：本轮先跑的联网检索（UI 展示「已检索 N 个网页」） */
      search?: NotifySearchMeta
      /** 检索失败/跳过的原因（不拦生成） */
      searchNote?: string
    }
  | { ok: false; error: string }

/**
 * 把请求消息归一：保证首条是 user（Anthropic 兼容端点要求），连续同角色合并。
 * 只作用于请求副本，记录里的 turns 保持原样。开场 char turn 折进合成 user 开场白，
 * 内容不丢。
 */
const toRequestMessages = (
  turns: NotifyTurn[],
  personaName: string
): { role: 'user' | 'assistant'; content: string }[] => {
  const merged: { role: 'user' | 'assistant'; content: string }[] = []
  for (const turn of turns) {
    const role = turn.role === 'char' ? 'assistant' : 'user'
    const last = merged[merged.length - 1]
    if (last && last.role === role) {
      last.content = `${last.content}\n\n${turn.text}`
      continue
    }
    merged.push({ role, content: turn.text })
  }
  // 首条是 assistant（通知对话 char 先开口）：折成合成 user 开场白，满足协议要求
  if (merged[0]?.role === 'assistant') {
    const opening = merged.shift()
    if (opening) {
      merged.unshift({
        role: 'user',
        content: `（下面这段对话从${personaName}发来的一条定时消息开始，这是她的原话）\n${opening.content}`,
      })
    }
  }
  return merged
}

/**
 * 通知页追问：追加 user turn →（可选）先联网检索 → 带整段 turns 历史
 * （system 同 buildNotifySystemPrompt）再调一次模型 → 追加带检索元信息的 char turn
 * → 写审计 → 返回新句。同样零好感/零记忆写入。
 * v1.2.0：每轮都可独立开检索（通知页搜索键），多轮连续发送不受首轮状态限制。
 */
export const sendFollowup = async (
  recordId: string,
  userText: string,
  options: { search?: boolean } = {}
): Promise<FollowupOutcome> => {
  if (!isNativePlatform()) {
    return { ok: false, error: 'non-native' }
  }
  const record = await getRecord(recordId)
  if (!record) {
    return { ok: false, error: 'record-not-found' }
  }
  if (record.status === 'generating') {
    return { ok: false, error: 'generating' }
  }
  const trimmed = userText.trim()
  if (!trimmed) {
    return { ok: false, error: 'empty' }
  }
  if (!usePersonaStore.getState().ready) {
    await initPersonas()
  }
  const persona = currentPersona()
  if (!persona) {
    return { ok: false, error: 'no-persona' }
  }
  const settings = useSettings.getState()
  const now = notifyNowDate()
  const userTurn: NotifyTurn = { role: 'user', text: trimmed, at: notifyNow() }
  await appendTurn(recordId, userTurn)
  const turns = [...record.turns, userTurn]

  /* 本轮联网检索（搜索键）：检索失败只记 note，不拦生成 */
  let searchMeta: NotifySearchMeta | undefined
  let searchNote: string | undefined
  let searchDigest: string | undefined
  if (options.search) {
    const outcome = await searchForNotify(trimmed, now)
    searchMeta = outcome.meta
    searchNote = outcome.note
    searchDigest = outcome.digest
  }

  const ctx: SkillContext = {
    personaName: persona.name,
    userName: settings.userName,
    today: localDateKey(now),
  }
  const system = buildNotifySystemPrompt(persona, ctx, {
    skillId: record.skillId,
    memoryBlock: buildMemoryBlock(persona),
  })
  const provider = resolveNotifyProvider()
  const model = notifyModelName(provider)
  const messages = toRequestMessages(turns, persona.name)
  if (searchDigest) {
    messages.push({
      role: 'user',
      content:
        '（下面是我刚刚联网检索到的实时资料，请据此回答；' +
        '信息不足可按你自己的知识补全，但不要编造链接或来源）\n\n' +
        searchDigest,
    })
  }
  const startedAt = Date.now()
  const mock = mockModelReply()

  let raw: string
  try {
    raw =
      mock !== null
        ? mock
        : await collectStreamText(provider, settings.apiKey ?? '', {
            model,
            system,
            messages,
            thinking: false,
            search: false,
            wantTitle: false,
          })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    monitorCall({
      provider,
      model,
      ok: false,
      ms: Date.now() - startedAt,
      detail: `通知追问失败·${skillTitleOf(record.skillId)}${searchNote ? ` · ${searchNote}` : ''}`,
    })
    return { ok: false, error: message }
  }

  const cleaned = sanitizeGalText(raw).text.trim()
  if (!cleaned) {
    return { ok: false, error: 'empty-reply' }
  }
  const charTurn: NotifyTurn = {
    role: 'char',
    text: cleaned,
    at: notifyNow(),
    ...(searchMeta ? { search: searchMeta } : {}),
  }
  await appendTurn(recordId, charTurn)
  auditNotifyCall({ provider, model, system, messages })
  monitorCall({
    provider,
    model,
    ok: true,
    ms: Date.now() - startedAt,
    detail: `通知追问·${skillTitleOf(record.skillId)}${searchMeta ? ` · 检索 ${searchMeta.hits.length} 条` : ''}${
      searchNote ? ` · ${searchNote}` : ''
    }`,
  })
  return {
    ok: true,
    sentences: splitSentences(cleaned),
    text: cleaned,
    ...(searchMeta ? { search: searchMeta } : {}),
    ...(searchNote ? { searchNote } : {}),
  }
}
