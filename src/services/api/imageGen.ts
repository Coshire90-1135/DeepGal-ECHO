/**
 * 生图渠道 API 层（测试版，自 YanJiuWeiYuanHui/DeepChat 的 openai.ts 生图部分移植）：
 * 两套 OpenAI 兼容协议 + 自动回退——
 * - images 协议：POST {base}/v1/images/generations（文生图）；
 *   带参考图时改走 POST {base}/v1/images/edits，multipart/form-data
 *   （字段 model/prompt/size/image，**不能手动设 Content-Type**，让浏览器自带 boundary）
 * - responses 协议：POST {base}/v1/responses，tools:[{type:"image_generation"}]，SSE 流式，
 *   partial_image 兜底（流意外断掉时用最后一张半成品图）
 * 协议回退：ApiError kind='protocol' 或 HTTP 400/404/405/422/501 时换另一协议重试一次；
 * 用户 abort 不回退。带客户端兜底超时（服务端悬挂时块不能永远转圈）。
 * 响应解析兼容四种：b64_json（atob→Blob）/ http(s) url（GET→Blob）/ data: URL / 裸 base64，
 * 并提取 revised_prompt。错误统一走 client.ts 的 ApiError。
 * 文生图 response_format 自适应（v1.2.3）：网页端优先 b64_json（多数 CDN 不发 ACAO），
 * 但 Mosi 等只接受 url 的服务端会回 400；同一 images 协议内按 400 文案重试
 * b64_json → url → 不传，Mosi 命中能力判定时直接发 url。URL 结果用
 * referrerPolicy:'no-referrer' 拉回（Mosi OSS 有 Referer ACL，带来源页会 403）。
 * 注：v1.2.2 起 APK 也开放 images 协议（CapacitorHttp 原生通道，见 imageNative.ts）；
 * responses 依赖 SSE 流式收图，原生通道不支持，APK 上会显式报错。
 */
import { ApiError, request } from './client.js'
import { recordMonitor } from '../monitor.js'
import { readServerSentEvents } from './sse.js'
import { isNativePlatform } from './nativeHttp.js'
import { nativeImageBlob, nativeImageForm, nativeImageJson } from './imageNative.js'

export type GeneratedImageResult = {
  blob: Blob
  mimeType: string
  revisedPrompt?: string
}

/** 图生图参考图（Gal 人设主立绘） */
export type ReferenceImageInput = {
  blob: Blob
  mimeType: string
}

/**
 * 拼接 OpenAI 兼容接口路径（DeepChat origin.ts 同款）：用户填的 Base URL 已以
 * /v1、/v1beta（或 /vN/openai）结尾就不再重复拼 /v1，否则补一段。
 */
const joinApiPath = (baseUrl: string, v1Subpath: string): string => {
  const base = baseUrl.trim().replace(/\/+$/, '')
  const sub = v1Subpath.startsWith('/') ? v1Subpath : `/${v1Subpath}`
  if (/\/v\d+(?:beta)?(?:\/openai)?$/i.test(base)) {
    return `${base}${sub}`
  }
  return `${base}/v1${sub}`
}

const authHeaders = (apiKey: string): Record<string, string> =>
  apiKey.trim() ? { Authorization: `Bearer ${apiKey.trim()}` } : {}

const base64ToBlob = (b64: string, mimeType: string): Blob => {
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new Blob([bytes], { type: mimeType })
}

/** 参考图 → dataURL（responses 协议的 input_image 只吃 URL/dataURL） */
const blobToDataUrl = async (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('read-failed'))
    reader.readAsDataURL(blob)
  })

/**
 * 四种响应形态统一解析：data: URL（带 mime）→ http(s) url（GET 回 Blob）→
 * 裸 base64（按 png 兜底）。revised_prompt 原样透传。
 */
const imageFromStringOrUrl = async (
  raw: string,
  revisedPrompt: string | undefined,
  signal?: AbortSignal
): Promise<GeneratedImageResult> => {
  const value = raw.trim()
  if (value.startsWith('data:')) {
    // 去掉换行/空白（个别服务端 base64 带换行包裹）再解析；解析失败抛可读的
    // ApiError，不能落进裸 base64 分支让 atob 抛原始 DOMException
    const compact = value.replace(/\s+/g, '')
    const match = /^data:([^;]+);base64,(.+)$/.exec(compact)
    if (match) {
      return { blob: base64ToBlob(match[2], match[1]), mimeType: match[1], revisedPrompt }
    }
    throw new ApiError('protocol', 'Unsupported data URL image format')
  }
  if (/^https?:\/\//i.test(value)) {
    // APK：CapacitorHttp 拉二进制，绕开 WebView 的 CORS；网页端仍走 fetch
    if (isNativePlatform()) {
      const blob = await nativeImageBlob(value, signal)
      return { blob, mimeType: blob.type || 'image/png', revisedPrompt }
    }
    /* v1.2.3：Mosi 的 img.mosi.cn 开了 Referer ACL——浏览器拉图会带
       Referer: http://127.0.0.1:8091/，被 CDN 直接 403 "denied by Referer ACL"，
       用户看到的是「生图成功返回 URL、随后整次失败」。no-referrer 不带来源页，
       与 Node/APK 原生通道的行为一致。 */
    const imgResponse = await request(value, {
      method: 'GET',
      signal,
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
    })
    const blob = await imgResponse.blob()
    return { blob, mimeType: blob.type || 'image/png', revisedPrompt }
  }
  return { blob: base64ToBlob(value.replace(/\s+/g, ''), 'image/png'), mimeType: 'image/png', revisedPrompt }
}

/** 从 responses 协议的响应体里找图：image_generation_call.result 优先，message 里的 markdown 图兜底 */
const extractImageFromResponsesPayload = async (
  payload: unknown,
  signal?: AbortSignal
): Promise<GeneratedImageResult | null> => {
  if (typeof payload !== 'object' || payload === null) {
    return null
  }
  const record = payload as Record<string, unknown>
  const output = Array.isArray(record.output) ? record.output : []
  for (const item of output) {
    if (typeof item !== 'object' || item === null) {
      continue
    }
    const entry = item as Record<string, unknown>
    if (entry.type === 'image_generation_call' && typeof entry.result === 'string' && entry.result) {
      const revised = typeof entry.revised_prompt === 'string' ? entry.revised_prompt : undefined
      return imageFromStringOrUrl(entry.result, revised, signal)
    }
    if (entry.type === 'message' && Array.isArray(entry.content)) {
      for (const part of entry.content) {
        if (typeof part !== 'object' || part === null) {
          continue
        }
        const text = (part as Record<string, unknown>).text
        if (typeof text === 'string') {
          const mdImg = /!\[[^\]]*\]\(([^)]+)\)/.exec(text)
          if (mdImg?.[1]) {
            return imageFromStringOrUrl(mdImg[1], undefined, signal)
          }
        }
      }
    }
  }
  return null
}

type GenerateParams = {
  baseUrl: string
  apiKey: string
  model: string
  prompt: string
  normalizedSize?: string
  referenceImages: ReferenceImageInput[]
  signal?: AbortSignal
  /** 回调收集实际请求的端点 URL：监控台记录「实际请求 URL」用（协议回退后是最后一次尝试的端点） */
  onEndpoint?: (url: string) => void
}

/** responses 协议：POST /v1/responses + image_generation 工具，SSE 流式，partial_image 兜底 */
const generateViaResponses = async (params: GenerateParams): Promise<GeneratedImageResult> => {
  const { baseUrl, apiKey, model, prompt, normalizedSize, referenceImages, signal, onEndpoint } = params
  if (isNativePlatform()) {
    throw new ApiError(
      'protocol',
      'APK 原生通道暂不支持 responses 协议（无法流式收图），请把生图协议改成 images 或 auto'
    )
  }
  if (isMosiBase(baseUrl)) {
    throw new ApiError(
      'protocol',
      'Mosi 生图渠道不支持 responses 协议，请改用 images 或 auto'
    )
  }
  const url = joinApiPath(baseUrl, '/responses')
  onEndpoint?.(url)
  // 参考图以 input_image 拼进 user 消息（dataURL）；没有就传纯文本
  let input: unknown = prompt
  if (referenceImages.length > 0) {
    const parts: ({ type: 'input_text'; text: string } | { type: 'input_image'; image_url: string })[] = [
      { type: 'input_text', text: prompt },
    ]
    for (const img of referenceImages) {
      parts.push({ type: 'input_image', image_url: await blobToDataUrl(img.blob) })
    }
    input = [{ role: 'user', content: parts }]
  }
  const response = await request(url, {
    method: 'POST',
    headers: { ...authHeaders(apiKey), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({
      model,
      input,
      store: false,
      stream: true,
      tools: [
        {
          type: 'image_generation',
          ...(normalizedSize ? { size: normalizedSize } : {}),
        },
      ],
    }),
    signal,
  })
  const contentType = (response.headers.get('Content-Type') ?? '').toLowerCase()
  if (contentType.includes('text/event-stream') && response.body) {
    let lastPartial = ''
    let textAccum = ''
    for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
      const trimmed = data.trim()
      if (!trimmed || trimmed === '[DONE]') {
        continue
      }
      let chunk: unknown
      try {
        chunk = JSON.parse(trimmed)
      } catch {
        continue
      }
      if (typeof chunk !== 'object' || chunk === null) {
        continue
      }
      const obj = chunk as Record<string, unknown>
      const type = typeof obj.type === 'string' ? obj.type : eventName
      if (type === 'error' || type === 'response.failed') {
        const errObj =
          (obj.error as Record<string, unknown> | undefined) ??
          ((obj.response as Record<string, unknown> | undefined)?.error as
            | Record<string, unknown>
            | undefined)
        throw new ApiError(
          'stream',
          typeof errObj?.message === 'string' ? errObj.message : 'Image generation failed'
        )
      }
      // 半成品图：完整结果没等到就断流时兜底（生成中途的模糊图也比失败强）
      if (
        type === 'response.image_generation_call.partial_image' &&
        typeof obj.partial_image_b64 === 'string' &&
        obj.partial_image_b64
      ) {
        lastPartial = obj.partial_image_b64
      }
      if (type === 'response.output_text.delta' && typeof obj.delta === 'string') {
        textAccum += obj.delta
      }
      if (type === 'response.output_item.done') {
        const found = await extractImageFromResponsesPayload({ output: [obj.item] }, signal)
        if (found) {
          return found
        }
      }
      if (type === 'response.completed') {
        const found = await extractImageFromResponsesPayload(obj.response, signal)
        if (found) {
          return found
        }
      }
    }
    if (lastPartial) {
      return imageFromStringOrUrl(lastPartial, undefined, signal)
    }
    const mdImg = /!\[[^\]]*\]\(([^)]+)\)/.exec(textAccum)
    if (mdImg?.[1]) {
      return imageFromStringOrUrl(mdImg[1], undefined, signal)
    }
    throw new ApiError('protocol', 'No image returned from Responses API')
  }
  const json: unknown = await response.json()
  const extracted = await extractImageFromResponsesPayload(json, signal)
  if (extracted) {
    return extracted
  }
  throw new ApiError('protocol', 'No image returned from Responses API')
}

/**
 * SiliconFlow（硅基流动）的图生图走 /v1/images/generations JSON，而不是 OpenAI 的
 * /v1/images/edits multipart：Qwen-Image-Edit-2509 的多图字段是 image/image2/image3
 * （base64 dataURL 或 URL，最多 3 张）。这是社区/官方文档口径，和 OpenAI 系不同；
 * 不单独分支的话，配了 SiliconFlow 的用户一开图生图就 404/400。
 */
const isSiliconFlowBase = (baseUrl: string): boolean =>
  /siliconflow\.(?:cn|com)/i.test(baseUrl)

/**
 * Mosi（MOSS）生图渠道判定（v1.2.3）。
 * 实测 api.mosi.cn 的 moss-image-sft-1.0：只支持 /images/generations 文生图，
 * **完全不支持参考图/图生图**（/images/edits 404），response_format 只认 url。
 * 网页端与 APK 都走同一判定，避免先打一次必失败的 edits。
 */
export const isMosiBase = (baseUrl: string): boolean => /(?:^|[./])api\.mos[is]\.cn/i.test(baseUrl)

/** 当前生图渠道是否支持参考图；Mosi 官方渠道明确不支持 */
export const imageModelSupportsReferences = (baseUrl: string): boolean => !isMosiBase(baseUrl)

/** OpenAI 官方/Azure 的多图 edits 用重复的 image[] 部件；单图仍是 image */
const isOpenAIOfficialBase = (baseUrl: string): boolean =>
  /(^|[./])openai\.com|openai\.azure\.com|cognitiveservices\.azure\.com/i.test(baseUrl)

/**
 * 400 是否在拒绝 response_format 的取值/字段本身。
 * 典型：Mosi "response_format must be url"；部分网关 "response_format is not supported"。
 * 只认明确提到 response_format/response format 的 400，避免把模型名/内容政策错误
 * 误判成协议问题。
 */
const isResponseFormatRejection = (error: unknown): boolean =>
  error instanceof ApiError &&
  error.kind === 'http' &&
  error.status === 400 &&
  /response[_ ]?format|image format/i.test(error.message) &&
  /url|b64|base64|format|not supported|unsupported|unknown|invalid|不支持|无效/i.test(error.message)

/** images 协议：文生图 POST /v1/images/generations；带参考图改走 /v1/images/edits（multipart 图生图） */
const generateViaImages = async (params: GenerateParams): Promise<GeneratedImageResult> => {
  const { baseUrl, apiKey, model, prompt, normalizedSize, referenceImages, signal, onEndpoint } = params
  let json: unknown
  const native = isNativePlatform()
  if (referenceImages.length > 0 && isSiliconFlowBase(baseUrl)) {
    // SiliconFlow：JSON generations + image/image2/image3；超过 3 张截断
    const url = joinApiPath(baseUrl, '/images/generations')
    onEndpoint?.(url)
    const images: Record<string, string> = {}
    for (let index = 0; index < Math.min(3, referenceImages.length); index += 1) {
      const key = index === 0 ? 'image' : `image${index + 1}`
      images[key] = await blobToDataUrl(referenceImages[index].blob)
    }
    const body = {
      model,
      prompt,
      n: 1,
      // SiliconFlow 的尺寸字段是 image_size；Qwen-Image-Edit 明确不支持尺寸，传了会被忽略
      ...(normalizedSize ? { image_size: normalizedSize } : {}),
      ...images,
    }
    if (native) {
      json = await nativeImageJson(url, body, authHeaders(apiKey), signal)
    } else {
      const response = await request(url, {
        method: 'POST',
        headers: { ...authHeaders(apiKey), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      })
      json = await response.json()
    }
  } else if (referenceImages.length > 0) {
    // 图生图：multipart/form-data，不手动设 Content-Type（浏览器需要自带 boundary）
    const url = joinApiPath(baseUrl, '/images/edits')
    onEndpoint?.(url)
    // OpenAI 官方多图用 image[]；单图与其余兼容网关用 image
    const imageField =
      referenceImages.length > 1 && isOpenAIOfficialBase(baseUrl) ? 'image[]' : 'image'
    if (native) {
      /* APK：CapacitorHttp 手工拼 multipart（FormData 过不了 JS→native 桥）。
         字段名与网页端一致（OpenAI 官方多图 image[]，其余 image）；
         字段顺序 model/prompt/size 与网页端一致。 */
      const fields = [
        { key: 'model', value: model },
        { key: 'prompt', value: prompt },
        ...(normalizedSize ? [{ key: 'size', value: normalizedSize }] : []),
      ]
      json = await nativeImageForm(url, fields, referenceImages, authHeaders(apiKey), signal, imageField)
    } else {
      const form = new FormData()
      form.append('model', model)
      form.append('prompt', prompt)
      if (normalizedSize) {
        form.append('size', normalizedSize)
      }
      for (const img of referenceImages) {
        form.append(imageField, img.blob, 'reference.png')
      }
      const response = await request(url, {
        method: 'POST',
        headers: authHeaders(apiKey),
        body: form,
        signal,
      })
      json = await response.json()
    }
  } else {
    const url = joinApiPath(baseUrl, '/images/generations')
    onEndpoint?.(url)
    /* response_format 兼容策略（v1.2.3）：
       - 网页端优先 b64_json：URL 结果要再 GET 拉图，多数 CDN 不发 ACAO 会被 CORS 拦；
       - 但部分服务端（实测 Mosi / moss-image-sft-1.0）**只接受 url**，对 b64_json
         直接回 400 "response_format must be url"；此前这条 400 被当作「协议不支持」
         去回退不存在的 responses，用户只看到「回退 responses 亦失败」。
       - 这里在同一 images 协议内按 400 文案重试：b64_json → url → 不传字段。
         400 不产生图片、不计费；只有成功那次才返回图。
       - SiliconFlow 文生图没有 response_format/size 字段，保持不传。 */
    const sf = isSiliconFlowBase(baseUrl)
    /* Mosi 只认 url：直接发 url，省掉一次必然 400 的 b64_json 往返。 */
    const formats: (('b64_json' | 'url') | undefined)[] = sf
      ? [undefined]
      : isMosiBase(baseUrl)
        ? ['url']
        : ['b64_json', 'url', undefined]
    const postGeneration = async (responseFormat: 'b64_json' | 'url' | undefined) => {
      const body = {
        model,
        prompt,
        n: 1,
        ...(responseFormat ? { response_format: responseFormat } : {}),
        ...(normalizedSize ? (sf ? { image_size: normalizedSize } : { size: normalizedSize }) : {}),
      }
      if (native) {
        return nativeImageJson(url, body, authHeaders(apiKey), signal)
      }
      const response = await request(url, {
        method: 'POST',
        headers: { ...authHeaders(apiKey), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      })
      return response.json()
    }
    let lastError: unknown
    for (const responseFormat of formats) {
      try {
        json = await postGeneration(responseFormat)
        lastError = undefined
        break
      } catch (error) {
        lastError = error
        if (!isResponseFormatRejection(error) || responseFormat === formats.at(-1)) {
          throw error
        }
        // 只对「字段取值/字段本身不被接受」的 400 换一种 response_format；
        // 其它 400（模型名错、鉴权）立刻上抛，避免把真实原因掩盖成三次重试。
      }
    }
    if (lastError) {
      throw lastError
    }
  }
  // 少数网关用 text/plain 返回 JSON 字符串；原生通道也会按字符串交回
  if (typeof json === 'string') {
    try {
      json = JSON.parse(json)
    } catch {
      // 保持原值，走下面的协议错误
    }
  }
  if (typeof json !== 'object' || json === null) {
    throw new ApiError('protocol', 'Invalid image generation response')
  }
  /* OpenAI 兼容返回 data[]；SiliconFlow 返回 images[]（items 多为 {url}）。
     两者都收，避免「明明生成成功却报 No image returned」。 */
  const record = json as { data?: unknown; images?: unknown }
  const data = Array.isArray(record.data)
    ? record.data
    : Array.isArray(record.images)
      ? record.images
      : undefined
  const item = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined
  if (!item) {
    throw new ApiError('protocol', 'No image returned')
  }
  const revisedPrompt = typeof item.revised_prompt === 'string' ? item.revised_prompt : undefined
  if (typeof item.b64_json === 'string' && item.b64_json) {
    return imageFromStringOrUrl(item.b64_json, revisedPrompt, signal)
  }
  if (typeof item.url === 'string' && item.url) {
    return imageFromStringOrUrl(item.url, revisedPrompt, signal)
  }
  // 少数聚合站把 base64 放在 image 字段
  if (typeof item.image === 'string' && item.image) {
    return imageFromStringOrUrl(item.image, revisedPrompt, signal)
  }
  throw new ApiError('protocol', 'Unsupported image response format')
}

/** 协议回退判据：响应不符合协议，或服务端用这些状态码表达「不认识这个端点/协议」 */
const shouldFallbackProtocol = (error: unknown): boolean =>
  error instanceof ApiError &&
  (error.kind === 'protocol' ||
    (error.kind === 'http' &&
      error.status !== undefined &&
      [400, 404, 405, 422, 501].includes(error.status)))

/** 客户端兜底超时：服务端悬挂（连接建立却不回数据）时块不能永远停在「生成中」 */
const GENERATION_TIMEOUT_MS = 180_000

/** 外层 signal（可为空）与兜底超时组合成一个内部 signal；返回 cancel 供收尾清理 */
const withGenerationTimeout = (
  signal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cancel: () => void } => {
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(new ApiError('network', `Image generation timed out after ${Math.round(timeoutMs / 1000)}s`)),
    timeoutMs
  )
  const onOuterAbort = () => controller.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) {
      controller.abort(signal.reason)
    } else {
      signal.addEventListener('abort', onOuterAbort, { once: true })
    }
  }
  return {
    signal: controller.signal,
    cancel: () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onOuterAbort)
    },
  }
}

/**
 * 生图统一入口。protocol='auto' 时先走 images 协议（DeepChat 默认序），失败按
 * shouldFallbackProtocol 换 responses 重试一次；显式指定协议时不回退。
 * abort 不回退：用户主动停止，重试只会违背意图。
 * auto 回退后再失败时把两次失败原因拼在一起上抛——只抛第二次的 404 会把
 * 首次的真实原因（内容政策/模型名错）吞掉，排障方向被误导。
 * APK 门控：原生 WebView 的 fetch 强制 CORS，多数生图端点必挂，入口直接拒绝。
 */
export const generateImage = async ({
  baseUrl,
  apiKey,
  model,
  prompt,
  size,
  protocol = 'auto',
  referenceImage,
  referenceImages: extraReferenceImages,
  signal,
}: {
  baseUrl: string
  apiKey: string
  model: string
  prompt: string
  /** 'auto' 或空串不传 size 字段，尺寸由服务端决定 */
  size?: string
  protocol?: 'auto' | 'images' | 'responses'
  /** 单参考图（旧签名，标签生图/首话立绘） */
  referenceImage?: ReferenceImageInput
  /** v1.2.2：多参考图（用户附件 + persona 差分），按顺序进 multipart */
  referenceImages?: ReferenceImageInput[]
  signal?: AbortSignal
}): Promise<GeneratedImageResult> => {
  const normalizedSize =
    size && size.trim() && size.trim().toLowerCase() !== 'auto' ? size.trim() : undefined
  // 上限 8 张：OpenAI edits 最多 16 张，但一次回合把所有附件都塞进去会拖垮请求；
  // 顺序是「用户当条消息附件在前、persona 差分在后」，截断时优先保留用户图。
  const referenceImages = [
    ...(referenceImage ? [referenceImage] : []),
    ...(extraReferenceImages ?? []),
  ].slice(0, 8)
  /* 渠道级防线：即使调用方忘了按能力裁剪，Mosi 也不会去打 /images/edits。 */
  const effectiveReferenceImages = imageModelSupportsReferences(baseUrl) ? referenceImages : []
  let lastEndpoint = ''
  const startedAt = Date.now()
  /* APK 不再一刀切禁用：images 协议走 CapacitorHttp 原生通道（绕过 WebView CORS）；
     responses 依赖 SSE 流式收图，原生通道不支持，自动回退时直接走 images。 */
  if (isMosiBase(baseUrl) && protocol === 'responses') {
    throw new ApiError(
      'protocol',
      'Mosi 生图渠道只支持 images 协议（/images/generations），请把生图协议改成 images 或 auto'
    )
  }
  if (isNativePlatform() && protocol === 'responses') {
    throw new ApiError(
      'protocol',
      'APK 原生通道暂不支持 responses 协议（无法流式收图），请把生图协议改成 images 或 auto'
    )
  }
  const { signal: guardedSignal, cancel } = withGenerationTimeout(signal, GENERATION_TIMEOUT_MS)
  const params: GenerateParams = {
    baseUrl,
    apiKey,
    model,
    prompt,
    normalizedSize,
    referenceImages: effectiveReferenceImages,
    signal: guardedSignal,
    onEndpoint: (url) => {
      lastEndpoint = url
    },
  }
  try {
    let result: GeneratedImageResult
    if (protocol === 'responses') {
      result = await generateViaResponses(params)
    } else if (protocol === 'images') {
      result = await generateViaImages(params)
    } else {
      try {
        result = await generateViaImages(params)
      } catch (error) {
        // APK 原生通道只有 images 一条路，别回退到必然失败的 responses
        if (
          isNativePlatform() ||
          isSiliconFlowBase(baseUrl) ||
          isMosiBase(baseUrl) ||
          guardedSignal.aborted ||
          !shouldFallbackProtocol(error)
        ) {
          throw error
        }
        try {
          result = await generateViaResponses(params)
        } catch (fallbackError) {
          const firstMessage = error instanceof Error ? error.message : String(error)
          const fallbackMessage =
            fallbackError instanceof Error ? fallbackError.message : String(fallbackError)
          throw new ApiError('protocol', `${firstMessage}（回退 responses 协议亦失败：${fallbackMessage}）`)
        }
      }
    }
    // 监控台：生图请求无论成败各记一条；成功带图片字节数
    recordImageMonitor({
      ok: true,
      endpoint: lastEndpoint,
      model,
      size: normalizedSize,
      prompt,
      ms: Date.now() - startedAt,
      detail: `成功 ${result.blob.size} 字节（${result.mimeType}）`,
    })
    return result
  } catch (error) {
    recordImageMonitor({
      ok: false,
      endpoint: lastEndpoint,
      model,
      size: normalizedSize,
      prompt,
      ms: Date.now() - startedAt,
      detail: error instanceof Error ? error.message : String(error),
    })
    throw error
  } finally {
    // 兜底超时定时器必须收尾：早退/抛错路径都清，防定时器孤儿
    cancel()
  }
}

/* ------------------------------------------------------------------ 监控台埋点 */

/** 监控台记录形状：provider=生图渠道、endpoint=实际请求 URL、detail=提示词前 120 字 + 结果 */
const recordImageMonitor = (entry: {
  ok: boolean
  endpoint: string
  model: string
  size?: string
  prompt: string
  ms: number
  detail: string
}) => {
  recordMonitor({
    kind: 'image',
    provider: '生图渠道',
    endpoint: entry.endpoint || '未知端点',
    model: [entry.model, entry.size].filter(Boolean).join(' · '),
    ok: entry.ok,
    ms: entry.ms,
    detail: `${Array.from(entry.prompt.trim()).slice(0, 120).join('')} · ${entry.detail}`,
  })
}
