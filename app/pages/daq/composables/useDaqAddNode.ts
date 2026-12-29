import { computed, reactive, ref, watch, type ComputedRef } from 'vue'
import type { useDaqStream } from '@/app/composables/workshop/useDaqStream'
import { DAQ_TEMPLATES, type DaqDriverCatalogEntry, type DriverConfigField, type DriverTestResult as DaqDriverTestResult } from '#shared/daq-protocol'

/** 添加节点表单(单一 reactive 对象:向导各字段在同一副本上就地更新) */
export interface DaqAddNodeForm {
  scenario: 'mock' | 'real'
  template: string
  driver: string
  name: string
  lineId: string
  interval: number | null
  cfg: Record<string, string | number>
  transform: { kind: 'none' | 'linear', scale: number, offset: number }
  testing: boolean
  test: DaqDriverTestResult | null
  saving: boolean
  error: string
  /** 当前驱动参数字段(随 driver 切换刷新;与表单同体下发) */
  fields: DriverConfigField[]
}

/**
 * 添加节点向导(mock / 真实场景 + 动态参数表单 + 测试连接)。
 * 驱动目录由调用方下发(server 权威;页面已在控制器条上消费同一份)。
 */
export function useDaqAddNode(
  driverCatalog: ComputedRef<DaqDriverCatalogEntry[]>,
  t: (key: string, named?: Record<string, unknown>) => string,
  lines: ComputedRef<{ id: string }[]>,
  daq: Pick<ReturnType<typeof useDaqStream>, 'templates' | 'testDriver' | 'createFromTemplate'>,
) {
  const open = ref(false)
  const form = reactive<DaqAddNodeForm>({
    scenario: 'mock',
    template: DAQ_TEMPLATES[0]?.key ?? 'temp-tc',
    driver: 'modbus-tcp',
    name: '',
    lineId: '',
    interval: null,
    cfg: {},
    transform: { kind: 'none', scale: 1, offset: 0 },
    testing: false,
    test: null,
    saving: false,
    error: '',
    fields: [],
  })

  const driverMeta = computed(() => driverCatalog.value.find(d => d.kind === form.driver))
  const fields = computed<DriverConfigField[]>(() => driverMeta.value?.configFields ?? [])

  watch(() => form.driver, () => {
    // 切协议:表单重置为 schema 缺省值
    const cfg: Record<string, string | number> = {}
    for (const f of fields.value) {
      if (f.default !== undefined) cfg[f.key] = f.default as string | number
    }
    form.cfg = cfg
    form.test = null
  }, { immediate: true, flush: 'sync' })

  // 参数字段随协议刷新进表单本体(向导模板按 form.fields 渲染动态表单)
  watch(fields, (list) => {
    form.fields = list
  }, { immediate: true })

  // 连接测试只证明当时的配置可用。同步失效，避免切换后迟到的响应恢复旧结果。
  let testRun = 0
  watch([open, () => form.scenario], () => {
    form.lineId = ''
  }, { flush: 'sync' })
  watch([open, () => form.scenario, () => form.driver, () => form.cfg, () => form.template, () => form.interval], () => {
    testRun++
    form.test = null
    form.testing = false
    form.error = ''
  }, { deep: true, flush: 'sync' })

  const lineMissing = computed(() => Boolean(form.lineId) && !lines.value.some(l => l.id === form.lineId))
  const canSubmit = computed(() => open.value && !form.saving && (form.scenario === 'mock'
    || (!lineMissing.value && !form.testing && form.test?.ok === true)))

  async function doTestConnection(): Promise<void> {
    if (!open.value || form.scenario !== 'real' || form.testing || form.saving) return
    const run = ++testRun
    form.testing = true
    form.test = null
    form.error = ''
    try {
      const result = await daq.testDriver(form.driver, { ...form.cfg })
      if (run === testRun) form.test = result
    }
    catch (err) {
      if (run === testRun) form.test = { ok: false, message: apiErrorMessage(err) }
    }
    finally {
      if (run === testRun) form.testing = false
    }
  }

  async function doAddNode(): Promise<void> {
    if (!canSubmit.value) return
    form.saving = true
    form.error = ''
    try {
      const transform = form.transform.kind === 'linear'
        ? { kind: 'linear' as const, scale: Number(form.transform.scale), offset: Number(form.transform.offset) }
        : undefined
      if (form.scenario === 'mock') {
        await daq.createFromTemplate(`daq-${form.template}`, {
          name: form.name || undefined,
          transform,
        })
      }
      else {
        // 校验必填
        for (const f of fields.value) {
          if (f.required && !form.cfg[f.key] && form.cfg[f.key] !== 0) {
            throw new Error(t('daq.kyuadl0125', { p0: f.label }))
          }
        }
        const tpl = daq.templates.find(tp => tp.key === form.template)
        await daq.createFromTemplate(`daq-${form.template}`, {
          name: form.name || undefined,
          lineId: form.lineId || undefined,
          driver: form.driver,
          driverConfig: { ...form.cfg },
          transform,
          intervalMs: form.interval,
          unit: tpl?.unit,
          min: tpl?.min,
          max: tpl?.max,
          decimals: tpl?.decimals,
        })
      }
      open.value = false
      form.name = ''
      form.test = null
    }
    catch (err) {
      form.error = apiErrorMessage(err)
    }
    finally {
      form.saving = false
    }
  }

  return { open, form, fields, lineMissing, canSubmit, doTestConnection, doAddNode }
}
