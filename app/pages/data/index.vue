<template>
  <div class="page">
    <header class="head">
      <div>
        <h1 class="title">
          {{ $t('data.page.title') }}
        </h1>
        <p class="sub">
          {{ $t('data.page.sub') }}
        </p>
      </div>
    </header>

    <nav
      class="tabs"
      data-test="data-tabs"
    >
      <button
        class="tab"
        :class="{ on: tab === 'mirror' }"
        @click="tab = 'mirror'"
      >
        {{ $t('data.tab.mirror') }}
      </button>
      <button
        class="tab"
        :class="{ on: tab === 'mes' }"
        @click="tab = 'mes'"
      >
        {{ $t('data.tab.mes') }}
      </button>
      <button
        class="tab"
        :class="{ on: tab === 'ledger' }"
        @click="tab = 'ledger'"
      >
        {{ $t('data.tab.ledger') }}
      </button>
      <button
        class="tab"
        :class="{ on: tab === 'apis' }"
        @click="tab = 'apis'"
      >
        {{ $t('data.tab.apis') }}
      </button>
    </nav>

    <DataMirrorPanel v-if="tab === 'mirror'" />
    <DataMesPanel v-else-if="tab === 'mes'" />
    <DataLedgerPanel v-else-if="tab === 'ledger'" />
    <DataCustomApiPanel v-else />
  </div>
</template>

<script setup lang="ts">
/**
 * 数据管理台(plan1 M1):产线维度的数据消费面。
 *  - 镜像数据:多节点批量查询(服务端桶聚合)+ 预览 + 自定义导出;
 *  - MES 接口:点位目录 + req→res 调试台(脱敏回显);
 *  - 台账:导出任务 + 批次 run 台账。
 * 与 /daq(监控控制台)分工:/data 面向业务取数与分析准备。
 */
const tab = ref<'mirror' | 'mes' | 'ledger' | 'apis'>('mirror')
</script>

<style scoped>
.page { display: flex; flex-direction: column; gap: var(--gap-block); min-width: 0; }
.head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 8px 16px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line);
}
.title {
  margin: 0;
  font-size: clamp(21px, 2.3vw, 28px);
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: -0.022em;
  overflow-wrap: anywhere;
}
.sub { margin: 4px 0 0; color: var(--ink-soft); font-size: 13px; line-height: 1.5; }
.tabs { display: flex; flex-wrap: wrap; gap: 4px 8px; border-bottom: 1px solid var(--line); }
.tab {
  min-height: 36px;
  padding: 6px 12px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--ink-soft);
  font-size: 13px;
  cursor: pointer;
}
.tab:hover { background: var(--hover-tint); }
.tab.on { color: var(--ink); font-weight: 600; border-bottom-color: var(--accent); }
.tab:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }

/* Keep these overrides within the data views, outside their dialogs. */
.page > :is(.mirror, .mesp, .ledger) { min-width: 0; }
:is(.mirror, .mesp, .ledger) > :deep(.card) { border-radius: var(--radius-panel); }
.mirror > :deep(.qbar) { background: var(--paper-raised); }
:is(.mirror, .ledger) :deep(.tblWrap) { max-width: 100%; overscroll-behavior-x: contain; }
:is(.mirror, .ledger) :deep(.tbl th) { background: var(--paper-deep); color: var(--ink-soft); }
:is(.mirror, .ledger) :deep(.tbl .mono),
.mirror :deep(.unit), .mesp :deep(.ptMeta) { font-variant-numeric: tabular-nums; }
.mirror :deep(.unit) { color: var(--ink-soft); }
.mesp :deep(.ptCard.on) { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
.mesp :deep(.ptCap), .ledger :deep(.ready) { color: var(--tone-success-dot); }
.mesp :deep(.ptCap.off), .ledger :deep(.running) { color: var(--tone-warning-dot); }
.mesp :deep(.err), .ledger :deep(.failed) { color: var(--tone-danger-dot); }

@media (max-width: 640px) {
  .page { gap: 10px; }
  .tab { min-height: 40px; }
  :is(.mirror, .mesp, .ledger) > :deep(.card) { padding: 10px; }
  .mirror :deep(.qbar .input), .mesp :deep(.card .input) { max-width: 100%; min-height: 40px; }
  .mirror :deep(.node-chip) { max-width: 100%; overflow-wrap: anywhere; }
}
</style>
