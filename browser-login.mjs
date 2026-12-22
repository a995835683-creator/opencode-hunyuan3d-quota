import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer as createNetServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'

const LOGIN_URL = 'https://3d.hunyuan.tencent.com/login'
const QUOTA_URL = 'https://3d.hunyuan.tencent.com/api/3d/quotainfo'
const USERINFO_URL = 'https://3d.hunyuan.tencent.com/api/3d/getuserinfo'
const API_HEADERS = { 'x-source': 'web', 'x-product': 'hunyuan3d' }
const QUOTA_BODY = JSON.stringify({ sceneType: '3dCreations' })
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function findChrome() {
  const pf = process.env.PROGRAMFILES || process.env.ProgramFiles || ''
  const pf86 = process.env['PROGRAMFILES(X86)'] || process.env.ProgramFilesX86 || ''
  const local = process.env.LOCALAPPDATA || process.env.LocalAppData || ''
  const cands = []
  if (pf) cands.push(join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  if (pf86) cands.push(join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  if (local) cands.push(join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  cands.push('C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe')
  if (pf) cands.push(join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
  if (pf86) cands.push(join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
  cands.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser')
  for (const p of cands) { if (p && existsSync(p)) return p }
  return ''
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createNetServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
  })
}

async function startHelperPage() {
  const html = '<!doctype html><html><head><meta charset="utf-8"><title>腾讯混元3D 网页登录</title></head><body style="font-family:sans-serif;padding:40px;line-height:1.8"><h2>腾讯混元3D 网页登录</h2><p>插件已自动打开专用 Chrome 登录窗口。请到那个窗口里点击「登录」，用微信扫码、QQ 或邮箱登录。</p><p>登录成功后会自动保存账号，这个页面可以关掉。</p><p><a href="' + LOGIN_URL + '">打开 3d.hunyuan.tencent.com 登录页（不是专用窗口）</a></p></body></html>'
  const server = createHttpServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html) })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const port = server.address().port
  return { url: 'http://127.0.0.1:' + port + '/', close: () => new Promise((r) => server.close(() => r())) }
}

function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    let ws
    try { ws = new WebSocket(wsUrl) } catch (e) { reject(e); return }
    const pending = new Map(); let seq = 0
    const timer = setTimeout(() => { try { ws.close() } catch {} ; reject(new Error('CDP connect timeout')) }, 5000)
    ws.addEventListener('open', () => {
      clearTimeout(timer)
      resolve({
        send(method, params = {}) {
          return new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); try { ws.send(JSON.stringify({ id, method, params })) } catch (e) { pending.delete(id); rej(e) } })
        },
        close() { try { ws.close() } catch {} },
      })
    })
    ws.addEventListener('message', (ev) => {
      let txt = typeof ev.data === 'string' ? ev.data : (ev.data && typeof ev.data.toString === 'function' ? ev.data.toString() : '')
      let msg; try { msg = JSON.parse(txt) } catch { return }
      if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); if (msg.error) p.rej(new Error(msg.error.message || JSON.stringify(msg.error))); else p.res(msg.result || {}) }
    })
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP WebSocket error')) })
  })
}

async function chromePrepare(port) {
  let list
  try { const r = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(1000) }); if (!r.ok) return; list = await r.json() } catch { return }
  const page = (list || []).find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
  if (!page) return
  let cdp
  try {
    cdp = await connectCdp(page.webSocketDebuggerUrl)
    await cdp.send('Runtime.evaluate', { expression: "(() => { try { for (const f of document.querySelectorAll('iframe')) { if ((f.src || '').includes('notice.html')) f.style.display = 'none' } if (window.__magpieHunyuanPrepared) return 'ok'; if ((document.body.innerText || '').includes('扫码登录')) { window.__magpieHunyuanPrepared = true; return 'ok' } const b = document.querySelector('.login-btn'); if (b) { b.click(); window.__magpieHunyuanPrepared = true } return 'ok' } catch (e) { return 'err' } })()", returnByValue: true })
  } catch {} finally { try { cdp && cdp.close() } catch {} }
}
async function chromeCookies(port) {
  let list
  try { const r = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(1000) }); if (!r.ok) return []; list = await r.json() } catch { return [] }
  const page = (list || []).find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
  if (!page) return []
  let cdp
  try { cdp = await connectCdp(page.webSocketDebuggerUrl); const r = await cdp.send('Network.getAllCookies'); return r.cookies || [] } catch { return [] } finally { try { cdp && cdp.close() } catch {} }
}

async function quotaWithCookie(cookie) {
  try {
    const res = await fetch(QUOTA_URL, { method: 'POST', headers: { 'content-type': 'application/json', ...API_HEADERS, cookie }, body: QUOTA_BODY, signal: AbortSignal.timeout(8000) })
    if (!res.ok) return { ok: false, status: res.status }
    const body = await res.json()
    if (body && body.error) return { ok: false, error: String(body.error.message || body.error.code || body.error) }
    const q = body && body.data !== undefined ? body.data : body
    if (!q || q.remainQuota === undefined) return { ok: false }
    return { ok: true, quota: q }
  } catch { return { ok: false } }
}

async function userInfoWithCookie(cookie) {
  try {
    const res = await fetch(USERINFO_URL, { headers: { ...API_HEADERS, cookie }, signal: AbortSignal.timeout(8000) })
    const j = await res.json()
    const d = (j && j.data && j.data.data) || (j && j.data) || j || {}
    return { userId: d.userId || d.uid || d.id || '', name: d.nickname || d.nickName || d.userName || d.name || '', email: d.email || '' }
  } catch { return { userId: '', name: '', email: '' } }
}

export async function openBrowserLogin(configDir, opts = {}) {
  const chrome = opts.chromePath || findChrome()
  if (!chrome) throw new Error('找不到 Chrome/Edge 浏览器：请先安装 Chrome')
  const profileDir = join(configDir, 'hunyuan3d-chrome-profile')
  mkdirSync(profileDir, { recursive: true })
  const port = await freePort()
  const helper = await startHelperPage()
  const args = ['--user-data-dir=' + profileDir, '--remote-debugging-port=' + port, '--no-first-run', '--no-default-browser-check', '--new-window', LOGIN_URL]
  if (opts.headless) args.unshift('--headless=new')
  const child = spawn(chrome, args, { stdio: 'ignore' })
  let closed = false
  const close = async () => { if (closed) return; closed = true; try { child.kill() } catch {} ; try { await helper.close() } catch {} }
  async function wait(signal) {
    const deadline = Date.now() + (opts.timeoutMs || LOGIN_TIMEOUT_MS)
    try {
      while (Date.now() < deadline) {
        if (signal && signal.aborted) return { type: 'failed', error: '登录已取消' }
        if (child.exitCode !== null) return { type: 'failed', error: '登录窗口已关闭：请重新点击「腾讯混元3D 网页登录」' }
        await chromePrepare(port)
        const cookies = await chromeCookies(port)
        const hc = cookies.filter((c) => { const d = String(c.domain || '').replace(/^\./, '').toLowerCase(); return d === 'hunyuan.tencent.com' || d.endsWith('.hunyuan.tencent.com') })
        if (hc.length) {
        try { appendFileSync(join(configDir, 'hunyuan-login-debug.log'), new Date().toISOString() + ' cookies=' + hc.length + '\n') } catch {}
          const cookie = hc.map((c) => c.name + '=' + c.value).join('; ')
          const v = await quotaWithCookie(cookie)
          if (v.ok) {
            const info = await userInfoWithCookie(cookie)
            const out = { type: 'success', key: cookie }
            if (info.userId) { out.accountId = 'hunyuan3d-web-' + info.userId; out.uid = String(info.userId) }
            if (info.email) out.metadata = { email: info.email }
            if (info.name) out.name = info.name
            return out
          }
        }
        await sleep(1000)
      }
      return { type: 'failed', error: '登录超时：请重新点击「腾讯混元3D 网页登录」再试' }
    } finally { await close() }
  }
  await sleep(opts.startDelayMs === undefined ? 800 : opts.startDelayMs)
  return { helperUrl: helper.url, wait, close, port }
}

export function browserLoginMethod(configDir) {
  let active = null
  return {
    type: 'oauth',
    label: '腾讯混元3D 网页登录',
    async authorize(_inputs, opts = {}) {
      try { if (active) await active.close() } catch {}
      const s = await openBrowserLogin(configDir)
      active = s
      return {
        url: s.helperUrl,
        instructions: '已自动打开专用 Chrome 登录窗口：在那个窗口里点「登录」，用微信扫码 / QQ / 邮箱登录即可，登录成功会自动保存，不用复制 Cookie。',
        method: 'auto',
        async callback(_code, cbOpts = {}) { try { return await s.wait(cbOpts.signal) } finally { if (active === s) active = null } },
      }
    },
  }
}

export const _browserLoginTest = { findChrome, freePort, startHelperPage, chromeCookies, quotaWithCookie, userInfoWithCookie }
