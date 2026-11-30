<script setup lang="ts">
/**
 * workspace 空态:整幅居中构图(跨全部网格列,代替左上角一张小幽灵卡)。
 * 无状态展示件:整块可点,只上报创建意图,弹窗开合由页面持有。
 */
/** 注意:必须把 defineEmits 的返回值赋给 emit —— 模板里的 `emit(...)` 才解析得到(setup 绑定) */
const emit = defineEmits<{
  create: []
}>()
</script>

<template>
  <button
    class="ws-empty"
    @click="emit('create')"
  >
    <span class="i-tabler-layout-2 ws-empty-ico" />
    <span class="aw-empty-title">{{ $t('wsHome.emptyTitle') }}</span>
    <span class="aw-empty-sub">{{ $t('wsHome.emptySub') }}</span>
    <span class="pill-btn ws-empty-cta">
      <span class="i-tabler-plus" />
      {{ $t('wsHome.emptyCta') }}
    </span>
  </button>
</template>

<style scoped>
.ws-empty {
  box-sizing: border-box;
  display: flex;
  grid-column: 1 / -1;
  flex-direction: column;
  gap: 10px;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-width: 0;
  min-height: clamp(260px, 45vh, 400px);
  padding: clamp(24px, 6vw, 56px) 20px;
  font-family: var(--font-body);
  text-align: center;
  cursor: pointer;
  background: var(--surface-card);
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-shell);
}

.ws-empty:hover { background: var(--paper-deep); border-color: var(--ink-faint); }
.ws-empty:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 3px; }

.ws-empty-ico {
  display: grid;
  width: 52px;
  height: 52px;
  margin-bottom: 4px;
  place-items: center;
  font-size: 25px;
  color: var(--ink-soft);
  background: var(--paper-deep);
  border: 1px solid var(--line);
  border-radius: var(--radius-shell);
}

.aw-empty-title { font: 600 clamp(22px, 3vw, 30px)/1.2 var(--font-display); color: var(--ink); }
.aw-empty-sub { max-width: 42ch; font-size: 13px; line-height: 1.65; color: var(--ink-faint); overflow-wrap: anywhere; }
.ws-empty-cta { min-height: 36px; margin-top: 8px; pointer-events: none; }
</style>
