---
layout: home
markdownStyles: false
title: 开源多智能体工作台
description: 在自己的环境里运行 Agent 团队，按工作目录组织频道会话，按授权读取产线数据并核验设备回读。
---

<script setup>
import DocsHome from './.vitepress/theme/DocsHome.vue'
</script>

<DocsHome>
  <template #release-label>
    <p class="aw-release-label">版本 <i>v0.39.13 · 已发布</i></p>
  </template>
  <template #evidence-boundary>
    <p><strong>模拟器设备证据，不是物理 PLC/HIL 验收；真实 OpenPLC 控制器在环 + SIL 过程模型同样不构成物理 HIL 验收。</strong></p>
  </template>
</DocsHome>

