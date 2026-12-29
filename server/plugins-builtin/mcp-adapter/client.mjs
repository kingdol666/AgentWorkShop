/**
 * mcp-adapter 前端面板 —— 注入 'plugins.page' 插槽。
 * 自包含 ESM(零外部 import);数据经 ctx.fetch 调 /api/plugins/mcp-adapter/*(admin 鉴权)。
 */

const STYLE_ID = 'aw-mcp-adapter-styles'

const CSS = `
.awmcp { display:flex; flex-direction:column; gap:14px; font-size:12.5px; line-height:1.55; color:inherit; }
.awmcp-hero { position:relative; overflow:hidden; border-radius:14px; padding:18px 20px;
  background:linear-gradient(135deg, color-mix(in srgb, #22d3ee 11%, transparent), color-mix(in srgb, #35e0a0 7%, transparent));
  border:1px solid color-mix(in srgb, currentColor 15%, transparent); box-shadow:0 10px 30px -18px rgba(0,0,0,.45); }
.awmcp-hero-top { display:flex; justify-content:space-between; align-items:flex-start; gap:14px; flex-wrap:wrap; }
.awmcp-title { font-size:16px; font-weight:650; letter-spacing:.2px; margin:0; }
.awmcp-sub { opacity:.68; margin-top:3px; font-size:12px; }
.awmcp-pills { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
.awmcp-pill { display:inline-flex; align-items:center; gap:7px; padding:5px 11px; border-radius:999px; font-weight:600; font-size:12px;
  border:1px solid color-mix(in srgb, currentColor 20%, transparent); background:color-mix(in srgb, currentColor 6%, transparent); transition:all .25s ease; }
.awmcp-dot { width:8px; height:8px; border-radius:50%; display:inline-block; background:#9aa4ad; flex:none; }
.awmcp-dot.ok { background:#35e0a0; box-shadow:0 0 0 0 rgba(53,224,160,.6); animation:awmcp-pulse 2.2s infinite; }
.awmcp-dot.warn { background:#f5a623; }
.awmcp-dot.bad { background:#e05a5a; }
@keyframes awmcp-pulse { 0% { box-shadow:0 0 0 0 rgba(53,224,160,.45); } 70% { box-shadow:0 0 0 7px rgba(53,224,160,0); } 100% { box-shadow:0 0 0 0 rgba(53,224,160,0); } }
.awmcp-url-bar { margin-top:14px; display:flex; align-items:center; gap:8px; flex-wrap:wrap;
  padding:9px 12px; border-radius:10px; background:color-mix(in srgb, currentColor 7%, transparent);
  border:1px solid color-mix(in srgb, currentColor 14%, transparent); }
.awmcp-mono { font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:12px; word-break:break-all; }
.awmcp-url-text { flex:1; min-width:200px; color:#35e0a0; font-weight:600; }
.awmcp-metrics { margin-top:12px; display:grid; grid-template-columns:repeat(auto-fit, minmax(110px, 1fr)); gap:8px; }
.awmcp-metric { padding:8px 11px; border-radius:10px; background:color-mix(in srgb, currentColor 5%, transparent);
  border:1px solid color-mix(in srgb, currentColor 10%, transparent); transition:transform .18s ease; }
.awmcp-metric:hover { transform:translateY(-1px); }
.awmcp-metric-k { opacity:.65; font-size:11px; }
.awmcp-metric-v { font-size:16px; font-weight:700; font-variant-numeric:tabular-nums; margin-top:2px; font-family:ui-monospace, Menlo, monospace; }
.awmcp-card { border-radius:13px; padding:15px 17px; border:1px solid color-mix(in srgb, currentColor 13%, transparent);
  background:color-mix(in srgb, currentColor 3%, transparent); display:flex; flex-direction:column; gap:11px; }
.awmcp-card-head { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; }
.awmcp-card-title { font-weight:650; font-size:13px; display:flex; align-items:center; gap:8px; }
.awmcp-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.awmcp-btn { display:inline-flex; align-items:center; justify-content:center; gap:6px; padding:5px 12px; border-radius:8px;
  border:1px solid color-mix(in srgb, currentColor 24%, transparent); background:color-mix(in srgb, currentColor 6%, transparent);
  color:inherit; cursor:pointer; font-size:12px; font-weight:550; transition:all .18s ease; user-select:none; }
.awmcp-btn:hover:not(:disabled) { background:color-mix(in srgb, currentColor 13%, transparent); transform:translateY(-1px); }
.awmcp-btn:disabled { opacity:.45; cursor:not-allowed; }
.awmcp-btn.primary { border-color:rgba(53,224,160,.45); background:rgba(53,224,160,.14); color:#2bd995; }
.awmcp-btn.primary:hover:not(:disabled) { background:rgba(53,224,160,.23); }
.awmcp-btn.amber { border-color:rgba(245,166,35,.5); background:rgba(245,166,35,.14); color:#f5b942; font-weight:650; }
.awmcp-btn.amber:hover:not(:disabled) { background:rgba(245,166,35,.24); }
.awmcp-btn.danger { border-color:rgba(224,90,90,.4); color:#e05a5a; }
.awmcp-btn.active { background:color-mix(in srgb, #22d3ee 20%, transparent); border-color:rgba(34,211,238,.45); color:#22d3ee; }
.awmcp-input { flex:1; min-width:180px; padding:7px 11px; border-radius:8px; font-size:12px; color:inherit;
  background:color-mix(in srgb, currentColor 5%, transparent); border:1px solid color-mix(in srgb, currentColor 20%, transparent); outline:none; transition:border-color .2s; }
.awmcp-input:focus { border-color:#35e0a0; }
.awmcp-select { padding:6px 10px; border-radius:8px; color:inherit; font-size:12px;
  background:color-mix(in srgb, currentColor 7%, transparent); border:1px solid color-mix(in srgb, currentColor 20%, transparent); }
.awmcp-select option { background:Canvas; color:CanvasText; }
.awmcp-pre { margin:0; padding:11px 13px; border-radius:9px; overflow:auto; max-height:250px; font-size:11.5px; line-height:1.5;
  font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space:pre;
  background:color-mix(in srgb, currentColor 7%, transparent); border:1px solid color-mix(in srgb, currentColor 11%, transparent); }
.awmcp-tabs { display:flex; gap:6px; flex-wrap:wrap; }
.awmcp-toast { padding:9px 12px; border-radius:9px; border:1px solid; font-size:12px; transition:opacity .3s ease, transform .3s ease; }
.awmcp-toast.ok { border-color:rgba(53,224,160,.35); background:rgba(53,224,160,.1); color:#35e0a0; }
.awmcp-toast.err { border-color:rgba(224,90,90,.4); background:rgba(224,90,90,.11); color:#ff7b7b; }
.awmcp-tool-list { max-height:380px; overflow-y:auto; display:flex; flex-direction:column; gap:5px; padding-right:4px; }
.awmcp-tool { flex:0 0 auto; border-radius:9px; border:1px solid color-mix(in srgb, currentColor 10%, transparent);
  background:color-mix(in srgb, currentColor 4%, transparent); overflow:hidden; transition:border-color .18s ease; }
.awmcp-tool:hover { border-color:rgba(34,211,238,.35); }
.awmcp-tool-h { display:flex; align-items:flex-start; gap:8px; padding:8px 11px; cursor:pointer; flex-wrap:wrap; }
.awmcp-tool-name { font-family:ui-monospace, Menlo, monospace; font-weight:650; color:#22d3ee; font-size:12px; }
.awmcp-tag { font-size:10.5px; padding:1px 7px; border-radius:999px; border:1px solid color-mix(in srgb, currentColor 18%, transparent); opacity:.85; }
.awmcp-tag.read { color:#35e0a0; border-color:rgba(53,224,160,.3); }
.awmcp-tag.write { color:#22d3ee; border-color:rgba(34,211,238,.3); }
.awmcp-tag.destructive { color:#ff7b7b; border-color:rgba(224,90,90,.35); }
.awmcp-tool-d { flex:1; min-width:220px; opacity:.78; font-size:11.5px; }
.awmcp-tool-b { padding:0 11px 9px; display:none; }
.awmcp-tool.open .awmcp-tool-b { display:block; }
.awmcp-sim-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(220px, 1fr)); gap:8px; }
.awmcp-sim { padding:10px 12px; border-radius:10px; border:1px solid color-mix(in srgb, currentColor 13%, transparent);
  background:color-mix(in srgb, currentColor 4%, transparent); display:flex; flex-direction:column; gap:4px; }
.awmcp-muted { opacity:.6; font-size:11.5px; }
.awmcp-spin { display:inline-block; width:11px; height:11px; border:2px solid rgba(53,224,160,.3); border-top-color:#35e0a0;
  border-radius:50%; animation:awmcp-rot .8s linear infinite; vertical-align:-1px; margin-right:6px; }
@keyframes awmcp-rot { to { transform:rotate(360deg); } }
`

function maskOf(token) {
  if (!token) return '(空)'
  return token.slice(0, 6) + '••••••••••••' + token.slice(-4)
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  }
  catch { /* fallback */ }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.append(ta)
    ta.select()
    const okFlag = document.execCommand('copy')
    ta.remove()
    return okFlag
  }
  catch {
    return false
  }
}

export function setup(ctx) {
  if (!document.getElementById(STYLE_ID)) {
    document.head.append(ctx.el('style', { id: STYLE_ID }, [CSS]))
  }
  const t = k => ctx.t(`panel.${k}`)

  ctx.ui.registerPanel({
    slot: 'plugins.page',
    name: 'mcp-adapter-console',
    titleKey: 'panel.title',
    order: 5,
    mount(el) {
      let disposed = false
      let timer = null
      let busy = false
      let status = null
      let toolsCache = []
      let groupsCache = []
      let configs = null
      let showToken = false
      let activeTab = 'json'
      let rotateArmed = false
      let rotateTimer = null
      let selectedGroup = ''
      let searchText = ''

      const root = ctx.el('div', { class: 'awmcp', style: 'scroll-margin-top:90px' })

      const dotPill = (id, label) => {
        const d = ctx.el('span', { class: 'awmcp-dot', id })
        const txt = ctx.el('span', { id: id + '-txt' }, [label])
        return { pill: ctx.el('div', { class: 'awmcp-pill' }, [d, txt]), d, txt }
      }

      const svcPill = dotPill('awmcp-svc-dot', t('serviceOff'))
      const gatePill = dotPill('awmcp-gate-dot', t('gateOff'))

      const urlText = ctx.el('span', { class: 'awmcp-mono awmcp-url-text', id: 'awmcp-url-text' }, ['—'])
      const metrics = {}
      const mkMetric = (key, label) => {
        const v = ctx.el('div', { class: 'awmcp-metric-v', id: `awmcp-m-${key}` }, ['0'])
        metrics[key] = v
        return ctx.el('div', { class: 'awmcp-metric' }, [ctx.el('div', { class: 'awmcp-metric-k' }, [label]), v])
      }

      const hero = ctx.el('div', { class: 'awmcp-hero' }, [
        ctx.el('div', { class: 'awmcp-hero-top' }, [
          ctx.el('div', {}, [
            ctx.el('h3', { class: 'awmcp-title' }, [t('title')]),
            ctx.el('div', { class: 'awmcp-sub' }, [t('subtitle')]),
          ]),
          ctx.el('div', { class: 'awmcp-pills' }, [svcPill.pill, gatePill.pill]),
        ]),
        ctx.el('div', { class: 'awmcp-url-bar' }, [
          ctx.el('span', { class: 'awmcp-muted' }, [t('endpoint')]),
          urlText,
        ]),
        ctx.el('div', { class: 'awmcp-metrics' }, [
          mkMetric('sessions', t('sessions')),
          mkMetric('tools', t('tools')),
          mkMetric('calls', t('calls')),
          mkMetric('rate', t('successRate')),
        ]),
      ])

      // Toast container
      const toastBox = ctx.el('div', { style: 'display:none' })
      let toastTimer = null
      function toast(msg, okFlag = true) {
        toastBox.style.display = 'block'
        toastBox.className = 'awmcp-toast ' + (okFlag ? 'ok' : 'err')
        toastBox.textContent = msg
        toastBox.style.opacity = '1'
        if (toastTimer) clearTimeout(toastTimer)
        toastTimer = setTimeout(() => {
          toastBox.style.opacity = '0'
        }, 4200)
      }

      const btn = (label, onClick, extraCls = '') => ctx.el('button', {
        type: 'button',
        class: 'awmcp-btn ' + extraCls,
        onclick: onClick,
      }, [label])

      const gateBtn = btn(t('enableGate'), () => control('enable-integration', t('gateOn')), 'amber')
      const actBtns = [
        btn(t('start'), () => control('start', t('start')), 'primary'),
        btn(t('stop'), () => control('stop', t('stop'))),
        btn(t('restart'), () => control('restart', t('restart'))),
        gateBtn,
        btn(t('refresh'), () => {
          loadStatus()
          loadTools()
          loadConfigs()
        }),
      ]
      const actionCard = ctx.el('div', { class: 'awmcp-row' }, actBtns)

      // Token card
      const tokenText = ctx.el('span', { class: 'awmcp-mono', style: 'flex:1;min-width:220px' }, ['—'])
      const showBtn = btn(t('showToken'), () => {
        showToken = !showToken
        showBtn.textContent = showToken ? t('hideToken') : t('showToken')
        renderToken()
      })
      const rotateBtn = btn(t('rotate'), () => {
        if (!rotateArmed) {
          rotateArmed = true
          rotateBtn.textContent = t('rotateConfirm')
          rotateBtn.classList.add('danger')
          rotateTimer = setTimeout(() => {
            rotateArmed = false
            rotateBtn.textContent = t('rotate')
            rotateBtn.classList.remove('danger')
          }, 5000)
          return
        }
        if (rotateTimer) clearTimeout(rotateTimer)
        rotateArmed = false
        rotateBtn.textContent = t('rotate')
        rotateBtn.classList.remove('danger')
        control('rotate-token', t('rotate'))
      }, 'danger')

      const accessCard = ctx.el('div', { class: 'awmcp-card' }, [
        ctx.el('div', { class: 'awmcp-card-head' }, [
          ctx.el('div', { class: 'awmcp-card-title' }, [t('token')]),
          ctx.el('div', { class: 'awmcp-row' }, [
            btn(t('copy'), () => doCopy(status?.accessToken || '', t('token'))),
            showBtn,
            rotateBtn,
          ]),
        ]),
        ctx.el('div', { class: 'awmcp-row' }, [tokenText]),
        ctx.el('div', { class: 'awmcp-muted' }, [t('hint')]),
      ])

      function renderToken() {
        tokenText.textContent = showToken ? (status?.accessToken || '—') : maskOf(status?.accessToken)
      }

      // Client config card
      const preConfig = ctx.el('pre', { class: 'awmcp-pre' }, ['Loading…'])
      const tabDefs = [
        { id: 'json', label: t('tabJson') },
        { id: 'claude', label: t('tabClaude') },
        { id: 'codex', label: t('tabCodex') },
        { id: 'stdio', label: t('tabStdio') },
      ]
      const tabButtons = {}
      const renderConfigTab = () => {
        for (const tb of tabDefs) tabButtons[tb.id].classList.toggle('active', tb.id === activeTab)
        const c = configs?.configs
        if (!c) {
          preConfig.textContent = t('loadFail')
          return
        }
        preConfig.textContent = activeTab === 'json'
          ? c.jsonMcpHttp
          : activeTab === 'claude'
            ? c.claudeCmd
            : activeTab === 'codex'
              ? (c.codexToml || c.codexTomlInline)
              : c.stdioJson
      }
      for (const tb of tabDefs) {
        tabButtons[tb.id] = btn(tb.label, () => {
          activeTab = tb.id
          renderConfigTab()
        })
      }
      const configCard = ctx.el('div', { class: 'awmcp-card' }, [
        ctx.el('div', { class: 'awmcp-card-head' }, [
          ctx.el('div', { class: 'awmcp-card-title' }, [t('clientConfig')]),
          ctx.el('div', { class: 'awmcp-row' }, [
            btn(t('copy'), async () => {
              const okFlag = await copyText(preConfig.textContent || '')
              toast(okFlag ? t('copied') : 'Copy failed', okFlag)
            }),
          ]),
        ]),
        ctx.el('div', { class: 'awmcp-tabs' }, tabDefs.map(tb => tabButtons[tb.id])),
        preConfig,
      ])

      // Tools catalog card
      const toolCountLabel = ctx.el('span', { class: 'awmcp-muted' }, ['0 tools'])
      const searchInput = ctx.el('input', {
        type: 'search',
        class: 'awmcp-input',
        placeholder: t('searchPlaceholder'),
        oninput: (e) => {
          searchText = e.target.value || ''
          renderToolList()
        },
      })
      const groupSelect = ctx.el('select', {
        class: 'awmcp-select',
        onchange: (e) => {
          selectedGroup = e.target.value || ''
          renderToolList()
        },
      }, [ctx.el('option', { value: '' }, [t('allGroups')])])

      const toolListEl = ctx.el('div', { class: 'awmcp-tool-list' })
      const riskLabel = { read: 'read', write: 'write', destructive: 'danger', admin: 'admin' }
      function renderToolList() {
        const q = searchText.trim().toLowerCase()
        const filtered = toolsCache.filter((item) => {
          if (selectedGroup && item.group !== selectedGroup) return false
          if (!q) return true
          return item.name.toLowerCase().includes(q) || (item.description || '').toLowerCase().includes(q)
        })
        toolCountLabel.textContent = `${filtered.length} / ${toolsCache.length}`
        toolListEl.replaceChildren()
        const limit = filtered.slice(0, 300)
        for (const item of limit) {
          const bodyPre = ctx.el('pre', { class: 'awmcp-pre', style: 'max-height:200px;font-size:11px' }, [])
          const card = ctx.el('div', { class: 'awmcp-tool' }, [
            ctx.el('div', {
              class: 'awmcp-tool-h',
              onclick: () => {
                const opening = !card.classList.contains('open')
                card.classList.toggle('open', opening)
                if (opening && !bodyPre.textContent) bodyPre.textContent = JSON.stringify(item.inputSchema, null, 2)
              },
            }, [
              ctx.el('span', { class: 'awmcp-tool-name' }, [item.name]),
              ctx.el('span', { class: 'awmcp-tag' }, [item.group]),
              ctx.el('span', { class: `awmcp-tag ${item.risk === 'destructive' ? 'destructive' : item.risk === 'read' ? 'read' : 'write'}` }, [riskLabel[item.risk] || item.risk]),
              ctx.el('span', { class: 'awmcp-tool-d' }, [item.description || '']),
            ]),
            ctx.el('div', { class: 'awmcp-tool-b' }, [bodyPre]),
          ])
          toolListEl.append(card)
        }
      }

      const toolsCard = ctx.el('div', { class: 'awmcp-card' }, [
        ctx.el('div', { class: 'awmcp-card-head' }, [
          ctx.el('div', { class: 'awmcp-card-title' }, [t('toolsCatalog'), toolCountLabel]),
          ctx.el('div', { class: 'awmcp-row', style: 'flex:1;justify-content:flex-end' }, [searchInput, groupSelect]),
        ]),
        toolListEl,
      ])

      // Simulators card
      const simGrid = ctx.el('div', { class: 'awmcp-sim-grid' })
      const simCard = ctx.el('div', { class: 'awmcp-card' }, [
        ctx.el('div', { class: 'awmcp-card-title' }, [t('simCard')]),
        simGrid,
      ])

      root.append(hero, toastBox, actionCard, accessCard, configCard, toolsCard, simCard)
      el.append(root)

      function renderStatus() {
        if (!status) return
        const running = Boolean(status.running)
        svcPill.d.className = 'awmcp-dot ' + (running ? 'ok' : 'bad')
        svcPill.txt.textContent = running ? t('serviceOn') : t('serviceOff')
        const gateOn = Boolean(status.mcpEnabled)
        gatePill.d.className = 'awmcp-dot ' + (gateOn ? 'ok' : 'warn')
        gatePill.txt.textContent = gateOn ? t('gateOn') : t('gateOff')
        gateBtn.style.display = gateOn ? 'none' : ''
        urlText.textContent = status.url || '—'
        metrics.sessions.textContent = String(status.activeSessions ?? 0)
        metrics.tools.textContent = `${status.exposedTools ?? 0}/${status.totalTools ?? 0}`
        const calls = status.stats?.totalCalls ?? 0
        const okC = status.stats?.okCalls ?? 0
        metrics.calls.textContent = String(calls)
        metrics.rate.textContent = calls ? Math.round((okC / calls) * 100) + '%' : '—'
        renderToken()

        const sims = status.simulators || []
        simGrid.replaceChildren()
        if (!sims.length) {
          simGrid.append(ctx.el('div', { class: 'awmcp-muted' }, [t('simEmpty')]))
        }
        else {
          for (const s of sims) {
            const isRun = s.status === 'running'
            simGrid.append(ctx.el('div', { class: 'awmcp-sim' }, [
              ctx.el('div', { class: 'awmcp-row', style: 'justify-content:space-between' }, [
                ctx.el('span', { class: 'awmcp-mono', style: 'font-weight:700;color:#22d3ee' }, [`:${s.port}`]),
                ctx.el('span', { class: 'awmcp-tag ' + (isRun ? 'read' : '') }, [s.status + (s.attested ? ' · nonce ✓' : '')]),
              ]),
              ctx.el('div', { class: 'awmcp-muted' }, [`pid=${s.pid ?? '-'} · broker=${s.brokerPort ?? '-'} · nonce=${s.noncePrefix ?? '-'}`]),
            ]))
          }
        }
      }

      async function loadStatus() {
        try {
          const s = await ctx.fetch('/api/plugins/mcp-adapter/status')
          if (disposed) return
          if (s && s.ok === false && s.message && !s.running && s.running === undefined) {
            toast(`${t('loadFail')}: ${s.message}`, false)
            return
          }
          status = s
          renderStatus()
        }
        catch (err) {
          if (!disposed) {
            status = null
            urlText.textContent = err?.status === 403 ? t('needAdmin') : `${t('loadFail')}: ${err?.message ?? err}`
          }
        }
      }

      async function loadTools() {
        try {
          const r = await ctx.fetch('/api/plugins/mcp-adapter/tools')
          if (disposed || !r) return
          toolsCache = Array.isArray(r.tools) ? r.tools : []
          groupsCache = Array.isArray(r.groups) ? r.groups : []
          const prev = groupSelect.value
          groupSelect.replaceChildren(ctx.el('option', { value: '' }, [t('allGroups')]))
          for (const g of groupsCache) {
            if (!g.count) continue
            groupSelect.append(ctx.el('option', { value: g.id }, [`${g.label || g.id} (${g.count})`]))
          }
          groupSelect.value = prev || ''
          renderToolList()
        }
        catch { /* non-fatal */ }
      }

      async function loadConfigs() {
        try {
          const r = await ctx.fetch('/api/plugins/mcp-adapter/client-config')
          if (disposed || !r) return
          configs = r
          renderConfigTab()
        }
        catch { /* non-fatal */ }
      }

      async function control(action, label) {
        if (busy) return
        busy = true
        actBtns.forEach((b) => {
          b.disabled = true
        })
        toastBox.style.display = 'block'
        toastBox.className = 'awmcp-toast ok'
        toastBox.replaceChildren(ctx.el('span', { class: 'awmcp-spin' }), document.createTextNode(`${label}…`))
        try {
          const r = await ctx.fetch('/api/plugins/mcp-adapter/control', { method: 'POST', body: { action } })
          if (disposed) return
          toast(r?.message || label, r?.ok !== false)
          if (action === 'rotate-token' && r?.accessToken) {
            status = { ...(status || {}), accessToken: r.accessToken }
            renderToken()
          }
          await loadStatus()
          if (action === 'rotate-token' || action === 'start' || action === 'restart') await loadConfigs()
        }
        catch (err) {
          if (!disposed) toast(`${label}: ${err?.message ?? err}`, false)
        }
        finally {
          busy = false
          actBtns.forEach((b) => {
            b.disabled = false
          })
          gateBtn.style.display = status?.mcpEnabled ? 'none' : ''
        }
      }

      function doCopy(text, what) {
        if (!text) return
        void copyText(text).then(okFlag => toast(okFlag ? `${what || ''} ${t('copied')}` : 'Copy failed', okFlag))
      }

      // URL copy button on hero bar
      hero.querySelector('.awmcp-url-bar').append(btn(t('copy'), () => doCopy(status?.url || '', 'URL')))

      void loadStatus()
      void loadTools()
      void loadConfigs()
      timer = setInterval(loadStatus, 5000)

      const cleanup = () => {
        if (disposed) return
        disposed = true
        if (timer) clearInterval(timer)
        if (toastTimer) clearTimeout(toastTimer)
        if (rotateTimer) clearTimeout(rotateTimer)
        root.remove()
      }
      ctx.hooks?.on('client:destroy', cleanup)
      return cleanup
    },
  })
}
