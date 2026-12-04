# v0.26.10 全功能端到端验收（2026-12-05）

版本：`0.26.10` / main `9b3f3dce`
环境：Windows 10.0.26200 x64；Node 24.19；BOPET-1 孪生 4760（20×）；隔离实例 `:4096`；本机桌面 0.26.10

## 结论

产线、非产线、记忆、经验、Web/桌面主链路均真实跑通；npm 发布被账号权限/认证阻塞，未完成。V6 因缺受保护夹具 SKIP，Mimosa 深扫仍 inconclusive，均不作为通过。

## 门禁

- 全量单测：2812 tests / 2808 pass / 4 skipped / 0 fail（`AW_AML_DIR` 指向含 osqp/scipy 的 AML venv）
- lint / typecheck / docs 102/0 / i18n 3436/0 / readme:lint：全绿
- boot-smoke：6/6 PASS
- optimizer 专项：17/17 PASS
- 注：无 `AW_AML_DIR` 时 optimizer 3 项会因 `ENV_MISSING_DEP` 表现为 WORKER_START_TIMEOUT；不是产品逻辑失败。

## 产线 E2E

- 任务 `2c586dbd-fd52-497a-a1d8-9b01233ca7cc`：goal 任务真实派发，lead 拆给数据分析师 `a436f7c8`，子任务 `eaa154ce` 完成（history 169 KB，含真实 `daq_query` 读数），lead 发现第三个点位用错并下发纠正，最终父任务 **COMPLETED**、交付物含三测点均值且声明零写。
- V1–V6：`scripts/onboarding/verify-line.mjs` 在 0.26.10 上 **302/0**；`V3R 探针复位 44 点`；V6 SKIP（无受保护夹具）。
- HITL：`ap-7591bc3b` 提案 233→234，人类拒绝；HS2 保持 233，无写入；6/6 PASS。
- DAQ 队列：30 s 窗口 produced +1349 / consumed +2651 / dropped +0。

## 非产线 E2E

- 频道 `c214fde7-87a6-432c-a7e4-281c353cf3b1`，真实模型消息 `1+1=2`。
- goal 任务 `d460e5f6-25bd-4363-9e27-3c563f5b1de8` **COMPLETED**，交付物含 `2+2=4`。
- 第二个独立 goal 任务 `995aaabb-d289-4385-881b-116c63c5f2de` **COMPLETED**。
- 两个任务均由 lead 直接回答，`history_json` 为空（无工具调用）；产线任务的 169 KB history 证明工具执行历史路径可用。

## 记忆与经验

- 6 条共享记忆保存/检索：15/15；top-1 分数 0.97–0.997；dedupKey 幂等；跨频道 shared 隔离。
- 私有隔离：lead `private` 记忆对 worker 不可见；`shared` 记忆对 worker 可见。
- KB：`kb_doc_search` 命中 `aw-docs/BOPET-验收记录` score **0.6931**（top-1），其余注塑文档更低分。
- 经验生命周期：两个独立任务 → 两条 candidate → merge → 人类 promote **validated**，7/7；单条 promote 被门拒绝 `1/2`。

## Web / 桌面

- 0.26.10 `:4096`：DAQ 页面 196/196 节点正常渲染；30 s 后端 CPU 3.7 s（含并发 agent/测试负载），health 232–360 ms。
- 产线详情 `/dcw/ln-8c2b98fc`：46 控制节点、当前设定/PLC 读数正常渲染。
- `/workshop`：默认工作区、BOPET 频道、E2E 频道可见。
- 本机桌面 0.26.10：`:59636/api/health` version=0.26.10，窗口正常。
- 频道控制台卡片“进入控制台”在 IAB 点击未导航（坐标点击后页面未变）；任务面经 REST/DB 验证，未作为 UI 通过项。

## npm 发布（阻塞）

- 包：`agentworkshop-0.26.10.tgz` 47,490,577 B，SHA-256 `fd5192e3be849a7282d66ea5989aec92b4c99b64cfe28097560962a13993e516`。
- `npm publish`（默认 userconfig 与 `NPM_TOKEN` 临时 userconfig 均试）：
  - `E404 PUT https://registry.npmjs.org/agentworkshop` — not found / no permission
  - `npm whoami` → `E401`
- registry 最新仍是 `0.26.9`；包 owner 为 `kingdol <kingdol6080@gmail.com>`。
- 结论：需要 `kingdol` 账号的有效 publish token（或交互式 `npm login` + OTP）后重试；不能绕过 2FA/权限。

## 未覆盖/未实证

- V6 受保护线零扰动：SKIP。
- Mimosa 深扫：inconclusive，62 findings，改动文件 0 命中；不构成安全通过。
- 频道控制台任务板 UI：未完成点击走查（REST/DB 已验证任务）。
- 4 个单测 skip（既有条件跳过）。
- npm 0.26.10 未发布。
