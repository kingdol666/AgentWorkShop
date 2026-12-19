import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { A2AMessage } from '../server/services/workshop/types/a2a'
import { listSessionWorkspaceEntriesRecursive, normalizeWorkspaceMentions, provisionSessionWorkDirectory } from '../server/services/workshop/sessions/work-directory'
import { WORKSPACE_MENTIONS_KEY, withSessionWorkspaceMentionsText, workspaceMentionsMetadata, workspaceMentionsPrompt } from '../server/services/workshop/sessions/workspace-context'

function temporaryRoot(t: { after: (fn: () => void) => void }) {
  const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'aw-workspace-mentions-')))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  return provisionSessionWorkDirectory(dataDir, 'channel', 'session')
}

test('recursive workspace listing includes nested files and folders while hiding secrets and heavy dirs', (t) => {
  const root = temporaryRoot(t)
  mkdirSync(join(root, 'docs', 'guides'), { recursive: true })
  writeFileSync(join(root, 'plan.md'), '# plan\n')
  writeFileSync(join(root, 'docs', 'brief.md'), '# brief\n')
  writeFileSync(join(root, 'docs', 'guides', 'style.css'), 'body{}\n')
  writeFileSync(join(root, '.env'), 'SECRET=1\n')
  writeFileSync(join(root, 'docs', '.env.local'), 'SECRET=2\n')
  mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true })
  writeFileSync(join(root, 'node_modules', 'pkg', 'index.js'), '')
  try {
    symlinkSync(join(root, 'docs'), join(root, 'alias'), 'junction')
  }
  catch { /* junctions may be unavailable in restricted CI */ }

  const listed = listSessionWorkspaceEntriesRecursive(root, true)
  assert.equal(listed.path, '')
  assert.equal(listed.truncated, false)
  assert.equal(listed.canEdit, true)
  const paths = listed.entries.map(entry => entry.path)
  for (const expected of ['docs', 'docs/brief.md', 'docs/guides', 'docs/guides/style.css', 'plan.md']) {
    assert.ok(paths.includes(expected), `missing ${expected}`)
  }
  for (const hidden of ['.env', 'docs/.env.local', 'alias', 'alias/brief.md', 'node_modules/pkg/index.js']) {
    assert.equal(paths.includes(hidden), false, `should not expose ${hidden}`)
  }
  assert.ok(paths.includes('node_modules'), 'heavy directory itself stays selectable, descendants are skipped')
})

test('workspace mention normalization accepts files and folders and rejects unsafe or mismatched paths', (t) => {
  const root = temporaryRoot(t)
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src', 'app.vue'), '<template />\n')
  writeFileSync(join(root, '.env'), 'SECRET=1\n')
  assert.deepEqual(normalizeWorkspaceMentions(root, [
    { path: 'src', kind: 'directory' },
    { path: 'src/app.vue', kind: 'file' },
    { path: 'src', kind: 'directory' },
  ]), [
    { path: 'src', kind: 'directory' },
    { path: 'src/app.vue', kind: 'file' },
  ])
  assert.deepEqual(normalizeWorkspaceMentions(root, []), [])
  assert.equal(normalizeWorkspaceMentions(root, undefined), undefined)
  const invalid = [
    [{ path: '../secret.txt', kind: 'file' }],
    [{ path: '/etc/passwd', kind: 'file' }],
    [{ path: 'src/missing.md', kind: 'file' }],
    [{ path: '.env', kind: 'file' }],
    [{ path: 'src', kind: 'file' }],
    [{ path: 'src/app.vue', kind: 'directory' }],
    [{ path: 'src', kind: 'link' }],
  ]
  for (const value of invalid) {
    assert.throws(() => normalizeWorkspaceMentions(root, value), { code: 'SESSION_WORKSPACE_INVALID_MENTIONS' })
  }
})

test('workspace mention prompt injection is limited to server-stamped human messages in their own session', () => {
  const mentions = [
    { path: 'plan.md', kind: 'file' as const },
    { path: 'assets', kind: 'directory' as const },
  ]
  const metadata = {
    'x-aw-from-user-id': 'user-1',
    'x-aw-session-id': 'session-1',
    ...workspaceMentionsMetadata(mentions),
  }
  const message: A2AMessage = {
    messageId: 'message-1',
    contextId: 'channel-1',
    role: 'ROLE_USER',
    parts: [{ text: 'Build this landing page.' }],
    metadata,
  }
  assert.match(workspaceMentionsPrompt(mentions), /file: plan\.md/)
  assert.match(workspaceMentionsPrompt(mentions), /folder: assets\//)
  const out = withSessionWorkspaceMentionsText(message, 'channel-1', 'session-1')
  assert.equal(out.parts.length, 2)
  const hint = 'text' in out.parts[1]! ? out.parts[1]!.text : ''
  assert.match(hint, /plan\.md/)
  assert.match(hint, /assets\//)
  assert.doesNotMatch(hint, /channel-1|user-1/)
  assert.equal(withSessionWorkspaceMentionsText(message, 'channel-1', 'other-session'), message)
  assert.equal(withSessionWorkspaceMentionsText({ ...message, taskId: 'task-1' }, 'channel-1', 'session-1').parts.length, 1)
  assert.equal(withSessionWorkspaceMentionsText({ ...message, role: 'ROLE_AGENT' }, 'channel-1', 'session-1').parts.length, 1)
  assert.equal(withSessionWorkspaceMentionsText({ ...message, metadata: { ...metadata, 'x-aw-from-agent': 'agent-1' } }, 'channel-1', 'session-1').parts.length, 1)
  assert.equal(withSessionWorkspaceMentionsText({ ...message, metadata: { ...metadata, [WORKSPACE_MENTIONS_KEY]: [{ path: '/etc/passwd', kind: 'file' }] } }, 'channel-1', 'session-1').parts.length, 1)
})
