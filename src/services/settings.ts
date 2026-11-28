import { create } from 'zustand'
import type { TtsVoice } from './api/speech.js'
import {
  DEFAULT_PROVIDERS,
  DEEPSEEK_PROVIDER_ID,
  type ProviderConfig,
  type ProviderKind,
} from './api/providers/types.js'
import { normalizeLocation, type UserLocation } from './location.js'
import { isValidBirthday } from '../utils/birthday.js'
import type { SearchEngineSetting } from './websearch.js'

export type Locale = 'zh-CN' | 'en-US'

export type { SearchEngineSetting }

/** 主题偏好；默认跟随系统 */
export type ThemePreference = 'light' | 'dark' | 'system'

export type { ProviderConfig, ProviderKind }

/**
 * 生图渠道协议（测试版）：auto = images 协议优先、失败换 responses 重试一次
 * （反向同理）；images 固定走 /v1/images/*，responses 固定走 /v1/responses。
 */
export type ImageGenProtocol = 'auto' | 'images' | 'responses'

/**
 * v1.2.2 生图方言：
 * - auto：供应商支持 tools 就用工具，否则用标签（推荐）
 * - tool：只用工具；供应商不支持时运行时降级标签
 * - tag：只用标签（老行为）
 */
export type ImageToolMode = 'auto' | 'tool' | 'tag'

export const IMAGE_GEN_SIZES = ['1024x1024', '1024x1536', '1536x1024', 'auto'] as const
export type ImageGenSize = (typeof IMAGE_GEN_SIZES)[number]

/** 本机设置，存 localStorage：API Key（DeepSeek）、文字供应商列表、语言、主题、位置、朗读音色、深度思考与智能搜索开关、侧边栏收起状态 */
type Settings = {
  apiKey: string | null
  /** 文字模型供应商列表（含各自 Key）；语音恒走 DeepSeek */
  providers: ProviderConfig[]
  /** 当前使用的文字供应商 id；空串回退 deepseek */
  textProviderId: string
  locale: Locale
  themePreference: ThemePreference
  location: UserLocation | null
  ttsVoice: TtsVoice
  thinking: boolean
  /** 自定义思考参数（字符串 JSON，空=全自动）：合并并覆盖按供应商/模型自动发送的思考参数 */
  thinkingParams: string
  search: boolean
  /** 网页搜索走哪条路线：自动 / DeepSeek 官方检索 / 供应商自带联网（OpenRouter）/ 百度搜索 */
  searchEngine: SearchEngineSetting
  /** 百度千帆 API Key（百度搜索路线用）；网页端浏览器直连会被 CORS 拦，APK 内走原生通道 */
  baiduKey: string
  siderCollapsed: boolean
  /** Galgame 舞台视图开关；false = 原版聊天界面 */
  galgameView: boolean
  /** Gal 演出：打字速度（字/秒，8~80，老插件同款） */
  galCps: number
  /** Gal 演出：打字机逐字显示（默认开；关=每段整行直出。系统"减少动态效果"不再越权旁路） */
  galTypewriter: boolean
  /** Gal 演出：段末自动推进前的停顿（ms，0~3000） */
  galAutoDelay: number
  /** Gal 演出：播完自动推进下一段 */
  galAutoAdvance: boolean
  /** Gal 演出：输出结束后自动收起对话框 */
  galAutoClose: boolean
  /** Gal 演出：点选项/预设后自动发送（关=只填进输入框） */
  galAutoSend: boolean
  /** Gal 演出：自动朗读（v0.2.5）：每句打完调 DeepSeek TTS，念完才推进下一句 */
  galAutoRead: boolean
  /** 立绘位置记忆（归一化 0..1，null=默认位）；拖动后落盘 */
  galCharPos: { x: number; y: number } | null
  /** 立绘缩放记忆（0.4~2.5）；手柄缩放后落盘 */
  galCharScale: number
  /** 权重记忆（老插件 preview.5 全量移植）：开关只控注入，结算不受影响 */
  memoryEnabled: boolean
  /** 每次注入的记忆预算字数（500~10000，老插件同款 clamp，缺省 3000） */
  memoryBudget: number
  /** 增量注入阈值：双方消息累计聊满这么多字重新注入一轮记忆（0=关，0~50000，缺省 3000） */
  memInjectEvery: number
  /** 用户的称呼：Splash 问候「{称呼}，你好」与 system prompt 注入共用；默认「用户」 */
  userName: string
  /** v1.1.0：用户生日（MM-DD，如 02-14）；空串=未设置（生日通知等功能读取） */
  userBirthday: string
  /** 把当前日期上传给模型（system prompt 时间块 / latest_reminder / 检索时效）；默认开 */
  sendCurrentDate: boolean
  /** 首次对话自动附带角色主立绘（所有供应商：DeepSeek 走文件上传，OpenAI 兼容走 base64）；默认开 */
  uploadSpriteOnFirst: boolean
  /** 跳过开机启动页（Splash）；默认关 */
  skipSplash: boolean
  /** 侧栏迷你月历是否收起（只留标题条）；默认收起 */
  calendarCollapsed: boolean
  /** 舞台测试模式（v1.0.0.Prev）：观察态+数据面板；键沿用舞台旧键 chatbox:gal-testmode，开关搬进设置后双处同步 */
  galTestMode: boolean
  /** 舞台思考计时（v1.0.1）：思考期间显示「思考中… Ns」；默认开 */
  galThinkSeconds: boolean
  /** 生图渠道开关（测试版，默认关）：开且 baseUrl/model 非空才注入生图协议并结算生图标签 */
  imageGenEnabled: boolean
  /** 生图渠道 Base URL（OpenAI 兼容，已带 /v1 结尾则不重复拼） */
  imageGenBaseUrl: string
  /** 生图渠道 API Key */
  imageGenApiKey: string
  /** 生图模型名 */
  imageGenModel: string
  /** 生图尺寸；'auto' 表示不传 size 字段由服务端决定 */
  imageGenSize: ImageGenSize
  /** 生图协议路线 */
  imageGenProtocol: ImageGenProtocol
  /** v1.2.2：生图方言 auto/tool/tag */
  imageToolMode: ImageToolMode
  /**
   * v1.2.2：允许模型自主起意生图。关闭后只有用户按画图按钮/手写 [draw_pic]
   * 的回合才注入工具或标签教学——模型物理上不知道会画画，比事后拦可靠。
   * 默认开：与旧版「生图渠道开启即注入标签协议」的自主行为保持一致。
   */
  imageAutoGenerate: boolean
}

const KEYS = {
  apiKey: 'chat-demo:api-key',
  providers: 'chatbox:providers',
  textProviderId: 'chatbox:text-provider',
  locale: 'chat-demo:locale',
  location: 'chat-demo:location',
  themePreference: 'chat-demo:theme-preference',
  ttsVoice: 'chat-demo:tts-voice',
  thinking: 'chat-demo:thinking',
  thinkingParams: 'chatbox:thinking-params',
  search: 'chat-demo:search',
  searchEngine: 'chatbox:search-engine',
  baiduKey: 'chatbox:baidu-key',
  siderCollapsed: 'chat-demo:sider-collapsed',
  galgameView: 'chatbox:galgame-view',
  galCps: 'chatbox:gal-cps',
  galTypewriter: 'chatbox:gal-typewriter',
  galAutoDelay: 'chatbox:gal-auto-delay',
  galAutoAdvance: 'chatbox:gal-auto-advance',
  galAutoClose: 'chatbox:gal-auto-close',
  galAutoSend: 'chatbox:gal-auto-send',
  galAutoRead: 'chatbox:gal-autoread',
  galCharPos: 'chatbox:gal-char-pos',
  galCharScale: 'chatbox:gal-char-scale',
  memoryEnabled: 'chatbox:memory-enabled',
  memoryBudget: 'chatbox:memory-budget',
  memInjectEvery: 'chatbox:mem-inject-every',
  userName: 'chatbox:user-name',
  /** v1.1.0：用户生日（MM-DD；空串=未设置） */
  userBirthday: 'chatbox:user-birthday',
  sendCurrentDate: 'chatbox:send-current-date',
  uploadSpriteOnFirst: 'chatbox:upload-sprite-first',
  skipSplash: 'chatbox:skip-splash',
  calendarCollapsed: 'chatbox:calendar-collapsed',
  /** 舞台测试模式：沿用 v1.0.0.Prev 舞台驱动层的旧键，旧值无缝继承 */
  galTestMode: 'chatbox:gal-testmode',
  galThinkSeconds: 'chatbox:gal-think-seconds',
  imageGenEnabled: 'chatbox:image-gen-enabled',
  imageGenBaseUrl: 'chatbox:image-gen-base-url',
  imageGenApiKey: 'chatbox:image-gen-api-key',
  imageGenModel: 'chatbox:image-gen-model',
  imageGenSize: 'chatbox:image-gen-size',
  imageGenProtocol: 'chatbox:image-gen-protocol',
  imageToolMode: 'chatbox:image-tool-mode',
  imageAutoGenerate: 'chatbox:image-auto-generate',
} as const

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
    // 存储不可用时只在内存中生效
  }
}

/** 位置选择模式跟随浏览器语言，与应用内选择的界面语言无关。 */
export const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

const initialLocale = (): Locale => {
  const saved = read(KEYS.locale)
  if (saved === 'zh-CN' || saved === 'en-US') {
    return saved
  }
  return isChineseBrowser() ? 'zh-CN' : 'en-US'
}

const initialLocation = (): UserLocation | null => {
  try {
    const location = normalizeLocation(JSON.parse(read(KEYS.location) ?? 'null'))
    if (!location) {
      return null
    }
    return isChineseBrowser()
      ? location.region === 'CN' && location.province
        ? location
        : null
      : { region: location.region }
  } catch {
    return null
  }
}

/** 未保存过时跟随系统 */
const initialThemePreference = (): ThemePreference => {
  const saved = read(KEYS.themePreference)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

/** 未保存过时使用服务端默认音色 stella（海星） */
const initialTtsVoice = (): TtsVoice => (read(KEYS.ttsVoice) === 'tide' ? 'tide' : 'stella')

const SEARCH_ENGINE_VALUES: SearchEngineSetting[] = ['auto', 'deepseek', 'provider', 'baidu']

const initialSearchEngine = (): SearchEngineSetting => {
  const saved = read(KEYS.searchEngine)
  return SEARCH_ENGINE_VALUES.includes(saved as SearchEngineSetting)
    ? (saved as SearchEngineSetting)
    : 'auto'
}

/** 供应商配置：出厂列表 + localStorage 覆盖（deepseek 条目的 Key 永远取 settings.apiKey） */
const initialProviders = (): ProviderConfig[] => {
  const base = DEFAULT_PROVIDERS.map((p) =>
    p.kind === 'deepseek' ? { ...p, apiKey: '' } : { ...p }
  )
  try {
    const raw = JSON.parse(read(KEYS.providers) ?? 'null') as unknown
    if (Array.isArray(raw)) {
      const merged: ProviderConfig[] = []
      for (const item of raw) {
        const record = item as Record<string, unknown>
        const kind = record.kind
        // v0.2.3：新增 anthropic（自定义 Anthropic 兼容端点 / Coding Plan）也要被持久层认
        if (kind !== 'deepseek' && kind !== 'openai' && kind !== 'anthropic' && kind !== 'demo') {
          continue
        }
        merged.push({
          id: typeof record.id === 'string' && record.id ? record.id : '',
          kind,
          name: typeof record.name === 'string' ? record.name : '',
          baseUrl: typeof record.baseUrl === 'string' ? record.baseUrl : '',
          apiKey: kind === 'deepseek' ? '' : typeof record.apiKey === 'string' ? record.apiKey : '',
          model: typeof record.model === 'string' ? record.model : '',
          // v1.2.2：工具能力显式开关；旧配置没有该字段 = 按 kind 默认（支持）
          ...(record.supportsTools === false ? { supportsTools: false } : {}),
        })
      }
      // 出厂的 deepseek/demo 条目始终保留（demo 供无 Key 测试）
      const missing = base.filter((p) => !merged.some((m) => m.id === p.id))
      return [...merged.filter((m) => m.id), ...missing]
    }
  } catch {
    // 损坏的配置回退出厂列表
  }
  return base
}

const initialTextProviderId = (): string => {
  const saved = read(KEYS.textProviderId)
  if (saved) {
    return saved
  }
  return DEEPSEEK_PROVIDER_ID
}

/** 读一个带 clamp 的数字设置；键不存在时回退默认（Number(null)=0 的坑不能踩）；round=false 保留小数 */
const readNumber = (key: string, fallback: number, min: number, max: number, round = true): number => {
  const raw = read(key)
  if (raw === null || raw.trim() === '') {
    return fallback
  }
  const n = Number(raw)
  if (!Number.isFinite(n)) {
    return fallback
  }
  const v = Math.min(max, Math.max(min, n))
  return round ? Math.round(v) : v
}

/** 称呼默认值（Splash 问候与 system prompt 注入共用）；v1.1.2 用户钦定：没填就称呼「用户」，不内置任何专名示例 */
export const DEFAULT_USER_NAME = '用户'

/** 称呼：存过就用存的（trim 掉首尾空白），没存过/存空回默认 */
const initialUserName = (): string => {
  const saved = read(KEYS.userName)?.trim()
  return saved ? saved : DEFAULT_USER_NAME
}

/** 生图尺寸：存过的合法值才认，坏数据/未存回默认 auto */
const readImageGenSize = (): ImageGenSize =>
  (IMAGE_GEN_SIZES as readonly string[]).includes(read(KEYS.imageGenSize) ?? '')
    ? (read(KEYS.imageGenSize) as ImageGenSize)
    : 'auto'

/** 生图协议：auto/images/responses 之外的值一律回 auto */
const readImageGenProtocol = (): ImageGenProtocol => {
  const saved = read(KEYS.imageGenProtocol)
  return saved === 'images' || saved === 'responses' ? saved : 'auto'
}

/** 生图方言：只认 auto/tool/tag，坏数据回 auto（供应商不支持时自动退回标签） */
const readImageToolMode = (): ImageToolMode => {
  const saved = read(KEYS.imageToolMode)
  return saved === 'tool' || saved === 'tag' ? saved : 'auto'
}

const readCharPos = (): { x: number; y: number } | null => {
  try {
    const raw = JSON.parse(read(KEYS.galCharPos) ?? 'null') as { x?: unknown; y?: unknown } | null
    if (raw && typeof raw === 'object') {
      const x = Number(raw.x)
      const y = Number(raw.y)
      if (Number.isFinite(x) && Number.isFinite(y)) {
        return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) }
      }
    }
  } catch {
    // 坏数据当默认位
  }
  return null
}

export const useSettings = create<Settings>(() => ({
  apiKey: read(KEYS.apiKey),
  providers: initialProviders(),
  textProviderId: initialTextProviderId(),
  locale: initialLocale(),
  location: initialLocation(),
  themePreference: initialThemePreference(),
  ttsVoice: initialTtsVoice(),
  thinking: read(KEYS.thinking) === 'true',
  thinkingParams: read(KEYS.thinkingParams) ?? '',
  search: read(KEYS.search) === 'true',
  searchEngine: initialSearchEngine(),
  baiduKey: read(KEYS.baiduKey) ?? '',
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
  galgameView: read(KEYS.galgameView) !== 'false',
  galCps: readNumber(KEYS.galCps, 26, 8, 80),
  galTypewriter: read(KEYS.galTypewriter) !== 'false',
  galAutoDelay: readNumber(KEYS.galAutoDelay, 480, 0, 3000),
  galAutoAdvance: read(KEYS.galAutoAdvance) !== 'false',
  galAutoClose: read(KEYS.galAutoClose) !== 'false',
  galAutoSend: read(KEYS.galAutoSend) !== 'false',
  galAutoRead: read(KEYS.galAutoRead) === 'true',
  galCharPos: readCharPos(),
  galCharScale: readNumber(KEYS.galCharScale, 1, 0.4, 2.5, false),
  memoryEnabled: read(KEYS.memoryEnabled) !== 'false',
  memoryBudget: readNumber(KEYS.memoryBudget, 3000, 500, 10000),
  memInjectEvery: readNumber(KEYS.memInjectEvery, 3000, 0, 50000),
  userName: initialUserName(),
  // v1.1.0：用户生日：只认合法 MM-DD，坏数据/未存回空串（=未设置）
  userBirthday: isValidBirthday(read(KEYS.userBirthday)) ? (read(KEYS.userBirthday) as string) : '',
  sendCurrentDate: read(KEYS.sendCurrentDate) !== 'false',
  // 默认开（所有供应商都能发：DeepSeek 走 Files API file_id，其余走内联 base64 图片），
  // 只有用户显式关过（存过 'false'）才关
  uploadSpriteOnFirst: read(KEYS.uploadSpriteOnFirst) !== 'false',
  skipSplash: read(KEYS.skipSplash) === 'true',
  calendarCollapsed: read(KEYS.calendarCollapsed) !== 'false',
  galTestMode: read(KEYS.galTestMode) === 'true',
  galThinkSeconds: read(KEYS.galThinkSeconds) !== 'false',
  imageGenEnabled: read(KEYS.imageGenEnabled) === 'true',
  imageGenBaseUrl: read(KEYS.imageGenBaseUrl) ?? '',
  imageGenApiKey: read(KEYS.imageGenApiKey) ?? '',
  imageGenModel: read(KEYS.imageGenModel) ?? '',
  imageGenSize: readImageGenSize(),
  imageGenProtocol: readImageGenProtocol(),
  imageToolMode: readImageToolMode(),
  // 默认开：旧版生图渠道开启即每轮注入标签协议，保持同样的「模型可自主起意」行为；
  // 用户关掉后只有 [draw_pic]/按钮回合才注入。
  imageAutoGenerate: read(KEYS.imageAutoGenerate) !== 'false',
}))

export const setLocale = (locale: Locale) => {
  write(KEYS.locale, locale)
  useSettings.setState({ locale })
}

export const setLocation = (value: UserLocation | null) => {
  const location = normalizeLocation(value)
  write(KEYS.location, location ? JSON.stringify(location) : null)
  useSettings.setState({ location })
}

export const setThemePreference = (themePreference: ThemePreference) => {
  write(KEYS.themePreference, themePreference)
  useSettings.setState({ themePreference })
}

export const setTtsVoice = (ttsVoice: TtsVoice) => {
  write(KEYS.ttsVoice, ttsVoice)
  useSettings.setState({ ttsVoice })
}

export const setApiKey = (apiKey: string | null) => {
  write(KEYS.apiKey, apiKey)
  useSettings.setState({ apiKey })
}

export const setProviders = (providers: ProviderConfig[]) => {
  write(KEYS.providers, JSON.stringify(providers))
  useSettings.setState({ providers })
}

export const setTextProviderId = (textProviderId: string) => {
  write(KEYS.textProviderId, textProviderId)
  useSettings.setState({ textProviderId })
}

/** 当前文字供应商；找不到时回退 deepseek，再不行取第一个 */
export const resolveTextProvider = (state: Settings): ProviderConfig => {
  const { providers, textProviderId } = state
  const active = providers.find((p) => p.id === textProviderId)
  if (active) {
    return active
  }
  return (
    providers.find((p) => p.id === DEEPSEEK_PROVIDER_ID) ?? providers[0] ?? DEFAULT_PROVIDERS[0]
  )
}

export const setThinking = (thinking: boolean) => {
  write(KEYS.thinking, String(thinking))
  useSettings.setState({ thinking })
}

export const setSearch = (search: boolean) => {
  write(KEYS.search, String(search))
  useSettings.setState({ search })
}

/** 自定义思考参数：原样保存，非法 JSON 由设置页拦截；请求时再解析兜底 */
export const setThinkingParams = (thinkingParams: string) => {
  write(KEYS.thinkingParams, thinkingParams)
  useSettings.setState({ thinkingParams })
}

export const setSearchEngine = (searchEngine: SearchEngineSetting) => {
  write(KEYS.searchEngine, searchEngine)
  useSettings.setState({ searchEngine })
}

export const setBaiduKey = (baiduKey: string) => {
  write(KEYS.baiduKey, baiduKey)
  useSettings.setState({ baiduKey })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  write(KEYS.siderCollapsed, String(siderCollapsed))
  useSettings.setState({ siderCollapsed })
}

export const setGalgameView = (galgameView: boolean) => {
  write(KEYS.galgameView, String(galgameView))
  useSettings.setState({ galgameView })
}

/** 舞台测试模式：设置页与舞台 ⋯ 菜单双入口共用（菜单切换经这里回写） */
export const setGalTestMode = (galTestMode: boolean) => {
  write(KEYS.galTestMode, String(galTestMode))
  useSettings.setState({ galTestMode })
}

export const setGalThinkSeconds = (galThinkSeconds: boolean) => {
  write(KEYS.galThinkSeconds, String(galThinkSeconds))
  useSettings.setState({ galThinkSeconds })
}

/* ---------------- 生图渠道（测试版） ---------------- */

export const setImageGenEnabled = (value: boolean) => {
  write(KEYS.imageGenEnabled, String(value))
  useSettings.setState({ imageGenEnabled: value })
}

export const setImageGenBaseUrl = (value: string) => {
  write(KEYS.imageGenBaseUrl, value)
  useSettings.setState({ imageGenBaseUrl: value })
}

export const setImageGenApiKey = (value: string) => {
  write(KEYS.imageGenApiKey, value)
  useSettings.setState({ imageGenApiKey: value })
}

export const setImageGenModel = (value: string) => {
  write(KEYS.imageGenModel, value)
  useSettings.setState({ imageGenModel: value })
}

export const setImageGenSize = (value: ImageGenSize) => {
  write(KEYS.imageGenSize, value)
  useSettings.setState({ imageGenSize: value })
}

export const setImageGenProtocol = (value: ImageGenProtocol) => {
  write(KEYS.imageGenProtocol, value)
  useSettings.setState({ imageGenProtocol: value })
}

/** v1.2.2：生图方言（auto/tool/tag）；写坏值按 auto 存 */
export const setImageToolMode = (value: ImageToolMode) => {
  const mode: ImageToolMode = value === 'tool' || value === 'tag' ? value : 'auto'
  write(KEYS.imageToolMode, mode)
  useSettings.setState({ imageToolMode: mode })
}

/** v1.2.2：模型自主生图开关（关=只在用户主动要求时注入） */
export const setImageAutoGenerate = (value: boolean) => {
  write(KEYS.imageAutoGenerate, String(value))
  useSettings.setState({ imageAutoGenerate: value })
}

/* ---------------- Gal 演出（老插件「演出」设置卡同款） ---------------- */

const clampNum = (value: number, min: number, max: number, round = true): number => {
  const v = Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min
  return round ? Math.round(v) : v
}

export const setGalCps = (value: number) => {
  const galCps = clampNum(value, 8, 80)
  write(KEYS.galCps, String(galCps))
  useSettings.setState({ galCps })
}

export const setGalAutoDelay = (value: number) => {
  const galAutoDelay = clampNum(value, 0, 3000)
  write(KEYS.galAutoDelay, String(galAutoDelay))
  useSettings.setState({ galAutoDelay })
}

export const setGalTypewriter = (value: boolean) => {
  write(KEYS.galTypewriter, String(value))
  useSettings.setState({ galTypewriter: value })
}

export const setGalAutoAdvance = (value: boolean) => {
  write(KEYS.galAutoAdvance, String(value))
  useSettings.setState({ galAutoAdvance: value })
}

export const setGalAutoClose = (value: boolean) => {
  write(KEYS.galAutoClose, String(value))
  useSettings.setState({ galAutoClose: value })
}

export const setGalAutoSend = (value: boolean) => {
  write(KEYS.galAutoSend, String(value))
  useSettings.setState({ galAutoSend: value })
}

/** 自动朗读（逐句念完才推进）：真正生效还要求有 DeepSeek API Key，见设置卡提示 */
export const setGalAutoRead = (value: boolean) => {
  write(KEYS.galAutoRead, String(value))
  useSettings.setState({ galAutoRead: value })
}

export const setGalCharPos = (value: { x: number; y: number } | null) => {
  const galCharPos =
    value && Number.isFinite(value.x) && Number.isFinite(value.y)
      ? { x: Math.min(1, Math.max(0, value.x)), y: Math.min(1, Math.max(0, value.y)) }
      : null
  write(KEYS.galCharPos, galCharPos ? JSON.stringify(galCharPos) : null)
  useSettings.setState({ galCharPos })
}

export const setGalCharScale = (value: number) => {
  const galCharScale = clampNum(value, 0.4, 2.5, false)
  write(KEYS.galCharScale, String(galCharScale))
  useSettings.setState({ galCharScale })
}

/** 权重记忆开关（老插件 popup 同款：开关只控注入，已存的记忆保留） */
export const setMemoryEnabled = (value: boolean) => {
  write(KEYS.memoryEnabled, String(value))
  useSettings.setState({ memoryEnabled: value })
}

/** 记忆注入预算（clamp 500~10000，老插件 normalizeSettings 同口径） */
export const setMemoryBudget = (value: number) => {
  const memoryBudget = clampNum(value, 500, 10000)
  write(KEYS.memoryBudget, String(memoryBudget))
  useSettings.setState({ memoryBudget })
}

/** 增量注入阈值（0~50000，0=关；老插件 normalizeSettings 同口径） */
export const setMemInjectEvery = (value: number) => {
  const memInjectEvery = clampNum(value, 0, 50000)
  write(KEYS.memInjectEvery, String(memInjectEvery))
  useSettings.setState({ memInjectEvery })
}

/** 用户的称呼（Splash 问候 + system prompt 注入）；清空回默认「用户」 */
export const setUserName = (value: string) => {
  const userName = value.trim() ? value.trim() : DEFAULT_USER_NAME
  write(KEYS.userName, userName)
  useSettings.setState({ userName })
}

/** v1.1.0：用户生日（MM-DD）：非法/空一律存空串（=未设置），生日通知等后续功能读取 */
export const setUserBirthday = (value: string) => {
  const userBirthday = isValidBirthday(value) ? value.trim() : ''
  write(KEYS.userBirthday, userBirthday)
  useSettings.setState({ userBirthday })
}

/** 是否把当前日期上传给模型（system prompt 时间块 / latest_reminder / 检索时效） */
export const setSendCurrentDate = (value: boolean) => {
  write(KEYS.sendCurrentDate, String(value))
  useSettings.setState({ sendCurrentDate: value })
}

/** 首次对话是否自动附带角色主立绘（DeepSeek 走 Files API；OpenAI 兼容供应商走内联 base64） */
export const setUploadSpriteOnFirst = (value: boolean) => {
  write(KEYS.uploadSpriteOnFirst, String(value))
  useSettings.setState({ uploadSpriteOnFirst: value })
}

/** 是否跳过开机启动页 */
export const setSkipSplash = (value: boolean) => {
  write(KEYS.skipSplash, String(value))
  useSettings.setState({ skipSplash: value })
}

/** 侧栏迷你月历折叠状态（默认收起） */
export const setCalendarCollapsed = (value: boolean) => {
  write(KEYS.calendarCollapsed, String(value))
  useSettings.setState({ calendarCollapsed: value })
}

/* ------------------------------------------------------------------ 配置备份（v0.2.5） */

/**
 * 配置备份：导出本机存过的全部设置项（键 → localStorage 原文）。
 * 只导出 KEYS 表里登记过的键——不污染的、未知的键不带走；未设置过的键不出现，
 * 导入时也就不会被覆盖。调用方负责把 API Key 的敏感性提示给用户。
 */
export const exportSettingsSnapshot = (): Record<string, string> => {
  const snapshot: Record<string, string> = {}
  for (const key of Object.values(KEYS)) {
    const value = read(key)
    if (value !== null) {
      snapshot[key] = value
    }
  }
  return snapshot
}

/**
 * 配置备份导入：把快照里出现且登记过的键写回 localStorage，返回写入条数。
 * 只认已知键（防止坏文件往 localStorage 塞垃圾）；值为 null 视为删除该键。
 * 写入后不立刻改 store —— 调用方在整页 reload 后由各 store 重新水合。
 */
export const importSettingsSnapshot = (snapshot: unknown): number => {
  if (!snapshot || typeof snapshot !== 'object') {
    return 0
  }
  const record = snapshot as Record<string, unknown>
  let written = 0
  for (const key of Object.values(KEYS)) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) {
      continue
    }
    const value = record[key]
    if (value === null || value === undefined) {
      write(key, null)
      written += 1
      continue
    }
    if (typeof value !== 'string') {
      continue
    }
    write(key, value)
    written += 1
  }
  return written
}
