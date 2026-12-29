import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DaqNode } from '../server/services/workshop/daq/daq-node'

function channel(max: number, warnLow: number | null, warnHigh: number | null) {
  return new DaqNode({ id: 'dn-edge', templateRef: 'daq-temp-tc', min: 0, max, warnLow, warnHigh })
}

function feed(node: DaqNode, value: number, frames = 3) {
  for (let i = 0; i < frames; i++) node.applyReading(value, new Date().toISOString())
  return node.state
}

test('a zero-normal alarm word or trip code recovers at zero after three consecutive samples', () => {
  for (const [max, code] of [[65535, 64], [12, 5]] as const) {
    const node = channel(max, null, 0)
    assert.equal(feed(node, 0), 'ok')
    assert.equal(feed(node, code), 'warn')
    assert.equal(feed(node, 0, 2), 'warn')
    assert.equal(feed(node, 0, 1), 'ok')
    assert.equal(feed(node, max + 1, 1), 'alarm')
  }
})

test('one-sided percentage and narrow hysteresis preserve hard limits and a reachable reset', () => {
  const node = channel(100, 8, null)
  for (const [v, state] of [[99, 'ok'], [7, 'warn'], [9, 'warn'], [10, 'ok'], [100, 'ok'], [101, 'alarm']] as const)
    assert.equal(feed(node, v), state)
  const upper = channel(100, 100, null)
  assert.equal(feed(upper, 98), 'warn')
  assert.equal(feed(upper, 100), 'ok')
  const narrow = channel(100, 49, 51)
  assert.equal(feed(narrow, 48), 'warn')
  assert.equal(feed(narrow, 50), 'ok')
})

test('a narrow discrete band can clear without a fractional sample, inverted limits still warn', () => {
  for (const normal of [49, 50]) {
    const node = channel(100, 49, 50)
    assert.equal(feed(node, 46), 'warn')
    assert.equal(feed(node, normal, 2), 'warn')
    assert.equal(feed(node, normal, 1), 'ok')
  }
  assert.equal(feed(channel(100, 50, 49), 49.5, 6), 'warn')
})
