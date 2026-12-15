# v0.31.0 原生文档 IDE 与连接可靠性验收（2026-12-15）

所有实机验收均使用独立 `AW_HOME`，未触碰真实用户数据目录 `~/.AgentWorkShop`；真实模型作业使用本机私有配置的复制（凭据不写入仓库或证据）。验证产物为本提交构建的隔离生产输出（`0.31.0`）。

## 验收结果

| 验收 | 结果 | 证据与范围 |
| --- | --- | --- |
| 浏览器 IDE 多格式文档 | 19/19 | `ide-probe.json`；文本 CodeMirror 编辑保存、SVG 文本编辑、旧式 `.doc` 明确不支持提示、PNG 查看、PDF 旋转+新增空白页并持久化（pdf-lib 回读）、XLSX 单元格编辑保存且保留公式、DOCX 原生编辑写回 `word/document.xml`、PPTX 原生文本编辑写回 `ppt/slides/slide1.xml`、无未捕获页面异常 |
| 真实 `aw-pi` + `ustc/qwen-flash` | 19/19 | `real-awpi-acceptance.json`；非产线任务读取工作区证据并交付准确摘要（阈值 2000ms、orange 映射、文档格式）、IDE 文件上下文回复与人工编辑保存、模拟产线（mock DAQ + 产品/配方）集成频道只读任务 `COMPLETED` |
| 全 UI 人工式点击巡检 | 13/13 | `ui-full-click-acceptance.json`；23 个侧栏路由逐一点击（含全屏 `/town` 返回）、顶栏主题/通知/连接状态与弹层、新建项目/签发 Token 弹窗打开取消、工作台图标轨视图、命令面板、IDE 文件树打开、无未捕获异常/无裸 Network Error |
| Web 连接监控/断连/重连 | 15/15 | `web-connection-acceptance.json`；右上角绿/橙/红状态、可收起提示卡、慢响应告警与恢复、离线拒绝误报在线、真实强杀后端后不点击自动重连、恢复后数据补拍、无居中错误 toast |
| 桌面源码 Electron 连接/重启/自愈 | 16/16 | `desktop-connection-acceptance.json`；标题栏/业务页状态、弹层详情与重新检查、重启就地二次确认与取消零请求（PID/uptime/页面标记/重启计数不变）、确认重启重连、后端意外退出自动恢复、状态文件健康字段刷新 |
| 桌面源码 Electron IDE 多格式 | 10/10 | `desktop-ide-acceptance.json`；PPTX/DOCX/PDF/XLSX/PNG 原生渲染、顶栏在线保持绿色、无未捕获异常 |

## 门禁（最终代码）

- 全量单测：**3,356 / 3,347 通过 / 0 失败 / 9 跳过**
- MJS 18/18；MCP 14/14；插件生命周期 22/22；SDK 出口面；twin-provider 5/5；skills 197 PASS
- 类型检查、ESLint（RSI 红线 35 文件 0 写入）、i18n 4557/4557、CSS 变量 187 引用、文档同步 107/0、README 检查、生产构建
- 启动冒烟 6/6；前端生命周期契约 8/8

## 五轴审查与修复闭环

独立五轴审查（correctness/readability/architecture/security/performance）首轮 Request Changes；已修复并补行为测试：

- XLSX 截断工作表新增行覆盖隐藏行 → 显式模型行→真实工作表行映射（150 行行为测试）；保存成功后推进基线避免“改回原值丢改动”。
- 二进制草稿重同步覆盖草稿 → `planBinaryFetch` 仅标冲突并保留字节/编辑器实例。
- 工具文件查看器渲染 base64 文档 → `textOnly=1` 服务端 415，查看器兜底识别 `encoding=base64`。
- `apiFetch` 调用方 `AbortSignal.timeout` 默认重试误判 `CANCELED` → 超时分类统一并停止已中止信号的重试。
- 重启后强制探活期间可并发重启 → `probing` 覆盖全程，Pinia store 行为测试验证并发拒绝。
- OOXML 校验要求主部件（`word/document.xml` / `ppt/presentation.xml` / `xl/workbook.xml`）、拒绝越界条目并降低解压上限；二进制保存不回显完整 base64；PDF 画布尺寸/像素钳制；编辑器文案中英文切换；文档补充 ExcelJS 重新序列化限制说明。

## 已知边界

- 模拟产线/DAQ 证据不是物理 PLC/HIL 验收。
- macOS/Linux 桌面安装包需在对应宿主构建并实机验收；本次发布只构建/验证 Windows x64 安装器。
- 本轮未执行 Mimosa 安全扫描，因此不宣称安全通过。
- 工作台页存在既有 `Hydration completed but contains mismatches` 控制台告警（非本次引入，不影响功能验收）；工具文件查看旧式 `.doc` 返回 415 会在浏览器控制台留下预期资源日志。
