/**
 * 截图辅助：用 API 登录 AgentWorkShop 换会话 cookie，再注入无头浏览器。
 * 不走登录表单（登录弹窗有两套 email/password 输入框，自动填写容易只填到隐藏的那套）。
 *
 * 用法见 explore-aw.mjs / run-capture.mjs。
 */
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

// 仓库内已安装的 puppeteer-core（脚本在仓库外运行时按真实文件路径动态导入）
const PUPPETEER = 'file:///D:/codes/ABO/AgentWorkShop/node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js'
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'

export const TWIN = 'http://127.0.0.1:4760'
export const AW = 'http://127.0.0.1:3991'

/**
 * API 登录并把 Set-Cookie 全部映射为浏览器 cookie（需要 nuxt-session 与 aw.session 两个）。
 * 带 x-aw-browser 头时平台签发 cookie 但返回空 token；不带该头时返回 token 但不签发 cookie。
 * 所以 API 调用与页面登录要各登一次：browserHeader=false 取 token，browserHeader=true 取 cookie。
 */
export async function awLoginCookies(base, email, password, browserHeader = true) {
  const r = await fetch(`${base}/api/users/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(browserHeader ? { 'x-aw-browser': '1' } : {}) },
    body: JSON.stringify({ email, password }),
  })
  if (!r.ok) throw new Error(`AgentWorkShop 登录 HTTP ${r.status}`)
  const setCookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : []
  const cookies = setCookies.map((sc) => {
    const [pair, ...attrs] = sc.split(';')
    const i = pair.indexOf('=')
    const o = { name: pair.slice(0, i).trim(), value: pair.slice(i + 1).trim(), url: base }
    for (const a of attrs) {
      const [k, v] = a.trim().split('=')
      const key = k.toLowerCase()
      if (key === 'secure') o.secure = true
      else if (key === 'httponly') o.httpOnly = true
      else if (key === 'samesite') o.sameSite = v
    }
    return o
  })
  const body = await r.json().catch(() => ({}))
  return { cookies, token: body?.data?.token ?? null }
}

/** 启动无头 Chrome。dpr=2 时 1920×1080 的页面输出 3840×2160 像素。 */
export async function launch({ width = 1920, height = 1080, dpr = 2 } = {}) {
  const mod = await import(PUPPETEER)
  const puppeteer = mod.default ?? mod
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    // 多标签页同时打开：关掉后台标签的定时器节流，否则非当前页的轮询数据会滞后
    args: [
      '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', `--window-size=${width},${height}`,
      '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    ],
    defaultViewport: { width, height, deviceScaleFactor: dpr },
  })
  return browser
}

/** 打开一个已登录 AgentWorkShop 的页面。 */
export async function openAwPage(browser, base, email, password) {
  const { cookies } = await awLoginCookies(base, email, password)
  const page = await browser.newPage()
  await page.setCookie(...cookies)
  return page
}

/**
 * 截图。opts.clip 为 CSS 像素 {x,y,width,height}；opts.selector 为元素选择器（取其包围盒）；
 * opts.pad 为选择器外扩像素；opts.settle 为等待毫秒数。
 */
export async function shot(page, file, opts = {}) {
  mkdirSync(dirname(file), { recursive: true })
  if (opts.settle) await new Promise(r => setTimeout(r, opts.settle))
  let clip = opts.clip
  if (opts.selector) {
    const box = await page.evaluate((sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height }
    }, opts.selector)
    if (!box) throw new Error(`截图选择器未命中: ${opts.selector}`)
    const pad = opts.pad ?? 0
    clip = { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + 2 * pad, height: box.height + 2 * pad }
  }
  const t0 = Date.now()
  await page.screenshot({ path: file, clip, fullPage: !clip && !!opts.fullPage })
  return { file, at: new Date(t0).toISOString(), ms: Date.now() - t0, clip: clip ?? null }
}

export const sleep = ms => new Promise(r => setTimeout(r, ms))

/**
 * 拦掉页面的实时推送通道（WebSocket 票据与 ws 连接）。
 * 原因：平台网页端在有待办通知（如挂起的审批卡）时会向服务端持续上行通知回执，形成反馈风暴，
 * 把服务端事件循环占满（2026-11-29 用 stack-probe.mjs 抓到热函数 handleNotificationUplink），
 * 页面关掉才恢复。截图只需要页面按真实数据渲染，不需要实时推送；平台侧的 API 操作不受影响。
 * 这只作用于截图浏览器，不修改平台；在证据说明里如实注明。
 */
export async function blockRealtimePush(page) {
  await page.setRequestInterception(true)
  page.on('request', (req) => {
    const u = req.url()
    // 只拦平台（AW）的推送通道；孪生界面自己的 /ws 是单向 5 Hz 快照，没有这个问题，照常连接
    const isPush = u.includes('/api/workshop/ws') || (/^wss?:\/\/[^/]+/.test(u) && /^wss?:\/\/[^/]+/.exec(u)[0] === AW.replace(/^http/, 'ws'))
    if (isPush) req.abort().catch(() => {})
    else req.continue().catch(() => {})
  })
}
