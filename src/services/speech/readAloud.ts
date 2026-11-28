import { create } from 'zustand'
import { translate, type TranslationMessage } from '../../i18n/index.js'
import { ApiError } from '../api/client.js'
import { classifyApiError } from '../api/errors.js'
import { synthesize, TTS_SAMPLE_RATE } from '../api/speech.js'
import { stripTagsForSpeech } from '../gal/protocol.js'
import { recordMonitor } from '../monitor.js'
import { useSettings } from '../settings.js'

/**
 * 朗读：TTS 裸 PCM 播放。web 端流式边收边排程；APK 原生通道一次拿整段字节排程（v1.1.1）。
 * - 手动朗读（消息按钮 / 舞台操作条）：同一时间只读一段，状态走 useReadAloud；
 * - 自动朗读（v0.2.5 舞台演出卡）：逐句调用 speakTextLine，不占手动朗读的按钮状态。
 * 两条路径共用 playTts：请求 DeepSeek TTS、AudioContext 排程、结束/取消清理。
 */
export type ReadAloudStatus = 'idle' | 'loading' | 'playing'

type ReadAloudState = {
  /** 正在朗读的回复 id */
  messageId: string | null
  status: ReadAloudStatus
}

export const useReadAloud = create<ReadAloudState>(() => ({ messageId: null, status: 'idle' }))

/** 首帧前多缓冲一点，减少网络抖动造成的断续 */
const START_DELAY = 0.1

/** 16-bit 小端 PCM 转成 Float32；奇数字节留到下一段 */
const toFloat32 = (bytes: Uint8Array) => {
  const samples = new Float32Array(bytes.length >> 1)
  const view = new DataView(bytes.buffer, bytes.byteOffset, samples.length * 2)
  for (let i = 0; i < samples.length; i++) {
    samples[i] = view.getInt16(i * 2, true) / 0x8000
  }
  return samples
}

type Play = { done: Promise<void>; cancel: () => void }

/**
 * 建 AudioContext：优先按 24kHz 建（输出端自动重采样）；个别旧 WebView 不认
 * sampleRate 选项会直接 NotSupportedError，回退默认采样率——AudioBuffer 仍按 24kHz
 * 创建（createBuffer 接受任意采样率，播放时由输出端重采样），速度音调不受影响。
 */
const createAudioContext = (): AudioContext => {
  try {
    return new AudioContext({ sampleRate: TTS_SAMPLE_RATE })
  } catch {
    return new AudioContext()
  }
}

/**
 * 请求 TTS 并把 PCM 按顺序排程播放；返回 { done, cancel }。
 * done 在最后一块播完时 resolve（请求/播放失败时 reject，取消时静默 resolve）；
 * cancel 立即静音、关闭 AudioContext 并中断请求，可重复调用。
 */
const playTts = (text: string, onFirstAudio?: () => void): Play => {
  const controller = new AbortController()
  const context = createAudioContext()
  const { apiKey, ttsVoice } = useSettings.getState()
  const spoken = stripTagsForSpeech(text)
  const startedAt = Date.now()
  let cancelled = false
  let lastSource: AudioBufferSourceNode | null = null
  const cancel = () => {
    if (cancelled) {
      return
    }
    cancelled = true
    controller.abort()
    if (lastSource) {
      try {
        lastSource.stop()
      } catch {
        // 已经播完/没排程：忽略
      }
    }
    void context.close().catch(() => {})
    useReadAloud.setState({ messageId: null, status: 'idle' })
  }
  const done = (async () => {
    try {
      // v1.1.1：resume 必须 await 且失败不再静默吞。resume() 仍在 playTts 的同步调用链里发起
      // （自动朗读由定时器/回调触发，AudioContext 可能以 suspended 状态创建；用户已交互的场景
      // 立刻生效），state 仍非 running 时抛错——手动朗读会 toast，自动朗读由上层静默推进。
      try {
        await context.resume()
      } catch (resumeError) {
        throw new Error(
          `音频上下文启动失败：${resumeError instanceof Error ? resumeError.message : String(resumeError)}`
        )
      }
      if (context.state !== 'running') {
        throw new Error(`音频上下文未能启动（当前状态 ${context.state}）`)
      }
      const audio = await synthesize(apiKey ?? '', spoken, ttsVoice, controller.signal)
      if (audio.bytes) {
        // 原生路径（APK）：整段 PCM 已到手，一次建缓冲排程；长文本几 MB 一次解码可接受
        if (cancelled || controller.signal.aborted) {
          return
        }
        const samples = toFloat32(audio.bytes)
        if (samples.length > 0) {
          const buffer = context.createBuffer(1, samples.length, TTS_SAMPLE_RATE)
          buffer.copyToChannel(samples, 0)
          const source = context.createBufferSource()
          source.buffer = buffer
          source.connect(context.destination)
          source.start(context.currentTime + START_DELAY)
          lastSource = source
          onFirstAudio?.()
        }
      } else if (audio.body) {
        // web 路径：裸 PCM 流边收边排程，行为与原生分支引入前完全一致
        const stream = audio.body
        const reader = stream.getReader()
        controller.signal.addEventListener('abort', () => void reader.cancel().catch(() => {}))
        let nextTime = 0
        let rest = new Uint8Array(0)
        for (;;) {
          const { done: streamDone, value } = await reader.read()
          if (streamDone) {
            break
          }
          const bytes = new Uint8Array(rest.length + value.length)
          bytes.set(rest)
          bytes.set(value, rest.length)
          const samples = toFloat32(bytes)
          rest = bytes.slice(samples.length * 2)
          if (samples.length === 0) {
            continue
          }
          const buffer = context.createBuffer(1, samples.length, TTS_SAMPLE_RATE)
          buffer.copyToChannel(samples, 0)
          const source = context.createBufferSource()
          source.buffer = buffer
          source.connect(context.destination)
          // 网络慢于播放时从当前时间续上，不补播过去的时间
          nextTime = Math.max(nextTime, context.currentTime + (lastSource ? 0 : START_DELAY))
          source.start(nextTime)
          nextTime += buffer.duration
          lastSource = source
          if (!cancelled) {
            onFirstAudio?.()
          }
        }
      } else {
        // synthesize 两种载体都没给：协议异常
        throw new ApiError('protocol', 'TTS 响应缺少音频数据')
      }
      if (cancelled) {
        return
      }
      if (lastSource) {
        const source = lastSource
        await new Promise<void>((resolve) => {
          source.onended = () => resolve()
        })
      }
      recordMonitor({
        kind: 'tts',
        provider: 'DeepSeek 官方',
        model: ttsVoice,
        endpoint: '/v1/tools/tts',
        ok: true,
        ms: Date.now() - startedAt,
        detail: `朗读 ${spoken.length} 字（原文 ${text.length}）`,
      })
    } catch (error) {
      if (cancelled || controller.signal.aborted) {
        return
      }
      recordMonitor({
        kind: 'tts',
        provider: 'DeepSeek 官方',
        model: ttsVoice,
        endpoint: '/v1/tools/tts',
        ok: false,
        ms: Date.now() - startedAt,
        detail: error instanceof Error ? error.message : String(error),
      })
      throw error
    } finally {
      if (!cancelled) {
        void context.close().catch(() => {})
      }
    }
  })()
  return { done, cancel }
}

/** 手动朗读的当前会话；自动朗读（speakTextLine）不动它 */
let manual: { messageId: string; play: Play } | null = null

const finishManual = (messageId: string) => {
  if (manual?.messageId !== messageId) {
    return
  }
  manual = null
  useReadAloud.setState({ messageId: null, status: 'idle' })
}

/** 停止当前手动朗读（发送、停止生成、切换会话等场景调用） */
export const stopReadAloud = () => {
  const active = manual
  if (!active) {
    return
  }
  manual = null
  active.play.cancel()
  useReadAloud.setState({ messageId: null, status: 'idle' })
}

export const describeReadAloudError = (error: unknown): TranslationMessage | string => {
  if (error instanceof ApiError && error.kind === 'protocol') {
    return error.message
  }
  // 400 表示这段正文服务端无法合成，与其余失败区分开
  if (error instanceof ApiError && error.status === 400) {
    return { key: 'ttsUnavailable' }
  }
  switch (classifyApiError(error)) {
    case 'unauthorized':
      return { key: 'apiKeyInvalidRetry' }
    case 'insufficientBalance':
      return { key: 'insufficientBalance' }
    case 'rateLimited':
      return { key: 'rateLimited' }
    default: {
      // 未归类的失败把真实原因缀在后面（服务端原文/网络错误），不再只给泛化文案；
      // 技术原文同样进监控台（playTts 的失败埋点）
      const detail = error instanceof Error && error.message ? error.message : ''
      return detail ? `${translate('ttsFailed')}：${detail}` : { key: 'ttsFailed' }
    }
  }
}

/**
 * 开始朗读一条回复的正文；同一条正在朗读时调用等于停止。
 * 必须在点击事件中同步调用：AudioContext 需要用户手势才能出声。
 */
export const toggleReadAloud = (
  messageId: string,
  text: string,
  onError: (error: unknown) => void
) => {
  const reading = useReadAloud.getState().messageId
  stopReadAloud()
  if (reading === messageId) {
    return
  }
  const play = playTts(text, () => {
    if (useReadAloud.getState().status === 'loading') {
      useReadAloud.setState({ status: 'playing' })
    }
  })
  manual = { messageId, play }
  useReadAloud.setState({ messageId, status: 'loading' })
  void play.done.then(
    () => finishManual(messageId),
    (error: unknown) => {
      finishManual(messageId)
      onError(error)
    }
  )
}

/**
 * 自动朗读单句（v0.2.5 舞台逐句朗读）：播完调 onEnd，失败调 onError；
 * 返回取消函数（用户点击推进 / 停止生成 / 切会话时调用，静默不回调）。
 * 与手动朗读共用一条音频通道：开播前先停掉手动朗读，避免叠音。
 */
export const speakTextLine = (
  text: string,
  options: { onEnd: () => void; onError?: (error: unknown) => void }
): (() => void) => {
  stopReadAloud()
  const spoken = stripTagsForSpeech(text)
  if (!spoken.trim()) {
    options.onEnd()
    return () => {}
  }
  const play = playTts(text)
  let settled = false
  const settle = (fn: () => void) => {
    if (settled) {
      return
    }
    settled = true
    fn()
  }
  void play.done.then(
    () => settle(options.onEnd),
    (error: unknown) => settle(() => options.onError?.(error))
  )
  return () => {
    settled = true
    play.cancel()
  }
}

/** 是否有可用的语音 Key（自动朗读的生效前提；没有 Key 时舞台应跳过朗读直接推进） */
export const hasTtsKey = (): boolean => !!useSettings.getState().apiKey
