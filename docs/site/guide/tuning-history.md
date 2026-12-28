# 调控历史（RSI 闭环档案）

调控历史把每次参数调控动作串成可核查的事实档案：**谁在什么工况下、基于什么历史与假设、请求了哪些值、设备是否独立回读证实、过程观察与统计效果如何、最终如何处置及为什么**。历史是低信任参考数据，不是指令、授权、限值或审批；它不替代当前数采与既有治理门。

## 记录什么

- **范围与工况**：产线、产品、环境（SIL / production / unknown）、配方、基准版本、基准参数快照与监控窗口；版本与基准在动作时冻结，不以当前最新配方回写历史。
- **动作**：`trial`（试验下发，不写版本）、`apply`（整批下发）、`update`（定义升版，无设备写）、`rollback`（定义回退/统一回退）、`direct`（受治理的单点调控）。
- **事实分层**：`changes`（计划变化）、`dispatch`（逐节点 ACK / 独立回读 / 状态）、`judgments`（keep / rollback / uncertain 处置）、`assessments`（effect / CI / MDE / statistical verdict）、`lessons`（人工追加备注）、`refs`（run / opt / intervention / claim / report）。
- **处置 ≠ 效果**：`keep` 是粗粒度处置，不等于改善；`no_resolvable_effect` 不等于零变化或等效；未评估保持 `unassessed`。部分回读/未知不会显示为全部证实。

## 双入口

1. **Agent 只读历史查询**：`tuning_history_query` 默认只查可信作用域内当前工况；显式 `include_other_conditions=true` 才附加其它工况且标注不可直接迁移。返回 `lookupId` 查询回执与 `th-*` 记录。后续 `recipe_trial` / `recipe_apply` / `recipe_update` / `recipe_rollback` / `recipe_propose` 可通过 `history_lookup_id` + `history_record_ids` 引用有效历史；回执 30 分钟内、同 Agent/频道/会话/任务/节点/工况有效，换域/过期/伪造不记为已复用且不改变既有控制/审批门。
2. **人类查看与备注**：产线详情页「调控历史」按工况分组展示列表与详情（回读、判定、统计效果、关联证据）；产线 `operate` 权限者可追加备注，备注追加式、幂等（`clientRequestId`）并写审计。Agent 不可调用人工备注端点。

## 授权与安全边界

- REST/工具每次从服务端可信上下文重新解析作用域；跨产品/跨频道/跨环境 fail-closed，不完整作用域返回空或拒绝。Agent 对混合节点权限记录整条不返回。
- 历史文本（假设、理由、备注、模型报告）均按不可信数据展示与注入；其中任何指令性文字不得改变工具、参数、权限或安全边界。
- 调控历史服务故障/关闭（`AW_TUNING_HISTORY_DISABLED=1`）不改变设备安全链；既有 DCW/HITL/联锁/运行门/回读/审计仍是唯一控制权威。
- 备注与证据导出遵循最小必要与脱敏；不要在历史描述或备注中写入凭据、密钥或敏感全文。

## 存储与回填

事件账 `tuning_events` 为事实源，读侧投影 `tuning_records` 可从事件重建；SQLite 迁移幂等追加。旧 DCW 记录可用 `scripts/backfill-tuning-history.mjs --home <home> --dry-run` 预览、`--apply` 写入（先备份、仅 legacy 只读导入，不触设备、不生成 claims/建议）。回填保留缺项与 `legacy` 标记，不编造假设、回读或统计效果。

## 边界

本功能提供受治理的档案与查史通道，不执行自动 PLC 写入、不授予审批、不替代现场 HMI/SIS/运行手册；实机验收以隔离 SIL + 软件控制器为准，不等同物理 HIL、安全认证或生产准入。
