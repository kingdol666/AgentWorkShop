# AgentPrefab、Skills 与外部 MCP

AgentPrefab 把「角色/场景提示词 + 多维插槽 + 受支持模型配置 + 工具/Skill/MCP 能力选择」封装成可复用专家配置，并以不可变 revision 绑定到 Channel 成员。它只**缩小**能力范围，不授予平台、Project 或工业写权限。

## 0.39.16 默认行为

未绑定预制件的频道成员继承符合现有权限的宿主工具、插件工具、已审共享只读 MCP 工具、已启用受管技能、内置技能和允许访问的本机技能。桌面用户可直接使用本机已有安装，无须先导入。

- 本机桌面默认扫描运行账号的全局及各引擎技能目录。`AW_ENABLE_GLOBAL_SKILLS=0` 可关闭本机发现。共享服务器须显式设为 `1`，启用前应确认该账号的技能允许共享给本实例的用户。`AW_SKILL_ROOTS` 仍只供管理员导入。
- 在「频道设置 → 工具」按名称、来源选择要停用的安装项，或关闭 `activate_skill` 禁用平台投放的全部技能。保存后对已绑定和未绑定成员都生效。重置恢复默认继承。
- 新建空白预制件默认继承（`capabilityMode: "all"`）。`excludedCapabilities` 保存排除项，`capabilities` 保存指定版本或必需项。仅选中模式保留所选项和默认协作工具。显式排除也能关闭协作工具，可能导致任务无法结案。无模式字段的旧版本、模板延续原选择规则，迁移时应另发新版本。
- 例如让 Agent 用 `activate_skill` 查询 `{"query":"frontend-design"}`，再用 `{"skillId":"<返回的 ID>"}` 加载。每页最多 16 项，可按返回的偏移量继续检索或读取长正文。用户也能发 `/skill frontend-design`。同名异版请按来源选择或固定内容哈希，已固定的版本变更后不会自动替换。
- 可通过 `/skill id:<ID>` 精确选择某个安装项。标注 `disable-model-invocation: true` 的技能只接受用户主动调用，模型无法通过平台检索或自主激活。
- 运行时每个根最多检查 1,024 个目录，总计最多 4,096 项。元信息缓存 5 秒，读取时重新校验文件与内容哈希。外部 CLI 自行发现文件的能力仍取决于其配置和操作系统权限。

## 1. 系统设置 › 技能管理

- **发现目录**：内置 `skills/`、平台受管 `<configRoot>/skills`、`~/.agent/skills`（兼容）、`~/.agents/skills`、`$XDG_CONFIG_HOME/agents/skills`，以及 `AW_SKILL_ROOTS` 显式追加目录。
- 发现只读取 `SKILL.md` 元数据；不执行 `scripts/`，不读取 `references/`/`assets/`。
- npm 安装器写入 `~/.agent/skills` 或 `~/.agents/skills` 的技能可直接发现。如果技能留在某个全局 npm 包内，把该包的技能目录加入 `AW_SKILL_ROOTS`，再从管理页导入；平台不扫描整个全局 `node_modules`。
- 导入会创建不可变受管副本（`<configRoot>/skills/<name>/<hash>/`），**默认未启用**；启用后参与继承。
- `allowed-tools` 是实验性 metadata，不会授予工具权限。
- 同名 Skill 保留全部来源并提示冲突，不静默覆盖。

## 2. 系统设置 › 外部 MCP

- 只支持 **Streamable HTTP**，endpoint 必须为 `https://`，不能内联凭据或查询参数。
- 凭据引用必须是 `AW_MCP_*` 环境变量名；服务端从环境变量解析，文件/界面/日志不保存值。
- 「发现工具」只生成 **pending** 列表。管理员必须显式标记：
  - `dataSharing=shared-safe`（数据可安全共享给所有符合条件的成员）；
  - 工具 `classification=read`。
  只有两者同时满足才可批准；首版不开放写工具。
- endpoint、凭据引用/代际、协议、工具名或 schema 变化，以及超过 `maxDiscoveryAgeMs`，都会使批准回到 pending。
- 调用时由服务端 broker 再校验成员、Channel/Project、Prefab allowlist、schema 与数据域；拒绝时不会访问上游。
- 出站只允许 HTTPS 公网目标，解析后的私网/环回/保留地址一律拒绝；重定向只允许同源且逐跳复核；超时不自动重试。

## 3. 系统设置 › Agent 预制件

1. 点「新建预制件」，填写名称后创建草稿；在列表的操作列点「编辑」打开已有预制件。拥有者或管理员可保存、发布和移除，其他获准用户可查看公开预制件。
2. 编辑角色/场景提示词、插槽和模型配置，从能力目录选择工具、插件工具、Skill revision、MCP 工具。锁定的插槽使用发布版本的固定值，绑定时不能覆盖。
3. 保存草稿，再单独发布不可变 revision。发布不会改变任何现有绑定。未发布的草稿可以删除；已发布的预制件归档后不再供新绑定，已有成员及历史快照仍按原版本运行。
4. 在「绑定到 Channel 成员」选择 Channel、成员和已发布 revision。每个成员实例只能绑定一份；再次提交会遇到 `409 PREFAB_ALREADY_BOUND`，更换须先明确解绑。未绑定的成员使用原有 Agent 配置与平台权限，照常工作。

运行时有效能力 = Prefab 选择 ∩ 系统启用/审阅 ∩ Channel/Project 策略 ∩ 角色/工业门 ∩ harness 受管能力。基础协作工具默认保留，仍受显式排除及频道和项目策略约束。

## 4. 版本、克隆与重试

- 成员绑定固定 `(prefabId, revision, slotValues, contentHash)`；发布新版本不会自动升级既有绑定。
- Session 创建时固定成员 binding 与快照 hash；Session clone 复制同一 revision，不追最新版。未关闭的会话或项目任务实例里的成员，在绑定卡片中只能查看，不能绑定或解绑。
- Project task instance 首次创建时固定快照；同一工作项重试复用原快照；新工作项读取当时 Channel binding。
- 必需能力缺失、revision 缺失、绑定损坏或 slot 必填为空时，新作业 fail closed；不会回退 legacy 工具面。
- 普通 revision 更新等待安全空闲边界，不强停忙碌任务/HITL。管理员撤销工具/Skill/MCP 或停用成员后，下一次调用立即被拒。

## 5. 边界与已知限制

- OMP 与服务进程同账号运行：凭据不进 harness 配置/环境，但本功能不宣称 OS/文件系统沙箱，不防同权限下已失陷的 harness。
- 模拟器/影子孪生证据不是物理 HIL、现场准入或生产批准。
- 旧 MCP HTTP/REST/bridge 入口的授权差异已在本轮加固；新功能不改变既有工业 HITL/DCW 权威。

## 6. 验收证据（v0.15.0）

- 隔离全新实例实机验收 **21/21**（`scripts/experiments/prefab-acceptance.mjs`）：全新 `~/.agent/skills` 全局发现、导入默认未启用、启用、预制体草稿/发布、成员固定 revision 绑定、工具目录收窄且含 `activate_skill`、低信任 Skill 正文注入、越权调用拒绝、Session 克隆绑定与快照哈希、发布 revision 2 不自动升级、Skill 撤销即时拒绝、MCP 非 HTTPS 拒绝/清单无密钥/发现失败有界。
- 合并主干门禁：unit 2185/2186（1 条件跳过）、MCP 14/14、skills 197/0、docs 101/0、i18n 3439/3439、lint/typecheck/build 全绿。
- 未验证项：公网 HTTPS 外部 MCP 正向联通。见[全流程验收报告](https://github.com/kingdol666/AgentWorkShop/blob/main/docs/audit/evidence/2026-11-21-fullflow-round/REPORT.md)。
- 2026-11-24 管理与绑定复验：Web 与桌面端各 **56/56**——真实界面上的创建、编辑、绑定、解绑，会话实例成员只读，确认框跟随主题；并在自有隔离的本地模型（12B）下确认已绑定成员发给模型的请求带预制件角色提示、未绑定成员不带。小模型的任务完成率只做记录，不作为断言。见[验收报告](https://github.com/kingdol666/AgentWorkShop/blob/main/docs/audit/evidence/2026-11-24-agent-prefab-management/REPORT.md)。
