import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  filterWorkspaceMentionEntries,
  findWorkspaceMentionToken,
  mergeWorkspaceMention,
  parseWorkspaceMentionsMeta,
  removeWorkspaceMentionToken,
  withoutWorkspaceMention,
  workspaceMentionEntriesPath,
  workspaceMentionParent,
} from '../app/composables/workshop/workspace-mentions'

test('workspace mention path helpers cover session and work-project sources', () => {
  assert.equal(
    workspaceMentionEntriesPath({ kind: 'session', channelId: 'c 1', sessionId: 's-1' }),
    '/api/workshop/channels/c%201/sessions/s-1/workspace/entries?recursive=1',
  )
  assert.equal(
    workspaceMentionEntriesPath({ kind: 'work-project', projectId: 'wp-1' }),
    '/api/workshop/work-projects/wp-1/workspace/entries?recursive=1',
  )
  assert.equal(workspaceMentionParent('assets/img/logo.svg'), 'assets/img')
  assert.equal(workspaceMentionParent('plan.md'), '')
})

test('workspace mention filtering ranks name matches and respects limit', () => {
  const entries = [
    { name: 'assets', path: 'assets', kind: 'directory' as const },
    { name: 'plan.md', path: 'docs/plan.md', kind: 'file' as const },
    { name: 'planner.css', path: 'src/planner.css', kind: 'file' as const },
    { name: 'readme.md', path: 'readme.md', kind: 'file' as const },
  ]
  assert.deepEqual(filterWorkspaceMentionEntries(entries, 'plan').map(item => item.path), ['docs/plan.md', 'src/planner.css'])
  assert.deepEqual(filterWorkspaceMentionEntries(entries, '', 2).map(item => item.path), ['assets', 'docs/plan.md'])
  assert.equal(filterWorkspaceMentionEntries(entries, 'missing').length, 0)
})

test('workspace mention tokens are detected and removed without touching surrounding text', () => {
  const text = '请根据 @plan.md 继续完善首页'
  const caret = text.indexOf('@plan.md') + '@plan.md'.length
  const token = findWorkspaceMentionToken(text, caret)
  assert.deepEqual(token, { start: text.indexOf('@'), query: 'plan.md' })
  const removed = removeWorkspaceMentionToken(text, token!.start, caret)
  assert.equal(removed.text, '请根据  继续完善首页')
  assert.equal(removed.caret, text.indexOf('@'))
  assert.equal(findWorkspaceMentionToken('mail@example', 4), undefined)
})

test('workspace mention selection de-duplicates and enforces the maximum', () => {
  const first = mergeWorkspaceMention([], { path: 'plan.md', kind: 'file' })
  assert.equal(first.added, true)
  const duplicate = mergeWorkspaceMention(first.list, { path: 'plan.md', kind: 'file' })
  assert.equal(duplicate.added, false)
  assert.equal(duplicate.list.length, 1)
  const full = Array.from({ length: 10 }, (_, index) => ({ path: `f${index}.md`, kind: 'file' as const }))
  const limited = mergeWorkspaceMention(full, { path: 'extra.md', kind: 'file' })
  assert.equal(limited.added, false)
  assert.equal(limited.limitReached, true)
  assert.deepEqual(withoutWorkspaceMention(first.list, 'plan.md'), [])
})

test('workspace mention metadata parser drops unsafe entries', () => {
  assert.deepEqual(parseWorkspaceMentionsMeta([
    { path: 'plan.md', kind: 'file' },
    { path: 'plan.md', kind: 'file' },
    { path: '../secret', kind: 'file' },
    { path: '/etc/passwd', kind: 'file' },
    { path: 'assets', kind: 'directory' },
  ]), [{ path: 'plan.md', kind: 'file' }, { path: 'assets', kind: 'directory' }])
})

test('composer and timeline carry workspace mention picker and bubble rendering contract', () => {
  const composer = readFileSync('app/components/workshop/session-chat/SessionComposer.vue', 'utf8')
  assert.match(composer, /useWorkspaceMentionCatalog/)
  assert.match(composer, /fileCandidates/)
  assert.match(composer, /WorkspacePathBubble/)
  assert.match(composer, /workspaceMentions/)
  assert.match(composer, /sessionComposer\.workspace\.files/)
  const thread = readFileSync('app/components/workshop/session-chat/SessionThread.vue', 'utf8')
  assert.match(thread, /MessageWorkspaceMentions/)
  assert.match(thread, /x-aw-workspace-mentions/)
  const bubble = readFileSync('app/components/workshop/session-chat/WorkspacePathBubble.vue', 'utf8')
  assert.match(bubble, /workspace-path-bubble/)
  const draftComposer = readFileSync('app/components/workshop/Composer.vue', 'utf8')
  assert.match(draftComposer, /useWorkspaceMentionCatalog/)
  assert.match(draftComposer, /WorkspacePathBubble/)
  assert.match(draftComposer, /onPickWorkspace: pickWorkspaceMention/)
  const mentionMenu = readFileSync('app/components/workshop/composer/MentionMenu.vue', 'utf8')
  assert.match(mentionMenu, /mention-file-icon/)
})
