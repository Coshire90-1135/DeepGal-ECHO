/**
 * v1.2.0：通知链路的联网检索辅助。
 *
 * 首轮生成与通知页每轮追问共用：
 * - 实验室打桩优先（mockSearchHits）——电脑上无需 Key 就能验证搜索键；
 * - 真实环境复用统一搜索层：百度千帆搜索 / DeepSeek 检索代理；
 * - OpenRouter 自带联网这条路线依赖主请求声明插件，通知预检索不适用，
 *   有 DeepSeek Key 时退回 DeepSeek 代理，否则返回 note（不拦生成）。
 *
 * 返回值只给「摘要块 + 展示用 hits」，不写任何存储。
 */
import { useSettings } from '../settings.js'
import {
  buildSearchContext,
  resolveSearchRoute,
  searchViaBaidu,
  searchViaDeepseek,
  type SearchHit,
} from '../websearch.js'
import { resolveNotifyProvider } from './model.js'
import { mockSearchHits } from './runtime.js'
import type { NotifySearchHit, NotifySearchMeta } from './types.js'

export type NotifySearchOutcome = {
  /** 命中：查询词 + 展示用 hits */
  meta?: NotifySearchMeta
  /** 拼进任务词的检索摘要块（buildSearchContext 产出） */
  digest?: string
  /** 没检索/检索失败的原因（不拦生成，写入监控 detail） */
  note?: string
}

const toNotifyHit = (hit: SearchHit): NotifySearchHit => ({
  title: hit.title,
  url: hit.url,
  snippet: hit.snippet,
})

/** 把通知侧 hits 还原成 buildSearchContext 需要的 SearchHit[] */
export const toSearchHits = (hits: NotifySearchHit[]): SearchHit[] =>
  hits.map((hit) => ({ ...hit, siteName: null }))

/**
 * 跑一次通知检索。never throws：所有失败都折算成 note。
 * @param query 检索问句（调用方已内插日期/称呼等占位符）
 * @param now 检索时间（实验室时间旅行）
 */
export const searchForNotify = async (
  query: string,
  now = new Date()
): Promise<NotifySearchOutcome> => {
  const trimmed = query.trim()
  if (!trimmed) {
    return { note: '检索词为空' }
  }
  // 实验室打桩：命中即用，失败也不走网络
  const mock = mockSearchHits()
  if (mock) {
    return mock.length > 0
      ? {
          meta: { query: trimmed, hits: mock },
          digest: buildSearchContext(toSearchHits(mock), now, true),
        }
      : { note: '模拟检索无命中' }
  }

  const settings = useSettings.getState()
  const deepseekKey = (settings.apiKey ?? '').trim()
  const baiduKey = (settings.baiduKey ?? '').trim()
  const route = resolveSearchRoute(settings.searchEngine, resolveNotifyProvider(), {
    deepseekKey,
    baiduKey,
  })

  try {
    let outcome
    if (route === 'baidu' && baiduKey) {
      outcome = await searchViaBaidu(baiduKey, trimmed)
    } else if (deepseekKey) {
      // 首选路线不可用时用 DeepSeek 检索代理兜底（比直接放弃更符合直觉）
      outcome = await searchViaDeepseek(deepseekKey, trimmed, undefined, now, true)
    } else if (baiduKey) {
      outcome = await searchViaBaidu(baiduKey, trimmed)
    } else {
      return {
        note: deepseekKey
          ? '当前搜索路线不支持通知预检索'
          : '未配置 DeepSeek 官方 Key 或百度 Key，跳过检索',
      }
    }
    if (outcome.hits.length === 0) {
      return { note: outcome.error || '检索无命中' }
    }
    const hits = outcome.hits.map(toNotifyHit)
    return {
      meta: { query: trimmed, hits },
      digest: buildSearchContext(outcome.hits, now, true),
    }
  } catch (error) {
    return { note: error instanceof Error ? error.message : String(error) }
  }
}
