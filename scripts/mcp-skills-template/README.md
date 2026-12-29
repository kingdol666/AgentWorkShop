# aw-mcp-skills —— AgentWorkShop 内置技能的 MCP 外部化发行仓库

本仓库收录 **AgentWorkShop(AWS) 9 个内置 skills 的 MCP 适配版**,与 AWS 内置插件 **`mcp-adapter`**(或 stdio 工业 MCP)配套使用。外部 Agent harness(Claude Code、Codex、Qoder、Cursor、opencode 等)只要:
1. 连接 AWS 暴露的 MCP 服务(推荐内置插件自启的 **Streamable HTTP** 端点,或 stdio 进程);
2. 安装本仓库的 skills;

就能用自然语言驱动 AWS 完成**影子 PLC 孪生 → 产线/节点接入与限界 → 配方与参数治理 → 作业频道锻造 → HITL 审批 → 多频道 Project 编组与依赖链跑通 → Agent/Prefab/Skill/提示词/工具配置 → 实机集成验收**等业务闭环,**不要求外部 Agent 挂载 AWS 源码仓库**。

> 版本对应:工具契约由导出时 AWS 真实 catalog 生成在 `mcp-tools.json`(含每个工具的 `inputSchema`、分组与 `annotations`),可用 `npm test` 离线核对 skills 引用的每一个工具都真实存在(零幽灵工具)。

---

## 一、它与其他 MCP 入口的区别(不要混用概念)

| 面 | 位置 | 面向谁 | 鉴权与工具面 |
| --- | --- | --- | --- |
| **本仓库配套:内置插件 `mcp-adapter`** | AWS `server/plugins-builtin/mcp-adapter/` | **外部 Agent harness / 桌面 MCP 客户端 / CI** | 插件自启 Streamable HTTP(默认 `http://127.0.0.1:3920/mcp`);Bearer 用插件接入令牌或平台用户 token(`ut-...`);工具为 `aw_*` + `ontology_*` 业务配置/执行面(数十至上百个工具) |
| stdio 工业 MCP | AWS `mcp/aw-mcp-server.mjs`(`aw mcp`) | 外部 MCP 客户端(本地子进程方式) | **与插件共用同一工具目录**;自动发现本机 AWS 端口并断线重发现 |
| Workshop 协作 MCP | AWS `POST /api/mcp/workshop` | AWS 内部 Agent 成员之间的协作 | 需成员 Agent token;仅协作/频道内工具,管理面与设备面明确拒绝 |
| 平台外部 MCP 消费 | AWS `/api/system/mcp-servers` | 让 AWS 内部 Agent 调用**别的** MCP 服务 | 方向相反(AWS 当 MCP 客户端),不是暴露 AWS 的接口 |

业务治理说明:所有 MCP 业务工具都是携带**当前会话平台用户 token** 调 AWS 既有 REST 执行,平台的角色校验、产线行级 grant、四层限界、写锁、频控、HITL 审批与审计日志**全部原生生效,没有任何旁路**。

---

## 二、前置条件与一键开启步骤

1. **AWS 实例在运行**:Web `/setup` 已完成管理员初始化(首次注册即 admin)。
2. **启用内置插件 `mcp-adapter`**:它位于 `server/plugins-builtin/mcp-adapter/`,默认启用。确认方式:AWS Web「插件管理」页能看到「MCP 适配服务控制台」面板;或用 admin token 调 `GET /api/plugins/mcp-adapter/status` 返回 `running: true` 和实际 `url`。
   - 插件默认监听 `127.0.0.1:3920`、路径 `/mcp`;若 3920 被占用,默认 `port_fallback=true` 自动顺延到 3921…3929(**以面板显示的实际 URL 为准,不要死抄 3920**)。
3. **打开平台 MCP 集成总闸 `mcp.enabled`**(默认关闭,安全设计):
   - 方式 A:在插件页「MCP 适配服务控制台」点 **「一键开启 MCP 集成总闸」**;
   - 方式 B:Web「系统设置 → MCP 集成 → 启动 MCP 集成」打开;
   - 方式 C:admin 身份调 `PATCH /api/system/settings` body `{"override":{"mcp.enabled":true}}`;
   - 方式 D:宿主进程环境变量 `AW_MCP_ENABLED=true` 或 stdio 客户端 env 设 `AW_MCP_ENABLED=true`。
   - 总闸未开时的表现:MCP 能握手、`tools/list` 能拿到工具列表,但除 `aw_status` 外所有工具调用返回 `isError` 和开启指引;总闸切换 **≤3 秒热生效,无需重启 MCP 连接或宿主**。插件监听器本身也支持一键启动/停止/重启而不重启宿主。
4. **(可选,用于纯 MCP 插件开发 skill)**:在设置中打开 `plugins.mcp-adapter.enable_plugin_file_write`(面板「模拟器与插件开发联动」分区),否则 `aw_plugin_scaffold` / `aw_plugin_write_file` 会被安全开关拒绝(本地文件编辑 + `aw_plugin_reload` 路径不受影响)。

---

## 三、鉴权方式(二选一,都走真实平台用户权限)

### 方式 1:直接透传平台用户 token(推荐,最干净)

客户端 MCP `headers` 里直接放 `Authorization: Bearer <ut-...>`(平台用户 token):
- 获取 token:登录 AWS 后调 `POST /api/users/tokens` body `{"label":"external-harness"}`(明文 `ut-...` 仅创建时返回,请妥善保存);或先调一次 MCP `aw_login` 再自行保存 token。
- 插件在**建立 MCP 会话时会先校验该 token 是否是有效平台用户**(`/api/users/me`),无效 token 直接握手返回 `401`;建立会话后每个请求都校验 Bearer 主体指纹,**换另一个 Bearer 复用同一 `Mcp-Session-Id` 会返回 `403`**。
- 该会话所有业务 REST 都以这个用户的身份执行:他的角色、产线授权、审计归属全部一致。

### 方式 2:插件接入令牌 `access_token` + 会话登录 / 服务账号

客户端 `headers` 放 `Authorization: Bearer <插件 MCP 接入令牌>`(面板可直接复制/轮换;留空设置时插件自动生成强随机令牌持久化保存):
- 连接成功后,会话内先调 `aw_login(email, password)` 登录平台用户,之后本会话工具以该用户身份执行;
- 或者在插件设置里配置 `service_email` + `service_password` 服务账号:用接入令牌的会话未显式 `aw_login` 时自动以该服务账号懒登录(401 自动重登一次)。
- 接入令牌支持面板一键**轮换**:轮换后旧接入令牌立即失效(已建立的旧会话到 TTL/重连自然回收)。

---

## 四、外部 MCP 客户端配置

`configs/` 目录内有现成模板(复制后替换占位符/端口为实际值)。**建议把 MCP 服务键命名为 `aw`**——本 skills 正文统一写不带前缀的工具名(如 `aw_status`),模型在 MCP 客户端里会自动识别为 `mcp__aw__aw_status`(Claude/Qoder 等命名规则)或 `aw` 服务下的对应工具。

### 1. Claude Code / Qoder / Cursor / 通用 `.mcp.json`(Streamable HTTP,推荐)

参见 `configs/mcp-http.json`:

```json
{
  "mcpServers": {
    "aw": {
      "type": "http",
      "url": "http://127.0.0.1:3920/mcp",
      "headers": {
        "Authorization": "Bearer <插件接入令牌 或 平台用户token ut-...>"
      }
    }
  }
}
```

Claude Code 命令行一行添加(在目标项目目录执行,token 替换成真实值):

```bash
claude mcp add --transport http aw "http://127.0.0.1:3920/mcp" --header "Authorization: Bearer <你的token>"
```

> 本插件的 HTTP 服务由插件进程独立监听(不走平台 Nitro `/api/mcp/` 路径),因此不受平台对 `/api/mcp/` 的 20 次/分钟登录级限流影响,Agent 连续调用工具不会被 429 误伤;同时插件自带会话上限与空闲 TTL 防刷。

### 2. Codex(`~/.codex/config.toml`)

参见 `configs/codex-config.toml`(推荐用环境变量避免明文 token 写进 toml):

```toml
[mcp_servers.aw]
url = "http://127.0.0.1:3920/mcp"
bearer_token_env_var = "AW_MCP_TOKEN"
```

在系统环境变量设置 `AW_MCP_TOKEN=<你的token>`(Windows `setx AW_MCP_TOKEN "<token>"` 后重开终端;macOS/Linux `export AW_MCP_TOKEN="<token>"`)。若你的 Codex 版本支持 `http_headers`,也可直接配 `http_headers = { Authorization = "Bearer ..." }`(插件面板「Codex TOML」Tab 同时给出两种片段供复制)。

### 3. Gemini CLI / opencode 等

支持 Streamable HTTP MCP 的客户端,在各自 MCP 配置里写:
- 传输类型 `http` / `streamable-http` / `remote` / `local.type="remote"`(按客户端字段名);
- `url` = 插件面板显示的实际 `url`;
- headers `Authorization` = `Bearer <token>`(若客户端支持从环境变量插值 `{env:AW_MCP_TOKEN}` 优先用环境变量引用)。

### 4. stdio 方式(客户端只支持 stdio,或想要端口自发现)

参见 `configs/stdio.mcp.json`:

```json
{
  "mcpServers": {
    "aw": {
      "command": "node",
      "args": ["<AWS安装根目录>/mcp/aw-mcp-server.mjs"],
      "env": {
        "AW_BASE_URL": "http://127.0.0.1:3001",
        "AW_MCP_ENABLED": "true",
        "AW_TOKEN": "<平台用户token ut-...>"
      }
    }
  }
}
```

stdio 模式下不依赖插件 HTTP 监听器(直接连平台 REST),与插件 HTTP 模式工具名/参数完全一致;若未设 `AW_MCP_ENABLED=true`,平台 `mcp.enabled` 总闸也须为开(`aw_status` 会如实返回 `mcpEnabled`)。stdio 模式下插件文件写入开关对应 env `AW_MCP_PLUGIN_WRITE=1`、共享模拟器写开关对应 `AW_MCP_ALLOW_SHARED_SIM_WRITE=1`。

---

## 五、安装 skills 到外部 Agent harness

### 用自带安装脚本(推荐,默认 dry-run 安全预览)

在本仓库根目录执行(需 Node ≥20,零 npm 依赖):

```bash
# 1. 先预览(dry-run,不写任何文件)
node scripts/install.mjs --preset claude --project <你的项目目录>

# 2. 确认后加 --yes 执行安装(已有同名 skill 默认跳过,确认覆盖再加 --force)
node scripts/install.mjs --preset claude --project <你的项目目录> --yes

# 3. 安装到通用 Agent Skills 目录(~/.agents/skills)供支持该标准的 harness 使用
node scripts/install.mjs --preset agents --global --yes

# 4. 指定任意 skills 父目录
node scripts/install.mjs --target <任意skills父目录> --yes
```

preset 对应目录:
- `--preset claude`:`<project>/.claude/skills`(`--global` 时 `~/.claude/skills`)
- `--preset agents` / `codex`:`<project>/.agents/skills`(`--global` 时 `~/.agents/skills`)
- `--preset cursor`:`<project>/.cursor/skills`(`--global` 时 `~/.cursor/skills`)
- `--preset qoder`:`<project>/.qoder/skills`(Qoder 也支持 `.agents/skills`,可用 `--preset agents` 或 `--target` 指定)

### 手动复制

把 `skills/` 下的 9 个目录整个复制到你 harness 的 skills 目录(保留每个目录内的 `references/` 参考文件)。安装后**重开或刷新 harness 会话**让它重新加载 skills 与 MCP 工具列表。

### 离线自验

```bash
npm test        # 等价于 node scripts/validate-skills.mjs
```

校验器不需要 AWS 源码仓库,直接对照 `mcp-tools.json` 检查 frontmatter、行数、编号步骤、验收/红线要素、零幽灵工具引用与 `references/` 文件自包含存在性。

---

## 六、9 个内置 Skills 速查与触发示例

| Skill | 适用场景 | 纯 MCP 主执行链要点 | 直接可用的触发说法示例 |
| --- | --- | --- | --- |
| `aw-plc-sim-twin` | 生成模拟孪生设备与模拟生产数据、割接前虚拟预演 | `aw_sim_twin_build` 一键拉起托管影子(nonce 自证)+ 纯预检 + tick 活性自检 + `exports` 返回 `driverConfig` | 「按这个点位表在 MCP 上生成一套隔离影子模拟孪生,别碰共享 4010」 |
| `aw-node-bind` | 建产线/DCW/DAQ 节点、参数映射、限界、配方与回环 | export 取真值 → `aw_daq_test_driver`/`aw_dcw_test_driver` 预检 → 建节点/映射/产品/配方 → `aw_line_start` → `aw_param_write/read` 回环与模拟线越界 400 | 「把这组模拟 PLC 点位建成 DCW/DAQ 节点和配方并做写读回环验收」 |
| `aw-line-onboarding` | 产线接入 + 配方绑定 Agent + 场景化锻造最佳频道 | 澄清门 → 连通预检 → `aw_onboarding_provision` → `aw_channel_forge`(optimize/diagnose/tuning 场景矩阵)→ `aw_line_verify` | 「按这份工况文档接入产线,目标只读诊断,锻造一个零写诊断频道并验收」 |
| `aw-protocol-onboarding` | 厂家协议/MES 接入、镜像跑通、导出核对、插件兜底、割接 | 能力匹配表 → 测试线 `PROTO-` + `simulated` → 镜像样本/帧因果断言(向量 raw/normalized 双记)→ 六步割接(真实只换 `driverConfig`) | 「按这份 Modbus/MQTT/MES 接口文档接入模拟端点,镜像采集和导出核对绿了再给我割接方案」 |
| `aw-doc-to-project` | 工况文档一键搭整套作业系统(保留三道人审门) | Gate A 意图澄清 → Gate B 五清单蓝图审签 → 影子/供给/锻造 → `aw_project_*` 编组与依赖链 → Gate C 投用交人 | 「按这份产线工况文档搭一个三频道协同 Project,先问我澄清问题,蓝图我签字后再动手建」 |
| `aw-opt-channel` | 建优化闭环频道、exploration 探索、AML 门禁绑定投用 | 模板实例化 → 成员实例绑定(首绑 `manual`)→ 探索模式无模型 fail-closed 负例 → 探索留痕与「先版本化参数再 mark-good」→ AML 数据集/训练/门禁 → `boundModelId` 切档 | 「基于这条测试线建一个 aml_optimization 频道跑 exploration,把最优参数存成带目标描述的配方版本」 |
| `aw-plugin-dev` | 开发/热加载/调试平台插件(驱动/工具/解码器/路由/面板) | MCP 受控脚手架与原子写(`node --check` 预检、防目录逃逸、防覆盖内置与自身)→ 自动 touch 热重载 → `failures` 与注册表与实调验收 | 「在隔离测试实例用 MCP 开发一个注册只读查询工具的插件并热加载验证(不要重启平台)」 |
| `aw-system-acceptance` | 全系统六层回归验收(区分全量与纯 MCP 子集) | 本地源码模式 T0–T5 全跑;纯 MCP 模式跑 T2 子集与 T4 并把本地静态/单测/构建层如实标 `NOT_RUN` | 「做一次验收测试;没跑过的层必须标 NOT_RUN,不准把子集通过说成全系统无回归」 |
| `aw-live-acceptance-round` | 实机集成验收轮 TSA(L1–L10 分层证据报告) | 栈健康/治理下发 HITL/重启对账(write-attempt)/治理评测门/AML/Project 依赖/跨频道/RSI 负证据/缺陷回归/插件工具/Prefab+Skills | 「在隔离实例上按 TSA workflow 跑 L1–L10,产出证据 JSON、sha256 清单与未覆盖声明」 |

---

## 七、MCP 工具分组速查(由导出脚本按真实 catalog 生成)

<!-- TOOL_GROUPS:BEGIN -->
(由导出脚本自动生成)
<!-- TOOL_GROUPS:END -->

### 工具选择与安全约定

- **`annotations` 已标注**:只读工具 `readOnlyHint: true`;删除等破坏性工具 `destructiveHint: true`,且 `inputSchema.required` 包含 `confirm`——**不传 `confirm: true` 工具本身会拒绝执行且不发平台请求**。
- **精简工具面(小上下文模型可选)**:插件设置 `tool_groups` 默认 `'all'`;设为 `'core'` 只暴露精简核心分组(产线/节点/配方/MES/模拟器/供给/Agent/团队/频道/Project/治理/运维),或填逗号分隔的分组 id(如 `core,lines,nodes,sim`)。过滤后未暴露的工具即使被直调也会返回明确指引而不执行。
- **逃生舱 `aw_request`**:仍保留用于少数边缘只读端点,但限制 `path` 必须以 `/api/` 开头、method 白名单,且**拒绝 `/api/system/shutdown`**;日常业务优先用封装好的具名工具(参数有 Schema、有静态路由核验)。

---

## 八、安全边界与常见排障(FAQ)

### 治理与安全红线(使用本 skills 必须知道)

1. **首绑 `manual`**:Agent 节点/配方绑定默认 `manual` 逐动作审批;切 `auto` 必须用户明确授权并传 `confirm: true`(`manual→auto` 平台强制 body `confirm:true`)。审批由负责人在界面裁决——不要拿 MCP 去盲批生产 HITL 卡。
2. **模拟线与物理线严格分开**:越界写探针(V2)、合法测试写(V3)、测试 HITL 自动裁决只允许在 `simulated: true` 测试线上做。组合工具 `aw_line_verify` 在**代码里**强制检查 `simulated` 字段,非模拟线自动把测试写标为 `skipped`。
3. **模拟器保护**:
   - 托管影子端口窗口固定 `4006..4056` 且排除共享 `4010`(`brokerPort = 18830+(port-4010)*1000` 必须 ≤65535,OPC UA 基准端口偏移后 ≥1024),防端口溢出和抢占共享模拟器。
   - 影子进程启停必须过 `/api/attestation` 的 **nonce + pid 双重归属校验**;绝不按端口盲杀进程。插件热重载不会杀掉正在跑的托管模拟器,重载后自动按 nonce 重新认领。
   - 非托管模拟器(共享 4010 或外部 URL)默认只读;写操作受 `allow_shared_sim_write` 与 `confirm: true` 双重限制;整包替换型预设(`film-line`/`cast-film-physics`/`biax-line`)在非托管实例一律拒绝。
4. **HITL 与验收人审不可冒充**:成果评审 L1 与提交不得同一人、L2 批准需独立权限(平台强制 `SELF_APPROVAL_FORBIDDEN`)。当前只有一个用户身份时,Agent 应停在「待独立人工裁决」而不是自审自批。

### 常见问题速查

| 现象 | 原因与处理 |
| --- | --- |
| 工具全部报「MCP 集成已停用」 | `mcp.enabled` 总闸未开。去插件面板点「一键开启 MCP 集成总闸」或「系统设置 → MCP 集成」打开,≤3s 生效;先调 `aw_status` 确认 `mcpEnabled=true` |
| HTTP 401 `MCP_AUTH_REQUIRED` | 客户端没配 `Authorization: Bearer ...` 或格式不对(注意 `Bearer ` 前缀);把 token 写进 MCP 配置的 `headers` |
| HTTP 401 `MCP_TOKEN_INVALID` | Bearer 既不是插件接入令牌也不是有效平台用户 token;检查 token 是否过期/被撤销,去面板复制最新接入令牌或重新 `POST /api/users/tokens` |
| HTTP 403 `SESSION_PRINCIPAL_MISMATCH` | 同一 `Mcp-Session-Id` 换了另一个 Bearer 发请求(防会话劫持)。客户端会话与 header token 应固定;换 token 请新建会话(删旧 sessionId 重新 initialize) |
| MCP 连不上 `http://127.0.0.1:3920/mcp` | 先看插件面板实际 URL:可能 3920 被占顺延到了 3921+,或管理员改过端口/`path`;调插件 `/status` 或在面板看 URL。改端口/路径设置保存后会热重启监听 |
| `aw_login` 报 `429` / `LOGIN_LOCKED` | 平台登录防爆破:同账号 15 分钟连续失败 ≥5 次锁窗口。不要循环重试错误密码;用正确凭据或换有效 Bearer token |
| 工具返回 `HTTP 401 ...当前会话平台 token 无效或已过期` | 透传模式的用户 token 被撤销/过期(改密码会吊销全部 token)。重新调 `aw_login` 或更新 MCP 客户端 Bearer token |
| `test-driver` 对 `127.0.0.1` 报 SSRF / 私网拒绝 | 平台安全默认强制 `allowPrivateHost=false`,调用方自填无效。隔离测试实例可设宿主 env `AW_TEST_DRIVER_ALLOW_PRIVATE=1`;生产不要为此关防护,可直接用 `test` 节点或模拟器 export 验证 |
| `aw_daq_samples` 查不到样本 | ① DAQ 总控未 running(`aw_daq_controller` 查,生产共享总控先问用户再启);② 产线未开跑(平台设计未开线不采样,`aw_line_start`);③ 时间参数传错:DAQ 用 epoch ms 的 `from`/`to`(不是 `fromMs`);④ 样本点序旧→新,最新在**末元素** |
| 写参数报 `400/409/429` 带约束层或频控文案 | 四层限界(参数基准 ∩ 产品限界 ∩ 配方窗 ∩ 节点量程)、`stepLimit` 单步上限或 60s 写冷却生效——按 `message` 点名层调小步幅或等冷却结束,不要绕过。`holdIntervalMs<60s` 会因保写心跳刷新冷却导致写饥饿 |
| `aw_member_llm_bind` 或节点 PATCH 报 403 | `driverConfig`/`driver`/`min`/`max`/`stepLimit` 等节点字段或频道/成员管理多限 admin/owner;确认 Bearer 对应用户具备 admin 角色 |

---

## 九、仓库维护与同步(给维护者)

本仓库由 AWS 源码仓库中的导出脚本生成与同步:

```bash
# 在 AgentWorkShop 根目录执行:同步 skills + 真实工具目录 mcp-tools.json + README 分组表,跑自包含校验并本地提交
node scripts/export-mcp-skills.mjs --dest <本仓库路径> --commit
```

- 单一事实源在 AWS 仓库的 `skills/` 与 `mcp/catalog/`;不要直接在导出仓库里手改生成快照 `mcp-tools.json`。
- 本仓库是独立 git 仓库,与 AWS 主仓库无嵌套;推送远程托管平台需仓库所有者自行配置 remote 并明确授权后执行 `git push`。
- 许可与边界:AWS 平台本体 Apache-2.0;PLC 模拟器(`plc-node-simulator/`)单独采用 PolyForm Noncommercial 1.0.0(本仓库只包含 skills 文档与脚本,不包含模拟器源码;模拟器需用户本地具备其许可范围内的副本)。
