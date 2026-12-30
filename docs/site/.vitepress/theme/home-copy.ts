interface ReleaseEntry {
  version: string
  date: string
  title: string
  points: string[]
}

interface EvidenceLink {
  title: string
  href: string
}

interface Copy {
  category: string
  intro: string
  start: string
  workbench: string
  firstRun: string
  heroAlt: string
  heroCaption: string
  watch: string
  versionLink: string
  example: string
  replay: string
  readOnly: string
  flowLabel: string
  flow: string[]
  console: string
  message: string
  task: string
  cases: Record<'task' | 'message', { request: string, source: string, label: string, value: string, unit: string, result: string, boundary: string }>
  workflows: string
  workspacePath: string[]
  workspaceNote: string
  workflowIntro: string
  routes: { mark: string, title: string, detail: string, link: string, action: string }[]
  captureAlt: string
  captureLink: string
  captureCaption: string
  docTitle: string
  docIntro: string
  docs: { title: string, detail: string, link: string }[]
  reference: string
  references: { title: string, link: string }[]
  releaseTitle: string
  releases: ReleaseEntry[]
  releasePrinciples: { title: string, detail: string }[]
  distribution: string
  releaseNotes: string
  releaseAssets: string
  evidenceTitle: string
  evidenceLatest: string
  evidenceLinks: EvidenceLink[]
  evidenceContext: string
  filmTitle: string
  filmIntro: string
  filmIndex: string
  filmLabel: string
}

const zh: Copy = {
  category: '开源多智能体工作台',
  intro: '在自己的环境里运行 Agent 团队。从会话中提问，把明确的交付派成任务；接入产线后，按授权读取遥测、提出变更并核验回读。',
  start: '快速开始',
  workbench: '了解工作台',
  firstRun: '首次对话可用 mock 引擎，无需模型凭据、Docker 或设备。',
  heroAlt: 'AgentWorkShop 0.38.2 桌面端工作台：左侧为频道与会话，中间是 Agent 回复与工具调用过程，右侧为打开的文件',
  heroCaption: 'v0.38.2 桌面端实机截图：非产线工作区里由 Agent 完成的小游戏开发会话。',
  watch: '观看产品演示',
  versionLink: '源码版本与发布资产',
  example: '模拟产线 · 验收记录',
  replay: '交互回放',
  readOnly: '只读巡检',
  flowLabel: '作业流程',
  flow: ['现场遥测', '会话工作台', '结果与证据'],
  console: '作业时间线',
  message: '消息模式',
  task: '任务模式',
  cases: {
    task: {
      request: '读取模拟阀门的位置，保留回读结果。',
      source: '独立 Modbus 读数一致',
      label: '阀位回读',
      value: '37',
      unit: '%',
      result: '任务完成',
      boundary: '已核验读数；没有下发控制写入。',
    },
    message: {
      request: '巡检最近一段温度趋势。',
      source: '读取 120 个温度样本',
      label: '巡检报告温度',
      value: '48.7',
      unit: '°C',
      result: '回复完成',
      boundary: '由会话 Leader 回复；没有创建任务。',
    },
  },
  workflows: '从工作区进入会话',
  workspacePath: ['工作流工作区', '频道', '会话'],
  workspaceNote: '在选中的频道内，侧栏把绑定到同一个已登记工作目录的会话归在一起。需要更早的会话时，点击「加载更多会话」，列表会追加下一页。',
  workflowIntro: '工作区组织频道，频道定义团队与权限，会话隔离执行与私有记忆。',
  routes: [
    { mark: '01', title: '创建会话', detail: '在频道中分开工作上下文与私有记忆，保留可共享的团队知识。', link: '/guide/channels-sessions', action: '使用会话工作台' },
    { mark: '02', title: '跟踪交付', detail: '用任务模式指派明确的工作；需要依赖、评审和交付物时，使用 Project。', link: '/guide/projects', action: '组织 Project 交付' },
    { mark: '03', title: '接入产线', detail: '读取设备数据，依据节点权限与审批策略治理变更，区分传输确认和设备回读。', link: '/guide/line-integration', action: '配置产线集成' },
  ],
  captureAlt: '真实工作台：OpenPLC 产线频道会话——左侧频道与会话，中间工作区文件树，右侧任务线与主管的下发验收结论',
  captureLink: '参阅工作台操作指南',
  captureCaption: 'v0.38.2 桌面端实机截图：OpenPLC 产线频道会话，任务线含本轮单参数实体 trial（judge keep → 配方 v4）。',
  docTitle: '按工作场景查文档',
  docIntro: '把常用入口和技术参考分开；已有的指南地址不变。',
  docs: [
    { title: '安装与首次启动', detail: '运行要求、离线包与第一次作业', link: '/guide/getting-started' },
    { title: '记忆与知识', detail: '私有记忆、团队知识整理与经验范围', link: '/guide/memory-lifecycle' },
    { title: '审批与读写', detail: 'HITL、控制策略、设备回读与留痕', link: '/guide/hitl' },
    { title: '调控历史', detail: '按工况查阅档案、独立回读与人工备注', link: '/guide/tuning-history' },
    { title: '自定义 API 集成', detail: 'Postman 式接口：固定参数与 Agent 参数分离、连通测试', link: '/guide/custom-api' },
    { title: '数据持久化与存储', detail: '每类数据落在哪里、重启后如何恢复、归档与清理', link: '/guide/storage' },
    { title: '数据分析与建模', detail: 'EDA、AML 与本体能力', link: '/guide/eda' },
  ],
  reference: '开发参考',
  references: [
    { title: 'CLI', link: '/cli/' },
    { title: 'SDK', link: '/sdk/' },
    { title: '插件', link: '/plugins/' },
  ],
  releaseTitle: '源码更新与安装包',
  releases: [
    {
      version: 'v0.39.10',
      date: '2026-12-30',
      title: '调节间隔与稳态检查',
      points: [
        '按产线设置调节间隔，检查末段漂移。',
        '上轮未复盘、数据缺失或波动超限时暂停试调。',
      ],
    },
    {
      version: 'v0.39.7',
      date: '2026-12-30',
      title: '记忆中心首次加载',
      points: [
        '浏览记忆列表时，服务端跳过图谱依赖，减少首次访问对采集的影响。',
        '打开知识网络时，浏览器按需加载图表。',
      ],
    },
    {
      version: 'v0.39.6',
      date: '2026-12-30',
      title: '调参经验复核与桌面升级',
      points: [
        '从产线导航打开调控历史。复用参数前，核对工况、独立回读与效果证据。',
        '查阅无 Docker 桌面升级清单，检查采集恢复和项目插件。',
      ],
    },
    {
      version: 'v0.39.5',
      date: '2026-12-29',
      title: '无 Docker 运行与采集恢复',
      points: [
        '桌面版内置采集队列、时序库和文件存储。自动回退后，重启沿用原库。',
        '分别查看传输和写库丢弃，识别最新读数。桌面更新在独立目录准备新版本。',
      ],
    },
    {
      version: 'v0.39.4',
      date: '2026-12-29',
      title: '工作区对话与工业巡检',
      points: [
        '直接进入对话，随时切换到文件协作。工具失败或缺少结果时，界面会明确标注。',
        '新建频道时绑定产线，查看测点数据是否过期。升级后请刷新 MCP 工具列表。',
      ],
    },
    {
      version: 'v0.39.3',
      date: '2026-12-29',
      title: '会话任务派发与产线数据隔离',
      points: [
        '用模拟团队派发复杂任务，在同一会话查看子任务、交付物和每轮循环。',
        '切线或换批时拦截迟到读数。图像和向量历史按当前产线筛选，最新帧排在前面。',
      ],
    },
    {
      version: 'v0.39.2',
      date: '2026-12-29',
      title: '内置 MCP 适配插件与采集调度/模拟器修复',
      points: [
        '内置 mcp-adapter 自启 Streamable HTTP MCP 服务（297 工具与 stdio 同源），支持外部 Agent harness 控制 Agent 与产线节点配置；9 个内置 skills 适配纯 MCP 驱动。',
        '共享链路扫描轮转与最长等待优先、实时读数迟到覆盖保护；Modbus RTU 分片写与断链恢复修复。',
      ],
    },
    {
      version: 'v0.39.1',
      date: '2026-12-29',
      title: 'R72 真实场景闭环优化验收与桌面 CUA 作业',
      points: [
        '真实 OpenPLC 寄存器节点与配方开跑 3/3 回读；两轮真实模型受治理试验（冷启动查史 → Z3 216→218 keep；查史/记忆学习 + 非空 historyRefs → 218→219 uncertain）；人工裁决固化 v2 并整批 3/3 独立回读。',
        '调控档案、查询回执与跨会话语义记忆执行中可检索；HITL 经桌面端 Computer Use 批准/拒绝。仅软件控制器在环/SIL 证据。',
      ],
    },
    {
      version: 'v0.39.0',
      date: '2026-12-29',
      title: 'R70 调控历史、RSI v3 与统一工业工作台',
      points: [
        '按工况浏览调控档案、独立回读和人工备注；Agent 在可信作用域只读查史，恢复须人工确认。',
        '统一工业工作台导航、明暗主题、响应式布局、流式会话与写入回执来源，明确区分回读/回显/传输确认/未知。',
      ],
    },
    {
      version: 'v0.38.3',
      date: '2026-12-28',
      title: '先归档再清理 · 入库计数按真实插入行',
      points: [
        '保留期清理前先把完整 UTC 日归档为 gzip JSONL（含迟到行增量块），归档失败保留源数据；设置页的存储路径写入即生效。',
        '累计入库量按时序库真实插入行数递增，队列重投的重复样本不再让计数虚高；仪表盘量规并排显示「+N 本次运行」。',
      ],
    },
    {
      version: 'v0.38.2',
      date: '2026-12-28',
      title: '数采样本统计持久化',
      points: [
        '仪表盘「累计采集样本」与数采控制卡「入库」读取时序库真实行数，重启后保持。',
        '本次运行入库量单独保留，数采管线漏斗三根柱同为本次运行口径。',
      ],
    },
    {
      version: 'v0.38.1',
      date: '2026-12-28',
      title: '断线续跑任务收口修复',
      points: [
        '预算已到期的续跑任务不再滞留「执行中」，按失败收口并记录原因，可延长预算后重派。',
      ],
    },
  ],
  releasePrinciples: [
    { title: '治理双闸门', detail: '频道/产线 controlMode 与绑定 mode 叠加生效，产线 manual 优先于绑定 auto；切 auto 必须显式 confirm:true。' },
    { title: '验收边界', detail: 'v0.39.1 R72 在真实 OpenPLC + PlantSim SIL 上完成闭环优化/历史记录/Agent 学习全链；统计 underpowered/uncertain 如实记录，桌面重启待批 HITL 为 fail-closed 清账边界；Mimosa 未执行，且非物理 HIL/生产准入。' },
  ],
  distribution: '当前源码为 v0.39.10。安装时以 GitHub 发布页列出的资产与校验清单为准。npm 的版本可能与 GitHub 不同。',
  releaseNotes: '阅读更新日志',
  releaseAssets: '查看 GitHub 最新发布',
  evidenceTitle: '验收记录与回放',
  evidenceLatest: 'v0.39.1 R72 在真实 OpenPLC Runtime v4.4.1 + PlantSim SIL 上完成两轮真实模型闭环试验（第 2 轮携带非空 historyRefs）、人工裁决固化 v2 与整批 3/3 独立回读；调控档案/回执/7 条语义记忆可检索，HITL 经桌面 Computer Use 完成。',
  evidenceLinks: [
    { title: '阅读 R72 真实场景闭环优化实机验收报告', href: 'https://github.com/kingdol666/AgentWorkShop/blob/main/evidence/2026-12-29-r72-full-scenario/REPORT.md' },
    { title: '阅读 v0.39.0 最终验收报告', href: 'https://github.com/kingdol666/AgentWorkShop/blob/main/evidence/2026-12-29-r70-final-acceptance/REPORT.md' },
    { title: '阅读 R70 隔离 SIL 作业记录', href: 'https://github.com/kingdol666/AgentWorkShop/blob/main/evidence/2026-12-28-r70-acceptance/REPORT.md' },
    { title: '阅读 R70 Windows 候选验证记录', href: 'https://github.com/kingdol666/AgentWorkShop/blob/main/evidence/2026-12-28-r70-desktop-acceptance/REPORT.md' },
    { title: '阅读 v0.38.2 持久化与全链路验收报告', href: 'https://github.com/kingdol666/AgentWorkShop/blob/main/evidence/2026-12-28-r68-persistence-acceptance/REPORT.md' },
    { title: '阅读 v0.26.0 验收报告（下方回放的来源）', href: 'https://github.com/kingdol666/AgentWorkShop/blob/d5bae1814e58b94438f59b3ee46985c6501eabed/evidence/2026-12-03-session-flatness-release/REPORT.md' },
  ],
  evidenceContext: '回放取自 v0.26.0 的只读巡检：未写入设备，未用真实 harness 审批单验收，也未取得完整安全审计结论。',
  filmTitle: '90 秒看作业流程',
  filmIntro: '历史录制：v0.20.1 桌面应用在隔离模拟产线上完成取数、统计与交付。影片不代表当前界面或物理设备验收。',
  filmIndex: '查看分镜与字幕',
  filmLabel: 'AgentWorkShop 历史系统片，中文字幕',
}

const en: Copy = {
  category: 'Open-source agent workbench',
  intro: 'Run agent teams in your own environment. Ask in a session, assign work as a task, or connect a line to read telemetry, propose changes and verify readback under policy.',
  start: 'Quick start',
  workbench: 'Explore the Workbench',
  firstRun: 'Start with the mock engine. No model credentials, Docker, or devices required.',
  heroAlt: 'AgentWorkShop 0.38.2 desktop workbench: Channels and sessions on the left, an agent reply with its tool calls in the middle, and an open file on the right',
  heroCaption: 'Live capture from the v0.38.2 desktop app: a non-line workspace session where an agent builds a small game.',
  watch: 'Watch the demo',
  versionLink: 'Source version and downloads',
  example: 'Simulated line · Acceptance record',
  replay: 'Interactive replay',
  readOnly: 'Read-only inspection',
  flowLabel: 'Workflow',
  flow: ['Field telemetry', 'Session workspace', 'Result and evidence'],
  console: 'Work timeline',
  message: 'Message mode',
  task: 'Task mode',
  cases: {
    task: {
      request: 'Read the position of the simulated valve and keep the result.',
      source: 'Independent Modbus read matched',
      label: 'Valve position',
      value: '37',
      unit: '%',
      result: 'Task completed',
      boundary: 'Reading verified. No control write issued.',
    },
    message: {
      request: 'Inspect the recent temperature trend.',
      source: 'Read 120 temperature samples',
      label: 'Reported temperature',
      value: '48.7',
      unit: '°C',
      result: 'Reply completed',
      boundary: 'The session Leader replied. No task was created.',
    },
  },
  workflows: 'Find your work in a session',
  workspacePath: ['Workflow Workspace', 'Channel', 'Session'],
  workspaceNote: 'Within the selected Channel, the sidebar groups sessions by registered working directory. Select “Load more sessions” to append another page.',
  workflowIntro: 'A Workspace organizes Channels. A Channel defines the team and its authority. A Session keeps execution and private memory separate.',
  routes: [
    { mark: '01', title: 'Create a session', detail: 'Keep work context and private memory separate while sharing team knowledge in the Channel.', link: '/guide/channels-sessions', action: 'Use the session workbench' },
    { mark: '02', title: 'Track a deliverable', detail: 'Assign explicit work in task mode. Use Projects when you need dependencies, reviews and artifacts.', link: '/guide/projects', action: 'Organize a Project' },
    { mark: '03', title: 'Connect a line', detail: 'Read telemetry, govern changes by scope and approval policy, and distinguish an acknowledgement from device readback.', link: '/guide/line-integration', action: 'Set up line integration' },
  ],
  captureAlt: 'Live workbench: an OpenPLC line channel session — channel and session rail on the left, workspace file tree in the middle, task lines and the lead’s dispatch acceptance note on the right',
  captureLink: 'Read the Workbench guide',
  captureCaption: 'Live capture from the v0.38.2 desktop app: the OpenPLC line channel session, with the task line of this round’s single-parameter physical trial (judge keep → recipe v4).',
  docTitle: 'Documentation by workflow',
  docIntro: 'Find the user guides or go straight to the developer reference.',
  docs: [
    { title: 'Install and run', detail: 'Requirements, offline package and first run', link: '/guide/getting-started' },
    { title: 'Memory and knowledge', detail: 'Private memory, team curation and experience scope', link: '/guide/memory-lifecycle' },
    { title: 'Approvals and device I/O', detail: 'HITL, control policies, device readback and audit', link: '/guide/hitl' },
    { title: 'Tuning history', detail: 'Records by operating condition, independent readbacks, and operator notes', link: '/guide/tuning-history' },
    { title: 'Custom API integration', detail: 'Postman-style interface: fixed vs agent params, connectivity test', link: '/guide/custom-api' },
    { title: 'Data persistence and storage', detail: 'Where each kind of data lives, restart recovery, archive and cleanup', link: '/guide/storage' },
    { title: 'Data analysis and models', detail: 'EDA, AML and ontology', link: '/guide/eda' },
  ],
  reference: 'Developer reference',
  references: [
    { title: 'CLI', link: '/cli/' },
    { title: 'SDK', link: '/sdk/' },
    { title: 'Plugins', link: '/plugins/' },
  ],
  releaseTitle: 'Source changes and downloads',
  releases: [
    {
      version: 'v0.39.10',
      date: '2026-12-30',
      title: 'Settling time and trial review',
      points: [
        'Set a minimum wait and check signal drift per line.',
        'Pause trials on missing data, instability or an outstanding verdict.',
      ],
    },
    {
      version: 'v0.39.7',
      date: '2026-12-30',
      title: 'Memory Center startup',
      points: [
        'The server skips chart modules when rendering the list, reducing the risk of sampling delays.',
        'Your browser loads the chart when you open the memory graph.',
      ],
    },
    {
      version: 'v0.39.6',
      date: '2026-12-30',
      title: 'Tuning evidence and desktop upgrades',
      points: [
        'Open Tuning history from Industrial operations to check conditions, readback and effects before reusing a setting.',
        'Use the Docker-free desktop upgrade checklist to verify sampling and project plugins.',
      ],
    },
    {
      version: 'v0.39.5',
      date: '2026-12-29',
      title: 'Docker-free operation and recovery',
      points: [
        'Use built-in storage and queues on desktop. Local fallback survives a restart.',
        'Check transport and storage drops separately. Desktop updates stage in a separate directory.',
      ],
    },
    {
      version: 'v0.39.4',
      date: '2026-12-29',
      title: 'Conversations and line monitoring',
      points: [
        'Start in Chat or switch to Files & IDE. Failed and unconfirmed tools have distinct states.',
        'Link a line at channel creation and check sample freshness. Refresh MCP tools after upgrading.',
      ],
    },
    {
      version: 'v0.39.3',
      date: '2026-12-29',
      title: 'Session tasks and production data isolation',
      points: [
        'Run a complex task with a mock team and inspect its subtasks, deliverables and loop iterations in one session.',
        'Late readings stay out of the next batch. Image and vector history shows the current line’s newest frames first.',
      ],
    },
    {
      version: 'v0.39.2',
      date: '2026-12-29',
      title: 'Built-in MCP adapter plugin and DAQ/simulator fixes',
      points: [
        'Built-in mcp-adapter starts a Streamable HTTP MCP server (297 shared tools) for external agent harnesses; all 9 skills are MCP-first.',
        'Rotating longest-waiting DAQ scheduling and stale-snapshot protection; RTU fragmented-write and reconnect fixes.',
      ],
    },
    {
      version: 'v0.39.1',
      date: '2026-12-29',
      title: 'R72 real-scenario closed-loop acceptance and desktop CUA operations',
      points: [
        'Real OpenPLC register nodes and recipe start with 3/3 readback; two governed real-model trials (cold-start history → Z3 216→218 keep; history/memory learning with non-empty historyRefs → 218→219 uncertain); operator-adjudicated v2 update and full-batch 3/3 independent readback.',
        'Tuning records, lookup receipts and cross-session semantic memories retrievable during execution; HITL approved/rejected via desktop Computer Use. SIL/software-controller evidence only.',
      ],
    },
    {
      version: 'v0.39.0',
      date: '2026-12-29',
      title: 'R70 tuning history, RSI v3 and unified industrial workbench',
      points: [
        'Browse tuning records, independent readbacks, and operator notes by condition; agents query history within trusted scope and recovery needs operator confirmation.',
        'Unified workbench navigation, dark/light themes, responsive layout, streaming session recovery, and write receipt provenance separating readback/echo/transport/unknown.',
      ],
    },
    {
      version: 'v0.38.3',
      date: '2026-12-28',
      title: 'Archive before the retention sweep · inserted-row sample totals',
      points: [
        'Before the retention sweep deletes expired samples, complete UTC days are archived as gzip JSONL (with .late blocks for late rows); a failed archive keeps the source data. The storage data path from Settings now takes effect.',
        'The cumulative stored count increments by the rows actually inserted, so redelivered duplicate samples no longer inflate it; the dashboard gauge shows “+N this run” beside the persisted total.',
      ],
    },
    {
      version: 'v0.38.2',
      date: '2026-12-28',
      title: 'DAQ sample statistics persistence',
      points: [
        'The dashboard cumulative-samples KPI and the DAQ control-card stored counter read real persisted rows from the time-series DB and survive restarts.',
        'The per-run stored count is kept separately, so all three pipeline funnel bars share the this-run basis.',
      ],
    },
    {
      version: 'v0.38.1',
      date: '2026-12-28',
      title: 'Resumed-task settlement fix',
      points: [
        'A resumed task whose root budget already expired no longer stays “working”: it settles as failed with the reason recorded and can be re-dispatched after extending the budget.',
      ],
    },
    {
      version: 'v0.38.0',
      date: '2026-12-27',
      title: 'Postman-style custom API interface',
      points: [
        'Fixed params are separated from agent params; POST/GET with JSON/form/multipart bodies.',
        'The connectivity test shows the request and response; fixes a lead task-turn dispatch rejection and long-memory truncation.',
      ],
    },
  ],
  releasePrinciples: [
    { title: 'Dual governance gates', detail: 'Channel/line controlMode composes with per-binding mode; line manual outranks binding auto. Switching to auto requires explicit confirm:true.' },
    { title: 'Acceptance boundary', detail: 'v0.39.1 R72 completed the closed-loop optimization / tuning-history / agent-learning chain on real OpenPLC + PlantSim SIL; statistical underpowered/uncertain results are reported honestly, pending-HITL restart fail-closed cleanup is documented, Mimosa is not run, and this is not physical HIL or production admission.' },
  ],
  distribution: 'The current source version is v0.39.10. Check GitHub for available assets and checksums. npm may offer a different version.',
  releaseNotes: 'Read the changelog',
  releaseAssets: 'Latest GitHub release',
  evidenceTitle: 'Acceptance records and replay',
  evidenceLatest: 'v0.39.1 R72 completed two governed real-model trials on real OpenPLC Runtime v4.4.1 + PlantSim SIL (round 2 carried non-empty historyRefs), an operator-adjudicated v2 update and full-batch 3/3 independent readback; tuning records/receipts/7 semantic memories were retrievable and HITL ran via desktop Computer Use.',
  evidenceLinks: [
    { title: 'Read the R72 real-scenario closed-loop acceptance report', href: 'https://github.com/kingdol666/AgentWorkShop/blob/main/evidence/2026-12-29-r72-full-scenario/REPORT.md' },
    { title: 'Read the v0.39.0 final acceptance report', href: 'https://github.com/kingdol666/AgentWorkShop/blob/main/evidence/2026-12-29-r70-final-acceptance/REPORT.md' },
    { title: 'Read the R70 isolated SIL report', href: 'https://github.com/kingdol666/AgentWorkShop/blob/main/evidence/2026-12-28-r70-acceptance/REPORT.md' },
    { title: 'Read the R70 Windows candidate report', href: 'https://github.com/kingdol666/AgentWorkShop/blob/main/evidence/2026-12-28-r70-desktop-acceptance/REPORT.md' },
    { title: 'Read the v0.38.2 persistence and full-chain acceptance report', href: 'https://github.com/kingdol666/AgentWorkShop/blob/main/evidence/2026-12-28-r68-persistence-acceptance/REPORT.md' },
    { title: 'Read the v0.26.0 acceptance report (source of the replay below)', href: 'https://github.com/kingdol666/AgentWorkShop/blob/d5bae1814e58b94438f59b3ee46985c6501eabed/evidence/2026-12-03-session-flatness-release/REPORT.md' },
  ],
  evidenceContext: 'The replay is a read-only inspection from v0.26.0: it issued no control writes, did not exercise a live harness approval, and did not produce a complete security audit conclusion.',
  filmTitle: 'A workflow in 90 seconds',
  filmIntro: 'A historical recording: the v0.20.1 desktop app reads telemetry, computes statistics and delivers a report on an isolated simulated line. It does not depict the current UI or verify physical equipment.',
  filmIndex: 'Read the scene index and captions',
  filmLabel: 'Historical AgentWorkShop film with Chinese captions',
}

export const homeCopy = { zh, en }
