/**
 * Conversation Markdown rendering contract (R51):
 * - Agent general info / reply blocks render through MarkdownContent (marked), never raw <pre> + fold.
 * - Every reply block exposes copy affordance; duplicate artifact output is not shown twice.
 * - Tool completed results are prominently rendered with error text support.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf-8')

test('ArtifactCard renders MarkdownContent and has no raw pre/expand controls', () => {
  const src = read('app/components/workshop/ArtifactCard.vue')
  assert.match(src, /MarkdownContent/)
  assert.match(src, /artifact-copy/)
  assert.match(src, /data-testid="markdown-artifact"/)
  assert.doesNotMatch(src, /<pre/)
  assert.doesNotMatch(src, /k3yu62003|k40p82001|shortText/)
})

test('ClusterStream and ClusterRoute use the rich Markdown renderer with copy support', () => {
  const stream = read('app/components/workshop/blocks/ClusterStream.vue')
  assert.match(stream, /MarkdownContent/)
  assert.match(stream, /:show-copy="true"/)
  assert.match(stream, /streaming="!block\.settled"/)
  assert.doesNotMatch(stream, /mdLiteMentions/)
  const route = read('app/components/workshop/blocks/ClusterRoute.vue')
  assert.match(route, /MarkdownContent/)
  assert.doesNotMatch(route, /v-html="shownRendered/)
})

test('SessionThread wraps replies in MarkdownContent, exposes copy buttons and hides duplicate output artifacts', () => {
  const thread = read('app/components/workshop/session-chat/SessionThread.vue')
  assert.match(thread, /<MarkdownContent/)
  assert.match(thread, /:members="mentionMembers"/)
  assert.match(thread, /messageTextsByAgent/)
  assert.match(thread, /artifactTextFromEvents\(block\.events\)/)
  assert.match(thread, /artifacts\.every\(isOutputArtifact\)/)
  assert.match(thread, /copyText\(messageBody\(m\), m\.id\)/)
  assert.match(thread, /st-copy-text/)
  assert.doesNotMatch(thread, /v-html="html\(/)
})

test('ClusterArtifact keeps named deliverables and skips duplicate output artifacts', () => {
  const src = read('app/components/workshop/blocks/ClusterArtifact.vue')
  assert.match(src, /artifactsFromEvents/)
  assert.match(src, /!isOutputArtifact\(artifact\)/)
  assert.match(src, /workshop-artifact-card/)
  assert.doesNotMatch(src, /dup-note/)
  assert.doesNotMatch(src, /k49les002|expanded/)
})

test('Project office chat uses MarkdownContent with copy instead of raw mdLite HTML', () => {
  const page = read('app/pages/projects/[id].vue')
  assert.match(page, /MarkdownContent/)
  assert.match(page, /:show-copy="true"/)
  assert.doesNotMatch(page, /v-html="mdLite\(/)
})

test('ChatTimeline uses MarkdownContent with copy and no mdLiteMentions', () => {
  const timeline = read('app/components/workshop/ChatTimeline.vue')
  assert.match(timeline, /MarkdownContent/)
  assert.match(timeline, /:show-copy="true"/)
  assert.doesNotMatch(timeline, /v-html="renderText/)
  assert.doesNotMatch(timeline, /mdLiteMentions\(/)
})

test('ClusterTool renders completed result panels, error text and copy action', () => {
  const src = read('app/components/workshop/blocks/ClusterTool.vue')
  assert.match(src, /resultOf\(call\)/)
  assert.match(src, /call\.errorText/)
  assert.match(src, /copyResult\(call\)/)
  assert.match(src, /tool-result-text/)
  assert.match(src, /workshopActivity\.args/)
})
