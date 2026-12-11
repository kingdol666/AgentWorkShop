# 会话工作台与项目文件 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把已有 Agent 工作台升级为三栏项目工作台，让会话、执行过程和实际项目文件在同一个工作区内闭环。

**Architecture:** 复用现有工作台、会话、权限和 Harness 装配；逻辑 workspace 负责导航，工作目录由服务端按会话管理，文件 API 与 Harness 共用目录映射。设置页按可用能力分组；桌面系统目录选择和 Git 工作树独立实施，不绕过 Web 权限。

**Tech Stack:** Nuxt 4、Vue 3、Nitro、SQLite、Node.js、Electron、现有 UI tokens 和 i18n。

**Spec:** 本文的「产品规格」章节与用户提供的 ZCode 主界面/设置页截图。

## 产品规格

- 左栏：顶部新会话、搜索和功能入口；下方按逻辑工作区 / 项目目录分组的授权会话，模板作为筛选/来源而非权限边界。支持当前会话、状态、置顶、归档和分页；默认不渲染无权会话。中栏保留对话、任务及活动流和审批，用会话上下文统一定位。右栏可折叠，用文件与检查器两种视图；桌面三栏可调，窄屏抽屉或独立视图。沿用现有深浅主题与紧凑控件。
- 目录：每个受支持的会话实例有稳定的项目根，同会话多 Agent 共用根，同模板不同会话默认不同根，频道原有路径不等于会话路径。已有会话不静默移动数据；仅通过显式迁移或只读导入进入新目录。恢复、重建和模型切换不应改变目录。Web 只能使用授权的受管目录；桌面打开本机目录由用户主动选择、进程侧校验。
- 文件：目录按需列出，文本预览与保存，安全图片/PDF 等只读预览按能力上线。变更视图从可信文件引用定位，对比保存版本；不把消息里的字符串当作主机路径。状态需区分未选会话、无权限、空目录、不支持预览、保存冲突和离线。
- 设置：返回当前工作台、搜索、分组导航、深链；将已实现的外观、运行时、Agent Prefab、Skill、MCP、归档和桌面功能归位。对未实现的浏览器/设备控制、跨设备数据同步和公开分享不展示假开关。

## Global Constraints

- 不接管已经运行的共享服务，不提交、推送或发布；不覆盖工作树中无关的用户修改。
- 所有文件服务使用已验证的频道与 session 归属；文件读取权限独立于可公开的对话可见性。保存需显式编辑权限；归档/关闭的受管目录只读。
- 只接收相对路径；拒绝跨根、符号链接/junction、特殊文件及未经允许的敏感文件；列表/预览有上限。`cwd` 不等于 OS 沙箱；不为共享 Web 扩大 Agent 权限。
- 编辑采用版本比较，冲突不覆盖；未保存文本不跨会话；切换和重连隔离迟到响应。删除需就地确认，归档不删文件。

## 当前能力与差距

| 维度 | 当前已有 | 生产缺口 |
|---|---|---|
| 前端 | `w/[wsId].vue` 已有三栏、宽度持久化、多视图；`RightPane.vue` 有检查器；设置有键盘 Tab 和面板懒挂载 | 以项目/文件为中心的右栏；跨频道会话聚合和目录分组；设置分组、搜索与可返回深链；编辑冲突与未保存状态 |
| 业务 | Workspace 挂载频道；会话克隆、持久化、归档；`runtime-wiring.ts` 集中装配；已有 Skill/MCP/Prefab/HITL | Workspace 无目录字段，克隆从频道注入 cwd；缺独立文件授权、版本与审计、目录迁移、配额和恢复 |
| 交互 | 会话 REST、WS、Slash、附件、事件流已有 | 统一 `{channelId, sessionId, relativePath}` 文件引用；文件变更/重连补偿；上传配额回收；正式安装产物验证 |
| 配置对照 | 截图中的外观、运行时/模型相关配置、插件、MCP、技能、归档已有可复用面；项目、计划任务、记忆已有单独入口 | 快捷键自定义、个人偏好、安全工具策略可增量做；浏览器/电脑/远程设备控制、同步、共享和 Git worktree 各自需要独立授权与生命周期，不能仅复制标签 |

## Review Focus

1. 同模板两个会话写同名文件、重启后不串目录：任务 1、7。
2. 频道可见非成员不得打开文件；关闭/归档后不得保存：任务 2、7。
3. Agent 修改后用户保存旧版本不会覆盖：任务 3。
4. A 会话的请求完成晚于 B 会话打开，不能填入 B 的编辑器：任务 4。
5. 设置过滤、快速切换与旧 `/settings?tab=skills` 深链可用，Web 不泄露桌面入口：任务 5。

## 实施任务

### 1. 会话目录与运行时

**Files:** 新建 `server/services/workshop/sessions/work-directory.ts`；修改 `server/services/workshop/runtime/manager/runtime-wiring.ts`；测试 `tests/session-work-directory.test.ts`、`tests/session-runtime-wiring.test.ts`。

- [ ] 测试：稳定映射、跨会话不同、同会话复用、关闭后恢复、目录创建错误不回退到频道 cwd。
- [ ] 实现 `resolveSessionWorkDirectory(dataDir, channelId, sessionId)` 与幂等 provision；候选采用明确的持久化目录模式（受管 / 旧频道），创建路径包括手工、自动首轮、计划及项目办公室各自核对。对已经存在的工作目录只做用户批准的迁移，不复制整个宿主目录。
- [ ] 用同一目录解析在 `wireMember` 消费受管会话路径；基础成员、旧会话及特殊项目办公入口单独验证。不用前端传入 cwd，不启用任意 cwd 权限环境变量。

### 2. 只读文件服务

**Files:** `server/services/workshop/sessions/work-directory.ts`；在 `server/api/workshop/channels/[id]/sessions/[sid]/workspace/` 新增路由；文件 API 契约测试。

- [ ] `GET .../workspace/entries?path=<relative>` 返回 `{ path, entries, truncated }`，每项为 `{ name, path, kind }`，仅列当前目录；`GET .../workspace/file?path=...` 返回 `{ path, content, revision }`，只读有界 UTF-8 文本。
- [ ] 先鉴权并确认 session 归属，再解析目录和读取；不返回服务器绝对路径。不把归档读操作变成隐式写盘。
- [ ] 验证有权读取与不授权、不可预览、根目录文件名边界、链接/非普通文件拒绝、宽目录上限。在主机文件路径不能提供可靠隔离时，跨租户运行限制部署模式，不作沙箱承诺。

### 3. 编辑和变更查看

**Files:** 扩展任务 2 服务；`workspace/file.put.ts`；新增编辑与并发保存测试。

- [ ] `PUT .../workspace/file` 接收 `{ path, content, expectedRevision }`；编辑权限、归档只读和安全类型白名单均以服务端裁决。
- [ ] 校验版本；旧 revision 返回 `409`，不覆盖；同文件保存串行化并采用同目录临时文件，审计记录 actor/session/path/revision 不存正文。定义版本回看及 Agent/外部写入时的冲突策略，明确不能保证任意宿主进程并发原子性。
- [ ] 后续接差异、可追溯 Agent 文件改动、显式创建/重命名/删除、配额以及备份回收；先不暴露空功能。

### 4. 三栏与会话组织

**Files:** `app/pages/workshop/w/[wsId].vue`、`app/components/workshop/console/RightPane.vue`、`LeftPane.vue`、`app/composables/workshop/useWorkshopApi.ts`；新增文件面板、编辑状态 composable 和 UI 契约测试。

- [ ] 给右栏加「文件/检查器」，左栏保留功能按钮，用授权聚合查询按项目目录组装会话，查询服务端分页并提供无结果状态；保留模板分配和旧会话深链。
- [ ] 文件树懒加载、面包屑、选中文件与预览；桌面可折叠、窄屏用独立面板；保存、重载和冲突处理，切换前保护未保存内容。
- [ ] 会话 A/B 交替和切换过程中模拟延迟，响应以 scope/代次核对；附件与 Slash、HITL、停止/续跑和中栏键盘交互不回归。

### 5. 设置页信息架构（可独立交付）

**Files:** `app/pages/settings.vue`、`app/components/settings/settings-navigation.ts`、`i18n/locales/{zh-CN,en}.ts`、`tests/settings-navigation.test.ts`。

- [ ] 现有面板归入「基础设置 / Agent 能力 / 数据与统计」；增加中英文导航搜索和无结果态，保留窄屏与方向键/Home/End。
- [ ] 深链白名单支持全部已实现面板；桌面能力只在可信桌面桥可用时出现；内部返回工作台链接由结构化路由字段重建，拒绝外部路径。
- [ ] 验证分组、双语查询、键盘导航、`?tab=skills`、Web 和桌面差异，不挂载未访问的设置业务组件。

### 6. 生产补齐及 ZCode 扩展

- [ ] P0：登录/浏览器链复测、安装包独立启动、附件未提交回收、目录与工作台总量配额、失败日志及备份恢复；阻断未授权文件读取和误写。
- [ ] P1：项目设置、可信 Git 工作树（工作树注册/保留/清理与分支冲突）、结构化文档预览、变更历史、操作审计和快捷键；桌面原生打开文件夹需用户动作且只开放已授权根。
- [ ] P2：部署能力模型、远程设备/浏览器控制、租户隔离执行器、同步/分享及撤销、使用量预算和告警。独立授权，默认关闭；不得用打开任意宿主路径代替。

### 7. 发布验收

- [ ] 按阶段跑相关 Node 单测、类型、lint、CSS 变量、i18n；合并前完整单测。隔离实机跑两会话同名文件、跨用户拒绝、保存冲突、断线/重连、重启/归档，以及 Harness 写后 UI 打开。
- [ ] Web 与 Electron 对比桌面、窄屏、亮暗、键盘；干净目录验证正式产物，旧实例数据不改动。未完成项不得作为生产通过。

## 执行状态（2026-12-11）

已落地并实测：

- 受管会话目录（legacy/managed）+ 文件读/写/新建 API、版本冲突 `409`、关闭/归档只读、路径/链接/大小防护。
- 用户工作目录仓库 `session_work_projects`：owner 范围、canonical 绝对路径、重复路径 `409`；会话 `work_project_id` 绑定；runtime `wireMember` 使用项目根作为 cwd（单测覆盖同项目两会话共享根）。
- 新会话工作目录选择器（搜索、新建项目、不在项目中工作、桌面目录选择桥）；左栏按项目/工作目录分组、项目「+」新建、归档动作；会话头显示项目名。
- 右栏 IDE：懒加载文件树、多标签、行号编辑器、保存/冲突草稿、新建文件/文件夹；桌面通过一次性 token 打开已授权根，Web 不暴露入口。
- 归档闭环：侧栏归档 → 设置页「恢复」（closed）或「继续会话」（reopen → active，mock Harness 回合实测回复）。
- 门禁与实机（2026-12-11）：生产构建冷启动通过；HTTP 18 项断言通过；浏览器走通项目新建会话、旧文本编辑器落盘、归档/继续。

## 复审（2026-12-12）

- 旧文本框替换为按需加载的 CodeMirror 6。宽面板并排显示文件树与编辑器，窄面板上下排列；增加全屏、查找、折叠、换行、重读和关闭脏标签确认，保存仍由服务端版本比较保护。
- Web 目录登记默认拒绝；部署者可配置 `AW_WORK_PROJECT_ALLOWED_ROOTS`（现存绝对父目录的 JSON 数组），只允许登记严格的子目录且不能与受保护目录重叠。由桌面应用启动的本地 sidecar 保留目录登记能力。项目绑定会话仅对同一个会话创建者与项目所有者账号开放，不继承频道或管理员权限。桌面打开目录只保留一次性凭据入口。
- 发布轮实机（2026-12-12）：PR #384 合并 main（49a8b488）；tag v0.27.0。全量单测 3079 项 3070 通过 0 失败；CI build-smoke 与 quick-gate 通过。Web 实机 21/21；Electron 桌面 10/10；aw-pi+ustc/qwen-flash 真实回合 10/10；Docker 模式 6/6（依赖在线状态面 + DAQ 页展示，复用宿主 Docker 栈未新建隔离栈）；产线全链 14/14（模拟孪生 Modbus TCP → 供给 → 数采样本 → 数控写入/回读 → PV 因果跟随 → 参数轨迹 → 运维日志 → qwen-flash 经 line_context 汇报产线/配方/批次 → DCW/DAQ/日志页截图零渲染错误）。集成频道群聊的真实接入顺序已写入 docs/line-protocol-playbook.md（绑产品 → 先加成员再建公开会话 → @点名）。
- npm 0.27.0 已从打包 tarball 发布官方源；GitHub Release v0.27.0 附 tarball + Windows x64 安装包 + SHA256SUMS.txt。

仍未完成（不得作为生产验收通过）：
- 已有会话不自动迁移（legacy），无迁移 UI；受管目录不是操作系统沙箱。
- 图片/PDF/Office 结构化预览、重命名/删除/移动、文件历史/差异、消息跳转文件未做。
- 工作目录配额/清理/备份、附件草稿回收、断线重连补偿未做。
- Electron 壳内目录选择与“打开目录”未做本轮实机验证（代码与契约测试已具备）。
- 亮暗主题对比、MCP/远程控制/同步/分享等独立授权能力未做。

