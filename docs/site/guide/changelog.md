## v0.32.7 — 人类追问路由、异步回执会话戳与平台通告唤醒修复；R68 全协议/RSI/非产线实机验收（2026-12-18）

- **R66-F1 根因修复（运行缺陷）**：① `poll_messages` 读即取会抢走手工会话中人类 `require-reply` 追问（原 `isHumanChatDelivery` 仅保护带 `x-aw-source-chat-message-id` 的群聊投递），现泛化为 `isHumanReplyRequest`（无 `from-agent` 且群聊来源或 `require-reply+from-label`），运行时与 HostToolBridge 两处 `poll_messages` 统一跳过，人类追问保留自己的消息回合并走 `platformReply` 落时间线；② diag-bridge 异步回执在 `startDiagnosis`/run meta/`buildReceipt` 透传 `agent.sessionId`，回执按会话校验并落确定性 `pn-<runId>` + `session_id`（修复会话隔离与投递校验）；③ 平台通告 deliver 由仅唤醒已装配实例改为 `wakeAgent` 懒装配唤醒，空闲卸载后的异步回执/平台通告到达即自动起回合。
- **R68 实机验收（最新构建，隔离 home）**：17/17 协议/插件/框架检查 PASS（五协议写控/数采/实时样本 5/5，R61 配置迁移线 5/5，MES REST 本地回环 stub 读/写/独立回读/历史游标分页 5 行，S7 `planned` 显式拒绝，serial 插件就绪且无物理回环时探针如实超时，三插件健康）；真实 `ustc/qwen-flash` 产线 Agent 作业完成 `recipe_trial` 五协议整批调参（HITL `ap-5036a893` 批准，回读 252/47.5/9/29/20，账本锚点 5/5，批次 `rr-c5a57c6f`，`analysis_save` 报告 `ar-500727d4` + 共享记忆沉淀，R66-F1 人工追问独立回合回归通过）；RSI 闭环两轮受治理探索：25s 窗如实判 `underpowered`（新主张保留），40s 长窗（≥3×主导周期）判 `identifiable_effect`（保压 72.0→72.9 bar，effect +0.0570g，95% CI [0.0363,0.0777]，`dcw_judge keep`，`opt-3e4c9fa3`），经验统计 5 条（1 validated+active / 4 candidate），沉淀经验记忆并生成下一轮 72.9→74.7 建议；基于真实 TSDB 批次构建 11,298 行数据集并完成 AML `static_response@1` 模型训练（`job-mxsvv8e9-7hdtj5` done，注册候选模型 `mdl-mxsvv8e9-7hdtj5`）；非产线工作区用 `omp` + `qwen-flash` 通过消息模式开发 `landing/index.html`（20,259B）并以任务模式增量补充 FAQ 与移动端导航（23,831B，任务 `a45bbf12` COMPLETED），桌面 1440 与移动 390 渲染无控制台错误/无横向溢出。
- **验证**：发布门禁（typecheck、lint/RSI 红线、docs 同步、README lint、CSS 变量、i18n、全量单测、unit-mjs、插件生命周期、SDK 出口面、skills、MCP、生产构建、生产启动冒烟）；R68 实机证据与报告见 `D:/tmp/aw-r68/`。

## v0.32.6 — 全协议集成与 RSI 闭环实机验证（2026-12-18）

- **协议覆盖验证**：实验产线以真实协议栈验证驱动矩阵：Modbus TCP、Modbus RTU over TCP 网关、OPC UA、MQTT、HTTP/REST 在写控与数采两侧均为 `real` 驱动，完成连接测试、独立读取、五路实时数采、真实 `ustc/qwen-flash` Agent `line_context`/`recipe_trial` + HITL 审批 + 独立回读/账本锚点 5/5（253℃/48℃/9.2s/28.5℃/19.5s）、`analysis_save` 证据外键及纯配置迁移产线复核。插件另提供 `serial` 串口（RS-232/485，serialport；本机枚举到 COM 口但无物理回环设备）与 DCW `mes-rest` 写桥；西门子 S7 仍为显式 `planned` 桩（未实现）；EtherNet/IP、PROFINET、OPC DA、CAN/CANopen、BACnet、IEC 104 等其他工业协议未内建。
- **RSI 闭环验证**：实机验证一次完整受治理 RSI 优化闭环：已验证并部署的经验（64.8→66.6 bar，effect +0.1063 g，CI[0.0817,0.1308]）及其 exploit 建议（68.4→70.2 bar）驱动真实 `ustc/qwen-flash` Agent 执行 `optimization_explore` + 桌面 HITL 审批，PLC 写入/独立回读 68.4→70.2 bar，25s 响应窗后 `dcw_judge keep` 落新 `identifiable_effect` 主张（effect +0.0885 g，95% CI [0.0675,0.1112]，MDE 0.0356）并沉淀为候选经验；晋升门禁如实要求第二次独立观测才可升级为 `validated`/部署，同时生成下一轮 exploit 建议（70.2→72.0 bar，期望 +0.0944 g，置信度 0.667，2 个证据单元）。
- **验证**：0.32.6 发布门禁（类型检查、ESLint/RSI 红线、docs 同步、README lint、CSS 变量、i18n、单测、插件生命周期、生产构建）；R65 实机验收于版本号更新前的安装版桌面执行：五协议矩阵 22/22 与 RSI 闭环 18/18（`qwen-flash`）。本次发布仅更新版本号/文档/changelog，运行时行为与 0.32.5 相同。

## v0.32.5 — RAG GHR v2 检索适配、分析证据外键与 RSI Beta 旗标排版（2026-12-17）

- **RAG 检索适配**：`kb_doc_search` 先探测 GHR v2 端点（`POST /api/search/hier`，`kb_scope=kbId`）并返回 `mode=ghr-v2`；GHR 缺失（旧版 RAG）/空结果/失败时回落 legacy `/api/search/two-stage`，最后关键词 `/api/kb/search` 兜底并如实标注降级。修复新版 rag-knowledge 2.3 Web 移除 `/api/search/two-stage` 后 rag-bridge 只能走关键词降级的兼容缺口。
- **分析证据外键**：`analysis_save` 工具 schema 补齐可选 `recipe_run_id`（保持严格 `additionalProperties:false`），与 WP-D1 起已支持入库 `analysis_reports.recipe_run_id` 的 handler 对齐，Agent 可把分析报告挂进配方批次证据链。
- **RSI Beta 面板排版**：三个 `AW_RSI_BETA_*` 旗标逐行渲染（`.aw-rsi-beta-flag { display:block }`），修复无间距连排；溯源长文本自动断行（`overflow-wrap:anywhere`、`min-width:0`），320px 视口不溢出；补回归断言。
- **响应式布局与桌面窗口自适应**：所有页面按真实窗口/容器宽度自适应至 320px 手机宽度。小镇视图改用容器查询（`@container town`）切换形态，嵌入控制台的 1024px 窗口不再把底坞卡片挤出屏幕；产线批次表与审计账页在卡片内横向滚动而不再被裁切；配方编辑弹窗栅格列可收缩而不被长选项文本撑破；控制台标题条适配 320px；RSI Beta 溯源长文本自动断行。桌面壳按显示器工作区计算初始窗口并居中，跨重启记忆大小/位置/最大化状态（`window-bounds.json`，异常值夹回可见工作区），在恢复/显示时重新同步内容视图 bounds，最小窗口 640×480。
- **验证**：类型检查、ESLint/RSI 红线、docs 119/0、全量单测 3,437 / 3,428 通过 / 0 失败 / 9 跳过、unit-mjs 18/18、插件生命周期 22/22、SDK 出口面、skills 197/0、MCP 14/14、twin provider 5/5、frontend lifecycle 8/8、i18n、CSS 变量 187；实机桌面验收覆盖非产线真实模型 Markdown 对话/复制、仅靠配置创建五协议产线（Modbus TCP/RTU/OPC UA/MQTT/HTTP）与配方下发/实时数采/节点连通、HITL 批准与拒绝、RSI 闭环证据、30 路由与 1440/390 响应式 0 控制台错误 0 横向溢出；0.32.5 构建版响应式审计 43 路由 × 10 档视口（1920→320）、控制台 7 视图、抽屉/弹窗、小镇容器查询 9/9、GHR v2（mode=ghr-v2 hits=5）+ `analysis_save` `recipe_run_id` 落库双证、五协议读回 5/5 与 RSI 4/4；安装版桌面 0.32.5 复现（详见发布报告）。

## v0.32.4 — RSI Beta 面板旗标渲染修复（2026-12-17）

- **RSI Beta 面板旗标**：只读 RSI Beta 管理面板对布尔旗标的 DOM 节点数组直接渲染，不再经 `String()` 强制转换，修复 Beta 旗标卡片显示 `[object HTMLSpanElement]` 的问题。
- **回归保护**：扩展 `tests/rsi-beta-management-ui.test.ts`，防止 `card()` 再次字符串化 DOM 节点数组。
- **验证**：类型检查、ESLint/RSI 红线、单测与插件测试、Web 验收、安装版桌面 0.32.4 实机核验、刷新截图与最终渲染演示视频（详见发布报告）。

## v0.32.3 — 桌面打包项目插件加载与验收刷新（2026-12-17）

- **桌面打包项目插件**：当进程运行于打包桌面布局（`cwd=AW_HOME`，非源码检出根）时，`modePaths` 将 project 作用域插件目录解析为 `<packageRoot>/.AgentWorkShop/plugins`；随包分发的默认关闭插件（如 RSI Beta 只读面）在显式开启对应 flags 后可被安装版桌面加载，源码检出模式行为不变。
- **回归保护**：新增 `tests/plugin-project-dir-packaged.test.ts`，覆盖检出模式解析、打包回退与非仓库 home 目录下的端到端插件发现。
- **验证**：完整发布门禁、隔离 Web 验收、安装版桌面 0.32.3 实机验收、刷新后的分业务截图素材与带配音/字幕的渲染演示视频（详见发布报告）。

## v0.32.2 — 五协议产线集成、RSI 闭环与桌面复制修复（2026-12-17）

- **协议配置对齐**：DCW 驱动目录补齐 MQTT 状态回读（`readTopic`/`readJsonPath`）与 TLS 配置（`secure`/`caFile`/`rejectUnauthorized`）、HTTP 写回显解析与独立回读（`jsonPath`/`readUrl`/`readJsonPath`）、OPC UA 客户端证书/私钥路径；DAQ MQTT 目录补齐驱动白名单已支持的 TLS 配置；MQTT 布尔配置安全解析表单字符串，`"false"` 不再被误判为真。
- **RSI 闭环**：经验合并持久化合并组成员，参数建议查询把已晋升部署基行下合并兄弟经验的主张计入独立证据单元；过程模型数据集谱系核验遵循 `datasetPolicy.runIds`/`fromMs`/`toMs`，显式选定已确认批次时不再因无关历史批次被拒（`LEGACY_MODEL_REQUIRES_RETRAIN`）。
- **桌面剪贴板**：桌面应用视图权限处理器仅放行 `clipboard-sanitized-write`，修复安装版桌面会话/代码/路径复制按钮；摄像头、麦克风、通知、读取剪贴板等其它权限继续拒绝。
- **验证**：基于真实协议栈与 PLC 模拟器的五协议产线验收（Modbus TCP、Modbus RTU over TCP、OPC UA、MQTT、HTTP）：矩阵 40/40、人工写控 11/11、断链/配置迁移恢复 28/28、真实 `ustc/qwen-flash` 五协议 HITL 批准与独立回读/账本锚点；RSI 两步可辨识性实验、经验合并/晋升/部署与参数建议；非产线与产线对话渲染/审美审计；完整发布门禁与桌面安装核验（详见发布报告）。

## v0.32.1 — 安全加固、可靠性清理与发布验证（2026-12-16）

- **授权与隔离**：频道/会话/HITL 每次请求实时校验收权三态（只读/操作）；项目成果与轨迹按项目及产线授权过滤；AML 作业/训练计划、DAQ 保留期、SPC 控制图、优化器求解与设备孪生执行产线或工作区归属校验；场景/设备事件不再跨工作区泄漏；记忆图谱读写与会话分区按频道及会话权限过滤；本体接口按可见产线过滤。
- **API 与错误契约**：原始二进制/metrics/SSE 路由统一业务信封与服务端错误台账；显式 5xx `AppError` 入账；API、A2A、MCP、插件代理与备份路径的内部错误脱敏；A2A 订阅超时补发 error 事件；MCP 新会话仅允许 POST initialize 并清理失败会话；rag-bridge 阻止 legacy/HTTP 路由访问工作区知识库。
- **治理与系统防护**：最后一个活跃管理员不可降级、禁用或删除；备份失败不再误报成功且备份指标改为 epoch 秒；非管理员运维日志仅可查询授权产线；设置 SSE 仅 admin/editor；CSV 导出防护公式注入；DCW 控制器拒绝缺失/非法动作；监控终止仅允许受管 harness 进程；桌面 chrome 窗口与 IPC 收紧本地文件及 sender 校验。
- **前端错误处理**：`apiErrorMessage` 正确解包 `ApiError` 与网络错误；401 重试比较真实 Bearer token；`narrowFetch` 接 401 统一会话过期；会话发送幂等键仅在刷新成功后清理；compact 使用长超时；配方频道选择按数组解包；Markdown 拒绝反斜杠 URL 绕过；其余原始传输错误统一为人话兜底文案。
- **验证**：类型检查、ESLint/RSI 红线；全量单测 3,409 / 3,400 通过 / 0 失败 / 9 跳过；i18n 4,559/4,559、CSS 变量 187、文档同步 107/0；Web 验收 API 19/19、UI 7/7、29 条路由 0 控制台错误 0 API 5xx；生产构建；真实 `ustc/qwen-flash` 桌面全功能实机验收（详见发布报告）。

## v0.32.0 — ChatGPT 式 Markdown 对话渲染与工具结果面板（2026-12-16）

- **ChatGPT 式消息渲染**：所有 Agent 一般信息与回复消息块（非思考、非工具）统一经安全 `marked` Markdown 渲染器展示，支持标题、列表、任务列表、表格、引用、链接、行内代码与带语言头和复制按钮的代码块；重复的原始 `output` 工件不再以原始 `<pre>` + 展开/折叠块出现；每条回复提供可见复制按钮且剪贴板内容与渲染正文一致（含 `/skill` 调用）；代码与链接中的 @提及/引用保持纯文本，原始 HTML、危险 URL 协议与非 http(s) 图片被拒绝/转义，图片使用 `referrerpolicy="no-referrer"`。
- **工具结果渲染**：完成的工具调用在行内展示状态/耗时与结果摘要，详情面板提供参数、投影结果/错误文本、复制操作与文件查看入口；`AgentToolBlock` 校验新增 `errorText` 防御；命名交付物保持可见，仅抑制与回复正文重复的 `output` 工件。
- **对话界面美化**：ChatGPT 式阅读节奏、更柔和的人类气泡、Markdown 统一排版、可见复制反馈、亮暗主题令牌与窄 IDE 停靠栏适配；共享剪贴板反馈与工件载荷辅助模块减少重复逻辑。
- **验证**：类型检查、ESLint/RSI 红线；全量单测 3,385 / 3,376 通过 / 0 失败 / 9 跳过；mjs 18/18、MCP 14/14、插件生命周期 22/22、SDK 出口面、twin-provider 5/5、skills 197 通过、i18n 4,559/4,559、CSS 变量 187、文档同步 107/0、README 检查、启动冒烟 6/6、前端生命周期 8/8、生产构建；真实 `aw-pi` + `ustc/qwen-flash` 实机验收：非产线回复以流式光标渲染 Markdown 表格与代码块（190 次变更 / 155 次流式更新 / 177 次 Markdown 变更，重复工件 0），回复/代码复制经剪贴板回读验证，工具结果面板与文件查看器已验证；产线只读回合仅调用 `line_context`，渲染 Markdown 表格且无 HITL/写入。

## v0.31.1 — 闭环治理加固、工具链发现与桌面界面修复（2026-12-16）

- **闭环配方治理**：配方更新/回滚后同步会话配方快照与覆盖（含 REST/MCP 直调按最新覆盖刷新范围）；产线未运行时拒绝 Agent 下发与试验；嵌套试验按正确时间窗取数；预检强制参数步限与试验间隔；拒绝重复节点候选避免冻结快照与写入不一致；可辨识性判定等待待定门；判定结果关联干预、经验与本体；产线手动审批策略约束配方写入；本体守卫覆盖配方工具，对未知基线 fail-closed 且批量条件移动按最终状态一致求值。
- **环境与工具链发现**：`aw doctor` 自动发现项目本地编译器（如 `node_modules/.bin/tsc`）与 PATH/系统工具链，并在 JSON 中报告；PATH 探测忽略目录/非可执行文件并正确处理带引号的 PATH 项。
- **桌面界面修复**：数采模板管理弹窗新增显式关闭按钮并接通父级关闭事件；产线操作日志的 `analysis` 类型归入独立「分析」分类并补齐筛选、图标与中英文文案。
- **验证**：全量单测 3,368 / 3,359 通过 / 0 失败 / 9 跳过、mjs 18/18、MCP 14/14、插件生命周期 22/22、SDK 出口面、twin-provider 5/5、skills 197 通过、类型检查、ESLint、i18n 4558/4558、CSS 变量、文档同步 107/0、README 检查、启动冒烟 6/6、前端生命周期 8/8、生产构建；隔离验收：桌面 UI 84/84（主巡检 73 + 详情/子路由 11）、31/31 路由零页面异常、3 项 computer-use 真实指针点击流程；便携环境 30/30 与 `aw doctor` 10/10；真实 `aw-pi` + `ustc/qwen-flash` 非产线对话流式渲染观测、产线 HITL 拒绝/批准实证及 5 步闭环 28/28。

## v0.31.0 — 原生文档 IDE 与连接可靠性（2026-12-15）

- **原生文档编辑**：IDE 工作区接入成熟开源引擎：DOCX 使用 `@docx-editor.dev/vue`（打包字体，保存真实 OOXML）、PPTX 使用 `@pptx-editor.dev/vue`（原生渲染幻灯片并保存 slide XML）、PDF 使用 `pdfjs-dist` + `pdf-lib`（缩放翻页、旋转、新增空白页、调整顺序与删除页面）、XLSX 使用 ExcelJS（可编辑网格并保留未改动单元格与公式）、PNG/JPEG/GIF/WebP/BMP 图片预览；文本/代码同时支持 SVG/MMD/TeX 编辑；不支持的旧版二进制格式给出明确提示而非乱码打开。
- **二进制工作区文件 API 与安全**：会话/项目文件接口支持 base64 文档读写（32 MiB 上限、严格解码、PDF/图片魔数校验、OOXML 主部件与条目/大小校验、拒绝越界条目与过量膨胀、临时文件原子替换、revision CAS 与审计）；二进制保存只回传元数据，工具文件预览请求纯文本模式；CSP 仅增加 `'wasm-unsafe-eval'`。
- **文档状态加固与本地化**：二进制草稿重同步只标记冲突并保留草稿；XLSX 新增行映射到真实已用行之后且仅保存成功后推进基线；文档编辑器按钮/加载/错误文案随中英文 locale 切换。
- **连接优化设计修复**：重启前使旧探活失效并中止、重启后强制新探活；状态变化清除重启确认/错误且探活期间禁用确认；严格区分调用方超时与主动取消；提示卡与连接面板互斥、可收起并恢复焦点，状态灯语义色明确；恢复事件立即刷新轮询；桌面探活 3s 超时与 2s/1s 缓慢阈值、状态原子写入、稳定探活刷新 `checkedAt` 与 lag。
- **验证**：全量单测 3,356 / 3,347 通过 / 0 失败 / 9 跳过；mjs 18/18；MCP 14/14；插件生命周期 22/22；SDK 出口面；twin-provider 5/5；skills 197 PASS；类型检查、ESLint（RSI 红线 35 文件 0 写入）、i18n 4557/4557、CSS 变量 187 引用、文档同步 107/0、README 检查、启动冒烟 6/6、前端生命周期 8/8、生产构建通过；隔离浏览器 IDE 文档 19/19、真实 `aw-pi` + `ustc/qwen-flash` 19/19（非产线作业与模拟产线只读任务 COMPLETED）、全 UI 点击巡检 13/13（23 路由）、桌面连接 16/16 与 IDE 多格式 10/10、Web 连接 15/15。

## v0.30.5 — 后端连接监控、自动重连与启动性能（2026-12-15）

- **连接监控与自动重连**：全局 /api/health 探活（3s 超时、单飞、在线 15s / 失败 1s–10s 指数退避+抖动、页面可见性与网络事件触发）；apiFetch/axios/WebSocket 失败汇聚为探活信号；WebSocket 立即重连并带取票代次守卫；全局横幅与顶栏状态按钮展示延迟、事件循环延迟、重试次数与恢复提示；幂等 GET 默认最多重试 2 次，写操作永不重试。
- **桌面重连与重启**：preload/contract/main 增加发送者校验的后端状态、重连、重启 IPC；重启在本地面板内就地二次确认（取消不发任何 IPC/请求），标题栏状态按钮与托盘支持重连/重启；健康看门狗识别响应缓慢/离线，僵死后端快速停止；侧车意外退出时 2 分钟窗口内最多 3 次自动恢复并重载页面。
- **启动与运行性能**：备份（数据库/对象/轮转）与 AML 目录统计改为异步分批 I/O 且首备错峰 120s；rag-bridge 知识库初始化后台执行不阻塞插件装载；manager restore 分段让出事件循环；请求日志默认只记录慢请求（≥800ms）/5xx；失效 MQTT 订阅与 broker 采用 5s→60s 退避、冷却与告警去重；/api/health 返回事件循环延迟 lagMs。
- **原生依赖锁定**：onnxruntime-node 精确锁定 1.20.1（package.json + pnpm-lock），防止全新安装解析到初始化本地向量模型时崩溃的 1.31.1。
- **验证**：全量单测 3,343 / 3,334 通过 / 0 失败 / 9 跳过；mjs 18/18；类型检查、ESLint、i18n 4554/4554、CSS 变量、文档同步 107/0、README 检查、启动冒烟 6/6、前端生命周期 8/8、生产构建通过；隔离 Web 连接验收 14/14（在线状态、状态弹层、离线横幅、手动与自动重连）、桌面源码 Electron 连接验收 17/17（重启就地确认与取消零请求、确认重启重连、后端意外退出自动恢复）及启动/备份性能验收 7/7（1.3 秒就绪、8,000 文件异步备份期间健康探活最大延迟 99ms、0 次失败）。

## v0.30.4 — 工作区 IDE、文件对话与可点击工具文件（2026-12-15）

- **IDE 工作区**：控制台新增一等 IDE 视图（桌面端默认）：自动展开的工作区文件树、文件搜索、多标签编辑器、面包屑、草稿/保存/revision 冲突保护，并可在当前会话工作目录与已登记项目文件夹之间切换；可从同一入口登记其他本地文件夹。
- **项目文件 API**：新增按项目 owner 隔离、路径安全、revision 校验的文件列表/读取/保存/创建接口，复用符号链接、敏感文件名与大小限制并记录审计。
- **文件上下文对话**：打开文件的工作区相对路径与选区行号作为可移除 chip 附加到对话，服务端校验会话根内路径、写入消息元数据并注入提示词；从其他项目文件夹发起对话会绑定该项目，工作目录不匹配时明确提示。
- **可点击工具调用**：读取/编辑/写入工具块携带经校验的工作区相对路径与限长编辑差异；活动摘要展示已查阅/已执行/已修改计数，点击行打开带行号的文件内容或红绿差异查看器，并可直接在 IDE 编辑器中打开。
- **平台产物命名**：Linux arm64 AppImage 统一使用 `aarch64` 命名，与桌面更新器和发布元数据一致；macOS/Linux 桌面安装包仍需对应宿主构建，本次发布不包含。
- **验证**：全量单测 3,333 / 3,324 通过 / 0 失败 / 9 跳过；mjs 18/18；类型检查、ESLint、i18n 4510/4510、CSS 变量、文档同步、README 检查与生产构建通过；隔离浏览器验收 22/22。

## v0.30.3 — 会话 runtime 与记忆隔离

- **会话 runtime 热重载**：活动 auto/task 会话中归属于该会话的独立 clone 可编辑 runtime 元数据；配置在下一条尚未开始的消息生效，不中断正在运行的回合。OMP 显式模型选择遭拒时不再静默回落。
- **记忆会话边界**：owner REST 工具调用不再猜测并继承活动会话；session 检索按会话精确过滤。授权用户可只读检索已关闭任务会话中的历史记忆；无上下文的 `scope=session` 明确报错。
- **图标与设备资源**：避免把 `i-tabler` CSS 选择器片段误当成图标，并修正设备 GLB 静态 fallback URL，防止重复进入打包产物。
- **任务状态历史渲染**：同一任务的生命周期事件即使被 Agent 输出分隔，也归并回同一条任务状态链，历史消息不再残留“执行中”旧行。
- **跨平台运行环境与桌面构建**：AML/向量运行环境自检与自动部署支持 Windows、macOS、Linux 目标架构，支持代理出口下公开 HTTPS 可续传下载与移动后重建；桌面构建脚本按宿主平台选择 NSIS/DMG/AppImage 与平台本地二进制；桌面更新中心按平台选择安装包，macOS/Linux 仅支持检查下载（应用内自动替换仍仅 Windows）。

## v0.30.1 — 工作台与文档刷新（2026-12-14）

- **会话阅读体验**：用户消息靠右、Agent 正文不套气泡，消息列与输入区共用阅读列；Markdown 标题紧跟正文/表格时仍独立成块，标题带竖线不再并入表格，连续空行不再产生多余换行；表格、编号列表、知识引用与未闭合代码围栏补齐回归。
- **运行看板**：告警与产线状态前置，区分加载中、首次失败、旧快照与确认无告警；延迟返回的告警快照不会覆盖更新的实时告警或已确认记录；活跃告警 KPI 正确显示确认零，而不是未知横线。
- **产线运营安全**：DCW 快照刷新失败时保留上次数据供查看，开跑、恢复与下发禁用；停线与全局暂停保留二次确认入口；Town 提示写入与设备孪生 SET 均走快照新鲜度校验。
- **数采与资料**：历史请求只采用最新一次；资料空间加载失败显示可重试错误态。
- **工作台修复**：目录「查看文件」强制切到文件页签，即使右栏上次停留在检查器。
- **文档**：双语 README 与 VitePress 更新，提供无需模型凭据的 mock 首次对话，并区分源码版本与已发布资产。

## v0.30.0 — 会话侧栏按工作目录分组（2026-12-14）

- **频道作用域会话清单**：点击频道仅加载该频道可见的会话（分页拉全）。
- **工作目录分组**：登记项目各自成组，频道默认目录聚合为一组，平台项目实例按项目分组；旧的按频道拆分移除。
- **悬停菜单**：新建会话（预绑定目录）、查看文件、复制路径、重命名工作目录（owner 校验）、置顶/取消置顶。
- **折叠与持久化**：分组独立折叠；折叠与置顶状态按工作区+频道保存在本地。
- **验收**：全量单测 3,290 通过 / 0 失败 / 9 跳过；隔离实例频道切换跨分页拉全、三组零交叉、五个菜单动作全链路、重命名经 PATCH 往返、置顶持久。

## v0.29.0（未发布）

- **资料空间**：新增「资料空间」页面与会话内选择器。支持上传 PDF / Word / Excel / PPT / HTML / Markdown / 文本 / CSV，上传即解析（分块、标题路径、页码）；解析失败显示明确错误码（如 `ENCRYPTED_PDF`、`NO_TEXT_LAYER`、`UNSUPPORTED_TYPE`）。单文件 25 MiB、每空间 200 份 / 2 GiB，按内容哈希去重；删除后立即退出检索，blob 在 24 小时后清理。
- **空间隔离与权限**：空间归属「个人 + 工作区」双键。默认「仅自己」，可切换「工作区可见」；个人空间可跨工作区在会话中使用，工作区可见空间只在其所属工作区的会话可绑定。每人一个默认空间「我的资料空间」，首次使用自动创建。
- **会话级选择**：会话页头部「资料空间」按钮打开选择器；默认全开，取消勾选保存为排除项，之后新建的空间自动生效；≥2 位人类成员的共享会话中私有空间自动停用并提示，恢复单人后自动回归。
- **Agent 检索**：新增只读工具 `kb_space_search`，作用域由服务端会话绑定解析（模型参数不能越界）。检索结果必须带 `[space:<id>/doc:<id>#c<index>]` 引用；每回合最多 2 次；问候/闲聊/通识问题不触发；解析中、不可用、被删除时显性披露，不回退工作区知识库。每回合注入有界空间清单（名称/文档数/状态，不含正文）。
- **解析与索引**：新增 `unpdf` / `mammoth` / `exceljs` / `fflate` / `node-html-parser`（均为纯 JS）；FTS5 中文单字检索 + 相邻二元精度榜 + sqlite-vec 向量（嵌入模型不可用时自动退化为纯 FTS）；解析任务队列、重启恢复与每日维护。
- **ima 集成**：本版预留 `SpaceSourceAdapter` 接口，不直连第三方服务。官方 ima OpenAPI（`/openapi/wiki/v1`，需用户自备 Client ID/Key）不支持删除/移动与原文全文检索，计划在后续版本以适配器方式接入。
- **验收状态**：最终候选（隔离构建）已完成全链验收——门禁（unit **3,277 中 3,268 pass / 0 fail / 9 skip**；typecheck、ESLint、i18n、CSS 变量、文档同步）；隔离实例 API 48/48（记忆中心 CRUD、人工覆写 CAS、批注、置顶、回滚、恢复、硬删、导入导出、重启持久化、跨用户 404；资料空间默认空间、上传即解析、去重、失败码、分块、会话默认全开与排除、重启持久化）；真实 aw-pi + `ustc/qwen-flash` 27/27（资料空间检索并引用、记忆检索命中、人类修订后再次检索生效、闲聊不误触发检索）；隔离 Chromium 14/14（新建空间、上传、分块抽屉、重命名、删除取消零变更、会话资料空间抽屉应用、记忆中心可读、零页面错误）。已知边界：ima 未直连（仅预留适配接口）；未安装嵌入模型时资料空间退化为纯 FTS；扫描件 PDF 需 OCR（返回 `NO_TEXT_LAYER`）。

## v0.28.1 — 会话 Worker 操作、定时审批与隐私加固（2026-12-13）


- **运行时要求**：应用需要 Node.js `^24.11.0 || >=26.0.0`，推荐使用 Node.js 24 的最新补丁版。原声明的 Node.js 23.4.0 官方 Windows 构建缺少数据库所需的 SQLite FTS5，无法初始化工作区数据库。此调整不改变纯 SDK 的兼容性。
- **工作区策略**。通用会话和产线会话均按可信会话身份解析记忆与知识范围。工作区绑定失效时拒绝访问。数据库重开后，损坏的记忆策略仍按受限处理。
- **定时审批**。创建、改写定义和删除由频道属主审批，审批前可审阅完整的待执行定义。并发改写定义会使该定义的旧审批失效（创建、改写与删除一致）。频道审计保留审批活动，详细申请仅向属主提供。
- **会话 Worker**。可直接选择已启用的 Worker 模板，也可从有管理权限的其他频道选择基础 Worker，按其模板创建当前会话的独立实例。添加目录不再列出会被创建端拒绝的模板（停用、Harness 不可用或违反生成策略），提交时仍对陈旧选择做最终校验。添加弹窗使用统一的确认按钮，支持键盘提交并显示加载和失败状态。
- **邀请与审批的会话边界**。会话邀请在受邀者**接受时**才授予频道成员身份并挂载工作区；邀请或婉拒都不再提前写入任何授权行。私有会话的审批待办（待办快照、定向实时提示、审批面板与裁决入口）只对能读取该会话的用户可见/可裁决；审批历史重放不再用脱敏审计帧覆盖属主的完整待办卡。
- **会话搜索**。按解码后的正文匹配，支持跨文本片段和多语言大小写匹配，沿用原有的授权与分页顺序。已知限制：命中稀疏时会顺序解码候选历史，超大信箱（数十万行级）下单次查询可能占用服务端事件循环秒级时间；后续计划引入全文索引。
- **验收状态**：最终候选（与 npm tarball 同源的构建，`sha256 cd530c18…`）已完成全链验收——门禁（typecheck/ESLint/i18n/CSS/文档同步/unit **3,244 中 3,235 pass / 0 fail / 9 skip** + JS/skills 套件）；隔离 Chrome 浏览器 23 项与工作台会话团队 11 项（四种 Worker 添加、双语确认按钮、指定会话邀请与接受、一次性定时任务、新对话 @ 只列当前频道基础成员、归档同行、运行时编辑+移除保留历史、双 Worker 并行独立渲染）；真实 aw-pi + `ustc/qwen-flash` 7 项（对隔离安装的 npm 产物运行）；产线治理 44/44（模拟驱动）；隔离 Electron 桌面壳 7/7；非产线真实团队作业（真模型 lead+双 Worker 开发落地页）11/11（任务完成、产物经 memory_files 存证并回读、兄弟会话隔离、运行时覆盖下一回合生效、重启持久、频道记忆写入）；AgentPrefab L10 35/35。已知边界：通用频道的会话克隆与 worker 默认无文件系统写工具（安全设计），落地页产物以频道记忆文件形式保存并经回读校验；会话搜索超大信箱的性能限制如上。

## v0.28.0 候选记录 — 工作台动线、Workspace 与 Agent 个性化、定时任务通知和会话搜索（2026-12-12）

- **工作台动线**：侧栏「新对话」置顶，搜索、定时任务与窄屏设置入口同列；未选会话时输入框进入居中的欢迎空态，不再与底部 Dock 重复；窄屏视图切换条不换行，欢迎空态对矮屏收敛。
- **草稿隔离与切换守卫**：输入草稿按用户 / 工作区 / 频道 / 会话分别保存文本与 `@`、技能、任务意图，附件不跨草稿；发送中、附件未处理、深链校验中阻止离开。工作台内所有切换入口（侧栏、⌘K 面板、挂载后的自动聚焦、成员与任务抽屉、通知跳转、消息搜索命中）走同一条守卫路径，草稿缓存有上限。
- **设置**：分为「此浏览器 / Agent 能力 / 系统」三组，新增 Agent 个性化模块与通知偏好；「记忆与知识」面板可对自有频道切换继承 / 隔离 / 只读 / 关闭，由服务端属主校验后持久化，保存失败时回到已落库的值。
- **Workspace 运行时设置**（所有者专用，服务端逐轮强制）：会话绑定所在工作区；记忆模式「继承频道策略 / 仅本工作区 / 关闭（不读不写，数据保留）」；工作区自定义指令（低信任附加段，不超过 4000 字）；每个工作区独立的知识库（可叠加现有库或仅用工作区库）。知识作用域由服务端的会话绑定推导，工具参数不能越界。未绑定会话与默认设置的工作区行为与之前一致。
- **Agent 个性化**：自定义指令（开关 + 文本，关闭时保留文本）、记忆开关、知识库开关、逐工具能力开关。只做减法，任务生命周期工具受保护不可关闭；注入面与派发面同时生效；保存后从下一回合生效。
- **定时任务**：新增一次性计划（`once` + `runAt`，触发后置 `done`，可手动重跑）；编辑时频道只读；运行中可暂停未来计划但保留当前运行的真实结果。对话内可经 `schedule_create/list/update/pause/resume/run_now/delete` 管理：请求方由服务端从本轮源消息解析，仅频道属主可操作；创建、改写定义与删除须人工审批，属主校验先于弹卡，拒绝或超时为零变更；长期不到终态的运行 24 小时后收口。
- **通知**：定时任务到达终态产生一条站内通知（按运行幂等）；工作台标题条通知铃可直达对应会话；可选群机器人 Webhook 推送（仅 https，经出站安全防护，未配置或失败如实标注）。平台没有邮件渠道，界面不提供邮件选项。命令面板打开或窗口尺寸变化时，通知菜单自动收起，不在遮罩下留旧菜单。
- **会话消息搜索**：⌘K 面板输入不少于 2 个字符即检索本人可读会话里的对话消息（会话信箱的人类消息与 Agent 文本，兼容旧版频道级群聊），命中可直达会话；任务派发等系统投递与 metadata 不进检索面。
- 下方验证数字仅对应首轮 `v0.28.0` 候选构建，是历史证据，不代表后续候选版本或其安装产物已通过。
- **边界**：「仅本工作区」记忆按工作区挂载的频道集合收敛，被多个工作区共用的频道对其都可见；语音输入、图像、外部连接器、分享导出、事件触发任务未实现。
- **验证**：unit **3,200 / 3,191 pass / 0 fail / 9 skip**；JS 套件 18/18；typecheck、ESLint、i18n、CSS 变量、文档同步与隔离生产构建通过。隔离 Chrome 浏览器验收 21 项（思考流式/落定/回放、工具结果、新对话草稿隔离、窄屏抽屉、记忆策略；工作区设置弹窗、Agent 个性化编辑器、通知偏好、一次性计划与恰好一条站内通知、铃铛直达、⌘K 消息搜索直达会话、窄屏 390/320 无横向溢出）。真实 aw-pi + `ustc/qwen-flash` 7 项（Agent 自定义指令开关、工作区指令只进已绑定会话、能力开关持久化与受保护工具不可关、工作区设置非属主读写被拒、对话内创建定时任务「拒绝审批→零变更 / 批准→落地」与暂停）。产线治理 L1–L12 44/44（mock 设备驱动，模拟证据而非物理 HIL）；隔离 Electron 桌面壳 7/7。Mimosa 安全扫描不构成通过结论：normal 深度的静态扫描覆盖完整（2802 个文件、280 个依赖 0 条通告匹配），40 条静态发现均不在本轮改动内；deep 深度扫描以 partial / inconclusive 结束（威胁建模与业务逻辑发现两个阶段未完成），67 条发现里落在本次改动文件上的 5 条是界面文案标签误报与既有参数化语句的启发式线索。

## v0.27.1 — 思考流、并行 Worker 渲染与会话成员管理（2026-12-12）

- **思考过程**：Harness 的思考增量由运行时按约 400ms 聚合为累计快照，经新增的 `agent.thinking` 事件下发；思考块在流式输出时自动展开、落定后折叠、可展开全文，历史回放保留完整段落（仅段尾快照落库）。
- **工具活动**：折叠行直接显示最近一次工具返回摘要与运行耗时。同步工具执行期间，运行时在 15 分钟宽限内续活动心跳；缺失结束帧的卡死工具最终仍由停滞看门狗收口，界面显示「结果未确认」且停止按钮保持可用。
- **并行 Worker**：多个成员同时运行时各自拥有独立的实时活动区，一个成员结束只收起自己的活动。
- **空行与回执**：纯标点/空白的流、状态、思考块只在展示层隐藏（数据与审计保留）；平台回执只取真正的助手文本，不再把 `.` 或工具行当作回复。
- **`@` 范围**：新对话的候选仅限当前频道可克隆的基础成员，会话内仅限本会话启用中的成员；服务端在建会话前拒绝其他会话的实例。选中的成员被移除或停用时草稿报错，不改投 Leader。
- **会话成员管理**：「添加 Agent 到会话」可直接新建会话专属 Worker（仅属于该会话）或从频道导入；移除需管理权限，保护 Leader，成员运行中、有待处理投递/审批或未终态任务时拒绝。移除保留历史消息、任务与运行配置，且不能经频道级接口重新启用或硬删。
- **Skill 芯片**：`/` 面板可发现并调用本机及多个 Harness 的 Skill，选中后以芯片显示在输入框；任务命令的芯片可移除并保留草稿。
- **其他**：会话列表的归档按钮固定在行尾同行；桌面更新暂存/回写同时维护 `QuietUninstallString`。
- **验证**：unit **3,090 / 3,081 pass / 0 fail / 9 skip**；typecheck、ESLint、i18n、CSS 变量、文档同步与生产构建通过；隔离 Chrome 实机 12 项检查（思考流式/落定/回放、工具结果、并行 Worker、无空行、归档同行、会话专属 Worker 新建→`@` 定向→跨会话不可见→移除后保留历史、新对话候选范围）与 `/` 命令回归 4/4。

## v0.27.0 — 工作目录、项目会话分组与内置 IDE（2026-12-12）

- **会话工作目录**：新建会话时可选「项目或设备」——搜索已登记的工作目录、新建项目，或「不在项目中工作」；不选项目的受管会话各自拥有独立目录。项目目录由仓库层登记（owner 范围、canonical 路径、重复路径 409），绑定会话的 Harness `cwd` 与文件面板使用同一目录，同项目多个会话共享根。
- **按工作目录分组的会话列表**：侧栏按项目分组显示授权会话，项目标题旁「+」直接在该目录新建会话；会话头显示项目名；归档、恢复、继续会话与原会话列表语义一致。
- **内置 IDE**：右栏文件树按需展开、多标签编辑器（CodeMirror 6：语法高亮、折叠、查找、撤销、自动换行、`Ctrl/Cmd+S`）、新建文件/文件夹、保存冲突检测（版本比较）、关闭脏标签确认；窄栏纵向、宽栏横向布局，桌面端一键打开系统文件管理器。
- **安全边界**：Web 端默认拒绝登记任意宿主路径，部署者用 `AW_WORK_PROJECT_ALLOWED_ROOTS` 配置允许的父目录；项目绑定会话只对会话创建者兼项目所有者开放，不继承频道成员/管理员权限；桌面打开目录走服务端一次性凭据。目录被移动或替换时 fail-closed，不回退到频道目录。
- **会话附件与技能**：消息支持附件上传（大小/数量上限、按上传者归属、仅在 Harness 请求中暴露路径）；输入框 `/` 命令面板可调用会话技能，技能提示按会话注入。
- **HITL 与调度加固**：审批决策统一走安全判定与对账，延迟工业审批可在保留执行权的同时释放 Harness；优化器派发/配置采纳的并发路径补齐事务与审计。
- **验证**：unit **3,079 / 3,070 pass / 0 fail / 9 skip**；typecheck、ESLint、CSS 变量、生产构建通过；隔离 Web 与 Electron 实机走通项目新建会话、IDE 编辑落盘、冲突提示、归档/恢复/继续、桌面打开目录。

## v0.26.21 — 实时消息与活动渲染（2026-12-11）

- **消息按身份消费**：aw-pi 与 OMP 的正文增量携带 `runId`/`messageId`/`chunkIndex`；前端按消息聚合，缺口等待补齐、重复序号丢弃、迟到终稿只更新自己的消息行。实时增量与数据库回放共用同一投影。
- **工具与过程活动**：连续工具调用合并为可折叠活动组，单次调用可二级展开（键盘可操作），显示运行/完成/失败计数、参数预览、结果摘要与待办状态；过程摘要与平台任务进度保持独立。时间线、泳道和对话消费同一套块。
- **历史回放**：会话历史以已保存消息为准；服务端代投回执优先采用带身份的完整终稿而非增量草稿；仅在缺少对应 mailbox 行时回放持久化 relay。
- **验证**：unit **3,005 / 2,996 pass / 0 fail / 9 skip**；lint、typecheck、生产构建通过；隔离 Chrome 89/89（乱序缺口、重复块、重启后深色回放）；B3 孪生 V1–V6 16/16（V6 因无受保护线夹具显式跳过）；真实 aw-pi + `ustc/qwen-flash` 只读作业与消息、会话运行时热重载至 qwen-flash。

## v0.26.20 — 安静 Harness 界面与会话时间线稳定性（2026-12-11）

- **界面统一（R24）**：Web 控制台、管理外壳与 Electron 标题栏共用同一套浅灰/石墨 + 青绿点缀主题；毛玻璃只用于下拉、@ 候选这类短命浮层，正文/表格保持实色；`prefers-reduced-motion` 与 `prefers-reduced-transparency` 全部收敛。桌面标题栏同步主题切换（实机验证最大化/还原/更新中心）。
- **会话时间线稳定**：首屏加载合并 REST 与 WebSocket 帧（加载中的实时消息不再被快照覆盖）；消息/任务 POST 不再清掉正在执行的输出；任务终态与最终回复按 taskId/replyTo 关联结算；历史分页以 REST 首行为游标（UTC 平局保序）；翻旧消息时新消息到达保持阅读位置，新增「回到最新消息」。
- **对话消费重做**：自己的消息右对齐、Agent 连续正文、任务派发/结果独立卡片；连续发言仅在确认同一发送者时折叠；长代码块内滚动、复制反馈本地化；输入卡/欢迎页/按钮按键盘与触控目标重排；新对话页提供交付计划/作业记录/班次交接三个草稿入口（填草稿不自动发送）。
- **后端修复（R23，#380）**：registry 15 处 harness 工厂补传 `sessionRole`（lead clone 身份根因）、peerPrompt 9 处调用点改会话内身份、auto 会话工业档判定修复、热切换连续失败有界升级（≥5 次 requeue 可见终态）、会话管理视图轮询失败不再清屏。
- **验证**：unit **2964 / 2955 pass / 0 fail / 9 skip**；lint、typecheck、check:cssvars、i18n、docs 全绿；隔离 Chrome 实测 11 场景 120 断言（1440/1024/390 × 明暗，键盘 @ 路由、真实消息+任务落库、滚动锚定、剪贴板回读、欢迎草稿）；隔离 Electron 实测主题同步/最大化/更新中心。

## v0.26.19 — 会话驱动修复与自动化会话复用（2026-12-10）

- **自动入口复用会话**：schedule 按计划、跨频道按 peer pair、外部 A2A 按 caller→target 复用同一 active 会话；新增 `automation_sessions` 锚表（schema v12），不再每次新建且永不关闭，修复第 9 次 `429 SESSION_LIMIT`。实机 schedule run-now ×9 全部 200 且 1 个会话；跨频道 ×9 source/target 各 1 个会话。
- **会话 Lead clone 真正成为 Lead**：`sessionRole` 注入全部 harness 构造、工具面、`dispatch_task` 门与任务权限面；lead clone 可 dispatch/reassign，不再以 worker 身份等待“外部 lead 授权”。
- **reopen / A2A / 调度**：关闭会话后 reopen 把旧 clone 映射回基础成员（200 + 新会话）；A2A `message/send` 透传 `productId`，`/a2a/send` 与 MCP 收口到会话入口；监督决策只接受带 `kind` 的对象（修复 `[12,14]` 触发 `'taskId' in 12`）。
- **UI/交互**：欢迎/空态统一“无 @ 默认发给 Leader”；任务模式显示 Ctrl+Enter 提交；侧栏成员数排除会话 clone；静默轮询保留错误态；Agent Inspector 发消息走会话端点。
- **数据/审计**：`daq_query` 的“库内最新样本”改取真实最新（实测滞后 6000s→1s）；干预台账补 session 戳；桌面更新重试重置 respawn/checkedAt。
- **验证**：unit **2956 / 2946 pass / 0 fail / 9 skip**；typecheck、lint、docs 全绿；实机 schedule/跨频道/reopen + qwen-flash 产线只读多 Agent 会话编排。

## v0.26.18 — 发布链演练版本（2026-12-09）

- 本版本**无功能性改动**：作为 0.26.17 自动下载修复的实机演练目标版本——开启自动更新的桌面端应自动发现本版本、**真正开始后台下载**（0.26.17 修复项）并静默暂存，最后由用户点「重启并更新」切换。

## v0.26.17 — 修复：自动更新开关的后台下载从未触发（2026-12-09）

- **自动下载在检查任务内被静默拒绝**：0.26.15 引入的 `autoUpdate` 开关，其"发现新版本即后台下载"分支写在检查任务体内，而 `beginDownload()` 向 `startUpdateJob('download')` 申请任务槽时该槽位仍被检查任务持有——申请恒返回 null，自动下载**从未真正发起**，且无任何错误提示（开关的持久化、版本检查、手动下载与重启切换均不受影响）。0.26.16 的发布链演练 E2E 正是用这个流程暴露了它：检查 3 秒发现新版本后，状态停在 `available`，`updates/` 目录始终没有落盘。
- **修复**：检查任务体内的自动下载改为挂起 `pendingAutoDownload` 标志，检查任务 `finally` 释放任务槽后再发起下载。行为不变项照旧：绝不自动重启——「重启并更新」永远由用户点击。
- **回归测试**：桌面契约单测新增断言（检查任务内不得直呼 `beginDownload`、必须经 pending 标志在 `finishUpdateJob` 后冲刷），桌面套件 **94/94** 通过。该缺陷由 R11 实机验收轮发现（`D:/tmp/aw-r11-ustc-02615/REPORT.md`）。

## v0.26.16 — 发布链演练版本（2026-12-09）

- 本版本**无功能性改动**，用于桌面自动更新开关（0.26.15 引入）的端到端实机演练：0.26.15 桌面安装开启「自动更新」后，应能自动发现本版本、后台下载安装包并静默暂存，最后由用户点「重启并更新」切换到 0.26.16；下载完成或普通退出依然绝不自动重启。
- npm 与 GitHub Release 资产照常全量发布（tarball + Windows x64 安装器 + SHA256SUMS.txt），`aw update` 与桌面更新中心指向本版本为最新。

## v0.26.15 — 桌面自动更新开关与桌面专属设置页（2026-12-08）

- **自动更新开关（仅桌面端）**：桌面壳新增 `autoUpdate` 设置，默认关闭。开启后按自己的节奏检查远端 Release，发现新版本即**后台下载**并**静默安装到暂存目录**，完成后在设置页提示"已暂存，重启即可切换"。**下载完成或普通退出都不会自动重启**——切换始终由用户点「重启并更新」触发，沿用既有的切换助手（校验暂存 → 原子换目录 → 带参数重启）。
- **设置页新增「桌面端」页签**：显示当前桌面版本、自动更新开关、更新状态（检查中 / 发现新版本 / 后台下载进度 / 校验 / 后台安装 / 已暂存 / 失败）、立即检查、打开更新中心、重启并更新。状态由 Electron 主进程推送，不轮询。
- **桌面专属能力不泄漏到 Web**：页签由 `window.awDesktop` 是否存在决定——该桥由 `desktop/chrome/app-preload.cjs` 注入，只有 Electron 的内容视图加载它。Web 部署（源码运行、npm 安装、Docker）里页签与桌面专属文案都不渲染；反向没有缺口：Web 已有的能力桌面端都有。
- **桥的安全面收窄**：应用界面只能读写白名单内的键（`autoUpdate`）与动作（`check` / `open-center` / `restart-apply`），并要求发送方是内容视图主 frame 且仍在本实例 origin 下；渲染进程拿不到 `ipcRenderer`，也不暴露安装路径、代理凭据等本地细节。
- **验证**：桌面契约单测 93/93（新增 5 条：默认关闭、白名单、preload 不泄漏、主进程接线、页签桌面专属）；typecheck、lint 通过；生产构建冒烟；Web 与桌面两端的页签存在性、开关持久化与检查路径实测（见 `bench/PIPELINE/RELEASE-ACCEPTANCE-0.26.15.md`）。

## v0.26.14 — Docker 模式端口规划、镜像修复与就绪判定（2026-12-08）

- **Docker 模式依赖端口自动规划**：`daq.mode` 为 `auto` / `external` 时，服务启动先逐个检查 MQTT（1883）、Timescale（5432）、MinIO（9000）的宿主机端口——空闲就原端口拉起；被别的服务或容器占用（别的项目的 Timescale、本机装的 PostgreSQL、同机另一套 AgentWorkShop 先启动的栈）则自动改用空闲端口，后端连新端口。规划写入数据目录 `daq-infra-plan.json`（含可手动复现的 compose 命令行），重启沿用；数采页提示改用了哪些端口，`aw doctor` 与 `GET /api/workshop/daq/infra` 的 `endpoints` / `relocated` / `stack` 是同一份信息。此前只做 TCP 探测：端口"通"就连，连到别人的库上必然认证失败并永久降级；拉起时端口冲突则 compose 报错，进入 30 秒重试的死循环。
- **容器身份冲突自动避让**：容器名 `awshop-daq-*` 已属于别的 compose 项目、同名栈凭据与本数据目录不一致、或同名数据卷口令未知时，按数据目录派生一套独立身份（容器名、项目名、数据卷），不接管、不改动别人的容器与数据。compose 项目名始终显式传入，中文等推不出项目名的目录也能启动（此前 compose 直接报 `project name must not be empty`）。
- **已下架的对象存储镜像**：`minio/minio` 已从 Docker Hub 下架（接口 404），新机器上永远拉不下来。种子改用仍在公开分发的 MinIO 构建（固定版本标签，环境变量与端口不变），可用 `AW_DAQ_OBJECTSTORE_IMAGE` 替换；具名数据卷不变，老数据续用。
- **可选依赖不拖垮必需依赖**：对象存储镜像拉不下来时只拉起 MQTT 与 Timescale，图像帧按既有语义降级本地磁盘，采集不中断，状态与数采页写明原因。拉起超过 45 秒（多半在下载镜像）自动转后台继续，服务照常启动，就绪后自动恢复采集。
- **对象存储的 S3 签名被 ISO 补丁带偏**：自"全项目 ISO 时间按本地时区输出"的补丁引入起，`Date.prototype.toISOString()` 返回带本地偏移的写法，而 MinIO 客户端签名时把它的输出直接当 UTC——请求时间超前 8 小时，被 MinIO 以"请求时间与服务器时间相差过大"拒绝，docker 模式的对象存储因此一直落到本地磁盘。现在对象存储客户端的每次调用都在"原生 ISO 作用域"里执行（按异步上下文生效，不影响其它代码），签名恢复正确的 UTC；带回归测试直接核对发出的 `x-amz-date`。
- **"端口通 ≠ 服务可用"**：Docker 的端口代理在数据库就绪前就接受 TCP（实测早 4 秒）。装配后端前新增应用级就绪探测（真连一次数据库、探对象存储存活接口；口令错、库不存在不等待）；两个 PostgreSQL 连接池补上建连超时——此前建连可能一直挂起，后端重建被拖住。
- **运行时设置覆盖对服务端生效**：`aw config set daq.mode auto` 后重启，命令行预检与 `aw doctor` 按 docker 模式报告，服务端却仍以内置模式启动，也不写规划文件。数采编排现在把 `<配置根>/runtime-settings.json` 里的运行时覆盖（模式、拉起策略、主机与端口）叠加到启动时的配置快照上，与命令行是同一条有效配置链；非法值忽略。
- **预检不再把"端口可连通"报成"依赖就绪"**：没有落盘的规划时，`aw start` 与 `aw doctor` 只报"地址可连通，归属由服务启动时核对"——本机自己的数据库、别的项目的容器都算可连通。
- **按需读取不再被周期读取顶回**：数控节点的按需读此前只要撞上同节点的周期读就立刻返回 409。两条流水线并发运行时，优化任务收尾的设定值回读正好撞上，任务被判"未达标"，而此前两次回读都已命中。现在按需读先等在飞的读结束（上限 2 秒）再读新值；同节点读仍然串行，等不到仍如实 409。
- **Windows 上插件宿主不再被误触发热重载**：插件状态监听监视的是整个配置根目录。`data/` 下仓库快照成批落盘时，Windows 的变更通知缓冲会溢出——先送来一个不带文件名的事件，再把目录里每个条目都补报成"变了"（包括插件状态文件本身，而它一个字节没动）。旧逻辑见事件就重载整个插件宿主，在线 Agent 的宿主工具名随之轮换，正在调度的回合工具调用全部失效；真实模型闭环在 docker 与内置模式下都因此 25 分钟零下发。现在监听与轮询都先核对状态文件确实变了（修改时间或停用集合）才重载，真正的启停仍在 400 毫秒内生效。
- **基准夹具**：`optloop` 在全新数据根上建的场景产线保留缺省的人工审批总闸，真实模型 worker 的每笔配方试验都挂在审批上无人批准；现在建线后显式切到自动（与脚本化场景同款调用），断言未改。
- **验证**：单元测试 2922 条（2916 通过 / 0 失败 / 6 跳过），mjs 17/0/1；typecheck、lint、文档一致性 107/0、i18n 键平衡通过；生产构建启动冒烟 6/6。真 Docker 实测六场景 110/110（外部占用、同名遗留、三端口全占、旧版种子、中文目录、凭据不一致、重启沿用）。干净前缀安装的发布包：内置模式与 Docker 模式的集成流水线各 78/78；"新机器"模拟 45/45（中文加空格数据根、8.3 短名数据根、`aw config set daq.mode auto` 切换）。RSI 真实环境端到端 Docker 模式 32/32、内置模式 32/32。真实模型闭环（非 mock）：桌面后端 `COMPLETED`（过程量入目标带、守卫满足）；内置模式入目标带、Docker 模式升至目标带下沿，后两者在 25 分钟预算内未正式收口。桌面端：安装、首运行、业务套件、协议文档重放 73/73、Docker 模式切换、卸载。发布记录见 `bench/PIPELINE/RELEASE-ACCEPTANCE-0.26.14.md`。

## v0.26.13 — 短路径配置根崩溃修复、探索判定闭环与协议接入文档（2026-12-08）

- **Windows 短路径配置根崩溃修复**：配置根或数据根路径含 8.3 短名分量时（如部分 Windows 上 `%TEMP%` 展开为 `C:\Users\ADMINI~1\…`），Node 24 内置的 libuv 会在被监听目录的首个事件上直接终止进程，表现为"端口监听后约 1 秒进程消失、健康检查超时"。配置根、数据根与桌面数据根现在在入口处统一展开为长路径，各 `fs.watch` 调用点再做一次，实例锁目录、插件状态监听与系统配置快照同址；启动冒烟脚本在服务未起来时落成 FAIL 并保留日志首尾，不再自身崩溃。
- **探索步判定闭环打通**：`optimization_explore` 的回包现在带出本次下发开的优化记录号（`opt-*`，即 `dcw_judge` 的入参）；`dcw_judge` 也接受回包里的探索记录号（`opt-exploration-*`，解析为其所属的 open 优化记录，归属与绑定鉴权不变）。此前两者互不相认：Agent 照回包的记录号判定必得"记录不存在"，记录只能等后续试验顶替或系统兜底。`rollback` 判定后的指引改为权限模型 v2 下实际可用的回退途径。
- **干净检出的生产构建内存上限**：`aw build` 与首次启动的自动构建现在为构建子进程显式设置 Node 堆上限 8 GB（环境里已给出则尊重原值）。此前用 Node 默认上限（64 GB 内存机器上约 4.1 GB），冷缓存的 Nitro 服务端打包会内存溢出、以 134 退出。
- **Lead 监督历史落盘修复**：lead 的监督回合把工具事件写入频道当前根任务的历史时，此前走的是进度上报面（仅 assignee 可写）；根任务改派给 worker 后，lead 的每个工具事件都被 403——一次工具调用刷两条 error 日志，lead 的工具时序全部丢失。现在走专用的监督历史面（仅频道 lead 可用、只写历史、终态设防一致），进度上报面与其 REST/MCP 开放面不变。
- **文案修正**：可辨识性门禁的建议试验窗不足一分钟时按秒显示，不再读成"≈0 min"；未配置回读通道的读取回读提示按驱动区分（HTTP 为 `readUrl`），不再一律写成 `readTopic`。
- **开发模式启动修复**：`aw dev` / `pnpm dev` 此前起不来——数据目录单实例守卫插件用相对路径导入 `shared/config/home.mjs`，dev 构建把该模块外置后重定位到错误的基准目录，实例对任何请求都返回 500（生产构建不受影响，所以只有源码运行受累）；同时仪表盘告警队列在 setup 顶层启动定时器，首页 SSR 在 dev 下返回 500。两处均已修复，并新增 dev 启动冒烟（`pnpm run test:dev-smoke`，已接入 CI）与两条静态守卫单测。
- **协议接入文档**：新增《连接协议与频道绑定》（中英），11 步覆盖设备接入、数采/数控节点创建、产线与配方、频道创建与绑定、权限与拆除，每步给出 REST 与驱动配置；页面内容由 `scripts/onboarding/verify-protocol-doc.mjs` 对着带接入证明的模拟器逐步回放校验。同时纠正产线权限、数采协议、数控读写、产线接入四篇指南中与实际不符的表述（仅 admin 为特权角色；采样受产线运行门控；MQTT/HTTP 的回读为可选；接入证明链与端口范围），HITL 指南的调控闭环一节按权限模型 v2 更新。
- **接入证明模拟器端口校验**：`sim-attest.mjs` 的 `--sim-port` 限定为 4011–4056（设备端口按偏移推导 MQTT broker 端口，旧示例 4058 会越界），越界直接拒绝并给出可用范围。
- **验收夹具纠正**：优化任务的达标判据明确为"受治理的设定值回读"，判定结果如实断言（此前证据串无条件写"已判定"，而判定调用其实全部失败）；双拉任务新增"判定入册"检查；MCP live 套件的演示节点改用 mock 驱动并补"设备不可达时开跑必须 fail-closed"负例；模型闭环、优化器、注塑闭环三套 live 套件按频道模式隔离与单步上限两轮治理收紧更新夹具，断言未放宽。桌面测试变体使用独立的可执行文件名，安装器不再按映像名结束正在运行的正式版；MCP 客户端单测等到自己开的 TCP 句柄真正关闭后再结束，消除全量并行时进程强退撞上 libuv 断言的假失败。
- **验证**：单元测试 2847 条（2841 通过 / 0 失败 / 6 跳过）；typecheck、lint、文档一致性 107/0 通过；dev 启动冒烟 4/4；集成流水线 78/78（五协议建线、治理拦截、优化任务判定入册、双拉多节点闭环、系统兜底回退）。发布记录见 `bench/PIPELINE/RELEASE-ACCEPTANCE-0.26.13.md`。

## v0.26.12 — 嵌入式数采后端与任务实例收口（2026-12-07）

- **零 Docker 默认部署**：`daq.mode: embedded` 成为默认模式，SQLite 时序库、进程内队列与磁盘对象存储全部内置；桌面端与单机 npm 安装不需要 Docker、外部 MQTT 或 Timescale 即可采集。`external` 强制使用外部后端，`auto` 探测外部地址后再决定。
- **任务实例继承产线模式**：任务产生的 Agent 实例继承所属频道的产线集成模式，任务会话只拿到该产线的工业工具作用域。
- **配方工具前置放宽**：没有产品快照时，配方工具可凭 Agent 绑定加 HITL 执行。
- **内存写入校验与启动诊断**：`save_memory` 的参数契约在 HTTP 边界先校验，缺 `title` 或 `content` 直接返回 400，不再以 200 加 `isError` 返回而被调用方误判为写入成功；桌面启动器在后端就绪前退出时把真实原因写进状态文件；内置模式下 CLI 不再探测端口、Docker 与 compose。
- **验证**：单元测试 2817 通过 / 0 失败；typecheck、lint、文档一致性通过；端到端 44/44、77/77、32/32。发布记录见 `bench/PIPELINE/RELEASE-ACCEPTANCE-0.26.12.md`。

## v0.26.11 — 内部问题修复：经验作用域/取消样本/任务审计/预算收口/配方 diff/KB 降级（2026-12-05）

- **经验作用域检索**：`scope=line/product/global` 知识池纳入当前频道自身的 validated/active 经验，修复单频道产线（如仅一个 BOPET 频道）整档零命中、与 auto/channel 结果矛盾的问题。
- **经验治理**：CANCELED 任务不再蒸馏负经验候选（外部配额/人工取消不污染经验池）；FAILED 经验保留 `close_reason` 收口原因。
- **任务审计**：worker 以长回合直接 `complete_task` 时，若任务 `history_json` 为空，自动补一条 `task-completed` 审计条目（已有过程历史不追加）。
- **预算与收口**：lead 长回合持锁期间，调度器每 15s 独立巡检 root deadline，避免过期判定被长监督回合饿死；`complete_task` 不再被过期预算阻断（租约有效性仍校验，派发/设备写仍 fail-closed）。
- **配方审批 diff**：`recipe_apply` / `recipe_trial` 的 HITL 卡与 payload 改用设备当前值展示真实 `from→to`，并列出整批下发会变更的漂移项，避免“只改一个参数”被整批副作用掩盖。
- **知识库韧性**：`kb_agent` 检测到内部 `kb-mcp` 权限墙时自动降级为平台 `two-stage` 直连检索，返回可用的文档命中与 `doc_path`，不再只回传权限失败。
- **验证**：新增/更新经验作用域、取消样本、任务 history、KB 降级用例；typecheck、lint 与全量单测结果随发布记录。

## v0.26.10 — 数采通知风暴与验收漂移修复（2026-12-04）

- **WS 通知风暴（P1）**：`onDataRecovered` 曾在每个非 pong 帧触发，前端因此在每个 DAQ 读数上重发 `subNotifications` + backfill。196 节点 1 Hz 下后端每秒重放通知数百次，CPU 打满、`/api/health` 超时。现在每次连接只在首帧触发一次。
- **验收 V3 探针复位（P1）**：V3 把每个可写点朝窗口内侧推 0.9×stepLimit 后从不复位，连续 3 次验收把 HS2 从 232 漂到 241.6 °C、QCS 目标从 25.0 漂到 25.6 µm。现在记录写前值并在 V3 后逐点复位（V3R），HTTP 节点接受 `echo-ack`。
- **优化记录属主判定（P1）**：recipe 绑定 agent 能下发并开 `opt-*`，但 `dcw_judge` 仍要求 dcw 节点绑定，记录只能等人工判定并阻塞下一次写。判定只入册不写 PLC，属主可判自己的记录；rollback 仍要求绑定。
- **验证**：全量单测 2812（2808 通过 / 4 跳过 / 0 失败）；lint、typecheck、docs 102/0、i18n 全绿；修复后 196 节点 DAQ 页面后端 30 s CPU 增量 0.0 s、health 160–180 ms；BOPET 接入验收 302/0（V3R 44 点复位）。Mimosa 深扫仍为 inconclusive，不构成安全通过结论。

## v0.26.9 — 会话/接入审计修复（2026-12-04）

- **会话时间线归属修复**：人类消息按 actor / from-label 署名，Agent 消息按成员名显示；默认不投影 Agent→Agent 内部消息，需 `includeInternal=1` 显式查看，避免 lead 内部复核被误当成对人类答复。
- **模板实例化频道挂载默认工作区**：模板/onboarding 创建的频道现在与 `POST /channels` 同口径挂到 owner 默认工作区，console 可直接发现。
- **recipe_propose 窄绑定修复**：整包方案按本次提案覆盖的节点集鉴权，只绑部分 dcw 节点的 Agent 可提交局部方案；未绑定节点仍拒绝。
- **会话成员角色**：`/sessions/:sid/members` 增加 `sessionRole`，lead clone 不再只显示为 worker。
- **README 语言切换修复**：闭合 `<sub>` 标签，`readme:lint` 恢复全绿。

## v0.26.8 — 在线更新加固（2026-12-04）

- **检查更新 60 秒硬上限**：半开连接或代理卡住时中止并退避重试，不再永久占住更新任务锁。
- **过期暂存清理**：发现更新的版本后丢弃指向旧版本的暂存并清理暂存目录，避免「重启并更新」装回旧版；正在解压的旧版暂存不打断，等结束后下一次检查再处理。
- **打包守卫测试**：解析 build.mjs 的 shellModules 与各入口的运行时导入，新增 shell 模块漏打包会在 CI 直接失败（0.26.2 的根因）。

## v0.26.7 — 分阶段更新误判修复（2026-12-04）

- **后台安装不再被旧退出标记误判**：静默解压 442 MB 安装包需要数分钟，上一轮遗留的 `stage-exit` 标记曾被当成本轮结果，下载一完成就报「后台安装未完成：缺少 AgentWorkShop.exe」。现在每轮 staging 先清理旧标记，并按 `startedAt` 只接受本轮退出码。
- **已在运行的安装器会被接管**：重试时若上一轮安装器仍在解压，应用直接接管并继续等待，不再拉起第二个安装器（NSIS 单实例互斥会让新进程立刻退出）。
- **失败自愈**：`staging-failed` 状态下若安装器仍在运行或暂存树已完整，会自动回到「后台安装中」或晋升为「已就绪待重启」。
- **系统代理**：更新通道默认走系统代理，并在设置里保留直连/手动代理选项。

## v0.26.6 — 分阶段更新实机演示目标版本（2026-12-04）

- **说明**：本版本仅同步版本号，作为 0.26.5 桌面「分阶段更新」实机演示的目标版本；代码与 v0.26.5 一致。
- **发布资产**：[GitHub Release v0.26.6](https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.26.6) 提供 `agentworkshop-0.26.6.tgz`、`SHA256SUMS.txt` 与 Windows 安装器 `AgentWorkShop-Setup-0.26.6-win-x64.exe`。

## v0.26.5 — 更新中心重启按钮 IPC 修复（2026-12-04）

- **preload 白名单修复**：更新中心预加载脚本的动作白名单未随「重启并更新」按钮同步（仍含退役的 install），导致按钮点击被 preload 静默拦截、切换不会开始。已改为 `restart-apply` 并加守卫测试。
- **发布资产**：[GitHub Release v0.26.5](https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.26.5) 提供 `agentworkshop-0.26.5.tgz`、`SHA256SUMS.txt` 与 Windows 安装器 `AgentWorkShop-Setup-0.26.5-win-x64.exe`。

## v0.26.4 — boot 提示时机修复（2026-12-04）

- **boot 修复**：安装中途启动应用时，「正在后台安装」提示改为等待 app ready 后弹出，不再崩溃（0.26.3 实测缺陷，PR #361）。
- **发布资产**：[GitHub Release v0.26.4](https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.26.4) 提供 `agentworkshop-0.26.4.tgz`、`SHA256SUMS.txt` 与 Windows 安装器 `AgentWorkShop-Setup-0.26.4-win-x64.exe`。

## v0.26.3 — 暂存心跳：助手中断就地自动续跑（2026-12-04）

- **暂存心跳**：后台安装期间每 ≥60 秒探测一次安装器进程；若分离助手意外死亡且暂存树不完整，运行中的应用**就地续跑**（最多 3 次，带 30 秒启动宽限），不再依赖重启应用才能恢复。
- **失败口径**：续跑预算耗尽后如实降级为「后台安装中断」，旧版本不受影响，可手动重试。
- **发布资产**：[GitHub Release v0.26.3](https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.26.3) 提供 `agentworkshop-0.26.3.tgz`、`SHA256SUMS.txt` 与 Windows 安装器 `AgentWorkShop-Setup-0.26.3-win-x64.exe`。
- **验证**：全量单测 0 失败、lint 与 docs 102/0；退出续装与重启切换由 Computer Use 实机验收。

## v0.26.2 — 桌面分阶段更新：后台安装 + 明确重启按钮（2026-12-04）

- **发布产物**：[GitHub Release v0.26.2](https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.26.2) 提供 `agentworkshop-0.26.2.tgz`、`SHA256SUMS.txt` 与 Windows 安装器 `AgentWorkShop-Setup-0.26.2-win-x64.exe`。npm 发布仍受账号级 `EOTP` 阻塞；以发布页资产为准。
- **分阶段更新**：下载校验完成后自动在后台把新版本安装到独立暂存目录，正在运行的旧版本完全不受影响；应用中途退出由分离助手续装，重开仍是旧版照常服务。
- **重启按钮门控**：只有暂存树复检通过（真实 exe + 后端版本一致）才出现「重启并更新」；点击后等进程完全退出、原子目录换名（带回滚）、修正注册表与快捷方式，然后重启进新版——解压未完成绝不重启。
- **安装体验修复**：安装期间启动应用不再出现「安装未完成」错误，而是提示后台安装进行中并自动恢复启动（boot 等待兜底，PR #355）。
- **验证**：单测 2797/0、lint/docs 102/0；真实更新链路（下载→暂存→退出续装→重启切换）在发布后以 Computer Use 实机验收。

## v0.26.1 — 文档站与 README 改版（2026-12-03）

- **发布产物**：[GitHub Release v0.26.1](https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.26.1) 提供 `agentworkshop-0.26.1.tgz`、`SHA256SUMS.txt` 与 Windows 安装器 `AgentWorkShop-Setup-0.26.1-win-x64.exe`。npm 发布未完成（账号级 OTP 阻塞，本机非交互发布超时）；以发布页资产为准。
- **文档站改版**：双语首页改为会话工作台与只读回放，统一浅色/暗色主题、搜索与导航分组；补充会话、恢复和 HITL 边界说明。
- **README 精简**：双语 README 从约 590 行压到约 70 行，安装与首次作业前置，新增核心架构图；历史说明留在更新日志与证据链接。
- **测试夹具修复**：会话恢复 G006-R1 改用共享假时钟，消除 `TaskRepo` 真实时间与服务假时钟造成的 CI 抖动；产品运行时无行为变更。
- **验证**：文档一致性 102/0、官网构建、双语页面在 320–1440 px 无横向溢出；单测与发布门禁以 CI 结果为准。

## v0.26.0 — 会话工作台、任务暂停与 30 秒恢复（2026-12-03）

- **发布产物**：[GitHub Release v0.26.0](https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.26.0) 提供 `agentworkshop-0.26.0.tgz` 和 `SHA256SUMS.txt`，没有上传 Windows `.exe`。npm 发布遇到 `EOTP`，公共 registry 查询 `agentworkshop@0.26.0` 返回 `E404`。安装此版本请使用[校验后的发布包](./getting-started.md)，不要从 registry 按此版本号安装。
- **工作台按会话隔离**：时间线、泳道、任务板、分屏、小镇、检查器、实时栏、抽屉和通知跟随所选会话；REST 读取及 WebSocket 快照、重放、实时帧均执行会话鉴权。会话列表按游标分页，并返回总数和活跃数；不在首页的会话也能通过深链打开。切换到空频道时会清除旧会话选择。
- **受邀人加入原频道**：非频道成员接受会话邀请后加入原频道，该频道会挂载到其工作区，不会复制频道或会话。邀请目录输入至少两个字符后查找，并排除邀请人本人。
- **消息与任务分开**：不带 `@` 的普通消息默认发给会话 Leader，`@Agent` 发即时消息，仅 `@` 真人成员的消息留在会话时间线。只有任务模式或 `/task` 创建可跟踪任务；指定多个 Agent 会被拒绝（`TASK_ASSIGNEE_AMBIGUOUS`）。操作方法见[工作台指南](./harness-ui.md)。
- **停止、暂停和恢复**：停止回合会保存部分输出，之后可沿原请求续作。暂停不改变任务的基础状态；恢复会更换执行租约。暂停的根任务让出执行位，恢复后排到队尾。达到硬截止时间会暂停并等待人工处理。恢复对账每 30 秒运行，符合条件的停滞会话任务默认最多重投两次，死信或重试耗尽的任务转为暂停。`GET /api/workshop/channels/:id/sessions/:sid/recovery` 只返回状态和尝试次数，不是完整事件历史，也不触发恢复。
- **HITL 按会话落库**：可信的平台会话 ID 与 Harness 会话 ID 分开存储；待办和历史可按平台会话过滤，暂停或终止任务会取消其待批请求。
- **本轮已验证**：单测 2,788 项（2,784 通过、0 失败、4 跳过）；类型检查、ESLint、国际化、文档检查、生产构建及启动冒烟（6/6）通过。隔离实例的桌面端和 Web 使用本机 `aw-pi / Gemma-4-12B`，验证普通消息不建任务、显式任务完成度达 100%、流式显示、私有记忆召回及团队共享摘要。在回环 Modbus 模拟器上，巡检读取 120 个温度样本（48.7 °C），独立回读确认阀位为 37%，未发出控制写；产线经验仍为 `candidate`。
- **本轮未验证**：未接入物理 PLC 或做物理硬件在环（HIL）验收；未用真实 Harness 审批单验证（注册到落库由确定性测试覆盖）；未运行 Mimosa，不作安全通过结论。USTC 外部额度失败（`OMP_LLM_422`）不计入平台通过项。测试证据见[验收报告](https://github.com/kingdol666/AgentWorkShop/blob/main/evidence/2026-12-03-session-flatness-release/REPORT.md)，已上传产物以发布页为准。

## v0.25.0 — 统一 HITL 与会话驱动的对话（2026-12-03）

- **统一会话审批弹窗**：时间线摘要卡打开统一弹窗，支持审批、提问及 Harness 原生选项（例如 OpenCode 的 `once` / `always` / `reject`）。收起弹窗不作决定；浏览器登录后刷新仍能恢复待办。结构化 `recipe-propose` 审批会列出候选包，批准时提交从 0 开始的方案索引 `choice`。
- **会话共享与对话页**：私有会话通过邀请和收件箱共享；频道公开会话可被频道成员发现，加入后才能发言。欢迎页发送首条消息时创建会话；流式执行块随正式消息或任务结果落定而收起，迟到的状态帧不会立即让已完成任务重新显示为执行中。v0.25.0 未指定目标的会话消息只写入会话时间线，不触发 Agent 回合；v0.26.0 才改为默认发送给 Leader。直接邀请非频道成员也是 v0.26.0 的变更。
- **v0.25.0 验收**：单测 2,760 项（2,756 通过、0 失败、4 跳过）；类型检查、ESLint、国际化、文档检查和生产构建通过。[多用户与流式验收](https://github.com/kingdol666/AgentWorkShop/blob/main/evidence/2026-12-03-session-sharing-ui/REPORT.md) 覆盖邀请、接受、未受邀用户 403、公开加入及本机流式输出。[真实 Codex 审批](https://github.com/kingdol666/AgentWorkShop/blob/main/evidence/2026-12-03-hitl-ui/REPORT.md) 覆盖批准、拒绝、刷新恢复；多问题及原生枚举用确定性界面夹具验证，不代表所有 Harness 都做了实跑。
- **仅模拟线证据**：[R9C](https://github.com/kingdol666/AgentWorkShop/blob/main/evidence/2026-12-03-full-line-ustc/REPORT.md) 使用真实 USTC 模型提出 27→32% 的受治理写入并从模拟器回读；方案选择器的确定性回归在同一模拟器验证 32→37%。V6 因缺少受保护线夹具跳过，后续 USTC 回合受外部额度限制；不能据此宣称物理 HIL、IDD/RAG 集成或安全验收通过。

## 历史开发记录 — 由会话驱动的 Agent 对话（2026-12-02）

以下保留合入 v0.25.0 前的开发记录，其中群聊行为不适用于 v0.26.0。

- **Sending to an agent from the group view opens a session**: when no session is selected, task mode, message mode and group-chat `@Agent` sends call `POST /channels/:id/sessions/start`, which creates the session (clones the base members), posts the first message/task, and returns the new session; the frontend selects it immediately. Plain group chat without an `@Agent` still stays channel-level (0 agent runs). 未选中会话时向 Agent 发消息/下发任务会自动建会话并切换为当前对话。
- **Tasks always carry a session**: `submitChannelTask` accepts `sessionId` and derives it from a session clone, so the task row, assign message, child tasks and task-result rows all carry `session_id`. New `GET/POST /sessions/:sid/tasks` expose the session task line; the chat page renders root tasks with live state/progress and opens the task drawer. 任务根行/派发/子任务/结果行都落会话，会话任务线实时可见。
- **Session timeline and task line follow the selected session**: switching sessions repopulates both from the backend and clears stale content; WS `a2a.message` and `task.*` frames keep them current (task refetch is debounced). 时间线/任务线按选中会话拉取并实时刷新。
- **Session composer can submit tasks**: the session composer gains a 消息/任务 switch (first line = task title); focus returns to the composer after sending, so digits are not swallowed by the global view shortcuts (`1` = timeline). Host remounts and transient channel-id flickers no longer clear the selected session. 修复提交后焦点丢失导致数字快捷键误切视图、以及宿主重挂载/频道抖动把会话打回群聊。
- **Legacy session-less conversations are migrated by one idempotent script**: `npm run migrate:sessions` (backed by `scripts/migrate-sessionless-conversations.mjs`) turns each root task tree / time segment into a closed read-only historical session, backfills tasks/messages/chat deliveries, supports `--dry-run`, and backs up with `VACUUM INTO`.
- **Verification**: unit **2,749 tests / 2,745 pass / 0 fail / 4 skip** (8 new regression tests); typecheck; eslint; docs 102/0; production build; live API/UI acceptance on an isolated home (auto-create, isolation across sessions, real-time reply/result, migrated sessions read-only); R9B copy migration 46 sessions / 54 tasks / 561 messages, idempotent rerun 0.

## v0.24.8 — Bounded runtime shutdown: a stuck compaction can no longer freeze an agent（2026-12-02）

- **Idle unload can no longer strand a member for minutes**: `stopAndDetach()` waited for `runtime.stop()` without a bound. aw-pi's `stop()` awaits its post-settle hook, which may start a compaction LLM call; when that call hung, the promise did not settle, the `stoppingAgents` tombstone stayed, and later tasks assigned to that member remained in `ASSIGNED` with no consumer (reproduced: task `60a2298d` was created at 19:17:27 and only completed at 19:29:37 after `runtime.stop()` had been called at 19:14:41). The stop is now bounded (30 s, `AW_RUNTIME_STOP_TIMEOUT_MS` override); on timeout it logs, force-kills the harness when supported, and releases the tombstone so the next turn can re-wire the member. 修复空闲卸载挂起导致成员后续任务长时间停在 ASSIGNED。
- **aw-pi compaction has a hard deadline**: the post-settle compaction call is now raced against a 90 s deadline (`AW_PI_COMPACT_TIMEOUT_MS` override). Timeout is treated as "compaction skipped" and released, so the lifecycle barrier cannot block on a hung upstream gateway. 压缩调用不再无界阻塞运行时收尾。
- **Regression test**: `multiexpert-p1-runtime.test.ts` adds a never-settling `runtime.stop()` case and asserts the tombstone is released and `killProcess()` is invoked.
- **Verification**: unit 2,740 / 2,736 pass / 0 fail / 4 skip (6 new regression tests); targeted runtime test 16/16; typecheck; eslint; docs 102/0; production build; boot smoke 6/6.

## v0.24.7 — HITL resume through the persisted platform mailbox（2026-12-02）

- **Approval resume uses the platform's persisted mailbox**: v0.24.6 appended a chat/mailbox resume message, but `sendChatMessage` requires `chatEnabled`; line Channels often disable chat, so the approval was decided and the agent was never resumed. The decide route now calls the platform's `sendHitlNote()` path (persisted mailbox + idle wake), which is independent of chat. 修复 chatEnabled=false 频道里“已批准但无续作”；跨重启行为在 0.24.7 未单独实机宣称。
- **No duplicate notification path**: the resume is delivered once through the mailbox; the v0.24.6 chat message is removed to avoid two turns racing to apply the same approved package.
- **Verification**: unit 2,739 / 2,735 pass / 0 fail / 4 skip; typecheck; eslint; docs 102/0; production build; boot smoke 6/6; live: existing aw-pi member calls `kb_catalog` after restart (64 KBs). The live mailbox-resume attempt was blocked by the runtime stop stall fixed in 0.24.8, so mailbox resume is covered by code/type checks here and is not claimed as live-verified in 0.24.7.

## v0.24.6 — Runtime robustness: plugin tools survive restarts, interrupted turns stay clean, HITL approvals resume（2026-12-02）

- **aw-pi rebuilds its kernel when the host tool surface changes**: the kernel captured `hostTools` at creation; plugin tools that registered later were only added to `activeTools`, so after a backend restart an existing aw-pi member saw `Tool ... not found` while a newly created member worked. The adapter now compares the desired host-tool set with the kernel's actual set before each turn and rebuilds the kernel (session file preserved) on a mismatch. 修复重启后既有 aw-pi 成员插件工具丢失。
- **Interrupted tool calls no longer poison the next turn**: pi synthesizes `No result provided` for a tool call without a result in a resumed session. If a turn is killed while a tool call is in flight, the adapter clears the current session pointer so the next turn starts clean and re-reads device state instead of assuming failure. 修复强杀后下一回合的伪造工具失败。
- **Approved HITL cards enqueue a persisted resume message**: approval decisions previously only resolved an in-memory promise; a sidecar restart killed the waiting turn and the approved action never executed. On approval the route now appends an idempotent chat/mailbox message (`clientMessageId=hitl-resume-<id>`) telling the agent to continue or re-execute from the latest device state; the message is persisted and consumable after restart. 修复“已批准但未下发”。
- **Watchdog defers restart while work is active**: `start.mjs` reads the local SQLite `tasks`/`hitl_requests` tables (independent of the blocked event loop) and extends the degraded grace from 60 s to 10 minutes when tasks or approvals are active; a truly dead backend still restarts after the cap. 忙时不再被看门狗杀掉，减少工具结果/审批卡/续作丢失。
- **Onboarding forwards shared-signal exemption**: `onboard.mjs` now passes `allowSharedSignals` to `provision-line.mjs`, so two lines that intentionally share one simulated physical point can be provisioned with the explicit exemption. 共享点位配置不再被编排器吞掉。
- **Verification**: unit **2,739 tests / 2,735 pass / 0 fail / 4 skip** (5 new regression tests: late plugin tools, interrupted tool calls, busy-work grace); typecheck; eslint; docs 102/0; production build; boot smoke 6/6.

## v0.24.5 — Desktop updater: version-first check, resilient retries and accurate failures（2026-12-02）

- **Latest install no longer reports "update failed"**: the release tag is compared before release assets are validated. A release that is not newer now returns `current` even if its installer/checksum assets are missing, so the update center shows "已是最新版本". 根部因：0.24.4 发布资产名是 `SHA256SUMS`，更新器硬编码 `SHA256SUMS.txt`，解析在版本比较前抛错且被误映射为"完整性校验失败"。
- **Checksum asset compatibility**: both `SHA256SUMS.txt` (canonical) and legacy `SHA256SUMS` are accepted; when both exist the canonical file wins; ambiguous duplicates fail closed with `UPDATE_RELEASE_INCOMPLETE`. 兼容两种校验资产名。
- **Accurate error classes**: missing assets, invalid checksum lists, local cache corruption, network/proxy errors and real SHA-256 mismatches now carry distinct codes and messages; the update center localizes the failure stage (检查更新 / 下载更新 / 校验更新包 / 安装更新) and shows the last successful check time. 错误与阶段不再混为一谈。
- **Persistent retries**: metadata checks use exponential backoff with full jitter (up to 5 attempts) and honour `Retry-After` on GitHub rate limits; the desktop keeps an automatic retry schedule (15 s → 5 min, reset on success) without overwriting a known release state. 网络抖动/限流下保持远端状态新鲜。
- **Complete downloads**: a SHA-256 mismatch discards the corrupt file and retries once from scratch; interrupted transfers resume from a verified ETag/range state; a local cache that fails verification is ignored and re-downloaded instead of blocking the check. 确保更新包完整落盘并安装。
- **Verification**: updater unit tests 21/21; live GitHub check resolves 0.24.4 → `current`, 0.24.3 → `available` (`SHA256SUMS.txt`); full gates: unit 2,734 / 2,730 pass / 0 fail / 4 skip; typecheck; eslint; docs 102/0; production build; boot smoke 6/6.

## v0.24.4 — aw-pi on the operator's USTC gateway, omp settle race fix and defect triage（2026-12-02）

- **aw-pi now runs on the operator's existing USTC credentials**: the key was read from the existing omp/cc-switch configuration and written to the managed `<configRoot>/harness/aw-pi/auth.json` (`ustc` / `deepseek-flash` / 1M context). Live: a data-analyst worker produced a `daq_query`-grounded report (36×15 s buckets per node, TT-101 49.12 °C latest, sd≈0.17 °C); a lead produced a supervision decision (60 s-bucket mean 49.354 °C, +0.91 °C over 37→42 %, back-solved 72–84 % valve, staged 47→77 % plan); and a governed write completed — `recipe_propose` → approval `ap-10552806` → batch `rr-a0f5a` **ACK verified 1/1** → valve 47.0 % with PLC readback 47.0 %. aw-pi 接入操作员现有 USTC 网关，worker/lead 真实作业与 47% 治理写回读全部实机通过。
- **omp supervision no longer writes history after a turn settles**: late stdio events had been triggering `agent turn is no longer active` log storms after hard timeout / abort. The event callback now returns early once resolved (queued history writes still flush within 2 s), and root-ended/lease-invalid retirement paths settle the pending supervision explicitly instead of waiting for the child exit event (which could hang to the 900 s timeout) (`tools-steer.ts`). 修复 omp 监督收口后的迟到事件与退役不收口两个竞态。
- **Historical defect triage**: omp 900 s timeout is upstream fail-closed; aw-pi missing local key was configuration; simulator cold-boot/SP drift is external and now repaired by `evidence/2026-12-02-round9-line-acceptance/tools/r9-prepare-line.mjs`; SUBMITTED root queue follows the 5-min rescue / 30-min busy-stuck thresholds; local gpt-oss-20b prompt echo is a model limitation. 历史缺陷逐项归因，外部问题脚本化恢复。
- **Known open issue**: sustained aw-pi heavy turns can starve the in-process event loop; the desktop sidecar watchdog restarted the backend 3 times during the round with consistent data. Needs CPU profiling; not claimed fixed. 已知性能项如实记录。
- **Verification**: unit 2,732 / 2,728 pass / 0 fail / 4 skip; typecheck; eslint; docs 102/0; production build; boot smoke 6/6.

## v0.24.3 — Memory lifecycle guide, recall hot-path optimisation and sealed scan triage（2026-12-01）

- **Memory lifecycle is documented end to end** (new bilingual VitePress guide `guide/memory-lifecycle`): store triggers (turn settlement → 24 h working memory; task terminal → idempotent `task:<id>` result/lesson; `save_memory` private/shared/line/global scopes with the shared near-neighbour and evidence gates; peer/dialog rows), curation triggers (45 s post-task handbook with a 10-minute staleness gate; 30-min Curator sweep with single-flight, 2 channels per sweep and stale-run recovery; the independent 30-min graph sweep; the 6-h maintenance pass), and injection layers (L0 brief → L0.4 core blocks → L0.5 handbook + graph digest → L2 shared → L1 primer, one 500-token hard cap; RRF with vector weight 1.6 and team k=40, MMR λ=0.7, scope boosts; explicit `search_memory` for full text). README capability table and VitePress sidebar link to it. 记忆生命周期（存储/整理/注入的时机、预算、作用域）中英双语成文并挂接 README 与文档站。
- **Recall no longer re-queries the access policy per candidate row**: `inScope` called `memoryAccessMode` for every row in the FTS/vector/graph candidate set, and each call prepared and executed two SELECTs. The effective mode is now resolved once in the candidate-collection pass and reused for every row (the injection assembly keeps its own single lookup); `disabled` short-circuits to an empty hit set. 召回热路径在候选收集阶段只解析一次访问策略，行为不变。
- **Two sealed Mimosa scans were triaged, not over-claimed**: the deep run is sealed `inconclusive` (62 static findings, 0 business-logic candidates); the normal-depth run `completed` (35 static findings, no high-severity row in `server/`). All 15 `server/**` deep-scan rows were read at the cited lines and judged false positives (argv-array spawn with `shell:false`, `safeFetch` as the SSRF guard, zod param parsing, clamped numeric binding, prepared statements). Triage table: `evidence/2026-12-01-round8-security-docs-release/mimosa-triage.md`. The deep coverage gap means this release does **not** claim a full security pass. 两轮密封扫描逐条处置；deep 轮 inconclusive，不宣称完整安全通过。
- **Verification**: unit **2,732 tests / 2,728 pass / 0 fail / 4 skip** on the final re-run (the first run hit one `managed-mcp-client` libuv teardown flake, which passed 1/1 alone); typecheck; eslint; docs 102/0; production build and boot smoke 6/6. 桌面端 0.24.2→0.24.3 就地升级并完成记忆生命周期实操验收（注入→45s 手册→下一任务注入 curated）。

## v0.24.0–v0.24.2 — Self-built aw-pi harness and qwen 0.29+ ACP v1（2026-11-30 / 2026-12-01）

- **v0.24.0 added the 15th engine, `aw-pi`**: an in-process pi 1.7.0 kernel with platform-tool governance, resumable sessions and context governance, driven by the managed gateway file `<configRoot>/harness/aw-pi/models.json`.
- **v0.24.1 migrated the qwen-code path to ACP v1** (`initialize` → `authMethods`/`authenticate`, `session/new` → `session/prompt` → `session/update` streaming → `session/cancel`) and fixed silent zero-event turns with a drain loop.
- **v0.24.2 hardened the v1 turn path**: terminal events are deduplicated so an abort fallback and a late `session/prompt` response cannot both complete a turn, and the abort timer is cleared on settle.
- Live acceptance for these versions (two simulated PLC lines onboarded from documents alone, real-model aw-pi jobs, HITL-governed writes with device readback, step-limit/range rejections, session harness hot-switch) is recorded in the README "What's new in 0.24.2" section and `evidence/2026-12-01-round7-full-acceptance/`.

## v0.23.3 — Plugin acceptance fixes: RAG document read and diag scope/policy gates（2026-11-30）

- **RAG document read and idempotency precheck use the web routes' snake_case parameters** (`kb_id`/`doc_path`): `kb_doc_read` previously sent `kbId`/`docPath` and got HTTP 400 on every call, so an agent could ingest and search a document but never read it back; `diag_deposit`'s same-name precheck sent `kbId` and always missed, so a retry created a renamed duplicate. Both fixed on the plugin side; regression tests now assert the real route parameter names. 修复 RAG 文档读取/入库幂等预查的查询参数大小写（真实路由只认 kb_id/doc_path）。
- **`diag_status` respects the caller's readable lines**: the recent-run list and single-run query both check `lineScope ?? line` against `agentScope.readableLines`; foreign or unknown runs are denied and no longer claim the original agent's completion receipt. 修复诊断状态跨产线可见性与回执认领。
- **Write-class plugin tools fail closed when only a stale policy snapshot exists**: if the channel policy DB is unreadable, write tools return `POLICY_UNAVAILABLE` instead of proceeding on cached "enabled" state; read tools continue with `degraded=true`. `diag_result_annotate` is registered as `riskClass='write'`, and health tool counters now include scope denials and handler throws. 策略库不可读时写族 fail-closed，annotate 纳入写族，计数覆盖拒绝/异常路径。
- **Verification**: focused plugin/policy suites 47/47, eslint 0 errors, CI quick-gate + build-smoke green; real Modbus TCP device test (register 40021 write → `readback-verified`, device-side register confirmed). 专项 47/47，CI 双门禁绿；真实 Modbus TCP 写入经设备侧寄存器回读确认。

## v0.23.2 — Full-site quiet-harness visual refresh and console drawer keyboard closure（2026-11-30）

- **Frontend visual refresh, style-layer only**: 50 `app/` files restyled (console shell, session timeline, composer, inspector, live-agent bar, industrial pages, modelling/studio/town, admin tables, landing, project pages) on the existing quiet-harness token system. The script/template content of every touched SFC is byte-identical to the previous release (verified with an `@vue/compiler-sfc` descriptor diff), so no business flow changed. 全站前端视觉刷新,仅样式层:逐页打磨产线/会话/管理/项目界面,业务逻辑零改动。
- **Project detail keeps everything on narrow viewports**: the old `display:none` fallbacks at ≤1280/≤900px (context rail, objective, lifecycle, footer) are replaced by a page-level scrolling grid, so no existing panel is hidden at any width; long channel/work-item/health names wrap instead of clipping. 项目详情窄屏不再隐藏任何既有信息区。
- **Projects guide numbers pass the contrast gate**: the 11px step numbers (`01`–`04`) used `--ink-faint` on `--paper-tint` (4.3:1 in light theme); they now use `--ink-soft` (≥4.5:1). 项目中心引导序号亮色对比度达标。
- **Console drawer keyboard closure**: the narrow channel drawer is now a labelled `role=dialog` with a close button; focus moves into the drawer on open and returns to the topbar trigger on close; Tab is trapped while it is open; Escape inside the drawer closes it. 窄屏抽屉补齐键盘闭环与 ARIA 语义。
- **DAQ/DCW snapshot loads skip SSR**: both stream stores are `globalThis` singletons and `dcw/index.vue` calls `load()` at setup top level, so an unauthenticated SSR render could leave its error branch on the process-wide store and pollute later requests. 快照加载不再进 SSR,避免跨请求污染。
- **Stale PR #305 closed as superseded**: its style polish was redone by #337; its two still-valid behavioral pieces (SSR guards, drawer keyboard work) landed via #338.
- **Verification**: eslint 0 errors; typecheck (vue-tsc, 4 projects) green; production build green; i18n zh/en 4056/4056 parity with 0 unresolved keys; CSS tokens 178/178; frontend lifecycle contract 3/3; docs consistency 101/0; full-site responsive matrix 27 routes × 7 viewports × dual theme = 378/378; 38-screenshot dark/light desktop+narrow visual pass (0 pageerror, 0 horizontal overflow); isolated Windows Electron desktop acceptance (login, dashboard, workshop, memory, DAQ, operations, settings, narrow window, theme switch) via CDP. Mimosa again returned `scanner_enobufs` — this release does **not** claim a security pass. 门禁与实机验收数字如实记录,不宣称安全通过。

## v0.23.1 — Root-budget lease renewal, write-ACK badges and driverConfig allowlist（2026-11-29）

- **Root-budget lease is now renewable, not a one-shot timer**: approval decisions grant a grace window; a tree with recent real progress renews in 15-minute steps under a 6-hour hard cap; an independent reaper in the idle sweeper closes genuinely expired roots even when a lead supervision turn holds the scheduler lock; timed-out trees emit a `task.orphan_write` audit with their recent write anchors for manual reconciliation. 根预算支持审批宽限/按进度续期/独立收尸/孤儿写对账，过期仍 fail-closed。
- **Provider budget wall is reported, not globally banned**: the 3-hour provider-wide cooldown added in the previous round is removed per operator request; the provider's original error is written to task history and shown as the FAILED reason. 供应商 $30/3h 配额只做原样报错展示，不再做跨 Agent 封禁。
- **driverConfig allowlist**: unknown keys are rejected on node creation; PATCH only rejects newly introduced unknown keys so existing configs keep saving; plugin drivers keep their own schema. 数采驱动参数未知键白名单，存量配置兼容。
- **Write ACK visibility**: audit rows persist `ack`/`readback`; the operations stream renders readback-verified / echo-ack / transport-ack / unverified badges. 写后验证分级在产线操作流可见。
- **Entry refresh keeps the declared budget**: a live 1-minute worker task exposed that `message.ts` reset non-project roots to the global 60-minute timeout on first turn; `rootEntryBudgetMs()` now preserves `deadline - createdAt` for every root (6 h cap) across message/dispatch/rescue paths, including the 59,999ms millisecond edge. 入场刷新不再把 1 分钟预算改成 60 分钟。
- **Direct-root progress renews**: a worker-assigned root has no children, so excluding root.updatedAt made an active 1-minute task time out; renewal now accepts root history/progress (but not a merely created idle root). 直派 worker 根的自身进度也参与续期。
- **Budget + thresholds in the UI**: the task composer exposes a 1–360 minute root budget; the DAQ node detail page edits template metric overrides (`metricRules`) with blank = inherit. 任务预算输入与 DAQ 派生指标阈值编辑器。
- **Test isolation**: MCP/HTTP loopback tests now close transports, servers and keep-alive sockets instead of relying on `--test-force-exit` teardown. 修复全量并行时的 libuv 卸载抖动。
- **Desktop packaging**: `desktop/recovery.mjs` was missing from electron-builder's shell list and the npm `files` list; the packaged 0.23.1 app died before opening a window with `ERR_MODULE_NOT_FOUND`. Both lists now include it, with a packaging regression test. 修复安装包缺 recovery.mjs 的启动崩溃。
- **Verification**: typecheck, lint, docs 101/0, production build and boot smoke 6/6; full unit suite 2,634 tests / 2,632 pass / 0 fail / 2 skipped (run twice on final main). Real B3 closed loop: root COMPLETED in 32 min after an HITL deferral, recipe v4 current with attribution (v1–v2 legacy), paired-window ΔP2=+0.751 ℃, `opt-81324c7f` judged keep, S1 ACK `{verified:0, unverified:1}` reported as unverified. Mimosa still returned `scanner_enobufs`; this release does **not** claim a security pass. 实机闭环与门禁数字见 docs/audit/2026-11-29-second-fix-round.md。

## v0.23.0 — Session-scoped realtime timeline, member runtime drawer and the Quiet Harness UI（2026-11-29）

- **Session message timeline is a real, scoped stream**: `GET /api/workshop/channels/:id/sessions/:sid/messages` filters on `session_id` (with the session clones' from/to as a fallback for legacy rows) and pages with a `(createdAt,id)` keyset cursor (`julianday` + rowid, so mixed `+08:00`/`Z` timestamps stay ordered). The console merges live WS `a2a.message` frames incrementally (seq cursor, snapshot reset re-scan, idempotent upsert) and marks a human message consumed as soon as its reply frame arrives. 会话消息流服务端按会话归属查询 + 键集翻页，前端按 WS 增量合并，回执帧即时收敛源消息状态。
- **Human `@member` in a session reaches that member**: `sendSessionMessage` resolves clone names and base-member names to the session clone, earliest mention wins, longest name breaks ties; no match falls back to the lead clone. The response carries `toAgentName`, and the composer confirms "已投给 …". 会话里 `@成员` 直达该成员的 clone（基础名映射到 clone），未命中才回落 lead。
- **Task results land on the timeline**: a completed root task in a session publishes one idempotent event row (`x-aw-task-result`, `state=consumed`, never routed through a mailbox, no agent turn), sourced from the last non-input artifact; platform-relayed replies are now stored terminal instead of `pending`. So "worker finished but the timeline shows nothing" no longer happens. root 任务完成落一条「任务结果」行（幂等、事件型），平台代投回执改为终态。
- **Per-member runtime drawer**: the runtime table leaves the conversation body (`SessionRuntimePanel` removed). Clicking a member chip or a message sender opens `SessionMemberDrawer` — runtime object id, effective/base harness, model/provider/effort, prefab + revision, customized/inherited, warnings and runtime prompt — with the existing CAS edit dialog (`effectiveAt=next_turn`, current turn not interrupted), the real rebuild action, and a link to the member stream. 运行实例收进成员抽屉：元数据一览 + CAS 编辑（下一回合热切换）+ 重建 + 打开成员流。
- **Quiet Harness UI**: the global accent no longer derives a saturated brand colour for primary actions — the default is ink (light) / ink-white (dark), with the user's explicit colour choice still honoured. Warm paper canvas `#fbfaf7`, graphite text, hairline borders, one radius scale, neutral charcoal dark theme, no blueprint grid, no aurora glow, no left colour stripes on message cards; human session messages are right-aligned bubbles; view switches and rail buttons have restrained 160–200 ms motion; the composer is a 16 px card with a focus ring. 暖纸/石墨单强调的单色 harness 外观，中性炭黑暗阶，去掉蓝图纸网格/彩色光晕/左彩条，统一发丝线与克制动效。
- **i18n guard**: a bare `@` in a vue-i18n message throws at the first `t()` (production shows only `SyntaxError: 10`) and blanks the component; `tests/locale-message-syntax.test.ts` now scans both locales and requires `{'@'}`. 裸 `@` 会让 intlify 解析失败并整块空白，已加静态护栏。
- **Live acceptance (2026-11-29)**: generic isolated home — Channel/member CRUD, simple task (lead direct), complex task (2 children + acceptance), pipeline (Stage 1→2), loop (2 root rounds), group-chat @Agent receipt, session @worker receipt, a supplement accepted while the worker was busy and processed after the running task completed, runtime hot reload (revision 0→1, next turn), two-session isolation and a clean task tree. Integrated isolated home on the simulated B3 line — live DAQ query, DCW write `ack=readback-verified`, 60 s write-interval 429, `NODE_RANGE_EXCEEDED`, write-only driver reported honestly, journal anchor (186.5→188, source manual, actor recorded), integrated channel + product binding + session snapshot + session task result; a governed four-step +8 ℃ ramp produced a 30 s-mean PV shift of **+4.46 ℃** (expected 0.6×8=4.8 ℃). UI: real Chrome screenshots at 1440/390, light/dark, dashboard/console/session/task board/line pages. **Verification**: full unit suite **2,556 tests / 2,554 pass / 0 fail / 2 skip**, typecheck, lint (changed files 0 errors), i18n 4,041/4,041 unresolved 0, CSS vars 162, docs 101/0, production build. Mimosa did not return a complete scan this round (`scanner_enobufs`); this release does **not** claim a security pass. 泛作业与产线集成两条实机腿全绿；Mimosa 本轮未完成，不宣称安全通过。

## v0.22.0 — Memory center completion: local embedding models, isolation hardening and dual-memory coexistence（2026-11-28）

- **Memory center gains a local retrieval model** (检索模型): a curated registry (BGE Small 中文 24 MB/512-d/CLS, MiniLM L6 23 MB/384-d/mean) with zero-dependency WordPiece tokenizer and onnxruntime-node inference. Models download over HTTPS from an allow-list (huggingface.co / hf-mirror.com) with loopback/private-host rejection, `.part`→rename atomic write, size verification, mirror failover and rollback. The memory center UI gains a fifth view with download/progress/activate/deactivate/delete (in-place confirm), vector-row/pending counters, one-click backfill, and a top hint when no model is active. Live activation needs no restart (provider resolution is lazily cached by config fingerprint). 本地检索模型：注册表/分词/推理/下载/回填/启用全链，停用回落 FTS。
- **Semantic retrieval quality**: vector-board RRF weight raised 1.0→1.6 so paraphrase hits outrank recency; real-model acceptance ranks the right knowledge row #1–2 on paraphrases with near-zero lexical overlap, and an unrelated-domain query does not surface it. 同义改写命中正确知识行。
- **Injection layering de-duplicated**: the owner-wide shared zone (L2) is selected first and removed from the L1 primer candidates — previously the same `scope_kind='global'` row entered the same prompt twice (8 refs / 7 unique live), burning budget. The L2 lifecycle window (`valid_from`/`valid_to`) is enforced. 注入分层去重 + 生命周期窗口。
- **Agent-viewer graph isolation** (审核缺口收口): session/channel graph partitions materialize per partition, not per agent, so entities/facts/community summaries derived from one agent's private session memories could reach another agent in the same session via the digest or `memory_graph_query`. Reads now take a viewer: session/channel-partition entities must have a live mention from the viewer or `__team__`; line/product/global partitions stay explicitly cross-agent; zero-mention entities fail closed. REST (owner face) unchanged. 图谱派生面与 FTS 面同一套 agent 归属语义。
- **Human session dialog sedimentation fixed** (W1c 缺口): `sendImmediateMessage` built manual session messages as `ROLE_AGENT`, so `recordDialog` (gated on `ROLE_USER`) never fired on the session path — the group-chat path was unaffected. Live deepseek run caught it. 人机会话沉淀修复。
- **Cross-tenant parameter-experience read closed (P0)**: `experience_claims` has no channel column and `queryParameterExperience` filtered only on claim attributes while selecting `agent_memories.title/content` — any user with their own channel could read every owner's experience bodies via the REST surface. The query now takes scope whitelists (channels/lines/products; all-missing compiles to `(1=0)`, fail-closed) and all four entry points pass trusted scopes; claim rows carry `channelId` for tool-side re-checks. 参数经验跨租户读取关闭。
- **Row-level owner predicates on cross-channel memory**: `searchExperienceAcross` and `searchTeamSharedAcross` now require row `owner_user_id` to match the requesting channel's owner (channel-ownership transfer no longer leaks the previous owner's rows), and team rows exclude retired. 跨频道检索 owner 谓词。
- **Governance HTTP contracts**: `POST /memory/:id/reject` translates `MemoryAdminError` (was a 500 for `409 AGENT_MAINTAINED`); `GET /memory/:id/revisions` now matches the detail endpoint's owner rule. `/memory/:id/revisions` 读口径对齐。
- **Injection timing**: after-task curation fires 45 s after a task settles (no 30-min wait; first real job's next turn already injects the handbook — measured lag 45 s); `episodic-team-task` progress lines are excluded from automatic injection; FTS gains a CJK bigram precision board. 时机与排序。
- **Dual-memory coexistence fixes**: unprotect escape hatch, maintenance protection bits, private `dedupKey` namespace capture, agent-maintained kind reject guard. 双记忆并存四修。
- **Verification (2026-11-28)**: full unit suite **2,538 tests / 2,536 pass / 0 fail / 2 skip**; lint (incl. RSI red-line 35 files / 0 device writes), typecheck, i18n 4,008/4,008 unresolved 0, CSS vars 162, docs 101/0, mjs suites 18/18 + 3/3, production build, boot-smoke 6/6. Isolated-home acceptance: isolation matrix **53/53** (cross-channel/cross-session/cross-owner/write gates/key hijack/reject/5-driver coordination/incognito/health), local-model chain **19/19** (real 24 MB download → live activation → 49-row backfill → paraphrase rank ≤2 → FTS fallback), timing **8/8** (handbook lag 45 s). Real-model acceptance with **ustc/deepseek-flash**: normal scenario **11/11** (sedimentation landed; retrieval answer cites memory score 0.98; dialog sediment; handbook; graph 6 nodes/5 edges/2 communities; five-source injection) and production-line scenario **15/15** (sim-twin line with attestation; `recipe_propose` → HITL approval → dispatch → **readback 68 verified**; provenance with approval anchor; fail-closed claim chain while unassessed; promotion gate rejects 1/2 independent observations; channel-scope experience does not leak into another channel's line search; cross-channel team search hits; real-model cross-channel answer cites 90 MPa/2.16 mm with dedup-key provenance). **Mimosa deep scan completed twice with a sealed report** (sha256:b8a235a0… / 762b8291…); 46 findings triaged to 0 true positives on the production surface (16 in gitignored local workspace artifacts, the rest analyzer false positives on i18n label strings, zod `safeParse` "path-traversal", `spawn … shell:false`, parameterized SQL and operator-configured fetch through the SSRF guard). The scanner's own coverage verdict stayed `inconclusive/partial` on this machine (phase resource limits, same root as the long-standing `scanner_enobufs`), so this release does **not** claim a full security pass. 门禁与实机全绿；Mimosa 深扫有 seal 且 46 项逐一甄别为误报/本地产物，但扫描器覆盖结论在本机仍为 inconclusive——**不宣称完整安全通过**。

## v0.21.0 — Session management in the chat page and in-place delete confirmation（2026-11-26）

- **Chat page holds sessions**: the channel page shows a session bar (群聊 / 会话, running and total counts, status, create) and embeds the session detail (members, messages, Session Context, session composer, rename, archive, close). The sidebar 「会话」 list returns to group chat with the active session highlighted; archiving the active session selects the next available session or group chat. 对话页统一承载群聊、会话条、新建与详情；侧栏可回群聊并高亮当前会话。
- **Manual sessions can be renamed, archived and restored**: `PATCH /api/workshop/channels/:id/sessions/:sid` renames a manual session only, `POST …/archive` archives it, `POST …/restore` restores the archived row, and `DELETE …/:sid` purges it only after it is archived and closed. A close still in flight is bounded to 150 ms (`SESSION_CLOSING`), and a rename or archive of a task, project or catalog session is refused. Archived rows are listed through the visible channels and the owner scope only. 手工会话才能改名/归档/删除；直派与项目会话被频道生命周期拒绝；归档清理有 150 ms 关闭边界。
- **Delete confirms in place**: channel unmount, workspace delete, team and member removal, DAQ node unbind, Town device/channel removal, DCW product/recipe/template removal, AML dataset/model/job removal, settings Skill/MCP/AgentPrefab/Runtime group and archived-session purge all use the shared `ConfirmPopover` (a standard `a-popconfirm`). Cancelling sends no request; only confirm acts, and dangerous buttons are red. Multi-step governance dialogs (unmount diff, role changes, plugin disablement, project completion) stay as they are. 所有普通删除在触发点确认，取消零请求；AML 删除不再 fail-open。
- **Retire the standalone sessions view**: `Rail`, view options and number shortcuts no longer offer sessions; `?view=sessions` maps to `chat`; old session surfaces become embedded detail or are removed. Project task and session directories open `?view=chat&channel=…&session=…` and select the target once. 独立多会话视图移除，旧深链落到 chat，项目深链只选中目标一次。
- **Verification (2026-11-26)**: an isolated production build and real Chrome UI — group chat → create session → auto-selected detail → message → back to group chat → sidebar session → rename → archive → group chat; channel unmount and archived purge confirm/cancel; 760 px no overflow, 0 page errors / 0 failed requests. Session contract **7/7**, full unit suite **2,371 tests / 2,370 pass / 0 fail / 1 skip**, eslint 0, typecheck, i18n 3,577/3,577 unresolved 0, docs 101/0 and build green. The Mimosa scan was not run this round and is **not** reported as a security pass. 隔离生产构建与真实 Chrome 验收全绿；Mimosa 本轮未运行，不冒充通过。


## v0.20.1 — DAQ readiness barrier, fail-closed Timescale schema and harness secret scrubbing（2026-11-25）

- **DAQ time-series readiness is a real barrier**: storage reports ready only after the adapter has finished initializing, or explicitly degraded to SQLite. Collectors, flush paths and acceptance scripts wait on it; online recovery, offline retry, stale initialization and stale rollup attaches are guarded by generation checks, so a late initialization can no longer overwrite a recovered adapter or silently drop samples. If the barrier itself rejects (Timescale and SQLite both failed), the flush records the failure and still attempts the batch instead of freezing the buffer until restart. 时序库就绪门对齐真实初始化/降级；旧初始化与旧旁路装配由代次守卫；屏障拒绝只记录、不再冻结刷盘。
- **Timescale fails closed on required schema**: tables, hypertables, tag columns and hot-path indexes are applied without swallowed errors; any required failure aborts initialization and releases the pool, while optional indexes and compression policies only warn. SQLite writes self-heal their schema instead of dropping rows, and writing through Timescale before initialization throws `TSDB_NOT_READY`. 必需 schema 失败即初始化失败并释放连接池；可选索引/策略仅告警；SQLite 写入自愈。
- **CI runs the release paths**: quick-gate now includes the standalone `.mjs` suites (18 assertions), and a new `build-smoke` job builds the production server, boots it on an isolated port, checks health/SSR/401 and verifies refusal to start without `NUXT_SESSION_PASSWORD`. `.mjs` 套件纳入 quick-gate，新增生产构建启动冒烟。
- **Host secrets are scrubbed from every harness child**: omp, line-spawn and the Claude Agent SDK share one name-based scrubber (`*_TOKEN`, `*_SECRET`, `*_PASSWORD`, `*_API_KEY`, `PGPASSWORD`, `MYSQL_PWD`, provider prefixes), with `AW_ENGINE_*` and explicitly supplied provider keys preserved. 三类引擎子进程统一清洗宿主秘密，显式 provider key 在清洗后合并。
- **Second-pass evidence redaction**: the first pass missed the agent `env` dump in `task-final.json` (`HUGGINGFACEHUB_API_TOKEN`, `ModelScope_API_KEY`); both are now `<REDACTED>`, the REST evidence log is tracked, and REPORT §6 records the miss. The pre-redaction commit remains in history — **rotate the exposed tokens**. 复审发现证据仍含两处明文凭据，已二次脱敏并补入证据日志；相关令牌必须轮换。
- **Verification (2026-11-25)**: isolated production-build acceptance — line onboarding V1–V6 8 pass / 0 fail (V6 skipped without a protected-line fixture), REST 73/73, DAQ 17/17 with the degraded path still fail-closed, prefab binding 15/15, a real omp goal task COMPLETED with a data-grounded deliverable; full unit suite 2,350 pass / 0 fail / 1 skip; typecheck, lint, i18n 3,496/3,496, docs 101/0, quick-gate and build-smoke green. The Mimosa scan stayed incomplete (`runStatus=inconclusive`) and is not reported as a security pass. 隔离生产构建实机验收与门禁全绿；Mimosa 仍不完整，不宣称安全通过。

## v0.19.0 — Workshop mark, generated icon set, power-on boot and a rebuilt button family（2026-11-24）

- One mark on every surface: the A of the workshop gantry is a single silhouette — flat apex, 216-unit baseline, triangular counter, no gradient inside the letter, no glow. The sidebar (`AwLogo.vue`), the title rail, the boot splash, the browser favicon, the docs-site favicon and the desktop badge now carry the same path, and it still reads as an A at 16 px. 品牌字标收敛为单一实心剪影；侧栏、标题栏、启动页、网页与文档站 favicon、桌面图标同源，去掉渐变与辉光。
- The desktop icon set is generated from SVG masters by `pnpm brand:desktop` (`scripts/desktop-brand.mjs`): a 512 badge, a nine-entry `icon.ico` (16–64 BMP, 128/256 PNG), 180/512 PNGs for the web and 32 px tray glyphs. Nothing is hand-exported any more. 桌面图标改由脚本从 SVG 母版按目标尺寸光栅化并封装 ICO，不再手工导出二进制。
- The tray glyph follows Windows instead of reusing the 512 badge (which was a dark blob at 16 px): signal mint on a dark taskbar, deep jade at 4.8:1 on a light one, swapped on `nativeTheme` changes. 托盘改为裸字标并随系统主题切换。
- The boot splash became a one-shot power-on sequence: a scan line crosses the window, a mint outline draws the mark and hands over to the solid glyph, and the brand rule becomes a four-station boot rail whose pips sit at the real stage progress; assembly re-traces the outline once and ready completes the rail. Progress still comes only from the backend, nothing loops while waiting, `prefers-reduced-motion` keeps every state and drops the motion, and the CSP/IPC surface is unchanged. 启动动画重做为一次性通电序列（扫描 / 描字 / 信号轨 / 装配复检）；进度仍是真实阶段，等待期间没有循环动效。
- Frontend review fixes: the header trail no longer falls back to English slugs for `/tools`, `/data`, `/studio`, `/studio/board`, `/studio/pipeline`, `/optimizer` and `/ontology` (they read “Tools / Data / Studio…”); the appearance switch is labelled 「暗色」 instead of flipping between 「亮色 / 暗色」 while the switch itself tracks dark mode; the login dialog validates empty credentials before posting (it used to fire a request and show a raw `400 Bad Request` toast); the sidebar tagline is back to 11 px. 顶栏航迹补齐 7 条路由元数据；外观开关标题与开关语义对齐；登录框空表单不再发请求。
- The close-session control in the session header was rebuilt: it used a stock antd `danger` small button — 14 px label in a 24 px box, a 17 px box-in-box `square-x` glyph, **zero** gap between icon and text, and a third red (`#c0261f`) that matched neither the product vermilion nor the rest of the danger surfaces. It is now a 26 px chip on the semantic danger wash (`--tone-danger-bg` / `--tone-danger-dot`), 12.5 px/600, 13 px single-stroke ×, 6 px between glyph and label, hover deepens fill and adds a 32 % edge, `:active` scales, `:disabled` shows a spinner, and the confirmation's primary button is solid vermilion instead of brand green. 会话标题栏「关闭会话」重做：浅语义红底 + 朱红字、12.5px/600、13px 单线叉号、图标与文字 6px 间距，悬停加深、确认框按钮改实心语义红；不再使用组件库默认的 24px/14px 描边红按钮。
- Same defect class swept across the app (54 real loads, 27 routes × 2 themes, every antd button measured): inline `i-tabler` icons inside antd buttons had no spacing (antd only spaces its own `.anticon`) — 20 occurrences now 0; antd's `autoInsertSpaceInButton` was widening two-character Chinese labels (`部 署`, `刷 新`, `校 验`, `取 消`, `确 定`) — disabled, 14 occurrences now 0; `colorError` was a separate red from `--tone-danger-dot`, now the same value in both themes; 15 destructive confirmations (delete user/template/schedule, remove member/node, revoke token, reset tools) now confirm with the danger button instead of the brand-green one. 全站同族缺陷：按钮内联图标贴字 20 处清零（统一 6px 间距）、二字中文被 antd 自动插空格 14 处清零、antd error 色与产品语义红合并、15 处破坏性确认框改用危险色按钮。
- Wide tables keep their own horizontal scroll: antd only adds `overflow` to `.ant-table-content` when `scroll.x` is configured, so at 1024 px `/tokens` rendered an 861 px table inside a 702 px container with the action column 100 px outside the viewport and no scrollbar anywhere. The table content/body wrappers are now scrollable, so the row actions stay reachable. 未配 `scroll.x` 的宽表在桌面档也会被裁：`/tokens` 1024px 下操作列被裁到视口外且无滚动条，现改为表格容器内横扫。

- **Verification (2026-11-24)**: full unit suite **2,307 tests — 2,306 pass / 0 fail / 1 conditional skip**; desktop contracts 33/33; lint 0 errors / 0 warnings (incl. the RSI red-line scan); typecheck; CSS variables 162; i18n 3,441 / 3,441; `docs:check` 101/0; production build; real-browser pass **27 routes × 2 themes = 54 loads with 0 page errors and 0 horizontal overflow** (`docs/audit/evidence/2026-11-24-brand-refresh/REPORT.md`). Icon generation is byte-reproducible and every ICO entry 16–256 was decoded and inspected — this review caught a BMP-encoding defect where 16–64 px entries were noise, fixed and re-verified before packaging. The NSIS build was installed over the previous app (`/S`, exit 0); the installed exe, taskbar icon and tray glyph were checked on screen. Evidence: `docs/design/desktop-chrome/acceptance.md` (2026-11-24) and `live-*-20261124.png`. 本轮安全扫描没有完整封印结论，不宣称安全通过。
- **Button-family verification (2026-11-24)**: 142 buttons across 54 loads — icon-glued 0, CJK auto-space 0, danger off-palette 0 (the two hits are correctly disabled rows); geometry across 7 routes × 3 viewports (1440/1024/390) × 2 themes = 42 loads with 0 document overflow and 0 clipped buttons; close control contrast 5.36:1 light / 6.87:1 dark (AA); keyboard reachable in 32 Tab steps with the 2 px focus ring, Enter opens the confirmation whose primary is `#a83f34`. Evidence: `docs/audit/evidence/2026-11-24-close-session-button/REPORT.md`. 按钮族审计与几何检查全绿；证据与未修的既有行为（Esc 不关 popconfirm、`/users` 自身行禁用灰属正确态）记录在报告里。

## v0.18.0 — Console channel scoping, API identity-first reads and a shared visual refresh（2026-11-23）

- Channels created over REST are mounted to the owner's default workspace — created on demand, or an explicit `workspaceId` validated before the channel row exists — so they are discoverable in the workspace-scoped console (`/workshop/w/:wsId`). 控制台是工作区作用域：REST/脚本建的频道现在会挂到 owner 的默认工作区，显式 `workspaceId` 在建频道前校验归属，避免孤儿频道。
- The console's own “new channel” dialog now sends its workspace id with the create request instead of mounting afterwards. Before this, a channel created inside any workspace was also attached to the owner's oldest/default workspace, so multi-workspace users saw channels duplicated and a phantom 「默认工作区」. 界面建频道改为随创建请求提交 `workspaceId`，不再二次挂载；修复多工作区用户「频道串区 + 凭空多出默认工作区」的缺陷。
- Detail and task REST handlers, DAQ external ingest and the A2A `message/send` method resolve the caller's identity before looking up the resource, so an unauthenticated caller can no longer distinguish “id exists” from “id missing” by 404-versus-401. `security.a2aCardPublic` now also guards JSON-RPC `agent/getCard`. 11 个详情/任务 handler、数采推送与 A2A 方法改为先验身份后查资源，关闭未鉴权的 ID 枚举通道；AgentCard 公开开关覆盖 RPC 路径。
- `GET /api/workshop/dcw/line/query` applies a 24-hour default window when `from`/`to` are omitted. An unbounded query aggregated the whole `daq_samples` hypertable (10–15 s against a shared Timescale, growing with history). 省略时间窗时按最近 24h 查询，避免任何登录用户触发全表聚合。
- Shared visual layer refresh: token-only colours in the refreshed pages, keyboard-complete settings tabs (`role=tablist`, arrow/Home/End, `aria-controls`), sidebar drawer focus trap with focus return and scroll lock, labelled header controls with `aria-pressed`/`aria-expanded`, HITL popover semantics, ≥44 px touch targets on narrow viewports, and a redesigned desktop boot splash whose meter follows the real boot stages (`transform`, strong ease-out, `prefers-reduced-motion`). 共享主题、设置页签、导航抽屉、头部控件、HITL 浮层与启动动画的键盘/读屏语义与动效收敛。
- **Validated experience is replay-safe**: `upsertExperience` keyed by the source-derived `dedup_key` (for example `exp:task:<id>`, which carries no content hash) used to refresh title, content, outcome, scope and importance even on `validated`/`retired` rows while keeping the curated status. A replayed task could therefore change the text behind a validated label. Curated rows now keep all five fields; candidates still refresh. 同一任务重放不再改写已验证经验的正文/标题/结论/范围/权重（`experience-replay-immutability` 2 用例）。
- Documentation alignment: the MCP guide lists all 38 tools (adding `aw_recipe_list/update/mark_good`), the nine bundled skills and 14 MCP test groups; README layout claims now match the shipped 1180 px project grid and two-column project detail. 文档与实现对齐（工具清单、skill 清单、项目页布局）。

- **Verification (2026-11-23)**: full unit suite **2,306 tests — 2,305 pass / 0 fail / 1 conditional skip**; lint (incl. the RSI red-line scan) 0 error, typecheck, CSS variables 162, i18n 3,441:3,441, `docs:check` 101/0, MCP 14/14, plugin lifecycle 22/0, skills 197/0, frontend lifecycle 3/3, twin providers 5/5; route-derived API sweep on an isolated instance — **503 handlers / 1,060 probes, 0 server errors**; console channel creation verified end-to-end in a real browser; line governance **44/44** on an isolated instance with HITL; **27 routes × 2 themes = 54 page loads** with 0 page errors and 0 horizontal overflow. Evidence: `docs/audit/evidence/2026-11-23-release-acceptance/REPORT.md`. 本轮验证数字与证据路径见报告；安全扫描未完成，不宣称安全通过。

## v0.17.5 — Desktop tray, close-to-tray and boot splash（2026-11-23）

- Closing the desktop window now hides it to the system tray instead of stopping the local backend. The titlebar close button is labelled 「关闭到托盘」; the tray icon restores the window on click/double-click, and the same menu can switch to close-to-exit. 关闭窗口默认最小化到托盘，本机服务与正在运行的任务继续工作；托盘图标可恢复窗口。
- Native tray menu: live service state and `127.0.0.1:<port>`, reload UI, restart local service, check updates, open data/log directories, diagnostics, and a 设置 submenu with five persisted toggles — close to tray, launch at login, start hidden, tray notifications and automatic update checks. Settings live in `<home>/electron/settings.json`; `launchAtLogin` uses the Windows login item only in the packaged app. 托盘菜单提供服务状态、重启服务、检查更新、数据/日志入口、诊断与 5 项设置。
- New boot splash: a frameless 660×440 initialization window appears immediately and reports the real stages (environment → data → service → workshop), a timestamped trace, elapsed time and progress. The main window is revealed only after `/api/health` reports `status=ok` / `workshop=ready` and the page has loaded; failures show retry, open logs and quit. 启动动画显示真实初始化阶段；后端就绪后才进入主界面，失败可重试。
- The tray is created before the backend starts, and `desktop-status.json` records `phase`, `bootStage`, `port`, `trayCreated`, `windowVisible`, `settings` and `lastError` for diagnostics and acceptance. 启动即创建托盘；状态文件便于诊断与验收。
- The splash follows the existing mint/graphite instrument language (dot grid, signal rule, staged checklist, `prefers-reduced-motion` support) and is CSP-locked to inline local assets. 设计与现有桌面品牌一致。
- Verification: focused desktop suite 33/33; source-mode Electron E2E — splash → ready, close → hidden with a healthy backend, second instance re-shows the window, start-hidden, close-to-exit, clean autoquit with no orphan backend; installer and in-app update evidence recorded in `docs/design/desktop-chrome/acceptance.md`. 本轮实机证据见验收文档。

## v0.17.4 — Back to main from standalone full-screen pages（2026-11-23）

- `/town` (digital twin, `town` layout) and `/workshop/w/:id` (bare `console` layout) now render a localized `AppBackToMain` control — a `NuxtLink` to the dashboard `/`, which uses the default layout with the navigation sidebar. Before this, the desktop window had no way back from the full-screen twin scene. 数字孪生与裸控制台新增「返回主界面」入口，回到带导航栏的仪表盘；桌面端不再被困在全屏页面。
- The control shows its label on desktop and collapses to an arrow below 640px while keeping `aria-label`/`title`; it derives colors from `currentColor`, so it works on both the dark HUD and the light/dark console. 控件自适应：窄屏只留箭头，亮暗主题通用。
- `/projects/:id` keeps its own “返回项目中心” (`/projects`) and “返回 Agent 工作台” (`/workshop`) entries — both nav pages. 项目页保留两条返回导航页的入口。
- Added a static contract test (`tests/standalone-return.test.ts`, 4/4): the control targets `/`, TownTopNav and the console Topbar render it, both locales define the labels, and the project page keeps its return links. 新增静态契约测试。
- Verification: focused test 4/4; i18n parity (3441/3441, 0 unresolved), CSS variables (161 refs), frontend lifecycle contract, ESLint and typecheck green; the production build serves `/town` with the control, and the installed 0.17.4 desktop navigates back to the dashboard. 生产构建与安装版实测。

## v0.17.3 — Desktop update install helper via WSH（2026-11-23）

- The silent install + relaunch step now runs through a detached, console-free WSH helper: `wscript.exe //B //NoLogo <fixed VBS>` with `AW_UPDATE_INSTALLER`/`AW_UPDATE_EXE` in the environment. The VBS waits 6 seconds, runs the NSIS installer with `/S` and waits for it, then restarts the executable from the install directory. 更新安装改由独立无控制台 WSH 助手执行（路径走环境变量）：等待 6 秒 → `/S` 静默安装 → 重启当前安装目录中的程序。
- Root cause of the two earlier failures (both reproduced on Windows 11): (1) `cmd.exe` does not understand the `\"` quoting Node applies to quoted argv, so the installer path never resolved; (2) Windows PowerShell exits immediately when spawned with `DETACHED_PROCESS`, so the 0.17.2 helper never ran. `wscript.exe` is a GUI-subsystem host and survives the parent's exit. 两条旧路径均实测不可用：`cmd.exe` 引号转义破坏路径；分离式 PowerShell 立即退出。
- Added `AW_UPDATE_AUTOINSTALL=1` (acceptance-only) to skip the confirmation dialog for automated end-to-end runs; unit tests pin the helper host/args and reject missing installer/executable/script paths. 新增验收钩子与回归断言。
- Verification: 0.17.3 acceptance run — installed build checks the release, downloads the installer through the API endpoint, verifies SHA-256, then the helper installs over the current install directory and relaunches the app. 安装版实测：检查 → 下载 → SHA-256 → 就地安装 → 重启。

## v0.17.2 — Desktop update install helper fix（2026-11-22）

- The silent install + relaunch step now runs through a detached PowerShell helper (`buildInstallHelper`) that receives the installer and executable paths through `AW_UPDATE_INSTALLER`/`AW_UPDATE_EXE`. The previous `cmd.exe` command string embedded quoted paths, and Node on Windows escapes those quotes as `\"`, which `cmd.exe` does not understand: the update reached “重启安装” but the installer never started after the app exited. PowerShell is invoked with plain argv, waits 6 seconds, runs the NSIS installer with `/S`, then restarts the executable from the install directory. 更新安装改由独立 PowerShell 助手执行（路径走环境变量），修复 `cmd.exe` 引号转义导致安装包未启动的问题。
- Added regression tests: the helper command line must not contain drive-letter paths, and a missing installer/executable path must be rejected. 新增回归测试。
- Verification: an installed 0.17.1 build checked the release, downloaded the 0.17.1 installer through the API endpoint (416,549,162 bytes; SHA-256 matched `SHA256SUMS.txt`), reached 「重启安装」, and exposed the broken `cmd.exe` helper (no installer process, install directory untouched). The PowerShell helper shipped here was then reproduced as a silent no-op (detached PowerShell exits immediately) and replaced in 0.17.3. 安装版实测暴露旧助手缺陷；本版 PowerShell 助手在分离启动时立即退出，0.17.3 已改用 WSH 助手。

## v0.17.1 — Update channel endpoint and transfer budget fix（2026-11-22）

- Update downloads now use the GitHub API asset endpoint (`/releases/assets/:id` with `Accept: application/octet-stream`) instead of `browser_download_url` (which starts on `github.com`). The API endpoint works where `github.com` web is blocked but `api.github.com` is available; redirects still validate to the fixed `release-assets.githubusercontent.com` host and SHA-256 verification is unchanged. 更新下载改走 GitHub API 资产端点，避免受限网络下 `github.com` 不可达；重定向与 SHA-256 校验不变。
- The installer transfer budget is now 30 minutes (was 60 seconds) so a ~500 MB asset can finish on slow links; the checksum file stays bounded. 安装包下载预算从 60s 提升到 30min，慢速链路不再中途中止；校验文件仍限长。
- Verification: the real 0.17.0 asset was downloaded through the API endpoint and matched `SHA256SUMS.txt`; 0.17.1 installer/update flow re-verified below. 实网资产经 API 端点下载并通过 SHA-256 校验。

## v0.17.0 — Integrated desktop chrome, shared home, and in-app updates（2026-11-22）

- Desktop chrome: a frameless `BrowserWindow` with a 40px product title rail (brand mark, live page title, local service status, custom minimize/maximize/close), while the content area remains a separate `WebContentsView` loading the unchanged Nitro page. The rail follows the app's light/dark theme and hides the page label when the document title is only the product name. 桌面壳：40px 一体化标题导轨 + 独立内容视图，不改写网页内容；亮暗主题同步。
- Brand: new `A + channel bus` mark (`desktop/brand/icon.svg`) rendered to a transparent-corner PNG/ICO; used by the installer, executable, window and the rail's top-left logo. 新品牌图标统一用于安装器、可执行文件、窗口和左上角 Logo。
- Shared data home: desktop now defaults to the same `~/.AgentWorkShop` as Web/CLI (`AW_DESKTOP_HOME`/`AW_HOME` override), so both front ends read the same SQLite, plugins, config and AML state. The single-writer lock still prevents two backends writing one home at once. 桌面与 Web 默认共用 `~/.AgentWorkShop`，数据互通；单写者锁仍防止并发写入。
- In-app updates: the desktop checks GitHub Releases shortly after startup and every 30 minutes; a mint “更新 vX.Y.Z” pill appears when a newer release exists. Click downloads the installer, verifies `SHA256SUMS.txt`, and after confirmation runs the NSIS installer silently and restarts. Downloads are HTTPS-only, restricted to four GitHub hosts, reject credentials/non-443 ports/non-public DNS and validate every redirect. 内置更新：启动后与每 30 分钟检查 GitHub Releases；标题栏更新按钮 → 下载 → SHA-256 校验 → 静默安装并重启。仅允许四个 GitHub HTTPS 主机与公网地址。
- Supervisor health probe: fresh socket per probe and a 10s budget (was a 3s shared fetch) so a busy-but-alive dataset/plugin phase is not mistaken for a dead server. 健康探针改为独立短连接 + 10s 预算，降低重负载误重启。
- Verification: full unit suite re-run on the final tree; shared-home Web↔Desktop interop (both directions); real `omp` Channel job completed with artifact `端到端演示成功` on the real `~/.AgentWorkShop`; NSIS installer install/launch and the live update flow against the published release. 验证见 `docs/design/desktop-chrome/acceptance.md` 与本轮发布证据。

## v0.16.0 — Leader-managed worker AgentPrefabs and governed runtime boundaries（2026-11-21）

- Channel Leaders can create workers with a published AgentPrefab selector, atomically pinning `(prefabId, revision, slotValues, contentHash)` while keeping authoring and publishing restricted to the existing Prefab owner/admin surface. Leader updates support explicit revision replacement or `null` detach; omission preserves the current binding.
- Worker creation provenance is durable (`created_by_kind`, `created_by_id`, `created_via`, `created_reason`) and legacy rows migrate conservatively as `system/protected`. A Leader can only update/remove workers they created in the current Channel; human-bound workers, other Leaders' workers, leads, Project Leaders and open Session clones are protected. Removal cleans pending chat deliveries and instance node bindings without deleting global Agent templates or immutable Prefab revisions.
- Prefab authorization is fail-closed across native/REST/MCP/Project dispatch: malformed or hash-mismatched bindings, role-disallowed baseline tools, stale capability versions and template visibility crossings cannot execute or create side effects. Schema contract v9→v10 records the provenance columns.
- Verification: focused Leader/Prefab/migration suite 38/38; targeted review-fix suite 15/15; PR #262 quick-gate passed; Mimosa deep scan sealed `sha256:d8fc1b3d97302444223bf0872a5a7ae6b800102f4e3e6da7fb04248bd1ae8673` with 34 findings and dependency risk 0 (not reported as a security pass). Real OMP/DeepSeek execution, positive external MCP, browser click-through and physical HIL remain NOT_RUN/BLOCKED.

## v0.15.1 — legacy-home boot fix (schema contract v9)（2026-11-21）

- Legacy-home boot fix: a 0.7-era home (no migration ledger, `chat_deliveries` shaped without `attempts`/`next_retry_at`/`claimed_at`) crashed on boot with `no such column: next_retry_at` — the contract SQL created `idx_chat_deliveries_retry(status, next_retry_at)` before the column-backfill migration. The index moves out of the contract SQL and is created idempotently (`ensureChatDeliveryRetryIndex`) right after the backfill; SCHEMA_CONTRACT_VERSION bumps to 9 so existing v8 databases replay cleanly. 0.7 时代存量家目录启动即崩的修复：重试索引移出契约 SQL、补列后幂等创建，契约版本升到 v9。
- Verified against a copy of a real 2026-11-02 legacy home: boot completes, the three columns are backfilled, the retry index exists, schema-contract v9 is recorded, and the AgentPrefab columns land in the same pass. 在真实旧库副本上实证：boot 完成、三列补齐、索引重建、契约 v9 落账、Prefab 列同批就位。
- npm-installed 0.15.0 instances on pre-ledger homes were affected; fresh homes were never affected (first boot creates the full current schema). 全新家目录从未受影响；受影响的是 npm 安装后在旧家目录上的启动。

## v0.15.0 — AgentPrefab capability assembly: managed Skills, external MCP, pinned revisions（2026-11-21）

- Managed Skills catalog: Agent Skills-standard `SKILL.md` discovery across built-in `skills/`, managed `<configRoot>/skills`, `~/.agent/skills`, `~/.agents/skills`, XDG and `AW_SKILL_ROOTS`; import stages an immutable content-hash copy under `<configRoot>/skills/<name>/<hash>/` (disabled by default), enable/disable/delete are admin-audited, and no script inside a Skill package is ever executed during discovery, import or activation. 受管 Skill 目录：标准发现（内置/受管/`~/.agent` 等全局根）、按内容哈希不可变导入（默认未启用）、管理员审计启停、全程零脚本执行。
- External MCP broker: admin-registered HTTPS-only Streamable HTTP manifests at `<configRoot>/mcp/servers/` with `AW_MCP_*` environment credential references; discovery produces pending tool records and an admin must review each tool as `shared-safe` data + `read` classification before any call; identity/credential-generation/protocol/tool-name/schema changes and `maxDiscoveryAgeMs` expiry flip tools back to pending; outbound calls run the SSRF egress guard (private/loopback/reserved rejected, pinned DNS, same-origin redirects only, no auto-retry) and tools are exposed as `mcp_<server>_<tool>`. 外部 MCP 代理：HTTPS 清单 + 环境凭据引用 + pending→评审（shared-safe 只读）+ 失效自动回 pending + SSRF 出口防护。
- MCP ingress identity hardening: every HTTP MCP request re-authenticates its bearer token; sessions are bound to the authenticated agent principal (`MCP_SESSION_PRINCIPAL_MISMATCH` on change) and revalidate member/channel/token state per request; the device surface (`device.list`/`device.read`/`device.bind_agent`) is scoped to the caller's authorized workspaces with self-binding only. MCP HTTP 入口逐请求鉴权、会话绑主体、设备面按授权工作区收窄。
- AgentPrefab revisions: draft validation (slot-key regex, forbidden executable slot keys, capability kinds tool/plugin-tool/skill/mcp-tool) → CAS-published immutable revisions with content hash → Channel members pinned to `(prefabId, revision, slotValues)` via the binding API; a capability catalog projects builtin tools, plugin tools, managed skills and approved MCP tools into one switch surface. AgentPrefab 修订：草稿校验 → CAS 发布不可变 revision → Channel 成员固定绑定；能力目录统一开关面。
- Runtime assembly: the effective capability set is recomputed per invocation as prefab selection ∩ system enablement/review ∩ Channel/Project policy ∩ role/industrial gating ∩ harness support; prefab prompts inject as a low-trust context prefix; `activate_skill` serves only pinned enabled managed skills as low-trust text; session clones, task-instance channels and project work items freeze binding snapshots (with sha256) at creation and retries reuse them; missing required capabilities fail closed with 409 `PREFAB_REQUIRED_CAPABILITY_MISSING`. 运行时装配：每次调用重新授权的多层交集；预制体提示词低信任注入；快照冻结与重试复用；必需能力缺失 fail-closed。
- Packaging & docs: `skills/` ships with the production build (zod duplication fixed via direct-dependency override); bilingual AgentPrefab/Skills/MCP guide and README sections; the live-acceptance workflow gains the L10 prefab leg. 打包（skills 随产物分发 + zod 重复依赖修复）与双语文档；实机验收轮新增 L10 腿。
- Verification: merged-main gates at `87805eaf` all green (typecheck/lint/build/docs 101/0/i18n 3439/3439/skills 197/0/MCP 14/14/unit 2185/2186 with 1 conditional skip); isolated fresh-instance live acceptance 21/21 (discovery→import→enable→publish→bind→narrow→activate→deny→snapshot→no-auto-upgrade→revoke→MCP checks); provisioned instance passed two restart-persistence cycles (write-attempt ledger 3277 rows identical, never resent) and live bench-gate triggers. 验证：合并主干门禁全绿；隔离实例实机 21/21；存量实例重启持久性与治理评测门实机核验。

## 兼容性边界(v0.15.0)/ Compatibility boundaries

- Database schema contract v7→v8 is additive (`agent_prefabs`, `agent_prefab_revisions` tables plus prefab columns on `channel_agents`/`channel_sessions`/`project_work_items`); existing databases migrate on boot via the migration ledger, and rows without a prefab binding keep the exact legacy behavior. Schema 契约 v7→v8 为增量迁移；无绑定的存量成员保持既有行为。
- A published prefab revision is immutable; publishing a new revision never auto-upgrades existing bindings — members must be explicitly re-bound. 已发布 revision 不可变；发布新版本不自动升级既有绑定，需显式重绑。
- External MCP first rollout accepts only reviewed `shared-safe`/`read` tools over HTTPS to public addresses; write-classified tools, private targets and non-HTTP transports are rejected; credential values never enter manifests, UI, logs or prefab revisions. 外部 MCP 首版只放行评审过的 shared-safe 只读工具；凭据值不进入清单/界面/日志/预制体。
- Managed skills are injected only as low-trust text through `activate_skill`; the platform never executes skill scripts and treats skill content as untrusted data. 受管 Skill 仅以低信任文本注入，平台不执行其脚本。
- Not yet verified: external MCP positive live trace against a public HTTPS server, real OMP-model work under a prefab, and browser UI click-through acceptance; the Mimosa deep scan is sealed but inconclusive — no security-pass claim. 未验证项如实记录：外部 MCP 正向实网、Prefab 下真实模型作业、浏览器点击验收；Mimosa inconclusive 不作安全通过声明。

## v0.14.0 — Governed product experience: immutable versions, one resolver, fenced writes（2026-11-20）

- Immutable experience versions: insert-only `experience_versions` with content/evidence snapshot hashes, CAS head pointers (`EXPERIENCE_VERSION_CONFLICT`), transactional idempotent backfill (legacy rows → `legacy-unverified`, never auto-injected), cross-kind key isolation (`EXPERIENCE_KEY_CONFLICT`). 不可变经验版本：只插不改 + CAS 指针 + 幂等回填（旧行 legacy-unverified 不自动注入）+ 跨 kind 键隔离。
- One governed resolver: authorization-epoch → product/recipe scope → purpose gating; `automatic` reads require `validated` + `canary/active`; overlay cache keys include the epoch so revocation/product-switch stops injection on the next turn. 统一解析器按 epoch/作用域/用途闸读取面，撤权与换产品即时停止注入。
- Host-provenanced release gate: promotion to `active` requires a `host-evaluation` ledger row carrying the **real** C−B measurements (`pValue: null` when no significance test ran); release is pending → audit-acked → CAS with maker-checker separation; withdrawal stops injection without rewriting facts; client-submitted bench is display-only. 发布门要求宿主来源评测并只写真实测量值；两段提交 + maker-checker；撤销只停注入。
- Durable write-attempt ledger: prepared/dispatched/verified/rejected/not_sent/unknown persisted around every plant write; restart reconciliation classifies unclosed attempts (`not_sent` / `unknown`) and **never resends**; old approvals are rejected on generation/lease/context/payload mismatch; HITL rows gain the correlation columns. 产线写持久账本，重启对账不重发；旧批准按代次/租约/上下文/载荷拒绝复用。
- Plan progress & fencing: project observability exposes `planProgress` (`pending_approval/applied/rejected/attention_required`) and `PLAN_CHANGE_PENDING` rejects manual work items conflicting with a pending plan approval. 计划进度投影与待批冲突围栏。
- Dependency health & evidence quality: provider/RPC/process/budget/queue/progress → bounded actions with unknown-effect → `attention_required`; batch quality gates control evidence/training on coverage and gaps; external jobs keep upstream terminal state faithful while artifact validity gates acceptance. 依赖健康分域决策；批次质量与外部产物有效性分开出账。
- Ontology tri-state & model reuse: missing declared edge is `unknown` (not refuted); critical-guard observability, recipe/product lineage, calibration and drift gate artifact reuse; ontology candidates carry evidence provenance behind the human publication gate. 本体缺边=未知；护栏可观测性与谱系闸工件复用。
- Acceptance runner & merged-main checker: simulation manifests BLOCK before any write unless environment/revision/targets/ownership-proof/arm-roots verify; the main-audit checker requires an exact SHA, ancestor merge commits, a clean checkout and a complete evidence-digested matrix. 验收清单预检先于任何写；主干审计绑定精确 SHA 与证据摘要。

## 兼容性边界(v0.14.0)/ Compatibility boundaries

- Governed experience deployment requires an explicit human release: new versions are `candidate`/`deployment='none'`, `automatic` reads need `validated` + `canary/active`, and `legacy-unverified` backfilled rows are never auto-injected even if their historical status was `validated`. 受治理经验的部署必须经人工发布：新版本为 candidate/none，自动注入只认 validated+canary/active，回填旧行 legacy-unverified 不继承部署。
- Unclosed plant-write attempts reconcile to `not_sent`/`unknown` on restart and are never auto-resent; `unknown` requires independent human verification. 未闭合产线写尝试对账为 not_sent/unknown 且绝不自动重发；unknown 须人工独立核实。
- Promotion to `active` requires a host-provenanced evaluation row; client-submitted bench remains readable but cannot authorize release. 晋升 active 必须引用宿主来源评测；客户端自报台账只读展示、不能授权发布。
- Existing `validated` experience rows are backfilled as `legacy-unverified` with `deployment='none'` — surface them through the review purpose or re-release them through the new gate if they should stay injectable. 既有 validated 行回填后不再自动注入，需经审阅面查看或走新发布门重新发布。
- The agent-token bridge lacks trusted turn provenance: hazardous and authorization/dispatch tools are filtered and denied; plugin tools must explicitly declare `riskClass: 'read'` to pass that layer, with other governance checks still applicable. agent-token 回程桥缺少可信回合来源，危险和授权/派发工具被过滤并拒绝；插件须显式声明只读风险类别才能通过该层。
- `dispatch_task` rejects combined `grant_node_ids` / `grantNodeIds`. Where needed, explicitly grant with `team_grant_nodes` before dispatch; these are not atomic and a failed dispatch does not undo the grant. `manual` is the delegation default; `auto` requires `confirm: true`. 派发不再随任务授权，应先单独授权再派发；失败后检查并按需撤销授权。
- Aborted native omp work or supervision turns retire their process. Late-frame provenance after normal completion remains unresolved; no new physical HIL or security-pass claim. 原生 omp 工作或监督回合中止时退役进程；正常完成后的迟到帧来源问题仍未解决，不作新增物理 HIL 或安全通过声明。
- Saved Channel scenario prompts, member configurations and custom prompts are not automatically rewritten. Review and manually migrate obsolete combined-grant instructions while preserving customization. 存量场景提示词、成员配置及自定义 prompt 不会自动改写，请检查并手动迁移旧指令。
- Structured recipe-propose approval cards take a 0-based `choice` index into the package list; an out-of-range or missing `choice` on an approval is fail-closed denied. 结构化配方审批卡的 `choice` 为方案集 0 基下标，越界或缺失一律按拒绝收敛。
- Simulator 冷启动清空预设设备:after a simulator process restart, re-materialize blueprint devices before platform writes (platform recipes/journals persist independently). 仿真器进程重启会清空预设设备，平台写入前需重新物化蓝图（配方与台账独立保留）。

## v0.13.0 — IDD/RAG plugin v1 contract & three-system acceptance（2026-11-18）

- diag-bridge v2.4: `external/v1` becomes the primary contract with a pre-submit `GET /capabilities` probe (5-min fingerprint cache) and explicit `contract=legacy` fallback; v1 six-state lifecycle, `awaiting_input` holds the line single-flight lock and ages to `expired`; new `diag_chat` / `diag_stop` / `diag_deposit`; all seven intents and ontology/preprocessing/report-language pass through; 9 error codes map to readable guidance. diag-bridge 主契约迁移 external v1（提交前定轨/legacy 回退），新增续聊/停止/入库工具，全 7 意图与本体参数透传。
- rag-bridge v2.3: document tools `kb_doc_create/search/read/catalog` on `aw-docs` (separate kv from `aw-industrial`); two-stage retrieval primary with labelled keyword fallback; idempotent create plus `index-document` (vector + BM25) because a whole-KB reindex does not refresh the backend's in-process BM25 index. rag-bridge 新增文档工具族与 aw-docs 库，two-stage 主检索、关键词降级；创建幂等并以单文档索引刷新 BM25。
- Closed loop: `diag_deposit` reads a completed run's report → `aw-docs` write → index → tags → two-stage self-check; empty report fails readably without a partial document. 诊断报告一键入库并检索自查；空报告可读失败不落半截文档。
- Safety/observability: `isPolicyWriteTool` unions the static write list with registered plugin `riskClass='write'` tools (live registry, no cache window); plugin health exposes per-tool ok/err counters; write tools emit ops audits. 插件写工具纳入 fail-closed 写族联合判定；health 暴露工具计数并留写审计。
- Verification: lint, typecheck, build; unit **2059/2060** (1 skipped). Fresh-home three-system acceptance: provisioning 9/9, channel forge 11/11, V1–V6 11/11; **142 host tools** (127 builtin + 15 plugin, +965 schema tokens); a real model turn natively called `kb_doc_search → kb_doc_read → diag_run → diag_status`; governed loop **SP 156→150→144→138 °C** (HITL every step, device-confirmed 1/1, PV retest 3/3 inside [138,142], mean 139.68), recipe v2 frozen. Evidence: `docs/audit/evidence/2026-11-18-idd-rag-plugin-v1-contract/REPORT.md`.
- Boundaries: IDD's quick-screen/stability skill did not reach a terminal state on a 60-min / 2,312-row export within 40 min (external engine/skill behavior; plugin submit/poll/stop/failure normalization verified); the deposit→index→retrieval loop is proven with a clearly-labelled mock-engine report because no real analysis run completed; cloud model providers were unavailable during acceptance (quota/subscription/connection) so the real-agent turn used a local 9B model; Mimosa deep scan sealed but **inconclusive** — no security-pass claim. 如实边界：IDD 技能终态不稳定（外部）；deposit 闭环用明确标注的 mock 报告证明机制；云端模型不可用改用本机 9B；Mimosa inconclusive 不宣称安全。

## v0.12.0 — round-3 agent safety boundaries（2026-11-17）

- Claim-token lifecycle: durable per-claim UUID tokens with exact-token CAS for claim/release/requeue/consume/quarantine (`messages.claim_token`, schema contract v3); steer settlement rechecks claim eligibility before consume and quarantines recovery-held linkage instead of replaying it. Claim 令牌全生命周期按精确 token CAS 结算;steer 结算前复检资格,恢复保留联动改为隔离不重放。
- Legacy recovery holds with an audited operator disposition: startup holds for active task trees with missing/invalid leases; admin-only `GET /api/workshop/tasks/recovery-holds` and `POST /api/workshop/tasks/:id/recovery-disposition` (audit-logged; releases the connection-tree marker, requeues in-flight messages by retry budget, never auto-replays, task state untouched). 旧任务恢复保留新增管理员处置面（审计留痕、不自动重放、任务状态不动）。
- DCW transport-ack write verification (`holdObserve`): a transport-acknowledged write releases the hold interlock only after an independent DAQ observation follows the target; timeout or missing declaration surfaces an explicit `lastError` instead of silently disabling the heartbeat forever. Observation polls slide their read window and supersede per write generation. transport-ack 写经独立 DAQ 观测跟随才解除保写锁;超时/未声明显式报错而非静默停心跳。
- Simulator ownership attestation: the vendored simulator exposes `/api/attestation` echoing a spawner-injected nonce; `sim-attest.mjs` spawns fail-closed fresh instances; all onboarding entry points verify nonce + loopback + pid + endpoint binding before any platform API request; verify-line V2/V3 writes are unblocked against attested simulators with live driverConfig binding. 模拟器归属证明（nonce 绑定）端到端落地,接入脚本证明前零平台请求,V2/V3 写验收解封。
- Idle-unload guard excludes permanent zombie messages: task-linked rows whose every referenced task no longer exists can no longer block idle unload; raw rows are retained as evidence. 孤儿任务引用不再永久阻塞空闲卸载,原始行留作证据。
- Bugbot hardening: holdObserve observation slides its read window (dense DAQ cadence could pin the newest sample and spuriously time out healthy writes); governance audit pairs driver_start/driver_end on every pre-flight failure; onboarding endpoint scanner matches explicit port/URL keys only. bugbot 加固三件套（观测滑动窗/审计配对/扫描器收紧）。
- Verification: lint, typecheck, build; unit 2015/2017（唯一失败为 main 既有 optimizer 测试,与发布分支零交集）; live acceptances — FA line end-to-end (attested sim → provision 14/14 → forge 7/7 → verify 10/0 incl transport-ack observation with holdBlocked auto-release), RSD line closed loop (analysis → recipe_propose → HITL → governed write verified 1/1 → journal → retest 111.687→108.527 matching model), paper-operator acceptance (optimization_explore Eq.1 live: u0 anchor → HITL choice=0 → journal 146→140 src=agent → exploration record), dual-scenario dispatch/memory (generic + integrated). Mimosa deep scan completed with seal (43 findings triaged, none exploitable business-path; no security-pass claim).
- Boundaries: simulator evidence only, not physical HIL; omp upstream instability under concurrent harness load (PROCESS_EXIT rebuild loops, 15-min supervise hard timeout caps wedged turns; platform defenses hold — no message loss, no double execution); RAG internal `kb_agent` write path remains unreliable (direct API proven); Mimosa inconclusive is not a security pass.

## v0.11.3 — runtime/security hardening, packaged release（2026-11-16）

- Channel config recycle no longer cancels an in-flight root task: supervise marks the lead busy, recycle defers on active work, and the scheduler aborts with an explicit runtime-stop reason.
- `markConsumed` uses a state-only `state='consuming'` guard: it cannot consume while the message is pending or dead, but a stale completion can still consume it after a new claim returns it to `consuming`. This is not per-attempt ownership CAS. `markConsumed` 仅按状态守卫；消息重新认领为 `consuming` 后旧回合仍可能将其消费，并非按执行次数隔离的 CAS.
- DAQ/DCW/MES test-driver routes close the legacy-unset SSRF hole; rag-bridge `web_url` uses the same localhost allowlist as `base_url`.
- `idd-closedloop-bridge` reports `routesReady=false` instead of a false ok when the current IDD has retired the closed-loop HTTP routes.
- `npm pack` excludes local Mimosa/Nuxt state, logs and pid files.
- Verification: lint, typecheck, unit 1790/1790, build, docs 101/101, README, Skills 176/176, MCP 14/14, plugin lifecycle 22/22, SDK, twin 5/5; simulated five-protocol line + IDD optimizer skill + RAG + omp/`deepseek-flash` Channel V1–V6 25/25, HITL 62.5→64 MPa readback 64, retest 32.416 g.
- Boundaries: simulator evidence only, not physical HIL; V6 records no new protected-line journal anchor, not physical zero disturbance. RAG internal `kb_agent` timed out; Mimosa remains inconclusive and is not a security-pass claim.

## Next — PR-9 RSI Beta management surface (2026-11-14)

- Added a read-only RSI Beta management panel to the plugin page with server-reported status, strict flags/scope, adapter health, Context/Research/Evidence provenance, and limitations.
- Added an authenticated metadata route and fail-closed visibility: absent/off flags or absent, stale, or foreign scope never expose an operational Beta surface.
- No approve, promote, actuate, control-write, or profile activation controls were added; existing UI/runtime behavior remains unchanged when Beta is absent or disabled.
- Release notes and operational boundaries: `docs/rsi-beta-management.md`.


## v0.11.2 — final acceptance closeout（2026-11-12）

- `recipe_trial` now rejects deterministic out-of-range and active recipe-window-invalid candidates before HITL, with no approval card, driver write, execution batch, or device mutation.
- Runtime input validation is fail-closed for null, booleans, empty strings, NaN, Infinity and nonnumeric strings; finite numbers and numeric strings remain supported.
- The PR #166 nearest-neighbor production helper has independent regression coverage for offset timestamps, exact timestamp precedence, tolerance boundary and beyond-tolerance missing values.
- Final main `6af25a8b`: unit 1516/1516, PLC 11/11, Agent 9/9, REST/WS/MCP 75/75, Project 14/14, RSI 32/32, multi-round RSI 10/10; UI screenshots captured from the isolated production-style instance.
- Boundaries are explicit: PLC is a digital twin, orchestration uses deterministic mock harnesses, and Mimosa full scan remained incomplete (`scanner_enobufs`); no security-pass claim is made.


完整发布产物与逐版本说明见 GitHub Releases:<https://github.com/kingdol666/AgentWorkShop/releases>

以下为核心版本节点——每个节点对应一轮可验收的能力跃迁,验收证据收录于 `docs/audit/`。

## v0.11.1 — 加固收口：取消硬停 × RSI 证据完整性 × Session 幂等 × 升级安全（2026-11-11）

- **Project 取消/终止硬停（#176）**：canceled 终态全写面 fail-closed（成员/审批/提案/绑定/成果/回调/对账）；runtime 缺失取消能力时 terminate 以 503 回滚；孤立任务实例频道事务内取消 + durable 回收。
- **RSI 证据完整性（#180）**：bench pValue 服务端按 perSeed 配对符号检验重算（客户端自报不再落台账）；经验 merge/promote validated 必须锚定本频道真实 COMPLETED 任务；pin 只渲染本频道 validated 且 scope 匹配的行；生命周期 expected-state CAS。
- **Session 幂等与停机屏障（#181）**：会话消息持久 clientMessageId（channel+session+actor+key 原子 INSERT→冲突回读；异载荷 409）；DAQ 帧 lineId 贯穿 ingest→REST→WS→前端；runtime stop 等待消费循环/dispose。
- **升级安全（#182）**：修复存量库升级启动崩溃（messages 幂等索引改在补列后创建）+ 回归测试。
- 验收：unit 1508/1508 · 生产式隔离验收 9 套件 0 FAIL。

## v0.11.0 — 项目中心 × RSI 经验演化 × 真实模型实证（2026-11-09）

- **项目中心**:`/projects` 成为一等入口(侧栏 / 工作台 / 命令面板 / 路由元数据);列表统计/搜索/筛选/每项目进度,`GET /api/workshop/projects` 追加 `summary` 零 N+1;详情真实频道名、五列执行看板、交付物三级门、决策事件统一时间线、`?tab=` 深链。实机 **39/39**。
- **RSI 经验演化**:沉淀(任务/评审/治理写)→ fail-closed 晋升门(单任务拒)→ 同产线跨 Channel 共享(异线零命中)→ 配对评测 Profile `pin → shadow → active` → 回读验证 mismatch 409 阻断 L1 → 回滚 → 元层成功率;学习环 0 设备写。实机 **32/32**。
- **真实模型实证(omp / `ustc/deepseek-flash`)**:同 Channel 双会话真实回执零串扰;Project 工作项派发到任务实例,619 秒交付 artifact,对账→L1→L2→completed,**13/13**。
- **修正与文档**:手工项目须 `activate` + 已批准 plan v1 才可派发(激活本身不要求计划);计划体不要带 `work_items/deliverables`(避免 plan alignment 重复物化);复核权限 owner/admin/project leader;README 中英与 VitePress 新增 RSI 指南并补齐 Project 项目中心/数据面。
- **质量门**:unit **1356 pass / 0 fail / 2 skip**;lint 0、typecheck ✔、docs 87/0、i18n 3293/3293、auth 29/0、REST ALL PASS;插件 11/11、工具 148(127 builtin + 21 plugin)全 available。

## v0.10.0 — Harness 控制台 × Channel 多会话 × Project 交付(2026-11-09)

- **ChatGPT 式 Harness UI**:Channel 控制台、Project 详情与入口页统一重排——800px 阅读列、Agent 通栏块、用户右侧浅泡、每条回复带 harness 标识、26px 圆角 Composer、黑白发送钮;全部 `data-testid`、快捷键、@ 提及、HITL 语义与 API 保留。PR #107 / #108 / #109。
- **Channel 多会话**:模板 → 频道 → 会话;每个会话克隆基础成员,拥有独立 runtime / mailbox / 执行锁 / 引擎进程 / 记忆域;会话内串行、会话间并行;关闭一个会话会取消其在飞任务树并卸载 clone,基础成员与其他会话不受影响。
- **Project 交付模式**:蓝图一键实例化、计划审批、带 `dependsOn` 的 WBS、技术 L1 复核、Owner L2 验收、交付物与成果台账;`observe / supervised / auto` 三模式;completed 项目可持续开发(plan vN+1)。
- **产线实证**:CAL-3 四期递进(只读分析 → HITL 写入 → 训练数据集 → 有界自主优化)在真实产线 **78/78**;Channel 多会话 **20/20**;多 harness 隔离 **24/24**;Project 交付 **58/58**;UI 交互 **12/12**;unit **1253 pass / 0 fail / 2 skip**;typecheck ✔ / lint 0。
- **文档**:README(中/英)与 VitePress 全面重写;新增 [Harness 控制台](https://kingdol666.github.io/AgentWorkShop/guide/harness-ui)、[Channel 多会话](https://kingdol666.github.io/AgentWorkShop/guide/channels-sessions)、[Project 模式](https://kingdol666.github.io/AgentWorkShop/guide/projects) 三篇双语指南;新增 README 设计画布 `docs/design/2026-11-09-readme/canvas/`。
- **打包**:npm tarball 含预构建 `.output/`;`npm i -g` 全局安装链路实测。

## v0.9.x — Project 层与生产化(2026-11 上旬)

- **Project 层落地**:ProjectService / 办公室频道 / Project Leader / 成员 Channel 绑定 / WorkItem / Attempt / Deliverable / Result / Approval / Event;技术路由与 `routingPolicy=technical` 默认。
- **生产审计修复**:`leaderHarness` 去默认(禁止静默 mock 生产 Leader)、activate 装配 deadline、设置热重载 watcher 监听生效配置目录、lint 基线恢复、CI quick-gate 稳定。
- **部署与验收**:生产部署 runbook;BRG-5 MQTT 新产线 12/12;记账软件 Project 58/58;文档→节点→Channel→Project 全链 48/48。

## v0.8.x — 知识与闭环(2026-10 下旬)

- **v0.8.8(2026-10-31)** — **时序存储治理与生命周期健壮性收口 + bench v2 写面**。时序库五修:压缩 chunk 上 `ctid` 批删必炸(TimescaleDB 2.29 实证)改为 MIN(ts) 快进 + 时间分片普通 DELETE,保留期清理在实例运行满 1 天后不再整体失效;rollup SQL 三层修复(GROUP BY 全列覆盖 / 参数显式类型 / 运行期新线免重启发现)使 1m/1h 聚合首次真正落行;历史窗口截断改保**最新**段并如实上报 truncated;逐线保留期 PUT 部分更新不再静默抹掉既有覆写(undefined=保持 / null=重置);裁剪上界受 1m 聚合水位钳制——"超保留期=降分辨率保留"契约兑现。任务生命周期四修:停滞判定改现读全行 artifacts(有交付物的任务不再被投影空值误杀;根任务不再被规则引擎越权自动验收)、D1 兜底救援投递前复读状态(杜绝同任务第二回合并发执行)、HITL 顺延逐根分流(受审批保护的根不再被连带 ROOT_TIMEOUT,悬空审批单消除)、引擎 dispatch 终态先拒 + 未接取先接取(孤儿子任务消除)。Agent 工具面六修:refuse_task 对终态 409 诚实拒绝(不再照发"请改派"回执诱导重复派发)、report_progress 终态 fail-open 修正 + 进度钳位 [0,100]、dispatch 随单节点授权判重前移 + 派发失败自动回滚授权、消息面空内容校验 + 回执票据发送失败保留。插件宿主 home 模式路径回归修复(设置热更重载后插件数据根漂移 → diag_run 读数据集 ENOENT)。MQTT 多字段采集与下发(`driverConfig.fields` 展开多子节点 + `jsonTemplate` 模板)。bench v2 治理写面收尾(探索步激励语义 delta 修复 + 自举节拍适配),流水线/场景复绿。验收:单测 913/913 · typecheck / ESLint 全绿 · Mimosa 深扫 46 项静态发现全定性(产品代码项逐一亲验)· PIPELINE 执行卡全层实测(静态一致性 100% · plc 13/13 · E1a 四臂消融理论模式全对且误拦恒 0 · api-live 75/75 · vs 20260914 冻结基线判定类逐位复现 ×2)· IDD/RAG 插件集成链真机全通(真 PLC 工况 + omp/ustc-deepseek-flash:导出 → IDD 深度诊断受理 → 知识入库(HITL)→ 检索命中)· P12 真实 harness 透明闭环 episode(资格门全过;越权工具调用被事件监控门当场取消并冻结 153 事件证据)。
- **v0.8.7(2026-10-29)** — **错误台账 error-ledger 全链 + /logs 日志页生产化**:全异常入账三入口、限流去重、对抗套件 26 断言;/logs 采集-检索-脱敏;README 双语重设计(993/1028 → 248/247 行)。
- **v0.8.6(2026-10-28)** — **多专家设计审查整改(P0×2 + P1×11)**:Modbus 字节序纠正为标准 DCBA(旧实现实际解出 BADC);掩码凭据回写不再覆盖真实口令;停线补种以补种时刻入库;委派 auto 必须显式确认;配方频控在飞占位;Timescale `queryTagged` 补 state 与分页;owner-FK 老库迁移补齐 8 列。验收:单测 739/739 · 真实场景(Qwen3.5-9B + omp)17/17。
- **v0.8.5(2026-10-28)** — **频道执行三模式(observe / manual / auto)**:频道级执行档位与产线总闸、绑定模式三层取最严——观察档物理零写(注入白名单+分发按名拒写双保险,MES 只读族纳入观察面)、手动档频道钳位强制逐动作 HITL(审批卡展示 Agent 依据,批准附言回流)、自动档治理写必须附带 `hypothesis` 依据并入审计(`dcw.write.*` detail 记 `executionMode`/`hypothesis`);切换 REST(owner-only,放开方向须 `confirm:true`)+ 每次切换审计 + 成员运行时热回收 + 执行模式提示卡注入 + Channel 设置面三选一(产线总闸压制提示/二次确认)。存量频道缺省 auto(零行为变化)。验收:单测 673/673 · lint/typecheck/i18n/readme/docs 全绿 · e2e 34/34 · 回归 line 44/44 + tool-surface 37/37 + api-live 60/60 · 真实模拟器产线实测(物理写入证实)。另含:审批后活动批次上下文复核、omp 工具执行事件钩子。
- **v0.8.4(2026-10-26)** — 3 分钟英文界面宣传片(README / VitePress / 独立播放页)+ EDA 管道标题、在线查看器高度与本体基线 i18n 修复。
- **v0.8.3(2026-10-26)** — 结果库复验收尾(L1/L2/L4)+ 净树发布准备;全局零态实测修正。
- **v0.8.2(2026-10-25)** — 结果库 reviewer 修复:PATCH 角色闸门、热开关、绝对 URL 与证据链。
- **v0.8.1(2026-10-25)** — **diag-bridge 分析结果库**(`diag_results` / `diag_result_get` / `diag_result_annotate` 三工具 + `/plugins` 结果面板 + 五项治理开关,默认关闭,可见面 = 诊断 Token 属主);模型**可读元数据**与本体草稿**一键自修复**;本体图 tab 升级为**节点-边可视化**(1/2 跳邻接抽屉)。同轮完成全量验收:821 检查全绿(单测 538+ · 真机 e2e · MCP · 注塑 · optimizer-live 104/104)。
- **v0.8.0(2026-10-24)** — **本体服务 + AI 先行模型闭环**:10 类实体 × 8 种封闭关系 × 三级证据 × 五态生命周期;编译四工件(过程模型 / ProblemIR 增量 / 场景契约 / 控制守卫)带只收紧不变量与 Rule Trace;Agent 亲手建虚拟模型(场景发现→冻结→物理骨架→快照→试验)并经 `optimizer_profile_propose` 提议采纳,HITL 批准即发布+自动重绑——真机两轮 v1→v2→v3 零设备写入。72/72 本体 e2e · 46/46 模型闭环 e2e。

## v0.7.6x–7x — 治理与优化(2026-10)

- **v0.7.71(2026-10-24)** — **工艺优化器与求解器**:过程模型 → AML 训练(G1–G3 门禁)→ Profile 冻结 → ProblemIR 哈希锁定 → OSQP/SLSQP 求解 → TS 独立重算交叉核验 → 治理下发;**工具面声明式治理**(104 宿主工具全显式 references 声明,注册期登记制)。
- **v0.7.70(2026-10-21)** — **数据管理台 + EDA 工坊**(`/data` · `/studio`):复合查询、批量导出、golden 轨迹、FDC/SPC(Nelson 1-8 / EWMA / CUSUM)、OCAP、虚拟量测、派生数据集;npm 全局链路实测冒烟。
- **v0.7.66(2026-10-17)** — **工具调用统一预检**(tool-verify:参数形状 + 引用归属面 + 链式谱系回溯);npm latest。
- **v0.7.63–65(2026-10-15/16)** — 数据分析台账定稿(`analysis_reports` + `/analysis` 页 + IDD 六意图目录),死工具摘除,全功能验收 44/44。
- **v0.7.62(2026-10-13)** — **数据分析系统**:`analysis_save` / `analysis_query` 一等记录,产线级权限隔离。
- **v0.7.58(2026-10-11)** — **生产化硬化**:保写心跳生命周期、mock 静默兜底封堵、帧指纹 + 对象 GC、Timescale 按天 chunk + 列存压缩、堆水位自动重生。

## v0.7.4x–5x — 平台底座(2026-09)

- **v0.7.54(2026-09-30)** — 全协议矩阵回归(Modbus/OPC UA/MQTT/HTTP/串口)与 MES 集成收尾。
- **v0.7.52(2026-09-28)** — 团队知识库开关、lead→worker 节点委派、通用闭环优化模板。
- **v0.7.50(2026-09-28)** — **双模式优化闭环**(production 影子/投用)、任意场景孪生建模、`aw mcp` 网关、产线操作页、时区底座。
- **v0.7.45(2026-09-21)** — 定时任务调度、DCW 写入保持窗、真实场景合并验收全绿。
- **v0.7.42(2026-09-19)** — 全站中英 i18n 补全与端到端验收。

> 语义化版本;`aw start` 每次启动校验配置根并迁移旧版 `data/` 布局,数据可跨版本存活,SQLite schema 迁移在服务端启动时执行。
