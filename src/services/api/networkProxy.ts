/**
 * 本地 CORS 转发代理（浏览器侧助手，v0.2.3）。
 *
 * 背景：浏览器直连第三方 LLM 端点受同源策略限制。实测（docs/research/coding-plans.md）
 * 各大厂商 Coding Plan 的 Anthropic 兼容端点里，只有商汤返回 Access-Control-Allow-Origin，
 * 其余（智谱/Kimi/MiniMax/阿里千问/百度千帆）都不带 CORS 头。MOSS API（api.mosi.cn）
 * 旧调研记为无 CORS，但 2026-11-28 复测已回显 Origin + credentials，网页可直连；
 * 代理仍保留（走它无害，也能兜住其他旧网关）。
 * 本应用的 dev server / 预览服务器 / Electron 内嵌服务器都挂了同源转发端点
 * `/__echo_proxy?url=<encoded>`（Node 侧实现见 electron/proxy.cjs）。
 *
 * 策略：惰性探测一次并缓存结果——
 * - 有代理（三条本地线）→ 聊天/校验请求走代理，跨域问题消失；
 * - 没代理（file://、APK WebView、或静态托管在别处）→ 原样直连，退化为改动前的行为
 *   （能直连的供应商照常工作，不能直连的由服务端 CORS 报错暴露）。
 *
 * 只给「文字模型请求 + 连通性校验」用；DeepSeek 官方文件上传、生图、检索等既有链路
 * 保持直连不动（那些端点的 CORS 现状早已验证可用，避免把大 body 也塞进转发）。
 */

/** 代理端点路径（与 electron/proxy.cjs 的 PROXY_PATH 必须一致） */
export const PROXY_PATH = '/__echo_proxy'

/** 探测结果缓存（并发调用共享同一个 Promise，避免每轮请求都多打一次 ping） */
let probePromise: Promise<boolean> | null = null
/** 同步标记：探测成功后才为 true */
let ready = false

/** 当前页面同源 origin；file:// 等场景返回空串（没有可用的同源服务器） */
const currentOrigin = (): string => {
  try {
    if (typeof window === 'undefined' || !window.location) {
      return ''
    }
    const origin = window.location.origin
    return origin && origin !== 'null' ? origin : ''
  } catch {
    return ''
  }
}

/**
 * 探测本服务器是否提供转发代理：GET /__echo_proxy?ping=1，
 * 期望 JSON `{ ok: true, transport: 'echo-proxy' }`。结果缓存（失败也缓存：
 * 静态托管环境下每轮重试只会白等一个网络超时）。
 */
export const detectNetworkProxy = (): Promise<boolean> => {
  const origin = currentOrigin()
  if (!origin) {
    return Promise.resolve(false)
  }
  if (!probePromise) {
    probePromise = (async () => {
      try {
        const response = await fetch(`${origin}${PROXY_PATH}?ping=1`, {
          method: 'GET',
          cache: 'no-store',
        })
        if (!response.ok) {
          return false
        }
        const payload = (await response.json()) as { ok?: unknown; transport?: unknown }
        ready = payload?.ok === true && payload?.transport === 'echo-proxy'
        return ready
      } catch {
        return false
      }
    })()
  }
  return probePromise
}

/** 同步读缓存（未探测 / 探测失败 → false） */
export const isNetworkProxyReady = (): boolean => ready

/**
 * 代理感知的 fetch：代理可用则改走同源端点（init 原样透传：method/headers/body/signal），
 * 否则直连。调用方按普通 fetch 语义处理 Response 即可。
 */
export const proxyFetch = async (url: string, init?: RequestInit): Promise<Response> => {
  const origin = currentOrigin()
  if (origin && (await detectNetworkProxy())) {
    // 自定义头 x-echo-proxy 是代理端的安全闸门（见 electron/proxy.cjs）：同源请求加
    // 自定义头不会触发预检；跨站请求要带它必须先过 CORS 预检，而预检会被 Origin 校验挡下。
    const headers = new Headers(init?.headers)
    headers.set('x-echo-proxy', '1')
    return fetch(`${origin}${PROXY_PATH}?url=${encodeURIComponent(url)}`, {
      ...init,
      headers,
    })
  }
  return fetch(url, init)
}

/** 仅供测试/调试：重置探测缓存（例如用户在设置里切换网络环境后手动重试） */
export const resetNetworkProxyCache = (): void => {
  probePromise = null
  ready = false
}
