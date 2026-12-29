#!/usr/bin/env node
/**
 * scripts/_audit/mcp-adapter-ui-check.mjs —— 插件面板浏览器实机走查。
 * 供 mcp-adapter-live-acceptance.mjs 调用(传 { base, adminToken, outDir, checksOut })。
 */
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import puppeteer from 'puppeteer-core'

function chromePath() {
  if (process.env.AW_CHROME && existsSync(process.env.AW_CHROME)) return process.env.AW_CHROME
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ]
  return candidates.find(p => existsSync(p)) || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

export async function runUiCheck({ base, adminToken, outDir }) {
  const checks = []
  const rec = (name, pass, detail = '') => {
    checks.push({ name, pass: Boolean(pass), detail: String(detail).slice(0, 500) })
    console.log(`  ${pass ? '✔' : '✖'} [UI] ${name}${detail ? ` — ${String(detail).slice(0, 180)}` : ''}`)
  }

  const sessionRes = await fetch(`${base}/api/users/session`, {
    method: 'POST',
    headers: { authorization: `Bearer ${adminToken}` },
    signal: AbortSignal.timeout(15_000),
  })
  if (!sessionRes.ok) {
    rec('换取浏览器 aw.session cookie', false, `HTTP ${sessionRes.status}`)
    return { pass: 0, fail: checks.length, checks }
  }
  const rawCookie = (sessionRes.headers.getSetCookie?.() ?? []).find(c => c.startsWith('aw.session=')) || ''
  const credential = rawCookie.split(';')[0].slice('aw.session='.length)
  rec('换取浏览器 aw.session cookie', Boolean(credential))

  const browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    protocolTimeout: 120_000,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--force-color-profile=srgb'],
    defaultViewport: { width: 1440, height: 1000, deviceScaleFactor: 1 },
  })
  const pageErrors = []
  const consoleErrors = []
  try {
    const page = await browser.newPage()
    page.on('pageerror', err => pageErrors.push(String(err?.message ?? err)))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })

    await page.setCookie({ name: 'aw.session', value: credential, domain: '127.0.0.1', path: '/' })
    await page.setCookie({ name: 'aw-theme', value: 'dark', domain: '127.0.0.1', path: '/' })
    await page.evaluateOnNewDocument(() => {
      try {
        localStorage.setItem('app', JSON.stringify({ isDark: true, sidebarCollapsed: false, themeTouched: true }))
      }
      catch { /* ignore */ }
    })

    await page.goto(`${base}/plugins`, { waitUntil: 'domcontentloaded', timeout: 90_000 })
    await page.waitForSelector('.awmcp', { timeout: 60_000 })
    rec('插件页面注入 .awmcp 控制台面板', true)

    // 等待状态异步拉取完成(URL 填入实际 /mcp 地址)
    let urlReady = false
    for (let i = 0; i < 40 && !urlReady; i++) {
      await sleep(500)
      urlReady = await page.evaluate(() => {
        const t = document.querySelector('#awmcp-url-text')?.textContent || ''
        return t.includes('/mcp') && t.includes('http')
      })
    }
    rec('面板自动拉取并展示真实 MCP 监听 URL', urlReady)

    const geom = await page.evaluate(() => {
      const el = document.querySelector('.awmcp')
      const r = el.getBoundingClientRect()
      return {
        width: Math.round(r.width),
        left: Math.round(r.left),
        right: Math.round(r.right),
        viewportWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        statusText: document.querySelector('.awmcp-pills')?.textContent || '',
        metricTools: document.querySelector('#awmcp-m-tools')?.textContent || '',
        toolCountLabel: document.querySelector('.awmcp-card-title .awmcp-muted')?.textContent || '',
      }
    })
    rec('面板几何布局无横向视口溢出', geom.width >= 400 && geom.right <= geom.viewportWidth + 2 && geom.left >= 0, JSON.stringify(geom))
    rec('状态徽标显示运行中与总闸状态', geom.statusText.includes('运行中'), geom.statusText)

    // 工具搜索过滤:输入 aw_sim_start
    await page.evaluate(() => {
      const input = document.querySelector('.awmcp .awmcp-input[type="search"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'aw_sim_start')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await sleep(400)
    const filterInfo = await page.evaluate(() => ({
      count: document.querySelectorAll('.awmcp-tool').length,
      firstText: document.querySelector('.awmcp-tool')?.textContent || '',
      label: document.querySelector('.awmcp-card-title .awmcp-muted')?.textContent || '',
    }))
    rec('工具目录实时搜索过滤准确', filterInfo.count === 1 && filterInfo.firstText.includes('aw_sim_start'), JSON.stringify(filterInfo))

    // 真实视觉几何断言:恢复多行结果后,工具卡片高度必须 ≥30px(防 flex-shrink 把多行压成无字细条)
    await page.evaluate(() => {
      const input = document.querySelector('.awmcp .awmcp-input[type="search"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, '')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await sleep(300)
    const rowHeights = await page.evaluate(() => [...document.querySelectorAll('.awmcp-tool')].slice(0, 10).map(el => Math.round(el.getBoundingClientRect().height)))
    rec('多行工具卡片真实渲染行高正常(未被 flex 压缩成空细条)', rowHeights.length >= 3 && rowHeights.every(h => h >= 30), JSON.stringify(rowHeights))

    // 点击工具行展开 Schema
    await page.evaluate(() => {
      document.querySelector('.awmcp-tool-h')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await sleep(200)
    const schemaText = await page.evaluate(() => document.querySelector('.awmcp-tool.open .awmcp-tool-b pre')?.textContent || '')
    rec('点击工具展开 inputSchema JSON', schemaText.includes('properties'), `schemaText.len=${schemaText.length}`)

    // 切到 Codex TOML Tab
    await page.evaluate(() => {
      const btns = [...document.querySelectorAll('.awmcp-tabs button')]
      const b = btns.find(x => x.textContent.includes('Codex'))
      b?.click()
    })
    await sleep(200)
    const codexText = await page.evaluate(() => document.querySelector('.awmcp-card pre')?.textContent || '')
    rec('Codex TOML 配置 Tab 切换渲染真实端点', codexText.includes('mcp_servers.aw') && codexText.includes('/mcp'), codexText.slice(0, 120).replace(/\n/g, ' '))

    // 切回全量工具再截一张漂亮全景
    await page.evaluate(() => {
      const input = document.querySelector('.awmcp .awmcp-input[type="search"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, '')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await sleep(300)
    // 让面板顶部完整露在吸顶头部下方(处理内层滚动容器场景)
    await page.evaluate(() => {
      const el = document.querySelector('.awmcp')
      el.scrollIntoView({ block: 'start', behavior: 'instant' })
      let p = el.parentElement
      while (p) {
        const cs = getComputedStyle(p)
        if (/(auto|scroll)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight) {
          p.scrollTop = Math.max(0, p.scrollTop - 130)
        }
        p = p.parentElement
      }
      window.scrollBy(0, -130)
    })
    await sleep(500)

    const shotFull = join(outDir, 'panel-full.png')
    const panelEl = await page.$('.awmcp')
    if (panelEl) await panelEl.screenshot({ path: shotFull })
    const shotView = join(outDir, 'plugins-page-viewport.png')
    await page.screenshot({ path: shotView })
    rec('保存面板截图与整页视口截图', existsSync(shotFull) && existsSync(shotView))

    rec('面板运行期零 pageerror JS 异常', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 400))
    // 控制台非 JS 异常的网络类 404/WS 提示单独记录,不混入 pageerror 门禁
    const summary = {
      pass: checks.filter(c => c.pass).length,
      fail: checks.filter(c => !c.pass).length,
      checks,
      pageErrors,
      consoleErrors: consoleErrors.slice(0, 20),
      screenshots: [shotFull, shotView],
    }
    writeFileSync(join(outDir, 'ui-check.json'), JSON.stringify(summary, null, 2))
    return summary
  }
  finally {
    await browser.close().catch(() => {})
  }
}
