<template>
  <div class="smp">
    <h4 class="smp-title">
      数据存储与归档/清理
    </h4>
    <p class="smp-hint">
      存储根路径在下方设置项「storage.dataDir」中指定（重启生效）。旧 DAQ 原始数据按归档阈值压缩为 gzip JSONL（含 sha256/行数 manifest）后从热库删除；缓存/旧导出/旧归档按保留策略清理。
    </p>
    <div
      v-if="summary"
      class="smp-grid"
    >
      <div><span>数据根</span><b>{{ summary.dataDir }}</b></div>
      <div><span>时序库</span><b>{{ fmtBytes(summary.tsdb.bytes) }} · samples {{ summary.tsdb.samples ?? '-' }} / frames {{ summary.tsdb.frames ?? '-' }}</b></div>
      <div><span>归档</span><b>{{ summary.archives.count }} 个 · {{ fmtBytes(summary.archives.bytes) }} · {{ summary.archives.dir }}</b></div>
      <div><span>缓存合计</span><b>{{ fmtBytes(cacheTotal) }}</b></div>
    </div>
    <div class="smp-row">
      <button
        class="smp-btn"
        :disabled="busy"
        @click="refresh"
      >
        刷新用量
      </button>
      <button
        class="smp-btn"
        :disabled="busy"
        @click="run('archive', true)"
      >
        归档预演(dry-run)
      </button>
      <button
        class="smp-btn"
        :disabled="busy"
        @click="run('archive', false)"
      >
        立即归档旧数据
      </button>
      <button
        class="smp-btn"
        :disabled="busy"
        @click="run('cleanup', false)"
      >
        清理缓存/旧导出
      </button>
      <span
        v-if="msg"
        class="smp-msg"
      >{{ msg }}</span>
    </div>
    <p
      v-if="error"
      class="smp-err"
    >
      {{ error }}
    </p>
    <pre
      v-if="last"
      class="smp-pre"
    >{{ last }}</pre>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { apiFetch } from '@/app/composables/workshop/apiClient'
import { apiErrorMessage } from '@/app/utils/api-error'

interface Usage {
  dataDir: string
  tsdb: { bytes: number, samples: number | null, frames: number | null }
  archives: { count: number, bytes: number, dir: string }
  cache: Record<string, number>
}

const summary = ref<Usage | null>(null)
const busy = ref(false)
const msg = ref('')
const error = ref('')
const last = ref('')
const cacheTotal = computed(() => Object.values(summary.value?.cache ?? {}).reduce((a, b) => a + Number(b || 0), 0))

function fmtBytes(n: number): string {
  if (!Number.isFinite(n)) return '-'
  if (n > 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n > 1e6) return `${(n / 1e6).toFixed(2)} MB`
  if (n > 1e3) return `${(n / 1e3).toFixed(1)} KB`
  return `${n} B`
}

async function refresh(): Promise<void> {
  error.value = ''
  try {
    summary.value = await apiFetch<Usage>({ base: '/api/workshop/storage/summary' })
  }
  catch (err) {
    error.value = apiErrorMessage(err)
  }
}

async function run(kind: 'archive' | 'cleanup', dryRun: boolean): Promise<void> {
  busy.value = true
  error.value = ''
  msg.value = ''
  try {
    const r = await apiFetch<Record<string, unknown>>({ base: `/api/workshop/storage/${kind}`, init: { method: 'POST', body: JSON.stringify({ dryRun }) } })
    last.value = JSON.stringify(r, null, 2).slice(0, 3000)
    msg.value = dryRun ? '预演完成' : '执行完成'
    await refresh()
  }
  catch (err) { error.value = apiErrorMessage(err) }
  finally { busy.value = false }
}

onMounted(refresh)
</script>

<style scoped>
.smp { margin-top: 18px; border-top: 1px solid var(--line); padding-top: 14px; display: flex; flex-direction: column; gap: 8px; }
.smp-title { margin: 0; font-size: 14px; font-weight: 600; }
.smp-hint { margin: 0; font-size: 12px; color: var(--ink-faint); line-height: 1.5; }
.smp-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 16px; font-size: 12px; }
.smp-grid div { display: flex; flex-direction: column; gap: 2px; }
.smp-grid span { color: var(--ink-faint); }
.smp-grid b { font-weight: 500; word-break: break-all; }
.smp-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.smp-btn { border: 1px solid var(--line); border-radius: 7px; padding: 5px 10px; background: var(--paper); color: var(--ink); cursor: pointer; font-size: 12px; }
.smp-btn:disabled { opacity: 0.5; }
.smp-msg { font-size: 12px; color: var(--ink-soft); }
.smp-err { color: #c0392b; font-size: 12px; margin: 0; }
.smp-pre { background: var(--paper-deep); padding: 8px; border-radius: 7px; font-size: 11px; max-height: 220px; overflow: auto; white-space: pre-wrap; }
</style>
