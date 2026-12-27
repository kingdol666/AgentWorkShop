/**
 * R42 执行模式策略（纯函数，仅依赖类型；被 agents/execution-mode 与 dcw/recipe-write-guard 单向依赖）。
 * 有效模式 = 三层叠加最严：channel observe→observe；任一层 manual / 绑定缺失→manual；
 * 全部非 manual 且至少一层 auto→auto；无任何信息→manual（fail-safe）。
 */
import { renderPrompt } from '../prompts/loader'

export type ExecutionMode = 'observe' | 'manual' | 'auto'
export type LineBindingMode = 'manual' | 'auto' | 'observe'

export const MODE_POLICY_VERSION = 'MODE_POLICY_BLOCK v1' as const

export interface EffectiveModeInput {
  channelMode?: unknown
  lineMode?: unknown
  bindingModes?: unknown[]
}

export interface EffectiveModeResult {
  mode: ExecutionMode
  layers: {
    channel: ExecutionMode
    line: LineBindingMode
    binding: LineBindingMode | 'missing'
    bindings: LineBindingMode[]
  }
  promptVersion: typeof MODE_POLICY_VERSION
}

function normChannel(v: unknown): ExecutionMode {
  return v === 'observe' || v === 'manual' || v === 'auto' ? v : 'manual'
}
function normLine(v: unknown): LineBindingMode {
  return v === 'auto' || v === 'observe' ? v : 'manual'
}

export function resolveEffectiveMode(input: EffectiveModeInput = {}): EffectiveModeResult {
  const channel = normChannel(input.channelMode)
  const line = normLine(input.lineMode)
  const rawBindings = Array.isArray(input.bindingModes) ? input.bindingModes : []
  const bindings = rawBindings.map(normLine)
  const binding: LineBindingMode | 'missing' = bindings.length === 0 ? 'missing' : (bindings.every(b => b === 'auto') ? 'auto' : 'manual')
  let mode: ExecutionMode
  if (channel === 'observe' || line === 'observe') mode = 'observe'
  else if (channel === 'manual' || line === 'manual' || bindings.length === 0 || bindings.some(b => b === 'manual')) mode = 'manual'
  else if (bindings.some(b => b === 'auto')) mode = 'auto'
  else mode = 'manual'
  return { mode, layers: { channel, line, binding, bindings }, promptVersion: MODE_POLICY_VERSION }
}

export function promptBlockForMode(mode: ExecutionMode, layers?: EffectiveModeResult['layers']): string {
  const layerText = layers
    ? `\n- 三层来源：channel=${layers.channel} / line=${layers.line} / binding=${Array.isArray(layers.bindings) && layers.bindings.length ? layers.bindings.join(',') : 'missing'}`
    : ''
  // 提示词事实源：.AgentWorkShop/prompts/mode-{observe,manual,auto}.md（可在配置/提示词管理中直接修改）
  try {
    const rendered = renderPrompt(`mode-${mode}`, { version: MODE_POLICY_VERSION, layerText })
    if (rendered) return rendered
  }
  catch { /* prompts 目录不可用（单测/极早启动）→ 内置兜底文案 */ }
  if (mode === 'observe') {
    return `### ⚙ 有效执行模式:observe（观察/只读，物理零写）\n- 规则：只能读取数据、分析、查台账；禁止任何参数下发、配方应用、回退或写设备。\n- 版本：${MODE_POLICY_VERSION}${layerText}`
  }
  if (mode === 'manual') {
    return `### ⚙ 有效执行模式:manual（手动，逐动作人工审批）\n- 规则：只能提案，等待人类明确审批，禁止直接写设备；审批前必须给出参数、目标值、理由、依据与预期风险。\n- 人类未明确批准（拒绝/超时/无响应/畸形应答）一律视为拒绝，不得重试绕过或自行改写。\n- 版本：${MODE_POLICY_VERSION}${layerText}`
  }
  return `### ⚙ 有效执行模式:auto（预授权自动执行，硬界限内）\n- 规则：在预授权/硬界限内先读取实时工况+历史/记忆/知识→做最佳可靠优化决策（证据/响应面/预测/不确定性/约束）→预检→自动下发→独立回读/PV 验证→记录结果与依据。\n- 不满足条件/越界/低置信/异常必须停止或请人工；绝不盲写，不得跳过 live gate、单步、绝对上限或写后回读。\n- 版本：${MODE_POLICY_VERSION}${layerText}`
}
