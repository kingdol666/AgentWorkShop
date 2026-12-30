import { defineConfig } from 'vitepress'

// 中文根站点 + /en/ 英文镜像(右上角语言切换);主题/搜索/页脚按 locale 各自声明
const zhNav = [
  { text: '开始', link: '/guide/getting-started', activeMatch: '/guide/(getting-started|first-session|configuration)' },
  { text: '工作台', link: '/guide/harness-ui', activeMatch: '/guide/(harness-ui|channels-sessions|projects|memory-|multi-harness|agent-prefabs|rsi|governed-learning)' },
  { text: '产线', link: '/guide/line-integration', activeMatch: '/guide/(line-integration|daq-|dcw-|line-permissions|hitl|recipe-|tuning-history|settling)' },
  { text: '开发', items: [
    { text: 'CLI', link: '/cli/' }, { text: 'SDK', link: '/sdk/' }, { text: '插件', link: '/plugins/' },
    { text: '配置参考', link: '/guide/configuration' },
  ] },
  { text: '演示', link: '/demo' },
]
const enNav = [
  { text: 'Start', link: '/en/guide/getting-started', activeMatch: '/en/guide/(getting-started|first-session|configuration)' },
  { text: 'Workbench', link: '/en/guide/harness-ui', activeMatch: '/en/guide/(harness-ui|channels-sessions|projects|memory-|multi-harness|agent-prefabs|rsi|governed-learning)' },
  { text: 'Industrial', link: '/en/guide/line-integration', activeMatch: '/en/guide/(line-integration|daq-|dcw-|line-permissions|hitl|recipe-|tuning-history|settling)' },
  { text: 'Developers', items: [
    { text: 'CLI', link: '/en/cli/' }, { text: 'SDK', link: '/en/sdk/' }, { text: 'Plugins', link: '/en/plugins/' },
    { text: 'Configuration', link: '/en/guide/configuration' },
  ] },
  { text: 'Demo', link: '/en/demo' },
]
const zhGuide = [
  { text: '快速开始', link: '/guide/getting-started' },
  { text: '配置系统', link: '/guide/configuration' },
  { text: '六协议数采与数控', link: '/guide/daq-protocols' },
  { text: '产线集成与虚拟割接', link: '/guide/line-integration' },
  { text: '数控读写集成', link: '/guide/dcw-read-write' },
  { text: '连接协议与频道绑定', link: '/guide/connection-protocol' },
  { text: 'HITL 人机协同审批', link: '/guide/hitl' },
  { text: 'Recipe 版本管理', link: '/guide/recipe-versions' },
  { text: '多 Harness Agent 团队', link: '/guide/multi-harness' },
  { text: 'Harness 控制台', link: '/guide/harness-ui' },
  { text: 'Channel 多会话', link: '/guide/channels-sessions' },
  { text: 'AgentPrefab / Skill / MCP', link: '/guide/agent-prefabs' },
  { text: 'Project 模式与交付', link: '/guide/projects' },
  { text: 'RSI 经验演化', link: '/guide/rsi' },
  { text: '记忆知识网络', link: '/guide/memory-graph' },
  { text: '记忆生命周期', link: '/guide/memory-lifecycle' },
  { text: 'AML 自动建模', link: '/guide/aml' },
  { text: '本体与 AI 先行模型闭环', link: '/guide/ontology' },
  { text: '受治理产品经验', link: '/guide/governed-learning' },
  { text: 'IDD / RAG 插件集成', link: '/guide/idd-rag-plugins' },
  { text: '数据分析台账', link: '/guide/analysis-reports' },
  { text: '数据管理台与 EDA 工坊', link: '/guide/eda' },
  { text: '自定义 API 集成', link: '/guide/custom-api' },
  { text: '数据持久化与存储', link: '/guide/storage' },
  { text: '调参间隔与稳态检查', link: '/guide/settling' },
  { text: '调控历史与 RSI 档案', link: '/guide/tuning-history' },
  { text: '产线级权限', link: '/guide/line-permissions' },
  { text: '第一次 Agent × 产线会话', link: '/guide/first-session' },
  { text: '版本历史', link: '/guide/changelog' },
  { text: '许可协议', link: '/guide/license' },
]
const enGuide = [
  { text: 'Getting started', link: '/en/guide/getting-started' },
  { text: 'Configuration', link: '/en/guide/configuration' },
  { text: 'Six-protocol DAQ & control', link: '/en/guide/daq-protocols' },
  { text: 'Line integration & virtual cutover', link: '/en/guide/line-integration' },
  { text: 'Read-write DCW', link: '/en/guide/dcw-read-write' },
  { text: 'Connection protocol & channel binding', link: '/en/guide/connection-protocol' },
  { text: 'HITL approvals', link: '/en/guide/hitl' },
  { text: 'Recipe versioning', link: '/en/guide/recipe-versions' },
  { text: 'Multi-harness agent teams', link: '/en/guide/multi-harness' },
  { text: 'Harness console', link: '/en/guide/harness-ui' },
  { text: 'Channel sessions', link: '/en/guide/channels-sessions' },
  { text: 'AgentPrefabs / Skills / MCP', link: '/en/guide/agent-prefabs' },
  { text: 'Project mode & delivery', link: '/en/guide/projects' },
  { text: 'RSI experience evolution', link: '/en/guide/rsi' },
  { text: 'Memory knowledge graph', link: '/en/guide/memory-graph' },
  { text: 'Memory lifecycle', link: '/en/guide/memory-lifecycle' },
  { text: 'AML auto-modeling', link: '/en/guide/aml' },
  { text: 'Ontology & AI-first model loop', link: '/en/guide/ontology' },
  { text: 'Governed product experience', link: '/en/guide/governed-learning' },
  { text: 'IDD / RAG plugin integration', link: '/en/guide/idd-rag-plugins' },
  { text: 'Data-analysis ledger', link: '/en/guide/analysis-reports' },
  { text: 'Data workbench & EDA studio', link: '/en/guide/eda' },
  { text: 'Custom API integration', link: '/en/guide/custom-api' },
  { text: 'Data persistence & storage', link: '/en/guide/storage' },
  { text: 'Waiting for a process to settle', link: '/en/guide/settling' },
  { text: 'Tuning history & RSI archive', link: '/en/guide/tuning-history' },
  { text: 'Line-level permissions', link: '/en/guide/line-permissions' },
  { text: 'Your first agent × line session', link: '/en/guide/first-session' },
  { text: 'Version history', link: '/en/guide/changelog' },
  { text: 'License', link: '/en/guide/license' },
]
const guideSections = [
  { zh: '快速开始', en: 'Get started', pages: ['getting-started', 'first-session', 'configuration'] },
  { zh: 'Agent 工作台', en: 'Agent Workbench', pages: ['harness-ui', 'channels-sessions', 'multi-harness', 'projects', 'agent-prefabs', 'memory-lifecycle', 'memory-graph', 'rsi', 'governed-learning', 'idd-rag-plugins'] },
  { zh: '产线运营', en: 'Industrial operations', pages: ['line-integration', 'daq-protocols', 'dcw-read-write', 'connection-protocol', 'line-permissions', 'hitl', 'recipe-versions', 'settling', 'tuning-history'] },
  { zh: '数据与建模', en: 'Data and modeling', pages: ['eda', 'custom-api', 'storage', 'analysis-reports', 'aml', 'ontology'] },
  { zh: '版本与许可', en: 'Releases and license', pages: ['changelog', 'license'] },
]

function groupGuide(language: 'zh' | 'en', entries: typeof zhGuide) {
  return guideSections.map(section => ({
    text: section[language],
    collapsed: false,
    items: section.pages.map((page) => {
      const link = `${language === 'en' ? '/en/' : '/'}guide/${page}`
      const entry = entries.find(item => item.link === link)
      if (!entry) throw new Error(`Missing guide sidebar entry: ${link}`)
      return entry
    }),
  }))
}

const zhSdk = [
  { text: '总览与获取', link: '/sdk/' },
  { text: '平台 REST 客户端', link: '/sdk/api-client' },
  { text: '插件上下文 ctx', link: '/sdk/context' },
  { text: '生命周期事件', link: '/sdk/lifecycle' },
  { text: '浏览器端 SDK', link: '/sdk/client' },
  { text: '完整指南(单页)', link: '/sdk/guide' },
]
const enSdk = [
  { text: 'Overview', link: '/en/sdk/' },
  { text: 'Platform REST client', link: '/en/sdk/api-client' },
  { text: 'Plugin context (ctx)', link: '/en/sdk/context' },
  { text: 'Lifecycle events', link: '/en/sdk/lifecycle' },
  { text: 'Browser-side SDK', link: '/en/sdk/client' },
  { text: 'Full guide (single page)', link: '/en/sdk/guide' },
]
const zhPlugins = [
  { text: '插件指南', link: '/plugins/' },
  { text: '生命周期详解', link: '/plugins/lifecycle' },
  { text: '真实案例 line-sentinel', link: '/plugins/example' },
  { text: '完整指南(单页)', link: '/plugins/guide' },
]
const enPlugins = [
  { text: 'Plugin guide', link: '/en/plugins/' },
  { text: 'Lifecycle', link: '/en/plugins/lifecycle' },
  { text: 'Real example: line-sentinel', link: '/en/plugins/example' },
  { text: 'Full guide (single page)', link: '/en/plugins/guide' },
]

export default defineConfig({
  title: 'AgentWorkShop',
  description: '开源多智能体工作台：从会话和任务到受治理的产线作业',
  // GitHub Pages 项目页路径(https://kingdol666.github.io/AgentWorkShop/)
  base: '/AgentWorkShop/',
  head: [['link', { rel: 'icon', type: 'image/svg+xml', href: '/AgentWorkShop/favicon.svg' }]],
  appearance: true,
  markdown: { theme: { light: 'github-light-default', dark: 'github-dark-default' } },
  lastUpdated: true,
  // 死链在构建期直接失败:双 base 前缀、错锚点不允许静默上线(2026-10-18 起)
  ignoreDeadLinks: false,
  locales: {
    root: {
      label: '简体中文',
      lang: 'zh-CN',
      themeConfig: {
        nav: zhNav,
        sidebar: {
          '/guide/': groupGuide('zh', zhGuide),
          '/sdk/': [{ text: 'SDK(客户端与扩展基座)', items: zhSdk }],
          '/plugins/': [{ text: '插件开发', items: zhPlugins }],
          '/cli/': [{ text: 'CLI', items: [{ text: 'aw 指令手册', link: '/cli/' }] }],
        },
        search: { provider: 'local', options: { translations: { button: { buttonText: '搜索文档' } } } },
        outline: { level: [2, 3], label: '本页目录' },
        docFooter: { prev: '上一页', next: '下一页' },
        lastUpdated: { text: '最后更新' },
        returnToTopLabel: '回到顶部',
        footer: {
          message: '依据 <a href="/AgentWorkShop/guide/license" style="color:inherit">Apache License 2.0</a> 发布 · 允许商用与生产部署',
          copyright: 'Copyright © 2026 kingdol (kingdol666)',
        },
      },
    },
    en: {
      label: 'English',
      lang: 'en-US',
      link: '/en/',
      description: 'Agent teams × production lines × digital twins — configuration-driven, SDK-extensible, plugin-enhanced',
      themeConfig: {
        nav: enNav,
        sidebar: {
          '/en/guide/': groupGuide('en', enGuide),
          '/en/sdk/': [{ text: 'SDK (client & extension base)', items: enSdk }],
          '/en/plugins/': [{ text: 'Plugin development', items: enPlugins }],
          '/en/cli/': [{ text: 'CLI', items: [{ text: 'aw command manual', link: '/en/cli/' }] }],
        },
        search: { provider: 'local' },
        outline: { level: [2, 3], label: 'On this page' },
        docFooter: { prev: 'Previous', next: 'Next' },
        lastUpdated: { text: 'Last updated' },
        returnToTopLabel: 'Back to top',
        footer: {
          message: 'Licensed under the <a href="/AgentWorkShop/en/guide/license" style="color:inherit">Apache License 2.0</a> · Commercial and production use permitted',
          copyright: 'Copyright © 2026 kingdol (kingdol666)',
        },
      },
    },
  },
  themeConfig: {
    siteTitle: 'AgentWorkShop',
    logo: '/favicon.svg',
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: 'https://github.com/kingdol666/AgentWorkShop' }],
  },
})
