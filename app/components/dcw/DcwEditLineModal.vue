<script setup lang="ts">
/**
 * 编辑产线弹窗(名称/描述/光晕色/控制模式总闸) —— 页面下发待编辑卡片作为唯一数据源,
 * 组件在目标变化时填充表单(与原 openEdit 同一时点),提交动作回抛页面。
 * 控制模式(2026-10-08 生产化):manual=人工审批总闸(缺省);manual→auto 需二次确认。
 */
import { reactive, ref, watch } from 'vue'
import { DCW_LINE_COLORS } from '#shared/dcw-protocol'
import type { LineCard } from '../../pages/dcw/types'
import type { LineView } from '#shared/dcw-protocol'

const props = defineProps<{
  card: LineCard | null
  saving: boolean
  error: string
  /** 未选色时的默认色(按现有产线数轮转;页面派生) */
  nextColor: string
}>()

const emit = defineEmits<{ submit: [id: string, patch: Partial<LineView> & { confirm?: boolean }], close: [] }>()

const open = defineModel<boolean>('open', { required: true })

type LineControlMode = 'auto' | 'manual' | 'observe'
const form = reactive({ name: '', description: '', color: '', controlMode: 'manual' as LineControlMode })
/** 放开方向（manual→auto 或 observe→auto/manual）二次确认目标 */
const confirmTarget = ref<'auto' | 'manual' | null>(null)

function currentMode(): LineControlMode {
  const m = props.card?.line.controlMode
  return m === 'auto' || m === 'observe' ? m : 'manual'
}

// 目标变化 → 以产线现值填充表单(失败的编辑保留上次输入,与页面原行为一致)
watch(() => props.card, (card) => {
  if (!card) return
  form.name = card.line.name
  form.description = card.line.description
  form.color = card.line.color
  form.controlMode = card.line.controlMode === 'auto' ? 'auto' : card.line.controlMode === 'observe' ? 'observe' : 'manual'
  confirmTarget.value = null
})

function pickMode(m: LineControlMode): void {
  if (m === form.controlMode) return
  if (m === 'observe') {
    form.controlMode = 'observe'
    confirmTarget.value = null
    return
  }
  if (m === 'auto' || form.controlMode === 'observe') {
    confirmTarget.value = m
    return
  }
  form.controlMode = 'manual'
  confirmTarget.value = null
}

function confirmEscalate(): void {
  if (!confirmTarget.value) return
  form.controlMode = confirmTarget.value
  confirmTarget.value = null
}

function submit(): void {
  if (!props.card) return
  const cur = currentMode()
  const escalate = form.controlMode !== cur && (form.controlMode === 'auto' || cur === 'observe')
  emit('submit', props.card.line.id, {
    name: form.name.trim(),
    description: form.description.trim(),
    color: form.color || undefined,
    ...(form.controlMode !== cur
      ? { controlMode: form.controlMode, ...(escalate ? { confirm: true } : {}) }
      : {}),
  })
}
</script>

<template>
  <Transition name="modal">
    <div
      v-if="open"
      class="modal-mask"
      @click.self="emit('close')"
    >
      <div class="modal">
        <h3 class="m-title">
          {{ $t('dcw.k5tq8wc071') }}
        </h3>
        <label class="f">
          <span>{{ $t('dcw.k1b2ioko019') }}<em>*</em></span>
          <input
            v-model="form.name"
            class="inp"
            :placeholder="$t('dcw.kru37i3004')"
          >
        </label>
        <label class="f">
          <span>{{ $t('dcw.k24dxcd020') }}</span>
          <input
            v-model="form.description"
            class="inp"
            :placeholder="$t('dcw.k1f2nwsp005')"
          >
        </label>
        <div class="f">
          <span>{{ $t('dcw.k1x7nubr021') }}</span>
          <div class="color-row">
            <button
              v-for="c in DCW_LINE_COLORS"
              :key="c"
              class="color-dot"
              :class="{ on: form.color === c }"
              :style="{ background: c }"
              @click="form.color = form.color === c ? '' : c"
            />
            <small class="dim">{{ form.color || $t('dcw.k1qidbpy061', { p0: nextColor }) }}</small>
          </div>
        </div>
        <div class="f">
          <span>控制模式</span>
          <div class="mode-row">
            <button
              class="mode-opt"
              :class="{ on: form.controlMode === 'manual' }"
              type="button"
              @click="pickMode('manual')"
            >
              手动(人工审批)
            </button>
            <button
              class="mode-opt"
              :class="{ on: form.controlMode === 'auto', danger: form.controlMode === 'auto' }"
              type="button"
              @click="pickMode('auto')"
            >
              自动(按绑定模式)
            </button>
            <button
              class="mode-opt"
              :class="{ on: form.controlMode === 'observe' }"
              type="button"
              @click="pickMode('observe')"
            >
              观察(只读分析)
            </button>
          </div>
          <small class="dim">观察:本线物理零写，只允许读取/分析/查台账，所有配方下发与写设备工具均拒绝；手动:逐动作人工批准(缺省)；自动:按绑定模式执行(auto 免批)。</small>
          <div
            v-if="confirmTarget"
            class="confirm-strip"
          >
            <span>切换为「{{ confirmTarget === 'auto' ? '自动' : '手动' }}」将开放本线写入或摘除人工审批闸门。确定?</span>
            <button
              class="mini-btn"
              type="button"
              @click="confirmTarget = null"
            >
              取消
            </button>
            <button
              class="pill-btn danger-btn"
              type="button"
              @click="confirmEscalate"
            >
              仍要切换(需显式确认)
            </button>
          </div>
        </div>
        <p
          v-if="error"
          class="m-err"
        >
          {{ error }}
        </p>
        <div class="m-actions">
          <button
            class="mini-btn"
            @click="emit('close')"
          >
            {{ $t('dcw.k3xdnn022') }}
          </button>
          <button
            class="pill-btn"
            :disabled="saving || !form.name.trim()"
            @click="submit"
          >
            {{ $t('common.save') }}
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.mode-row {
  display: flex;
  gap: 8px;
}
.mode-opt {
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  padding: 4px 14px;
  background: transparent;
  cursor: pointer;
  font-size: 12px;
}
.mode-opt.on {
  border-color: var(--accent);
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}
.mode-opt.danger.on {
  border-color: #ff8a5c;
  color: #ff8a5c;
  background: rgba(255, 138, 92, 0.1);
}
.confirm-strip {
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  border: 1px solid #ff8a5c;
  background: rgba(255, 138, 92, 0.08);
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 12px;
}
.danger-btn {
  background: #ff8a5c;
  border-color: #ff8a5c;
  color: #fff;
}
</style>
