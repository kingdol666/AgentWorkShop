---
name: aw-plugin-dev
description: AgentWorkShop 插件开发手册 skill。当需要为平台开发、修改、调试、热加载或发布插件(服务端钩子/API 路由/Agent 工具/数采读驱动/写控驱动/解码器/下沉处理器/节点模板/混合孪生 Provider)时使用。覆盖 index.mjs 契约、ctx 全表面、DAQ/DCW 驱动接口、解码器与处理器、模板注册、热重载、测试与导出验收、安全红线。支持经内置 MCP 适配插件的受控文件与热重载工具全流程开发验证。触发词:插件开发、自定义协议、自定义驱动、解码器、下沉处理器、registerDriver、热加载、插件发布。
---

# AgentWorkShop 插件开发手册(MCP 插件适配版)

> 权威契约在 `docs/plugins.md`(§二入口、§六 ctx、§八前端、§十三发布清单)与 `sdk/index.mjs`;本 skill 给开发流程、接口选择与验收口径,并已按宿主真实实现核正常见旧文档偏差。参考实现(仓库本地可读时):`server/plugins-builtin/serial-bridge/index.mjs`(串口驱动+工具+面板)、`.AgentWorkShop/plugins/aw-matrix-plugin/index.mjs`(驱动+处理器+模板)。

## MCP 连接与执行模式

- 正文的 `aw_status` 等名字是 MCP 工具原名;外部 harness 若带 `mcp__<服务名>__` 前缀暴露,按前缀后的完整工具名调用。
- 支持内置插件 `mcp-adapter` Streamable HTTP(默认 `http://127.0.0.1:3920/mcp`,Bearer 用插件接入令牌或平台用户 token)或 stdio `aw mcp`(`mcp/aw-mcp-server.mjs`),工具面一致。`?groups=` URL 参数用法同上(仅 HTTP 插件模式)。
- **纯 MCP 开发闭环(无需本地文件工具)**:平台开启 MCP 插件设置 `enable_plugin_file_write` 且会话为 admin 用户 token 时,可用 `aw_plugin_scaffold` → `aw_plugin_write_file` → `aw_plugin_reload` → `aw_plugin_list`/`aw_tools_list` → 冒烟实测全链完成。注意 MCP 写文件工具只允许插件根目录四个白名单文件(`index.mjs`、`client.mjs`、`i18n.json`、`README.md`),因此纯 MCP 模式**推荐把逻辑写成自包含单文件 `index.mjs`**(不依赖外部 helper 文件,也规避 helper 模块 ESM 缓存问题)。
- **本地混合模式**(Agent 有文件工具且能写宿主插件目录):可任意写子目录与 helper 文件,保存后用 `aw_plugin_reload` 触发宿主热重载。

### 0. 生产安全、前置检查与装载位置

- 先调 `aw_status` 确认 `mcpEnabled=true` 与 `mcpUrl`(未启用时除 `aw_status` 外工具全拒;引导用户到「系统设置 → MCP 集成 → 启动 MCP 集成」或 MCP 插件面板开启,或 env `AW_MCP_ENABLED=true`,不绕过);未鉴权先 `aw_login`,并用 `aw_user_me` 确认 `role === 'admin'`。
- 运行中实例一律按生产对待:不重启宿主、不杀进程、不改删他人插件。可用 `aw_system_health` 做只读负载确认。

| 位置 | 路径解析 | 生效与注意 |
| --- | --- | --- |
| project 项目级 | 源码检出(cwd 含 `config.yml`+`nuxt.config.ts`)为 `<cwd>/.AgentWorkShop/plugins/<name>/`;非检出布局回退 `<包根>/.AgentWorkShop/plugins/<name>/` | 状态文件变更 ~1s 全量重载;`mcp-adapter` 的 MCP 文件工具就写此目录 |
| user 用户级 | `$AW_HOME/plugins/<name>/`(缺省 `~/.AgentWorkShop/plugins/<name>/`) | 同样状态文件热重载;project 优先级高于 user |
| builtin 内置级 | `<包根>/server/plugins-builtin/<name>/` | 同名遮蔽 project/user 副本;entry 随状态文件重载,**helper 模块可能被 ESM 缓存**;内置模板等内存注册重载不自动清退 |

**热重载触发原理(必记)**:宿主只监听 `plugins-state.json` 的变更与 mtime(另有约 10s mtime 轮询兜底),**保存代码文件本身不会自动触发重载**!写完必须 touch 状态文件或 `aw_plugin_reload`/`aw_plugin_toggle` 一次;重装载用 `import(entry + '?t=' + Date.now())` 破 entry 缓存,耗时约 1s。

### 1. 选择扩展面(先声明式 → 解码器 → 驱动 → 核心扩展,逐层回归成本递增)

| 需求 | 接口 | 说明与边界 |
| --- | --- | --- |
| 新传输协议(读) | `ctx.daq.registerDriver(driver)` | 注册任意 `kind`;前端表单来自 `meta.configFields` |
| 新传输协议(写) | `ctx.dcw.registerWriteDriver(driver)` | 与读对称;`write` 返回分级 `ack` |
| 私有报文 → 标量/向量/图像 | `ctx.daq.registerDecoder(name, fn)` | 同步纯函数;优先于声明式路径;`signalKind` 须与模板一致 |
| 向量/图像后处理 | `ctx.daq.registerProcessor(kind, name, fn)` | **只对 vector/image 帧执行** |
| 新节点模板 | `ctx.daq.registerTemplate(def)` | 含 `sink`/`metrics`;插件模板内存态 |
| Agent 宿主工具 | `ctx.omp.registerTool({...})` | 同步进 `tool_registry`,受 Channel 插件开关/角色/治理约束 |
| 平台插件 API | `ctx.route(method, path, handler)` 或 manifest `routes` | 挂 `/api/plugins/<name><path>` |
| 浏览器面板 | `client.mjs` + `ctx.ui.registerPanel` | 插槽 `plugins.page` / `settings.plugins` / `dashboard.widgets` |
| 混合孪生物理 Provider | `ctx.twin.registerPhysicsProvider(...)` 等 | `apiVersion` 须 `'twin-provider.v1'`,走 Provider Registry 代际生命周期 |
| 新数据形态(text/file/音频) | **核心扩展,非插件面** | 需改 `shared/daq-protocol.ts`、驱动基类、帧/控制器/存储/API/UI;如实告知用户 |

判断顺序:声明式(`jsonPath`/`pointsPath`/`imagePath`/`fields`)→ 解码器 → 读/写驱动 → 核心扩展。每往下一层回归面更大。

### 2. 入口 manifest 契约与 ctx 真实细节(按宿主源码核正)

```js
export default {
  name: 'my-plugin',            // ^[a-z][a-z0-9-]{1,31}$;同作用域去重顺序 builtin > project > user(先扫先占)
  version: '1.0.0',
  description: '…',
  auth: 'user',                 // none | user(缺省 default-deny!) | admin | agent-or-user;插件级统一鉴权
  client: './client.mjs',       // 可选,相对路径字符串
  configGroups: [{ id: 'default', label: '连接', order: 400 }], // 字段名是 configGroups(不是 groups)
  settings: [                   // 每项 default 必填!key 匹配 ^[A-Za-z0-9_-]+$;type 限 string|number|boolean|select
    { key: 'endpoint', type: 'string', default: '', group: 'default', label: '服务地址', description: '保存即热生效' },
    { key: 'mode', type: 'select', default: 'a', options: ['a', 'b'], group: 'default', label: '模式' },
  ],
  async setup(ctx) { /* 先跑 setup,成功后才注册 manifest routes[] */ },
}
```

**易错契约钉正(均读源码确认)**:
- **插件装载校验**:模块默认导出普通对象,`name` 非空字符串;`setup` 若存在必须函数;`client` 字符串;`settings` 数组。宿主先 `await setup(ctx)` 再注册 `routes[]`(setup 抛错不留幽灵路由);`name` 已存在时后装载者报重名失败(扫描顺序 `builtin → project → user`,**同名先到先得,builtin 会遮蔽 project/user 同名插件**——project 里放一个与内置同名的插件不会覆盖内置,只会装载失败或冲突告警,绝不要靠同名覆盖内置插件!)。
- **设置键读取**:`settings` 声明的键在平台被编址为 `plugins.<name>.<key>`,`ctx.config.get` **传完整键** `ctx.config.get('plugins.my-plugin.endpoint')`(`get` 不自动补前缀!);`settings[].group` 填声明时的原始 id(如 `'default'`),宿主会把 group id 收敛为 `plugin-<name>[-suffix]`,`removeGroup` 收收敛后的 id,`removeField` 收短 key。
- **路由鉴权与返回**:`ctx.route(method, path, handler)` 精确匹配、**不支持 `:id` 动态段**(用查询串)。**只有插件级 `auth` 生效**——manifest `routes[]` 里写单条 `auth` 字段会被忽略!非 admin 开放或敏感操作要在 handler 内自行复核角色(或用插件级 `auth: 'admin'`/`'user'`)。
- 路由 handler 收 `event`:预读请求体在 **`event.awBody`**;query 用 `new URL(event.node?.req?.url || '/', 'http://127.0.0.1').searchParams`;`ctx.route` 注册返回 `boolean`。**handler 返回值裸 JSON 直返,平台不再包 `{code:0,data}` 信封**;抛错被转发层统一成 HTTP 500 笼统文案(所以业务错误直接 `return { ok: false, message: '具体原因' }`);返回对象顶层单独放 `data` 键时浏览器 `ctx.fetch` 会只拆出该 `data` 字段,顶层字段命名避开单独 `data`。
- **ctx 回收面**:`ctx.onDispose(fn)` / `ctx.subscriptions.add(d)` 与 `ctx.timer.setInterval/setTimeout` 共用宿主回收队列,热重载与关机自动清理;`ctx.kv` 只有 `get/set/all/bump`(**没有 `reset()`**),存于 `<configRoot>/data/plugins/<name>/kv.json` 内存为准防抖落盘;`ctx.hooks.on` 与 `ctx.config.onChange` 热重载自动解绑;`ctx.events.on(type, fn)` 内部补 `event:` 前缀(scene 实时事件),生命周期/配置事件用 `ctx.hooks.on('config:changed'|'client:init'..., fn)`。
- **`ctx.api` 与 `ctx.http` 注意**:`ctx.api` 无内建 token,需 `setToken` 且是**插件实例共享闭包态**(并发多用户勿共用一个可变 token,直接 `fetch` 自环带各自 Authorization);`ctx.http.get/post` 的 SSRF 守卫拦截环回与私网 IP(除非服务端 `AW_ALLOW_PRIVATE_OUTBOUND=1`),仅支持 http/https,默认 8s 超时——不要用 `ctx.http` 打 `127.0.0.1` 本机服务,环回自环直接 `fetch`。
- `ctx.services.get(name)` 可用核心服务(`'daq'`/`'lines'`/`'channels'`/`'plugins'`/`'dcw.context'`/`'ontology.context'`/`'notify'` 等);`ctx.services.provide` 自动加 `<plugin>.` 前缀,卸载自动清理。

### 3. Agent 工具 `ctx.omp.registerTool` 硬契约

```js
ctx.omp.registerTool({
  name: 'my_tool',                    // 小写 snake_case,避免与内置同名(内置优先,同名跳过插件项)
  label: '我的工具',
  description: '做什么 + 输入来源 + 输出形状',
  parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, // JSON Schema
  roles: ['lead', 'worker'],          // 仅 'lead'/'worker',注册时冻结;执行层也硬校验
  riskClass: 'read',                  // read | write | admin:有副作用绝不标 read!
  noRefs: true,                       // 不需要引用核验;需要核验时给 references 规范
  handler: async (args, agentCtx) => ({ text: JSON.stringify({ ok: true }) }),
})
```

- **handler 必须返回 `{ text: string, isError?: boolean }`**——返回普通对象(没有 `text`)会破坏宿主工具结果契约!业务失败返回 `{ text: '失败原因与修复指引', isError: true }`,不要吞异常装成功。
- `agentCtx` 为 `{ agentId, channelId, role, name, sessionId }`(`sessionId` 由服务端可信回合状态注入,不信客户端自报)。工具名冲突时内置胜出;工具进 `tool_registry` 可用 `aw_tools_list` 查 `available`/`plugin` 来源;插件停用后 `available=false`,Channel 调用被拒。`roles` 需要热切换的权限闸门放 handler 内现读 `ctx.config`,不要靠重注册。插件工具经 `aw-mcp-bridge` 回程时**仅 `riskClass: 'read'` 被放行**(未声明/write/admin 被过滤拒绝),所以只读工具显式标 `'read'`。

### 4. DAQ 读驱动与 DCW 写驱动契约

DAQ 读驱动:
```ts
interface DaqDriver {
  readonly kind: string
  available(): Promise<boolean>
  sample(input): Promise<number | DaqFrameSample | null> | number | DaqFrameSample | null
  test(cfg, signalKind?: 'scalar' | 'vector' | 'image'): Promise<{ ok: boolean, message?: string, ... }>
  subscribe?(input): Promise<() => void | Promise<void>>
  fingerprint?(cfg): string
  meta?: { label: string, status: 'builtin' | 'real' | 'planned', configFields: DriverConfigField[] }
}
```
- 标量返回 `number`;向量返回 `{ frame: { kind: 'vector', points, metrics? } }`,图像返回 `{ frame: { kind: 'image', blob, mime, width, height } }`(尺寸/字节边界以驱动契约参考文件为准,见 `references/daq-dcw-driver-contract.md`)。
- `sample` 失败抛错或让节点 `lastError` 可见,**绝不返回假 0/常量掩盖故障**;实现 `subscribe` 后事件驱动采集,返回的 `stop` 必须幂等;`fingerprint` 让凭据/主题变化时重建订阅。没有 `meta.configFields` 的驱动只在可用性里可见,前端出不了配置表单。

DCW 写驱动:
```ts
interface DcwWriteDriver {
  readonly kind: string
  available(): Promise<boolean>
  write(input): Promise<{ ok: boolean, ack: 'readback-verified' | 'echo-ack' | 'transport-ack' | 'unverified', ... }>
  test(cfg): Promise<{ ok: boolean, message: string }>
  read?(input): Promise<{ ok: boolean, value?: number, ... }>
  canRead?(cfg): boolean
  fetchHistory?(input): Promise<{ ok: boolean, rows: unknown[], nextCursor?: unknown, ... }>
}
```
- `ack` 如实分级:只有真正回读比对一致才报 `readback-verified`,broker/HTTP 传输受理只能报 `transport-ack`/`echo-ack`,绝不冒充。有回读通道就实现 `read`+`canRead`,没有就如实标不支持读。`fetchHistory` 历史行支持 `scalar/vector/image/table/event` 格式,分页接口配游标路径。完整签名见 `references/daq-dcw-driver-contract.md`。

### 5. 解码器、处理器与模板的反直觉坑

- **解码器**:签名 `(input: { raw, bytes, json, config, signalKind, nodeId }) => { kind: 'scalar'|'vector'|'image', ... }`——必须**同步纯函数**,输出 `kind` 与模板 `signalKind` 一致,内部别做异步 fetch。
- **处理器**:注册 `'scalar'` 会被宿主映射成 `'any'`——**不会处理标量样本,反而会在 vector/image 帧上跑**!标量加工写在驱动或解码器里;处理器 `applies: 'vector'|'image'|'any'`,`process(frame, args)` 只在帧管线执行。
- **模板**:`ctx.daq.registerTemplate({ key, name, unit, min, max, signalKind, vector?, sink?, metrics? })` 为内存态,REST 改不了;**当前实现缺口:插件停用/热重载不会自动清退已注册的插件模板**——改模板语义用新 `key` 避免脏模板残留,彻底清理移交维护窗口重启,并如实写进交接说明。完整测试要点见 `references/testing-and-acceptance.md`。

### 6. 纯 MCP 开发、热加载与生效验证步骤

1. **生成与写盘(纯 MCP)**:
   - 调 `aw_plugin_scaffold`(`{ name, title?, description?, toolName?, withClient?, confirm: true }`)在宿主实际扫描的 project 目录生成骨架并自动触发首次热重载。插件名 `^[a-z][a-z0-9-]{1,31}$`,**不得与已有 builtin 同名,禁止写 `mcp-adapter` 自身**(工具层硬拦防自断 MCP 通道);若目录已有 `index.mjs` 默认拒绝覆盖,确认重建才传 `overwrite: true`。
   - 用 `aw_plugin_write_file`(`{ name, file: 'index.mjs'|'client.mjs'|'i18n.json'|'README.md', content, confirm: true }`)写正式实现。工具自动做:路径 containment/反 symlink 逃逸、白名单文件、`node --check` 语法预检(不通过**不写盘**,零污染)、`i18n.json` JSON 合法性、同目录 tmp+rename 原子替换、touch `plugins-state.json` 触发重载(只改 `updatedAt`,不改 `disabled` 启停数组)。失败时读返回的语法错误行号修代码重写,不要直接写未验证大文件。
   - 若 `enable_plugin_file_write` 未开导致 `aw_plugin_write_file` 返回拒绝,改用本地文件工具写 project 目录并调 `aw_plugin_reload`,或引导管理员在设置里开启该开关——不要找旁路绕过安全开关。
2. **触发热重载**:手写/本地改文件后调 `aw_plugin_reload`(等约 1.5s 并返回最新插件与 failures),或单次 `aw_plugin_toggle({ name, enabled: true })`(注意 toggle 本身改启停状态,只是查看代码重载优先用 `aw_plugin_reload`)。
3. **装载核验**:调 `aw_plugin_list` 与 `aw_plugin_get({ name })`:确认目标插件 `enabled === true`、`scope === 'project'`(除非有意 user),返回的宿主 `failures` 数组里**没有本插件**(有则读 `failures` 里的 `error` 定位 import 语法/依赖/重名问题——插件经动态 import 装载,**不支持 `@/` Nitro 别名导入**,bare 依赖须平台已装,最稳零 import 用 `ctx` 注入)。启停回路再用 `aw_plugin_toggle` enable/disable 往返一次确认可干净回收重载。
4. **注册面与行为实测**:
   - 工具:调 `aw_tools_list` 确认插件工具已进注册表、`available !== false`、来源标识为 plugin;再用 `aw_agent_tool_invoke`(`agentId` 传有权限的频道成员实例 id,`tool` 填工具名,`args` 填参数)实调一次断言返回形状。插件注册工具若设了 `roles`/`references`/`riskClass`,用 worker 角色实例测角色边界拒绝负例(被拒是治理正确行为)。
   - 驱动:用 `aw_daq_list` 与 `aw_dcw_snapshot` 查 `drivers` 是否出现插件 `kind` 且带 `plugin: true`;建测试节点(仅隔离模拟测试线)采样本用 `aw_daq_samples`/`aw_daq_frames` 核对值、点数、时间戳。
   - 插件自定义路由:用 `aw_request` 调 `/api/plugins/<name>/<path>`(按插件 `auth` 带用户 Bearer)验证返回与鉴权负例(未授权请求应 401/403)。
   - 再改一处可观察行为用 `aw_plugin_write_file` 重写 `index.mjs` → 等热重载后重调断言新行为生效——**证明热重载真的换了代码,而不是缓存里的旧模块**。

### 7. 测试与导出正确性(本地可选命令 + MCP 实机核对)

本地有 AWS 仓库与 shell 时可选运行(纯 MCP 远程模式跳过并在报告标 `NOT_RUN`):
```bash
node scripts/test-plugin-lifecycle.mjs
npx tsx --tsconfig .nuxt/tsconfig.server.json --test --test-force-exit tests/plugin-governance.test.ts
```
驱动/解码器纯逻辑可写不依赖平台实例的单元测试(用例覆盖正常值、畸形报文、超时/抛错不返回假值)。镜像与导出核对五要素:
- **值**:样本值 = 构造/注入值(容差内),非 0/常量/上一批残留;可用 `aw_sim_signal_manual` 改已知源值看平台样本跟随。
- **量**:窗口行数与周期匹配;向量点数核对(rawPoints 与 normalized 点数双记);图像帧数与宽高符合。
- **时间**:时间戳在窗口内、单调递增。
- **标识**:line/product/recipe/run 标签与当前批次一致。
- **对象键与清单**:图像 `meta.objectKey` 内容可取回且非空;导出 CSV 核对列名与行数,manifest 无 sha256 时自行计算——不用「文件存在」冒充「内容正确」。时序核对用 `aw_daq_samples` 与 `aw_daq_frames`。

### 8. 发布清单与浏览器面板要点

- `docs/plugins.md` §十三逐项核对:manifest `name`/`version`/`auth`/`client` 齐;`settings` 均带 `default` 且类型合法;`i18n.json` 的 `labelKey`(`plugin.<name>.settings.<key>` 命名空间下 `settings.<key>`)与面板 `panel.*` 文案在 `zh-CN`/`en` 双语齐备;`configGroups` 声明让设置页分组标题可读(否则显示裸 id);`ctx.kv` 私有存储;订阅/定时器/面板定时器全部有清理(面板 `mount(el)` 返回 cleanup 函数 + 订阅 `client:destroy`);README 写明权限与边界。
- **面板 `client.mjs`**:`export function setup(ctx)` 里调 `ctx.ui.registerPanel({ slot: 'plugins.page', name, titleKey: 'panel.title', order, mount(el) { ...; return cleanup } })`(`slot` 可选 `'plugins.page'`、`'settings.plugins'`、`'dashboard.widgets'`)。自包含 ESM 用 `ctx.el` 建 DOM,数据用 `ctx.fetch('/api/plugins/<name>/...')`(同源携带会话 cookie,自动解含 `data` 键的对象)。插件被停用或热重载时前端自动 dispose 回收面板。

## 红线

- 插件不得绕过治理面直写 PLC/数据库;写路径必须走 DCW 网关/HITL/四层限界/频控。
- 不吞异常、不返回假值;`ack` 分级与 `riskClass` 如实标注,不拿 `'read'` 给写工具骗回程桥放行。
- 凭据不写进源码、KV、日志或对话;只进 `secretRef`/环境变量;日志与返回不打印 token 明文。
- 不为让插件生效重启生产宿主进程;不杀进程;builtin 同名不可在 project 覆盖,helper ESM 缓存或模板残留问题移交维护窗口。
- 新数据形态(text/file/音频)不硬塞进 `image` MIME 冒充;如实告知需核心扩展。

## 验收清单

- [ ] `aw_status.mcpEnabled=true` 且 admin 会话就绪;插件落点在 project 目录且 `name` 无内置同名冲突
- [ ] `aw_plugin_scaffold`/`aw_plugin_write_file`(或本地写盘)写入成功且语法预检通过;坏代码未被写进插件目录(可负向验证一次)
- [ ] `aw_plugin_reload`/`aw_plugin_toggle` 后 `aw_plugin_list` 中目标插件 `enabled=true`、`failures` 无本插件
- [ ] 自定义路由、Agent 工具、驱动/解码器/模板按所选扩展面在真实注册/运行面可见且行为正确;工具 handler 返回 `{ text }`
- [ ] `aw_tools_list` 工具注册项正确(含 `riskClass`/`available`);`aw_agent_tool_invoke` 实调与角色负例符合预期;改代码后热重载行为更新
- [ ] 驱动/模板路径做了「值/量/时间/标识/objectKey」五项核对(非「节点建了/文件存在」);插件 API 未越权且返回契约正确
- [ ] 未重启生产宿主;本地测试命令已跑或明确标 `NOT_RUN`;发布清单与 i18n/设置 `default`/`configGroups` 全过
