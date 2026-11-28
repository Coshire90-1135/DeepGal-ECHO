import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@rspack/cli'
import { rspack, type Configuration } from '@rspack/core'

/**
 * 本地 CORS 转发代理（v0.2.3）：dev server 与预览服务器/Electron 内嵌服务器共用
 * electron/proxy.cjs 的实现，给浏览器提供 /__echo_proxy 同源转发端点。
 * 见 electron/proxy.cjs 顶部注释与 src/services/api/networkProxy.ts。
 */
const echoProxy = createRequire(import.meta.url)('./electron/proxy.cjs') as {
  shouldHandleProxy: (req: { url?: string }) => boolean
  handleProxyRequest: (req: unknown, res: unknown) => void | Promise<void>
}

const dev = process.env.NODE_ENV !== 'production'
const targets = ['chrome >= 105', 'edge >= 105', 'safari >= 16', 'firefox >= 110']
const root = path.dirname(fileURLToPath(import.meta.url))
const { version } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8')
) as { version: string }

const cssLoader = {
  loader: 'builtin:lightningcss-loader',
  options: { targets },
}

type ConfigOptions = {
  /** 公开 API 的地址，注入为 __API_ORIGIN__ */
  apiOrigin?: string
  /** 开发服务器配置，支持本地接口代理 */
  devServer?: Configuration['devServer']
}

/**
 * dev server 配置（v0.2.3 起多挂一个同源转发代理）：网页端直连第三方 Coding Plan
 * 端点会被 CORS 拦（GLM/Kimi/MiniMax/千问/千帆都不返回 CORS 头），在 dev server 上用
 * setupMiddlewares 挂出 /__echo_proxy，让「pnpm dev」与预览/Electron 行为一致。
 * 本函数单独抽出来，是为了把 setupMiddlewares 的 DevServerMiddleware 类型收敛在这一处，
 * createConfig 里只留一个干净的 devServer 字段。
 */
type DevServerOptions = Exclude<NonNullable<Configuration['devServer']>, false>

const buildDevServer = (overrides: Configuration['devServer']): Configuration['devServer'] => {
  const proxyMiddleware = (req: { url?: string }, res: unknown, next: () => void): void => {
    if (echoProxy.shouldHandleProxy(req)) {
      void echoProxy.handleProxyRequest(req, res)
      return
    }
    next()
  }
  const setupMiddlewares = ((
    middlewares: { name?: string; middleware: typeof proxyMiddleware }[],
    devServerInstance: { app?: { use?: (middleware: typeof proxyMiddleware) => void } }
  ) => {
    const app = devServerInstance?.app
    if (app && typeof app.use === 'function') {
      app.use(proxyMiddleware)
    } else {
      middlewares.unshift({ name: 'echo-cors-proxy', middleware: proxyMiddleware })
    }
    return middlewares
  }) as unknown as DevServerOptions['setupMiddlewares']
  return { port: 8090, ...overrides, setupMiddlewares }
}

/** 创建构建配置，支持自定义 API 地址和开发服务器选项 */
export const createConfig = ({
  apiOrigin = 'https://api.deepseek.com',
  devServer,
}: ConfigOptions = {}): Configuration => ({
  mode: dev ? 'development' : 'production',
  // v1.2.0：多入口——主应用 + 通知实验室（PC 独立页 notify-lab.html）
  entry: {
    main: './src/main.tsx',
    notifyLab: './src/lab/notifyLab/main.tsx',
  },
  output: {
    path: path.resolve(root, 'dist'),
    // 运行时按当前脚本地址推导资源路径，file:// 下异步 chunk、字体都按相对位置加载
    publicPath: 'auto',
    filename: 'static/js/[name].[contenthash:8].js',
    chunkFilename: 'static/js/async/[name].[contenthash:8].js',
    cssFilename: 'static/css/[name].[contenthash:8].css',
    cssChunkFilename: 'static/css/async/[name].[contenthash:8].css',
    assetModuleFilename: 'static/media/[name].[contenthash:8][ext]',
    clean: true,
  },
  devtool: dev ? 'cheap-module-source-map' : false,
  // 开发模式预编译异步模块，保持首次加载代码高亮和公式时的页面状态
  lazyCompilation: false,
  resolve: {
    extensions: ['.tsx', '.ts', '.js'],
    // 将 .js 导入路径解析到同名 .ts、.tsx 或 .js 文件
    extensionAlias: { '.js': ['.ts', '.tsx', '.js'] },
  },
  module: {
    // CSS Modules 使用默认导出：`import styles from './x.module.css'`
    parser: { 'css/module': { namedExports: false } },
    generator: { 'css/module': { localIdentName: '[local]-[hash:6]' } },
    rules: [
      { test: /\.module\.css$/, type: 'css/module', use: [cssLoader] },
      { test: /\.css$/, exclude: /\.module\.css$/, type: 'css', use: [cssLoader] },
      {
        test: /\.(j|t)sx?$/,
        exclude: /[\\/]node_modules[\\/]/,
        loader: 'builtin:swc-loader',
        options: {
          jsc: {
            parser: { syntax: 'typescript', tsx: true },
            transform: { react: { runtime: 'automatic', development: dev } },
            externalHelpers: true,
          },
          env: { targets },
        },
        type: 'javascript/auto',
      },
      { test: /\.(woff2?|ttf)$/, type: 'asset/resource' },
    ],
  },
  plugins: [
    // 经典 defer 脚本支持 file:// 页面的资源加载
    new rspack.HtmlRspackPlugin({
      template: './src/index.html',
      filename: 'index.html',
      chunks: ['main'],
      scriptLoading: 'defer',
      meta: { 'application-version': version },
    }),
    // v1.2.0：通知实验室（电脑端验证 APK 通知链路；真机也可用浏览器打开同一份 dist）
    new rspack.HtmlRspackPlugin({
      template: './src/lab/notifyLab/index.html',
      filename: 'notify-lab.html',
      chunks: ['notifyLab'],
      scriptLoading: 'defer',
      meta: { 'application-version': version },
    }),
    new rspack.DefinePlugin({
      __API_ORIGIN__: JSON.stringify(apiOrigin),
      // 启动页版本号：构建期取 package.json 的 version 注入，随版本更新自动变
      APP_VERSION: JSON.stringify(version),
    }),
    new rspack.CopyRspackPlugin({
      patterns: [
        { from: path.resolve(root, 'LICENSE'), to: 'LICENSE', toType: 'file' },
        // public/ 静态资源进构建产物：dev 由 dev-server 的 public 目录兜着，生产
        // 三线（preview/Electron/APK）全靠 dist。v1.0.2 手机端模拟器整体下线后
        // 目录暂时为空，noErrorOnMissing 兜住，保留 public/ 资源约定
        { from: path.resolve(root, 'public'), to: '.', noErrorOnMissing: true },
      ],
    }),
  ],
  performance: { hints: false },
  devServer: buildDevServer(devServer),
})

// eslint-disable-next-line import/no-default-export
export default defineConfig(createConfig())
