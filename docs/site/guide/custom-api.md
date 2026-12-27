# 自定义 API 集成（Postman 式标准化接口）

自定义 API 让 Agent 按统一入参标准调用外部数据库或业务系统的 REST 接口（区别于内置的 `daq_query` 历史查询）。管理员在数据管理台像填 Postman 一样定义一个接口：方法、URL、请求头、请求体、参数表；需要 Agent 每次传入的参数和写死的固定参数分开标注。Agent 只需要知道工具名 `custom_api_query` 和「Agent 参数」，认证 token、租户这类固定参数由平台装配，Agent 看不到也改不了。

入口：数据管理台 `/data` →「自定义 API」页签（页签不是 URL 参数，直接点开即可）。配置落在 `<数据目录>/custom-apis.json`（原子写入，重启后保留）。

## 固定参数与 Agent 参数

参数表每一行都有「来源」：

| 来源 | 谁给值 | 典型用途 | Agent 可见 |
|---|---|---|---|
| 固定 | 管理员在配置里写死，平台每次请求自动装配 | 认证头、租户 ID、固定的查询条件 | 不可见；传入或覆盖会被拒绝（`API_PARAM_FIXED`） |
| Agent 传入 | Agent 调用工具时按 schema 传入 | 时间范围、设备编号、请求体字段 | 可见：名称、位置、类型、必填、默认、枚举、描述 |

每个参数有名称、位置（query / path / header / body / form）、类型（string / number / boolean / date）、必填、默认值、枚举与描述。固定参数必须填「值」，只能放在 query / path / header；Agent 参数放在 body / form 时由请求体模板引用。Agent 传了未声明的参数会被拒绝（`API_PARAM_UNKNOWN`），不是静默忽略。

## 配置一个 API 数据源

| 字段 | 说明 |
|---|---|
| 方法 | GET / POST / PUT / PATCH / DELETE；GET 不能带请求体 |
| Base URL + 路径 | 路径里的 `{name}` 由 path 参数填充，未填会被拒绝（`API_PATH_PARAM_MISSING`） |
| 参数（Postman 式） | 见上节，最多 80 个 |
| 请求头 | JSON 对象；值里可写 <span v-pre>`{{SECRET:REF}}`</span> 引用凭据，不落明文 |
| 认证 | none / bearer（`Authorization: Bearer <token>`）/ header（自定义头名，默认 `X-Api-Token`）；token 来自凭据引用名 |
| 请求体类型 | 无 / JSON / Form（x-www-form-urlencoded）/ Multipart |
| JSON 请求体模板 | JSON，<span v-pre>`{{param}}`</span> 由 Agent 参数填充，缺参会拒绝（`API_BODY_PARAM_MISSING`） |
| 超时 / 最大响应 | 默认 15 000 ms（1–60 s）、8 MiB（1 KiB–32 MiB） |
| 响应格式与 dataPath | auto / json / csv / text；`dataPath` 指向 JSON 响应里行数组的点路径 |
| 输出字段 | 最多 100 个：name、path（点路径，支持 `[*]`）、type、unit、description、aggregate |
| 描述 | 注入 Agent 的工具/资源说明——写清楚这个接口返回什么、适合回答什么问题 |
| 绑定产线（可选） | 绑定后该产线的频道成员只读可见这个 API |

凭据只从环境变量或凭据库读取：<span v-pre>`{{SECRET:REF}}`</span> 依次查环境变量 `AW_SECRET_<REF>`（大写，非字母数字换成 `_`）、运行时凭据库、旧版 `secret.<name>` 设置。解析不到时，请求头整个不发送；请求体里的占位符解析不到则直接返回 400——占位符永远不会原样发出去。

### 请求体类型

- GET 请求的请求体类型固定为「无」。
- 选 JSON 时要么给请求体模板，要么至少有一个 body 参数；`in=body` 只在 JSON 下可用。
- 选 Form / Multipart 时才能用 `in=form` 参数。

## 绑定到 Agent

在会话运行实例里给 Agent 添加一条 kind=api 的节点绑定（需要该产线的「仅查看」及以上权限），平台自动注入 `custom_api_query` 工具；频道绑定了产线时，产线下所有 API 对频道成员只读可见。一个可见 API 都没有时，工具会从工具面移除。管理 API：`POST /api/workshop/agent-tools/bindings`（`kind: 'api'`）。

## Agent 工具 `custom_api_query`

| action | 返回 |
|---|---|
| `list` | 可见 API 及各自的 Agent 参数 / 固定参数位置 / 输出字段（固定参数不显示值） |
| `describe` | 某个 API 的标准入参契约：方法 + URL、每个 Agent 参数（位置/类型、必填、默认、枚举、描述）、输出字段、调用模板 |
| `stats`（默认） | 每个数值输出字段的 count / min / max / mean / std / p50 / p95 / first / last / Δ，外加样例行 |
| `rows` | 按输出字段映射后的行（`limit` 默认 20，最大 50） |
| `raw` | 原始响应文本（`raw_max_chars` 默认 4000，最大 20000）；二进制响应提示改用 export |
| `export` | 把原始响应落到 `<数据目录>/api-exports/<exportId>/`，附 `mapped-rows.json` 与 `manifest.json`（含 sha256） |

工具参数：`api_id`、`action`、`params`（Agent 参数对象）、`limit`、`raw_max_chars`、`file_name`。授权只读：未绑定、越权、停用、私有地址、非法参数一律 fail-closed。

### 入参契约（describe）

Agent 不需要读配置页，`describe` 一次就能拿到调用标准，例如：

```text
GET https://api.example.com/v1/lots?tenant=…（固定）
Agent 参数: lot_no(query/string)，必填，描述=批次号
固定参数(1，无需传入): tenant(query)
输出: thickness=thickness(number,μm)  defect_rate=qc.defect_rate(number,%)
```

## 连通测试与请求/响应查看器

每张 API 卡片的「连通测试」只需要填 Agent 参数，固定参数和认证头由平台装配。下方按 Postman 的方式显示实际发出的请求（认证信息脱敏）与收到的响应：方法 + URL、请求头、固定参数、本次传入的 Agent 参数、请求体、响应状态 / 响应头 / 响应体预览，以及按输出字段算出的统计。非 2xx 响应如实回显，不算测试失败。对应接口：`POST /api/workshop/custom-apis/:id/test`（管理员）。

## 出网安全边界

- 只允许 `http` / `https`；URL 内嵌用户名密码、`localhost` 与 `*.localhost`、环回 / 私网 / 链路本地 / 保留 / 多播地址一律拒绝。
- 域名先解析出全部地址，任何一个不是公网地址就整体拒绝；连接固定到已校验的地址（防 DNS rebinding）。
- 重定向逐跳重新校验，最多 3 跳；超时 1–60 s，响应体上限 32 MiB。
- 可选出网代理 `HTTPS_PROXY` / `ALL_PROXY`（仅 http CONNECT），代理不改变目标校验。

## 管理 API

| 方法 | 路径 | 权限 |
|---|---|---|
| GET | `/api/workshop/custom-apis` | 已登录 |
| POST | `/api/workshop/custom-apis` | 管理员 |
| GET | `/api/workshop/custom-apis/:id` | 已登录 |
| PATCH / DELETE | `/api/workshop/custom-apis/:id` | 管理员（删除会同时移除指向它的绑定） |
| POST | `/api/workshop/custom-apis/:id/test` | 管理员，请求体 `{ "params": { ... } }` |

```bash
# 连通测试：只传 Agent 参数
curl -X POST http://localhost:3001/api/workshop/custom-apis/api-1a2b3c4d/test \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"params":{"lot_no":"A-2026-1218"}}'
```

## 验收

自动化回归（`tests/r66-custom-api.test.ts`、`tests/r67-custom-api-interface.test.ts`）覆盖固定参数不可覆盖、未声明参数拒绝、GET 带体拒绝、form 回显、`describe` 契约、连通测试查看器与严格出网拒绝；v0.38.0 发布前在桌面实机复跑 10/10。外部公网接口的真实连通取决于目标服务，不在平台验收范围内。
