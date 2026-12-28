<template>
  <div class="pep">
    <h4 class="pep-title">
      模式提示词管理（配置目录 md 文件）
    </h4>
    <p class="pep-hint">
      三模式提示词事实源位于配置目录 prompts/ 下的 mode-auto.md / mode-manual.md / mode-observe.md（支持 &#123;&#123;version&#125;&#125; / &#123;&#123;layerText&#125;&#125; 变量）；修改后下一回合即时生效。仅管理员可编辑。
    </p>
    <p
      v-if="error"
      class="pep-err"
    >
      {{ error }}
    </p>
    <div
      v-if="names.length"
      class="pep-row"
    >
      <select
        v-model="selected"
        class="pep-in"
        @change="pick"
      >
        <option
          v-for="n in names"
          :key="n"
          :value="n"
        >
          {{ n }}.md
        </option>
      </select>
      <button
        class="pep-btn"
        :disabled="saving"
        @click="save"
      >
        {{ saving ? '保存中…' : '保存提示词' }}
      </button>
      <span
        v-if="savedAt"
        class="pep-ok"
      >已保存 {{ savedAt }}</span>
    </div>
    <textarea
      v-model="content"
      class="pep-ta"
      rows="10"
      spellcheck="false"
    />
    <p
      v-if="dir"
      class="pep-hint"
    >
      目录: {{ dir }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { apiFetch } from '@/app/composables/workshop/apiClient'
import { apiErrorMessage } from '@/app/utils/api-error'

const prompts = ref<Array<{ name: string, content: string }>>([])
const names = ref<string[]>([])
const selected = ref('')
const content = ref('')
const dir = ref('')
const error = ref('')
const saving = ref(false)
const savedAt = ref('')

function pick(): void {
  content.value = prompts.value.find(p => p.name === selected.value)?.content ?? ''
  savedAt.value = ''
}

async function load(): Promise<void> {
  try {
    const r = await apiFetch<{ dir: string, prompts: Array<{ name: string, content: string }> }>({ base: '/api/system/prompts' })
    prompts.value = r.prompts || []
    dir.value = r.dir || ''
    names.value = prompts.value.map(p => p.name).filter(n => n.startsWith('mode-') || ['worker-workflow', 'lead-supervise', 'system-manual', 'rsi-loop', 'rsi-loop.en'].includes(n))
    if (!selected.value && names.value.length) {
      selected.value = names.value.includes('mode-observe') ? 'mode-observe' : names.value[0]!
      pick()
    }
  }
  catch (err) { error.value = apiErrorMessage(err) }
}

async function save(): Promise<void> {
  if (!selected.value) return
  saving.value = true
  error.value = ''
  try {
    await apiFetch({ base: `/api/system/prompts/${selected.value}`, init: { method: 'PUT', body: JSON.stringify({ content: content.value }) } })
    const hit = prompts.value.find(p => p.name === selected.value)
    if (hit) hit.content = content.value
    savedAt.value = new Date().toLocaleTimeString()
  }
  catch (err) { error.value = apiErrorMessage(err) }
  finally { saving.value = false }
}

onMounted(load)
</script>

<style scoped>
.pep { margin-top: 18px; border-top: 1px solid var(--line); padding-top: 14px; display: flex; flex-direction: column; gap: 8px; }
.pep-title { margin: 0; font-size: 14px; font-weight: 600; }
.pep-hint { margin: 0; font-size: 12px; color: var(--ink-faint); line-height: 1.5; }
.pep-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.pep-in { border: 1px solid var(--line); border-radius: 7px; padding: 5px 8px; background: var(--paper); color: var(--ink); }
.pep-btn { border: 1px solid var(--line); border-radius: 7px; padding: 5px 12px; background: var(--paper); color: var(--ink); cursor: pointer; }
.pep-ta { width: 100%; border: 1px solid var(--line); border-radius: 8px; padding: 8px; background: var(--paper); color: var(--ink); font-family: ui-monospace, monospace; font-size: 12px; line-height: 1.55; }
.pep-err { color: #c0392b; font-size: 12px; margin: 0; }
.pep-ok { color: var(--ink-soft); font-size: 12px; }
</style>
