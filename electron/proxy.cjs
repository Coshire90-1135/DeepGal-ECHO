// E.C.H.O. 本地 CORS 转发代理（v0.2.3，CommonJS，三线静态服务器共用）
//
// 为什么需要它：网页端的 fetch 受浏览器同源策略约束。调研实测（docs/research/
// coding-plans.md）各大厂商 Coding Plan 的 Anthropic 兼容端点里，除商汤返回
// Access-Control-Allow-Origin: * 外，智谱 GLM / Kimi / MiniMax / 阿里千问 / 百度千帆
// 都不带 CORS 头，浏览器直连必被拦。MOSS API（api.mosi.cn）旧调研记为无 CORS，
// 2026-11-28 复测已回显 Origin，网页可直连；代理保留作兼容兜底。
// 本应用没有后端，但三条线各自都跑着一个小静态服务器（rspack dev server、
// scripts/serve-dist.mjs、Electron 主进程内嵌服务），直接在它们上面挂一个同源转发
// 端点即可：网页请求 /__echo_proxy?url=<encoded>，Node 侧转发到目标并把响应（含
// SSE 流）逐块回传。浏览器端探测逻辑见 src/services/api/networkProxy.ts。
//
// 安全边界（本地工具，仍按最小暴露面处理）：
// - Origin 校验：带 Origin 的请求必须来自本机（同 Host 或 localhost/127.0.0.1），
//   防止局域网/任意网页借本机代理打内网；
// - 目标只允许 http(s)（禁止 file:/ftp: 等）；
// - 请求体上限 32MB（聊天请求都很小，超限的多半不是聊天）；上游超时 10 分钟；
// - ECHO_DISABLE_PROXY=1 可整体关闭（怀疑代理干扰时排障用）。
//
// 注意：只转发请求本身，不缓存、不改写 body；Node 全局 fetch 会自动解压上游响应，
// 因此回写前必须去掉 content-encoding / content-length（否则浏览器按压缩体解析会炸）。

const { Readable } = require('stream');

/** 代理端点路径（客户端 networkProxy.ts 必须与此一致） */
const PROXY_PATH = '/__echo_proxy';
/** 请求体上限：32MB（聊天消息体量很小，超限基本是误用） */
const MAX_BODY_BYTES = 32 * 1024 * 1024;
/** 上游超时：10 分钟（长输出/代理模型慢时留足余量） */
const UPSTREAM_TIMEOUT_MS = 10 * 60 * 1000;

/** hop-by-hop 头不能原样转发（RFC 7230），content-length 由 Node 自行重算 */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
  'accept-encoding',
]);

const isDisabled = () => process.env.ECHO_DISABLE_PROXY === '1';

/** 该请求是否交给代理处理（服务器分发前调用；关闭开关时恒 false） */
function shouldHandleProxy(req) {
  if (isDisabled()) {
    return false;
  }
  const pathname = (req.url || '/').split('?')[0].split('#')[0];
  return pathname === PROXY_PATH;
}

function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) {
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/** 只允许本机来源：不带 Origin（curl/同源 GET）放行；带 Origin 则要求与当前 Host
 *  相同或是 localhost/127.0.0.1（Electron/预览服务器端口随机，按 host 前缀判）。 */
function isAllowedOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) {
    return true;
  }
  let originHost = '';
  try {
    originHost = new URL(origin).host;
  } catch (_e) {
    return false;
  }
  const selfHost = String(req.headers.host || '');
  if (originHost === selfHost) {
    return true;
  }
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(originHost);
}

/** 读请求体（带上限）。GET/HEAD 不需要 body。 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * 处理一次代理请求：ping 探测 / 参数校验 / 转发 / 流式回写。
 * 调用方负责「该不该进来」的判断（shouldHandleProxy），这里只管转发。
 */
async function handleProxyRequest(req, res) {
  let requestUrl;
  try {
    requestUrl = new URL(req.url || '/', 'http://localhost');
  } catch (_e) {
    sendJson(res, 400, { error: 'bad request url' });
    return;
  }
  // 客户端启动时用它探测「本服务器是否提供代理」（networkProxy.ts）
  if (requestUrl.searchParams.get('ping') === '1') {
    sendJson(res, 200, { ok: true, transport: 'echo-proxy' });
    return;
  }
  if (!isAllowedOrigin(req)) {
    sendJson(res, 403, { error: 'origin not allowed' });
    return;
  }
  // 自定义头闸门：跨站页面想借本机代理打内网，必须能发这个自定义头——而自定义头会触发
  // CORS 预检，预检在本端点被 Origin 校验挡下。同源请求（本应用自身）不触发预检，无感。
  if (req.headers['x-echo-proxy'] !== '1') {
    sendJson(res, 403, { error: 'missing x-echo-proxy header' });
    return;
  }
  const raw = requestUrl.searchParams.get('url');
  if (!raw) {
    sendJson(res, 400, { error: 'missing url parameter' });
    return;
  }
  let target;
  try {
    target = decodeURIComponent(raw);
  } catch (_e) {
    sendJson(res, 400, { error: 'url is not percent-encoded correctly' });
    return;
  }
  let targetUrl;
  try {
    targetUrl = new URL(target);
  } catch (_e) {
    sendJson(res, 400, { error: 'target url is invalid' });
    return;
  }
  if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
    sendJson(res, 400, { error: 'only http(s) targets are allowed' });
    return;
  }
  let body;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    try {
      body = await readBody(req);
    } catch (e) {
      sendJson(res, 413, { error: 'request body too large' });
      return;
    }
    if (!body.length) {
      body = undefined;
    }
  }
  // 转发请求头：去 hop-by-hop；其余原样（Authorization / x-api-key / Content-Type 都在里面）
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    const lower = key.toLowerCase();
    // 代理闸门头只用于本地鉴权，不该泄漏给上游供应商
    if (HOP_BY_HOP.has(lower) || lower === 'x-echo-proxy') {
      continue;
    }
    if (typeof value === 'string') {
      headers[key] = value;
    } else if (Array.isArray(value)) {
      headers[key] = value.join(', ');
    }
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  // 浏览器提前断开（用户点停止/关页）时，别让上游继续跑
  res.on('close', () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  });
  let upstream;
  try {
    upstream = await fetch(targetUrl, {
      method: req.method || 'GET',
      headers,
      body,
      signal: controller.signal,
      redirect: 'follow',
    });
  } catch (error) {
    clearTimeout(timer);
    if (res.destroyed) {
      return;
    }
    sendJson(res, 502, {
      error: 'upstream request failed',
      message: error && error.message ? String(error.message) : String(error),
    });
    return;
  }
  // 回写响应头：Node fetch 已解压，去掉 encoding/length（见文件头注释）
  const outHeaders = {};
  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (
      lower === 'content-encoding' ||
      lower === 'content-length' ||
      lower === 'transfer-encoding' ||
      lower === 'connection' ||
      lower === 'keep-alive'
    ) {
      return;
    }
    outHeaders[key] = value;
  });
  if (res.destroyed) {
    clearTimeout(timer);
    controller.abort();
    return;
  }
  res.writeHead(upstream.status, outHeaders);
  // SSE 必须立刻把头送出去，否则浏览器拿不到流式首包（Node 默认会攒 header）
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }
  if (!upstream.body) {
    res.end();
    clearTimeout(timer);
    return;
  }
  const source = Readable.fromWeb(upstream.body);
  source.on('error', () => {
    controller.abort();
    res.destroy();
  });
  res.on('close', () => {
    clearTimeout(timer);
    source.destroy();
  });
  source.pipe(res);
}

module.exports = { PROXY_PATH, shouldHandleProxy, handleProxyRequest };
