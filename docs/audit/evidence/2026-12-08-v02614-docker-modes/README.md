# v0.26.14 验收证据（2026-12-08）

对应 `bench/PIPELINE/RELEASE-ACCEPTANCE-0.26.14.md`。产品代码基线 `83b839bc`；只收 JSON / Markdown / 文本摘要，不含截图；入库前做过令牌、口令、密钥模式扫描（0 命中）。时间戳为各脚本自己的口径（RSI 报告与 optloop 录制器用 UTC，其余用本地时间，UTC+8）。

| 目录 / 文件 | 内容 |
|---|---|
| `live-docker-scenarios/` | 真 Docker 六场景（终版构建）：a 全新数据根、c 重启沿用、b 三端口全占、d 旧版种子、e 中文目录、f 凭据不一致，`cleanup.json` 为清场 |
| `pipelines/` | 集成流水线 `run.json` 摘要：发布包内置 78/78、发布包 Docker 78/78；两条并发冷启动 74/2/2（如实留档） |
| `real-model/` | 真实模型闭环（非 mock）：`final-*` 为终版三轮（桌面后端 COMPLETED、内置入带、Docker 目标带下沿），含设定值变化逐条；`plugin-reload-*` 与 `hitl-blocked-*` 为修复前的失败留档 |
| `rsi/` | RSI 真实环境端到端报告：Docker 模式、内置模式、桌面后端，各 32/32 |
| `newmachine/` | 干净前缀安装的发布包从仓库外启动：中文加空格 12/12、8.3 短名 13/13、切 Docker 模式 20/20 |
| `cold-start/` | 刚启动的实例上首线开跑单独复现（1.8 秒成功） |
| `plugin-reload/` | Windows 目录监听溢出窗口的原始事件（误触发插件宿主热重载的现场） |
| `desktop/` | 桌面测试应用的安装 / 卸载快照、首运行与各页面文本摘要、协议文档重放的三种结果 |
| `gates.json` | 源码门禁、启动冒烟与各套件的退出码 / 耗时（含未过的首轮，如实留档） |
