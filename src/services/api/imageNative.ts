/**
 * 生图渠道的 Capacitor 原生 HTTP 通道（v1.2.2）。
 *
 * 背景：APK WebView 的 fetch 受 CORS 限制，多数生图端点（OpenAI、SiliconFlow、
 * 中转站）不带 ACAO，网页路径在 APK 上必挂——旧版因此直接禁用 APK 生图。
 * CapacitorHttp 由 Java HttpURLConnection 执行，绕开 WebView 网络层；文字模型的
 * 附件上传（client.ts 的 nativeUploadFile）已经用过同一套 multipart 桥接约定。
 *
 * 这里只做生图需要的三件事：
 * 1. JSON POST（/images/generations）；
 * 2. multipart POST（/images/edits；字段名由调用方给：OpenAI 官方多图 image[]，
 *    其余兼容网关重复 image）；
 * 3. GET 二进制（服务端返回 URL 时拉回 Blob；强制 b64_json 时多数走不到）。
 *
 * 失败统一抛 ApiError：状态码/服务端错误体原文进 message，交给 imageGen 的
 * 协议回退与监控台；AbortSignal 在请求前后检查（CapacitorHttp 不支持中途取消）。
 */
import { CapacitorHttp, type HttpResponse } from '@capacitor/core'
import { ApiError } from './client.js'
import {
  asciiFileName,
  base64ToBytes,
  multipartContentType,
  nativeHeader,
  nativeMultipartBoundary,
  readNativeResponseText,
  throwIfAborted,
  type NativeMultipartPart,
} from './nativeHttp.js'

/** 生图可能跑几十秒到几分钟；与网页端 180s 兜底对齐（原生通道不支持中途 abort） */
const CONNECT_TIMEOUT = 20_000
const READ_TIMEOUT = 180_000

const nativeError = (error: unknown): ApiError =>
  new ApiError('network', error instanceof Error ? error.message : String(error))

const abortError = (): DOMException =>
  new DOMException('The operation was aborted.', 'AbortError')

/**
 * CapacitorHttp 本身不接 AbortSignal（原生请求会继续到服务端返回）。为了让
 * 「停止生成」立刻收尾 UI，这里用 Promise.race 让 JS 侧先拒绝；原生请求的
 * 结果随后被丢弃。调用方 catch 时若 signal.aborted 直接抛 AbortError。
 */
const raceAbort = <T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    return Promise.reject(abortError())
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      reject(abortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

const statusError = (result: HttpResponse): ApiError =>
  new ApiError('http', readNativeResponseText(result.data) || `HTTP ${result.status}`, result.status)

const check = (result: HttpResponse): HttpResponse => {
  if (result.status < 200 || result.status >= 300) {
    throw statusError(result)
  }
  return result
}

/** JSON POST；返回已解析的响应体 */
export const nativeImageJson = async (
  url: string,
  body: unknown,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<unknown> => {
  throwIfAborted(signal)
  let result: HttpResponse
  try {
    result = await raceAbort(
      CapacitorHttp.request({
        url,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        data: body,
        responseType: 'json',
        connectTimeout: CONNECT_TIMEOUT,
        readTimeout: READ_TIMEOUT,
      }),
      signal
    )
  } catch (error) {
    if (signal?.aborted) throw error
    throw nativeError(error)
  }
  throwIfAborted(signal)
  return check(result).data
}

/**
 * multipart POST。text 段在前、文件段在后（与 client.ts 的 uploadFile 同序）；
 * 多张参考图用重复的 image 字段——OpenAI 官方接受 image 数组，SiliconFlow 的
 * Qwen-Image-Edit 多图需要 image/image2/image3，遇到不认的后端再按供应商加分支。
 */
export const nativeImageForm = async (
  url: string,
  fields: { key: string; value: string }[],
  images: { blob: Blob; mimeType: string }[],
  headers: Record<string, string>,
  signal?: AbortSignal,
  /** OpenAI 官方多图用 image[]；默认 image（多数 OpenAI 兼容网关） */
  imageField = 'image'
): Promise<unknown> => {
  throwIfAborted(signal)
  const parts: NativeMultipartPart[] = fields.map((field) => ({
    type: 'string',
    key: field.key,
    value: field.value,
  }))
  for (let index = 0; index < images.length; index += 1) {
    const image = images[index]
    parts.push({
      type: 'base64File',
      key: imageField,
      value: await blobToBase64(image.blob),
      fileName: asciiFileName(`reference-${index + 1}.png`),
      contentType: image.mimeType || 'image/png',
    })
  }
  const boundary = nativeMultipartBoundary()
  let result: HttpResponse
  try {
    result = await raceAbort(
      CapacitorHttp.request({
        url,
        method: 'POST',
        headers: { ...headers, 'Content-Type': multipartContentType(boundary) },
        data: parts,
        dataType: 'formData',
        responseType: 'json',
        connectTimeout: CONNECT_TIMEOUT,
        readTimeout: READ_TIMEOUT,
      }),
      signal
    )
  } catch (error) {
    if (signal?.aborted) throw error
    throw nativeError(error)
  }
  throwIfAborted(signal)
  return check(result).data
}

/** GET 二进制 → Blob（服务端返回 URL 时用；失败抛 ApiError） */
export const nativeImageBlob = async (url: string, signal?: AbortSignal): Promise<Blob> => {
  throwIfAborted(signal)
  let result: HttpResponse
  try {
    result = await raceAbort(
      CapacitorHttp.request({
        url,
        method: 'GET',
        responseType: 'arraybuffer',
        connectTimeout: CONNECT_TIMEOUT,
        readTimeout: READ_TIMEOUT,
      }),
      signal
    )
  } catch (error) {
    if (signal?.aborted) throw error
    throw nativeError(error)
  }
  throwIfAborted(signal)
  check(result)
  const type = nativeHeader(result.headers, 'Content-Type') || 'image/png'
  // Android readStreamAsBase64 带换行；base64ToBytes 会剥空白
  const bytes =
    typeof result.data === 'string'
      ? base64ToBytes(result.data)
      : new TextEncoder().encode(JSON.stringify(result.data))
  return new Blob([bytes], { type })
}

/** Blob → 裸 base64（FileReader；与 nativeHttp.blobToBase64 同口径，避免循环依赖） */
const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const value = typeof reader.result === 'string' ? reader.result : ''
      const comma = value.indexOf(',')
      resolve(comma >= 0 ? value.slice(comma + 1) : value)
    }
    reader.onerror = () => reject(reader.error ?? new Error('read-failed'))
    reader.readAsDataURL(blob)
  })
