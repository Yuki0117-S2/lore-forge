const { app, BrowserWindow, session } = require('electron')
const path = require('path')
const http = require('http')
const fs = require('fs')

const LOCAL_PORT = 47837
const LOCAL_ORIGIN = `http://127.0.0.1:${LOCAL_PORT}`

// 로컬 AI 중계(/api/ai-proxy)가 전달을 허용하는 공식 API 호스트 화이트리스트
// (다른 외부 사이트로 임의 전달되는 오픈 프록시 방지)
const AI_PROXY_ALLOWED_HOSTS = new Set([
  'ai-gateway.vercel.sh',
  'openrouter.ai',
  'generativelanguage.googleapis.com',
  'api.openai.com',
  'api.anthropic.com',
])
const AI_PROXY_MAX_BYTES = 10 * 1024 * 1024 // 10MB
const AI_PROXY_TIMEOUT_MS = 120000 // 120초

function isSameLocalOrigin(req) {
  const origin = String(req.headers.origin || '')
  const secFetchSite = String(req.headers['sec-fetch-site'] || '')
  if (origin && origin !== LOCAL_ORIGIN) return false
  if (secFetchSite && secFetchSite !== 'same-origin') return false
  // Electron 창 내부 same-origin fetch에는 Origin 또는 Sec-Fetch-Site가 붙음
  if (!origin && secFetchSite !== 'same-origin') return false
  return true
}

function isAllowedAiTarget(rawUrl) {
  let u
  try { u = new URL(String(rawUrl || '')) } catch { return { ok: false, error: '올바른 API 주소가 아닙니다.' } }
  const host = u.hostname.toLowerCase()
  if (u.protocol === 'https:' && AI_PROXY_ALLOWED_HOSTS.has(host)) return { ok: true, url: u }
  if ((u.protocol === 'http:' || u.protocol === 'https:') && (host === '127.0.0.1' || host === 'localhost')) {
    if (Number(u.port || 80) === LOCAL_PORT) return { ok: false, error: '자기 자신으로는 중계할 수 없습니다.' }
    return { ok: true, url: u }
  }
  return { ok: false, error: `허용되지 않은 AI API 주소입니다: ${host}` }
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', chunk => {
      total += chunk.length
      if (total > maxBytes) {
        reject(new Error('요청 크기가 10MB를 초과했습니다.'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
      } catch {
        reject(new Error('JSON 요청 형식이 올바르지 않습니다.'))
      }
    })
    req.on('error', reject)
  })
}

async function handleAiProxy(req, res) {
  if (!isSameLocalOrigin(req)) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({ error: '허용되지 않은 출처(Origin)입니다.' }))
    return
  }

  let payload
  try {
    payload = await readJsonBody(req, AI_PROXY_MAX_BYTES)
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({ error: e.message || '요청을 읽지 못했습니다.' }))
    return
  }

  const check = isAllowedAiTarget(payload.url)
  if (!check.ok) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({ error: check.error }))
    return
  }

  const method = String(payload.method || 'POST').toUpperCase()
  if (!['GET', 'POST'].includes(method)) {
    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({ error: 'GET 또는 POST 요청만 허용됩니다.' }))
    return
  }

  const outHeaders = {}
  const blocked = new Set(['host', 'origin', 'cookie', 'connection', 'content-length', 'transfer-encoding'])
  if (payload.headers && typeof payload.headers === 'object') {
    for (const [k, v] of Object.entries(payload.headers)) {
      if (!k || blocked.has(k.toLowerCase()) || v === undefined || v === null) continue
      outHeaders[k] = String(v)
    }
  }

  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), AI_PROXY_TIMEOUT_MS)
  req.on('close', () => { if (!res.writableEnded) ac.abort() })

  try {
    const upstream = await fetch(check.url.toString(), {
      method,
      headers: outHeaders,
      body: method === 'GET' ? undefined : (typeof payload.body === 'string' ? payload.body : (payload.body !== undefined ? JSON.stringify(payload.body) : undefined)),
      redirect: 'error',
      signal: ac.signal,
    })
    clearTimeout(timer)
    const ct = upstream.headers.get('content-type') || 'application/json; charset=utf-8'
    const buf = Buffer.from(await upstream.arrayBuffer())
    res.writeHead(upstream.status, {
      'Content-Type': ct,
      'Cache-Control': 'no-store',
    })
    res.end(buf)
  } catch (e) {
    clearTimeout(timer)
    const msg = e && e.name === 'AbortError' ? 'AI 서버 응답 시간이 초과되었거나 요청이 취소되었습니다.' : ('AI 서버 연결 실패: ' + (e && e.message ? e.message : String(e)))
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ error: msg }))
    }
  }
}

// Windows 작업표시줄 아이콘 정확히 박히게 (이거 없으면 가끔 Electron 기본 아이콘 뜸)
if (process.platform === 'win32') {
  app.setAppUserModelId('com.kyeoul.loreforge')
}

let staticServer = null

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.html') return 'text/html; charset=utf-8'
  if (ext === '.js') return 'text/javascript; charset=utf-8'
  if (ext === '.css') return 'text/css; charset=utf-8'
  if (ext === '.json') return 'application/json; charset=utf-8'
  if (ext === '.ico') return 'image/x-icon'
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.svg') return 'image/svg+xml; charset=utf-8'
  return 'application/octet-stream'
}

function startLocalServer() {
  return new Promise((resolve, reject) => {
    if (staticServer) {
      resolve()
      return
    }

    staticServer = http.createServer((req, res) => {
      try {
        const url = new URL(req.url, LOCAL_ORIGIN)
        let pathname = decodeURIComponent(url.pathname)

        // 안전 로컬 AI 중계 (same-origin + 공식 AI 도메인 화이트리스트)
        if (pathname === '/api/ai-proxy/ping' && req.method === 'GET') {
          if (!isSameLocalOrigin(req)) {
            res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false }))
            return
          }
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify({ ok: true, mode: 'electron-local' }))
          return
        }
        if (pathname === '/api/ai-proxy' && req.method === 'POST') {
          void handleAiProxy(req, res)
          return
        }

        if (pathname === '/') pathname = '/index.html'

        const root = __dirname
        const requested = path.normalize(path.join(root, pathname))
        const rel = path.relative(root, requested)
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          res.writeHead(403)
          res.end('Forbidden')
          return
        }

        fs.readFile(requested, (err, data) => {
          if (err) {
            res.writeHead(404)
            res.end('Not found')
            return
          }
          res.writeHead(200, {
            'Content-Type': contentType(requested),
            'Cache-Control': 'no-store'
          })
          res.end(data)
        })
      } catch (e) {
        res.writeHead(500)
        res.end('Server error')
      }
    })

    staticServer.once('error', reject)
    staticServer.listen(LOCAL_PORT, '127.0.0.1', () => resolve())
  })
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 600,
    icon: path.join(__dirname, 'LoreForge.ico'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      partition: 'persist:loreforge', // 명시적 영속 세션 (localStorage 영속화)
    },
    title: 'LORE FORGE',
    backgroundColor: '#1a1520',
  })

  // Google OAuth Authorized JavaScript origins에 넣을 고정 origin:
  // http://127.0.0.1:47837
  win.loadURL(LOCAL_ORIGIN + '/lobby.html')

  // F12 / Ctrl+Shift+I → DevTools 토글 (디버깅용)
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const isF12 = input.key === 'F12'
    const isCtrlShiftI = input.control && input.shift && (input.key === 'I' || input.key === 'i')
    if (isF12 || isCtrlShiftI) {
      win.webContents.toggleDevTools()
      event.preventDefault()
    }
  })

  // 진단용: 시작 시 자동 오픈하려면 아래 줄 주석 해제
  // win.webContents.openDevTools()
}

app.whenReady().then(async () => {
  try {
    await startLocalServer()
    createWindow()
  } catch (e) {
    console.error('[LoreForge] 로컬 서버 시작 실패:', e)
    app.quit()
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// 종료 직전 디스크에 강제 flush (이중 안전장치)
app.on('before-quit', async (event) => {
  event.preventDefault()
  try {
    const persistSession = session.fromPartition('persist:loreforge')
    await persistSession.flushStorageData()
  } catch (e) {
    // flush 실패해도 종료는 진행
  }
  if (staticServer) {
    try { staticServer.close() } catch (e) {}
  }
  app.exit()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
