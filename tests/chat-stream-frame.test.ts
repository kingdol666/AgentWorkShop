import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectScope, nextTick, ref } from 'vue'
import { useFrameText } from '../app/composables/workshop/useFrameText'

test('streaming text renders the first snapshot, batches bursts, flushes a final and cancels on disposal', async (t) => {
  const queue = new Map<number, FrameRequestCallback>()
  const initialRequest = globalThis.requestAnimationFrame
  const initialCancel = globalThis.cancelAnimationFrame
  let id = 0
  globalThis.requestAnimationFrame = (cb) => {
    queue.set(++id, cb)
    return id
  }
  globalThis.cancelAnimationFrame = (handle) => {
    queue.delete(handle)
  }
  const scope = effectScope()
  t.after(() => {
    scope.stop()
    globalThis.requestAnimationFrame = initialRequest
    globalThis.cancelAnimationFrame = initialCancel
  })
  const source = ref('')
  const running = ref(true)
  const shown = scope.run(() => useFrameText(() => source.value, () => running.value))!
  source.value = 'A'
  await nextTick()
  assert.equal(shown.value, 'A')
  source.value = 'AB'
  await nextTick()
  source.value = 'ABC'
  await nextTick()
  assert.equal(shown.value, 'A')
  assert.equal(id, 1)
  queue.get(id)!(0)
  queue.clear()
  assert.equal(shown.value, 'ABC')
  source.value = 'ABCD'
  await nextTick()
  running.value = false
  source.value = 'Final'
  await nextTick()
  assert.equal(shown.value, 'Final')
  assert.equal(queue.size, 0)
  running.value = true
  source.value = 'Another draft'
  await nextTick()
  assert.equal(queue.size, 1)
  scope.stop()
  assert.equal(queue.size, 0)
})
