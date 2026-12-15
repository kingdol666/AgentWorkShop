import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  artifactFromEvent,
  artifactTextFromEvents,
  artifactTextOf,
  artifactsFromEvents,
  isOutputArtifact,
  isOutputArtifactName,
} from '../app/composables/workshop/event-blocks/artifacts'

const artifact = (artifactId: string, name: string | undefined, text: string) => ({
  type: 'a2a.artifact',
  payload: { artifact: { artifactId, name, parts: [{ text }] } },
})

test('extracts and joins artifact payloads while ignoring malformed events', () => {
  const events = [
    artifact('a-1', 'output', 'first'),
    { type: 'agent.message', payload: { parts: [{ text: 'ignored' }] } },
    { type: 'a2a.artifact', payload: { artifact: { artifactId: 'bad', parts: 'not-array' } } },
    artifact('a-2', 'deliverable', 'second'),
  ]
  const artifacts = artifactsFromEvents(events)
  assert.deepEqual(artifacts.map(item => item.artifactId), ['a-1', 'a-2'])
  assert.equal(artifactTextOf(artifacts[0]!), 'first')
  assert.equal(artifactTextFromEvents(events), 'first\nsecond')
  assert.equal(artifactFromEvent({ type: 'a2a.artifact', payload: null }), null)
})

test('only unnamed or output artifacts are suppressible as duplicate replies', () => {
  assert.equal(isOutputArtifactName(undefined), true)
  assert.equal(isOutputArtifactName(''), true)
  assert.equal(isOutputArtifactName('output'), true)
  assert.equal(isOutputArtifactName('deliverable'), false)
  assert.equal(isOutputArtifactName('summary'), false)
  assert.equal(isOutputArtifact({ artifactId: 'a', name: 'output', parts: [] }), true)
  assert.equal(isOutputArtifact({ artifactId: 'a', name: 'deliverable', parts: [] }), false)
})
