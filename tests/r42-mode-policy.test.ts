import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveEffectiveMode, promptBlockForMode } from '../server/services/workshop/shared/execution-mode-policy'

test('有效模式：缺省/绑定缺失一律 manual', () => {
  assert.equal(resolveEffectiveMode({}).mode, 'manual')
  assert.equal(resolveEffectiveMode({ channelMode: 'auto', lineMode: 'auto' }).mode, 'manual')
  assert.equal(resolveEffectiveMode({ channelMode: 'auto', lineMode: 'auto', bindingModes: ['manual'] }).mode, 'manual')
})
test('有效模式：observe 最高优先，其次 manual，三层全 auto 才 auto', () => {
  assert.equal(resolveEffectiveMode({ channelMode: 'observe', lineMode: 'auto', bindingModes: ['auto'] }).mode, 'observe')
  assert.equal(resolveEffectiveMode({ channelMode: 'manual', lineMode: 'auto', bindingModes: ['auto'] }).mode, 'manual')
  assert.equal(resolveEffectiveMode({ channelMode: 'auto', lineMode: 'manual', bindingModes: ['auto'] }).mode, 'manual')
  assert.equal(resolveEffectiveMode({ channelMode: 'auto', lineMode: 'auto', bindingModes: ['auto', 'auto'] }).mode, 'auto')
})
test('prompt block 三种模式语义明确且带版本', () => {
  const manual = promptBlockForMode('manual')
  assert.match(manual, /MODE_POLICY_BLOCK v1/)
  assert.match(manual, /只能提案/)
  assert.match(manual, /等待人类明确审批/)
  const auto = promptBlockForMode('auto')
  assert.match(auto, /实时工况/)
  assert.match(auto, /最佳可靠/)
  assert.match(auto, /绝不盲写/)
  const observe = promptBlockForMode('observe')
  assert.match(observe, /只读/)
})
