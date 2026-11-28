import { CapacitorHttp, type HttpResponse } from '@capacitor/core'
import { ApiError, API_ORIGIN, request } from './client.js'
import { recordMonitor } from '../monitor.js'
import { base64ToBytes, isNativePlatform, readNativeResponseText } from './nativeHttp.js'

/**
 * 语音接口：
 * - ASR：POST /v1/tools/asr，multipart 上传 WAV / Ogg Opus，一次返回全文
 * - TTS：POST /v1/tools/tts，返回音频字节流（产出首帧后即返回 200）
 * 鉴权都用 Authorization: Bearer。
 * v1.1.1：APK 原生环境 TTS 走 CapacitorHttp 通道。v1.1.3 修正：curl 实测
 * api.deepseek.com 对 /v1/tools/* 的预检其实放行（v1.1.1 的「不回跨域头」判断不成立），
 * 但原生响应 base64（android.util.Base64.DEFAULT）带换行，旧 WebView 的 atob 不认空白
 * 直接 InvalidCharacterError——TTS 「通道换了还是失败」的真根因；base64ToBytes
 * （nativeHttp.ts）剥空白后解码。ASR 暂留 fetch 通道，待用户反馈再套原生分支。
 */
const TOOLS_BASE_URL = `${API_ORIGIN}/v1/tools`

export type TtsVoice = 'stella' | 'tide'

/** TTS 输出的裸 PCM 参数：24kHz、单声道、16-bit 小端 */
export const TTS_SAMPLE_RATE = 24000

/** 语音识别：audio 为 WAV（单声道 16-bit PCM）或 Ogg Opus，时长不超过 120 秒、大小不超过 8 MiB */
export const transcribe = async (
  apiKey: string,
  audio: Blob,
  signal?: AbortSignal
): Promise<string> => {
  const form = new FormData()
  form.append('file', audio, 'recording.wav')
  const startedAt = Date.now()
  try {
    const response = await request(`${TOOLS_BASE_URL}/asr`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal,
    })
    const raw = await response.text()
    let body: unknown
    try {
      body = JSON.parse(raw)
    } catch {
      throw new ApiError('protocol', raw)
    }
    if (
      typeof body !== 'object' ||
      body === null ||
      !('text' in body) ||
      typeof body.text !== 'string'
    ) {
      throw new ApiError('protocol', raw)
    }
    /* 监控台（v0.1.8）：语音输入埋点 */
    recordMonitor({
      kind: 'asr',
      provider: 'DeepSeek 官方',
      model: 'asr',
      endpoint: '/v1/tools/asr',
      ok: true,
      ms: Date.now() - startedAt,
      detail: `识别 ${body.text.length} 字`,
    })
    return body.text
  } catch (error) {
    if (!signal?.aborted) {
      recordMonitor({
        kind: 'asr',
        provider: 'DeepSeek 官方',
        model: 'asr',
        endpoint: '/v1/tools/asr',
        ok: false,
        ms: Date.now() - startedAt,
        detail: error instanceof Error ? error.message : String(error),
      })
    }
    throw error
  }
}

/**
 * TTS 音频载体（v1.1.1）：APK 原生路径一次拿到整段字节（bytes），
 * web 路径保持可读流（body）；播放层按哪个字段存在分别处理。
 */
export type TtsAudio = { bytes?: Uint8Array; body?: ReadableStream<Uint8Array> }

/**
 * 错误响应体里掏可读信息，口径与 client.ts 的 readErrorResponse/readErrorMessage 一致
 * （error.message / message / msg / 原文兜底），这里复制实现以避免改动公共层。
 */
const readTtsErrorMessage = (raw: string, fallback: string): string => {
  let message = raw || fallback
  try {
    const body: unknown = JSON.parse(raw)
    if (typeof body === 'object' && body !== null) {
      const record = body as Record<string, unknown>
      const error = record.error
      if (typeof error === 'object' && error !== null) {
        const errorMessage = (error as Record<string, unknown>).message
        if (typeof errorMessage === 'string') {
          return errorMessage
        }
      }
      if (typeof record.message === 'string' && record.message) {
        return record.message
      }
      if (typeof record.msg === 'string' && record.msg) {
        return record.msg
      }
    }
  } catch {
    // 非 JSON 响应体直接展示原文
  }
  return message
}

/**
 * 原生通道的非 2xx → 与 web 路径 readErrorResponse 同形的 ApiError
 * （describeReadAloudError 按 status 认 400/401）。
 * 错误体两种形态：content-type 为 json 时 Java readData 已 parseJSON 成对象；
 * 其余错误流经 readStreamAsString 交付明文——都不是 base64，不能解码
 * （v1.1.3 修复：此前把明文当 base64 解，报错文案变乱码或直接抛 InvalidCharacterError）。
 */
const nativeHttpError = (status: number, payload: unknown): ApiError =>
  new ApiError('http', readTtsErrorMessage(readNativeResponseText(payload), `HTTP ${status}`), status)

/**
 * 语音合成：返回裸 PCM 音频（web 路径为字节流，APK 原生路径为整段字节）；
 * 服务端默认过滤代码块、表格、引用标记与长公式。
 */
export const synthesize = async (
  apiKey: string,
  text: string,
  voice: TtsVoice,
  signal: AbortSignal
): Promise<TtsAudio> => {
  const requestBody = { text, voice_id: voice, format: 'pcm', filter_markdown: true }
  if (isNativePlatform()) {
    // APK 原生分支（v1.1.1）：WebView fetch 直连 /v1/tools/tts 会被 CORS 预检拦死
    // （api.deepseek.com 不回跨域头），改走 CapacitorHttp 原生通道（websearch.ts 同款单点模式）。
    // signal 在此分支被忽略：CapacitorHttp 不支持 AbortSignal，取消由上层 cancelled 标志处理。
    let result: HttpResponse
    try {
      result = await CapacitorHttp.request({
        url: `${TOOLS_BASE_URL}/tts`,
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        data: requestBody,
        responseType: 'arraybuffer',
        connectTimeout: 10000,
        readTimeout: 60000,
      })
    } catch (error) {
      // 原生通道连接/读取失败归为 network，与 web 路径 request() 的失败分类同形
      throw new ApiError('network', error instanceof Error ? error.message : String(error))
    }
    if (result.status < 200 || result.status >= 300) {
      throw nativeHttpError(result.status, result.data)
    }
    if (typeof result.data !== 'string') {
      throw new ApiError('protocol', `TTS 音频响应格式异常（${typeof result.data}）`)
    }
    return { bytes: base64ToBytes(result.data) }
  }
  const response = await request(`${TOOLS_BASE_URL}/tts`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(requestBody),
    signal,
  })
  if (!response.body) {
    throw new ApiError('protocol', await response.text())
  }
  return { body: response.body }
}
