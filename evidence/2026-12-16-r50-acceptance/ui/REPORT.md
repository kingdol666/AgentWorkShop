# R50 桌面端 UI / 业务按钮 / HITL 验收（G004）

日期：2026-12-16
环境：源码 Electron 桌面壳 + 本地生产构建（`http://127.0.0.1:59861`，CDP `9336`），隔离 `AW_HOME=D:/tmp/aw-r49-line-demo/home`。
数据库：隔离演示 home（未触碰用户真实 `~/.AgentWorkShop` 数据，未更新/重启安装版桌面端）。

## 结果总览

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 主巡检（23 侧栏路由点击 + 弹窗取消零请求 + Popconfirm 取消零请求 + 页签/动作/Console/IDE/Town） | **73 / 73 通过**，0 页面异常 | `ui-interactions-v2.json`, `ui-interactions-v2.log` |
| 详情/子路由业务按钮补充巡检（Agent 模板库、Channel 模板、定时任务、产线详情、资料空间详情、数采节点详情、EDA 看板） | **11 / 11 通过** | `ui-extra-v2.json`, `ui-extra-v2.log` |
| 路由全量渲染巡检（23 侧栏路由 + 详情/子路由，共 31 条） | **31 / 31 正常**，0 pageerror / console error / 失败横幅 | `route-sweep-v2.json` |
| computer-use 真实指针点击复核 | **3 / 3 通过**（侧栏跳转、模板管理弹窗开/关、删除 Workspace Popconfirm 取消） | `cua-click-verification.json`, `daq-template-modal-with-close.png`, `workshop-overview.png` |
| 后端连接面板“重启后端”流程（内嵌 UI） | 通过：确认框呼出 → 确认重启 → 约 15.7s 后端恢复 → 页面重连正常 | `restart-backend.script.txt` 执行输出 |
| R50 真实会话 + HITL 拒绝/批准 | 通过（详见 `../real-chat/real-chat-summary.json`） | 非产线真实对话流式渲染；产线 HITL 拒绝真正拒绝零写入；批准真正放行并回读设备值 |
| 产线 5 步闭环控制 | 通过 28/28（详见 `../line-closed-loop/REPORT.md`） | 配方 v2、lastGood、质量指标收敛 |

## 本轮发现并修复的真实 UI 缺陷

1. **数采中心 · 模板管理弹窗无法通过按钮关闭**：原弹窗只有「重置 / 保存模板」，无显式关闭/取消控件（点击遮罩 emit close 但父页面未监听）。修复：弹窗补「关闭」按钮并 emit `close`，`app/pages/daq/index.vue` 监听 `@close` 关闭弹窗。回归测试 `tests/daq-template-modal-close.test.ts`。
2. **产线操作页「系统」分类筛选必为空**：`kind=analysis`（分析留痕）被兜底归入「系统」，但「系统」筛选向服务端发送 `kind=system`，返回空结果。修复：新增独立的「分析」分类（图标/中英文文案/筛选项/时间线顺序/CSS 映射），`analysis.*` 正确归类为分析，点击统计 chip 可按 `kind=analysis` 命中。回归测试 `tests/operations-analysis-category.test.ts`。

## 重要交互口径验证

- 破坏性/移除操作统一就地 `Popconfirm`，取消零写请求（Workspace 删除、Agent 模板删除、控制节点删除、资料空间删除、数据分析删除、API Token 吊销、数采暂停全部采集、用户管理等）；产线删除为带“级联清理”选项的多步确认弹窗，同样验证取消零请求。
- 所有弹窗/抽屉均验证打开→取消/关闭且取消阶段零写请求（新建 Workspace、工作区设置、新建项目、产线编辑/新建/删除、模板管理、添加节点、新建数据集、新建草稿、记忆查看、资料空间创建/重命名、人工记录、修订报告、Token 签发/重命名、授权管理、Agent 模板、Channel 模板、定时任务、添加控制模板/节点等）。
- 行内交互（日志/分析详情展开与收起、安装日志展开/收起、命令面板 Esc、IDE 文件树打开、A2A 抽屉、数字孪生视角工具等）逐一点击通过。
- 直接业务动作验证：数据管理选点查询→另存派生数据集（POST `/api/workshop/eda/derived` 2xx 并出现派生提示）；EDA 工坊查询→保存图表→删除 Popconfirm 取消零请求→确认删除清理（临时图表已清理，`eda_charts` 为空）。
- 说明：巡检前曾向隔离演示 home 追加 1 次派生任务记录（`eda_runs` 计数 8→9），属于验收动作副作用，位于隔离 home，不影响用户真实数据。
