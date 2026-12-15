import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { A2AMessage } from '../server/services/workshop/types/a2a'
import { normalizeWorkspaceContext, provisionSessionWorkDirectory } from '../server/services/workshop/sessions/work-directory'
import { WORKSPACE_CONTEXT_KEY, withSessionWorkspaceContextText, workspaceContextMetadata } from '../server/services/workshop/sessions/workspace-context'

test('workspace context validates root-contained text files and line ranges', (t) => {
  const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'aw-workspace-context-')))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const root = provisionSessionWorkDirectory(dataDir, 'channel', 'session')
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src', 'App.vue'), '<template />\n')
  writeFileSync(join(root, '.env'), 'SECRET=1\n')
  assert.deepEqual(normalizeWorkspaceContext(root, { path: 'src/App.vue', lineStart: 2, lineEnd: 4 }), {
    path: 'src/App.vue', lineStart: 2, lineEnd: 4,
  })
  assert.deepEqual(normalizeWorkspaceContext(root, { path: 'src/App.vue' }), { path: 'src/App.vue' })
  for (const invalid of [
    { path: '../secret.txt' },
    { path: '/etc/passwd' },
    { path: 'src/missing.md' },
    { path: '.env' },
    { path: 'src/App.vue', lineStart: 0 },
    { path: 'src/App.vue', lineStart: 5, lineEnd: 2 },
    { path: 'src/App.vue', lineStart: 1.5 },
  ]) {
    assert.throws(() => normalizeWorkspaceContext(root, invalid), { code: 'SESSION_WORKSPACE_INVALID_CONTEXT' })
  }
  assert.equal(normalizeWorkspaceContext(root, undefined), undefined)
})

test('workspace context prompt injection is limited to server-stamped human messages in their own session', () => {
  const metadata = {
    'x-aw-from-user-id': 'user-1',
    'x-aw-session-id': 'session-1',
    ...workspaceContextMetadata({ path: 'src/App.vue', lineStart: 12, lineEnd: 18 }),
  }
  const message: A2AMessage = {
    messageId: 'message-1',
    contextId: 'channel-1',
    role: 'ROLE_USER',
    parts: [{ text: 'Please improve this file.' }],
    metadata,
  }
  const out = withSessionWorkspaceContextText(message, 'channel-1', 'session-1')
  assert.equal(out.parts.length, 2)
  const hint = 'text' in out.parts[1]! ? out.parts[1]!.text : ''
  assert.match(hint, /path: src\/App\.vue/)
  assert.match(hint, /lines 12-18/)
  assert.doesNotMatch(hint, /channel-1|user-1/)
  assert.equal(withSessionWorkspaceContextText(message, 'channel-1', 'other-session'), message)
  assert.equal(withSessionWorkspaceContextText({ ...message, taskId: 'task-1' }, 'channel-1', 'session-1').parts.length, 1)
  assert.equal(withSessionWorkspaceContextText({ ...message, metadata: { ...metadata, 'x-aw-from-agent': 'agent-1' } }, 'channel-1', 'session-1').parts.length, 1)
  assert.equal(withSessionWorkspaceContextText({ ...message, metadata: { ...metadata, 'x-aw-from-user-id': undefined } }, 'channel-1', 'session-1').parts.length, 1)
  const unsafe = { ...message, metadata: { ...metadata, [WORKSPACE_CONTEXT_KEY]: { path: '/etc/passwd' } } }
  assert.equal(withSessionWorkspaceContextText(unsafe, 'channel-1', 'session-1').parts.length, 1)
})
