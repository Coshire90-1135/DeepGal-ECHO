import { Capacitor } from '@capacitor/core'

/**
 * Capacitor 原生 HTTP 通道的公共件（v1.1.3）。
 *
 * APK WebView（origin https://localhost）里 fetch 直连 api.deepseek.com 的预检其实
 * 是放行的（2026-11-22 curl 实测 messages/files/tts 的 OPTIONS 与实际响应都带
 * access-control-allow-origin），挂在 WebView 网络栈自身的 multipart/二进制处理上。
 * 原生通道由 Java HttpURLConnection 执行，完全绕开 WebView 网络层，聊天主链路
 * （JSON POST + SSE）已有 websearch.ts / speech.ts 两个单点先例。
 *
 * multipart 的桥接约定（以 @capacitor/android 6.2.3 源码为准）：
 * - JS 侧不能直接传 FormData：JS→native 桥只走 JSON 序列化，FormData 会丢成 {}。
 *   要把表单手工拆成 {type:'string'|'base64File', key, value, fileName?, contentType?}[]
 *   放进 data，并传 dataType: 'formData'（HttpOptions 官方字段，core-plugins.d.ts
 *   明确注释「复杂类型先转 base64，再按 content-type/dataType 标注」）；
 * - Android 侧 HttpRequestHandler.request 读 dataType，CapacitorHttpUrlConnection
 *   .writeFormDataRequestBody 从 Content-Type 头里切 boundary（split(';')[1]）逐段
 *   拼多部件：string 段原样写 UTF-8，base64File 段 Base64 解码后按二进制写出
 *   （Content-Transfer-Encoding: binary），文件名/mime 写进 Content-Disposition；
 * - Java 写头用 os.writeBytes（只写每字符低 8 位）：文件名里的非 ASCII 会写出烂字节，
 *   引号/换行还会破坏 Content-Disposition 分帧——发送前用 asciiFileName 兜底；
 * - 响应侧 readStreamAsBase64 用 android.util.Base64.DEFAULT 编码（每 76 字符插换行），
 *   解码前必须先剥空白，否则旧 WebView 的 atob 直接 InvalidCharacterError。
 */

/** 是否跑在 Capacitor 原生容器（APK）里；取不到平台一律按 web 处理 */
export const isNativePlatform = (): boolean => {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}

/**
 * base64 → 字节。先剥掉全部 ASCII 空白再 atob：Android 侧 android.util.Base64.DEFAULT
 * 每 76 字符插一个换行（readStreamAsBase64），atob 遇换行在旧 WebView 抛
 * InvalidCharacterError，新 WebView 虽宽容也不能赌版本。
 * 返回类型钉在 Uint8Array<ArrayBuffer>：Blob 构造只认背靠 ArrayBuffer 的视图。
 */
export const base64ToBytes = (base64: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(base64.replace(/[\t\n\f\r ]/g, ''))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

/** Blob → 裸 base64（FileReader.readAsDataURL 去掉 data: 前缀；失败抛原错误） */
export const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = reader.result
      if (typeof result !== 'string') {
        reject(new Error('文件读取结果异常'))
        return
      }
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
    reader.readAsDataURL(blob)
  })

/** Android writeFormDataRequestBody 认识的两类分段 */
export type NativeMultipartPart =
  | { type: 'string'; key: string; value: string }
  | { type: 'base64File'; key: string; value: string; fileName: string; contentType: string }

/** 生成 multipart boundary：日期+随机的十六进制串，不会出现在 base64 编码内容里 */
export const nativeMultipartBoundary = (): string =>
  `----echoform${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`

/** Content-Type 必须带 boundary：Android 侧靠 contentType.split(';')[1].split('=')[1] 切出来 */
export const multipartContentType = (boundary: string): string =>
  `multipart/form-data; boundary=${boundary}`

/**
 * 文件名 ASCII 化：Java os.writeBytes 只写低 8 位，中文文件名会烂；引号/反斜杠/换行
 * 会破坏 Content-Disposition 分帧。非 ASCII 一律换 '_'（扩展名里的点与字母保留）。
 */
export const asciiFileName = (name: string): string => {
  const cleaned = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\\r\n]/g, '_')
  return cleaned || 'file.bin'
}

/**
 * 原生响应体 → 可读文本：JSON 响应（含错误体）Java readData 已 parseJSON 成对象，
 * 还原成 JSON 文本；字符串形态（错误流是明文）原样返回——错误体从来不是 base64。
 */
export const readNativeResponseText = (payload: unknown): string =>
  typeof payload === 'string' ? payload : JSON.stringify(payload)

/** 从原生响应头取值（Java buildResponseHeaders 保留服务端原始大小写，不赌键名） */
export const nativeHeader = (headers: Record<string, string>, name: string): string => {
  const direct = headers[name]
  if (direct !== undefined) {
    return direct
  }
  const lowered = name.toLowerCase()
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === lowered)
  return key ? headers[key] : ''
}

/** CapacitorHttp 不接 AbortSignal：请求前已取消就不发，请求完成后发现已取消按 AbortError 收尾 */
export const throwIfAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError')
  }
}
