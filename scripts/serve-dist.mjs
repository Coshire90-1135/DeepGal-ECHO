/**
 * E.C.H.O. 本地构建版静态服务器（零依赖，node scripts/serve-dist.mjs）：
 * 跑 pnpm build 产出的 dist/，默认 http://127.0.0.1:8091（避开 dev 的 8090）。
 * 用途：launch/启动ECHO-本地构建.bat 的后端；关掉窗口即停服。
 */
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

// 本地 CORS 转发代理（v0.2.3）：与 dev server / Electron 共用 electron/proxy.cjs 实现，
// 给网页端提供 /__echo_proxy 同源转发端点（第三方 Coding Plan 端点大多不带 CORS 头）。
const { shouldHandleProxy, handleProxyRequest } = createRequire(import.meta.url)('../electron/proxy.cjs')

const DIST = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'dist')
const PORT = Number(process.env.PORT) || 8091
const HOST = '127.0.0.1'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

const server = createServer(async (req, res) => {
  // 代理路由先于静态文件分发（路径固定 /__echo_proxy，不会与 dist 资源冲突）
  if (shouldHandleProxy(req)) {
    await handleProxyRequest(req, res)
    return
  }
  try {
    const url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`)
    let filePath = normalize(join(DIST, decodeURIComponent(url.pathname)))
    if (!filePath.startsWith(DIST)) {
      res.writeHead(403).end('Forbidden')
      return
    }
    try {
      const info = await stat(filePath)
      if (info.isDirectory()) filePath = join(filePath, 'index.html')
    } catch {
      // SPA 回退：未知路径一律回 index.html（应用无 URL 路由，仅兜底直链）
      filePath = join(DIST, 'index.html')
    }
    const body = await readFile(filePath)
    res.writeHead(200, {
      'Content-Type': MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
    })
    res.end(body)
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('404 Not Found（先跑 pnpm build 生成 dist/）')
  }
})

// 端口被占时给出明确报错并退出，而不是崩出一屏 Node 栈（启动器用户看得懂话）
server.on('error', (e) => {
  console.error('静态服务端口被占用:', e.message)
  process.exit(1)
})

server.listen(PORT, HOST, () => {
  console.log(`E.C.H.O. 本地构建版已启动: http://${HOST}:${PORT}`)
  console.log('关闭本窗口即停止服务')
})
