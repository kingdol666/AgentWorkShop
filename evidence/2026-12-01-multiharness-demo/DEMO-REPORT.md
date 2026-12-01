# 多 harness 记忆 / 通信 / 任务管理 实机演示报告（v0.24.0 + qwen 修复构建）

- 日期:2026-12-01 · 实例:隔离 home `D:/tmp/aw-multiharness-20261201/home`,http://127.0.0.1:4403,模式 home,version 0.24.0(+qwen v1 会话流修复,main 0818494b)
- 模型:全部成员 **ustc/deepseek-flash**(真实大模型,真实 CLI 子进程/进程内内核)
- Channel A「多引擎协作」:**生产主管(aw-pi,lead)+ 分析师(omp)+ 工程师(dsh)+ 记录员(goose)**,频道级 llm=ustc/deepseek-flash
- Channel B「观测频道」:观察员(aw-pi)

## 结果总表

| 能力 | 结果 | 证据摘要 |
|---|---|---|
| 记忆跨回合召回 | **4/4 引擎 PASS** | aw-pi/omp/dsh/goose 各自正确答出 验收暗号 AX-7391 + 项目代号 GLM-DEMO + 自己的编号(1/2/3/4);goose 明确答"信息取自已存共享记忆,未翻聊天记录";omp 走 save_memory 存取链(dedup_key=glm-demo-session-code) |
| 各引擎平台功能 | **PASS** | 四引擎帧 `"harness":"aw-pi"/"omp"/"dsh"/"goose"` 全部出现在频道事件;平台工具(save_memory/list_team_agents/send_message_to_agent/dispatch_task)被不同引擎调用 |
| 频道内通信 | **PASS** | lead→工程师 `send_message_to_agent`(immediate+require_reply,×3 次投递记录);工程师→记录员交结果;lead 汇报 17×23=391 |
| 任务管理 | **PASS** | 任务 API 建根任务 78d24b92 → lead 领取(busy,监督回合,token 循环推进)→ **COMPLETED 100%**;dispatch_task/save_memory/send_message_to_agent 痕迹齐全 |
| 频道间通信 | **PASS 4/4** | 观察员(Channel B):list_other_teams 发现 Channel A → search_other_teams_memory 检索到 AX-7391/GLM-DEMO(跨频道记忆)→ send_cross_channel_message 向 Channel A 发协作消息,Channel A 收到来件 |

## 诚实边界

1. **qwen(0.29.1)未计入通过集**:qwen-code 0.29 起改用标准 ACP v1(`authenticate` 握手 + `session/new`/`session/prompt`/`session/update`),平台适配器仍是旧自定义协议。已修两处:**握手兼容**(PR #345 已合并)与 **v1 会话流迁移**(commit 0818494b 已落 main),适配器直驱复现 initialize→authenticate→session/new→session/prompt 全通(真实 ustc 回包),但**经平台 runtime 层的完整回合仍停摆**(原因待专项调试——疑似回合事件映射/看门狗交互)。在修复验证完成前,qwen 不宣称可用。
2. 演示期间发现并如实记录:`chat/messages` 时间线按新→旧排序(早期调试误读);聊天面 dispatch 不产生任务行(任务行走 task API+监督回合,本次已分开验证);aw-pi lead 在编排中主动如实汇报"派发 3 次"的偏差(行为正确)。
3. USTC 20 req/min 限速偶发 429,重试吸收。

## 复现

- 脚本:`mh-demo.mjs <setup|seed|recall|task|cross>`(AW_BASE=4403;state.json 存频道/成员映射)
- 演示现场保留:实例 4403 在线(home=D:/tmp/aw-multiharness-20261201/home);停止:结束 4403 进程即可
