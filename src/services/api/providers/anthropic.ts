/**
 * Anthropic 兼容适配器（v0.2.3，各大厂商 Coding Plan 支持）。
 *
 * 背景：GLM / Qwen / Kimi / MiniMax / 百度千帆 / 商汤等厂商的「Coding Plan」（给
 * Claude Code 用的订阅套餐）普遍提供 Anthropic Messages 兼容端点，地址各不相同、
 * 鉴权头口径也不完全一致。DeepSeek 官方通道（service.ts 的 'deepseek' kind）把
 * 地址硬编码成 api.deepseek.com，无法复用；这里做一个「自定义 Base URL 的
 * Anthropic Messages」通用适配器，产出与官方通道相同的流式事件，store 下游零改动。
 *
 * 与 DeepSeek 官方通道的差异：
 * - baseUrl 由用户在设置里填：端点 = {baseUrl}/v1/messages（baseUrl 已以 /v1 结尾
 *   时只补 /messages），用户填的是 ANTHROPIC_BASE_URL 口径（Claude Code 文档同款）；
 * - 鉴权同时发 x-api-key 与 Authorization: Bearer（各家 clone 只认其一，多发送
 *   通常被忽略），并带 anthropic-version: 2023-06-01（官方与多数 clone 必需）；
 * - 请求体补 max_tokens（Anthropic 必填；部分 clone 对上限敏感，400 提到
 *   max_tokens/tokens 时降档重试一次）；
 * - thinking 参数按「先发再降级」：400 提到 thinking/reasoning 等就丢掉重试一次
 *   （各家 clone 对 thinking 字段支持不一致，硬发会让整轮 400）；
 * - latest_reminder 不是标准 Anthropic 角色：折成 system 末尾的【环境】说明
 *   （system 已含【当前时间】块时丢弃——时间信息已在里面）；
 * - 附件 file_id（DeepSeek Files API 专属，v1.1.2 起 keepFileBlocks 可保留）：泛用
 *   clone 不认 file 块会整轮 400，默认丢弃——图片只认内联 base64（首话主立绘走的就是
 *   它）；只有 DeepSeek 官方 anthropic 兼容口径（isDeepseekLikeProvider 命中）才原样
 *   保留 file 引用的 image/document 块。服务端搜索/阅读工具块不回传，也不声明任何 tools。
 */
import { ApiError, requestProxied, streamAnthropicAt, type AnthropicStreamBody } from '../client.js'
import type {
  ClientToolChoice,
  ClientToolDefinition,
  MessageStreamEvent,
} from '../types.js'
import { useSettings } from '../../settings.js'
import {
  isDeepseekLikeProvider,
  looksLikeToolRejection,
  parseThinkingParams,
  type ProviderConfig,
  type TextRequest,
} from './types.js'

/** anthropic-version 头：官方 2023-06-01，各 clone 基本沿用 */
export const ANTHROPIC_VERSION = '2023-06-01'
/** 首轮 max_tokens：Coding Plan 模型输出上限普遍 ≥8K；400 提到 tokens 时降到 4096 再试 */
const MAX_TOKENS = 8192
const MAX_TOKENS_FALLBACK = 4096

/**
 * 把用户填的 Base URL 归一成 messages 端点。
 * 口径：用户直接粘贴官方 Claude Code 文档里的 ANTHROPIC_BASE_URL 原文（R2 调研结论：
 * GLM/Kimi/MiniMax/千帆给「根」路径，SDK 负责拼 /v1/messages；商汤给根路径；Kimi 会员
 * 给 .../coding/），所以不要自作主张改用户填的路径，只在末尾补协议后缀：
 *   - 已是 .../messages 或 .../v1/messages：原样使用；
 *   - 以 /v1 结尾：补 /messages；
 *   - 其余：补 /v1/messages。
 */
export const anthropicMessagesUrl = (baseUrl: string): string => {
  const base = String(baseUrl || '')
    .trim()
    .replace(/\/+$/, '')
  if (!base) {
    return ''
  }
  if (/\/messages$/i.test(base)) {
    return base
  }
  return /\/v1$/i.test(base) ? `${base}/messages` : `${base}/v1/messages`
}

/** 构造通用 Anthropic 端点的连接参数（鉴权头双发、带版本头） */
export const anthropicEndpointOf = (config: ProviderConfig) => ({
  url: anthropicMessagesUrl(config.baseUrl),
  apiKey: config.apiKey,
  version: ANTHROPIC_VERSION,
  bearer: true,
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** 内联 base64 图片块（Anthropic 形状）原样保留；file_id 引用的图片/文档丢弃 */
const readImageBlock = (block: Record<string, unknown>): Record<string, unknown> | null => {
  if (block.type !== 'image') {
    return null
  }
  const source = isRecord(block.source) ? block.source : undefined
  if (!source || source.type !== 'base64' || typeof source.data !== 'string' || !source.data) {
    return null
  }
  return {
    type: 'image',
    source: {
      type: 'base64',
      media_type: typeof source.media_type === 'string' ? source.media_type : 'image/png',
      data: source.data,
    },
  }
}

/**
 * v1.1.2：Files API file_id 引用块（reply.ts 只产出 image/document 两种）。
 * 只认 source.type==='file' 且 file_id 非空的形状，命中即原样保留（keepFileBlocks 时）。
 */
const readFileBlock = (block: Record<string, unknown>): Record<string, unknown> | null => {
  if (block.type !== 'image' && block.type !== 'document') {
    return null
  }
  const source = isRecord(block.source) ? block.source : undefined
  if (!source || source.type !== 'file' || typeof source.file_id !== 'string' || !source.file_id) {
    return null
  }
  return block
}

type AnthropicRoleMessage = {
  role: 'user' | 'assistant'
  content: string | Array<Record<string, unknown>>
}

/**
 * store 的 Anthropic 形状消息 → 标准 Anthropic Messages：
 * - latest_reminder 单独取出（折进 system）；
 * - user：文本块合并成字符串、数组里只有内联图片时升级成 content blocks；
 *   file_id 附件（DeepSeek Files API 专属）默认丢弃，keepFileBlocks 时原样保留
 *   （v1.1.2：DeepSeek 官方 anthropic 兼容端点支持 file 引用；泛用 clone 会 400）；
 * - assistant：只回传文本（思考块没有签名，部分 clone 会 400；工具块本就不支持）。
 */
export const toAnthropicMessages = (
  messages: unknown[],
  options: { keepFileBlocks?: boolean } = {}
): { messages: AnthropicRoleMessage[]; reminder: string } => {
  const keepFileBlocks = options.keepFileBlocks === true
  const out: AnthropicRoleMessage[] = []
  let reminder = ''
  for (const raw of messages) {
    if (!isRecord(raw)) {
      continue
    }
    const role = raw.role
    if (role === 'latest_reminder') {
      if (typeof raw.content === 'string' && raw.content.trim()) {
        reminder = raw.content.trim()
      }
      continue
    }
    if (role !== 'user' && role !== 'assistant') {
      continue
    }
    const content = raw.content
    if (typeof content === 'string') {
      if (content.trim()) {
        out.push({ role, content })
      }
      continue
    }
    if (!Array.isArray(content)) {
      continue
    }
    const blocks = content.filter(isRecord)
    if (role === 'assistant') {
      /* v1.2.2：文本 + 客户端 tool_use 原样保留（工具轮临时消息）；带 signature 的
         thinking 也必须按原顺序回传（Anthropic 扩展思考 + tool_result 的硬要求），
         无签名的思考块仍丢弃。纯文本时保持字符串以最大化兼容性。 */
      let text = ''
      const parts: Record<string, unknown>[] = []
      const flushText = () => {
        if (text.trim()) {
          parts.push({ type: 'text', text })
          text = ''
        }
      }
      for (const block of blocks) {
        if (block.type === 'text' && typeof block.text === 'string') {
          text += block.text
        } else if (
          block.type === 'thinking' &&
          typeof block.thinking === 'string' &&
          typeof block.signature === 'string' &&
          block.signature
        ) {
          flushText()
          parts.push({
            type: 'thinking',
            thinking: block.thinking,
            signature: block.signature,
          })
        } else if (
          block.type === 'redacted_thinking' &&
          typeof block.data === 'string' &&
          block.data
        ) {
          flushText()
          parts.push({ type: 'redacted_thinking', data: block.data })
        } else if (
          block.type === 'tool_use' &&
          typeof block.id === 'string' &&
          block.id &&
          typeof block.name === 'string' &&
          block.name
        ) {
          flushText()
          parts.push({
            type: 'tool_use',
            id: block.id,
            name: block.name,
            input: isRecord(block.input) ? block.input : {},
          })
        }
      }
      if (parts.length > 0) {
        if (text.trim()) {
          parts.push({ type: 'text', text })
        }
        out.push({ role, content: parts })
      } else if (text.trim()) {
        out.push({ role, content: text })
      }
      continue
    }
    /* user：tool_result 必须排在文本/图片之前（Anthropic 协议硬要求）；
       普通 user 消息仍是文本在前、图片在后。 */
    let text = ''
    const resultParts: Record<string, unknown>[] = []
    const mediaParts: Record<string, unknown>[] = []
    for (const block of blocks) {
      if (
        block.type === 'tool_result' &&
        typeof block.tool_use_id === 'string' &&
        block.tool_use_id
      ) {
        resultParts.push({
          type: 'tool_result',
          tool_use_id: block.tool_use_id,
          content:
            typeof block.content === 'string'
              ? block.content
              : Array.isArray(block.content)
                ? block.content
                : '',
          ...(block.is_error === true ? { is_error: true } : {}),
        })
        continue
      }
      if (block.type === 'text' && typeof block.text === 'string') {
        text += block.text
        continue
      }
      const image = readImageBlock(block)
      if (image) {
        mediaParts.push(image)
        continue
      }
      // v1.1.2：Files API file_id 引用（image/document）——keepFileBlocks 时原样保留；
      // 泛用 clone（Coding Plan 等）不认 file 块会整轮 400，所以默认仍丢弃
      if (keepFileBlocks) {
        const fileBlock = readFileBlock(block)
        if (fileBlock) {
          mediaParts.push(fileBlock)
        }
      }
    }
    const parts = [
      ...resultParts,
      ...(text.trim() ? [{ type: 'text', text }] : []),
      ...mediaParts,
    ]
    if (parts.length) {
      out.push({ role, content: parts })
    } else if (text.trim()) {
      out.push({ role, content: text })
    }
  }
  return { messages: out, reminder }
}

/** 把 latest_reminder 环境快照折进 system（已有【当前时间】块时不重复） */
export const systemWithAnthropicReminder = (system: string, reminder: string): string => {
  const base = String(system ?? '')
  if (!reminder || base.includes('【当前时间】') || base.includes('[Current time]')) {
    return base
  }
  return `${base.trim()}\n\n【环境】${reminder}`.trim()
}

/** 客户端工具定义 → Anthropic Messages 的 tools（无 type 字段） */
const toAnthropicTools = (tools: ClientToolDefinition[] | undefined) =>
  (tools ?? []).map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.input_schema,
  }))

/** 客户端工具选择 → Anthropic tool_choice */
const toAnthropicToolChoice = (choice: ClientToolChoice | undefined) => {
  if (!choice || choice === 'auto') {
    return undefined
  }
  if (choice === 'none') {
    return { type: 'none' as const }
  }
  if (choice === 'required') {
    return { type: 'any' as const }
  }
  return { type: 'tool' as const, name: choice.name }
}

/** 通用 Anthropic 流式对话；400 按「去思考 / 降 max_tokens」各降级一次 */
export async function* streamAnthropic(
  config: ProviderConfig,
  body: TextRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  /* v1.1.2：file_id 引用块只在 DeepSeek 官方口径（isDeepseekLikeProvider：kind='deepseek'
     或 baseUrl 指向 deepseek.com）下保留——DeepSeek 的 anthropic 兼容端点支持 Files API
     的 file 引用；其余泛用 clone 不认 file 块，发出去整轮 400，默认丢弃。
     下面的 400 降级阶梯只动 thinking/custom/max_tokens，不回退这里的取舍。 */
  const converted = toAnthropicMessages(body.messages, {
    keepFileBlocks: isDeepseekLikeProvider(config),
  })
  const system = systemWithAnthropicReminder(body.system, converted.reminder)
  const model = config.model || body.model
  /* 设置里的「思考参数（高级）」自定义 JSON：对 Anthropic 兼容端点同样生效（v0.2.3）。
     各厂商 Messages 兼容面的思考字段并不统一（Anthropic 官方 thinking.budget_tokens、
     StepFun Messages 用 output_config.effort、部分 clone 只认 effort 档），自动映射
     没法全覆盖；这里把用户自定义 JSON 原样并进请求体，用户可精确补字段。 */
  const customParams = parseThinkingParams(useSettings.getState().thinkingParams) ?? {}
  const build = (
    maxTokens: number,
    thinking: boolean,
    withCustom: boolean
  ): AnthropicStreamBody => ({
    model,
    system,
    messages: converted.messages,
    max_tokens: maxTokens,
    ...(thinking ? { thinking: { type: 'enabled' as const } } : {}),
    ...(body.tools && body.tools.length > 0
      ? {
          tools: toAnthropicTools(body.tools),
          ...(toAnthropicToolChoice(body.toolChoice)
            ? { tool_choice: toAnthropicToolChoice(body.toolChoice) }
            : {}),
        }
      : {}),
    ...(withCustom ? customParams : {}),
  })
  /* 降级序列（从「全带」到「只留协议必需」）：各家 clone 对可选字段支持不一致，
     硬发会让整轮 400。只要还拿得到 400 就降一档再试；401/403/429/网络/流中断
     原样抛出（重试没有意义）——与 OpenAI 适配器的「去参数重试」同款口径：
     可选增强不能拖垮整轮。 */
  const attempts: { maxTokens: number; thinking: boolean; custom: boolean }[] = [
    { maxTokens: MAX_TOKENS, thinking: !!body.thinking, custom: true },
    { maxTokens: MAX_TOKENS, thinking: false, custom: true },
    { maxTokens: MAX_TOKENS_FALLBACK, thinking: false, custom: false },
  ]
  for (let index = 0; index < attempts.length; index += 1) {
    const attempt = attempts[index]
    try {
      yield* streamAnthropicAt(
        anthropicEndpointOf(config),
        build(attempt.maxTokens, attempt.thinking, attempt.custom),
        signal
      )
      return
    } catch (error) {
      const failed = error instanceof ApiError ? error : null
      const last = index === attempts.length - 1
      // 工具拒绝必须原样抛给 store：由 store 换成标签方言并补注入标签教学，
      // 在这里静默去掉 tools 会让模型既没有工具也没有标签知识。
      if (
        failed?.status === 400 &&
        body.tools &&
        body.tools.length > 0 &&
        looksLikeToolRejection(failed.message)
      ) {
        throw error
      }
      // 非 400（鉴权/限流/网络/流中断）或已无降级余地：原样抛出
      if (!failed || failed.status !== 400 || last) {
        throw error
      }
      // 400 一律降一档再试：下一档会更保守（去思考 → 去自定义参数 + 降 max_tokens）。
      // 真正的原因不吞：三次都失败时最后一条错误会原样抛给界面/监控台。
    }
  }
  throw new ApiError('protocol', 'anthropic retry exhausted')
}

/** 校验 Key/地址：优先 GET {base}/v1/models、再试 {base}/models；
 *  两个都 404/405 时视为「端点不提供 models 列表」（部分 Claude Code 兼容口如此），
 *  按连通处理；401/403/网络错误照常抛出。 */
export const verifyAnthropicKey = async (
  config: ProviderConfig,
  signal?: AbortSignal
): Promise<void> => {
  if (!config.apiKey) {
    throw new Error('missing-key')
  }
  const base = String(config.baseUrl || '')
    .trim()
    .replace(/\/+$/, '')
  if (!base) {
    throw new Error('missing-base-url')
  }
  const candidates = /\/v1$/i.test(base)
    ? [`${base}/models`, `${base.slice(0, -3)}/models`]
    : [`${base}/v1/models`, `${base}/models`]
  let reachable = false
  for (const url of candidates) {
    try {
      await requestProxied(url, {
        method: 'GET',
        headers: {
          'x-api-key': config.apiKey,
          Authorization: `Bearer ${config.apiKey}`,
          'anthropic-version': ANTHROPIC_VERSION,
        },
        signal,
      })
      return
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 405)) {
        reachable = true
        continue
      }
      throw error
    }
  }
  if (!reachable) {
    throw new ApiError('protocol', 'models endpoint unavailable')
  }
}
