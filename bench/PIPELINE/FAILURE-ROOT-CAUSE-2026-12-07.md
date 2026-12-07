# 失败根因判定：系统问题还是测试问题

- 日期:2026-12-07
- 对象:quick pipeline 的 FAIL（51 pass / 6 warn / 0 fail）

## 判定结论

**两个触发硬门的项都属于测试/环境侧，不是产线系统缺陷。** 核心检查 0 fail。

## 证据一：可辨识性门禁（line-1-loop / line-2-loop）

代码：`server/services/workshop/agents/industrial/identifiability-tools.ts:78-86`
数据源：`server/services/workshop/aml/intervention-ledger.ts:335-343`

```ts
const blockedVerdict = recentBlockedVerdictEvent(controlNodeId)
if (blockedVerdict) { ... 拒绝新激励 ... }
```

```ts
const windowMs = ... suggestedWindowMs ...
const elapsed = Date.now() - Date.parse(last.ts)
if (elapsed >= windowMs) return null   // 过期即放行
```

台账实查（`data/workshop.sqlite` → `intervention_events`）：

- 节点 `dw-bc6d62eb`：2026-12-06T23:52:36 判定 `underpowered`（path=agent）
- 16 秒后（23:52:52）同幅再次激励被门禁拦下
- 消息里的“≈0 min / 已过 1 min”是四舍五入显示（窗口约 20–45 s，经过 16 s），数学判定正确，不是单位 bug

结论：quick 脚本要求 3 轮快速同幅激励，第 2 轮被判“欠功效”后，第 3 轮被安全门禁拦下——这是**设计内行为**。代码与文案都提供了显式开关：`AW_IDENT_GATE=0`。

## 证据二：biax inspect 驱动自检（driver tests: inspect✘）

代码：`server/api/workshop/daq/test-driver.post.ts:26-28`

```ts
cfg.allowPrivateHost = process.env.AW_TEST_DRIVER_ALLOW_PRIVATE === '1' ? 'true' : 'false'
```

实际 HTTP 驱动：`server/services/workshop/daq/drivers/http.ts:34`

```ts
assertSafeHttpUrl(..., { allowPrivateHost: cfg.allowPrivateHost, legacyAllowPrivateWhenUnset: true })
```

实测：

- 基础设备 `dev-inspect-http` 的 test-driver 也返回同一错误：
  `HTTP 请求失败: 目标 127.0.0.1 解析到内网/环回地址... SSRF 防护拒绝`
- 说明不是 biax 专有缺陷，而是 test-driver 接口的**安全加固**（2026-10-28）强制私有地址为 false
- 真实采样驱动在字段缺失时沿用 legacy 放行，所以 integrated 的 HTTP 采样正常

结论：测试进程没有设置 `AW_TEST_DRIVER_ALLOW_PRIVATE=1`，自检被 SSRF 防护拒绝；属**测试夹具配置缺失**，不是驱动/采集缺陷。

## 要让 quick 全绿需要的环境

1. 服务端启动时设置 `AW_TEST_DRIVER_ALLOW_PRIVATE=1`（驱动自检放行环回）
2. 测试用新 seed / 干净节点，或等待可辨识性冷却窗过期；bench 可设 `AW_IDENT_GATE=0`

## 本轮新验收（同一运行实例，未重启）

应用自 2026-12-06 22:58 冷启动后持续运行（验收时 uptime ≈ 3.1 h），仍为：

- `mode=embedded`、`degraded=false`、`storage=sqlite-emulated`
- Docker 依赖保持停止

产线第三轮（真实 modbus-tcp）：

- 产线 `ln-12d5e20a` / 产品 `pd-9c79b36c` / DAQ `dn-7ec9fbb4` / DCW `dw-5e6bdf18` / 配方 `rc-2d306be3`
- 频道 `6d7c965b-8179-4ce4-a168-238eb2e1c503`，Agent `c26eac1c-aa74-4d7f-9370-bab24fcb98ed`
- 采样 29 点，均值 199.986 ℃
- 写入 207.9 → `ack=readback-verified`，回读 207.9
- 越界 250 → `400 RECIPE_LIMIT_EXCEEDED`
- `line_status`：运行中，批次 `rr-5c603`，已打标 29 样本

非产线：

- 通用频道 `c8fffa02-10dd-44fb-8be8-015c32958b86`，Agent `50ce7e0f-03bc-4812-83b3-78c556b35883`
- `line_status` 被拒：“通用频道不开放产线工业工具。”
- 148 项工具清单可读，模式门在调用层生效

## 备注：重启操作

本轮两次尝试重启桌面端均触发设备权限确认并等待超时（各 1 小时），未执行成功；应用仍是 22:58 冷启动的同一实例，健康、内置后端与采集均正常。后续若需再重启，需在设备侧放行进程控制权限。
