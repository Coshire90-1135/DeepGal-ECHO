/**
 * OpenAI 兼容适配器：POST {baseUrl}/chat/completions（stream）。
 * 产出 Anthropic 兼容形状的流事件，让 store 的 applyEvent 及整套下游零改动。
 * 附件（Files API file_id）上传仍走 DeepSeek 的 Files API，但 chat.completions 没有
 * 文件引用语法——v1.1.2 起请求期把 file 图片块转回 base64 内联（本地原件登记表优先，
 * Files content 端点兜底），document 块与转换失败的块丢弃；人设主立绘在新剧情首条消息里
 * 以 Anthropic 形状的内联图片块（source.type==='base64'）下发，这里转成 OpenAI 的
 * image_url part（所有供应商共用这条路）。thinking/search 工具不转发。
 */
import { ApiError, fetchFileContent, requestProxied } from '../client.js'
import { proxyFetch } from '../networkProxy.js'
import { readServerSentEvents } from '../sse.js'
import type { ClientToolChoice, ClientToolDefinition, MessageStreamEvent } from '../types.js'
import { getLocalFile } from '../../attachments.js'
import { useSettings } from '../../settings.js'
import {
  looksLikeToolRejection,
  resolveThinkingParams,
  type ThinkingParams,
} from './types.js'
import type { ProviderConfig, TextRequest } from './types.js'

/** OpenAI 内容块：纯文本消息仍用字符串 content（别家兼容性最好），带图才升级成数组 */
type OpenAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }
type OpenAIToolCall = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}
type OpenAIMessage =
  | {
      role: 'system' | 'user'
      content: string | OpenAIContentPart[]
    }
  | {
      role: 'assistant'
      content: string | null
      tool_calls?: OpenAIToolCall[]
    }
  | { role: 'tool'; tool_call_id: string; content: string }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** 内联图片块（Anthropic 形状 base64）→ OpenAI image_url part；非 base64（如 file_id）忽略 */
const readImagePart = (block: Record<string, unknown>): OpenAIContentPart | null => {
  const source = isRecord(block.source) ? block.source : undefined
  if (!source || source.type !== 'base64') {
    return null
  }
  const data = typeof source.data === 'string' ? source.data : ''
  if (!data) {
    return null
  }
  const mediaType =
    typeof source.media_type === 'string' && source.media_type ? source.media_type : 'image/png'
  return { type: 'image_url', image_url: { url: `data:${mediaType};base64,${data}` } }
}

/* ------------------------------------------------------------------ */
/* Files API file_id 图片块 → base64 内联（v1.1.2）                     */
/* ------------------------------------------------------------------ */
/**
 * chat.completions 没有文件引用语法，Files API 的 file_id 图片块（Anthropic 形状
 * source.type==='file'）直接发过去必被服务端忽略——用户实测「第一张图（内联立绘）看得见，
 * 后续发的附件图看不见」。请求期按两条路取原件转 base64：
 * 1) attachments.ts 的本地原件登记表（本页面生命周期内上传过的都命中）；
 * 2) 表里没有（刷新/重开 App 后）→ DeepSeek Files content 端点拉原件。
 *    端点未实测：任何失败只 console.warn + 跳过该块，绝不让整轮对话失败。
 * 产物统一成 Anthropic base64 图片块——后面的 toOpenAIMessages/readImagePart 会把它
 * 转成 image_url part，纯文本兜底重试（includeImages:false）也能一并剥掉。
 */
const fileImageToBase64 = async (
  fileId: string,
  apiKey: string,
  signal: AbortSignal
): Promise<{ media_type: string; data: string } | null> => {
  let blob: Blob | undefined = getLocalFile(fileId)
  if (!blob) {
    try {
      // 鉴权用设置里的 DeepSeek Key：附件都是用它传上去的，file_id 归属同一账号
      blob = await fetchFileContent(apiKey, fileId, signal)
    } catch (error) {
      if (signal.aborted) {
        throw error
      }
      // 端点未实测（文档口径）：取件失败只降级，不拦整轮
      // eslint-disable-next-line no-console
      console.warn(`[openai] fetch file image ${fileId} failed, block dropped`, error)
      return null
    }
  }
  try {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error ?? new Error('file-read-failed'))
      reader.readAsDataURL(blob)
    })
    const match = /^data:[^;,]*;base64,([\s\S]+)$/.exec(dataUrl)
    if (!match) {
      // eslint-disable-next-line no-console
      console.warn(`[openai] file image ${fileId} is not base64-decodable, block dropped`)
      return null
    }
    const mime = blob.type
    return { media_type: /^image\//.test(mime) ? mime : 'image/png', data: match[1] }
  } catch (error) {
    if (signal.aborted) {
      throw error
    }
    // eslint-disable-next-line no-console
    console.warn(`[openai] decode file image ${fileId} failed, block dropped`, error)
    return null
  }
}

/**
 * 请求副本预转换：user 消息里的 file_id 图片块尽量转成 base64 内联，其余块原样保留；
 * document 块与转换失败的图片块维持丢弃。返回失败张数，调用方 console.warn 留痕
 * （监控台的 chat 埋点在 store 层组装，适配器拿不到 detail，故不掺进去）。
 */
const inlineFileImages = async (
  messages: unknown[],
  apiKey: string,
  signal: AbortSignal
): Promise<{ messages: unknown[]; failed: number }> => {
  let failed = 0
  const out: unknown[] = []
  for (const raw of messages) {
    if (!isRecord(raw) || raw.role !== 'user' || !Array.isArray(raw.content)) {
      out.push(raw)
      continue
    }
    const content: unknown[] = []
    for (const block of raw.content) {
      if (
        !isRecord(block) ||
        block.type !== 'image' ||
        !isRecord(block.source) ||
        block.source.type !== 'file' ||
        typeof block.source.file_id !== 'string' ||
        !block.source.file_id
      ) {
        content.push(block)
        continue
      }
      const inlined = await fileImageToBase64(block.source.file_id, apiKey, signal)
      if (inlined) {
        content.push({ type: 'image', source: { type: 'base64', ...inlined } })
      } else {
        failed += 1
      }
    }
    out.push({ ...raw, content })
  }
  return { messages: out, failed }
}

/**
 * Anthropic 形状 → OpenAI 消息。latest_reminder 是 DeepSeek 私有角色，
 * OpenAI 兼容服务不认，不能原样转发；但里面的日期/星期/地点是模型判断
 * 「今天」的依据，直接丢会让它退回训练截止日（联网搜索全是旧闻）。
 * 现行做法：system prompt 已由 buildSystemPrompt 注入【当前时间】，
 * 这里再把最后一条快照折成 system 末尾的环境说明做兜底（没有时间块时生效）。
 *
 * 内容块：纯文本消息保持字符串 content（OpenAI 之外的服务对字符串最宽容）；
 * 带内联图片块的消息升级成 content parts，图片按原顺序展开，相邻文本块合并。
 * includeImages=false 时丢弃图片块（纯文本模型 400 兜底重试用，文字原样保留）。
 */
/** 工具结果块的内容 → 字符串（Anthropic 允许字符串或内容块数组） */
const toolResultText = (content: unknown): string => {
  if (typeof content === 'string') {
    return content
  }
  if (!Array.isArray(content)) {
    return ''
  }
  return content
    .filter(isRecord)
    .map((block) => (block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .join('')
}

/**
 * Anthropic 形状 → OpenAI 消息（v1.2.2 增补工具轮）：
 * - assistant 的 tool_use 块 → OpenAI tool_calls（arguments 为 JSON 字符串）；
 * - user 的 tool_result 块 → 独立 role:"tool" 消息（OpenAI 协议要求 tool 消息
 *   紧跟在带 tool_calls 的 assistant 之后）；
 * - 普通文本/图片转换逻辑不变。
 * 工具轮只存在于当前请求的临时 messages 里，落盘历史永远不含这些块。
 */
export const toOpenAIMessages = (
  system: string,
  messages: unknown[],
  options: { includeImages?: boolean } = {}
): OpenAIMessage[] => {
  const includeImages = options.includeImages !== false
  const out: OpenAIMessage[] = []
  let latestReminder = ''
  for (const message of messages) {
    if (!isRecord(message)) {
      continue
    }
    const role = message.role
    if (role === 'latest_reminder') {
      if (typeof message.content === 'string' && message.content.trim()) {
        latestReminder = message.content.trim()
      }
      continue
    }
    if (role === 'tool') {
      if (typeof message.tool_call_id === 'string' && message.tool_call_id) {
        out.push({
          role: 'tool',
          tool_call_id: message.tool_call_id,
          content: toolResultText(message.content),
        })
      }
      continue
    }
    if (role !== 'user' && role !== 'assistant') {
      continue
    }
    const content = message.content
    if (role === 'assistant') {
      let text = ''
      const calls: OpenAIToolCall[] = []
      if (typeof content === 'string') {
        text = content
      } else if (Array.isArray(content)) {
        for (const block of content.filter(isRecord)) {
          if (block.type === 'text' && typeof block.text === 'string') {
            text += block.text
          } else if (block.type === 'tool_use' && typeof block.id === 'string' && block.id) {
            calls.push({
              id: block.id,
              type: 'function',
              function: {
                name: typeof block.name === 'string' ? block.name : '',
                arguments: JSON.stringify(isRecord(block.input) ? block.input : {}),
              },
            })
          }
        }
      }
      if (calls.length > 0) {
        out.push({ role: 'assistant', content: text.trim() ? text : null, tool_calls: calls })
      } else if (text.trim()) {
        out.push({ role: 'assistant', content: text })
      }
      continue
    }
    // user：tool_result 必须先拆成 role:"tool"，其余文本/图片照旧
    const toolMessages: OpenAIMessage[] = []
    let text = ''
    let parts: OpenAIContentPart[] | null = null
    if (typeof content === 'string') {
      text = content
    } else if (Array.isArray(content)) {
      const collected: OpenAIContentPart[] = []
      for (const block of content.filter(isRecord)) {
        if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
          toolMessages.push({
            role: 'tool',
            tool_call_id: block.tool_use_id,
            content: toolResultText(block.content),
          })
          continue
        }
        if (block.type === 'text' && typeof block.text === 'string') {
          if (!block.text) {
            continue
          }
          const last = collected.at(-1)
          if (last?.type === 'text') {
            last.text += block.text
          } else {
            collected.push({ type: 'text', text: block.text })
          }
        } else if (block.type === 'image' && includeImages) {
          const part = readImagePart(block)
          if (part) {
            collected.push(part)
          }
        }
      }
      if (collected.some((part) => part.type === 'image_url')) {
        parts = collected
      } else {
        text = collected.map((part) => (part.type === 'text' ? part.text : '')).join('')
      }
    }
    out.push(...toolMessages)
    if (parts) {
      out.push({ role: 'user', content: parts })
    } else if (text.trim()) {
      out.push({ role: 'user', content: text })
    }
  }
  const hasTimeBlock = system.includes('【当前时间】') || system.includes('[Current time]')
  if (latestReminder && !hasTimeBlock) {
    out.unshift({
      role: 'system',
      content: `${system.trim()}\n\n【环境】${latestReminder}`.trim(),
    })
  } else if (system.trim()) {
    out.unshift({ role: 'system', content: system })
  }
  return out
}

/** 客户端工具定义 → OpenAI function 工具 */
const toOpenAITools = (tools: ClientToolDefinition[] | undefined) =>
  (tools ?? []).map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.input_schema,
    },
  }))

/** 客户端工具选择 → OpenAI tool_choice */
const toOpenAIToolChoice = (choice: ClientToolChoice | undefined) => {
  if (!choice) {
    return undefined
  }
  if (choice === 'auto' || choice === 'none' || choice === 'required') {
    return choice
  }
  return { type: 'function' as const, function: { name: choice.name } }
}

const TEXT_INDEX = 0
const THINK_INDEX = 1
/** 合成来源块用的独立序号（text/thinking 之后），不与真实流内容冲突 */
const SEARCH_USE_INDEX = 2
const SEARCH_RESULT_INDEX = 3

/**
 * OpenRouter web 插件的流内引用（annotations）：官方格式是
 * {type:'url_citation', url_citation:{url,title,content,start_index,end_index}}；
 * 兼容平铺 {type:'url_citation', url, title, content} 的写法。
 */
const readUrlCitation = (value: unknown): { url: string; title: string; content: string } | null => {
  if (!isRecord(value)) {
    return null
  }
  const inner = isRecord(value.url_citation) ? value.url_citation : value
  if (typeof inner.url !== 'string' || !inner.url) {
    return null
  }
  return {
    url: inner.url,
    title: typeof inner.title === 'string' && inner.title ? inner.title : inner.url,
    content: typeof inner.content === 'string' ? inner.content : '',
  }
}

/** 正文增量：标准是字符串；个别代理用 content parts 数组下发，按 text part 拼接 */
const readContentChunks = (content: unknown): string[] => {
  if (typeof content === 'string') {
    return content ? [content] : []
  }
  if (!Array.isArray(content)) {
    return []
  }
  const chunks: string[] = []
  for (const part of content) {
    if (isRecord(part) && typeof part.text === 'string' && part.text) {
      chunks.push(part.text)
    }
  }
  return chunks
}

/** OpenRouter reasoning_details 数组里的单条：reasoning.text → text，reasoning.summary → summary */
const readReasoningDetail = (item: unknown): string => {
  if (!isRecord(item)) {
    return ''
  }
  if (typeof item.text === 'string') {
    return item.text
  }
  if (typeof item.summary === 'string') {
    return item.summary
  }
  return ''
}

/**
 * 从 delta 里取思考文本，兼容四种已知口径（优先字符串字段，最后才是数组）：
 * reasoning_content（DeepSeek/Qwen/vLLM/硅基流动/火山方舟）、reasoning（OpenRouter
 * 字符串形式或对象）、thinking（部分代理平铺 Anthropic 字段）、reasoning_details
 * （OpenRouter 结构化数组，元素 type 为 reasoning.text / reasoning.summary）。
 */
const readThinkingDelta = (delta: Record<string, unknown>): string => {
  if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
    return delta.reasoning_content
  }
  if (typeof delta.reasoning === 'string' && delta.reasoning) {
    return delta.reasoning
  }
  if (isRecord(delta.reasoning)) {
    const text = readReasoningDetail(delta.reasoning)
    if (text) {
      return text
    }
  }
  if (typeof delta.thinking === 'string' && delta.thinking) {
    return delta.thinking
  }
  if (Array.isArray(delta.reasoning_details)) {
    return delta.reasoning_details.map(readReasoningDetail).join('')
  }
  return ''
}

/** 首个 delta 前自动补 content_block_start */
class BlockEmitter {
  private textStarted = false
  private thinkStarted = false
  private closed = false

  constructor(private readonly emit: (event: MessageStreamEvent) => void) {}

  text(chunk: string) {
    if (!chunk) {
      return
    }
    if (!this.textStarted) {
      this.textStarted = true
      this.emit({ type: 'content_block_start', index: TEXT_INDEX, content_block: { type: 'text', text: '' } } as MessageStreamEvent)
    }
    this.emit({
      type: 'content_block_delta',
      index: TEXT_INDEX,
      delta: { type: 'text_delta', text: chunk },
    } as MessageStreamEvent)
  }

  thinking(chunk: string) {
    if (!chunk) {
      return
    }
    if (!this.thinkStarted) {
      this.thinkStarted = true
      this.emit({ type: 'content_block_start', index: THINK_INDEX, content_block: { type: 'thinking', thinking: '' } } as MessageStreamEvent)
    }
    this.emit({
      type: 'content_block_delta',
      index: THINK_INDEX,
      delta: { type: 'thinking_delta', thinking: chunk },
    } as MessageStreamEvent)
  }

  /** 关闭已打开的 text/thinking 块；工具块必须在它们之后下发，避免协议索引交错 */
  *close(): Generator<MessageStreamEvent> {
    if (this.closed) {
      return
    }
    this.closed = true
    if (this.thinkStarted) {
      yield { type: 'content_block_stop', index: THINK_INDEX } as MessageStreamEvent
    }
    if (this.textStarted) {
      yield { type: 'content_block_stop', index: TEXT_INDEX } as MessageStreamEvent
    }
  }

  *end(stopReason: 'end_turn' | 'max_tokens' | 'refusal' | 'tool_use'): Generator<MessageStreamEvent> {
    yield { type: 'message_delta', delta: { stop_reason: stopReason } } as MessageStreamEvent
    yield { type: 'message_stop' } as MessageStreamEvent
  }

  *finish(stopReason: 'end_turn' | 'max_tokens' | 'refusal'): Generator<MessageStreamEvent> {
    yield* this.close()
    yield* this.end(stopReason)
  }
}

/* <think>…</think> 标签兜底（v1.0.0.Prev）：部分聚合站/模型把思考以纯文本标签
   包在 content 里而不是走 reasoning 字段。流式状态机按标签切换 text/thinking，
   标签可能跨 chunk——尾部与标签前缀重叠的字节先扣留，下个 chunk 合并后再判。
   流结束 flush 把扣留尾巴按当前模式如实输出，不丢字。 */
type TagPiece = { kind: 'text' | 'think'; content: string }

const partialSuffixLen = (buf: string, tag: string): number => {
  const max = Math.min(tag.length - 1, buf.length)
  for (let len = max; len > 0; len--) {
    if (buf.endsWith(tag.slice(0, len))) return len
  }
  return 0
}

class ThinkTagSplitter {
  private mode: 'text' | 'think' = 'text'
  private tail = ''

  feed(chunk: string): TagPiece[] {
    const out: TagPiece[] = []
    let buf = this.tail + chunk
    this.tail = ''
    while (buf) {
      if (this.mode === 'text') {
        const i = buf.indexOf('<think>')
        if (i >= 0) {
          if (i > 0) out.push({ kind: 'text', content: buf.slice(0, i) })
          this.mode = 'think'
          buf = buf.slice(i + 7)
          continue
        }
        const keep = partialSuffixLen(buf, '<think>')
        const emitLen = buf.length - keep
        if (emitLen > 0) out.push({ kind: 'text', content: buf.slice(0, emitLen) })
        this.tail = buf.slice(emitLen)
        buf = ''
      } else {
        const i = buf.indexOf('</think>')
        if (i >= 0) {
          if (i > 0) out.push({ kind: 'think', content: buf.slice(0, i) })
          this.mode = 'text'
          buf = buf.slice(i + 8)
          continue
        }
        const keep = partialSuffixLen(buf, '</think>')
        const emitLen = buf.length - keep
        if (emitLen > 0) out.push({ kind: 'think', content: buf.slice(0, emitLen) })
        this.tail = buf.slice(emitLen)
        buf = ''
      }
    }
    return out
  }

  flush(): TagPiece[] {
    const rest = this.tail
    this.tail = ''
    return rest ? [{ kind: this.mode, content: rest }] : []
  }
}

/** 用 GET {baseUrl}/models 校验 Key（OpenRouter/Moonshot/GLM 等均支持） */
export const verifyOpenaiKey = async (
  config: ProviderConfig,
  signal?: AbortSignal
): Promise<void> => {
  // v0.2.3：本地有转发代理时走代理（部分端点 /models 也不带 CORS 头），否则直连
  await requestProxied(`${config.baseUrl.replace(/\/$/, '')}/models`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${config.apiKey}` },
    signal,
  })
}

/* 思考参数按供应商/模型映射见 providers/types.ts（autoThinkingParamsFor），
   非 2xx 兜底见下方 streamOpenai 的「去参数重试」。 */
/** 非 2xx 的错误详情：优先取 JSON 里的 error.message，退化为响应原文 */
const readHttpError = async (response: Response): Promise<{ message: string; status: number }> => {
  const text = await response.text().catch(() => '')
  let message = text || response.statusText
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } }
    if (parsed.error?.message) {
      message = parsed.error.message
    }
  } catch {
    // 非 JSON 错误体展示原文
  }
  return { message, status: response.status }
}

/**
 * 400 是否像「不认识我们发的思考参数字段」：各家的报错文案不一样
 * （OpenAI 风格 unrecognized/unsupported argument，国内厂商多为「不支持/无效参数」），
 * 命中就认为去掉思考参数重试一次有意义。真正与参数无关的 400（如模型名错）
 * 重试也会再失败，用户看到的仍是第二次的错误信息，不影响判错。
 */
const looksLikeParamRejection = (message: string): boolean =>
  /unknown|unsupported|unrecognized|unexpected|not allowed|extra (?:field|input|argument|propert)|additional propert|invalid|illegal|不支持|未知|无效|不合法|无法识别|多余/i.test(
    message
  )

/**
 * 400 是否像「这个模型/网关不认图片输入」（纯文本模型收到 image_url 的典型报错）。
 * 命中就去掉内联图片重试一次：新剧情首条消息的主立绘是锦上添花，不能因为它让整轮失败。
 */
const looksLikeImageRejection = (message: string): boolean =>
  /image|vision|multimodal|multi-?modal|图片|图像/i.test(message) ||
  (/content/i.test(message) && /unsupported|not supported|invalid|cannot|不允许|不支持|无效/i.test(message))

/** 流式对话；网关没发 finish_reason 时按 end_turn 收尾 */
export async function* streamOpenai(
  config: ProviderConfig,
  body: TextRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  const url = `${config.baseUrl.replace(/\/$/, '')}/chat/completions`
  /* v1.1.2：先把 Files API file_id 图片块转成 base64 内联（OpenAI 协议没有文件引用语法）。
     转换失败只 console.warn + 跳过该块，不让整轮失败；同步转换可 await，AbortSignal
     一路传入（取件请求可中止，FileReader 本身不可中止但极快）。 */
  const { messages: withInlinedImages, failed: inlineFailed } = await inlineFileImages(
    body.messages,
    useSettings.getState().apiKey ?? '',
    signal
  )
  if (inlineFailed > 0) {
    // eslint-disable-next-line no-console
    console.warn(`[openai] ${inlineFailed} file image(s) could not be inlined and were dropped`)
  }
  const messagesWithImages = toOpenAIMessages(body.system, withInlinedImages)
  const hasImageInput = messagesWithImages.some(
    (message) =>
      Array.isArray(message.content) && message.content.some((part) => part.type === 'image_url')
  )
  // 纯文本兜底版本：模型/网关不认图片输入时用它重试（主立绘是锦上添花，不能拖垮整轮）
  const textOnlyMessages = hasImageInput
    ? toOpenAIMessages(body.system, body.messages, { includeImages: false })
    : messagesWithImages
  const model = config.model || body.model
  // 深度思考开关按供应商口径转发（v0.2.2 扩展覆盖），再叠加设置里的自定义 JSON
  const thinkingParams = resolveThinkingParams(
    config.baseUrl,
    model,
    body.thinking,
    useSettings.getState().thinkingParams
  )
  let useThinkingParams = Object.keys(thinkingParams).length > 0
  let useImages = hasImageInput
  const post = async (messages: OpenAIMessage[], params: ThinkingParams): Promise<Response> => {
    try {
      // v0.2.3：本地有转发代理时走同源代理（第三方端点大多无 CORS 头），否则直连
      return await proxyFetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({
          // 供应商编辑器里配的模型名优先；body.model 是 store 的 DeepSeek 兜底常量，不能盖掉它
          model,
          stream: true,
          messages,
          // OpenRouter 自带联网：服务端搜索，引用以 annotations 流回来
          ...(body.searchExecution === 'openrouter'
            ? { plugins: [{ id: 'web', max_results: 5 }] }
            : {}),
          ...(body.tools && body.tools.length > 0
            ? {
                tools: toOpenAITools(body.tools),
                ...(toOpenAIToolChoice(body.toolChoice)
                  ? { tool_choice: toOpenAIToolChoice(body.toolChoice) }
                  : {}),
              }
            : {}),
          ...params,
        }),
        signal,
      })
    } catch (error) {
      if (signal.aborted) {
        throw error
      }
      throw new ApiError('network', error instanceof Error ? error.message : String(error))
    }
  }
  let response = await post(messagesWithImages, thinkingParams)
  /* 400 兜底（最多两次降级）：供应商不认识我们自动发的思考参数字段 / 纯文本模型
     不认内联图片时，去掉对应部分重试，避免整个回合因为「可选增强」失败。
     先判图片再判参数：报错明确提到 image 就先只去图，不影响用户显式打开思考的语义。
     重试仍失败就报最后一次的错误。 */
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (response.ok || response.status !== 400 || (!useThinkingParams && !useImages)) {
      break
    }
    const failed = await readHttpError(response)
    /* 工具拒绝必须原样抛给 store：只有 store 知道该换成标签方言重发并补注入
       标签教学；在这里静默去掉 tools 会让模型既没有工具也没有标签知识。 */
    if (body.tools && body.tools.length > 0 && looksLikeToolRejection(failed.message)) {
      throw new ApiError('http', failed.message, failed.status)
    }
    const imageRejected = useImages && looksLikeImageRejection(failed.message)
    const paramsRejected = useThinkingParams && looksLikeParamRejection(failed.message)
    if (!imageRejected && !paramsRejected) {
      throw new ApiError('http', failed.message, failed.status)
    }
    if (imageRejected) {
      useImages = false
    } else {
      useThinkingParams = false
    }
    response = await post(useImages ? messagesWithImages : textOnlyMessages, useThinkingParams ? thinkingParams : {})
  }
  if (!response.ok) {
    const failed = await readHttpError(response)
    throw new ApiError('http', failed.message, failed.status)
  }
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw new ApiError('protocol', '', response.status)
  }

  const events: MessageStreamEvent[] = []
  const emitter = new BlockEmitter((event) => events.push(event))
  const splitter = new ThinkTagSplitter()
  let stopReason: 'end_turn' | 'max_tokens' | 'refusal' | 'tool_use' = 'end_turn'
  /** OpenRouter web 插件的流内引用；同一 URL 以后到为准 */
  const citations = new Map<string, { title: string; content: string }>()
  /** 流式 tool_calls 按 index 分组：id/name 只在首片出现，arguments 分片累加 */
  const toolCalls = new Map<number, { id: string; name: string; arguments: string }>()

  for await (const { data } of readServerSentEvents(response.body, signal)) {
    const trimmed = data.trim()
    if (!trimmed || trimmed === '[DONE]') {
      continue
    }
    let payload: unknown
    try {
      payload = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!isRecord(payload)) {
      continue
    }
    if (isRecord(payload.error)) {
      throw new ApiError(
        'stream',
        typeof payload.error.message === 'string' ? payload.error.message : trimmed
      )
    }
    const choices = Array.isArray(payload.choices) ? payload.choices : []
    const choice = isRecord(choices[0]) ? choices[0] : undefined
    const delta = isRecord(choice?.delta) ? choice.delta : undefined
    if (delta) {
      for (const chunk of readContentChunks(delta.content)) {
        for (const piece of splitter.feed(chunk)) {
          if (piece.kind === 'think') emitter.thinking(piece.content)
          else emitter.text(piece.content)
        }
      }
      // 思考链字段各家口径：DeepSeek/Qwen/vLLM 系用 reasoning_content；OpenRouter 用
      // reasoning（字符串）或 reasoning_details（数组，text/summary 两种条目）；部分
      // 代理把 Anthropic 形状的 thinking 直接平铺。只取最先命中的一个，避免同一段
      // 思考被重复喂两遍。
      emitter.thinking(readThinkingDelta(delta))
      // 工具调用增量：index 分组；后续分片 id/name 为 null 时不能覆盖已有值
      if (Array.isArray(delta.tool_calls)) {
        for (const raw of delta.tool_calls) {
          if (!isRecord(raw)) {
            continue
          }
          const index = Number.isSafeInteger(raw.index) ? Number(raw.index) : 0
          const current = toolCalls.get(index) ?? { id: '', name: '', arguments: '' }
          if (typeof raw.id === 'string' && raw.id) {
            current.id = raw.id
          }
          const fn = isRecord(raw.function) ? raw.function : undefined
          if (typeof fn?.name === 'string' && fn.name) {
            current.name = fn.name
          }
          if (typeof fn?.arguments === 'string' && fn.arguments) {
            current.arguments += fn.arguments
          }
          toolCalls.set(index, current)
        }
      }
    }
    if (Array.isArray(delta?.annotations)) {
      for (const item of delta.annotations) {
        const citation = readUrlCitation(item)
        if (citation) {
          citations.set(citation.url, { title: citation.title, content: citation.content })
        }
      }
    }
    const reason = choice?.finish_reason
    if (typeof reason === 'string' && reason) {
      stopReason =
        reason === 'length'
          ? 'max_tokens'
          : reason === 'content_filter'
            ? 'refusal'
            : reason === 'tool_calls' || reason === 'function_call'
              ? 'tool_use'
              : 'end_turn'
    }
    for (const event of events.splice(0, events.length)) {
      yield event
    }
  }
  // OpenRouter 的来源在流内以 annotations 出现；归并成协议形状的来源块对，
  // 让回复存储、原版聊天 UI 的来源网格与舞台来源条走同一套下游。
  if (body.searchExecution === 'openrouter' && citations.size > 0) {
    // 最后一条用户消息可能就是带主立绘的 content parts，取其中的文本块当搜索词
    const lastUser = [...messagesWithImages]
      .reverse()
      .find((message) => message.role === 'user')?.content
    const query =
      typeof lastUser === 'string'
        ? lastUser
        : (lastUser ?? [])
            .map((part) => (part.type === 'text' ? part.text : ''))
            .join('')
            .trim()
    const id = `chatbox_srch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
    yield {
      type: 'content_block_start',
      index: SEARCH_USE_INDEX,
      content_block: {
        type: 'server_tool_use',
        id,
        name: 'deepseek_web_search',
        kind: 'search',
        caller: { type: 'direct' },
        input: { action: 'search', queries: [query.slice(0, 120)] },
      },
    } as MessageStreamEvent
    yield { type: 'content_block_stop', index: SEARCH_USE_INDEX } as MessageStreamEvent
    yield {
      type: 'content_block_start',
      index: SEARCH_RESULT_INDEX,
      content_block: {
        type: 'web_search_tool_result',
        tool_use_id: id,
        kind: 'search',
        content: [...citations.entries()].map(([url, citation]) => ({
          type: 'web_search_result' as const,
          title: citation.title,
          url,
          snippet: citation.content.replace(/\s+/g, ' ').slice(0, 300),
          site_name: null,
          site_icon: null,
          encrypted_content: '',
          page_age: null,
        })),
      },
    } as MessageStreamEvent
    yield { type: 'content_block_stop', index: SEARCH_RESULT_INDEX } as MessageStreamEvent
  }
  // <think> 状态机的扣留尾巴按当前模式如实输出（模型忘写 </think> 时整段算思考）
  for (const piece of splitter.flush()) {
    if (piece.kind === 'think') emitter.thinking(piece.content)
    else emitter.text(piece.content)
  }
  // flush 产生的事件先进了 events 缓冲，必须在这里吐出去；否则工具分支/正常收尾
  // 前的最后一段文本会静默丢失（以半截 <think 前缀结尾时必现）
  for (const event of events.splice(0, events.length)) {
    yield event
  }
  const calls = [...toolCalls.entries()]
    .sort(([a], [b]) => a - b)
    .map(([index, call]) => ({ ...call, index }))
    .filter((call) => call.name)
  if (calls.length > 0) {
    /* 工具块在 text/thinking 关闭后原子下发（input 已是完整 JSON）：下游 ToolUse
       解析不需要 input_json_delta 的流式状态，store 的累加器也能直接拿到完整参数。
       索引从 10 起，避开 text(0)/thinking(1)/搜索块(2,3)。 */
    yield* emitter.close()
    for (let i = 0; i < calls.length; i += 1) {
      const call = calls[i]
      let input: Record<string, unknown> = {}
      try {
        const parsed: unknown = JSON.parse(call.arguments || '{}')
        if (isRecord(parsed)) {
          input = parsed
        }
      } catch {
        // 参数不是合法 JSON：保留空对象，由 store 校验后回错误 tool_result
      }
      const index = 10 + i
      yield {
        type: 'content_block_start',
        index,
        content_block: {
          type: 'tool_use',
          id: call.id || `call_${Date.now().toString(36)}_${i}`,
          name: call.name,
          input,
        },
      } as MessageStreamEvent
      yield { type: 'content_block_stop', index } as MessageStreamEvent
    }
    yield* emitter.end('tool_use')
    return
  }
  if (stopReason === 'tool_use') {
    // finish_reason 说调用了工具，但一个完整 name 都没拼出来：按普通结束收尾
    stopReason = 'end_turn'
  }
  for (const event of emitter.finish(stopReason)) {
    yield event
  }
}
