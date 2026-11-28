import { CapacitorHttp, type HttpResponse } from '@capacitor/core'
import { translate, type TranslationMessage } from '../../i18n/index.js'
import { recordMonitor } from '../monitor.js'
import { proxyFetch } from './networkProxy.js'
import {
  asciiFileName,
  base64ToBytes,
  blobToBase64,
  isNativePlatform,
  multipartContentType,
  nativeHeader,
  nativeMultipartBoundary,
  readNativeResponseText,
  throwIfAborted,
  type NativeMultipartPart,
} from './nativeHttp.js'
import { readMessageEvent } from './parseEvent.js'
import { readServerSentEvents } from './sse.js'
import type {
  ApiErrorBody,
  CreateMessageRequest,
  FileObject,
  FilePurpose,
  MessageStreamEvent,
} from './types.js'

/** 构建期 API 地址，默认 https://api.deepseek.com；本地开发支持开发服务器代理 */
export const API_ORIGIN = __API_ORIGIN__
/** Anthropic 兼容接口的前缀 */
const ANTHROPIC_BASE_URL = `${API_ORIGIN}/anthropic/v1`
/** 引用 Files API 上传的图片、调用 Anthropic 兼容 Files API 时必须携带 */
const FILES_BETA = 'files-api-2025-04-14'

export type ApiErrorKind =
  /** 非 2xx 响应 */
  | 'http'
  /** 流中返回的错误帧（如等待生成超时），随后连接关闭 */
  | 'stream'
  /** 请求没有到达服务端（断网、跨域被拦截等） */
  | 'network'
  /** 流在 message_stop 之前结束 */
  | 'interrupted'
  /** 响应不符合协议（如非 SSE 响应） */
  | 'protocol'

export class ApiError extends Error {
  readonly localMessage?: TranslationMessage

  constructor(
    readonly kind: ApiErrorKind,
    message: string | TranslationMessage,
    readonly status?: number
  ) {
    super(typeof message === 'string' ? message : translate(message.key, message.params))
    this.name = 'ApiError'
    this.localMessage = typeof message === 'string' ? undefined : message
  }
}

const isErrorBody = (value: unknown): value is ApiErrorBody =>
  typeof value === 'object' &&
  value !== null &&
  'error' in value &&
  typeof (value as ApiErrorBody).error?.message === 'string'

/**
 * 从错误响应体里掏可读信息，兼容三类常见口径（v0.2.3，接 Coding Plan 时补齐）：
 * - Anthropic 风格：{ type:'error', error:{ type, message } }
 * - DashScope / 千帆风格：{ error:{ code, message } }（error.message 已覆盖）
 * - 智谱旧风格：{ code: 1001, msg: 'Header中未收到Authorization参数…' }（顶层 msg）
 * 另有更简单的 { message } 顶层字段。取不到就回退响应原文。
 */
const readErrorMessage = (body: unknown, fallback: string): string => {
  if (isErrorBody(body)) {
    return body.error.message
  }
  if (typeof body === 'object' && body !== null) {
    const record = body as Record<string, unknown>
    if (typeof record.message === 'string' && record.message) {
      return record.message
    }
    if (typeof record.msg === 'string' && record.msg) {
      return record.msg
    }
  }
  return fallback
}

const readErrorResponse = async (
  response: Response,
  kind: 'http' | 'protocol' = 'http',
  fallback = response.statusText
): Promise<ApiError> => {
  const text = await response.text().catch(() => '')
  let message = text || fallback
  try {
    message = readErrorMessage(JSON.parse(text) as unknown, message)
  } catch {
    // 非 JSON 响应体直接展示原文
  }
  return new ApiError(kind, message, response.status)
}

export const request = async (url: string, init: RequestInit): Promise<Response> => {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (error) {
    if (init.signal?.aborted) {
      throw error
    }
    throw new ApiError('network', error instanceof Error ? error.message : String(error))
  }
  if (!response.ok) {
    throw await readErrorResponse(response)
  }
  return response
}

/**
 * 代理感知版 request（v0.2.3）：网络层与错误分类完全同 request，只把 fetch 换成
 * proxyFetch——本地静态服务器提供 /__echo_proxy 时自动走同源转发，绕开浏览器
 * 跨域限制（第三方 Coding Plan 端点大多不带 CORS 头）；没有代理时等价于 request。
 * 只给「文字模型请求 + 连通性校验」用；DeepSeek Files 上传等既有链路保持直连。
 */
export const requestProxied = async (url: string, init: RequestInit): Promise<Response> => {
  let response: Response
  try {
    response = await proxyFetch(url, init)
  } catch (error) {
    if (init.signal?.aborted) {
      throw error
    }
    throw new ApiError('network', error instanceof Error ? error.message : String(error))
  }
  if (!response.ok) {
    throw await readErrorResponse(response)
  }
  return response
}

const anthropicHeaders = (apiKey: string, beta: boolean): Record<string, string> => ({
  // DeepSeek 兼容接口的鉴权方式，也可使用 Authorization: Bearer。
  'x-api-key': apiKey,
  // Files API 和通过 file_id 引用图片时必传；纯文本聊天无需携带。
  ...(beta ? { 'anthropic-beta': FILES_BETA } : {}),
})

/** 原生通道超时口径：连接 15s，读空闲 2 分钟（大附件上传/下载按空闲计时不封顶总时长） */
const NATIVE_CONNECT_TIMEOUT = 15000
const NATIVE_READ_TIMEOUT = 120000

/** 原生通道网络层失败 → 与 request() 同形的 network 分类 */
const nativeNetworkError = (error: unknown): ApiError =>
  new ApiError('network', error instanceof Error ? error.message : String(error))

/** 原生通道非 2xx → 与 readErrorResponse 同形的 http 分类（错误体对象/明文都能读） */
const nativeHttpError = (status: number, payload: unknown): ApiError =>
  new ApiError('http', readNativeResponseText(payload) || `HTTP ${status}`, status)

/** 用 GET /models 校验 API Key（不产生费用） */
export const verifyApiKey = async (apiKey: string, signal?: AbortSignal): Promise<void> => {
  await request(`${API_ORIGIN}/models`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${apiKey}` },
    signal,
  })
}

/**
 * POST /anthropic/v1/files 上传附件（不设过期时间，会话里的历史附件一直可用）。
 * purpose 为 null 时不传该字段（图片）；purpose 必须排在 file 之前。
 * web 走原生 fetch + FormData；APK 走 CapacitorHttp 原生通道（multipart 手工拆段，
 * 见 nativeHttp.ts 顶部说明），失败原因都进监控台。
 */
export const uploadFile = async (
  apiKey: string,
  file: File,
  purpose: FilePurpose | null,
  signal?: AbortSignal
): Promise<FileObject> => {
  const startedAt = Date.now()
  try {
    throwIfAborted(signal)
    const object = isNativePlatform()
      ? await nativeUploadFile(apiKey, file, purpose)
      : await webUploadFile(apiKey, file, purpose, signal)
    throwIfAborted(signal)
    /* 监控台（v0.1.8）：文件上传埋点 */
    recordMonitor({
      kind: 'upload',
      provider: 'DeepSeek 官方',
      endpoint: '/anthropic/v1/files',
      ok: true,
      ms: Date.now() - startedAt,
      detail: `${file.name}（${Math.max(1, Math.round(file.size / 1024))} KB${purpose ? ` · ${purpose}` : ''}）`,
    })
    return object
  } catch (error) {
    if (!signal?.aborted) {
      recordMonitor({
        kind: 'upload',
        provider: 'DeepSeek 官方',
        endpoint: '/anthropic/v1/files',
        ok: false,
        ms: Date.now() - startedAt,
        detail: `${file.name} · ${error instanceof Error ? error.message : String(error)}`,
      })
    }
    throw error
  }
}

/** web 路径：原生 fetch + FormData（预检实测放行，浏览器网络栈处理 multipart 没问题） */
const webUploadFile = async (
  apiKey: string,
  file: File,
  purpose: FilePurpose | null,
  signal?: AbortSignal
): Promise<FileObject> => {
  const form = new FormData()
  if (purpose) {
    form.append('purpose', purpose)
  }
  form.append('file', file)
  const response = await request(`${ANTHROPIC_BASE_URL}/files`, {
    method: 'POST',
    headers: anthropicHeaders(apiKey, true),
    body: form,
    signal,
  })
  return (await response.json()) as FileObject
}

/**
 * APK 原生路径：FormData 不能过桥（JS→native 只走 JSON 序列化，FormData 会丢成 {}），
 * 按桥的 formData 约定手工拆段——purpose 文本段在前，文件段转 base64File；
 * Android 侧 writeFormDataRequestBody 按 Content-Type 里的 boundary 拼多部件并把
 * base64 解回二进制。abort 无原生通道可走：完成后发现已取消按 AbortError 收尾。
 */
const nativeUploadFile = async (
  apiKey: string,
  file: File,
  purpose: FilePurpose | null
): Promise<FileObject> => {
  const parts: NativeMultipartPart[] = []
  if (purpose) {
    parts.push({ type: 'string', key: 'purpose', value: purpose })
  }
  parts.push({
    type: 'base64File',
    key: 'file',
    value: await blobToBase64(file),
    fileName: asciiFileName(file.name),
    contentType: file.type || 'application/octet-stream',
  })
  const boundary = nativeMultipartBoundary()
  let result: HttpResponse
  try {
    result = await CapacitorHttp.request({
      url: `${ANTHROPIC_BASE_URL}/files`,
      method: 'POST',
      headers: {
        ...anthropicHeaders(apiKey, true),
        'Content-Type': multipartContentType(boundary),
      },
      data: parts,
      dataType: 'formData',
      responseType: 'json',
      connectTimeout: NATIVE_CONNECT_TIMEOUT,
      readTimeout: NATIVE_READ_TIMEOUT,
    })
  } catch (error) {
    throw nativeNetworkError(error)
  }
  if (result.status < 200 || result.status >= 300) {
    throw nativeHttpError(result.status, result.data)
  }
  if (typeof result.data !== 'object' || result.data === null) {
    throw new ApiError('protocol', `上传响应格式异常（${typeof result.data}）`)
  }
  return result.data as FileObject
}

/** DELETE /anthropic/v1/files/{file_id} */
export const deleteFile = async (apiKey: string, fileId: string): Promise<void> => {
  const url = `${ANTHROPIC_BASE_URL}/files/${encodeURIComponent(fileId)}`
  if (isNativePlatform()) {
    let result: HttpResponse
    try {
      result = await CapacitorHttp.request({
        url,
        method: 'DELETE',
        headers: anthropicHeaders(apiKey, true),
        responseType: 'json',
        connectTimeout: NATIVE_CONNECT_TIMEOUT,
        readTimeout: NATIVE_READ_TIMEOUT,
      })
    } catch (error) {
      throw nativeNetworkError(error)
    }
    if (result.status < 200 || result.status >= 300) {
      throw nativeHttpError(result.status, result.data)
    }
    return
  }
  await request(url, {
    method: 'DELETE',
    headers: anthropicHeaders(apiKey, true),
  })
}

/**
 * GET /anthropic/v1/files/{file_id}/content 下载文件原件（v1.1.2）。
 * OpenAI 协议请求期把 file 图片块转回 base64 内联时，本地原件登记表
 * （attachments.ts，刷新/重开 App 后为空）没有命中的兜底取件路径。
 * 任何失败由调用方优雅降级（console.warn + 跳过该块），绝不拦整轮对话。
 * APK 走 CapacitorHttp arraybuffer（返回 base64 字符串，剥空白后解码成 Blob）。
 */
export const fetchFileContent = async (
  apiKey: string,
  fileId: string,
  signal?: AbortSignal
): Promise<Blob> => {
  const url = `${ANTHROPIC_BASE_URL}/files/${encodeURIComponent(fileId)}/content`
  throwIfAborted(signal)
  if (isNativePlatform()) {
    let result: HttpResponse
    try {
      result = await CapacitorHttp.request({
        url,
        method: 'GET',
        headers: anthropicHeaders(apiKey, true),
        responseType: 'arraybuffer',
        connectTimeout: NATIVE_CONNECT_TIMEOUT,
        readTimeout: NATIVE_READ_TIMEOUT,
      })
    } catch (error) {
      throw nativeNetworkError(error)
    }
    throwIfAborted(signal)
    if (result.status < 200 || result.status >= 300) {
      throw nativeHttpError(result.status, result.data)
    }
    // content-type 是 application/json 的文件会被 Java readData 先解析成对象
    //（JSON 键序不保真，仅兜 .json 类原件这种极端场景；图片/PDF 走不到这）
    const bytes =
      typeof result.data === 'string'
        ? base64ToBytes(result.data)
        : new TextEncoder().encode(JSON.stringify(result.data))
    return new Blob([bytes], {
      type: nativeHeader(result.headers, 'Content-Type') || 'application/octet-stream',
    })
  }
  const response = await request(url, {
    method: 'GET',
    headers: anthropicHeaders(apiKey, true),
    signal,
  })
  return response.blob()
}

const hasFile = (body: CreateMessageRequest) =>
  body.messages.some(
    (message) =>
      typeof message.content !== 'string' &&
      message.content.some((block) => block.type === 'image' || block.type === 'document')
  )

/**
 * Anthropic Messages 兼容端点的通用连接参数（v0.2.3，Coding Plan 支持）。
 * - url：完整 messages 端点（含 /v1/messages 后缀）；
 * - apiKey：鉴权串；
 * - version：anthropic-version 头（官方 2023-06-01；不传则不发送）；
 * - bearer：同时发 Authorization: Bearer（部分网关只认 Bearer，Anthropic 官方也兼容）；
 * - headers：额外请求头（如某些网关要求的 x-... 标识）。
 */
export type AnthropicEndpoint = {
  url: string
  apiKey: string
  version?: string
  bearer?: boolean
  headers?: Record<string, string>
}

/** 通用 Anthropic 流式请求的请求体形状（各家兼容端点字段略有出入，保持宽松） */
export type AnthropicStreamBody = {
  model: string
  system: string
  messages: unknown[]
  max_tokens: number
  thinking?: { type: 'enabled' } | undefined
  stream?: boolean
  [key: string]: unknown
}

/**
 * POST 任意 Anthropic 兼容端点（stream: true），逐个产出流式事件，收到 message_stop 时结束。
 * 与 streamMessage（DeepSeek 官方固定地址）共用同一套 SSE 解析与错误分类；
 * 鉴权头/版本头由调用方按供应商口径传入——Coding Plan 这类第三方 Anthropic 兼容门
 * 通常认 x-api-key 或 Authorization: Bearer 之一，部分还要求 anthropic-version。
 * ping、保活注释与无法解析的内容不产出；中止请求时抛出 signal 的 AbortError。
 */
export async function* streamAnthropicAt(
  endpoint: AnthropicEndpoint,
  body: AnthropicStreamBody,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  // v0.2.3：Coding Plan 端点大多无 CORS 头，网页端必须经本地代理（见 networkProxy.ts）
  const response = await requestProxied(endpoint.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'x-api-key': endpoint.apiKey,
      ...(endpoint.bearer ? { Authorization: `Bearer ${endpoint.apiKey}` } : {}),
      ...(endpoint.version ? { 'anthropic-version': endpoint.version } : {}),
      ...(endpoint.headers ?? {}),
    },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  })
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw await readErrorResponse(response, 'protocol', '')
  }
  for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      if (eventName !== 'error') {
        continue
      }
    }
    if (isErrorBody(payload)) {
      throw new ApiError('stream', payload.error.message)
    }
    if (eventName === 'error') {
      throw new ApiError('stream', data)
    }
    const event = readMessageEvent(payload)
    if (!event) {
      continue
    }
    yield event
    if (event.type === 'message_stop') {
      return
    }
  }
  // 服务端没有提供错误内容时用可翻译兜底文案，空串会让界面无任何提示。
  throw new ApiError('interrupted', { key: 'replyInterrupted' })
}

/**
 * POST /anthropic/v1/messages（DeepSeek 官方，stream: true），逐个产出流式事件。
 * ping、保活注释与无法解析的内容不产出；中止请求时抛出 signal 的 AbortError。
 */
export async function* streamMessage(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  const response = await request(`${ANTHROPIC_BASE_URL}/messages`, {
    method: 'POST',
    headers: {
      ...anthropicHeaders(apiKey, hasFile(body)),
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  })
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw await readErrorResponse(response, 'protocol', '')
  }
  for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      if (eventName !== 'error') {
        continue
      }
    }
    if (isErrorBody(payload)) {
      throw new ApiError('stream', payload.error.message)
    }
    if (eventName === 'error') {
      throw new ApiError('stream', data)
    }
    const event = readMessageEvent(payload)
    if (!event) {
      continue
    }
    yield event
    if (event.type === 'message_stop') {
      return
    }
  }
  throw new ApiError('interrupted', { key: 'replyInterrupted' })
}
