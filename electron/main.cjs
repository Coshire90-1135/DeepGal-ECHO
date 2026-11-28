// E.C.H.O. Electron 主进程（CommonJS，不进 rspack 编译）
// 静态伺服 dist/ 于 127.0.0.1 随机端口，BrowserWindow 加载 http://127.0.0.1:<port>/
// 不用 loadFile file://：IndexedDB/CORS 语义在 file:// 下不可靠。

// 启动探针：仅 --echo-smoke 时落盘（诊断打包版启动崩溃用——读到这行说明 asar
// 与入口都正常，失败在更后面的 Chromium 初始化）
if (process.argv.includes('--echo-smoke')) {
  try {
    require('fs').appendFileSync(
      require('path').join(process.cwd(), 'echo-boot-trace.log'),
      `boot ${new Date().toISOString()}\n`
    );
  } catch (_) {
    /* 探针失败不影响启动 */
  }
}

const { app, BrowserWindow } = require('electron');
// v1.1.3 桌面版加固：实测本机（及同类环境）GPU 进程反复 "GPU state invalid"
// （command_buffer_proxy_impl），Windows 上一律禁用硬件加速走软件渲染，
// 换取启动/渲染稳定；聊天 UI 性能足够，不受影响。
if (process.platform === 'win32') {
  app.disableHardwareAcceleration();
}
const http = require('http');
const fs = require('fs');
const path = require('path');
// 本地 CORS 转发代理（v0.2.3）：网页端直连第三方 LLM 端点会被 CORS 拦，
// 内嵌静态服务器顺带提供 /__echo_proxy 同源转发（实现在 electron/proxy.cjs）。
const { shouldHandleProxy, handleProxyRequest } = require('./proxy.cjs');

const DIST_DIR = path.join(__dirname, '..', 'dist');

// ---------------------------------------------------------------------------
// 内嵌静态服务
// ---------------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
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
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '': 'text/plain; charset=utf-8', // LICENSE 等无扩展名文件
};

function serveFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('500 Internal Error');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      // 代理路由先于静态文件分发（路径固定，不会与 dist 资源冲突）
      if (shouldHandleProxy(req)) {
        void handleProxyRequest(req, res);
        return;
      }
      try {
        // 剥离查询串与锚点，解码 URL
        let urlPath = decodeURIComponent((req.url || '/').split('?')[0].split('#')[0]);
        // 防目录穿越
        const safePath = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
        let filePath = path.join(DIST_DIR, safePath);
        if (!filePath.startsWith(DIST_DIR)) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('403 Forbidden');
          return;
        }
        // 不存在或为目录 → 回退到 index.html（本应用无路由，保险起见）
        let stat = null;
        try {
          stat = fs.statSync(filePath);
        } catch (_) {
          /* fallthrough */
        }
        if (!stat || stat.isDirectory()) {
          filePath = path.join(DIST_DIR, 'index.html');
        }
        serveFile(res, filePath);
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('400 Bad Request');
      }
    });
    // 只监听回环地址，端口 0 = 由系统分配随机空闲端口
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ server, port });
    });
  });
}

// ---------------------------------------------------------------------------
// 窗口
// ---------------------------------------------------------------------------

const IS_SMOKE = process.argv.includes('--echo-smoke');
let mainWindow = null;

async function createWindow() {
  const { port } = await startStaticServer();

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 980,
    minHeight: 640,
    title: 'E.C.H.O.',
    autoHideMenuBar: true,
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // 防止页面 title 变化覆盖窗口标题（本应用 title 固定为 E.C.H.O.，双保险）
  mainWindow.on('page-title-updated', (e) => e.preventDefault());

  mainWindow.webContents.on('did-finish-load', () => {
    if (IS_SMOKE) {
      console.log('ECHO_SMOKE_OK');
      // Windows 下打包后的 GUI 子系统 exe 的 console.log 不进父进程管道：
      // 冒烟结果同时落盘（cwd/echo-smoke.ok），脚本以文件存在为准
      try {
        require('fs').writeFileSync(
          require('path').join(process.cwd(), 'echo-smoke.ok'),
          `${new Date().toISOString()} ECHO_SMOKE_OK v${process.env.npm_package_version || ''}\n`
        );
      } catch (_) {
        /* 落盘失败不算冒烟失败（console 仍有输出） */
      }
      app.quit();
    }
  });

  await mainWindow.loadURL(`http://127.0.0.1:${port}/`);
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  // 第二个实例启动时，聚焦已有窗口
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(createWindow);

  // Windows 语义：所有窗口关闭即退出
  app.on('window-all-closed', () => {
    app.quit();
  });
}
