# 产线级权限（用户 × 产线三态授权）

AgentWorkShop 对工业数据（数采/数控）实施**产线级**访问控制。每个用户对每条产线处于三种状态之一：

| 状态 | 数采节点 | 数控（写控）节点 | 可见性 |
|---|---|---|---|
| **无权**（普通用户默认） | 隐藏 | 隐藏 | 后端不返回该产线数据——产线运营 / 数采中心 / 数字孪生均不可见 |
| **仅查看** | 只读 | ✕ | 产线可见、实时值可看；不可写控、不可下发参数、不可绑定设备 |
| **可操控** | 读取 | 读取 + 写入 | 全量能力：设定值下发、参数下发、设备绑定 |

只有 `admin` 不受授权约束（全量全权）。`editor` 与普通用户一样按产线授权：未授权产线对其不可见，写控需「可操控」。

创建产线、数采节点、写控节点仅限 `admin`（其他角色返回 403 `FORBIDDEN_ROLE`）；修改节点的接入与安全限界同样仅限管理员：数采节点的 `driver`、`driverConfig`，写控节点的 `driver`、`driverConfig`、`transform`、`min`、`max`、`decimals`、`stepLimit`、`writeLockSeconds`、`lineId`。普通用户即使被授予「可操控」也只能下发与操作，不能改接入拓扑。

## 管理者与所有者（v0.37.0 起）

授权档位在「仅查看 / 可操控」之上增加了 **manager（产线管理者）**：创建产线的用户自动成为该线的 owner 并拥有 manager；超级管理员（`admin`）不受产线授权约束。

| 档位 | 数采节点 | 写控节点 | 产线管理（编辑 / 删除 / 授权） |
|---|---|---|---|
| 无权 | 隐藏 | 隐藏 | ✕ |
| 仅查看 | 只读 | ✕ | ✕ |
| 可操控 | 读取 | 读写 | ✕ |
| manager | 读取 | 读写 | 本线：编辑 / 删除 / 查看与分配权限（不能授予 manager，不能改自己的授权） |
| 超级管理员 | 全部产线 | 全部产线 | 全部产线，不受授权限制 |

有效访问模式仍是 none / readonly / operate（manager 视为 operate）。产线级权限接口：`GET` / `PUT /api/workshop/dcw/lines/:id/permissions`；非超级管理员的管理者只能分配「仅查看 / 可操控」，越权返回 403（`ADMIN_REQUIRED` / `LINE_SELF_GRANT_DENIED`）。

## 管理入口

管理员登录后，侧边栏出现「**权限管理**」（`/permissions`，仅 admin 可见）：

1. 用户表：全部注册用户（角色 / 状态 / Channel 数 / 已授权产线摘要），支持搜索。
2. 点「授权管理」进入用户详情：
   - 基本信息（邮箱 / 角色 / 状态 / 注册时间）；
   - 该用户创建的全部 Channel；
   - **产线授权矩阵**：每条产线一行，三态单选（无权 / 仅查看 / 可操控），批量保存。

## 强制点（数据面，而非仅前端隐藏）

- 列表接口（`GET /api/workshop/daq`、`GET /api/workshop/dcw`、`GET /api/workshop/dcw/lines`）按授权过滤——无权产线的节点与产线信息**不会离开服务端**；
- 写控端点（设定值下发 / 连接测试 / 设备绑定 / 数采参数下发）按产线模式校验，越权返回人话 403（如「该产线为仅查看权限:只读数采可见,写控/操作需管理员授予『可操控』」）；
- Agent ↔ 节点绑定：数采绑定需「仅查看」及以上，写控绑定需「可操控」；
- Agent 写授权三轨：`kind='dcw'` 节点绑定 = **点位写授权**（对当前活动配方的 trial/apply 生效；绑了 dcw 即把下发收窄到这些点位，未绑任何 dcw 时持配方级授权默认全参数可发）；`kind='recipe'` 配方绑定 = **单配方操作权**（含版本写入/回退）；`kind='line-recipe'` 产线配方管理权 = 对该产线**全部配方**（含未来新建）可 查看/新建/修改/回退（nodeId 字段 = 产线 id，授予需「可操控」，首绑 manual）。直写工具仍恒拒；
- **控制模式切换需显式确认**：绑定的 `mode` 决定每次写是否要人工批准。`manual→auto` 与 `team_grant_nodes` 授予 `auto` 都必须携带 `confirm: true`，否则拒绝且不做变更；委派默认 `manual`，不继承 lead 自身的 `auto`。每次切换/授予都会写 `binding.mode` 审计；
- **授权与派发分开**：需要时先由 lead 用 `team_grant_nodes` 单独授权自己已绑定的节点，再用不带 `grant_node_ids` 的 `dispatch_task` 派发。携带 `grant_node_ids` 或 `grantNodeIds` 会被拒绝，不创建任务；两步不是原子事务，派发失败不会自动撤销已完成的授权，应检查并按需撤销。agent-token 回程桥因缺少可信回合来源不能调用这两个工具；
- 数字孪生的实体基线来自同一批 REST 接口，未授权产线在孪生界面同样不可见。

## 部署隔离边界（单机同权）

桌面端和默认本机部署按「单机用户同权」处理：具有服务器 shell 权限的用户与 Agent 子进程可能处于同一 OS 账户，不能把 Agent 的 `bash` 工具当作独立的多租户隔离边界。多用户或共享主机部署必须由运维为每个环境分配独立 `AW_HOME`/数据目录、操作系统账户和进程隔离，并限制网络与凭据访问；不要把具有写库或进程控制权的 shell 暴露给不可信用户。平台不宣称单机同权环境满足多用户安全隔离。

## 程序化访问（SDK / 插件）

```js
// SDK REST 客户端（admin token）
const client = createPlatformClient({ baseUrl, token })
const overview = await client.permissions.overview()   // 全量产线 + 用户(含 channels/grants)
await client.permissions.set({ userId, grants: [{ lineId, mode: 'operate' }] })

// 插件 ctx.permissions（宿主注入）
const mode = ctx.permissions.lineMode(user, lineId)          // 'none' | 'readonly' | 'operate'
const visible = ctx.permissions.visibleLineIds(user)          // Set<lineId> | null(全量)
const grants = ctx.permissions.listGrants(userId)             // [{ lineId, mode, grantedBy, grantedAt }]
await ctx.permissions.setGrants(userId, [{ lineId, mode }])   // 写授权(自动广播)

// 授权变更：前端消费 scene 事件，插件订阅 permissions:changed
ctx.events.on('permissions:changed', ({ userId }) => { /* 刷新缓存 */ })
```

授权变更会广播 `permissions.changed`（scene 实时事件，前端经 WS 消费）与
`permissions:changed`（插件事件）。插件侧订阅必须走 `ctx.events.on(...)` ——
宿主给平台事件统一加 `event:` 前缀，`ctx.hooks.on('permissions:changed')` 永远不触发。
