/**
 * 网页搜索层：把「搜索开关」接到三条可用的检索路线，统一产出 SearchHit。
 * - deepseek：当前文字供应商是 DeepSeek 官方时，web_search 工具直接在主请求里声明（原 demo 行为），此处不做预搜。
 * - openrouter：OpenRouter 自带 web 插件，主请求加 plugins 参数（openai.ts 处理），来源从流内 annotations 收集。
 * - baidu：百度千帆 AI 搜索（qianfan.baidubce.com，POST /v2/ai_search/web_search）。
 *   千帆不返回 CORS 头：网页端浏览器直连会被拦（预检 401 已实测）；APK 里走 CapacitorHttp 原生通道绕开。
 * 预搜路线（deepseek-proxy / baidu）在发主请求前先拿到命中，拼进提问上下文，并种子进回复以便两端展示来源。
 */
import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { streamMessage } from './api/client.js'
import { recordMonitor } from './monitor.js'
import { formatDate } from '../utils/format.js'
import { translate } from '../i18n/index.js'
import { fillPrompt, resolvePrompt, toPromptTemplate } from './promptOverrides.js'
import type {
  CreateMessageRequest,
  MessageParam,
  ServerToolBlock,
  WebSearchResult,
} from './api/types.js'
import type { ProviderConfig } from './api/providers/types.js'

/** 单条检索命中；两端展示来源卡片的最小形状 */
export type SearchHit = {
  title: string
  url: string
  snippet: string
  siteName?: string | null
  icon?: string | null
  pageAge?: string | null
}

export type SearchOutcome = { hits: SearchHit[]; error?: string }

/** 搜索引擎设置；「供应商自带联网」指 OpenRouter web 插件（DeepSeek 官方自身联网视作 deepseek 路线） */
export type SearchEngineSetting = 'auto' | 'deepseek' | 'provider' | 'baidu'

/** 一轮搜索最终怎么执行 */
export type SearchRoute =
  /** 主请求就是 DeepSeek，web_search 工具随请求声明 */
  | 'deepseek-native'
  /** 预搜：单独向 DeepSeek 发一次带搜索工具的请求，命中注入主请求 */
  | 'deepseek-proxy'
  /** 主请求走 OpenRouter web 插件 */
  | 'openrouter'
  /** 预搜：百度千帆 AI 搜索 */
  | 'baidu'
  /** 无可用路线（缺 Key 等） */
  | 'none'

const BAIDU_SEARCH_URL = 'https://qianfan.baidubce.com/v2/ai_search/web_search'

export const isOpenrouterProvider = (provider: ProviderConfig): boolean =>
  provider.kind === 'openai' && /openrouter\.ai/i.test(provider.baseUrl)

/**
 * 搜索路线决策。auto 的优先级：DeepSeek 官方直连 → OpenRouter 自带 → DeepSeek 检索代理 → 百度；
 * 显式选择时路线不可用一律降级 none（设置页会实时显示当前生效路线）。
 */
export const resolveSearchRoute = (
  engine: SearchEngineSetting,
  provider: ProviderConfig,
  keys: { deepseekKey: string; baiduKey: string }
): SearchRoute => {
  const hasDeepseek = !!keys.deepseekKey.trim()
  const hasBaidu = !!keys.baiduKey.trim()
  if (engine === 'baidu') {
    return hasBaidu ? 'baidu' : 'none'
  }
  if (engine === 'deepseek') {
    if (!hasDeepseek) {
      return 'none'
    }
    return provider.kind === 'deepseek' ? 'deepseek-native' : 'deepseek-proxy'
  }
  if (engine === 'provider') {
    if (provider.kind === 'deepseek') {
      return hasDeepseek ? 'deepseek-native' : 'none'
    }
    return isOpenrouterProvider(provider) ? 'openrouter' : 'none'
  }
  // auto
  if (provider.kind === 'deepseek') {
    return hasDeepseek ? 'deepseek-native' : 'none'
  }
  if (isOpenrouterProvider(provider)) {
    return 'openrouter'
  }
  if (hasDeepseek) {
    return 'deepseek-proxy'
  }
  return hasBaidu ? 'baidu' : 'none'
}

const dedupeHits = (hits: SearchHit[], limit: number): SearchHit[] => {
  const seen = new Set<string>()
  const out: SearchHit[] = []
  for (const hit of hits) {
    if (!hit.url || seen.has(hit.url)) {
      continue
    }
    seen.add(hit.url)
    out.push(hit)
    if (out.length >= limit) {
      break
    }
  }
  return out
}

/**
 * DeepSeek 检索代理：单独发一次带官方搜索工具的请求，只收集 web_search_tool_result 块。
 * 让模型顺手输出一小段要点，避免整轮长文——要点本身不进上下文，命中的链接和摘要才进。
 * 代理请求同样要带当前日期：单独的检索请求没有主请求的 latest_reminder，
 * 否则代理会按训练截止日检索，命中全是几个月前的旧闻。
 */
/** 检索代理 system 模板（v0.1.13 起可在监控台修改；{{date}}/{{weekday}} 自动填） */
export const SEARCH_PROXY_TEMPLATE =
  '你是检索代理。请针对用户的问题使用搜索工具检索资料；检索完成后用不超过80字概括检索要点，不要直接回答问题。\n' +
  '今天是 {{date}}（{{weekday}}）。检索时优先取最近发布的信息；' +
  '查询词里必要时带上当前年份或月份，避免把旧消息当成最新消息返回。'

/** 未上传当前日期时的检索代理 system */
export const SEARCH_PROXY_NO_DATE =
  '你是检索代理。请针对用户的问题使用搜索工具检索资料；检索完成后用不超过80字概括检索要点，不要直接回答问题。'

const proxySystem = (now: Date, withDate = true): string => {
  if (!withDate) {
    return resolvePrompt('searchProxyNoDate', SEARCH_PROXY_NO_DATE)
  }
  const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'long' }).format(now)
  return fillPrompt(resolvePrompt('searchProxy', SEARCH_PROXY_TEMPLATE), {
    date: formatDate(now) ?? '',
    weekday,
  })
}

export const searchViaDeepseek = async (
  apiKey: string,
  query: string,
  signal?: AbortSignal,
  now = new Date(),
  withDate = true
): Promise<SearchOutcome> => {
  const request: CreateMessageRequest = {
    // 检索代理用轻量档即可；ChatModel 是构建期枚举，检索请求不走供应商配置
    model: 'deepseek-flash',
    system: proxySystem(now, withDate),
    messages: [{ role: 'user', content: query }],
    thinking: { type: 'disabled' },
    safety_check: { level: 'high' },
    tools: [{ type: 'deepseek_web_search', name: 'deepseek_web_search' }],
  }
  const hits: SearchHit[] = []
  for await (const event of streamMessage(apiKey, request, signal ?? new AbortController().signal)) {
    if (event.type !== 'content_block_start' || event.content_block.type !== 'web_search_tool_result') {
      continue
    }
    for (const item of event.content_block.content) {
      if (item.type === 'web_search_result') {
        hits.push({
          title: item.title,
          url: item.url,
          snippet: item.snippet ?? '',
          siteName: item.site_name,
          icon: item.site_icon,
          pageAge: item.page_age,
        })
      }
    }
  }
  return { hits: dedupeHits(hits, 8) }
}

/** 百度 query 限 72 字符（一个汉字按两个字符计），超长截断 */
export const truncateBaiduQuery = (query: string): string => {
  let weight = 0
  let end = 0
  for (let i = 0; i < query.length; i += 1) {
    const code = query.codePointAt(i) ?? 0
    weight += code > 0x2e80 ? 2 : 1
    if (weight > 72) {
      break
    }
    end += code > 0xffff ? 2 : 1
    if (code > 0xffff) {
      i += 1
    }
  }
  return query.slice(0, end).trim()
}

type BaiduReference = {
  title?: unknown
  url?: unknown
  snippet?: unknown
  website?: unknown
  icon?: unknown
  date?: unknown
  type?: unknown
}

const asString = (value: unknown): string | null => (typeof value === 'string' ? value : null)

const toBaiduHits = (data: unknown): SearchHit[] => {
  const references =
    typeof data === 'object' && data !== null && Array.isArray((data as { references?: unknown }).references)
      ? (data as { references: unknown[] }).references
      : []
  const hits: SearchHit[] = []
  for (const item of references) {
    if (typeof item !== 'object' || item === null) {
      continue
    }
    const record = item as BaiduReference
    const url = asString(record.url)
    const title = asString(record.title)
    if (!url || !title) {
      continue
    }
    hits.push({
      title,
      url,
      snippet: asString(record.snippet) ?? '',
      siteName: asString(record.website),
      icon: asString(record.icon),
      pageAge: asString(record.date),
    })
  }
  return hits
}

const isNativePlatform = (): boolean => {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}

/** 百度千帆的时效过滤器；省略参数时可能返回更旧的结果，所以按提问里的措辞显式指定 */
export type BaiduRecencyFilter = 'week' | 'month' | 'semiyear' | 'year'

const WEEK_CUES = /今天|今日|刚刚|实时|快讯|新闻|本周|这周|这几天/
const MONTH_CUES = /最新|最近|近期|本月|这个月|今年|目前|前段时间/

/**
 * 「今天/新闻/实时」→ 最近一周；「最新/最近/今年」→ 最近一个月；
 * 其余提问不带时效过滤，避免把工具书、历史资料一类长期有效的结果挡掉。
 */
export const baiduRecencyFilter = (query: string): BaiduRecencyFilter | null => {
  if (WEEK_CUES.test(query)) {
    return 'week'
  }
  return MONTH_CUES.test(query) ? 'month' : null
}

/** 用一次最小搜索验证百度千帆 Key（设置页「测试」按钮走这里） */
export const verifyBaiduKey = async (apiKey: string, signal?: AbortSignal): Promise<void> => {
  const startedAt = Date.now()
  try {
    const outcome = await searchViaBaidu(apiKey, '今天天气', signal)
    if (outcome.hits.length === 0) {
      throw new Error('搜索成功但返回 0 条结果')
    }
    recordMonitor({
      kind: 'verify',
      provider: '百度千帆搜索',
      endpoint: 'qianfan.baidubce.com/v2/ai_search/web_search',
      ok: true,
      ms: Date.now() - startedAt,
      detail: `${outcome.hits.length} 条命中`,
    })
  } catch (error) {
    recordMonitor({
      kind: 'verify',
      provider: '百度千帆搜索',
      endpoint: 'qianfan.baidubce.com/v2/ai_search/web_search',
      ok: false,
      ms: Date.now() - startedAt,
      detail: error instanceof Error && error.message === 'browser-cors'
        ? '浏览器直连被 CORS 拦（APK 内可用）'
        : error instanceof Error
          ? error.message
          : String(error),
    })
    if (error instanceof Error && error.message === 'browser-cors') {
      throw new Error(describeSearchError(error, 'baidu'))
    }
    throw error
  }
}

/**
 * 百度千帆 AI 搜索。APK 内用 CapacitorHttp 原生通道（WebView CORS 拦不住原生请求）；
 * 网页端浏览器直连——千帆不发 CORS 头，会失败，错误信息里说明改路线。
 */
export const searchViaBaidu = async (
  apiKey: string,
  query: string,
  signal?: AbortSignal
): Promise<SearchOutcome> => {
  const recency = baiduRecencyFilter(query)
  const body = {
    messages: [{ role: 'user', content: truncateBaiduQuery(query) }],
    resource_type_filter: [{ type: 'web', top_k: 8 }],
    query_policy: { enable_rewrite: true },
    // week / month / semiyear / year：提问有时效措辞时强制取近期结果，避免旧闻冒充最新
    ...(recency ? { search_recency_filter: recency } : {}),
  }
  const headers = { Authorization: `Bearer ${apiKey.trim()}`, 'Content-Type': 'application/json' }
  let data: unknown
  if (isNativePlatform()) {
    // CapacitorHttp 不接收 AbortSignal（原生通道 connect 10s + read 20s 都要等），
    // 用 abort 竞速让「停止生成」立即生效；signal 已中止时直接抛 AbortError
    let onAbort: (() => void) | null = null
    const abortPromise = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'))
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
    })
    const result = await Promise.race([
      CapacitorHttp.request({
        url: BAIDU_SEARCH_URL,
        method: 'POST',
        headers,
        data: body,
        connectTimeout: 10000,
        readTimeout: 20000,
      }),
      abortPromise,
    ]).finally(() => {
      // race 结束即移除监听，避免 signal 生命周期长于本次搜索时泄漏
      if (onAbort) {
        signal?.removeEventListener('abort', onAbort)
      }
    })
    if (result.status >= 400) {
      throw new Error(`HTTP ${result.status} ${typeof result.data === 'string' ? result.data : ''}`.trim())
    }
    data = result.data
  } else {
    let response: Response
    try {
      response = await fetch(BAIDU_SEARCH_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      })
    } catch (error) {
      if (signal?.aborted) {
        throw error
      }
      throw new Error('browser-cors')
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`HTTP ${response.status} ${text}`.trim())
    }
    data = await response.json()
  }
  return { hits: dedupeHits(toBaiduHits(data), 8) }
}

const searchStamp = (now: Date): string => {
  const date = formatDate(now) ?? ''
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
  return date ? `${date} ${time}` : ''
}

/**
 * system prompt 里的【联网检索】块：告诉模型今天是几号、以及「先检索再回答」的硬规矩。
 * v0.1.13 起内置文案（i18n）可在监控台覆盖；{{date}} 自动替换成今天。
 */
export const buildSearchPrompt = (now = new Date(), withDate = true): string => {
  if (!withDate) {
    return resolvePrompt('searchNoDate', toPromptTemplate(translate('searchPromptNoDate')))
  }
  return fillPrompt(resolvePrompt('search', toPromptTemplate(translate('searchPrompt'))), {
    date: formatDate(now) ?? '',
  })
}

/** 预搜命中 → 拼进提问的检索上下文；条数与摘要长度都压住，别把人设协议冲淡 */
export const buildSearchContext = (hits: SearchHit[], now = new Date(), withDate = true): string => {
  const stamp = withDate ? searchStamp(now) : ''
  const lines = hits.map((hit, index) => {
    const site = hit.siteName ? `（${hit.siteName}）` : ''
    const snippet = hit.snippet.replace(/\s+/g, ' ').slice(0, 200)
    return `${index + 1}. ${hit.title}${site}\n   ${hit.url}\n   ${snippet}`
  })
  const header = withDate ? `【网页检索结果】（检索时间：${stamp}）` : '【网页检索结果】'
  const footer = withDate
    ? `（以上为实时检索摘要，检索时间是 ${stamp}。回答时以这个时间为准：命中结果日期明显更早的，` +
      '要注明「截至该日期」，不要当成最新消息；信息不足可按你自己的知识补全，但不要编造链接或来源）'
    : '（以上为实时检索摘要，回答时可引用；命中结果日期明显陈旧的要注明「截至该日期」，' +
      '不要当成最新消息；信息不足可按你自己的知识补全，但不要编造链接或来源）'
  return [header, ...lines, '', footer].join('\n')
}

/**
 * 把检索上下文并入最后一条提问：字符串前插；块内容（带附件的提问）在最前插文本块。
 * 保持单条 user 消息，不拆多轮配对，各家协议都吃得下。
 * 定位到最后一条 user（而非消息列表末尾）注入：prefill 续写时末条是 assistant
 * 前缀，追加成 user 会破坏续写语义。
 */
export const injectSearchContext = (messages: MessageParam[], context: string): MessageParam[] => {
  const index = messages.findLastIndex((message) => message.role === 'user')
  if (index === -1) {
    return [...messages, { role: 'user', content: context }]
  }
  const target = messages[index]
  if (target.role !== 'user') {
    return messages
  }
  if (typeof target.content === 'string') {
    return [
      ...messages.slice(0, index),
      {
        role: 'user',
        content: `${context}\n\n（请结合以上检索结果回答下面的问题）\n\n${target.content}`,
      },
      ...messages.slice(index + 1),
    ]
  }
  return [
    ...messages.slice(0, index),
    { role: 'user', content: [{ type: 'text', text: context }, ...target.content] },
    ...messages.slice(index + 1),
  ]
}

/** 预搜失败 → 上下文里放一行说明，让模型知道这轮没搜到而不是装作搜过 */
export const buildSearchFailureContext = (
  reason: string,
  now = new Date(),
  withDate = true
): string =>
  `【网页检索结果】${withDate ? `（检索时间：${searchStamp(now)}）` : ''}本轮检索失败（${reason}），` +
  '请按你自己的知识回答，并说明这些信息没有经过本轮联网核实。'

/**
 * 预搜结果 → 合成 server_tool_use + web_search_tool_result 块对：
 * 形状与 DeepSeek 服务端工具一致，原版聊天 UI 的来源网格与舞台来源条都能直接消费；
 * 历史重发时 reply.ts 会剥掉 search 块，不会污染上下文。
 */
export const buildSourceBlocks = (query: string, hits: SearchHit[], error?: string): ServerToolBlock[] => {
  const id = `chatbox_srch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
  const content = error
    ? [{ type: 'web_search_tool_result_error' as const, error_code: 'unavailable' as const }]
    : hits.map(
        (hit): WebSearchResult => ({
          type: 'web_search_result',
          title: hit.title,
          url: hit.url,
          snippet: hit.snippet || '',
          site_name: hit.siteName ?? null,
          site_icon: hit.icon ?? null,
          // 合成块没有密文，占位空串；page_age 是协议必填的 nullable 字段
          encrypted_content: '',
          page_age: hit.pageAge ?? null,
        })
      )
  return [
    {
      type: 'server_tool_use',
      id,
      name: 'deepseek_web_search',
      kind: 'search',
      caller: { type: 'direct' },
      input: { action: 'search', queries: [query.slice(0, 120)] },
    },
    {
      type: 'web_search_tool_result',
      tool_use_id: id,
      kind: 'search',
      content,
    },
  ]
}

/** 预搜路线对错误的统一文案；browser-cors 单独点名（百度路线网页端必踩） */
export const describeSearchError = (error: unknown, route: 'deepseek-proxy' | 'baidu'): string => {
  if (error instanceof Error && error.message === 'browser-cors') {
    return '浏览器无法直连百度（CORS）；APK 内可用，网页端请改用 DeepSeek/OpenRouter 路线'
  }
  const message = error instanceof Error ? error.message : String(error)
  return route === 'deepseek-proxy' ? `DeepSeek 检索失败：${message}` : `百度搜索失败：${message}`
}
