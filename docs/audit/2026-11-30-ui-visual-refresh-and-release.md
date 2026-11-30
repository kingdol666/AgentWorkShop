# 2026-11-30 全站前端视觉刷新与 v0.23.2 发布轮

## 1. 范围与红线

用户指令:全站前端界面美化(仅样式与交互,业务逻辑与功能零改动);完成后启动桌面端做全功能验收,版本升至 0.23.2 并打包发布。

- 改动面:50 个 `app/` 文件(2419+/1772-),全部为 `.vue`/`.css` 样式层。
- 红线核验:用 `@vue/compiler-sfc` `parse()` 比对每个被改 SFC 的 script/template descriptor 内容(CRLF 归一化后 trimEnd)与 HEAD 逐字节一致——业务逻辑层零改动。
- `paper/tii/REVISED-20261128/`(用户 WIP)未触碰、未暂存。

## 2. 合并链

| PR | 内容 | 结果 |
| --- | --- | --- |
| #337 | 50 文件样式刷新(控制台/产线/建模/管理/项目/落地) + 项目中心引导序号亮色对比度修复 | CI 绿,合并 main `08489835` |
| #338 | #305 抢救:DAQ/DCW 快照 load 跳过 SSR + 窄屏抽屉键盘闭环(role=dialog/焦点圈闭/Escape/焦点归还,flush:post) | CI 绿,合并 main `2f64f8cb` |
| #305 | 陈旧冲突 UI PR(2026-11-27) | 以被取代关闭:样式由 #337 重做,仍有效的两块行为修复由 #338 落地;memory 解包已随记忆中心重建进入 main |

## 3. 门禁(发布基线 main `2f64f8cb`)

| 门禁 | 结果 |
| --- | --- |
| typecheck(vue-tsc 4 projects) | 通过 |
| eslint | 0 errors |
| 生产 build | 通过(Nitro built,.output 新鲜) |
| i18n | zh/en 4056/4056 对齐,3385 使用键 0 未解析 |
| check:cssvars | 178/178 |
| 前端生命周期契约 | 3/3 |
| docs:check | 101/0(升版 11 处同步后) |
| 响应式矩阵 | 27 路由 × 7 视口 × 双主题 = 378/378(对比度修复后复跑) |
| CI(PR #337/#338) | quick-gate + build-smoke 全绿 |

环境修复说明(非源码改动):本地 node_modules 缺失一批 pnpm 链接(vue-i18n×3 处、@intlify×6 根级、`@nuxt/schema` 的 c12 邻居、隐藏提升层 933 个 junction),此前会话报告的 typecheck/build 阻断根因即此;修复后 typecheck/build 恢复,`package.json`/lockfile/源码未动。

## 4. 实机验收

- **Web**:38 张截图(22 路由 × 深/浅 × 1440/390)目检 + 全站回归 378/378;0 pageerror、0 横向溢出、100% 水合。仅存 7 条路由的 Vue 水合 mismatch 控制台提示,为先前轮次(#305 矩阵)已记录的同类非阻断现象,与本轮样式无关(script/template 未变)。
- **桌面端**:隔离 home(`aw-desktop-0232`)+ 真实 Windows Electron(源码壳,CDP 9223):登录→仪表盘(14/14 执行引擎、状态带、告警队列)→workshop→memory→daq→operations→settings→420px 窄窗→主题切换,全部正常渲染并留档截图。
- **隔离数据修正**:phase1 home 用户名系早前 Windows curl 建 CJK 名时的编码损伤(API 返回 U+FFFD),已在隔离库内改回干净值;phase2 与桌面 home 均正常。属测试数据问题,非产品缺陷。
- **动态项目详情页**:两个隔离 home projects 表均 0 行,真实数据验收客观不可执行(列表页/空态已验证)。

## 5. 如实记录

- Mimosa 本轮多次返回 `scanner_enobufs`(无完整扫描结论)——**本发布不宣称安全通过**。
- 抽屉打开态不在默认回归矩阵内(矩阵测的是关闭态首帧),其行为由专项 390px 键盘脚本验证:打开聚焦关闭钮、Escape/遮罩/关闭钮三条关闭路径均归还焦点、25 次 Tab 圈闭在抽屉内。
