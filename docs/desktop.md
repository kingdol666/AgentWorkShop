# AgentWorkShop 桌面版（Windows / macOS / Linux）

桌面版使用 Electron 显示同一份 Nuxt 工作台，由随安装器提供的独立 Node.js 24 运行完整 Nitro 后端。当前正式安装包面向 64 位 Windows 10 及以上；桌面壳与打包脚本同时支持 macOS（x64/arm64，DMG）与 Linux（x64/arm64，AppImage）构建，但本机验收和发布产物目前只覆盖 Windows x64，其它平台的安装包须在对应系统上构建并实机验收。应用内自动替换安装（后台暂存、重启切换）目前只支持 Windows；macOS/Linux 可检查更新与下载安装包，需手动完成安装。桌面和 Web 共用 SSR、REST、WebSocket、SQLite、Agent/Channel/Project、插件和 AML 实现；不是静态网页壳，也不需要系统安装 Node。安装器未签名，首次运行可能触发系统安全提示。允许联网的功能仍需要各自的凭据和外部服务；真实产线使用需要现场验收，模拟结果不代表投产批准。

## 三种入口

- 桌面：Windows 使用 NSIS 安装程序（macOS/Linux 使用对应平台的 DMG/AppImage 安装包），从开始菜单或应用目录启动。也可从 npm CLI 输入 `aw desktop`（Windows 默认安装路径可以自动发现，或用 `--executable <path>` 指定）。仅有 npm 包时，该命令使用可选的 Electron 依赖；第一次启动可能下载对应 Electron 二进制。
- Web：`aw web` 是 `aw start` 的别名。只在本机使用时可加 `--host 127.0.0.1`。npm 发行包要求机器上的 Node 符合 `package.json`。
- TUI：服务启动后用 `aw tui --url <baseUrl>`，或省略地址让 TUI 优先查看当前配置根的实例锁，再查看桌面数据目录（显式 `AW_HOME` 时只查询指定配置根）。若实例仍在启动，TUI 会有限等待，不会改连其他端口。没有运行中的本机实例时才尝试保存的连接或默认 Web 端口。TUI 是频道协作/监控客户端，不覆盖所有 Web 管理面板。

桌面默认与 Web/CLI 共用 `~/.AgentWorkShop`（`AW_DESKTOP_HOME` 或 `AW_HOME` 可重定向），配置、插件、SQLite、日志和 `aml/` 都落在这个目录，因此桌面和 Web 读写同一份数据。两者不能同时写同一个 home：先停止其中一个实例，再启动另一个；桌面检测到已有写入者会拒绝启动第二个。`electron/` 是 Chromium 的用户数据。桌面后端只监听 `127.0.0.1`；Electron 不向网页开放 Node 或特权 IPC。真正退出（托盘「退出」或关闭到托盘关闭后的关闭按钮）会先调后端优雅停机，再关闭桌面；默认的关闭按钮只隐藏窗口，后端继续运行。桌面会话密钥默认只在进程环境中存在，重启后浏览器可能需重新登录。需要持续会话时可通过私有环境提供 `NUXT_SESSION_PASSWORD`。

## 桌面外观与品牌

桌面窗口使用无边框 `BrowserWindow`：顶部 40px 是随应用分发的标题栏文档（`desktop/chrome/titlebar.html`），下方内容区是独立 `WebContentsView`，加载与 Web 端完全相同的 Nitro 页面，不做 DOM 注入或布局改写。标题栏提供窗口级服务状态、更新入口和自绘的最小化/最大化/关闭按钮；当下方 Web 壳已有可见品牌区时，标题栏自动收起重复字标，窄屏抽屉或无品牌页才保留简洁备用标识。窗口按钮经 `desktop/chrome/preload.cjs` 的白名单 IPC 触达主进程。标题栏跟随应用的 `html.dark` 主题切换，在亮色下使用暖纸白，在暗色下使用深海军蓝与信号绿。

品牌母版是 `desktop/brand/mark.svg`（门架 A 字标，单一剪影、无渐变）、`badge.svg`（512 应用铭牌：深墨底 + 3px 内缘线）与 `tray-dark.svg` / `tray-light.svg`（托盘裸字标，深色任务栏用信号绿、浅色任务栏用深玉绿）。二进制图标不手工导出：`pnpm brand:desktop`（`scripts/desktop-brand.mjs`）用本机 Chrome 按目标尺寸光栅化 SVG，并封装 `desktop/build/icon.ico`（16–64 BMP、128/256 PNG，共 9 个条目）、`icon.png`、两个 32px 托盘图与 Web 端 `public/icon-180.png` / `icon-512.png`。托盘图标随 `nativeTheme` 切换；改字形只需改 SVG 再重跑该脚本。侧栏、标题栏、启动页、favicon 与 docs 站 favicon 共用同一条 `d`。设计研究、方向记录与启动动画关键帧见 `docs/design/desktop-chrome/brand-spec.md`、`direction-approved.md` 与 `*-20261124.png`。

标题栏与桌面入口回归测试：`node --import tsx --test tests/desktop-chrome.test.ts tests/desktop-tray-splash.test.ts tests/desktop-terminal-entry.test.ts`。

## 托盘、设置与启动动画

桌面默认把标题栏的关闭按钮理解为「关闭到托盘」：窗口隐藏，Electron 主进程、本机 Nitro 服务、SQLite、Channel/Session 与正在执行的任务都继续运行。单击或双击托盘图标恢复窗口；需要真正退出时用托盘菜单的「退出 AgentWorkShop」，或在托盘「设置」中关闭「关闭时最小化到托盘」，此后关闭按钮直接退出并优雅停止后端。第二次启动可执行文件不会启动第二套后端，而是把已有窗口恢复并聚焦（单实例锁）。

托盘菜单包含：本机服务状态与 `127.0.0.1:<port>`、重新加载界面、重启本地服务（先确认）、检查更新、打开数据目录、打开日志目录、诊断信息，以及「设置」子菜单。设置均为持久化开关，保存在 `<home>/electron/settings.json`：

| 设置 | 默认 | 作用 |
| --- | --- | --- |
| 关闭时最小化到托盘 | 开 | 关闭按钮隐藏窗口而不是退出 |
| 开机自动启动 | 关 | 安装版写入 Windows 登录项；源码模式不写系统 |
| 启动后最小化到托盘 | 关 | 后端就绪后不显示主窗口，留在托盘 |
| 托盘通知 | 开 | 隐藏、重启服务、设置变更等提示 |
| 自动检查更新 | 开 | 启动后及运行期间检查版本，只提示，不下载、不安装；手动检查不受影响 |
| 更新网络 | 跟随系统代理 | 仅供桌面更新器使用，可切换为手动代理或直连；不会修改系统、Web 或本机服务的网络设置 |

启动时 Electron 立即创建托盘并显示 660×440 的无边框初始化窗口（`desktop/chrome/splash.html`），按真实阶段展示：准备运行环境 → 初始化工作区 → 启动本机服务 → 装配智能体工作台 → 就绪。启动页是一段一次性的通电序列：扫描线掠过、绿色细线把 A 字标描出来再交给实心字、品牌横线变成四站启动轨（每个站点落在该阶段的真实进度上）；窗口同时显示带时间戳的启动记录、实时耗时与进度；装配阶段沿字形再复检一次。只有 `/api/health` 返回 `status=ok` 且 `workshop=ready`、并且主页面加载完成后才显示主窗口。最小展示时间为 2 秒，避免界面闪烁；失败时显示错误、日志路径与「重试 / 打开日志 / 退出」，不会静默退出。等待期间没有循环动效；动画支持 `prefers-reduced-motion`（保留全部状态、去掉位移与描边），文档 CSP 为 `default-src 'none'` 且只使用内联本地资源。

主进程会把 `phase`、`bootStage`、`port`、`trayCreated`、`windowVisible`、设置与 `lastError` 写入 `<home>/electron/desktop-status.json`，便于诊断与验收；「诊断信息」对话框展示同一组状态并提供数据/日志目录入口。`AW_DESKTOP_TEST_AUTOQUIT_MS` 与 `AW_DESKTOP_TEST_TRAY_MENU_MS` 仅用于自动化验收。

## 后端连接监控与重启

应用界面与桌面壳都会持续监控本机后端：/api/health 单次探活超时 3 秒，正常每 15 秒一次；连续失败先提示「连接波动」，连续 2 次才判「连接已断开」，之后按 1→2→4→8→10 秒指数退避+抖动自动重连；后端存活但延迟过高或事件循环阻塞会显示「响应缓慢」并缩短检查间隔。API/axios 网络错误、超时与 502/503/504，以及 WebSocket 断线都会触发即时探活，不依赖慢轮询才发现故障。页面可见性恢复、网络恢复事件也会立即探活；恢复后 WebSocket 跳过退避立即重连并重放/对齐会话，右上角提示卡短暂显示绿色恢复提示。

右上角状态入口以指示灯和文字呈现绿色（正常）、橙色（连接波动/重启中）、红色（连接已断开）；异常时在页头下方右上角滑出提示卡，不遮挡页头与页面中心，可收起，状态灯仍保留红/橙提醒。点击状态按钮打开连接面板，展示延迟、版本、运行时长、事件循环延迟、最近正常时间、连续失败次数（桌面端还有本机服务状态与端口）。面板提供「立即重连 / 重新检查」与桌面端专属的「重启后端」：重启必须在本地面板内就地二次确认，明确提示会短暂中断在途任务、已保存数据不会丢失；点击「取消」不会发送任何 IPC 或请求。重启成功后后端在稳定端口上重新启动并重载页面；后端进程意外退出时桌面壳在 2 分钟窗口内最多自动恢复 3 次，超过上限才提示人工重启或退出。标题栏服务状态按钮点击触发重连探活，托盘菜单在服务异常时提供重新连接/重启入口。恢复后页面轮询与列表立即补拍刷新；调用方主动取消的请求（切换文件/卸载组件）不会被当成后端故障。

故障排查：查看 `<home>/logs/desktop-server.log`（仅记录慢请求 ≥800ms 与 5xx，需要逐条请求日志可设 `AW_API_LOG_ALL=1`）和 `<home>/electron/desktop-status.json`（含服务状态、后端健康延迟/连续失败/重启计数；稳定在线时周期探活也会刷新健康读数与 `checkedAt`）。健康端点还返回 `lagMs` 作为事件循环阻塞观测；首备默认延迟 120 秒（`AW_BACKUP_FIRST_DELAY_MS` 可调），备份对象面与轮转均为异步，不再冻结启动或 HTTP 请求。

## 工作区 IDE 与多格式文档

工作区文件面板（IDE）除文本与代码外，直接内嵌成熟开源组件完成常见办公与工程文档的查看和原生编辑：

- **文本/代码**：CodeMirror 多标签编辑、搜索、面包屑、选区行号注入对话；`.svg`、`.mmd`、`.tex` 等按文本编辑。
- **Word（.docx）**：基于 `@docx-editor.dev/vue`（打包字体），在页面内原生渲染并编辑 OOXML，保存写回 `word/document.xml` 等真实文档结构。
- **PowerPoint（.pptx）**：基于 `@pptx-editor.dev/vue`，在页面内原生渲染幻灯片并编辑文本，保存写回 `ppt/slides/*.xml`。
- **PDF**：`pdfjs-dist` 渲染与翻页/缩放，`pdf-lib` 支持旋转、新增空白页、调整页面顺序和删除页面后另存。
- **Excel（.xlsx）**：ExcelJS 读取并渲染单元格网格，可编辑单元格文本/数值并保留未改动单元格与常规公式/工作表结构。保存时 ExcelJS 会重新序列化工作簿；图表、数据透视等 ExcelJS 未支持的高级对象可能被规范化或丢失，重要工作簿请保留备份并核对保存结果。
- **图片**：PNG / JPEG / GIF / WebP / BMP 原图查看、缩放与适配窗口；图片在 IDE 中只读，避免通过误保存破坏原图。
- **不支持格式**：旧版 `.doc/.ppt/.xls` 等未知二进制格式给出明确提示（请转存为新版 OOXML/OpenXML 格式），不会伪装成文本打开导致乱码。

二进制文档通过工作区文件 API 以 base64 传输，服务端限制 32 MiB 并校验文件头/OOXML 容器结构与 zip 条目边界，保存使用 revision CAS 与临时文件原子替换；所有编辑仍在会话/项目 owner 作用域内并写入审计。读写接口与文本文件共用路径、符号链接与敏感文件名护栏。首次打开大文档时按格式懒加载对应前端组件，不影响普通文本编辑。

## 更新通道

从桌面标题栏或托盘打开「桌面设置与更新」。更新网络和自动检查偏好保存在 `<home>/electron/settings.json`，不出现在 Web 设置中。默认**跟随系统代理**：更新器使用独立的 Electron 网络会话，按 Windows 代理及 PAC 规则访问 GitHub；如果 PAC 对某个地址返回 `DIRECT`，系统会直连。也可选择**手动代理**，填写无凭据的 HTTP、HTTPS 或 SOCKS5 地址与端口；密码不由应用保存或代填。切换到「直连」后不使用系统代理。应用不会在代理报错时自行切换线路。用「测试连接」检查线路；该操作验证更新端点，不下载整个安装包。速度取决于代理、CDN 和本地网络。

更新分四步：**检查更新 → 下载 → 后台安装 → 重启切换**（2026-12-04 起，对齐常规在线更新软件）。自动检查只发现并提示新版本，关闭后仍可手动检查。每次元数据检查有 60 秒整体上限：半开连接或代理卡住会中止并进入退避重试，不会永久占住更新任务的互斥锁。检查先比较发布 tag：当前已是最新时直接显示「已是最新版本」并给出上次检查时间，不会因为发布资产缺失而误报失败。元数据检查对瞬时网络错误做指数退避 + 抖动重试（最多 5 次）；GitHub 限流会遵循 `Retry-After`，桌面端再按 15 秒 → 5 分钟的节奏自动重查，成功后清零。下载显示已传输量、可用时的总量、速率和剩余时间。可以暂停、继续或取消；短暂网络错误会有限重试。若服务器不提供可验证的断点续传，继续时会重新下载。更新器只管理 `<home>/electron/updates/` 内自己的缓存；应用重开后可通过检查更新找回可恢复的下载，不会自行继续。下载完毕后必须通过对应版本的校验清单完整校验，才转入后台安装；校验失败会丢弃损坏文件并从零重下一次，仍失败则如实报错。校验清单优先读取 `SHA256SUMS.txt`，同时兼容旧发布使用的 `SHA256SUMS`（两者同时存在时以 `.txt` 为准）。

**后台安装（staging）**：下载校验完成后**自动开始**，无需第二次确认，也不打断使用——分离的安装助手把新版本静默解压到主目录旁的独立暂存目录（`...\Programs\agentworkshop-staged`），正在运行的旧版本与主目录完全不受影响。期间可以正常作业、最小化到托盘甚至完全退出应用：助手进程独立于应用继续安装，重开后启动预检会恢复「后台安装中」状态并按需续跑。暂存树完整复检通过（主程序存在且 `resources/backend/package.json` 版本与目标一致）后，状态才变为「已就绪待重启」并出现**「重启并更新」按钮**——解压未完成时该按钮绝不出现。助手在暂存前会临时摘除旧安装的注册表卸载记录（避免安装器触发旧卸载逻辑删除正在使用的主目录），暂存结束立即恢复；安装器写入的快捷方式与卸载图标也会被改回主目录，保证暂存期间从桌面打开仍是旧版本。暂存目录与主目录同盘，最终切换是两次目录改名，秒级完成。

静默解压 442 MB 安装包需要数分钟（取决于磁盘与杀毒软件），因此每轮暂存开始前都会清理上一轮遗留的退出标记，只接受本轮 `startedAt` 之后的退出码；重试时若上一轮安装器仍在解压，应用会直接接管它而不是再拉起第二个（安装器本身是单实例，第二个会立刻退出并让状态误判为失败）。`staging-failed` 也会自愈：安装器仍在运行就回到「后台安装中」，暂存树已完整就直接晋升「已就绪待重启」。发现更新的版本时，指向旧版本的暂存会被丢弃并清理暂存目录，避免「重启并更新」把用户装回旧版；若旧版本仍在解压，则等它结束后下一次检查再处理。

**重启切换（apply）**：点击「重启并更新」后，切换助手先再次校验暂存树版本，等本进程完全退出，才把主目录改名留作回滚副本、把暂存目录改名转正，随后修正注册表与快捷方式指向并重启新版；任一步失败会回滚原名并如实报错，主目录保持可用。切换只在用户点击该按钮时发生，关闭窗口、退出应用都不会触发切换。升级前的旧目录保留一份回滚副本（`agentworkshop.prev`），确认新版正常后可在下次安装前自动清理。启动预检（boot）保留为兜底：只有主目录关键文件缺失（手动安装中断等历史场景）才会提示，等待安装器结束或引导重装。



更新目标限固定仓库和 `api.github.com`、`github.com`、`objects.githubusercontent.com`、`release-assets.githubusercontent.com` 四个 HTTPS 主机：每一跳都校验端口、主机和公网 DNS，拒绝 URL 内凭据。直连固定到已验证的公网地址；系统代理可在代理端解析域名，这部分依赖系统配置的代理。更新器不会使用 Web 会话凭据。安装包当前未签名，信任基础是 HTTPS、固定仓库及发布校验文件；SHA-256 不是独立的发布者签名。`AW_UPDATE_CHECK=0` 可停用定时检查，`AW_UPDATE_TEST_VERSION` 仅在源码模式可用。

发布 release 时需上传当前平台匹配的安装器：Windows 为 `AgentWorkShop-Setup-<version>-win-x64.exe`（ARM64 为 `...-win-arm64.exe`），macOS 为 `AgentWorkShop-<version>-mac-x64.dmg` / `-mac-arm64.dmg`，Linux 为 `AgentWorkShop-<version>-linux-x86_64.AppImage` / `-linux-aarch64.AppImage`；同时上传 `SHA256SUMS.txt`（推荐；旧名 `SHA256SUMS` 仍被兼容）和 npm tarball。更新器只选择与当前系统/架构精确匹配的安装器文件名，缺少时 fail-closed 而不是误用其它平台安装包。

## AML 运行环境

Node/TypeScript 负责数据集、作业与评估调度、门禁和模型注册；随包分发的 `amlkit.py`、参考训练器、`aml_eval.py` 和求解进程 `worker.py` 都是直接编写的 Python 文件。Node 可以将用户提交的 Python 训练代码写成作业的 `train.py`，但不把训练逻辑转译成 Python。内置线性/静态辨识训练器用 TypeScript 实现。ONNX 预测由平台的原生 ONNX Runtime 执行。

在 `/aml` 的「运行环境」中点击「一键准备训练环境」即可从零开始：系统缺少 uv 与 Python 时，平台先下载固定版本的官方 uv（流式断点续传、逐跳公网校验、归档与可执行文件 SHA-256 校验，纯内存解包，不依赖系统 `tar` 或编译器），落到 `<AW_HOME>/aml/tools`，再由 uv 下载托管 CPython、创建 `<AW_HOME>/aml/.venv` 并用 `uv pip install --only-binary :all:` 安装锁定 wheel；训练、复评和 Optimizer 随后运行该 venv 的解释器，不要求在终端手动激活。也可单独点「一键安装 uv」或选择已有解释器。未配置包索引时使用 PyPI，自定义 HTTPS 索引须由部署方在 `AML_PYTHON_INDEX_ALLOWLIST` 显式列出。训练进程的环境变量受限，但不等于 OS 级文件或网络沙箱，不能运行不可信训练代码。所有运行时资产与 `config.yml`、SQLite 同处 `AW_HOME`；整份目录搬到新路径后，uv/venv 标记会识别路径变化并自动重建失效环境，AML 数据集/模型记录会重定位到新资产根。

本地向量检索模型在「记忆中心 → 检索模型」中下载，落在 `<AW_HOME>/models/embedding/<id>`，下载后自动校验文件清单与体积，可在不重启服务的情况下启用并加载 ONNX；目录搬迁后按新 `AW_HOME` 自动重新发现。

标准安装包提供 AML 功能和 Python 资产、独立 Node.js 与随安装器分发的 Microsoft VC++ x64 CRT（供 `onnxruntime-node` 使用，避免新机缺少 VC++ Redistributable 导致本地向量/ONNX 预测不可用），不内置 PyTorch、CPython wheel 或用户模型。首次供给需要可用网络或由运维预先准备环境。npm 全局安装依赖机器上的 Node.js 24.x（其 Windows MSI 安装向导会安装 VC++ 运行库）；`aw start` 不要求 pnpm 或 Docker。离线 Python 依赖包和其它平台安装器不在 Windows 基础安装器的交付范围内。浏览器/Web/CLI 服务端与 AML 运行时资产（uv、CPython、Python wheels、本地向量模型）在 Windows/macOS/Linux 上均按当前 OS/架构解析；平台尚无预置 uv 资产或本机未实机验收的组合，会明确报错而不是静默降级。

## 本地构建安装器

用 Windows x64 和受信任的独立 Node.js 24 x64（至少 24.11.0，以满足后端源码构建要求；同时准备其 `LICENSE`），在干净检出中先执行生产构建，然后把压缩包装入空的全局前缀。示例使用 PowerShell，输出路径按本机调整：

```powershell
pnpm install --frozen-lockfile
pnpm build
npm pack --ignore-scripts --pack-destination D:\aw-artifacts
npm install -g --ignore-scripts --prefix D:\aw-artifacts\prefix D:\aw-artifacts\agentworkshop-0.20.1.tgz
npm --prefix desktop ci
npm --prefix desktop run build -- --backend D:\aw-artifacts\prefix\node_modules\agentworkshop --out D:\aw-artifacts\desktop
```

构建脚本在 Windows x64 上会把 Microsoft VC++ x64 CRT（`msvcp140*.dll`、`vcruntime140*.dll`）复制到 `onnxruntime-node` 的 `win32/x64` 目录；默认从本机 Visual Studio Redist 或 `System32` 自动探测，也可用 `--vc-runtime-dir <dir>` 指定。Windows 之外不请求 VC++ 运行库。没有随 Node 可执行文件存放的许可证时用 `--node-license` 指定；必要时用 `--node-bin` 指定同平台独立 Node。`--out` 必须是新目录。打包时只复制 `node_modules/.bin` 中的符号链接，并校验其目标位于安装载荷内；其它符号链接会拒绝打包。没有签名配置时所得安装器是未签名的本地候选，不代表公共发布；macOS/Linux 安装包需要在对应系统上构建并实机验收。升级前备份桌面数据目录；第三方插件只安装可信代码。
