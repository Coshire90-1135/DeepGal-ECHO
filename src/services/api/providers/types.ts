/**
 * 文字模型供应商抽象。语音（TTS/ASR）不在此列——锁定 DeepSeek 官方接口。
 * deepseek：官方 Anthropic 兼容协议（原 demo 直通路径，支持深度思考/搜索/文件）。
 * openai：OpenAI 兼容 chat/completions（OpenRouter、月之暗面、智谱、Qwen 兼容模式、
 *   豆包/火山方舟、MiniMax、StepFun、Moss 等）。
 * anthropic（v0.2.3）：自定义 Base URL 的 Anthropic Messages 兼容端点——给各大厂商
 *   Coding Plan（Claude Code 订阅套餐）用，见 CODING_PLAN_PRESETS 与
 *   providers/anthropic.ts；与 deepseek 的区别只是地址/鉴权头由用户配置。
 * demo：内置演示流，无需 Key，供真机测试与体验。
 */
import type { ClientToolChoice, ClientToolDefinition } from '../types.js'

export type ProviderKind = 'deepseek' | 'openai' | 'anthropic' | 'demo'

export type ProviderConfig = {
  id: string
  kind: ProviderKind
  name: string
  /** openai 类型是 chat/completions 的 base（如 https://openrouter.ai/api/v1）；deepseek 用官方地址；demo 留空 */
  baseUrl: string
  /** openai 类型的独立 Key；deepseek 类型的 Key 统一走设置里的 DeepSeek Key；demo 恒空 */
  apiKey: string
  model: string
  /**
   * v1.2.2：该供应商是否支持 OpenAI/Anthropic 的工具调用（tools）。
   * undefined = 按 kind 默认（deepseek/openai/anthropic 支持，demo 不支持）；
   * 用户可在供应商编辑里显式关闭——中转站不支持 tools 时避免每轮 400。
   */
  supportsTools?: boolean
}

export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com'
export const DEMO_PROVIDER_ID = 'demo'
export const DEEPSEEK_PROVIDER_ID = 'deepseek'

/**
 * v1.1.1：DeepSeek 系供应商判定——官方（kind='deepseek'）之外，任何 baseUrl 指向
 * deepseek.com 的自定义供应商（OpenAI 兼容 DeepSeek preset、中转站等）也算。
 * 口径：baseUrl 用 `includes('deepseek.com')` 子串匹配（大小写不敏感），不做严格
 * host 解析——baseUrl 可能留空/写法五花八门，宽松匹配在首话立绘上传分流上足够：
 * 命中就走 Files API 文件上传，未命中（其余供应商）才退回 base64 内联。
 */
export const isDeepseekLikeProvider = (provider: ProviderConfig): boolean =>
  provider.kind === 'deepseek' ||
  (provider.baseUrl ?? '').toLowerCase().includes('deepseek.com')

/** v1.2.2：供应商工具能力（显式开关优先；demo 永不支持） */
export const supportsToolCalls = (provider: ProviderConfig): boolean =>
  provider.kind !== 'demo' && provider.supportsTools !== false

/**
 * v1.2.2：400 是否像「这个供应商/模型不认 tools / tool_choice」。
 * 各家中转站文案差异大，宁可宽一点——命中后客户端降级到标签方言，
 * 不会因为可选增强把整轮对话打死。真正的参数错误（模型名错）重试仍会失败。
 */
export const looksLikeToolRejection = (message: string): boolean =>
  /tool|function|工具|函数|tool_choice|tool choice/i.test(message) &&
  /unrecognized|unsupported|not supported|not allowed|not permitted|unknown|invalid|unexpected|does not support|extra (?:inputs?|fields?|arguments?)|additional propert|不支持|未知|无效|不合法|无法识别|多余|工具.*不支持|不支持.*工具|函数调用.*不支持/i.test(
    message
  )

/** v1.2.2：400 是否专门在拒绝 tool_choice（而非整个 tools 数组） */
export const looksLikeToolChoiceRejection = (message: string): boolean =>
  /tool[_ ]?choice|工具选择|指定工具|强制工具/i.test(message)

/** 出厂供应商列表；用户可在设置里增删改 openai 类型的条目 */
export const DEFAULT_PROVIDERS: ProviderConfig[] = [
  { id: DEEPSEEK_PROVIDER_ID, kind: 'deepseek', name: 'DeepSeek 官方', baseUrl: DEEPSEEK_BASE_URL, apiKey: '', model: 'deepseek-flash' },
  { id: DEMO_PROVIDER_ID, kind: 'demo', name: '演示模式', baseUrl: '', apiKey: '', model: 'demo' },
]

/** 供应商预设条目（新建/编辑供应商时的下拉选项） */
export type ProviderPreset = {
  name: string
  baseUrl: string
  model: string
  /** 可选的补充说明（展示在设置页；如「模型填推理接入点 ID」这类易错点） */
  hint?: string
}

/**
 * 常见 OpenAI 兼容服务预设（新建供应商时选填）。
 * v0.2.3 新增：豆包（火山方舟 Ark）、MiniMax、Moss API、StepFun（阶跃星辰）。
 */
export const OPENAI_PRESETS: ProviderPreset[] = [
  { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  { name: '月之暗面 Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  {
    name: '豆包（火山方舟 Ark）',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-seed-2-1-pro-260915',
    hint: '模型填方舟模型 ID（如 doubao-seed-2-1-pro-260915）或自建接入点 ep-xxx；思考走 thinking.type，CORS 允许浏览器直连。',
  },
  {
    name: 'MiniMax（国内）',
    baseUrl: 'https://api.minimaxi.com/v1',
    model: 'MiniMax-M3.1-Flash',
    hint: 'M3.1-Flash 强制思考（传 disabled 会 400），思考深度用 reasoning_effort；国际版换 api.minimax.io。',
  },
  {
    name: 'MiniMax（国际）',
    baseUrl: 'https://api.minimax.io/v1',
    model: 'MiniMax-M3.1-Flash',
  },
  {
    name: 'StepFun 阶跃星辰',
    baseUrl: 'https://api.stepfun.com/v1',
    model: 'step-5-preview',
    hint: '没有 thinking 开关，推理强度走 reasoning_effort（low/medium/high）；图片/视频用 image_url / video_url。',
  },
  {
    name: 'MOSS API（国内聚合平台）',
    baseUrl: 'https://api.mosi.cn/v1',
    model: 'nex-n2.6',
    hint: '2026-11-28 复测已有 CORS，网页可直连（本地代理仍可用）；域名正迁往 api.moss.cn，失效时改地址。生图模型是 moss-image-sft-1.0，只支持文生图、参考图会被忽略。',
  },
  {
    name: 'Moss Inference（海外，同名不同家）',
    baseUrl: 'https://inference.moss.dev/v1',
    model: 'moss/fastlane-1',
    hint: 'API Key 填「项目ID:密钥」拼接串；另有 openai/…、anthropic/… 等聚合模型。',
  },
  { name: '小米 MiMo', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.6-flash' },
  { name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  { name: 'Qwen（兼容模式）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { name: 'DeepSeek（OpenAI 兼容）', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { name: '自定义', baseUrl: '', model: '' },
]

/**
 * 各大厂商 Coding Plan 预设（v0.2.3）：这类订阅套餐给 Claude Code 一类的编程 agent
 * 用，普遍提供 Anthropic Messages 兼容端点——本应用用 kind='anthropic' 的供应商接。
 * baseUrl 填的是 Claude Code 的 ANTHROPIC_BASE_URL 口径（适配器会补 /v1/messages）。
 * 具体端点/模型名会随厂商调整，报告见 docs/research/coding-plans.md，设置页也可手改。
 */
export const CODING_PLAN_PRESETS: ProviderPreset[] = [
  {
    name: '智谱 GLM Coding Plan',
    baseUrl: 'https://open.bigmodel.cn/api/anthropic',
    model: 'glm-5.3',
    hint: '编程套餐 Key 与标准 API Key 不通用；1M 上下文用 glm-5.3[1m]。鉴权走 Bearer。',
  },
  {
    name: 'Kimi For Coding（月之暗面）',
    baseUrl: 'https://api.moonshot.cn/anthropic',
    model: 'kimi-k3[1m]',
    hint: '开放平台按量 Key 用这个地址；kimi.com 会员（Kimi Code）改用 https://api.kimi.com/coding 。',
  },
  {
    name: 'MiniMax M Plan / Token Plan',
    baseUrl: 'https://api.minimaxi.com/anthropic',
    model: 'MiniMax-M3.1-Flash[1m]',
    hint: '订阅 Key 与按量 API Key 不通用；国际版把域名换成 api.minimax.io（api.minimax.cn 亦可）。',
  },
  {
    name: 'Qwen Coding Plan（阿里云百炼）',
    baseUrl: 'https://coding.dashscope.aliyuncs.com/apps/anthropic',
    model: 'auto',
    hint: '套餐 Key 形如 sk-sp-xxx 且 baseUrl 必须含 coding；国际版用 coding-intl.dashscope.aliyuncs.com。',
  },
  {
    name: '百度千帆 Token Plan（Coding Plan 已停售）',
    baseUrl: 'https://qianfan.baidubce.com/anthropic/tokenplan/personal',
    model: 'deepseek-v3.2',
    hint: '需配 Token Plan 专用 Key；官方要求 x-api-key 与 anthropic-version 头（本应用默认都发）。',
  },
  {
    name: '商汤 SenseNova Token Plan',
    baseUrl: 'https://token.sensenova.cn',
    model: 'sensenova-6.8-flash-lite',
    hint: '六家里唯一允许浏览器直连（CORS *）；其余厂商需走本地代理转发。',
  },
  {
    name: 'StepFun Step Plan（阶跃星辰）',
    baseUrl: 'https://api.stepfun.com/step_plan',
    model: 'step-5-preview',
    hint: 'Step Plan 订阅通道；普通按量 Key 走 OpenAI 兼容的 https://api.stepfun.com/v1。',
  },
  {
    name: '豆包 Coding Plan（火山方舟）',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/coding',
    model: 'ark-code-latest',
    hint: 'Coding Plan 计费必须走 /api/coding 域（走 /api/v3 会按量另计）；模型可用 ark-code-latest 或具体模型 ID。',
  },
  { name: '自定义（Anthropic 兼容）', baseUrl: '', model: '' },
]

/** 搜索开关打开时，这一轮具体怎么执行联网检索 */
export type SearchExecution =
  /** DeepSeek 官方：web_search 工具随主请求声明（原 demo 行为） */
  | 'deepseek-native'
  /** OpenRouter：主请求带 web 插件，来源从流内 annotations 收集 */
  | 'openrouter'
  /** 预搜路线（DeepSeek 检索代理 / 百度）：命中已注入上下文，主请求不再声明任何搜索能力 */
  | 'external'

/** 一次文字请求的全部输入；system 已由人设层组装好 */
export type TextRequest = {
  model: string
  system: string
  /** Anthropic 兼容形状的消息（与原 demo 一致）；各适配器自行转换 */
  messages: unknown[]
  thinking: boolean
  search: boolean
  /** search 为 true 时必填的执行方式；false 时忽略 */
  searchExecution?: SearchExecution
  /** DeepSeek 专属：让服务端顺带起标题（openai/demo 由客户端首问兜底） */
  wantTitle: boolean
  /**
   * v1.2.2：客户端工具（生图）。只在当前回合需要工具方言时传入；
   * 落盘历史永远不含工具块，工具定义也不会出现在普通回合。
   */
  tools?: ClientToolDefinition[]
  /** 工具选择；缺省 = 不发送该字段（等价 auto） */
  toolChoice?: ClientToolChoice
}

/* ------------------------------------------------------------------ */
/* OpenAI 兼容供应商的「深度思考」参数映射（v0.2.2）                    */
/* ------------------------------------------------------------------ */
/**
 * 深度思考开关此前只对 OpenRouter / 阿里百炼生效，其他 OpenAI 兼容供应商
 * （硅基流动/火山方舟/智谱/Kimi/OpenAI 官方/xAI/DeepSeek 兼容口）点了开关没有
 * 任何请求参数变化，混血模型的思考就关不掉、思考模型也开不起来。
 *
 * 各家「开关」字段长得完全不一样，且严格 API 见到不认识的字段会直接 400，
 * 所以只对能可靠识别的 host 自动发送；识别不出的（vLLM/Ollama/任意自建）
 * 一律不发，由用户设置里的「思考参数（高级）」自定义 JSON 覆盖。
 *
 * 文档来源（2026-11 逐个核对）：
 * - OpenRouter: https://openrouter.ai/docs/guides/best-practices/reasoning-tokens
 *   reasoning:{enabled}；effort/max_tokens/exclude 只是同一对象的可选字段
 * - 阿里百炼（DashScope 兼容模式）: https://www.alibabacloud.com/help/zh/model-studio/deep-thinking
 *   混合思考模型用顶层 enable_thinking（非 OpenAI 标准参数，SDK 放 extra_body）
 * - 硅基流动: https://api-docs.siliconflow.cn/docs/api/chat-completions-post
 *   顶层 enable_thinking（另有 thinking_budget/reasoning_effort，属强度不是开关）
 * - 火山方舟 Ark: https://docs.volcengine.com/docs/ark/model-parameter-support?lang=zh
 *   thinking:{type:enabled|disabled|auto}
 * - 智谱 GLM: https://docs.bigmodel.cn/cn/guide/capabilities/thinking
 *   thinking:{type:enabled|disabled}；GLM-5.3/4.7/4.5V 强制思考，传 disabled 会报错
 * - 月之暗面 Kimi: https://platform.kimi.com/docs/api/models-overview
 *   K2.5/K2.6 混合思考用 thinking:{type}；K3 系列不支持 thinking，只有
 *   reasoning_effort（low|high|max）；K2.7-code 等仅思考模型没有开关
 * - OpenAI 官方: o 系与 GPT-5 早期只有 reasoning_effort（minimal/low/medium/high），
 *   GPT-5.1+ / GPT-6 有 none 档（关思考= none）；非推理模型不认该字段，不能发
 * - xAI Grok: grok-4.5 起支持顶层 reasoning_effort（low|medium|high）
 * - DeepSeek OpenAI 兼容口: https://api-docs.deepseek.com/zh-cn/guides/thinking_mode
 *   thinking:{type:enabled|disabled}（官方主链路走 anthropic 通道，不经过这里）
 * - 小米 MiMo 开放平台: https://mimo.mi.com/docs/zh-CN/quick-start/usage-guide/text-generation/deep-thinking
 *   thinking:{type:enabled|disabled}；v2.6 系默认 enabled（关思考必须显式发
 *   disabled，不发就关不掉）；思考时 temperature/top_p 被强制成 1.0/0.95
 */
export type ThinkingParams = Record<string, unknown>

/** 空串合法（=自动）；非空必须是 JSON 对象，设置页用它做即时校验（空串=清空回自动） */
export const isValidThinkingParams = (raw: string | null | undefined): boolean =>
  String(raw ?? '').trim() === '' || parseThinkingParams(raw) !== null

/** 自定义思考参数 JSON → 对象；空串/非法 JSON/非对象一律 null（不生效，避免把坏参数发给 API） */
export const parseThinkingParams = (raw: string | null | undefined): ThinkingParams | null => {
  const text = String(raw ?? '').trim()
  if (!text) {
    return null
  }
  try {
    const value: unknown = JSON.parse(text)
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as ThinkingParams
    }
  } catch {
    // 设置页会在提交时拦下非法 JSON，这里只是运行时兜底
  }
  return null
}

const lowerModel = (model: string) => model.trim().toLowerCase()

/** OpenAI 官方 / Azure：按模型名判 effort 档位；非推理模型不发（发了 400） */
const openaiEffort = (model: string, thinking: boolean): ThinkingParams => {
  const name = lowerModel(model)
  const gpt = /^gpt-(\d+)(?:\.(\d+))?/.exec(name)
  if (gpt) {
    const major = Number(gpt[1])
    const minor = Number(gpt[2] ?? 0)
    // GPT-5.1+ / GPT-6 有 none 档；GPT-5 早期最低只到 minimal
    if (major >= 6 || (major === 5 && minor >= 1)) {
      return { reasoning_effort: thinking ? 'medium' : 'none' }
    }
    if (major === 5) {
      return { reasoning_effort: thinking ? 'medium' : 'minimal' }
    }
    return {}
  }
  // o 系（o1/o3/o4-mini…）只有低中高档，没有 none，关思考用最低档
  if (/^o\d/.test(name)) {
    return { reasoning_effort: thinking ? 'medium' : 'low' }
  }
  return {}
}

/** xAI Grok：grok-4.5 起支持 reasoning_effort；non-reasoning 变体不认 */
const xaiEffort = (model: string, thinking: boolean): ThinkingParams => {
  const name = lowerModel(model)
  if (!name.startsWith('grok') || name.includes('non-reasoning')) {
    return {}
  }
  return { reasoning_effort: thinking ? 'high' : 'low' }
}

/** Kimi / Moonshot：只有 K2.5/K2.6 混合思考认 thinking；K3 系只认 reasoning_effort */
const kimiParams = (model: string, thinking: boolean): ThinkingParams => {
  const name = lowerModel(model)
  if (name.includes('kimi-k3') || /\bk3\.\d/.test(name)) {
    // K3 始终思考，关思考只能给最低档（low）；开思考给默认档 max
    return { reasoning_effort: thinking ? 'max' : 'low' }
  }
  if (/kimi-k2\.[56]/.test(name)) {
    return { thinking: { type: thinking ? 'enabled' : 'disabled' } }
  }
  // kimi-k2.7-code / kimi-k2-thinking 等仅思考模型与老 moonshot-v1 系没有开关
  return {}
}

/** 智谱 GLM：4.5+ 系认 thinking；5.3/4.7/4.5V 强制思考，disabled 会 400，别发 */
const zhipuParams = (model: string, thinking: boolean): ThinkingParams => {
  const name = lowerModel(model)
  const glm = /glm-(\d+)(?:\.(\d+))?/.exec(name)
  if (!glm) {
    return {}
  }
  const major = Number(glm[1])
  const minor = Number(glm[2] ?? 0)
  // GLM-4.5 以下（glm-4/glm-4-flash 等）没有思考模式，认不出这个字段
  if (major < 4 || (major === 4 && minor < 5)) {
    return {}
  }
  // 强制思考：GLM-5.3 系 / GLM-4.7 / GLM-4.5V。5.3 支持 low 档，关思考退到最低档；
  // 4.7 与 4.5V 没有 effort 档，直接不发（发 disabled 会整轮 400）
  if (major >= 5 && minor >= 3) {
    return thinking ? { thinking: { type: 'enabled' } } : { reasoning_effort: 'low' }
  }
  if ((major === 4 && minor === 7) || /glm-4\.5v/.test(name)) {
    return {}
  }
  return { thinking: { type: thinking ? 'enabled' : 'disabled' } }
}

/** 小米 MiMo：v2.6 系（flash/pro/pro-ultraspeed）默认开思考、认顶层 thinking;
 *  v2 老模型名（如 mimo-v2-flash）与自建 vLLM 的 enable_thinking 不在官方口径里，
 *  不发（自建服务用设置里的自定义 JSON 补 enable_thinking） */
const mimoParams = (model: string, thinking: boolean): ThinkingParams => {
  const name = lowerModel(model)
  const version = /mimo-v2(?:\.(\d+))?/.exec(name)
  if (!version) {
    return {}
  }
  // 2.6 之前的模型没有这个参数（发了 400）；2.6 起默认开，关必须显式 disabled
  if (Number(version[1] ?? 0) < 6) {
    return {}
  }
  return { thinking: { type: thinking ? 'enabled' : 'disabled' } }
}

/**
 * MiniMax（api.minimax.cn / api.minimax.io，OpenAI 兼容口）：
 * 官方文档（platform.minimax.cn/docs/api-reference/text-openai-api）给的参数口径：
 * - thinking: { type: 'disabled' | 'adaptive' }，省略时默认开思考；
 * - reasoning_effort: low|medium|high|xhigh|max，仅 M3.1-Flash 生效；
 * - **M3.1-Flash 强制思考**，传 thinking:{type:'disabled'} 直接 400 —— 所以关思考时
 *   对它一个字段都不发（让它保持默认开），开思考用 reasoning_effort:'max'；
 * - M3 可关思考，用 thinking.type；
 * - M3 之前的模型（abab / text-01）没有这组字段，不发。
 */
const minimaxParams = (model: string, thinking: boolean): ThinkingParams => {
  const name = lowerModel(model)
  if (/minimax-m3\.1/.test(name) || /m3\.1/.test(name)) {
    return thinking ? { reasoning_effort: 'max' } : {}
  }
  if (/minimax-m3/.test(name)) {
    return { thinking: { type: thinking ? 'adaptive' : 'disabled' } }
  }
  return {}
}

/**
 * StepFun 阶跃星辰（api.stepfun.com/v1）：推理档位走顶层 reasoning_effort
 * （官方文档：low|medium|high；xhigh/max 由服务端映射为 high）。非推理模型收到
 * 该字段可能 400，靠 openai.ts 的「去参数重试」兜底。
 */
const stepfunParams = (model: string, thinking: boolean): ThinkingParams => {
  const name = lowerModel(model)
  // step-5 / step-3.7 / step-3.5 是推理模型；step-1o/step-audio 等非推理模型不发
  if (/^step-(5|3\.[57])/.test(name)) {
    return { reasoning_effort: thinking ? 'high' : 'low' }
  }
  return {}
}

/** 只按供应商识别自动参数（不含用户自定义覆盖；导出给核对脚本用） */
export const autoThinkingParamsFor = (
  baseUrl: string,
  model: string,
  thinking: boolean
): ThinkingParams => {
  const url = baseUrl.toLowerCase()
  // OpenRouter：统一 reasoning 对象；enabled 显式开关，混血模型默认关也能打开
  if (url.includes('openrouter.ai')) {
    return { reasoning: { enabled: thinking } }
  }
  // 阿里百炼兼容模式（老域名 dashscope，新域名 {workspace}.{region}.maas.aliyuncs.com）
  if (url.includes('dashscope.aliyuncs.com') || (url.includes('aliyuncs.com') && url.includes('compatible-mode'))) {
    return { enable_thinking: thinking }
  }
  if (url.includes('siliconflow.cn') || url.includes('siliconflow.com')) {
    return { enable_thinking: thinking }
  }
  // 火山方舟 Ark（ark.cn-beijing.volces.com 等）
  if (url.includes('volces.com')) {
    return { thinking: { type: thinking ? 'enabled' : 'disabled' } }
  }
  if (url.includes('bigmodel.cn') || url.includes('zhipuai.cn')) {
    return zhipuParams(model, thinking)
  }
  if (url.includes('moonshot.cn') || url.includes('moonshot.ai') || url.includes('kimi.com')) {
    return kimiParams(model, thinking)
  }
  // DeepSeek 的 OpenAI 兼容口（官方主链路走 anthropic 通道，不经过本适配器）
  if (url.includes('api.deepseek.com')) {
    return { thinking: { type: thinking ? 'enabled' : 'disabled' } }
  }
  if (url.includes('api.openai.com') || url.includes('openai.azure.com') || url.includes('cognitiveservices.azure.com')) {
    return openaiEffort(model, thinking)
  }
  if (url.includes('api.x.ai')) {
    return xaiEffort(model, thinking)
  }
  // 小米 MiMo 开放平台（api.xiaomimimo.com/v1）：默认开思考，关思考靠显式 disabled
  if (url.includes('xiaomimimo.com')) {
    return mimoParams(model, thinking)
  }
  // MiniMax（国内 api.minimax.cn / 国际 api.minimax.io；老域名 api.minimaxi.com）
  if (url.includes('minimax.cn') || url.includes('minimax.io') || url.includes('minimaxi.com')) {
    return minimaxParams(model, thinking)
  }
  // StepFun 阶跃星辰（api.stepfun.com）；Step Plan 走 anthropic 通道，不经这里
  if (url.includes('stepfun.com')) {
    return stepfunParams(model, thinking)
  }
  // Moss Inference（inference.moss.dev）：聊天走 OpenAI 兼容口；官方口径里 thinking
  // 由各聚合模型自己控制（如 google/* 用 reasoning:{effort}），不做自动映射，
  // 需要时用设置里的「思考参数（高级）」自定义 JSON 补
  if (url.includes('moss.dev')) {
    return {}
  }
  // 识别不出的 host（vLLM/Ollama/任意自建代理）默认不发：严格 API 对未知字段 400，
  // 用户可在设置里用自定义 JSON 精确补字段
  return {}
}

/** 最终思考参数：自动映射打底，用户自定义 JSON 顶层键覆盖（嵌套对象整体替换） */
export const resolveThinkingParams = (
  baseUrl: string,
  model: string,
  thinking: boolean,
  customJson: string | null | undefined = ''
): ThinkingParams => ({ ...autoThinkingParamsFor(baseUrl, model, thinking), ...(parseThinkingParams(customJson) ?? {}) })
