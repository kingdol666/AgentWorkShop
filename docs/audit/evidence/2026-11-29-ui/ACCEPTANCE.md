# Quiet Harness UI 刷新与视觉验收 — 2026-11-29（v0.23.0）

目标：把控制台/工业页从「冷钢灰 + 高饱和品牌绿 + 蓝图网格/彩色光晕」的旧观感，统一为
Claude Desktop / Codex 这类 harness 的「安静外壳」语言：暖纸画布、石墨单强调、发丝线分层、
克制动效；明暗两套同源。功能与数据链路不动，只改视觉与交互反馈。

## 1. 设计改动

| 面 | 旧 | 新 |
|----|----|----|
| 主交互色 | config.yml 品牌绿 `#35e0a0` 经 `mixBlack/mixWhite` 派生全局 `--accent` | 默认中性：亮=墨 `#1f1d1a`、暗=墨白 `#e7e4dc`；用户在设置页显式选色时才回落到品牌色推导（`app.vue`） |
| 画布/纸面 | 冷钢灰 `#f2f5f9` + 2.5% 蓝图网格 | 暖纸 `#f7f6f3`，控制台 `#fbfaf7`，网格关闭（`--grid-ink: transparent`） |
| 暗阶 | 深海军蓝 + 荧光绿/数据青 + 极光光晕 | 中性炭黑 `#121211/#1b1b19`，墨白主动作，光晕关闭 |
| 语义色 | 高饱和绿/青/琥珀 | 低饱和暖语义（success `#3f6b4f` / info `#3e5c7e` / warning `#8a5b12` / danger `#a94438`） |
| 圆角/阴影 | shell 14 / panel 12 / 大量投影 | shell 12 / panel 10 / 控件 8；发丝线 + 两级轻投影 |
| 输入卡 | 26px 胶囊 + 大投影 | 16px 卡片 + 1px 发丝边 + 聚焦环（`Composer.vue`） |
| 会话消息 | 全宽卡片 + 左侧彩色条 | 人类消息右对齐气泡；任务事件同色纸面凹陷；去掉左彩条（`SessionManageView.vue`） |
| 群聊回执 | 左 2px 强调条卡片 | 纯发丝边卡片（`ChatTimeline.vue`） |
| 图标轨 | 36px 幽灵方块 | 38px，激活态左侧 2px 指示条 + 按压反馈（`Rail.vue`） |
| 视图切换 | 无 | 新视图挂载时 180ms 淡入/上移（尊重 `prefers-reduced-motion`） |
| 组件库 | antd token 与 CSS 令牌两套灰阶 | `app.vue` 的 antd token 与 main.css 同源（暖纸/石墨/中性暗） |

参考：本机 Claude Desktop（WindowsApps `Claude_1.52386.3.0`）实拍——浅暖侧栏、近白画布、
大号衬线问候、单一圆角输入卡、极轻边框与无卡片堆叠；本系统把同一语言应用到多视图控制台，
同时保留工业数据页需要的密度与状态语义。

## 2. 截图（真实 Chrome，1440×900 / 390×844，明/暗）

| 文件 | 页面 | 说明 |
|------|------|------|
| `d1-dashboard-light.png` | 仪表盘（泛作业 home） | 暖纸画布、墨色主 CTA、执行引擎与告警 |
| `d4-dashboard-integrated.png` | 仪表盘（模拟 B3 线） | 2/3 产线运行、1730 样本、1 条 P5 壁厚告警 |
| `c1-chat-group.png` | 控制台 · 群聊 | 会话列表/Agent 回执/输入卡 |
| `c2-chat-session.png` | 控制台 · 会话详情 | 人类右对齐气泡、任务派发/结果/回执、Session Context |
| `c4-chat-session-dark.png` | 控制台 · 会话（暗） | 中性炭黑、墨白主交互 |
| `c3-task-board.png` | 任务板 | 泳道/看板密度 |
| `l2-dcw-line.png` / `l3-dcw-line-dark.png` | 产线运营详情（模拟线） | 控制节点/设定/PLC 读数/配方 |
| `l4-daq-list.png` | 数采中心 | 节点与通道 |
| `m1-chat-mobile.png` / `m2-dashboard-mobile.png` | 390 宽 | 窄屏切换条、会话输入、无横向溢出 |

## 3. 交互与可访问性

- 所有主按钮/链接保留 hover（2px 内位移或底色变化）与 `:active` 缩放；`prefers-reduced-motion`
  下关闭进入动画。
- 焦点环：`--focus-ring` 在亮/暗画布均 ≥3:1；输入卡聚焦有 3px 中性外环。
- 对比度：正文 `--ink`/`--chat-ink` 在纸面 ≥12:1；`--ink-faint` 保持 AA；状态色只作标记/浅底，
  仍以深色文字承载语义。
- 明暗切换由 `aw-theme` cookie + pinia 持久化；本轮截图使用独立浏览器上下文避免偏好串扰。

## 4. 验证

- 生产构建 `npm run build` 成功；两套隔离实例 `GET /api/health` 均返回 `version: 0.23.0`。
- 14 张截图逐张检查：无横向溢出、无文本裁切、无空白渲染、无左彩条；1440 与 390 布局成立。
- 视觉回归只覆盖核心页面（仪表盘/控制台/会话/任务板/产线/数采）；其余页面由同一套令牌与
  原语驱动，未逐页重拍（如实记录）。

## 5. 安装版 0.23.0 实机（Computer Use）

- 安装器 `AgentWorkShop-Setup-0.23.0-win-x64.exe`（422,999,170 B，SHA-256
  `4f520c44a52e6899e4d67aede3484bee60700e5d425729cafa6b21978284f62c`，GitHub Release 资产 digest 一致）。
- 静默就地升级 `D:\tmp\aw-desktop-install-v0174`：`ProductVersion=0.23.0.0`、`FileVersion=0.23.0`、
  卸载注册表 `DisplayName=AgentWorkShop 0.23.0`；sidecar `prod:home` 健康 `version=0.23.0`，
  `desktop-status.json` phase=ready / trayCreated=true。
- **Computer Use 实际操作链**（非脚本注入）：登录 → 仪表盘（页脚 v0.23.0）→ Agent 工作台 →
  进入控制台 → 在群聊输入并发送 `@调度主管 请确认：0.23.0 安装版端到端验收进行中，回一句状态。`
  → 人类气泡「已入信箱」+ 调度主管回执出现 → 切到「会话验收」→ 点击成员 chip 打开成员抽屉
  （runtime 对象 id / harness mock / revision 2 继承 / 编辑运行配置 / 重建运行实例 / 打开成员流）。
- 截图：`d5-desktop-dashboard.png`、`d6-desktop-session.png`、`d7-desktop-member-drawer.png`。
- 观察项（如实记录）：安装版顶栏出现红色「更新失败」徽标——本机网络下更新检查（api.github.com）
  失败，与应用运行无关；本轮未修改更新逻辑，也未把该状态计为通过。

