# 数控读写集成

v0.7 起,每个数控(DCW)节点都是一条**读 + 写一体的工艺参数通道**:写,是把工程量
设定值经换算下发到 PLC 并同址回读校验(既有能力);读,是把 PLC 当前值经同一套换算
取回展示 —— 在数控界面、数字孪生面板与 Agent 工具面三处,设定值(SET)与实际读数(ACT)
并排可见。

```
SET(设定值)                          ACT(实际读数)
用户/Recipe/Agent ──写──▶ PLC 寄存器 ──读──▶ 数控页 · 孪生面板 · Agent
      换算/标定/回读校验        解码/标定
```

## 三种读法

| 方式 | 触发 | 适用 |
|---|---|---|
| 周期读 | 节点元数据 `readIntervalMs`(缺省 5000ms;`0` = 关闭) | 产线常态:孪生/数控页持续看到 PLC 当前值 |
| 手动读 | 数控页行内「读取」按钮,或 `POST /api/workshop/dcw/:id/read` | 现场调试、按需核对 |
| Agent 观察 | `line_context` / `my_industrial_nodes`，以及适用的 `daq_query` | 在授权范围内核对当前上下文与数据 |

读是被动观测:不受控制网关暂停与产线运行门控的限制(任何时候都允许「看表」),
失败只记 `lastReadError` 供悬停查看,绝不污染写状态机,也绝不向 PLC 写任何值。

## SET / ACT 对照

- **数控详情页**:节点表新增「PLC 读数」列 —— 读数 + 最近读取时间 + 「读取」按钮;
  读失败的行显示点线提示,悬停可见原因。
- **数字孪生面板**:每张设备卡的智控通道在 SET 值下新增 **ACT 行**(绿色实时读数),
  与 DAQ 通道同一套控制室视觉。
- **一致性判定**:读回值经与写链路对称的标定解码(transform)换算成物理量；应结合授权的设备回读和现场证据判断是否与设定一致。

添加节点向导与节点编辑中可设「周期读(ms)」;`mock` 驱动的读数来自模拟 PLC
(掉电保持,与真实寄存器语义一致)。

## Agent 读写一体

```text
line_context / my_industrial_nodes    # 在授权范围内了解产线和节点
recipe_propose                       # 提交候选供人工审批
```

Agent 直调 `dcw_control` 已禁用，调用会被拒绝；`dcw_read` 不是可用的 Agent 工具。需要变更时使用经授权的配方路径，并核对设备回读、journal 和 DAQ 响应；不要将内部受治理探索写入等同于 Agent 直写。

## 写入频控与失败语义

在线点位写(`source=agent/manual`)有 60 秒最小间隔与写保持窗,但**只认成功的下发**:

- 每次写尝试记录 `lastAttemptAt`(含失败);`lastWriteAt` / `lastAckAt` 只在设备证实/受理时更新。
- **失败写不占用 60 秒窗口** —— 断链恢复后可立即重试;失败后仅有 5 秒冷却,防无间隔重试轰炸。
- 节点视图同时暴露两个时间,界面/WS 事件按 `ok` 分别更新;旧快照自动兼容。
- 配方试验/配方下发/回退走专用路径,不受 60s/单步卡控,边界是配方窗口(见[配方版本](recipe-versions.md))。

## 自动保写安全锁

> 以下行为随 v0.13.0 发布，但历史验收结果不能单独证明其有效性；涉及物理写入时仍需按现场联锁与 HITL 流程复核。

每次驱动写入前,节点同步持久化 `holdBlocked=true`;持久化失败则拒绝下发。写入失败、超时、进程中断或仅获链路 ACK 时,自动保写保持暂停,重启也不会重发旧设定。节点卡显示「自动保写已暂停」;该状态不等于设备已停止,须核实现场。

仅后续一次仍获授权的经治理写入获得 `readback-verified`、有限且在正常容差内的设备回读后,自动保写才恢复。任务中止后迟到的设备证实只作为证据,不解除锁。普通读取、启停节点和仅有 transport ACK 都不能解除。MQTT/HTTP 等仅链路 ACK 的驱动,包括配方层事后补验,目前不会解除此锁;没有安全的人工解除接口。现场应先由授权人员核实并建立可验证回读及恢复流程,在此之前保持自动保写暂停。此策略改变仅下行通道的既有保写行为,投入使用前须按设备工艺验证。

此锁针对单节点写入结果不确定,不把频道任务恢复 hold 自动映射为整条产线停线或其他节点保写暂停。

## 驱动支持

| 驱动 | 读 | 写 | 说明 |
|---|---|---|---|
| Modbus TCP / RTU | ✅ | ✅ | 读保持寄存器(数据类型/字节序与写一致),连接池与排队复用 |
| OPC UA | ✅ | ✅ | 读节点值(会话池复用) |
| mock | ✅ | ✅ | 模拟 PLC 掉电保持,验收链路用 |
| MQTT | 可选 | ✅ | 配置 `readTopic` + `readJsonPath` 才有回读(订阅状态主题,命中 5s 内缓存);未配置时无补验通道,批次/配方写如实判 `unverified` |
| HTTP | 可选 | ✅ | 配置 `readUrl` + `readJsonPath` 才有回读(独立 GET);未配置时无补验通道,批次/配方写如实判 `unverified` |

### MQTT 下发报文模板(jsonTemplate)

设备要求单条命令里带**嵌套/多字段**时,用 `jsonTemplate` 取代 `jsonKey`:

```json
{
  "driver": "mqtt",
  "driverConfig": {
    "host": "127.0.0.1", "port": 1883, "topic": "factory/line1/cmd", "qos": 1,
    "jsonTemplate": "{\"cmd\":\"set\",\"params\":{\"temp\":{{value}},\"hold\":8}}",
    "readTopic": "factory/line1/state", "readJsonPath": "setpoint"
  }
}
```

- `{{value}}` 会被替换为本次下发的**有限数字**,可出现多次;静态字段原样保留。
- 载荷三档优先级:`jsonTemplate` > `jsonKey`(`{"键":值}`)> 裸数值;**`jsonTemplate` 与 `jsonKey` 互斥**。
- 模板在**创建/PATCH 时**即校验:缺占位符、渲染后不是合法 JSON、超过 4KB 一律 400 ——
  坏模板不会留到写入期,更不会把畸形报文发给设备。
- 渲染结果会 `JSON.parse` 后规范化再 publish;真实设备端按自己的字段解析(示例中的
  `params.temp`/`hold`)即可正常收到。
- 回读仍走 `readTopic` + `readJsonPath`;手动单点写回执为 `transport-ack`(如实分级),
  批次/配方写由写后验证器 `readNow` 提升为 `readback-verified`。

真实链路验收:`scripts/dev-modbus-simulator.mjs`(1502 端口从站,40021+ 为写入即保持的
设定值组)配合 `scripts/_dbg-dcw-read-rest.mjs` 与 `scripts/_dbg-agent-dcw-rw.ts`,
对真实 Modbus TCP 做写→读 roundtrip,不依赖任何 mock。
