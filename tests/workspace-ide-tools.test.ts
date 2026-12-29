import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AGENT_TOOL_DIFF_MAX, isAgentToolBlock, selectStatusFrame } from '../shared/agent-blocks'
import type { AepEnvelope, AepEvent } from '../shared/workshop-protocol'
import { toolFileEndFields, toolFileStartFields } from '../server/services/workshop/agents/tool-block-files'
import { createTurnRunState, mapPiEvent } from '../server/services/workshop/agents/aw-pi-agent/event-mapping'
import { projectToolCalls } from '../app/composables/workshop/event-blocks/tool-calls'
import { filePathFromToolArgs, parseDiffLines, summarizeToolCalls, toolViewOf } from '../app/composables/workshop/event-blocks/tool-files'

function firstBlock(out: ReturnType<typeof mapPiEvent>) {
  const event = out[0]
  assert.ok(event && event.kind === 'status' && event.status.message)
  const { blocks } = selectStatusFrame(event.status.message.parts)
  assert.equal(blocks.length, 1)
  return blocks[0]!
}

function frame(seq: number, event: AepEvent): AepEnvelope {
  return { v: 1, seq, at: '2026-12-15T10:00:00Z', channelId: 'ch', agentId: 'agent', taskId: 'task', ...event }
}

function block(tool: string, phase: 'start' | 'end', extra: Record<string, unknown>) {
  return {
    type: 'agent.block' as const,
    payload: { block: { kind: 'agent.tool', v: 1, harness: 'omp', tool, phase, text: tool, ...extra } },
  }
}

test('tool file fields extract relative paths, minimal edit diffs and stats', () => {
  assert.deepEqual(toolFileStartFields('read', { path: 'notes/today.md' }), { fileOp: 'read', filePath: 'notes/today.md' })
  assert.deepEqual(toolFileStartFields('write', { file_path: 'index.html', content: 'hello' }), { fileOp: 'write', filePath: 'index.html' })

  const editStart = toolFileStartFields('edit', {
    path: 'README.md',
    edits: [{ oldText: 'a\nb\nc', newText: 'a\nB\nc' }],
  })
  assert.equal(editStart.fileOp, 'edit')
  assert.equal(editStart.filePath, 'README.md')
  assert.equal(editStart.additions, 1)
  assert.equal(editStart.deletions, 1)
  assert.match(editStart.diff ?? '', /\n-b\n/)
  assert.match(editStart.diff ?? '', /\n\+B/)

  const end = toolFileEndFields('edit', { path: 'README.md' }, {
    details: { diff: '--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-old\n+new' },
  }, false)
  assert.equal(end.filePath, 'README.md')
  assert.equal(end.additions, 1)
  assert.equal(end.deletions, 1)
  assert.match(end.diff ?? '', /\+new/)

  assert.equal(toolFileEndFields('read', { path: 'notes/today.md' }, 'private content', false).diff, undefined)
  assert.deepEqual(toolFileStartFields('bash', { command: 'ls' }), {})
})

test('tool file fields reject host, traversal, sensitive and oversized values', () => {
  for (const path of ['/etc/passwd', 'C:/Users/demo/secret.txt', '../secret.md', '.env', '.git/config', 'config/.env.local', 'keys/id_rsa', 'secrets.json']) {
    assert.equal(toolFileStartFields('read', { path }).filePath, undefined, path)
  }
  const huge = toolFileStartFields('edit', { path: 'big.txt', oldText: 'a', newText: 'x'.repeat(AGENT_TOOL_DIFF_MAX + 500) })
  assert.equal(huge.diffTruncated, true)
  assert.ok((huge.diff?.length ?? 0) <= AGENT_TOOL_DIFF_MAX)
})

test('agent block validation accepts file metadata and rejects malformed paths', () => {
  const base = { kind: 'agent.tool', v: 1, harness: 'omp', tool: 'read', phase: 'start', text: '🔧 read' }
  assert.ok(isAgentToolBlock({ ...base, filePath: 'README.md', fileOp: 'read' }))
  assert.ok(isAgentToolBlock({ ...base, filePath: 'src/App.vue', fileOp: 'edit', diff: '-a\n+b', additions: 1, deletions: 1 }))
  assert.equal(isAgentToolBlock({ ...base, filePath: '../escape.md' }), false)
  assert.equal(isAgentToolBlock({ ...base, filePath: 'C:/Windows/win.ini' }), false)
  assert.equal(isAgentToolBlock({ ...base, fileOp: 'delete' }), false)
  assert.equal(isAgentToolBlock({ ...base, diff: 'x'.repeat(AGENT_TOOL_DIFF_MAX + 1) }), false)
  assert.equal(isAgentToolBlock({ ...base, additions: -1 }), false)
})

test('aw-pi mapping emits read/edit file fields and bounded diff', () => {
  const state = createTurnRunState()
  const start = firstBlock(mapPiEvent({
    type: 'tool_execution_start',
    toolName: 'read',
    toolCallId: 'call-read',
    args: { path: 'notes/today.md' },
  }, { state, channelId: 'ch' }))
  assert.equal(start.filePath, 'notes/today.md')
  assert.equal(start.fileOp, 'read')

  const editStart = firstBlock(mapPiEvent({
    type: 'tool_execution_start',
    toolName: 'edit',
    toolCallId: 'call-edit',
    args: { path: 'README.md', edits: [{ oldText: 'old', newText: 'new' }] },
  }, { state, channelId: 'ch' }))
  assert.equal(editStart.filePath, 'README.md')
  assert.equal(editStart.additions, 1)
  assert.equal(editStart.deletions, 1)

  const editEnd = firstBlock(mapPiEvent({
    type: 'tool_execution_end',
    toolName: 'edit',
    toolCallId: 'call-edit',
    args: { path: 'README.md' },
    result: { details: { diff: '--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-a\n+b' } },
  }, { state, channelId: 'ch' }))
  assert.equal(editEnd.phase, 'end')
  assert.equal(editEnd.filePath, 'README.md')
  assert.equal(editEnd.additions, 1)
  assert.equal(editEnd.deletions, 1)
  assert.match(editEnd.diff ?? '', /\+b/)
})

test('frontend tool projection merges file fields and summarizes read/command/edit counts', () => {
  const events: AepEnvelope[] = [
    frame(1, block('read', 'start', { callId: 'r1', filePath: 'notes/today.md', fileOp: 'read' })),
    frame(2, block('read', 'end', { callId: 'r1', status: 'ok', resultPreview: '文本结果（10 字符）' })),
    frame(3, block('edit', 'start', {
      callId: 'e1', filePath: 'README.md', fileOp: 'edit', additions: 1, deletions: 1,
      diff: '--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-old\n+new',
    })),
    frame(4, block('edit', 'end', { callId: 'e1', status: 'ok' })),
    frame(5, block('bash', 'start', { callId: 'b1', argsPreview: 'npm test' })),
    frame(6, block('bash', 'end', { callId: 'b1', status: 'ok' })),
  ]
  const calls = projectToolCalls(events)
  assert.equal(calls.length, 3)
  assert.equal(calls[0]!.filePath, 'notes/today.md')
  assert.equal(calls[0]!.fileOp, 'read')
  assert.equal(calls[1]!.filePath, 'README.md')
  assert.equal(calls[1]!.additions, 1)
  assert.match(calls[1]!.diff ?? '', /\+new/)
  assert.equal(toolViewOf(calls[0]!).fileName, 'today.md')
  assert.equal(toolViewOf(calls[1]!).category, 'edit')
  const summary = summarizeToolCalls(calls)
  assert.deepEqual(summary, {
    readCount: 1,
    commandCount: 1,
    editedFileCount: 1,
    searchCount: 0,
    errorCount: 0,
    runningCount: 0,
    unknownCount: 0,
    otherCount: 0,
    total: 3,
  })
})

test('a failed write and missing tool results never count as completed actions, including after interruption', () => {
  const events = [
    frame(1, block('edit', 'start', { callId: 'e1', filePath: 'README.md', fileOp: 'edit' })),
    frame(2, block('edit', 'end', { callId: 'e1', status: 'error' })),
    frame(3, block('read', 'start', { callId: 'r1' })),
    frame(4, block('bash', 'end', { callId: 'b1', status: 'unknown' })),
  ]
  const live = summarizeToolCalls(projectToolCalls(events))
  assert.equal(live.runningCount, 1)
  assert.equal(live.unknownCount, 1)
  const settled = summarizeToolCalls(projectToolCalls(events, true))
  assert.equal(settled.runningCount, 0)
  assert.equal(settled.unknownCount, 2)
  assert.equal(settled.errorCount, 1)
  assert.equal(settled.editedFileCount + settled.readCount + settled.commandCount, 0)
})

test('legacy tool args provide clickable paths for read/edit calls', () => {
  assert.equal(filePathFromToolArgs('notes/today.md'), 'notes/today.md')
  assert.equal(filePathFromToolArgs('{"path":"src/App.vue"}'), 'src/App.vue')
  assert.equal(filePathFromToolArgs('.env'), undefined)
  assert.equal(filePathFromToolArgs('/etc/passwd'), undefined)
  assert.equal(filePathFromToolArgs('README.md…'), undefined)
  const call = {
    seq: 1, tool: 'read', harness: 'mock', state: 'ok' as const, args: 'notes/today.md', result: null, todos: undefined,
  }
  assert.equal(toolViewOf(call).filePath, 'notes/today.md')
  assert.equal(toolViewOf(call).fileName, 'today.md')
})

test('diff parser preserves hunk line numbers and change kinds', () => {
  const lines = parseDiffLines('--- a/README.md\n+++ b/README.md\n@@ -3,2 +3,2 @@\n context\n-old\n+new')
  assert.deepEqual(lines.map(line => line.kind), ['meta', 'meta', 'hunk', 'ctx', 'del', 'add'])
  assert.deepEqual(lines.map(line => [line.oldNo, line.newNo]), [
    [undefined, undefined],
    [undefined, undefined],
    [undefined, undefined],
    [3, 3],
    [4, undefined],
    [undefined, 4],
  ])
})
